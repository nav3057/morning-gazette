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

function decodeXmlEntities(s: string): string {
  return (s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = block.match(re);
  return m ? decodeXmlEntities(m[1]) : "";
}

function unwrapRedirectUrl(rawUrl: string): string {
  const u = (rawUrl || "").trim();
  if (!u) return "";
  try {
    const parsed = new URL(u);
    if (parsed.hostname.includes("bing.com") && parsed.searchParams.get("url")) {
      const target = parsed.searchParams.get("url") || "";
      if (/^https?:\/\//i.test(target)) return target;
    }
    return parsed.href;
  } catch {
    return u;
  }
}

interface LiveNewsItem {
  id: string;
  title: string;
  source: string;
  url: string;
  domain: string;
  topic_key: string;
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  full_text_allowed: boolean;
  content_type: "article";
  published_at: string;
  snippet: string;
  query_label?: string;
}

const LIVE_JUNK_RE =
  /\b(?:daily\s+deal|guitar\s+lessons|mukbang|promo\s+code|coupon\s+code|horoscope|astrology|wordle\s+hint|crossword|gift\s+guide|happy\s+holidays|merry\s+christmas|obituary|obituaries|donate\s+to\s+streetsblog)\b|\breplay\s*:/i;

const QUERY_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "news", "local", "city", "latest", "today", "update", "updates",
]);

function extractQueryTerms(query: string): string[] {
  return Array.from(
    new Set(
      (query || "")
        .toLowerCase()
        .replace(/\b(?:or|and|not)\b/g, " ")
        .match(/[a-z0-9\u00c0-\u024f]{3,}/g) || []
    )
  ).filter((w) => !QUERY_STOPWORDS.has(w));
}

