/**
 * Stateless House-Trial AI Proxy for The Morning Gazette (Cloudflare Worker).
 *
 * - Keeps GEMINI_API_KEY strictly server-side (Cloudflare Worker Secret).
 * - Enforces 3 free AI paper builds per anonymous user (30-day window, max 4 LLM
 *   calls per X-MG-Build-Id so a paper never cuts off halfway) and a hard global
 *   cap of 200 calls/day across all visitors.
 * - Returns HTTP 429 `{ code: "HOUSE_LIMIT_REACHED", scope: "user" | "global" }`
 *   when capped so the PWA smoothly prompts the reader to paste their own free
 *   Gemini/Groq/OpenRouter key (or continue in Local Key-Free Mode).
 */

export interface Env {
  GEMINI_API_KEY: string;
  MG_QUOTA: KVNamespace;
  TEST_MODE?: string;
  USER_FREE_BUILDS?: string;
  MAX_CALLS_PER_BUILD?: string;
  GLOBAL_DAILY_LIMIT?: string;
  ALLOWED_ORIGINS?: string;
}

const MODELS = [
  "gemini-3.1-flash-lite-preview",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
];

interface UserQuotaRecord {
  builds: Record<string, number>;
}

function corsHeaders(origin: string, allowedCsv: string): Record<string, string> {
  const allowed = allowedCsv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowOrigin =
    allowed.length === 0 || allowed.includes("*") || allowed.includes(origin)
      ? origin || "*"
      : allowed[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-MG-Client-Id, X-MG-Build-Id",
    "Vary": "Origin",
  };
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 24);
}

