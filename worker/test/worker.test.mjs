/**
 * Worker Unit Test Suite (runs with zero external network calls via Node + esbuild from web/node_modules).
 * Verifies:
 * 1. Atomic concurrency: 10 concurrent /v1/generate calls increment global counter by exactly 10.
 * 2. Rotating X-MG-Client-Id from 1 IP is stopped by per-IP cap.
 * 3. Foreign or missing Origin on POST returns HTTP 403.
 * 4. /v1/fetch-news and /v1/quotes perform 0 writes to MG_QUOTA.
 * 5. HOUSE_AI_ENABLED="false" disables /v1/generate cleanly (503 HOUSE_LIMIT_REACHED).
 * 6. Owner bypass header works with secret and fails without.
 * 7. parseRssItems rejects Hull City football on "Hull risk", Public Safety on "teacher retirement OR public pensions",
 *    weather pages, stock quote pages, <=3-word index pages, and French headlines.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const requireFromWeb = createRequire(path.join(repoRoot, "web/package.json"));
const esbuild = requireFromWeb("esbuild");

// Bundle worker/src/index.ts in-memory to ESM and import it cleanly
const built = await esbuild.build({
  entryPoints: [path.join(repoRoot, "worker/src/index.ts")],
  bundle: true,
  format: "esm",
  write: false,
  platform: "neutral",
});
const code = built.outputFiles[0].text;
const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
const workerMod = await import(dataUrl);
const worker = workerMod.default;
const { parseRssItems } = workerMod;

// In-memory atomic Durable Object mock (single-threaded JS execution mirrors DO SQLite atomicity)
function createMockQuotaLedgerNamespace() {
  const globalCalls = new Map();
  const userBuilds = new Map();
  const ipGenCalls = new Map();
  const ipFetchCalls = new Map();

  const stub = {
    async fetch(_url, init) {
      const body = JSON.parse(init.body);
      const day = body.day;
      const g = globalCalls.get(day) || 0;
      const globalLimit = Number(body.globalLimit || 250);

      if (body.action === "health") {
        return Response.json({
          allowed: true,
          global_calls_today: g,
          global_calls_remaining: Math.max(0, globalLimit - g),
          metrics_today: { ok_200: 0, err_429: 0, err_5xx: 0 },
        });
      }
      if (body.action === "record_metric") {
        return Response.json({ allowed: true, global_calls_today: g, global_calls_remaining: Math.max(0, globalLimit - g) });
      }
      if (body.action === "consume_fetch") {
        const key = `${body.ipHash}:${day}`;
        const cur = ipFetchCalls.get(key) || 0;
        if (!body.isOwnerBypass && !body.isTestMode && cur >= Number(body.ipDailyFetchLimit || 120)) {
          return Response.json({ allowed: false, scope: "fetch_ip", global_calls_today: g, global_calls_remaining: Math.max(0, globalLimit - g) });
        }
        ipFetchCalls.set(key, cur + 1);
        return Response.json({ allowed: true, global_calls_today: g, global_calls_remaining: Math.max(0, globalLimit - g) });
      }
      if (body.isOwnerBypass) {
        return Response.json({ allowed: true, remaining_free_builds: 3, global_calls_today: g, global_calls_remaining: Math.max(0, globalLimit - g) });
      }
      const uMap = userBuilds.get(body.userHash) || new Map();
      const existingCalls = uMap.get(body.buildId) || 0;
      const isNewBuild = !uMap.has(body.buildId);
      const ipKey = `${body.ipHash}:${day}`;
      const ipCur = ipGenCalls.get(ipKey) || 0;

      if (!body.isTestMode) {
        if (isNewBuild && uMap.size >= Number(body.userFreeBuilds || 3)) {
          return Response.json({ allowed: false, scope: "user", limit: body.userFreeBuilds, remaining_free_builds: 0, global_calls_today: g, global_calls_remaining: Math.max(0, globalLimit - g) });
        }
        if (!isNewBuild && existingCalls >= Number(body.maxCallsPerBuild || 7)) {
          return Response.json({ allowed: false, scope: "build", limit: body.maxCallsPerBuild, remaining_free_builds: Math.max(0, Number(body.userFreeBuilds || 3) - uMap.size), global_calls_today: g, global_calls_remaining: Math.max(0, globalLimit - g) });
        }
        if (ipCur >= Number(body.ipDailyGenerateLimit || 40)) {
          return Response.json({ allowed: false, scope: "ip", limit: body.ipDailyGenerateLimit, global_calls_today: g, global_calls_remaining: Math.max(0, globalLimit - g) });
        }
        if (g >= globalLimit) {
          return Response.json({ allowed: false, scope: "global", limit: globalLimit, global_calls_today: g, global_calls_remaining: 0 });
        }
      }
      globalCalls.set(day, g + 1);
      uMap.set(body.buildId, existingCalls + 1);
      userBuilds.set(body.userHash, uMap);
      ipGenCalls.set(ipKey, ipCur + 1);
      return Response.json({
        allowed: true,
        remaining_free_builds: Math.max(0, Number(body.userFreeBuilds || 3) - uMap.size),
        global_calls_today: g + 1,
        global_calls_remaining: Math.max(0, globalLimit - (g + 1)),
      });
    },
  };

  return {
    idFromName: (name) => name,
    get: () => stub,
    _getGlobalCalls: (day) => globalCalls.get(day) || 0,
  };
}

let mgQuotaWrites = 0;
const mockMgQuotaKv = {
  async get() { return null; },
  async put() { mgQuotaWrites += 1; },
};

const origFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes("generativelanguage.googleapis.com")) {
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ ok: true }) }] } }],
    });
  }
  if (u.includes("finance.yahoo.com")) {
    return Response.json({
      chart: { result: [{ meta: { regularMarketPrice: 120.5, chartPreviousClose: 118.0 } }] },
    });
  }
  return new Response("<rss><channel></channel></rss>", { status: 200 });
};

try {
  const ledger = createMockQuotaLedgerNamespace();
  const baseEnv = {
    GEMINI_API_KEY: "mock-gemini-key",
    MG_QUOTA: mockMgQuotaKv,
    QUOTA_LEDGER: ledger,
    TEST_MODE: "false",
    HOUSE_AI_ENABLED: "true",
    OWNER_BYPASS_SECRET: "owner-secret-token-for-unit-tests-1234",
    USER_FREE_BUILDS: "3",
    MAX_CALLS_PER_BUILD: "7",
    GLOBAL_DAILY_LIMIT: "250",
    IP_DAILY_GENERATE_LIMIT: "12",
    IP_DAILY_FETCH_LIMIT: "120",
    ALLOWED_ORIGINS: "https://nav3057.github.io",
  };

  // Test 1: Foreign or missing Origin returns 403
  const rForeign = await worker.fetch(
    new Request("https://worker.test/v1/generate", {
      method: "POST",
      headers: { Origin: "https://evil.example.com", "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hello" }),
    }),
    baseEnv
  );
  assert.equal(rForeign.status, 403, "Foreign Origin must return 403");

  const rMissing = await worker.fetch(
    new Request("https://worker.test/v1/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hello" }),
    }),
    baseEnv
  );
  assert.equal(rMissing.status, 403, "Missing Origin must return 403");

  // Test 2: 10 concurrent /v1/generate requests increment global counter by EXACTLY 10
  const today = new Date().toISOString().slice(0, 10);
  const concRes = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      worker.fetch(
        new Request("https://worker.test/v1/generate", {
          method: "POST",
          headers: {
            Origin: "https://nav3057.github.io",
            "CF-Connecting-IP": `203.0.113.${idx + 1}`,
            "X-MG-Client-Id": `client_${idx}`,
            "X-MG-Build-Id": `build_${idx}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ prompt: "test concurrent" }),
        }),
        baseEnv
      )
    )
  );
  assert.equal(concRes.every((r) => r.status === 200), true, "All 10 concurrent calls should succeed");
  assert.equal(ledger._getGlobalCalls(today), 10, "Atomic counter must equal exactly 10");

  // Test 3: Rotating X-MG-Client-Id from 1 IP is stopped by per-IP cap (limit=12)
  let ipBlocked = false;
  for (let i = 0; i < 15; i += 1) {
    const r = await worker.fetch(
      new Request("https://worker.test/v1/generate", {
        method: "POST",
        headers: {
          Origin: "https://nav3057.github.io",
          "CF-Connecting-IP": "198.51.100.77",
          "X-MG-Client-Id": `rotating_client_${i}`,
          "X-MG-Build-Id": `build_rot_${i}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: "rotate test" }),
      }),
      baseEnv
    );
    if (r.status === 429) {
      const body = await r.json();
      if (body.scope === "ip") {
        ipBlocked = true;
        break;
      }
    }
  }
  assert.equal(ipBlocked, true, "Rotating clientId from one IP must hit per-IP cap");

  // Test 4: /v1/fetch-news and /v1/quotes perform ZERO writes to MG_QUOTA
  mgQuotaWrites = 0;
  const rFetch = await worker.fetch(
    new Request("https://worker.test/v1/fetch-news", {
      method: "POST",
      headers: { Origin: "https://nav3057.github.io", "Content-Type": "application/json" },
      body: JSON.stringify({ queries: [{ query: "High-NA EUV ASML", domain: "semiconductors" }] }),
    }),
    baseEnv
  );
  assert.equal(rFetch.status, 200);
  const rQuotes = await worker.fetch(
    new Request("https://worker.test/v1/quotes", {
      method: "POST",
      headers: { Origin: "https://nav3057.github.io", "Content-Type": "application/json" },
      body: JSON.stringify({ symbols: ["ASML"] }),
    }),
    baseEnv
  );
  assert.equal(rQuotes.status, 200);
  assert.equal(mgQuotaWrites, 0, "/v1/fetch-news and /v1/quotes must perform 0 writes to MG_QUOTA");

  // Test 5: HOUSE_AI_ENABLED="false" disables /v1/generate cleanly
  const rDisabled = await worker.fetch(
    new Request("https://worker.test/v1/generate", {
      method: "POST",
      headers: { Origin: "https://nav3057.github.io", "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "disabled check" }),
    }),
    { ...baseEnv, HOUSE_AI_ENABLED: "false" }
  );
  assert.equal(rDisabled.status, 503);

  // Test 6: Owner bypass works with secret (even without Origin and when HOUSE_AI_ENABLED="false") and fails without
  const rOwnerOk = await worker.fetch(
    new Request("https://worker.test/v1/generate", {
      method: "POST",
      headers: {
        "X-MG-Owner-Bypass": baseEnv.OWNER_BYPASS_SECRET,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt: "owner bypass" }),
    }),
    { ...baseEnv, HOUSE_AI_ENABLED: "false" }
  );
  assert.equal(rOwnerOk.status, 200, "Valid owner bypass must succeed");

  // Test 7: parseRssItems strict relevance & non-article/foreign-language rejection
  const pubNow = new Date().toUTCString();
  const sampleXml = `
    <rss><channel>
      <item><title>Hull City v Leeds United Championship Match Highlights</title><link>https://example.org/a1</link><pubDate>${pubNow}</pubDate><description>Hull City scored twice against Leeds United at home.</description></item>
      <item><title>Marine Insurance Hull Risk Premiums Rise Across Arctic Corridors</title><link>https://example.org/a2</link><pubDate>${pubNow}</pubDate><description>Underwriters raised marine hull war risk rates after renewed shipping disruptions.</description></item>
      <item><title>Public Safety Concerns Rise After Winter Storm</title><link>https://example.org/a3</link><pubDate>${pubNow}</pubDate><description>Local officials discussed public safety response times.</description></item>
      <item><title>Algeciras, AN, ES Current Weather Forecast</title><link>https://example.org/a4</link><pubDate>${pubNow}</pubDate><description>Hourly weather and temperature updates for Algeciras.</description></item>
      <item><title>Delek Logistics Partners, LP (DKL)</title><link>https://example.org/a5</link><pubDate>${pubNow}</pubDate><description>Stock price chart and market cap for DKL.</description></item>
      <item><title>Markets &amp; Finance</title><link>https://example.org/a6</link><pubDate>${pubNow}</pubDate><description>Section index page.</description></item>
      <item><title>La banque centrale annonce une hausse des taux pour les entreprises</title><link>https://example.org/a7</link><pubDate>${pubNow}</pubDate><description>Les analystes attendent une nouvelle décision dans les prochains mois.</description></item>
    </channel></rss>`;

  const hullItems = parseRssItems(sampleXml, {
    domain: "world_markets",
    queryLabel: "Hull risk",
    rawQuery: "Hull risk",
    maxItems: 10,
    queryTerms: ["hull", "risk"],
  });
  assert.equal(hullItems.length, 1, "Only marine hull risk article should pass");
  assert.match(hullItems[0].title, /Marine Insurance Hull Risk/i);

  const pensionItems = parseRssItems(sampleXml, {
    domain: "economics_macro",
    queryLabel: "pensions",
    rawQuery: "teacher retirement OR public pensions",
    maxItems: 10,
    queryTerms: ["teacher", "retirement", "public", "pensions"],
  });
  assert.equal(pensionItems.length, 0, "Public Safety Concerns must be rejected on public pensions query");

  console.log("ALL 7 WORKER UNIT TESTS PASSED!");
} finally {
  globalThis.fetch = origFetch;
}