function parseRssItems(
  xml: string,
  domain: string,
  queryLabel: string,
  maxItems: number,
  queryTerms: string[] = []
): LiveNewsItem[] {
  const nowMs = Date.now();
  const maxAgeMs = 72 * 3_600_000;
  const out: LiveNewsItem[] = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];

  for (let i = 0; i < itemMatches.length && out.length < maxItems; i += 1) {
    const blk = itemMatches[i];
    let title = extractXmlTag(blk, "title");
    const rawLink = extractXmlTag(blk, "link");
    const url = unwrapRedirectUrl(rawLink);
    let source = extractXmlTag(blk, "News:Source") || extractXmlTag(blk, "source");
    const pubRaw = extractXmlTag(blk, "pubDate");
    const snippet = extractXmlTag(blk, "description").slice(0, 420);

    if (!title || !url || !/^https?:\/\//i.test(url)) continue;
    // Strip trailing " - Source Name" from Google News titles if source wasn't parsed
    if (!source && title.includes(" - ")) {
      const idx = title.lastIndexOf(" - ");
      const tail = title.slice(idx + 3).trim();
      if (tail.length >= 2 && tail.length <= 45) {
        source = tail;
        title = title.slice(0, idx).trim();
      }
    }
    if (!source) {
      try {
        source = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        source = "Live News";
      }
    }
    if (LIVE_JUNK_RE.test(`${title} ${snippet}`)) continue;
    // Prevent Bing/Google fallback-to-top-news pollution: require at least 1 query term match
    if (queryTerms.length > 0) {
      const hay = `${title} ${snippet}`.toLowerCase();
      if (!queryTerms.some((t) => hay.includes(t))) continue;
    }

    const pubMs = pubRaw ? Date.parse(pubRaw) : NaN;
    if (Number.isNaN(pubMs)) continue;
    if (pubMs > nowMs + 3_600_000) continue; // Reject future-dated
    if (nowMs - pubMs > maxAgeMs) continue; // Strict 72h cap

    const publishedIso = new Date(pubMs).toISOString();
    out.push({
      id: `live_${domain}_${i}_${Math.abs(pubMs).toString(36)}`,
      title,
      source,
      url,
      domain,
      topic_key: `live_${domain}`,
      tier: "tier_2_trade",
      full_text_allowed: true,
      content_type: "article",
      published_at: publishedIso,
      snippet: snippet || title,
      query_label: queryLabel,
    });
  }
  return out;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function fetchRssWithTimeout(rssUrl: string, timeoutMs = 5500): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(rssUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept-Language": "en-US,en;q=0.9",
        Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
      },
    });
    if (!resp.ok) return "";
    return await resp.text();
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLiveNewsForQuery(
  query: string,
  domain: string,
  label: string,
  maxItems: number
): Promise<LiveNewsItem[]> {
  const cleanQ = query.trim().slice(0, 140);
  if (!cleanQ) return [];
  const qTerms = extractQueryTerms(cleanQ);
  // Primary: Google News RSS (fast, clean XML, fresh 3-day window for any city or niche beat)
  const gnewsUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
    `${cleanQ} when:3d`
  )}&hl=en-US&gl=US&ceid=US:en`;
  const gXml = await fetchRssWithTimeout(gnewsUrl, 5500);
  let items = gXml ? parseRssItems(gXml, domain, label, maxItems, qTerms) : [];

  // Fallback: Bing News RSS if Google News returned fewer than 3 items
  if (items.length < 3) {
    const bingUrl = `https://www.bing.com/news/search?q=${encodeURIComponent(
      cleanQ
    )}&format=rss&qft=interval%3d%227%22`;
    const bingXml = await fetchRssWithTimeout(bingUrl, 4500);
    if (bingXml) {
      const more = parseRssItems(bingXml, domain, label, maxItems, qTerms);
      const seen = new Set(items.map((x) => x.url));
      for (const m of more) {
        if (!seen.has(m.url) && items.length < maxItems) {
          seen.add(m.url);
          items.push(m);
        }
      }
    }
  }
  return items;
}

async function fetchLiveQuote(
  symbol: string
): Promise<{ symbol: string; price: string; change_pct: string; is_up: boolean } | null> {
  const sym = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9^.=_-]{1,12}$/.test(sym)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const resp = await fetch(
      `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=2d`,
      {
        signal: controller.signal,
        headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      chart?: {
        result?: Array<{
          meta?: { regularMarketPrice?: number; chartPreviousClose?: number; currency?: string };
        }>;
      };
    };
    const meta = data.chart?.result?.[0]?.meta;
    const price = Number(meta?.regularMarketPrice);
    const prev = Number(meta?.chartPreviousClose);
    if (!Number.isFinite(price) || price <= 0) return null;
    const pct = Number.isFinite(prev) && prev > 0 ? ((price - prev) / prev) * 100 : 0;
    const isUp = pct >= 0;
    const prefix = sym.startsWith("^") || sym.includes("=X") ? "" : "$";
    const formattedPrice =
      price >= 1000
        ? `${prefix}${Math.round(price).toLocaleString("en-US")}`
        : `${prefix}${price.toFixed(2)}`;
    const changePct = `${isUp ? "+" : ""}${pct.toFixed(2)}%`;
    return { symbol: sym, price: formattedPrice, change_pct: changePct, is_up: isUp };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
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

    if (request.method === "POST" && url.pathname === "/v1/fetch-news") {
      let body: {
        queries?: Array<{ query?: string; domain?: string; label?: string }>;
        maxPerQuery?: number;
      };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON body" }), { status: 400, headers });
      }
      const queries = Array.isArray(body.queries) ? body.queries.slice(0, 6) : [];
      if (queries.length === 0) {
        return new Response(JSON.stringify({ items: [], fetched_at: new Date().toISOString() }), {
          status: 200,
          headers,
        });
      }
      const maxPerQuery = Math.max(3, Math.min(12, Number(body.maxPerQuery || 8)));
      const batches = await Promise.all(
        queries.map((q) =>
          fetchLiveNewsForQuery(
            String(q?.query || ""),
            String(q?.domain || "world_markets").replace(/[^a-z0-9_]/gi, "_").toLowerCase() || "world_markets",
            String(q?.label || q?.query || "").slice(0, 60),
            maxPerQuery
          )
        )
      );
      const deduped: LiveNewsItem[] = [];
      const seenUrls = new Set<string>();
      for (const batch of batches) {
        for (const item of batch) {
          if (!seenUrls.has(item.url)) {
            seenUrls.add(item.url);
            deduped.push(item);
          }
        }
      }
      return new Response(
        JSON.stringify({
          items: deduped,
          query_count: queries.length,
          fetched_at: new Date().toISOString(),
        }),
        { status: 200, headers }
      );
    }

    if (request.method === "POST" && url.pathname === "/v1/quotes") {
      let body: { symbols?: string[] };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON body" }), { status: 400, headers });
      }
      const symbols = Array.isArray(body.symbols)
        ? Array.from(new Set(body.symbols.map((s) => String(s || "").trim().toUpperCase()).filter(Boolean))).slice(0, 15)
        : [];
      const results = await Promise.all(symbols.map((s) => fetchLiveQuote(s)));
      const quotes: Record<string, { price: string; change_pct: string; is_up: boolean }> = {};
      for (const r of results) {
        if (r) quotes[r.symbol] = { price: r.price, change_pct: r.change_pct, is_up: r.is_up };
      }
      return new Response(
        JSON.stringify({ quotes, fetched_at: new Date().toISOString() }),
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
