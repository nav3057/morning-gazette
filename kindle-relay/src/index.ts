import {
  compileEditionFromPool,
  fetchOpenMeteoWeather,
  getLocalDateAndHour,
} from "./compiler.js";
import { D1RelayStore } from "./db.js";
import { buildEpubBytes, escapeXml } from "./epub.js";
import {
  resolveMailProvider,
  resolveSenderEmail,
  sendKindleEpub,
} from "./mailer.js";
import { base64ToUint8Array, sanitizeFilename } from "./mime.js";
import type {
  Blueprint,
  DailyPool,
  RelayEnv,
  WeatherData,
} from "./types.js";
import {
  constantTimeEqual,
  generateRandomHex,
  generateSixDigitCode,
  MAX_REQUEST_BYTES,
  sanitizeBlueprint,
  validateDeliveryHour,
  validateKindleEmail,
  validateOwnerEmail,
  validateTimezone,
} from "./validate.js";

export const DEFAULT_DAILY_POOL_URL =
  "https://nav3057.github.io/morning-gazette/daily_pool.json";
const SUBSCRIBE_EMAIL_LIMIT_PER_HOUR = 5;
const SUBSCRIBE_IP_LIMIT_PER_HOUR = 25;
const SEND_NOW_LIMIT_PER_HOUR = 15;
const MAX_VERIFY_ATTEMPTS = 10;
const ONE_HOUR_MS = 60 * 60 * 1000;

function resolvePoolUrl(env: RelayEnv): string {
  const raw = String(env.DAILY_POOL_URL || "").trim();
  return raw || DEFAULT_DAILY_POOL_URL;
}

function buildCorsHeaders(request: Request, env: RelayEnv): Headers {
  const headers = new Headers();
  const allowedCfg = String(env.ALLOWED_ORIGIN || "*").trim() || "*";
  const reqOrigin = request.headers.get("Origin") || "";

  if (allowedCfg === "*") {
    headers.set("Access-Control-Allow-Origin", "*");
  } else {
    const allowedList = allowedCfg
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (reqOrigin && allowedList.includes(reqOrigin)) {
      headers.set("Access-Control-Allow-Origin", reqOrigin);
      headers.set("Vary", "Origin");
    } else {
      headers.set("Access-Control-Allow-Origin", allowedList[0] || "*");
      headers.set("Vary", "Origin");
    }
  }

  headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  headers.set("Access-Control-Max-Age", "86400");
  return headers;
}

function jsonResponse(
  request: Request,
  env: RelayEnv,
  body: unknown,
  status = 200
): Response {
  const headers = buildCorsHeaders(request, env);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(body), { status, headers });
}

function htmlResponse(
  request: Request,
  env: RelayEnv,
  html: string,
  status = 200
): Response {
  const headers = buildCorsHeaders(request, env);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(html, { status, headers });
}

async function readJsonBody(
  request: Request
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const contentLen = Number(request.headers.get("Content-Length") || "0");
  if (Number.isFinite(contentLen) && contentLen > MAX_REQUEST_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `Request payload exceeds ${MAX_REQUEST_BYTES} byte limit`,
    };
  }
  const text = await request.text();
  const byteLen = new TextEncoder().encode(text).byteLength;
  if (byteLen > MAX_REQUEST_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `Request payload exceeds ${MAX_REQUEST_BYTES} byte limit`,
    };
  }
  if (!text.trim()) {
    return { ok: false, status: 400, error: "Request body is required" };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: "Request body must be a JSON object" };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON request body" };
  }
}