async function callUpstreamGemini(
  apiKey: string,
  model: string,
  prompt: string,
  temperature: number,
  maxOutputTokens: number
): Promise<Response> {
  const payload = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: "application/json",
      temperature,
      maxOutputTokens,
    },
  });
  const reqHeaders = {
    "Content-Type": "application/json",
    "x-goog-api-key": apiKey.trim(),
  };
  const aiStudioUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;
  const resp = await fetch(aiStudioUrl, { method: "POST", headers: reqHeaders, body: payload });
  if (!resp.ok && apiKey.trim().startsWith("AQ.") && (resp.status === 401 || resp.status === 403)) {
    const vertexUrl = `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(
      model
    )}:generateContent`;
    return fetch(vertexUrl, { method: "POST", headers: reqHeaders, body: payload });
  }
  return resp;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin") || "";
    const headers = {
      "Content-Type": "application/json",
      ...corsHeaders(origin, env.ALLOWED_ORIGINS || ""),
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/v1/health") {
      const today = new Date().toISOString().slice(0, 10);
      const gCount = Number((await env.MG_QUOTA.get(`g:${today}`)) || 0);
      const globalLimit = Math.max(10, Number(env.GLOBAL_DAILY_LIMIT || 200));
      const userFreeBuilds = Math.max(1, Number(env.USER_FREE_BUILDS || 3));
      const isTestMode = String(env.TEST_MODE || "").toLowerCase() === "true";
      return new Response(
        JSON.stringify({
          ok: Boolean(env.GEMINI_API_KEY),
          key_configured: Boolean(env.GEMINI_API_KEY),
          test_mode: isTestMode,
          user_free_builds: userFreeBuilds,
          global_daily_limit: globalLimit,
          global_calls_today: gCount,
          global_calls_remaining: isTestMode ? "unlimited_test_mode" : Math.max(0, globalLimit - gCount),
        }),
        { status: 200, headers }
      );
    }

    if (request.method !== "POST" || url.pathname !== "/v1/generate") {
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers });
    }

    if (!env.GEMINI_API_KEY) {
      return new Response(
        JSON.stringify({ code: "HOUSE_LIMIT_REACHED", error: "House proxy key not configured" }),
        { status: 503, headers }
      );
    }

    const isTestMode = String(env.TEST_MODE || "").toLowerCase() === "true";
    const userFreeBuilds = Math.max(1, Number(env.USER_FREE_BUILDS || 3));
    const maxCallsPerBuild = Math.max(1, Number(env.MAX_CALLS_PER_BUILD || 4));
    const globalLimit = Math.max(10, Number(env.GLOBAL_DAILY_LIMIT || 200));
    const today = new Date().toISOString().slice(0, 10);

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const clientId = (request.headers.get("X-MG-Client-Id") || "").slice(0, 64);
    const buildId =
      (request.headers.get("X-MG-Build-Id") || "").trim().slice(0, 64) ||
      `single_${Date.now().toString(36)}`;

    const userHash = await sha256Hex(`${ip}:${clientId}`);
    const userKey = `ub:${userHash}`;
    const globalKey = `g:${today}`;

    const [uRaw, gRaw] = await Promise.all([
      env.MG_QUOTA.get(userKey),
      env.MG_QUOTA.get(globalKey),
    ]);

    let record: UserQuotaRecord = { builds: {} };
    if (uRaw) {
      try {
        const parsed = JSON.parse(uRaw) as Partial<UserQuotaRecord>;
        if (parsed && typeof parsed.builds === "object" && parsed.builds) {
          record = { builds: parsed.builds };
        }
      } catch {
        record = { builds: {} };
      }
    }

    const gCount = Number(gRaw || 0);
    const existingBuildCalls = Number(record.builds[buildId] || 0);
    const distinctBuildsUsed = Object.keys(record.builds).length;
    const isNewBuild = !(buildId in record.builds);

    if (!isTestMode && isNewBuild && distinctBuildsUsed >= userFreeBuilds) {
      return new Response(
        JSON.stringify({
          code: "HOUSE_LIMIT_REACHED",
          scope: "user",
          limit: userFreeBuilds,
          remaining_free_builds: 0,
          message: `You've used all ${userFreeBuilds} complimentary AI-edited editions. Add your own API key in the Editor's Desk to continue.`,
        }),
        { status: 429, headers }
      );
    }

    if (!isTestMode && !isNewBuild && existingBuildCalls >= maxCallsPerBuild) {
      return new Response(
        JSON.stringify({
          code: "HOUSE_LIMIT_REACHED",
          scope: "user",
          limit: maxCallsPerBuild,
          remaining_free_builds: Math.max(0, userFreeBuilds - distinctBuildsUsed),
          message: "Complimentary call budget reached for this edition.",
        }),
        { status: 429, headers }
      );
    }

    if (!isTestMode && gCount >= globalLimit) {
      return new Response(
        JSON.stringify({
          code: "HOUSE_LIMIT_REACHED",
          scope: "global",
          limit: globalLimit,
          message: `Today's complimentary AI edition pool (${globalLimit} calls/day) has reached capacity. Add your own API key in the Editor's Desk to continue.`,
        }),
        { status: 429, headers }
      );
    }

    let body: { prompt?: string; temperature?: number; maxOutputTokens?: number };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), { status: 400, headers });
    }

    const prompt = String(body.prompt || "").trim();
    if (!prompt || prompt.length > 180_000) {
      return new Response(
        JSON.stringify({
          error: `Prompt missing or too large (${prompt.length} chars, max 180000)`,
        }),
        {
          status: 400,
          headers,
        }
      );
    }

    // Record build usage (30-day TTL per user) and global daily usage (36-hour TTL)
    record.builds[buildId] = existingBuildCalls + 1;
    const updatedDistinctBuilds = Object.keys(record.builds).length;
    await Promise.all([
      env.MG_QUOTA.put(userKey, JSON.stringify(record), { expirationTtl: 2_592_000 }),
      env.MG_QUOTA.put(globalKey, String(gCount + 1), { expirationTtl: 129_600 }),
    ]);

    let lastStatus = 502;
    let lastErr = "Upstream Gemini call failed";
    for (const model of MODELS) {
      const resp = await callUpstreamGemini(
        env.GEMINI_API_KEY,
        model,
        prompt,
        typeof body.temperature === "number" ? body.temperature : 0.4,
        Math.min(16384, Number(body.maxOutputTokens || 8192))
      );
      if (!resp.ok) {
        lastStatus = resp.status;
        lastErr = (await resp.text()).slice(0, 200);
        if (resp.status === 429 || resp.status === 404 || resp.status === 503) continue;
        break;
      }
      const data = (await resp.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
      };
      const parts = data.candidates?.[0]?.content?.parts || [];
      const text =
        parts
          .filter((p) => !p.thought && typeof p.text === "string")
          .map((p) => p.text)
          .join("") || parts.map((p) => p.text || "").join("");

      return new Response(
        JSON.stringify({
          text,
          model,
          remaining_free_builds: Math.max(0, userFreeBuilds - updatedDistinctBuilds),
          global_calls_remaining: Math.max(0, globalLimit - (gCount + 1)),
        }),
        { status: 200, headers }
      );
    }

    return new Response(JSON.stringify({ error: lastErr }), { status: lastStatus, headers });
  },
};