async function fetchDailyPool(env: RelayEnv): Promise<DailyPool> {
  const poolUrl = resolvePoolUrl(env);
  if (env.POOL_FETCHER) {
    return env.POOL_FETCHER(poolUrl);
  }
  const fetchImpl = env.FETCH_IMPL || fetch;
  const timeoutMs = Math.max(1000, Number(env.POOL_TIMEOUT_MS) || 10_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(poolUrl, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Failed to fetch daily_pool.json (HTTP ${resp.status})`);
    }
    const parsed = (await resp.json()) as DailyPool;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.items)) {
      throw new Error("Invalid daily_pool.json payload (missing items array)");
    }
    return parsed;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Timed out fetching daily_pool.json after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function buildUnsubscribeUrl(
  env: RelayEnv,
  unsubscribeToken: string,
  requestUrl?: string
): string | undefined {
  const explicitBase = String(env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
  if (explicitBase) {
    return `${explicitBase}/api/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`;
  }
  if (requestUrl) {
    try {
      const u = new URL(requestUrl);
      if (u.protocol === "https:" || u.protocol === "http:") {
        return `${u.origin}/api/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function formatHourLabel(hour: number, timezone: string): string {
  const hh = String(hour).padStart(2, "0");
  return `${hh}:00 (${timezone})`;
}

function buildEmailTextBody(options: {
  readerName: string;
  editionDateDisplay: string;
  articleCount: number;
  verifyCode?: string;
  unsubscribeUrl?: string;
}): string {
  const lines: string[] = [
    `Good morning, ${options.readerName}.`,
    "",
    `Your personalized Morning Gazette Kindle edition for ${options.editionDateDisplay} (${options.articleCount} stories) is attached as an EPUB 3 file.`,
  ];
  if (options.verifyCode) {
    lines.push(
      "",
      `VERIFICATION CODE: ${options.verifyCode}`,
      "Open the attached edition on your Kindle and enter this 6-digit code in Morning Gazette to activate automatic daily delivery."
    );
  }
  if (options.unsubscribeUrl) {
    lines.push("", `Unsubscribe anytime: ${options.unsubscribeUrl}`);
  }
  return lines.join("\n");
}

function renderUnsubscribeHtml(title: string, message: string, detail?: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeXml(title)} - The Morning Gazette</title>
  <style>
    body { font-family: Georgia, "Times New Roman", serif; background: #f8f5ef; color: #161616; margin: 0; padding: 2rem 1rem; }
    .card { max-width: 540px; margin: 2rem auto; background: #ffffff; border: 2px solid #161616; padding: 1.75rem 2rem; }
    .masthead { border-bottom: 2px solid #161616; padding-bottom: 0.75rem; margin-bottom: 1.25rem; text-transform: uppercase; letter-spacing: 0.08em; font-size: 0.85rem; font-weight: bold; }
    h1 { font-size: 1.45rem; margin: 0 0 0.75rem 0; }
    p { line-height: 1.55; margin: 0 0 0.75rem 0; }
    .meta { color: #555555; font-size: 0.88rem; }
  </style>
</head>
<body>
  <div class="card">
    <div class="masthead">The Morning Gazette &#183; Kindle Relay</div>
    <h1>${escapeXml(title)}</h1>
    <p>${escapeXml(message)}</p>
    ${detail ? `<p class="meta">${escapeXml(detail)}</p>` : ""}
  </div>
</body>
</html>`;
}

function getClientIp(request: Request): string {
  const cf = request.headers.get("CF-Connecting-IP");
  if (cf) return cf.trim();
  const xff = request.headers.get("X-Forwarded-For");
  if (xff) return xff.split(",")[0].trim();
  return "";
}

// =============================================================================
// Scheduled Hourly Dispatch (Cron: "0 * * * *")
// =============================================================================

export interface ScheduledDispatchSummary {
  checked: number;
  due: number;
  sent: number;
  failed: number;
  skipped: number;
}

export async function runScheduledDispatch(
  env: RelayEnv,
  now = new Date()
): Promise<ScheduledDispatchSummary> {
  const store = new D1RelayStore(env.DB);
  const verified = await store.listVerifiedSubscribers();
  const dueList: Array<{ sub: (typeof verified)[number]; localDate: string }> = [];

  for (const sub of verified) {
    try {
      const { localDate, localHour } = getLocalDateAndHour(now, sub.timezone || "UTC");
      if (localHour === sub.delivery_hour && sub.last_sent_date !== localDate) {
        dueList.push({ sub, localDate });
      }
    } catch {
      // Ignore subscriber with corrupt timezone
    }
  }

  const skipped = verified.length - dueList.length;
  if (dueList.length === 0) {
    return { checked: verified.length, due: 0, sent: 0, failed: 0, skipped };
  }

  // Fetch daily_pool.json ONCE for the entire hourly batch
  const pool = await fetchDailyPool(env);
  const fetchWeatherEnabled = env.ENABLE_WEATHER !== "false";

  // Share Open-Meteo lookups across subscribers in the same city during this run
  const weatherCache = new Map<string, Promise<WeatherData | null>>();
  const cachedWeatherFetcher = (lat: number, lon: number, name: string) => {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    let p = weatherCache.get(key);
    if (!p) {
      p = env.WEATHER_FETCHER
        ? env.WEATHER_FETCHER(lat, lon, name)
        : fetchOpenMeteoWeather(lat, lon, name, env.FETCH_IMPL);
      weatherCache.set(key, p);
    }
    return p;
  };

  let sent = 0;
  let failed = 0;
  const nowIso = now.toISOString();

  for (const { sub, localDate } of dueList) {
    try {
      const parsedBp = JSON.parse(sub.blueprint_json) as Blueprint;
      const edition = await compileEditionFromPool(pool, parsedBp, {
        editionDate: localDate,
        fetchWeather: fetchWeatherEnabled,
        weatherFetcher: cachedWeatherFetcher,
        fetchImpl: env.FETCH_IMPL,
        now,
      });

      const unsubscribeUrl = buildUnsubscribeUrl(env, sub.unsubscribe_token);
      const epubBytes = buildEpubBytes(edition, {
        readerId: sub.id,
        mode: "daily",
        unsubscribeUrl,
        now,
      });
      const filename = `morning-gazette-${edition.date}.epub`;
      const subject = `The Morning Gazette — ${edition.date_display}`;
      const textBody = buildEmailTextBody({
        readerName: edition.reader_name,
        editionDateDisplay: edition.date_display,
        articleCount: edition.article_count,
        unsubscribeUrl,
      });

      const res = await sendKindleEpub(env, store, {
        subscriberId: sub.id,
        toEmail: sub.kindle_email,
        subject,
        textBody,
        filename,
        epubBytes,
        verifyCode: null,
        unsubscribeUrl,
        now,
      });

      if (res.ok) {
        await store.recordScheduledDelivery(sub.id, localDate, nowIso);
        sent += 1;
      } else {
        await store.recordDeliveryError(sub.id, res.error || "Unknown mail provider error", nowIso);
        failed += 1;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await store.recordDeliveryError(sub.id, msg, nowIso);
      failed += 1;
    }
  }

  return { checked: verified.length, due: dueList.length, sent, failed, skipped };
}

// =============================================================================
// HTTP Request Router
// =============================================================================

export async function handleRequest(
  request: Request,
  env: RelayEnv
): Promise<Response> {
  try {
    return await handleRequestInner(request, env);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse(request, env, { ok: false, error: message || "Internal server error" }, 500);
  }
}

async function handleRequestInner(
  request: Request,
  env: RelayEnv
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: buildCorsHeaders(request, env),
    });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const provider = resolveMailProvider(env);
  const senderEmail = resolveSenderEmail(env);
  const poolUrl = resolvePoolUrl(env);
  const store = new D1RelayStore(env.DB);

  // 1. GET /api/health
  if (method === "GET" && (path === "/api/health" || path === "/")) {
    return jsonResponse(request, env, {
      ok: true,
      service: "morning-gazette-kindle-relay",
      provider,
      sender_email: senderEmail,
      pool_url: poolUrl,
      mock_mode: provider === "mock",
    });
  }

  // 2. POST /api/subscribe
  if (method === "POST" && path === "/api/subscribe") {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse(request, env, { ok: false, error: parsed.error }, parsed.status);
    }
    const body = parsed.data;

    const emailCheck = validateKindleEmail(body.kindle_email);
    if (!emailCheck.valid) {
      return jsonResponse(request, env, { ok: false, error: emailCheck.error }, 400);
    }
    const ownerCheck = validateOwnerEmail(body.owner_email);
    if (!ownerCheck.valid) {
      return jsonResponse(request, env, { ok: false, error: ownerCheck.error }, 400);
    }
    const tzCheck = validateTimezone(body.timezone);
    if (!tzCheck.valid) {
      return jsonResponse(request, env, { ok: false, error: tzCheck.error }, 400);
    }
    const hourCheck = validateDeliveryHour(body.delivery_hour);
    if (!hourCheck.valid) {
      return jsonResponse(request, env, { ok: false, error: hourCheck.error }, 400);
    }
    const bpCheck = sanitizeBlueprint(body.blueprint);
    if (!bpCheck.valid || !bpCheck.blueprint) {
      return jsonResponse(
        request,
        env,
        { ok: false, error: bpCheck.error || "Invalid blueprint" },
        bpCheck.statusCode || 400
      );
    }

    // Rate-limit by kindle_email (5/hr) and client IP (25/hr)
    const nowMs = Date.now();
    const emailLimit = await store.consumeRateLimit(
      `sub:email:${emailCheck.normalized}`,
      SUBSCRIBE_EMAIL_LIMIT_PER_HOUR,
      ONE_HOUR_MS,
      nowMs
    );
    if (!emailLimit.allowed) {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "Too many subscribe attempts for this Kindle address. Try again in an hour." },
        429
      );
    }
    const clientIp = getClientIp(request);
    if (clientIp) {
      const ipLimit = await store.consumeRateLimit(
        `sub:ip:${clientIp}`,
        SUBSCRIBE_IP_LIMIT_PER_HOUR,
        ONE_HOUR_MS,
        nowMs
      );
      if (!ipLimit.allowed) {
        return jsonResponse(
          request,
          env,
          { ok: false, error: "Too many subscribe attempts from this IP. Try again in an hour." },
          429
        );
      }
    }

    const now = new Date(nowMs);
    const nowIso = now.toISOString();
    const subscriberId = crypto.randomUUID();
    const verifyCode = generateSixDigitCode();
    const manageToken = generateRandomHex(24);
    const unsubscribeToken = generateRandomHex(24);

    await store.createSubscriber({
      id: subscriberId,
      kindle_email: emailCheck.normalized,
      owner_email: ownerCheck.normalized,
      timezone: tzCheck.normalized,
      delivery_hour: hourCheck.hour,
      blueprint_json: JSON.stringify(bpCheck.blueprint),
      verified: 0,
      verify_code: verifyCode,
      verify_attempts: 0,
      manage_token: manageToken,
      unsubscribe_token: unsubscribeToken,
      last_sent_date: null,
      last_sent_at: null,
      send_count: 0,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
      verified_at: null,
    });

    let testSent = false;
    let deliveryNote = "";
    try {
      const pool = await fetchDailyPool(env);
      const { localDate } = getLocalDateAndHour(now, tzCheck.normalized);
      const edition = await compileEditionFromPool(pool, bpCheck.blueprint, {
        editionDate: localDate,
        fetchWeather: env.ENABLE_WEATHER !== "false",
        weatherFetcher: env.WEATHER_FETCHER,
        fetchImpl: env.FETCH_IMPL,
        now,
      });

      const unsubscribeUrl = buildUnsubscribeUrl(env, unsubscribeToken, request.url);
      const epubBytes = buildEpubBytes(edition, {
        verifyCode,
        readerId: subscriberId,
        mode: "verify",
        unsubscribeUrl,
        now,
      });
      const filename = `morning-gazette-${edition.date}-verify.epub`;
      const subject = `The Morning Gazette Verification — ${edition.date_display}`;
      const textBody = buildEmailTextBody({
        readerName: edition.reader_name,
        editionDateDisplay: edition.date_display,
        articleCount: edition.article_count,
        verifyCode,
        unsubscribeUrl,
      });

      const sendRes = await sendKindleEpub(env, store, {
        subscriberId,
        toEmail: emailCheck.normalized,
        subject,
        textBody,
        filename,
        epubBytes,
        verifyCode,
        unsubscribeUrl,
        now,
      });

      if (sendRes.ok) {
        testSent = true;
        deliveryNote =
          provider === "mock"
            ? `Mock test edition generated for ${emailCheck.normalized}. Inspect it in the local Mock Outbox and enter the 6-digit code to activate daily delivery.`
            : provider === "gmail-cli"
              ? `Test edition sent to ${emailCheck.normalized} via local Gmail CLI (${senderEmail}). Check your Kindle for the 6-digit verification code on Page 1.`
              : `Test edition sent to ${emailCheck.normalized} from ${senderEmail}. Make sure ${senderEmail} is on your Amazon Approved Personal Document E-mail List, then enter the 6-digit code from Page 1.`;
      } else {
        await store.recordDeliveryError(subscriberId, sendRes.error || "Send failed", nowIso);
        deliveryNote = `Subscription saved, but sending the test edition failed: ${sendRes.error || "mail provider error"}.`;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await store.recordDeliveryError(subscriberId, msg, nowIso);
      deliveryNote = `Subscription saved, but compiling/sending the test edition failed: ${msg}`;
    }

    const responseBody: Record<string, unknown> = {
      ok: true,
      subscriber_id: subscriberId,
      manage_token: manageToken,
      sender_email: senderEmail,
      status: "pending_verification",
      test_sent: testSent,
      delivery_note: deliveryNote,
    };
    if (provider === "mock") {
      responseBody.mock_verify_code = verifyCode;
    }

    return jsonResponse(request, env, responseBody, 200);
  }

  // 3. POST /api/verify
  if (method === "POST" && path === "/api/verify") {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse(request, env, { ok: false, error: parsed.error }, parsed.status);
    }
    const subscriberId = String(parsed.data.subscriber_id || "").trim();
    const code = String(parsed.data.code || "").trim();
    if (!subscriberId || !/^\d{6}$/.test(code)) {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "subscriber_id and 6-digit verification code are required" },
        400
      );
    }

    const sub = await store.getSubscriberById(subscriberId);
    if (!sub) {
      return jsonResponse(request, env, { ok: false, error: "Subscriber not found" }, 404);
    }
    if (sub.verify_attempts >= MAX_VERIFY_ATTEMPTS) {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "Too many failed verification attempts. Please subscribe again." },
        429
      );
    }

    const nowIso = new Date().toISOString();
    if (!constantTimeEqual(code, sub.verify_code)) {
      await store.incrementVerifyAttempts(sub.id, nowIso);
      return jsonResponse(
        request,
        env,
        { ok: false, error: "Invalid verification code. Check Page 1 of your Kindle test edition." },
        400
      );
    }

    await store.markSubscriberVerified(sub.id, sub.kindle_email, nowIso);
    return jsonResponse(request, env, {
      ok: true,
      status: "active",
      next_delivery_note: `Verified! Your Morning Gazette will arrive daily around ${formatHourLabel(sub.delivery_hour, sub.timezone)}.`,
    });
  }

  // 4. POST /api/send-now
  if (method === "POST" && path === "/api/send-now") {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse(request, env, { ok: false, error: parsed.error }, parsed.status);
    }
    const subscriberId = String(parsed.data.subscriber_id || "").trim();
    const manageToken = String(parsed.data.manage_token || "").trim();
    if (!subscriberId || !manageToken) {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "subscriber_id and manage_token are required" },
        400
      );
    }

    const sub = await store.getSubscriberById(subscriberId);
    if (!sub || !constantTimeEqual(manageToken, sub.manage_token)) {
      return jsonResponse(request, env, { ok: false, error: "Invalid subscriber credentials" }, 401);
    }

    const sendLimit = await store.consumeRateLimit(
      `sendnow:${sub.id}`,
      SEND_NOW_LIMIT_PER_HOUR,
      ONE_HOUR_MS
    );
    if (!sendLimit.allowed) {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "Send-now hourly limit reached. Please try again later." },
        429
      );
    }

    try {
      const now = new Date();
      const nowIso = now.toISOString();
      const pool = await fetchDailyPool(env);
      const bp = JSON.parse(sub.blueprint_json) as Blueprint;
      const { localDate } = getLocalDateAndHour(now, sub.timezone || "UTC");
      const edition = await compileEditionFromPool(pool, bp, {
        editionDate: localDate,
        fetchWeather: env.ENABLE_WEATHER !== "false",
        weatherFetcher: env.WEATHER_FETCHER,
        fetchImpl: env.FETCH_IMPL,
        now,
      });

      const unsubscribeUrl = buildUnsubscribeUrl(env, sub.unsubscribe_token, request.url);
      const pendingCode = sub.verified === 1 ? undefined : sub.verify_code;
      const manualDeliveryId = crypto.randomUUID().slice(0, 8);
      const epubBytes = buildEpubBytes(edition, {
        verifyCode: pendingCode,
        readerId: sub.id,
        mode: pendingCode ? "verify" : "manual",
        deliveryId: manualDeliveryId,
        unsubscribeUrl,
        now,
      });
      const filename = `morning-gazette-${edition.date}.epub`;
      const subject = `The Morning Gazette — ${edition.date_display}`;
      const textBody = buildEmailTextBody({
        readerName: edition.reader_name,
        editionDateDisplay: edition.date_display,
        articleCount: edition.article_count,
        verifyCode: pendingCode,
        unsubscribeUrl,
      });

      const sendRes = await sendKindleEpub(env, store, {
        subscriberId: sub.id,
        toEmail: sub.kindle_email,
        subject,
        textBody,
        filename,
        epubBytes,
        verifyCode: pendingCode ?? null,
        unsubscribeUrl,
        now,
      });

      if (!sendRes.ok) {
        await store.recordDeliveryError(sub.id, sendRes.error || "Send failed", nowIso);
        return jsonResponse(
          request,
          env,
          { ok: false, error: sendRes.error || "Failed to send edition" },
          502
        );
      }

      await store.recordImmediateDelivery(sub.id, nowIso);
      return jsonResponse(request, env, {
        ok: true,
        sent_at: nowIso,
        edition_date: edition.date,
        article_count: edition.article_count,
        epub_bytes: epubBytes.byteLength,
        provider: sendRes.provider,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await store.recordDeliveryError(sub.id, msg, new Date().toISOString());
      return jsonResponse(request, env, { ok: false, error: msg }, 502);
    }
  }

  // 5. POST /api/update-blueprint
  if (method === "POST" && path === "/api/update-blueprint") {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse(request, env, { ok: false, error: parsed.error }, parsed.status);
    }
    const body = parsed.data;
    const subscriberId = String(body.subscriber_id || "").trim();
    const manageToken = String(body.manage_token || "").trim();
    if (!subscriberId || !manageToken) {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "subscriber_id and manage_token are required" },
        400
      );
    }

    const sub = await store.getSubscriberById(subscriberId);
    if (!sub || !constantTimeEqual(manageToken, sub.manage_token)) {
      return jsonResponse(request, env, { ok: false, error: "Invalid subscriber credentials" }, 401);
    }

    let nextBlueprintJson = sub.blueprint_json;
    let nextHour = sub.delivery_hour;
    let nextTimezone = sub.timezone;
    let changed = false;

    if (body.blueprint !== undefined) {
      const bpCheck = sanitizeBlueprint(body.blueprint);
      if (!bpCheck.valid || !bpCheck.blueprint) {
        return jsonResponse(
          request,
          env,
          { ok: false, error: bpCheck.error || "Invalid blueprint" },
          bpCheck.statusCode || 400
        );
      }
      nextBlueprintJson = JSON.stringify(bpCheck.blueprint);
      changed = true;
    }

    if (body.delivery_hour !== undefined) {
      const hourCheck = validateDeliveryHour(body.delivery_hour);
      if (!hourCheck.valid) {
        return jsonResponse(request, env, { ok: false, error: hourCheck.error }, 400);
      }
      nextHour = hourCheck.hour;
      changed = true;
    }

    if (body.timezone !== undefined) {
      const tzCheck = validateTimezone(body.timezone);
      if (!tzCheck.valid) {
        return jsonResponse(request, env, { ok: false, error: tzCheck.error }, 400);
      }
      nextTimezone = tzCheck.normalized;
      changed = true;
    }

    if (!changed) {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "Provide at least one of blueprint, delivery_hour, or timezone" },
        400
      );
    }

    await store.updateSubscriberSettings(
      sub.id,
      nextBlueprintJson,
      nextHour,
      nextTimezone,
      new Date().toISOString()
    );
    return jsonResponse(request, env, { ok: true });
  }

  // 6a. DELETE /api/subscribe
  if (method === "DELETE" && path === "/api/subscribe") {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse(request, env, { ok: false, error: parsed.error }, parsed.status);
    }
    const subscriberId = String(parsed.data.subscriber_id || "").trim();
    const manageToken = String(parsed.data.manage_token || "").trim();
    if (!subscriberId || !manageToken) {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "subscriber_id and manage_token are required" },
        400
      );
    }

    const sub = await store.getSubscriberById(subscriberId);
    if (!sub || !constantTimeEqual(manageToken, sub.manage_token)) {
      return jsonResponse(request, env, { ok: false, error: "Invalid subscriber credentials" }, 401);
    }

    await store.deleteSubscriber(sub.id);
    return jsonResponse(request, env, { ok: true });
  }

  // 6b. GET /api/unsubscribe?token=<unsubscribe_token>
  if (method === "GET" && path === "/api/unsubscribe") {
    const token = String(url.searchParams.get("token") || "").trim();
    if (!token) {
      return htmlResponse(
        request,
        env,
        renderUnsubscribeHtml(
          "Missing Unsubscribe Token",
          "This unsubscribe link is incomplete. Please use the link from your Morning Gazette delivery email or unsubscribe from inside the web app."
        ),
        400
      );
    }

    const sub = await store.getSubscriberByUnsubscribeToken(token);
    if (!sub) {
      return htmlResponse(
        request,
        env,
        renderUnsubscribeHtml(
          "Already Unsubscribed",
          "This subscription was already removed or the link has expired.",
          "No further automatic Kindle deliveries will be sent."
        ),
        404
      );
    }

    await store.deleteSubscriber(sub.id);
    return htmlResponse(
      request,
      env,
      renderUnsubscribeHtml(
        "Unsubscribed Successfully",
        `Automatic daily Morning Gazette deliveries to ${sub.kindle_email} have been stopped and your subscriber record has been deleted.`,
        "You can re-enable automatic delivery anytime from Morning Gazette."
      ),
      200
    );
  }

  // 7a. GET /api/mock/outbox?subscriber_id=... (enabled in local mock & gmail-cli dev modes only)
  if (method === "GET" && path === "/api/mock/outbox") {
    if (provider !== "mock" && provider !== "gmail-cli") {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "Mock outbox is only available in local mock or gmail-cli mode" },
        404
      );
    }
    const subscriberId = String(url.searchParams.get("subscriber_id") || "").trim() || undefined;
    const deliveries = await store.listMockDeliveries(subscriberId, 25);
    return jsonResponse(request, env, { ok: true, deliveries });
  }

  // 7b. GET /api/mock/download?id=... (enabled in local mock & gmail-cli dev modes only)
  if (method === "GET" && path === "/api/mock/download") {
    if (provider !== "mock" && provider !== "gmail-cli") {
      return jsonResponse(
        request,
        env,
        { ok: false, error: "Mock download is only available in local mock or gmail-cli mode" },
        404
      );
    }
    const id = String(url.searchParams.get("id") || "").trim();
    if (!id) {
      return jsonResponse(request, env, { ok: false, error: "id query parameter is required" }, 400);
    }
    const rec = await store.getMockDeliveryById(id);
    if (!rec) {
      return jsonResponse(request, env, { ok: false, error: "Mock delivery not found" }, 404);
    }

    const bytes = base64ToUint8Array(rec.epub_base64);
    const bodyBuf = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(bodyBuf).set(bytes);
    const headers = buildCorsHeaders(request, env);
    headers.set("Content-Type", "application/epub+zip");
    headers.set(
      "Content-Disposition",
      `attachment; filename="${sanitizeFilename(rec.filename)}"`
    );
    headers.set("Content-Length", String(bytes.byteLength));
    headers.set("Cache-Control", "no-store");
    return new Response(bodyBuf, { status: 200, headers });
  }

  return jsonResponse(request, env, { ok: false, error: "Not found" }, 404);
}

const worker = {
  async fetch(request: Request, env: RelayEnv): Promise<Response> {
    return handleRequest(request, env);
  },

  async scheduled(
    event: { scheduledTime?: number; cron?: string },
    env: RelayEnv,
    ctx: { waitUntil(promise: Promise<unknown>): void }
  ): Promise<void> {
    const runDate = new Date(event.scheduledTime || Date.now());
    ctx.waitUntil(runScheduledDispatch(env, runDate));
  },
};

export default worker;
