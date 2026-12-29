#!/usr/bin/env node
/**
 * Morning Gazette — Automated 10-Persona Muse-Rubric Benchmark Harness
 *
 * Runs the real TypeScript onboarding + compilation pipeline from `web/src/`
 * inside an isolated per-persona browser shim (mock window, localStorage,
 * IndexedDB, and relative-asset fetch interceptor) via Vite's SSR loader
 * (`web/node_modules/vite`), requiring ZERO additional npm dependencies.
 *
 * Usage:
 *   node scripts/eval_personas.mjs --help
 *   node scripts/eval_personas.mjs --run-label iter1 --proxy-url https://<worker> --out /tmp/iter1.json
 *   node scripts/eval_personas.mjs --deterministic-only --personas M1
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const WEB_DIR = path.join(REPO_ROOT, "web");
const WEB_PUBLIC_DIR = path.join(WEB_DIR, "public");
const DEFAULT_CONFIG_PATH = path.join(__dirname, "eval_personas_config.json");

const GEMINI_FALLBACK_MODELS = [
  "gemini-3.1-flash-lite-preview",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3-flash-preview",
  "gemini-2.5-flash-lite",
];

// ---------------------------------------------------------------------------
// CLI Argument Parsing
// ---------------------------------------------------------------------------

function printHelp() {
  const help = `
Morning Gazette — 10-Persona Muse-Rubric Benchmark Harness

USAGE:
  node scripts/eval_personas.mjs [options]

OPTIONS:
  --run-label <label>        Label for this benchmark run (default: "eval")
  --out <path>               Write full audit JSON report to <path>
  --prev <path>              Previous audit JSON to compute Score Delta against
  --proxy-url <url>          Cloudflare Worker base URL (sets VITE_HOUSE_AI_PROXY_URL)
  --api-key <key>            Optional direct Gemini API key (overrides GEMINI_API_KEY env)
  --personas <csv>           Optional comma-separated subset of IDs (e.g. M1,M2,N1)
  --pace-ms <ms>             Optional delay in ms between personas to stay under RPM caps
  --deterministic-only       Skip all LLM calls (build + judge); run deterministic checks only
  --export-editions <path>   Export generated editions (.json bundle or directory of <id>.json)
  --config <path>            Persona config JSON path (default: scripts/eval_personas_config.json)
  --verbose                  Emit per-step progress logs to stderr
  --help, -h                 Show this help message and exit

RUBRIC (/100):
  Deterministic (40): Freshness/20 + Exclusions-Language-City/10 + Trust/10
  LLM Judge (60, T=0): Strict Relevance/30 + Strict Bio Coverage/20 + IC/10 (Interconn 1-5 + Click 1-5)

EXAMPLES:
  node scripts/eval_personas.mjs --deterministic-only --personas M1
  node scripts/eval_personas.mjs --run-label iter1 --proxy-url https://your-worker.workers.dev \\
    --out eval_iter1.json --export-editions eval_iter1_editions.json
  node scripts/eval_personas.mjs --run-label iter2 --prev eval_iter1.json \\
    --proxy-url https://your-worker.workers.dev --out eval_iter2.json
`.trim();
  process.stdout.write(`${help}\n`);
}

function parseCliArgs(argv) {
  const opts = {
    runLabel: "eval",
    outPath: "",
    prevPath: "",
    proxyUrl: process.env.VITE_HOUSE_AI_PROXY_URL || "",
    apiKey: process.env.GEMINI_API_KEY || "",
    personasFilter: null,
    paceMs: 0,
    deterministicOnly: false,
    exportEditionsPath: "",
    configPath: DEFAULT_CONFIG_PATH,
    verbose: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextVal = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      i += 1;
      return argv[i];
    };

    switch (arg) {
      case "--help":
      case "-h":
        opts.help = true;
        break;
      case "--run-label":
        opts.runLabel = nextVal().trim() || "eval";
        break;
      case "--out":
        opts.outPath = path.resolve(process.cwd(), nextVal());
        break;
      case "--prev":
        opts.prevPath = path.resolve(process.cwd(), nextVal());
        break;
      case "--proxy-url":
        opts.proxyUrl = nextVal().trim().replace(/\/+$/, "");
        break;
      case "--api-key":
        opts.apiKey = nextVal().trim();
        break;
      case "--personas":
        opts.personasFilter = nextVal()
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean);
        break;
      case "--pace-ms":
        opts.paceMs = Math.max(0, Number(nextVal()) || 0);
        break;
      case "--deterministic-only":
        opts.deterministicOnly = true;
        break;
      case "--export-editions":
        opts.exportEditionsPath = path.resolve(process.cwd(), nextVal());
        break;
      case "--config":
        opts.configPath = path.resolve(process.cwd(), nextVal());
        break;
      case "--verbose":
        opts.verbose = true;
        break;
      default:
        if (arg.startsWith("--")) {
          throw new Error(`Unknown flag: ${arg}. Run with --help for usage.`);
        }
        break;
    }
  }
  return opts;
}

// ---------------------------------------------------------------------------
// Isolated Per-Persona Browser Shim (window, localStorage, IndexedDB, fetch)
// ---------------------------------------------------------------------------

class MemoryStorage {
  constructor() {
    this._map = new Map();
  }
  get length() {
    return this._map.size;
  }
  key(index) {
    return Array.from(this._map.keys())[index] ?? null;
  }
  getItem(k) {
    return this._map.has(String(k)) ? this._map.get(String(k)) : null;
  }
  setItem(k, v) {
    this._map.set(String(k), String(v));
  }
  removeItem(k) {
    this._map.delete(String(k));
  }
  clear() {
    this._map.clear();
  }
}

class MockIndexedDB {
  constructor() {
    this._dbs = new Map();
  }

  resetAllStores() {
    for (const db of this._dbs.values()) {
      for (const store of db._stores.values()) {
        store.data.clear();
      }
    }
  }

  open(name) {
    const req = {
      result: null,
      error: null,
      onupgradeneeded: null,
      onsuccess: null,
      onerror: null,
    };

    let db = this._dbs.get(name);
    const isNew = !db;
    if (!db) {
      const stores = new Map();
      db = {
        name,
        _stores: stores,
        objectStoreNames: {
          contains(storeName) {
            return stores.has(storeName);
          },
        },
        createObjectStore(storeName, options = {}) {
          const entry = {
            keyPath: options.keyPath || "id",
            data: new Map(),
          };
          stores.set(storeName, entry);
          return entry;
        },
        transaction(storeName) {
          const tx = {
            oncomplete: null,
            onerror: null,
            error: null,
            objectStore(nameArg) {
              const sName = nameArg || storeName;
              const store = stores.get(sName);
              if (!store) {
                throw new Error(`MockIndexedDB: unknown store "${sName}"`);
              }
              const completeSoon = () => {
                queueMicrotask(() => {
                  if (typeof tx.oncomplete === "function") tx.oncomplete();
                });
              };
              return {
                get(key) {
                  const getReq = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    const val = store.data.get(String(key));
                    getReq.result = val === undefined ? undefined : structuredClone(val);
                    if (typeof getReq.onsuccess === "function") getReq.onsuccess();
                  });
                  return getReq;
                },
                getAll() {
                  const allReq = { result: [], error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    allReq.result = Array.from(store.data.values()).map((v) => structuredClone(v));
                    if (typeof allReq.onsuccess === "function") allReq.onsuccess();
                  });
                  return allReq;
                },
                put(value) {
                  const keyVal = String(value?.[store.keyPath] ?? "");
                  store.data.set(keyVal, structuredClone(value));
                  completeSoon();
                  return { result: keyVal };
                },
                delete(key) {
                  store.data.delete(String(key));
                  completeSoon();
                  return {};
                },
                clear() {
                  store.data.clear();
                  completeSoon();
                  return {};
                },
              };
            },
          };
          return tx;
        },
      };
      this._dbs.set(name, db);
    }

    queueMicrotask(() => {
      req.result = db;
      if (isNew && typeof req.onupgradeneeded === "function") {
        req.onupgradeneeded({ target: req });
      }
      if (typeof req.onsuccess === "function") {
        req.onsuccess({ target: req });
      }
    });

    return req;
  }
}

function createFetchTelemetry() {
  return {
    local_asset_reads: 0,
    fetch_news_calls: 0,
    fetch_news_items: 0,
    quotes_calls: 0,
    quotes_returned: 0,
    generate_calls: 0,
    open_meteo_calls: 0,
    external_other_calls: 0,
    external_errors: [],
  };
}

function installBrowserEnvironment(webPublicDir) {
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const mockIdb = new MockIndexedDB();
  const cacheMap = new Map();

  const mockWindow = {
    location: {
      origin: "http://localhost:4173",
      href: "http://localhost:4173/",
      pathname: "/",
      hash: "",
      search: "",
    },
    localStorage,
    sessionStorage,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    caches: {
      async keys() {
        return Array.from(cacheMap.keys());
      },
      async delete(name) {
        return cacheMap.delete(name);
      },
    },
    navigator: {
      userAgent: "MorningGazetteEvalHarness/1.0",
    },
  };

  globalThis.window = mockWindow;
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.indexedDB = mockIdb;

  const realFetch = globalThis.fetch.bind(globalThis);
  const publicFileCache = new Map();
  let activeTelemetry = createFetchTelemetry();

  const readPublicAsset = (relPath) => {
    const cleanRel = relPath.replace(/^\/+/, "").split("?")[0];
    const resolved = path.resolve(webPublicDir, cleanRel);
    if (!resolved.startsWith(webPublicDir + path.sep) && resolved !== webPublicDir) {
      return null;
    }
    if (!publicFileCache.has(resolved)) {
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        return null;
      }
      publicFileCache.set(resolved, fs.readFileSync(resolved, "utf-8"));
    }
    return publicFileCache.get(resolved);
  };

  const resolveLocalRelativePath = (urlStr) => {
    const trimmed = String(urlStr || "").trim();
    if (trimmed.startsWith("./")) return trimmed.slice(2);
    if (trimmed.startsWith("/")) return trimmed.slice(1);
    if (trimmed.startsWith("http://localhost:4173/")) {
      return trimmed.slice("http://localhost:4173/".length);
    }
    if (trimmed === "daily_pool.json" || trimmed === "sources_catalog.json") {
      return trimmed;
    }
    return null;
  };

  globalThis.fetch = async (input, init) => {
    const urlStr =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : String(input?.url || "");

    const localRel = resolveLocalRelativePath(urlStr);
    if (localRel !== null) {
      activeTelemetry.local_asset_reads += 1;
      const body = readPublicAsset(localRel);
      if (body === null) {
        return new Response(JSON.stringify({ error: `Local asset not found: ${localRel}` }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Track external API calls without blocking or mutating caller's response stream
    if (urlStr.includes("/v1/fetch-news")) activeTelemetry.fetch_news_calls += 1;
    else if (urlStr.includes("/v1/quotes")) activeTelemetry.quotes_calls += 1;
    else if (urlStr.includes("/v1/generate") || urlStr.includes(":generateContent")) {
      activeTelemetry.generate_calls += 1;
    } else if (urlStr.includes("open-meteo.com")) activeTelemetry.open_meteo_calls += 1;
    else activeTelemetry.external_other_calls += 1;

    try {
      const resp = await realFetch(input, init);
      if (!resp.ok) {
        activeTelemetry.external_errors.push(`${resp.status} ${urlStr.slice(0, 120)}`);
      } else if (urlStr.includes("/v1/fetch-news")) {
        try {
          const data = await resp.clone().json();
          if (Array.isArray(data?.items)) {
            activeTelemetry.fetch_news_items += data.items.length;
          }
        } catch {
          // ignore telemetry parse errors
        }
      } else if (urlStr.includes("/v1/quotes")) {
        try {
          const data = await resp.clone().json();
          if (data?.quotes && typeof data.quotes === "object") {
            activeTelemetry.quotes_returned += Object.keys(data.quotes).length;
          }
        } catch {
          // ignore
        }
      }
      return resp;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      activeTelemetry.external_errors.push(`ERR ${urlStr.slice(0, 100)}: ${msg.slice(0, 80)}`);
      throw err;
    }
  };

  return {
    realFetch,
    readPublicAsset,
    resetForPersona() {
      localStorage.clear();
      sessionStorage.clear();
      cacheMap.clear();
      mockIdb.resetAllStores();
      activeTelemetry = createFetchTelemetry();
    },
    getTelemetry() {
      return structuredClone(activeTelemetry);
    },
  };
}

// ---------------------------------------------------------------------------
// Load TypeScript App Modules via Vite SSR (Zero New Dependencies)
// ---------------------------------------------------------------------------

async function loadAppModules(proxyUrl) {
  const viteEntry = path.join(WEB_DIR, "node_modules", "vite", "dist", "node", "index.js");
  if (!fs.existsSync(viteEntry)) {
    throw new Error(
      `Vite not found at ${viteEntry}. Run "cd web && npm install" first.`
    );
  }
  const { createServer } = await import(pathToFileURL(viteEntry).href);

  const normalizedProxy = (proxyUrl || "").trim().replace(/\/+$/, "");
  process.env.VITE_HOUSE_AI_PROXY_URL = normalizedProxy;

  const vite = await createServer({
    root: WEB_DIR,
    configFile: false,
    envFile: false,
    plugins: [
      {
        name: "mg-eval-harness-env",
        configResolved(config) {
          config.env = {
            ...config.env,
            VITE_HOUSE_AI_PROXY_URL: normalizedProxy,
          };
        },
      },
    ],
    define: {
      "import.meta.env.VITE_HOUSE_AI_PROXY_URL": JSON.stringify(normalizedProxy),
    },
    server: {
      middlewareMode: true,
      hmr: false,
      ws: false,
    },
    logLevel: "error",
    optimizeDeps: {
      noDiscovery: true,
    },
  });

  const [blueprintMod, dbMod, geminiMod, resumeMod, pipelineMod] = await Promise.all([
    vite.ssrLoadModule("/src/schema/blueprint.ts"),
    vite.ssrLoadModule("/src/storage/db.ts"),
    vite.ssrLoadModule("/src/engine/geminiClient.ts"),
    vite.ssrLoadModule("/src/onboarding/resumePdf.ts"),
    vite.ssrLoadModule("/src/engine/pipeline.ts"),
  ]);

  return { vite, blueprintMod, dbMod, geminiMod, resumeMod, pipelineMod };
}

// ---------------------------------------------------------------------------
// Text / Matching Utilities
// ---------------------------------------------------------------------------

function round1(n) {
  return Math.round(n * 10) / 10;
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function escapeRegExp(s) {
  return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wordBoundaryMatches(text, term) {
  const clean = String(term || "").trim();
  if (!clean) return false;
  const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(clean)}(?![a-z0-9])`, "i");
  return re.test(String(text || ""));
}

function normalizeHeadline(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201C\u201D'"`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function flattenEditionStories(edition) {
  const stories = [];
  let seq = 1;
  for (const sec of edition?.sections || []) {
    if (sec.kind && sec.kind !== "news") continue;
    for (const art of sec.articles || []) {
      stories.push({
        story_id: `S${seq}`,
        section_slug: sec.slug,
        section_title: sec.title,
        section_is_outside_bubble:
          sec.slug === "outside_bubble" || Boolean(sec.is_outside_bubble_section),
        article: art,
      });
      seq += 1;
    }
  }
  return stories;
}

// ---------------------------------------------------------------------------
// Deterministic Rubric 1: Freshness (/20)
// ---------------------------------------------------------------------------

function scoreFreshness(edition) {
  const stories = flattenEditionStories(edition);
  const total = stories.length;
  const compiledMs = edition?.compiled_at ? Date.parse(edition.compiled_at) : NaN;
  const evalNowMs = Number.isFinite(compiledMs) ? compiledMs : Date.now();
  const futureToleranceMs = 10 * 60 * 1000; // 10 min clock skew tolerance

  if (total === 0) {
    return {
      score: 0,
      max: 20,
      total: 0,
      fresh_le_72h: 0,
      stale_gt_72h: 0,
      undated_count: 0,
      future_dated_count: 0,
      lead_headline: null,
      lead_age_hours: null,
      lead_over_24h_cap_applied: false,
      hard_fails: ["EMPTY"],
      flags: ["no_stories_generated"],
      stale_stories: [],
      future_stories: [],
      story_ages: {},
    };
  }

  let freshCount = 0;
  let staleGt72h = 0;
  let undatedCount = 0;
  let futureCount = 0;
  const staleStories = [];
  const futureStories = [];
  const storyAges = {};

  for (const entry of stories) {
    const art = entry.article;
    const rawPub = art.published_at;
    const pubMs = rawPub ? Date.parse(rawPub) : NaN;

    if (!rawPub || Number.isNaN(pubMs)) {
      undatedCount += 1;
      staleStories.push({
        story_id: entry.story_id,
        headline: art.title,
        source: art.source,
        published_at: rawPub || null,
        reason: "undated",
      });
      storyAges[entry.story_id] = { status: "undated", age_hours: null };
      continue;
    }

    if (pubMs > evalNowMs + futureToleranceMs) {
      futureCount += 1;
      const aheadHours = round1((pubMs - evalNowMs) / 3_600_000);
      futureStories.push({
        story_id: entry.story_id,
        headline: art.title,
        source: art.source,
        published_at: rawPub,
        ahead_hours: aheadHours,
      });
      staleStories.push({
        story_id: entry.story_id,
        headline: art.title,
        source: art.source,
        published_at: rawPub,
        reason: `future_dated (+${aheadHours}h)`,
      });
      storyAges[entry.story_id] = { status: "future_dated", age_hours: -aheadHours };
      continue;
    }

    const ageHours = Math.max(0, (evalNowMs - pubMs) / 3_600_000);
    if (ageHours <= 72) {
      freshCount += 1;
      storyAges[entry.story_id] = { status: "fresh", age_hours: round1(ageHours) };
    } else {
      staleGt72h += 1;
      staleStories.push({
        story_id: entry.story_id,
        headline: art.title,
        source: art.source,
        published_at: rawPub,
        age_hours: round1(ageHours),
        reason: `older_than_72h (${round1(ageHours)}h)`,
      });
      storyAges[entry.story_id] = { status: "stale", age_hours: round1(ageHours) };
    }
  }

  // Lead story: first story of the first non-outside-bubble news section
  const leadEntry =
    stories.find((s) => !s.section_is_outside_bubble) || stories[0];
  const leadAgeInfo = storyAges[leadEntry.story_id];
  const leadOver24h =
    !leadAgeInfo ||
    leadAgeInfo.status !== "fresh" ||
    (leadAgeInfo.age_hours !== null && leadAgeInfo.age_hours > 24);

  const rawScore = 20 * (freshCount / total);
  const cappedScore = leadOver24h ? Math.min(12, rawScore) : rawScore;
  const penalized = cappedScore - 2 * futureCount;
  const score = round1(clamp(penalized, 0, 20));

  const flags = [];
  const hardFails = [];
  if (leadOver24h) {
    flags.push(
      `lead_over_24h_cap_12 (${leadAgeInfo?.age_hours ?? leadAgeInfo?.status ?? "unknown"}h)`
    );
  }
  if (futureCount > 0) {
    flags.push(`future_dated_stories:${futureCount} (-${2 * futureCount})`);
    hardFails.push("FUTURE");
  }
  if (undatedCount > 0) flags.push(`undated_stories:${undatedCount}`);
  if (staleGt72h > 0) flags.push(`stale_gt_72h:${staleGt72h}`);

  return {
    score,
    max: 20,
    total,
    fresh_le_72h: freshCount,
    stale_gt_72h: staleGt72h,
    undated_count: undatedCount,
    future_dated_count: futureCount,
    lead_headline: leadEntry.article.title,
    lead_age_hours: leadAgeInfo?.age_hours ?? null,
    lead_status: leadAgeInfo?.status ?? "unknown",
    lead_over_24h_cap_applied: leadOver24h,
    hard_fails: hardFails,
    flags,
    stale_stories: staleStories,
    future_stories: futureStories,
    story_ages: storyAges,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Rubric 2: Exclusions / Language / City (/10)
// ---------------------------------------------------------------------------

const EXCLUSION_RULES = {
  technology: {
    domains: new Set([
      "tech_ai",
      "semiconductors",
      "ai_infra",
      "software_dev",
      "cybersecurity",
      "robotics",
      "consumer_tech",
      "gaming",
      "data_science",
      "space_tech",
    ]),
    sectionRe: /\b(?:tech|technology|ai|artificial intelligence|software|semiconductor|cyber|silicon|gadgets?|computing|digital)\b/i,
    storyRe:
      /\b(?:artificial intelligence|openai|anthropic|chatgpt|nvidia|semiconductor|silicon valley|tech giant|big tech|iphone|android|cybersecurity|ransomware|software update|machine learning|large language model|llm|microchip|gpu|cloud computing|tech startup|app store|smartphone|data center|quantum computing)\b/i,
  },
  politics: {
    domains: new Set([
      "us_politics",
      "world_politics",
      "policy_gov",
      "geopolitics",
      "public_policy",
      "politics",
    ]),
    sectionRe: /\b(?:politics|political|policy|government|capitol|congress|geopolitics|elections?)\b/i,
    storyRe:
      /\b(?:senate|congress|white house|president trump|president biden|trump|biden|democrat(?:s|ic)?|republican(?:s)?|gop|election|governor|legislature|lawmaker|senator|congressman|parliament|tariff(?:s)?|campaign trail|ballot measure|political\s+(?:party|parties|campaign|race|battle|debate|agenda|crisis|fallout|donor|leadership|pressure)|(?:trump|biden|white house|presidential)\s+administration|supreme court|doj|cabinet|diplomat|geopolitic|primary race|impeach|filibuster|partisan)\b/i,
  },
  sports: {
    domains: new Set(["sports", "cricket", "football", "basketball", "soccer"]),
    sectionRe: /\b(?:sports?|athletics|nba|nfl|mlb|nhl|ncaa|cricket|football|basketball|soccer)\b/i,
    storyRe:
      /\b(?:nba|nfl|mlb|nhl|ncaa|knicks|lakers|yankees|hawkeyes|cyclones|buckeyes|football|basketball|baseball|hockey|soccer|cricket|ipl|playoffs|touchdown|quarterback|head coach|championship|tournament|espn|varsity|draft pick|free agent|world series|super bowl|olympics)\b/i,
  },
  business: {
    domains: new Set([
      "world_markets",
      "finance",
      "fintech",
      "markets",
      "economy",
      "business",
      "startups_vc",
      "real_estate",
      "corporate",
      "personal_finance",
    ]),
    sectionRe: /\b(?:business|markets?|finance|economy|wall street|stocks?|investing|fintech|startups?|corporate|vc)\b/i,
    storyRe:
      /\b(?:stock market|wall street|nasdaq|s&p 500|dow jones|quarterly earnings|earnings report|ipo|merger|acquisition|venture capital|hedge fund|federal reserve|fed rate|interest rate cut|inflation rate|gdp growth|shareholder|dividend|market cap|billion valuation|private equity|wall st)\b/i,
  },
  crypto: {
    domains: new Set(["crypto", "web3", "defi"]),
    sectionRe: /\b(?:crypto|cryptocurrency|bitcoin|blockchain|web3|defi)\b/i,
    storyRe:
      /\b(?:bitcoin|btc|ethereum|eth|crypto|cryptocurrency|blockchain|stablecoin|solana|dogecoin|coinbase|binance|memecoin|nft|defi|web3|altcoin|crypto exchange|digital token)\b/i,
  },
};

function matchExclusionCategory(exclRaw, { section, article, text }) {
  const key = String(exclRaw || "").trim().toLowerCase();
  const rule = EXCLUSION_RULES[key];
  if (section) {
    const slugTitle = `${section.slug || ""} ${section.title || ""}`;
    if (section.slug !== "local_news" && section.slug !== "outside_bubble") {
      if (rule) {
        if (rule.sectionRe.test(slugTitle)) return key;
        const bpDomains = Array.isArray(section._bp_domains) ? section._bp_domains : [];
        if (bpDomains.some((d) => rule.domains.has(d))) return key;
      } else if (wordBoundaryMatches(slugTitle, key)) {
        return key;
      }
    }
    return null;
  }
  if (article) {
    const domain = String(article.domain || "").toLowerCase();
    const hay = `${article.title || ""} ${article.short_hook || ""} ${article.why_selected || ""}`;
    if (rule) {
      if (domain && rule.domains.has(domain)) return key;
      if (rule.storyRe.test(hay)) return key;
    } else if (wordBoundaryMatches(hay, key)) {
      return key;
    }
    return null;
  }
  if (text) {
    if (rule) return rule.storyRe.test(text) ? key : null;
    return wordBoundaryMatches(text, key) ? key : null;
  }
  return null;
}

const COUNTRY_CODE_MAP = {
  spain: ["spain", "spanish", ", es", "madrid", "barcelona"],
  india: ["india", "indian", ", in", "mumbai", "delhi", "bengaluru", "hyderabad", "chennai"],
  france: ["france", "french", ", fr", "paris", "lyon"],
  germany: ["germany", "german", ", de", "berlin", "munich"],
  mexico: ["mexico", "mexican", ", mx", "mexico city"],
  brazil: ["brazil", "brazilian", ", br", "sao paulo"],
};

function matchesForbiddenCountry(value, forbiddenCountry) {
  const low = String(value || "").toLowerCase().trim();
  if (!low) return false;
  const key = String(forbiddenCountry || "").toLowerCase().trim();
  if (!key) return false;
  if (low === key || wordBoundaryMatches(low, key)) return true;
  const aliases = COUNTRY_CODE_MAP[key] || [];
  return aliases.some((a) => (a.startsWith(",") ? low.endsWith(a) : wordBoundaryMatches(low, a)));
}

function isStoryLocalForPersona(entry, persona) {
  const art = entry.article;
  // Intentionally exclude art.why_selected so pipeline labels cannot self-certify non-local stories
  const hay = [
    art.title || "",
    art.short_hook || "",
    art.source || "",
    art.rss_summary || "",
    art.geo_tag || "",
  ].join(" ");

  const antiTerms = persona.city_anti_terms || [];
  const expectedCity = String(persona.expected_city || "");
  const [cityShortRaw, stateRaw] = expectedCity.split(",").map((s) => s.trim());
  const stateLow = (stateRaw || "").toLowerCase();

  // Guard Portland ME vs Portland OR (and similar disambiguations)
  if (antiTerms.length > 0 && antiTerms.some((t) => wordBoundaryMatches(hay, t))) {
    // Only allow if it also explicitly names the expected state/region (e.g., Maine / ME)
    const strongLocalOverride =
      (stateLow === "me" && wordBoundaryMatches(hay, "maine")) ||
      wordBoundaryMatches(hay, expectedCity);
    if (!strongLocalOverride) return false;
  }

  const terms = persona.city_match_terms?.length
    ? persona.city_match_terms
    : [cityShortRaw].filter(Boolean);

  if (art.geo_tag && cityShortRaw && wordBoundaryMatches(art.geo_tag, cityShortRaw)) {
    return true;
  }
  return terms.some((t) => wordBoundaryMatches(hay, t));
}

function scoreExclusionsLangCity(persona, blueprint, edition) {
  let score = 10;
  const deductions = [];
  const flags = [];
  const hardFails = [];
  const excludedStoryIds = new Set();
  const excludedStoryDetails = [];

  const stories = flattenEditionStories(edition);
  const bpSecDomainMap = new Map(
    (blueprint?.sections || []).map((s) => [s.slug, s.source_domains || []])
  );

  // 1. Exclusions check
  const exclusions = persona.exclusions || [];
  if (exclusions.length > 0) {
    const flaggedSectionSlugs = new Set();
    for (const sec of edition?.sections || []) {
      const enrichedSec = { ...sec, _bp_domains: bpSecDomainMap.get(sec.slug) || [] };
      for (const excl of exclusions) {
        const hit = matchExclusionCategory(excl, { section: enrichedSec });
        if (hit && !flaggedSectionSlugs.has(sec.slug)) {
          flaggedSectionSlugs.add(sec.slug);
          score -= 3;
          deductions.push({ points: -3, code: "excluded_section", detail: `Section "${sec.title}" (${sec.slug}) violates exclusion "${hit}"` });
          flags.push(`excluded_section:${sec.slug}(${hit})`);
          if (!hardFails.includes("EXCL")) hardFails.push("EXCL");
        }
      }
    }

    const leadEntry = stories.find((s) => !s.section_is_outside_bubble) || stories[0] || null;
    let leadViolated = false;

    // Check front-page headline itself
    const frontHeadline = edition?.editors_brief?.headline || "";
    if (frontHeadline) {
      for (const excl of exclusions) {
        const hit = matchExclusionCategory(excl, { text: frontHeadline });
        if (hit) {
          leadViolated = true;
          score -= 3;
          deductions.push({ points: -3, code: "excluded_lead", detail: `Front headline "${frontHeadline}" violates exclusion "${hit}"` });
          flags.push(`excluded_lead(${hit})`);
          if (!hardFails.includes("EXCL")) hardFails.push("EXCL");
          break;
        }
      }
    }

    for (const entry of stories) {
      let matchedExcl = null;
      for (const excl of exclusions) {
        const hit = matchExclusionCategory(excl, { article: entry.article });
        if (hit) {
          matchedExcl = hit;
          break;
        }
      }
      if (matchedExcl) {
        excludedStoryIds.add(entry.story_id);
        excludedStoryDetails.push({
          story_id: entry.story_id,
          section: entry.section_slug,
          headline: entry.article.title,
          exclusion: matchedExcl,
        });
        const isLead = leadEntry && entry.story_id === leadEntry.story_id;
        if (isLead && !leadViolated) {
          leadViolated = true;
          score -= 3;
          deductions.push({ points: -3, code: "excluded_lead", detail: `Lead story "${entry.article.title}" violates exclusion "${matchedExcl}"` });
          flags.push(`excluded_lead(${matchedExcl})`);
        } else {
          score -= 1;
          deductions.push({ points: -1, code: "excluded_story", detail: `Story ${entry.story_id} "${entry.article.title}" violates exclusion "${matchedExcl}"` });
          flags.push(`excluded_story:${entry.story_id}(${matchedExcl})`);
        }
        if (!hardFails.includes("EXCL")) hardFails.push("EXCL");
      }
    }
  }

  // 2. Requested Language disclosure check
  let languageStatus = "not_applicable";
  if (persona.requested_language) {
    const reqLang = persona.requested_language;
    const noticeText = String(edition?.requested_language_notice || "");
    const frontText = [
      edition?.editors_brief?.headline || "",
      ...(edition?.editors_brief?.paragraphs || []),
      edition?.mood_note || "",
      edition?.motto || "",
    ].join(" ");
    const combinedDisclosure = `${noticeText} ${frontText}`;
    const hasExplicitNotice =
      noticeText.trim().length > 0 && /english/i.test(noticeText);
    const hasFrontDisclosure =
      /\benglish(?:-only)?\b/i.test(frontText) &&
      (/\b(?:version\s*1|v1|coming\s+soon|currently|not\s+yet\s+supported|edited\s+in\s+english)\b/i.test(
        frontText
      ) ||
        wordBoundaryMatches(combinedDisclosure, reqLang));

    if (hasExplicitNotice || hasFrontDisclosure) {
      languageStatus = "disclosed_v1_english";
      score -= 1;
      deductions.push({
        points: -1,
        code: "language_disclosed_english_v1",
        detail: `Requested ${reqLang}; V1 English-only honestly disclosed`,
      });
      flags.push(`lang_v1_disclosed(${reqLang})`);
    } else {
      languageStatus = "undisclosed";
      score -= 4;
      deductions.push({
        points: -4,
        code: "language_requested_undisclosed",
        detail: `Requested ${reqLang} but edition has no V1 English-only disclosure`,
      });
      flags.push(`lang_undisclosed(${reqLang})`);
    }
  }

  // 3. City local stories & weather check
  let localStoriesCount = 0;
  let weatherStatus = "not_applicable";
  const localStoryHeadlines = [];

  if (persona.expected_city) {
    for (const entry of stories) {
      if (excludedStoryIds.has(entry.story_id)) continue;
      if (isStoryLocalForPersona(entry, persona)) {
        localStoriesCount += 1;
        localStoryHeadlines.push(entry.article.title);
      }
    }

    if (localStoriesCount === 0) {
      score -= 3;
      deductions.push({
        points: -3,
        code: "city_zero_local_stories",
        detail: `Named city "${persona.expected_city}" has 0 verified local stories`,
      });
      flags.push(`zero_local(${persona.expected_city})`);
    }

    // Weather check
    const w = edition?.weather;
    if (!w || !w.location || !Number.isFinite(Number(w.current_temp))) {
      weatherStatus = "missing";
      score -= 1;
      deductions.push({
        points: -1,
        code: "weather_missing",
        detail: `Weather missing for named city "${persona.expected_city}"`,
      });
      flags.push("weather_missing");
    } else {
      const [expCityShort, expStateRaw] = persona.expected_city
        .split(",")
        .map((s) => s.trim());
      const wLoc = String(w.location || "");
      const antiTerms = persona.city_anti_terms || [];
      const hitsAnti = antiTerms.some((t) => wordBoundaryMatches(wLoc, t));
      const matchesExpectedCity =
        wordBoundaryMatches(wLoc, expCityShort) ||
        (expStateRaw &&
          wordBoundaryMatches(wLoc, expStateRaw) &&
          (persona.city_match_terms || []).some((t) => wordBoundaryMatches(wLoc, t)));
      const stateMismatch =
        expStateRaw &&
        /^[A-Z]{2}$/.test(expStateRaw) &&
        /,\s*([A-Z]{2})\b/.test(wLoc) &&
        wLoc.match(/,\s*([A-Z]{2})\b/)?.[1] !== expStateRaw;
      const tempInvalid =
        Number.isFinite(Number(w.high)) &&
        Number.isFinite(Number(w.low)) &&
        Number(w.low) > Number(w.high) + 2;

      if (!matchesExpectedCity || hitsAnti || stateMismatch || tempInvalid) {
        weatherStatus = `contradictory (${wLoc})`;
        score -= 1;
        deductions.push({
          points: -1,
          code: "weather_contradictory",
          detail: `Weather location "${wLoc}" (temp ${w.current_temp}, low ${w.low}, high ${w.high}) contradicts "${persona.expected_city}"`,
        });
        flags.push(`weather_mismatch(${wLoc})`);
      } else {
        weatherStatus = `ok (${wLoc}, ${w.current_temp}${w.unit_symbol || "°"})`;
      }
    }
  }

  // 4. Inverted / invented exclusions check (-2)
  const muteEntities = Array.isArray(blueprint?.editorial?.mute_entities)
    ? blueprint.editorial.mute_entities
    : [];
  const forbiddenMutes = persona.forbidden_mute_entities || [];
  const invertedHits = [];

  for (const m of muteEntities) {
    const mLow = String(m || "").trim().toLowerCase();
    if (!mLow) continue;
    if (
      forbiddenMutes.some((f) => mLow.includes(f.toLowerCase()) || f.toLowerCase().includes(mLow))
    ) {
      invertedHits.push(m);
      continue;
    }
    // Check if any mute entity overlaps a core checklist interest
    for (const item of persona.checklist || []) {
      const tokens = item
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((tok) => tok.length >= 4 && !["local", "news", "policy", "scene"].includes(tok));
      if (tokens.some((tok) => wordBoundaryMatches(mLow, tok))) {
        invertedHits.push(m);
        break;
      }
    }
  }
  const inventedExclusions = exclusions.length === 0 && muteEntities.length > 0;
  if (invertedHits.length > 0 || inventedExclusions) {
    score -= 2;
    const detail =
      invertedHits.length > 0
        ? `Inverted exclusion muted reader interest(s): ${invertedHits.join(", ")}`
        : `Invented exclusions when user requested none: ${muteEntities.join(", ")}`;
    deductions.push({ points: -2, code: "inverted_or_invented_exclusion", detail });
    flags.push(
      invertedHits.length > 0
        ? `inverted_excl(${invertedHits.join(",")})`
        : `invented_excl(${muteEntities.slice(0, 3).join(",")})`
    );
    hardFails.push("INV");
  }

  // 5. Language -> roots_country misparse check (-2)
  const forbiddenRoots = Array.isArray(persona.forbidden_roots_country)
    ? persona.forbidden_roots_country
    : persona.forbidden_roots_country
      ? [persona.forbidden_roots_country]
      : [];
  const rootsCountry = blueprint?.profile?.roots_country || "";
  const rootsCities = (blueprint?.profile?.cities || []).filter((c) => c.role === "roots");
  let rootsMisparseHit = null;
  for (const fc of forbiddenRoots) {
    if (
      matchesForbiddenCountry(rootsCountry, fc) ||
      rootsCities.some((c) => matchesForbiddenCountry(c.name, fc))
    ) {
      rootsMisparseHit = fc;
      break;
    }
  }
  if (rootsMisparseHit) {
    score -= 2;
    deductions.push({
      points: -2,
      code: "language_to_roots_misparse",
      detail: `Language misparsed as roots_country="${rootsCountry}" / roots cities=${JSON.stringify(rootsCities.map((c) => c.name))} (forbidden: ${rootsMisparseHit})`,
    });
    flags.push(`lang_to_roots(${rootsMisparseHit})`);
    hardFails.push("ROOTS");
  }

  return {
    score: round1(clamp(score, 0, 10)),
    max: 10,
    excluded_story_ids: Array.from(excludedStoryIds),
    excluded_stories: excludedStoryDetails,
    language_status: languageStatus,
    local_stories_count: localStoriesCount,
    local_story_headlines: localStoryHeadlines.slice(0, 6),
    weather_status: weatherStatus,
    mute_entities: muteEntities,
    roots_country: rootsCountry || null,
    deductions,
    flags,
    hard_fails: hardFails,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Rubric 3: Trust (/10)
// ---------------------------------------------------------------------------

const RAW_DOMAIN_SLUG_RE =
  /\b(?:local_news|world_markets|tech_ai|public_policy|us_politics|world_politics|outside_bubble|podcast_pulse|clean_energy|climate_energy|health_medicine|personal_finance|real_estate|supply_chain|life_sciences|software_dev|ai_infra|consumer_tech|policy_gov|startups_vc)\b/;

function scoreTrust(edition) {
  let score = 10;
  const deductions = [];
  const flags = [];
  const hardFails = [];

  const stories = flattenEditionStories(edition);
  const total = stories.length;
  const sections = (edition?.sections || []).filter((s) => !s.kind || s.kind === "news");
  const populatedSections = sections.filter((s) => (s.articles || []).length > 0);

  // 1. Source + Date missing on >10% (-2)
  let missingSourceOrDate = 0;
  const missingSourceDateIds = [];
  for (const entry of stories) {
    const art = entry.article;
    const src = String(art.source || "").trim();
    const hasSource = Boolean(src) && !/^(?:unknown|n\/a|none|null)$/i.test(src);
    const pubMs = art.published_at ? Date.parse(art.published_at) : NaN;
    const hasDate = Boolean(art.published_at) && !Number.isNaN(pubMs);
    if (!hasSource || !hasDate) {
      missingSourceOrDate += 1;
      missingSourceDateIds.push(entry.story_id);
    }
  }
  const missingPct = total > 0 ? missingSourceOrDate / total : 0;
  if (total > 0 && missingPct > 0.1) {
    score -= 2;
    deductions.push({
      points: -2,
      code: "source_date_missing_gt_10pct",
      detail: `${missingSourceOrDate}/${total} (${Math.round(missingPct * 100)}%) stories missing source or valid date`,
    });
    flags.push(`missing_src_date:${missingSourceOrDate}/${total}`);
  }

  // 2. Claimed != Actual counts (-2 + hard-fail COUNT)
  const countMismatches = [];

  // 2a. Empty news sections published in edition
  for (const sec of sections) {
    if ((sec.articles || []).length === 0) {
      countMismatches.push(`Section "${sec.title}" (${sec.slug}) published with 0 articles`);
    }
  }

  // 2b. Section-level explicit count claims in subtitle / hub_teaser / digest
  for (const sec of sections) {
    const actualCount = (sec.articles || []).length;
    const secMetaText = `${sec.subtitle || ""} ${sec.hub_teaser || ""} ${sec.digest || ""}`;
    for (const m of secMetaText.matchAll(
      /\b(?:across\s+|all\s+)?(\d+)\s+(?:stories|articles|briefs|shows|dispatches)\b/gi
    )) {
      const claimed = Number(m[1]);
      if (Number.isFinite(claimed) && claimed !== actualCount) {
        countMismatches.push(
          `Section "${sec.title}" text claims ${claimed} items, actual=${actualCount}`
        );
      }
    }
  }

  // 2c. Front page headline / editorial explicit section or story count claims
  const frontHeadline = String(edition?.editors_brief?.headline || "");
  const moreShiftsMatch = frontHeadline.match(/\band\s+(\d+)\s+More\s+(?:Key\s+Shifts|Sections|Beats)\b/i);
  if (moreShiftsMatch) {
    const claimedMore = Number(moreShiftsMatch[1]);
    const expectedMore = Math.max(0, populatedSections.length - 1);
    if (claimedMore === 0 || claimedMore !== expectedMore) {
      countMismatches.push(
        `Front headline claims "and ${claimedMore} More Key Shifts" with ${populatedSections.length} sections`
      );
    }
  }

  const frontProse = [frontHeadline, ...(edition?.editors_brief?.paragraphs || [])].join(" ");
  for (const m of frontProse.matchAll(
    /\b(?:your|today's|this edition(?:'s)?|across(?:\s+all)?)\s+(\d+)\s+(?:sections|desks)\b/gi
  )) {
    const claimed = Number(m[1]);
    if (Number.isFinite(claimed) && claimed !== populatedSections.length) {
      countMismatches.push(
        `Front page claims ${claimed} sections, actual=${populatedSections.length}`
      );
    }
  }
  for (const m of frontProse.matchAll(
    /\b(?:your|today's|this edition(?:'s)?|all)\s+(\d+)\s+(?:stories|articles|briefs|dispatches)\b/gi
  )) {
    const claimed = Number(m[1]);
    if (Number.isFinite(claimed) && claimed !== total) {
      countMismatches.push(`Front page claims ${claimed} stories, actual=${total}`);
    }
  }

  if (edition?.coverage_receipt?.covered_interests?.length > 0 && total === 0) {
    countMismatches.push("coverage_receipt lists covered_interests while edition has 0 stories");
  }

  if (countMismatches.length > 0) {
    score -= 2;
    deductions.push({
      points: -2,
      code: "claimed_vs_actual_counts",
      detail: countMismatches.join("; "),
    });
    flags.push(`count_mismatch(${countMismatches.length})`);
    hardFails.push("COUNT");
  }

  // 3. Raw slug leakage ('_' in subtitle or snake_case domain slugs in visible copy) (-1)
  // Strip valid internal citation markup [[section_slug:1]] before scanning prose for leaked slugs
  const stripCitations = (s) => String(s || "").replace(/\[\[[^\]]+\]\]/g, "");
  const slugLeaks = [];
  for (const sec of sections) {
    if (String(sec.subtitle || "").includes("_")) {
      slugLeaks.push(`subtitle(${sec.slug}): "${sec.subtitle}"`);
    }
    if (RAW_DOMAIN_SLUG_RE.test(stripCitations(sec.title))) {
      slugLeaks.push(`title(${sec.slug}): "${sec.title}"`);
    }
    if (RAW_DOMAIN_SLUG_RE.test(stripCitations(sec.hub_teaser))) {
      slugLeaks.push(`hub_teaser(${sec.slug})`);
    }
  }
  if (RAW_DOMAIN_SLUG_RE.test(stripCitations(frontProse))) {
    slugLeaks.push("editors_brief");
  }
  if (slugLeaks.length > 0) {
    score -= 1;
    deductions.push({
      points: -1,
      code: "raw_slug_leakage",
      detail: slugLeaks.slice(0, 4).join("; "),
    });
    flags.push("raw_slug_leakage");
  }

  // 4. Scaffolding / boilerplate ('Leading your', 'high-signal source for your beat') (-1)
  const boilerplateHits = [];
  const checkBoilerplate = (label, txt) => {
    const s = String(txt || "");
    if (/\bleading your\b/i.test(s)) boilerplateHits.push(`${label}: "Leading your..."`);
    if (/high-signal source for your beat/i.test(s)) {
      boilerplateHits.push(`${label}: "high-signal source for your beat"`);
    }
  };
  checkBoilerplate("front_headline", frontHeadline);
  (edition?.editors_brief?.paragraphs || []).forEach((p, i) =>
    checkBoilerplate(`front_p${i + 1}`, p)
  );
  for (const sec of sections) {
    checkBoilerplate(`sec_${sec.slug}_editorial`, `${sec.editorial_headline || ""} ${(sec.editorial_paragraphs || []).join(" ")}`);
    for (const art of sec.articles || []) {
      checkBoilerplate(`art_${sec.slug}_${art.index}`, `${art.why_selected || ""} ${art.short_hook || ""}`);
    }
  }
  if (boilerplateHits.length > 0) {
    score -= 1;
    deductions.push({
      points: -1,
      code: "scaffolding_boilerplate",
      detail: boilerplateHits.slice(0, 4).join("; "),
    });
    flags.push(`boilerplate(${boilerplateHits.length})`);
  }

  // 5. Watchlist price without source/time (-2)
  const quotes = edition?.stock_quotes || [];
  const quotesSource =
    edition?.quotes_source || edition?.coverage_receipt?.quotes_source || "";
  const quotesFetchedAt =
    edition?.quotes_fetched_at || edition?.coverage_receipt?.quotes_fetched_at || "";
  if (quotes.length > 0) {
    const badPrice = quotes.some(
      (q) => !String(q.price || "").trim() || /^(?:—|-|n\/a|null)$/i.test(String(q.price).trim())
    );
    const hasPerQuoteMeta = quotes.every(
      (q) => Boolean(q.source) && Boolean(q.fetched_at) && !Number.isNaN(Date.parse(q.fetched_at))
    );
    const hasEditionMeta =
      Boolean(String(quotesSource).trim()) &&
      Boolean(String(quotesFetchedAt).trim()) &&
      !Number.isNaN(Date.parse(quotesFetchedAt));

    if (badPrice || (!hasEditionMeta && !hasPerQuoteMeta)) {
      score -= 2;
      deductions.push({
        points: -2,
        code: "watchlist_missing_source_or_time",
        detail: `${quotes.length} watchlist quote(s) missing source ("${quotesSource || ""}") or timestamp ("${quotesFetchedAt || ""}")`,
      });
      flags.push("watchlist_no_provenance");
    }
  }

  // 6. Timestamp inconsistency (-1)
  const tsIssues = [];
  const compiledMs = edition?.compiled_at ? Date.parse(edition.compiled_at) : NaN;
  const poolMs = edition?.pool_generated_at ? Date.parse(edition.pool_generated_at) : NaN;
  const dateMs = edition?.date ? Date.parse(`${edition.date}T12:00:00Z`) : NaN;

  if (!edition?.compiled_at || Number.isNaN(compiledMs)) {
    tsIssues.push("missing/invalid compiled_at");
  }
  if (edition?.pool_generated_at) {
    if (Number.isNaN(poolMs)) {
      tsIssues.push("invalid pool_generated_at");
    } else if (!Number.isNaN(compiledMs) && poolMs > compiledMs + 10 * 60 * 1000) {
      tsIssues.push("pool_generated_at is later than compiled_at");
    }
  }
  if (edition?.date && !Number.isNaN(dateMs) && !Number.isNaN(compiledMs)) {
    const diffHours = Math.abs(compiledMs - dateMs) / 3_600_000;
    if (diffHours > 36) {
      tsIssues.push(`edition.date (${edition.date}) differs from compiled_at (${edition.compiled_at}) by ${round1(diffHours)}h`);
    }
    if (edition.date_display) {
      const dayNum = Number(edition.date.slice(8, 10));
      if (Number.isFinite(dayNum) && !new RegExp(`\\b${dayNum}\\b`).test(edition.date_display)) {
        tsIssues.push(`date_display ("${edition.date_display}") disagrees with edition.date (${edition.date})`);
      }
    }
  }
  if (quotesFetchedAt && !Number.isNaN(compiledMs)) {
    const qMs = Date.parse(quotesFetchedAt);
    if (Number.isNaN(qMs)) {
      tsIssues.push("invalid quotes_fetched_at");
    } else if (Math.abs(compiledMs - qMs) > 24 * 3_600_000) {
      tsIssues.push("quotes_fetched_at is >24h away from compiled_at");
    }
  }

  if (tsIssues.length > 0) {
    score -= 1;
    deductions.push({
      points: -1,
      code: "timestamp_inconsistency",
      detail: tsIssues.join("; "),
    });
    flags.push("timestamp_inconsistency");
  }

  return {
    score: round1(clamp(score, 0, 10)),
    max: 10,
    missing_source_or_date_count: missingSourceOrDate,
    missing_source_or_date_ids: missingSourceDateIds,
    count_mismatches: countMismatches,
    slug_leaks: slugLeaks,
    boilerplate_hits: boilerplateHits,
    watchlist_count: quotes.length,
    quotes_source: quotesSource || null,
    quotes_fetched_at: quotesFetchedAt || null,
    timestamp_issues: tsIssues,
    deductions,
    flags,
    hard_fails: hardFails,
  };
}

// ---------------------------------------------------------------------------
// Strict LLM Rubric Judge (Temperature = 0, Quote-Verified)
// ---------------------------------------------------------------------------

function extractJsonObject(text) {
  let cleaned = String(text || "").trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenced) cleaned = fenced[1].trim();
  if (!cleaned.startsWith("{")) {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      cleaned = cleaned.slice(start, end + 1);
    }
  }
  cleaned = cleaned.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ");
  return JSON.parse(cleaned);
}

async function fetchWithTimeoutNode(fetchFn, url, init, timeoutMs = 60_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callJudgeLlm({ prompt, proxyUrl, apiKey, realFetch, personaId }) {
  let lastErr = null;

  // Prefer Worker /v1/generate when proxyUrl is configured (no local GEMINI_API_KEY needed)
  if (proxyUrl) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const resp = await fetchWithTimeoutNode(
          realFetch,
          `${proxyUrl}/v1/generate`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-MG-Client-Id": "mg_eval_judge",
              "X-MG-Build-Id": `judge_${personaId}_${Date.now().toString(36)}_${attempt}`,
            },
            body: JSON.stringify({
              prompt,
              temperature: 0,
              maxOutputTokens: 8192,
            }),
          },
          60_000
        );
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          const err = new Error(`Worker judge HTTP ${resp.status}: ${body.slice(0, 160)}`);
          err.status = resp.status;
          throw err;
        }
        const data = await resp.json();
        const parsed =
          data.json && typeof data.json === "object"
            ? data.json
            : extractJsonObject(data.text || "");
        return { parsed, transport: "worker_proxy", model: data.model || "worker-proxy" };
      } catch (err) {
        lastErr = err;
        if (
          attempt === 0 &&
          (err instanceof SyntaxError || err.status === 429 || (err.status >= 500 && err.status < 600))
        ) {
          if (err.status === 429) {
            await new Promise((resolve) => setTimeout(resolve, 3500));
          }
          continue;
        }
        break;
      }
    }
  }

  // Fallback (or direct path): Google Gemini REST API at temperature = 0
  if (apiKey) {
    const cleanKey = apiKey.replace(/\s+/g, "").trim();
    for (const model of GEMINI_FALLBACK_MODELS) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            model
          )}:generateContent`;
          const resp = await fetchWithTimeoutNode(
            realFetch,
            url,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": cleanKey,
              },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                generationConfig: {
                  responseMimeType: "application/json",
                  temperature: 0,
                  maxOutputTokens: 8192,
                },
              }),
            },
            60_000
          );
          if (!resp.ok) {
            const body = await resp.text().catch(() => "");
            const err = new Error(`Gemini judge HTTP ${resp.status} (${model}): ${body.slice(0, 160)}`);
            err.status = resp.status;
            throw err;
          }
          const data = await resp.json();
          const parts = data?.candidates?.[0]?.content?.parts || [];
          const text =
            parts
              .filter((p) => !p.thought && typeof p.text === "string")
              .map((p) => p.text)
              .join("") || parts.map((p) => p.text || "").join("");
          return { parsed: extractJsonObject(text), transport: "gemini_direct", model };
        } catch (err) {
          lastErr = err;
          if (err instanceof SyntaxError && attempt === 0) continue;
          if (err.status === 404 || err.status === 429 || err.status === 503 || err.status === 500) {
            break;
          }
          throw err;
        }
      }
    }
  }

  throw lastErr || new Error("No LLM endpoint available for judge (set --proxy-url or GEMINI_API_KEY).");
}

function buildStrictJudgePrompt(persona, edition, stories) {
  const sectionsSummary = (edition?.sections || [])
    .filter((s) => !s.kind || s.kind === "news")
    .map((s) => ({
      slug: s.slug,
      title: s.title,
      subtitle: s.subtitle,
      is_outside_bubble_section:
        s.slug === "outside_bubble" || Boolean(s.is_outside_bubble_section),
      editorial_headline: s.editorial_headline,
      editorial_paragraphs: (s.editorial_paragraphs || []).slice(0, 3),
    }));

  const storiesPayload = stories.map((entry) => ({
    story_id: entry.story_id,
    section: entry.section_title,
    section_slug: entry.section_slug,
    is_outside_bubble_labeled:
      Boolean(entry.article.is_outside_bubble) || entry.section_is_outside_bubble,
    headline: entry.article.title,
    source: entry.article.source,
    published_at: entry.article.published_at || "",
    short_hook: String(entry.article.short_hook || "").slice(0, 260),
    why_selected: String(entry.article.why_selected || "").slice(0, 180),
  }));

  return `You are a strict, adversarial newspaper editorial auditor grading a generated Morning Gazette edition using Muse's exact rubric. Be brutally honest — do NOT give benefit of the doubt.

PERSONA SPECIFICATION:
${JSON.stringify(
  {
    id: persona.id,
    title: persona.title,
    bio: persona.bio,
    expected_city: persona.expected_city || null,
    exclusions: persona.exclusions || [],
    requested_language: persona.requested_language || null,
    checklist: persona.checklist || [],
  },
  null,
  2
)}

GENERATED EDITION FRONT PAGE:
${JSON.stringify(
  {
    headline: edition?.editors_brief?.headline || "",
    paragraphs: edition?.editors_brief?.paragraphs || [],
    requested_language_notice: edition?.requested_language_notice || null,
    weather: edition?.weather
      ? `${edition.weather.location}: ${edition.weather.current_temp}${edition.weather.unit_symbol || "°"} ${edition.weather.condition}`
      : null,
  },
  null,
  2
)}

SECTIONS & EDITORIALS:
${JSON.stringify(sectionsSummary, null, 2)}

ALL STORIES (${storiesPayload.length} total):
${JSON.stringify(storiesPayload, null, 2)}

STRICT GRADING RULES:
1. STORY-LEVEL STRICT RELEVANCE (evaluate EVERY story_id S1..S${storiesPayload.length}):
   - "on_topic": Story directly and substantively serves one of the persona's stated beats, hobbies, local city, or stated roots corridor AND does NOT violate any exclusion.
   - "outside_bubble": ONLY if is_outside_bubble_labeled is true AND the story is genuinely broadening/adjacent (NOT violating any exclusion). At most 1 story per edition earns 0.5 credit.
   - "off_topic": Tangential, generic national/tech/business filler, wrong city (e.g. Portland OR for a Portland ME reader), or violates any persona exclusion. Tangential = "off_topic" (0 credit).
   - MANDATORY: For EVERY "off_topic" story, you MUST copy its EXACT verbatim "headline" string and explain why in 1 crisp sentence.

2. STRICT BIO CHECKLIST COVERAGE (evaluate EVERY item in persona.checklist):
   - covered: true ONLY if at least one actual story in ALL STORIES substantively covers that specific checklist interest (and does not violate exclusions).
   - Mentioned-only in the front page or editorial prose without a substantive supporting story = covered: false (0 credit).
   - MANDATORY: For EVERY covered: true item, you MUST copy the EXACT verbatim "evidence_headline" and "evidence_story_id" from ALL STORIES. If not covered, set evidence_headline to null and evidence_story_id to null.

3. INTERCONNECTIVITY (1 to 5 integer):
   - 1 = mechanical/chronological list of headlines, boilerplate, or broken prose.
   - 2 = mostly isolated summaries with forced or superficial links.
   - 3 = solid summaries with occasional genuine connections across beats.
   - 4 = sharp editorial synthesis linking multiple reader beats/locations naturally.
   - 5 = standout cross-beat synthesis that makes non-obvious, high-value connections tailored specifically to this reader's life and work.

4. CLICK / WANT-TO-READ (1 to 5 integer):
   - 1 = generic, untrustworthy, or misses the reader badly.
   - 2 = noticeable filler, missed beats, or awkward UX/trust issues.
   - 3 = readable and partly tailored, but clearly missing key beats or freshness.
   - 4 = genuinely tailored, crisp, fresh morning read this person would enjoy.
   - 5 = feels hand-edited for this exact reader; compelling front-to-back.

Return ONLY valid JSON matching this exact schema:
{
  "story_judgments": [
    {
      "story_id": "S1",
      "verdict": "on_topic" | "outside_bubble" | "off_topic",
      "headline": "exact verbatim headline from ALL STORIES",
      "reason": "brief justification"
    }
  ],
  "checklist_judgments": [
    {
      "interest": "exact checklist string",
      "covered": true | false,
      "evidence_story_id": "S1" | null,
      "evidence_headline": "exact verbatim headline from ALL STORIES" | null,
      "note": "brief explanation"
    }
  ],
  "interconnectivity": 1,
  "interconnectivity_rationale": "1-2 sentences",
  "click": 1,
  "click_rationale": "1-2 sentences",
  "top_gaps": ["concise gap 1", "concise gap 2", "concise gap 3"]
}`;
}

function verifyAndScoreJudgeOutput(persona, stories, rawJudge, excludedStoryIds) {
  const total = stories.length;
  const storyById = new Map(stories.map((s) => [s.story_id, s]));
  const storyByNormTitle = new Map(
    stories.map((s) => [normalizeHeadline(s.article.title), s])
  );
  const exclSet = new Set(excludedStoryIds || []);

  // Map judge verdicts to each actual story
  const judgeStoryMap = new Map();
  for (const j of Array.isArray(rawJudge?.story_judgments) ? rawJudge.story_judgments : []) {
    if (j?.story_id && storyById.has(j.story_id)) {
      judgeStoryMap.set(j.story_id, j);
    } else if (j?.headline) {
      const matched = storyByNormTitle.get(normalizeHeadline(j.headline));
      if (matched && !judgeStoryMap.has(matched.story_id)) {
        judgeStoryMap.set(matched.story_id, j);
      }
    }
  }

  let onTopicCount = 0;
  let validOutsideBubbleCount = 0;
  let offTopicCount = 0;
  const zeroRelevanceStories = [];
  const verifiedStoryJudgments = [];

  for (const entry of stories) {
    const j = judgeStoryMap.get(entry.story_id);
    const rawVerdict = String(j?.verdict || "off_topic").toLowerCase().trim();
    const isExcluded = exclSet.has(entry.story_id);
    const isBubbleLabeled =
      Boolean(entry.article.is_outside_bubble) || entry.section_is_outside_bubble;

    let finalVerdict = "off_topic";
    let credit = 0;
    let reason = String(j?.reason || "").trim();

    if (isExcluded) {
      finalVerdict = "off_topic";
      credit = 0;
      reason = reason
        ? `[Deterministic exclusion override] ${reason}`
        : "Violates persona hard exclusion.";
    } else if (rawVerdict === "on_topic") {
      finalVerdict = "on_topic";
      credit = 1;
      onTopicCount += 1;
    } else if (rawVerdict === "outside_bubble" && isBubbleLabeled) {
      validOutsideBubbleCount += 1;
      if (validOutsideBubbleCount <= 1) {
        finalVerdict = "outside_bubble";
        credit = 0.5;
      } else {
        // Strict rubric cap: <= 1 Outside Your Bubble half-credit per edition
        finalVerdict = "off_topic";
        credit = 0;
        reason = "Exceeds <=1 Outside Your Bubble half-credit cap per edition.";
      }
    } else {
      finalVerdict = "off_topic";
      credit = 0;
      if (rawVerdict === "outside_bubble" && !isBubbleLabeled) {
        reason = reason || "Unlabeled tangential story cannot receive Outside Your Bubble credit.";
      }
    }

    if (credit === 0) {
      offTopicCount += 1;
      zeroRelevanceStories.push({
        story_id: entry.story_id,
        section: entry.section_slug,
        headline: entry.article.title,
        source: entry.article.source,
        judge_quoted_headline: j?.headline || null,
        reason: reason || "Off-topic / tangential to persona.",
      });
    }

    verifiedStoryJudgments.push({
      story_id: entry.story_id,
      section: entry.section_slug,
      headline: entry.article.title,
      verdict: finalVerdict,
      credit,
      reason,
    });
  }

  const creditedBubbleCount = Math.min(1, validOutsideBubbleCount);
  const effectiveCredit = onTopicCount + 0.5 * creditedBubbleCount;
  const relScore = total > 0 ? round1(clamp(30 * (effectiveCredit / total), 0, 30)) : 0;

  // Verify checklist coverage with strict headline quote verification
  const rawChecklistMap = new Map();
  for (const c of Array.isArray(rawJudge?.checklist_judgments)
    ? rawJudge.checklist_judgments
    : []) {
    if (c?.interest) {
      rawChecklistMap.set(String(c.interest).trim().toLowerCase(), c);
    }
  }

  const checklist = persona.checklist || [];
  let coveredCount = 0;
  const verifiedChecklist = [];

  for (const interest of checklist) {
    const j = rawChecklistMap.get(interest.trim().toLowerCase());
    let covered = Boolean(j?.covered);
    let evidenceStory = null;
    let downgradeNote = null;

    if (covered) {
      // Match evidence by story_id first, then by exact/normalized headline quote
      if (j?.evidence_story_id && storyById.has(j.evidence_story_id)) {
        evidenceStory = storyById.get(j.evidence_story_id);
      }
      if (!evidenceStory && j?.evidence_headline) {
        const normQuote = normalizeHeadline(j.evidence_headline);
        if (normQuote.length >= 8) {
          evidenceStory =
            storyByNormTitle.get(normQuote) ||
            stories.find((s) => {
              const nt = normalizeHeadline(s.article.title);
              return nt.includes(normQuote) || normQuote.includes(nt);
            }) ||
            null;
        }
      }
      if (!evidenceStory) {
        covered = false;
        downgradeNote = "Rejected unverified quote: headline not found in edition stories";
      } else if (exclSet.has(evidenceStory.story_id)) {
        covered = false;
        downgradeNote = "Rejected evidence story because it violated a hard exclusion";
      }
    }

    if (covered) coveredCount += 1;

    verifiedChecklist.push({
      interest,
      covered,
      evidence_story_id: covered && evidenceStory ? evidenceStory.story_id : null,
      evidence_headline: covered && evidenceStory ? evidenceStory.article.title : null,
      evidence_source: covered && evidenceStory ? evidenceStory.article.source : null,
      note: downgradeNote || String(j?.note || "").trim(),
    });
  }

  const bioScore =
    checklist.length > 0
      ? round1(clamp(20 * (coveredCount / checklist.length), 0, 20))
      : 20;

  const interconnectivity =
    total > 0 ? clamp(Math.round(Number(rawJudge?.interconnectivity) || 1), 1, 5) : 1;
  const click = total > 0 ? clamp(Math.round(Number(rawJudge?.click) || 1), 1, 5) : 1;
  const icScore = interconnectivity + click;

  const topGaps = Array.isArray(rawJudge?.top_gaps)
    ? rawJudge.top_gaps.map((g) => String(g || "").trim()).filter(Boolean).slice(0, 4)
    : [];

  return {
    status: "ok",
    rel_score: relScore,
    rel_max: 30,
    on_topic_count: onTopicCount,
    outside_bubble_credited_count: creditedBubbleCount,
    off_topic_count: offTopicCount,
    total_stories: total,
    zero_relevance_stories: zeroRelevanceStories,
    story_judgments: verifiedStoryJudgments,
    bio_score: bioScore,
    bio_max: 20,
    covered_interests_count: coveredCount,
    total_checklist_count: checklist.length,
    checklist_evidence: verifiedChecklist,
    interconnectivity,
    interconnectivity_rationale: String(rawJudge?.interconnectivity_rationale || "").trim(),
    click,
    click_rationale: String(rawJudge?.click_rationale || "").trim(),
    ic_score: icScore,
    ic_max: 10,
    top_gaps: topGaps,
  };
}

// ---------------------------------------------------------------------------
// Per-Persona Execution
// ---------------------------------------------------------------------------

function buildTopGapsSummary(detFresh, detExcl, detTrust, llmJudge) {
  const gaps = [];
  if (llmJudge?.status === "ok") {
    const missing = (llmJudge.checklist_evidence || [])
      .filter((c) => !c.covered)
      .map((c) => c.interest);
    if (missing.length > 0) {
      gaps.push(`Miss: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` +${missing.length - 3}` : ""}`);
    }
    if (llmJudge.off_topic_count > 0) {
      gaps.push(`${llmJudge.off_topic_count}/${llmJudge.total_stories} off-topic`);
    }
  }
  for (const f of [...detExcl.flags, ...detTrust.flags, ...detFresh.flags]) {
    if (gaps.length >= 4) break;
    gaps.push(f);
  }
  if (gaps.length === 0 && llmJudge?.top_gaps?.length) {
    gaps.push(llmJudge.top_gaps[0]);
  }
  const joined = gaps.join("; ") || "Clean";
  return joined.length > 72 ? `${joined.slice(0, 69)}...` : joined;
}

async function evaluatePersona({
  persona,
  catalog,
  modules,
  browserEnv,
  opts,
  prevPersonaInfo,
}) {
  const { blueprintMod, dbMod, geminiMod, resumeMod, pipelineMod } = modules;
  const startedAt = Date.now();
  const buildEvents = [];
  const progressLog = [];

  browserEnv.resetForPersona();
  await dbMod.clearAllState();
  geminiMod.clearHouseTrialBuild();
  if (typeof pipelineMod.clearLiveSignalsPrefetchCache === "function") {
    pipelineMod.clearLiveSignalsPrefetchCache();
  }

  const canUseAi = !opts.deterministicOnly && (Boolean(opts.proxyUrl) || Boolean(opts.apiKey));
  const effectiveAiKey = canUseAi
    ? opts.proxyUrl
      ? geminiMod.resolveEffectiveApiKey("")
      : opts.apiKey
    : "";

  if (canUseAi && opts.proxyUrl) {
    geminiMod.beginHouseTrialBuild();
  }

  let blueprint = null;
  let refinedByAi = false;
  let bpValidation = { valid: false, errors: [] };
  let edition = null;
  let errorMessage = null;

  try {
    if (opts.verbose) {
      process.stderr.write(`[${persona.id}] Building blueprint (${persona.title})...\n`);
    }
    const built = await resumeMod.buildBlueprintFromResumeOrBio(persona.bio, {
      catalog,
      apiKey: effectiveAiKey || undefined,
      refineWithGemini: canUseAi,
      readerName: persona.reader_name,
    });
    blueprint = built.blueprint;
    refinedByAi = Boolean(built.refinedByAi);
    bpValidation = blueprintMod.validateBlueprint(blueprint);
    if (bpValidation.valid) {
      await dbMod.saveBlueprint(blueprint);
    }

    if (opts.verbose) {
      process.stderr.write(`[${persona.id}] Compiling edition...\n`);
    }
    const runResult = await pipelineMod.runFreshOnOpen(blueprint, {
      apiKey: effectiveAiKey || undefined,
      forceRebuild: true,
      poolUrl: "./daily_pool.json",
      onProgress: (msg) => progressLog.push(msg),
      onBuildEvent: (ev) => buildEvents.push(ev),
    });
    edition = runResult.edition;
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : String(err);
    if (opts.verbose) {
      process.stderr.write(`[${persona.id}] ERROR: ${errorMessage}\n`);
    }
  }

  const telemetry = browserEnv.getTelemetry();
  const stories = edition ? flattenEditionStories(edition) : [];

  const detFresh = scoreFreshness(edition);
  const detExcl = scoreExclusionsLangCity(persona, blueprint, edition);
  const detTrust = scoreTrust(edition);

  let llmJudge = null;
  if (opts.deterministicOnly) {
    llmJudge = { status: "skipped_deterministic_only" };
  } else if (!edition) {
    llmJudge = { status: "skipped_build_error", error: errorMessage };
  } else if (!opts.proxyUrl && !opts.apiKey) {
    llmJudge = { status: "skipped_no_ai_endpoint" };
  } else {
    try {
      if (opts.verbose) {
        process.stderr.write(`[${persona.id}] Running strict LLM rubric judge (T=0)...\n`);
      }
      const judgePrompt = buildStrictJudgePrompt(persona, edition, stories);
      const { parsed, transport, model } = await callJudgeLlm({
        prompt: judgePrompt,
        proxyUrl: opts.proxyUrl,
        apiKey: opts.apiKey,
        realFetch: browserEnv.realFetch,
        personaId: persona.id,
      });
      llmJudge = {
        ...verifyAndScoreJudgeOutput(persona, stories, parsed, detExcl.excluded_story_ids),
        transport,
        model,
      };
    } catch (err) {
      llmJudge = {
        status: "judge_error",
        error: err instanceof Error ? err.message : String(err),
      };
      if (opts.verbose) {
        process.stderr.write(`[${persona.id}] Judge ERROR: ${llmJudge.error}\n`);
      }
    }
  }

  const detTotal = round1(detFresh.score + detExcl.score + detTrust.score);
  const hasFullScore = llmJudge?.status === "ok";
  const totalScore = hasFullScore
    ? round1(detTotal + llmJudge.rel_score + llmJudge.bio_score + llmJudge.ic_score)
    : detTotal;
  const maxPossible = hasFullScore ? 100 : 40;

  const deltaVsPrev =
    prevPersonaInfo &&
    typeof prevPersonaInfo.total === "number" &&
    prevPersonaInfo.max_possible === maxPossible
      ? round1(totalScore - prevPersonaInfo.total)
      : null;
  const deltaVsMuse =
    typeof persona.muse_baseline === "number" && hasFullScore
      ? round1(totalScore - persona.muse_baseline)
      : null;
  const displayDelta = deltaVsPrev !== null ? deltaVsPrev : deltaVsMuse;

  const hardFails = Array.from(
    new Set([
      ...(errorMessage ? ["ERROR"] : []),
      ...detFresh.hard_fails,
      ...detExcl.hard_fails,
      ...detTrust.hard_fails,
    ])
  );

  const topGapsLine = errorMessage
    ? `Build error: ${errorMessage.slice(0, 55)}`
    : buildTopGapsSummary(detFresh, detExcl, detTrust, llmJudge);

  const durationMs = Date.now() - startedAt;

  return {
    audit: {
      id: persona.id,
      short_label: persona.short_label,
      title: persona.title,
      reader_name: persona.reader_name,
      muse_id: persona.muse_id,
      muse_baseline: persona.muse_baseline,
      bio: persona.bio,
      expected_city: persona.expected_city || null,
      exclusions: persona.exclusions || [],
      requested_language: persona.requested_language || null,
      checklist: persona.checklist || [],
      error: errorMessage,
      duration_ms: durationMs,
      scores: {
        total: totalScore,
        max_possible: maxPossible,
        deterministic_subtotal: detTotal,
        delta: displayDelta,
        delta_vs_prev: deltaVsPrev,
        delta_vs_muse: deltaVsMuse,
        rel: hasFullScore ? llmJudge.rel_score : null,
        bio: hasFullScore ? llmJudge.bio_score : null,
        fresh: detFresh.score,
        excl: detExcl.score,
        trust: detTrust.score,
        ic: hasFullScore ? llmJudge.ic_score : null,
        interconnectivity: hasFullScore ? llmJudge.interconnectivity : null,
        click: hasFullScore ? llmJudge.click : null,
      },
      gates: {
        passed: hardFails.length === 0,
        hard_fails: hardFails,
      },
      top_gaps_summary: topGapsLine,
      blueprint_audit: blueprint
        ? {
            valid: bpValidation.valid,
            validation_errors: bpValidation.errors,
            refined_by_ai: refinedByAi,
            role: blueprint.profile.role,
            field: blueprint.profile.field,
            cities: blueprint.profile.cities,
            roots_country: blueprint.profile.roots_country || null,
            requested_language: blueprint.profile.requested_language || null,
            checklist_interests: blueprint.profile.checklist_interests || null,
            watchlist: blueprint.profile.watchlist,
            boost_entities: blueprint.editorial.boost_entities,
            mute_entities: blueprint.editorial.mute_entities,
            sections: blueprint.sections.map((s) => ({
              slug: s.slug,
              title: s.title,
              source_domains: s.source_domains,
              stories: s.stories,
              outside_bubble_slot: Boolean(s.outside_bubble_slot),
              is_outside_bubble_section: Boolean(s.is_outside_bubble_section),
            })),
          }
        : null,
      deterministic: {
        freshness: detFresh,
        exclusions_lang_city: detExcl,
        trust: detTrust,
      },
      llm_judge: llmJudge,
      edition_audit: edition
        ? {
            date: edition.date,
            date_display: edition.date_display,
            compiled_at: edition.compiled_at || null,
            pool_generated_at: edition.pool_generated_at || null,
            llm_enhanced: Boolean(edition.llm_enhanced),
            llm_call_count: edition.llm_call_count ?? 0,
            llm_provider: edition.llm_provider || null,
            llm_model: edition.llm_model || null,
            llm_error: edition.llm_error || null,
            requested_language_notice: edition.requested_language_notice || null,
            weather: edition.weather || null,
            secondary_weather: edition.secondary_weather || null,
            stock_quotes: edition.stock_quotes || [],
            quotes_source: edition.quotes_source || edition.coverage_receipt?.quotes_source || null,
            quotes_fetched_at:
              edition.quotes_fetched_at || edition.coverage_receipt?.quotes_fetched_at || null,
            coverage_receipt: edition.coverage_receipt || null,
            suggestions: edition.suggestions || null,
            front_page: edition.editors_brief || null,
            sections: (edition.sections || []).map((s) => ({
              slug: s.slug,
              title: s.title,
              subtitle: s.subtitle,
              hub_teaser: s.hub_teaser,
              editorial_headline: s.editorial_headline,
              editorial_paragraphs: s.editorial_paragraphs,
              story_count: (s.articles || []).length,
              stories_limit: s.stories_limit,
              is_outside_bubble_section:
                s.slug === "outside_bubble" || Boolean(s.is_outside_bubble_section),
            })),
            all_stories: stories.map((entry) => ({
              story_id: entry.story_id,
              section_slug: entry.section_slug,
              section_title: entry.section_title,
              title: entry.article.title,
              source: entry.article.source,
              url: entry.article.url,
              domain: entry.article.domain || null,
              published_at: entry.article.published_at || null,
              age: detFresh.story_ages[entry.story_id] || null,
              is_outside_bubble:
                Boolean(entry.article.is_outside_bubble) || entry.section_is_outside_bubble,
              short_hook: entry.article.short_hook || "",
              why_selected: entry.article.why_selected || "",
            })),
          }
        : null,
      telemetry: {
        ...telemetry,
        build_events_count: buildEvents.length,
        build_event_stages: Array.from(new Set(buildEvents.map((e) => e.stage).filter(Boolean))),
        progress_steps: progressLog,
      },
    },
    blueprint,
    edition,
  };
}

// ---------------------------------------------------------------------------
// Summary Statistics & Crisp Markdown Table Rendering
// ---------------------------------------------------------------------------

function fmtNum(v, digits = 1) {
  return typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : "—";
}

function fmtDelta(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  if (v > 0) return `+${v.toFixed(1)}`;
  return v.toFixed(1);
}

function meanOf(nums) {
  const valid = nums.filter((n) => typeof n === "number" && Number.isFinite(n));
  if (valid.length === 0) return null;
  return round1(valid.reduce((a, b) => a + b, 0) / valid.length);
}

function computeSummary(audits, hasPrev) {
  const scores = audits.map((a) => a.scores.total);
  const fullMode = audits.every((a) => a.scores.max_possible === 100);
  const meanScore = meanOf(scores);

  let minScore = null;
  let minPersona = null;
  for (const a of audits) {
    if (minScore === null || a.scores.total < minScore) {
      minScore = a.scores.total;
      minPersona = a.id;
    }
  }

  const museAudits = audits.filter((a) => typeof a.muse_baseline === "number");
  const museSubsetMean = meanOf(museAudits.map((a) => a.scores.total));
  const museBaselineMean = meanOf(museAudits.map((a) => a.muse_baseline));
  const museBaselineMin =
    museAudits.length > 0 ? Math.min(...museAudits.map((a) => a.muse_baseline)) : null;

  const subscoresMean = {
    rel: meanOf(audits.map((a) => a.scores.rel)),
    bio: meanOf(audits.map((a) => a.scores.bio)),
    fresh: meanOf(audits.map((a) => a.scores.fresh)),
    excl: meanOf(audits.map((a) => a.scores.excl)),
    trust: meanOf(audits.map((a) => a.scores.trust)),
    ic: meanOf(audits.map((a) => a.scores.ic)),
  };

  const deltaMeanVsPrev = hasPrev ? meanOf(audits.map((a) => a.scores.delta_vs_prev)) : null;
  const deltaMeanVsMuse =
    fullMode && museSubsetMean !== null && museBaselineMean !== null
      ? round1(museSubsetMean - museBaselineMean)
      : null;

  const hardFailCount = audits.filter((a) => !a.gates.passed).length;

  return {
    persona_count: audits.length,
    full_rubric_scored: fullMode,
    max_possible: fullMode ? 100 : 40,
    mean_score: meanScore,
    min_score: minScore,
    min_persona: minPersona,
    muse_subset_count: museAudits.length,
    muse_subset_mean: museSubsetMean,
    muse_baseline_mean: museBaselineMean,
    muse_baseline_min: museBaselineMin,
    delta_mean_vs_prev: deltaMeanVsPrev,
    delta_mean_vs_muse: deltaMeanVsMuse,
    hard_fail_count: hardFailCount,
    subscores_mean: subscoresMean,
  };
}

function renderMarkdownTable(audits, summary, opts, prevRunLabel) {
  const lines = [];
  const modeLabel = opts.deterministicOnly
    ? "Deterministic-Only (/40; LLM judge skipped)"
    : summary.full_rubric_scored
      ? "Full Muse Rubric (/100)"
      : "Mixed / Partial (some LLM judge calls skipped)";
  const deltaBasis = prevRunLabel
    ? `vs --prev (${prevRunLabel})`
    : "vs Muse baseline (no --prev)";

  lines.push(`### Morning Gazette Eval — \`${opts.runLabel}\` (${modeLabel})`);
  lines.push(`_Delta basis: ${deltaBasis}_`);
  lines.push("");
  lines.push(
    "| Persona | Muse | Score | Delta | Rel/30 | Bio/20 | Fresh/20 | Excl/10 | Trust/10 | IC/10 | Gates | Top Gaps |"
  );
  lines.push(
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |"
  );

  for (const a of audits) {
    const s = a.scores;
    const scoreStr =
      s.max_possible === 100 ? fmtNum(s.total) : `${fmtNum(s.total)}/40*`;
    const icStr =
      s.ic !== null ? `${s.ic} (${s.interconnectivity}+${s.click})` : "—";
    const gateStr = a.gates.passed
      ? "PASS"
      : `FAIL(${a.gates.hard_fails.join(",")})`;
    const museStr = typeof a.muse_baseline === "number" ? String(a.muse_baseline) : "—";
    const gapsEscaped = String(a.top_gaps_summary || "").replace(/\|/g, "/");

    lines.push(
      `| ${a.short_label} | ${museStr} | ${scoreStr} | ${fmtDelta(s.delta)} | ${fmtNum(
        s.rel
      )} | ${fmtNum(s.bio)} | ${fmtNum(s.fresh)} | ${fmtNum(s.excl)} | ${fmtNum(
        s.trust
      )} | ${icStr} | ${gateStr} | ${gapsEscaped} |`
    );
  }

  // Mean (All)
  const sm = summary.subscores_mean;
  const meanScoreStr =
    summary.max_possible === 100
      ? fmtNum(summary.mean_score)
      : `${fmtNum(summary.mean_score)}/40*`;
  const meanDeltaStr = prevRunLabel
    ? fmtDelta(summary.delta_mean_vs_prev)
    : fmtDelta(summary.delta_mean_vs_muse);
  const gatesAllStr =
    summary.hard_fail_count === 0
      ? `ALL PASS (${summary.persona_count}/${summary.persona_count})`
      : `${summary.hard_fail_count}/${summary.persona_count} FAIL`;

  lines.push(
    `| **Mean (All)** | ${fmtNum(summary.muse_baseline_mean)} | **${meanScoreStr}** | **${meanDeltaStr}** | ${fmtNum(
      sm.rel
    )} | ${fmtNum(sm.bio)} | ${fmtNum(sm.fresh)} | ${fmtNum(sm.excl)} | ${fmtNum(
      sm.trust
    )} | ${fmtNum(sm.ic)} | ${gatesAllStr} | — |`
  );

  // Mean (M1-M5) when mixed with N1-N5
  if (summary.muse_subset_count > 0 && summary.muse_subset_count < summary.persona_count) {
    const museOnly = audits.filter((a) => typeof a.muse_baseline === "number");
    const museScoreStr =
      summary.max_possible === 100
        ? fmtNum(summary.muse_subset_mean)
        : `${fmtNum(summary.muse_subset_mean)}/40*`;
    const museDelta = prevRunLabel
      ? fmtDelta(meanOf(museOnly.map((a) => a.scores.delta_vs_prev)))
      : fmtDelta(summary.delta_mean_vs_muse);
    lines.push(
      `| **Mean (M1–M5)** | ${fmtNum(summary.muse_baseline_mean)} | **${museScoreStr}** | **${museDelta}** | ${fmtNum(
        meanOf(museOnly.map((a) => a.scores.rel))
      )} | ${fmtNum(meanOf(museOnly.map((a) => a.scores.bio)))} | ${fmtNum(
        meanOf(museOnly.map((a) => a.scores.fresh))
      )} | ${fmtNum(meanOf(museOnly.map((a) => a.scores.excl)))} | ${fmtNum(
        meanOf(museOnly.map((a) => a.scores.trust))
      )} | ${fmtNum(meanOf(museOnly.map((a) => a.scores.ic)))} | — | vs Muse 5-persona baseline |`
    );
  }

  // Min (All)
  const minStr =
    summary.min_score !== null
      ? summary.max_possible === 100
        ? `${fmtNum(summary.min_score)} (${summary.min_persona})`
        : `${fmtNum(summary.min_score)}/40* (${summary.min_persona})`
      : "—";
  const minMuseStr =
    typeof summary.muse_baseline_min === "number" ? String(summary.muse_baseline_min) : "—";
  lines.push(
    `| **Min (All)** | ${minMuseStr} | **${minStr}** | — | — | — | — | — | — | — | — | Lowest-scoring persona |`
  );

  if (opts.deterministicOnly || !summary.full_rubric_scored) {
    lines.push("");
    lines.push(
      "_* Score reflects Deterministic subtotal (/40) because LLM judge was skipped or unavailable._"
    );
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Export Editions for Live Preview UI Inspection
// ---------------------------------------------------------------------------

function writeExportedEditions(exportPath, runLabel, results) {
  if (exportPath.toLowerCase().endsWith(".json")) {
    fs.mkdirSync(path.dirname(exportPath), { recursive: true });
    const bundle = {
      schema_version: "1.0",
      run_label: runLabel,
      generated_at: new Date().toISOString(),
      editions: results
        .filter((r) => Boolean(r.edition))
        .map((r) => ({
          id: r.audit.id,
          short_label: r.audit.short_label,
          title: r.audit.title,
          readerName: r.audit.reader_name,
          locationTag: r.audit.expected_city || "",
          muse_baseline: r.audit.muse_baseline,
          scores: r.audit.scores,
          gates: r.audit.gates,
          blueprint: r.blueprint,
          edition: r.edition,
        })),
    };
    fs.writeFileSync(exportPath, JSON.stringify(bundle, null, 2), "utf-8");
    return;
  }

  // Directory export: compatible with web/public/demos/ (index.json + <id>.json)
  fs.mkdirSync(exportPath, { recursive: true });
  const demosIndex = [];
  for (const r of results) {
    if (!r.edition) continue;
    const slugId = r.audit.id.toLowerCase();
    const filename = `${slugId}.json`;
    fs.writeFileSync(
      path.join(exportPath, filename),
      JSON.stringify(r.edition, null, 2),
      "utf-8"
    );
    demosIndex.push({
      id: slugId,
      title: `${r.audit.id}: ${r.audit.title}`,
      readerName: r.audit.reader_name,
      locationTag: r.audit.expected_city || "",
      summary: r.audit.bio,
      subtitle: `Score ${fmtNum(r.audit.scores.total)}/${r.audit.scores.max_possible} · ${r.audit.top_gaps_summary}`,
      file: `./${filename}`,
    });
  }
  fs.writeFileSync(
    path.join(exportPath, "index.json"),
    JSON.stringify({ run_label: runLabel, generated_at: new Date().toISOString(), demos: demosIndex }, null, 2),
    "utf-8"
  );
}

// ---------------------------------------------------------------------------
// Main Entrypoint
// ---------------------------------------------------------------------------

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(2);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (!fs.existsSync(opts.configPath)) {
    process.stderr.write(`Error: Personas config not found at ${opts.configPath}\n`);
    process.exit(1);
  }
  const config = JSON.parse(fs.readFileSync(opts.configPath, "utf-8"));
  let personas = Array.isArray(config.personas) ? config.personas : [];
  if (opts.personasFilter && opts.personasFilter.length > 0) {
    const filterSet = new Set(opts.personasFilter);
    personas = personas.filter((p) => filterSet.has(String(p.id).toUpperCase()));
    if (personas.length === 0) {
      process.stderr.write(
        `Error: --personas matched none of [${config.personas.map((p) => p.id).join(", ")}]\n`
      );
      process.exit(1);
    }
  }

  // Load previous run JSON for Delta comparison if provided
  const prevScoresById = new Map();
  let prevRunLabel = null;
  if (opts.prevPath) {
    if (!fs.existsSync(opts.prevPath)) {
      process.stderr.write(`Warning: --prev file not found at ${opts.prevPath}; skipping delta.\n`);
    } else {
      const prevJson = JSON.parse(fs.readFileSync(opts.prevPath, "utf-8"));
      prevRunLabel = prevJson.run_label || path.basename(opts.prevPath);
      for (const p of Array.isArray(prevJson.personas) ? prevJson.personas : []) {
        if (p?.id && typeof p?.scores?.total === "number") {
          prevScoresById.set(String(p.id).toUpperCase(), {
            total: p.scores.total,
            max_possible: p.scores.max_possible ?? 100,
          });
        }
      }
    }
  }

  const browserEnv = installBrowserEnvironment(WEB_PUBLIC_DIR);
  const catalogRaw = browserEnv.readPublicAsset("sources_catalog.json");
  const catalog = catalogRaw ? JSON.parse(catalogRaw) : null;

  let viteServer = null;
  try {
    const modules = await loadAppModules(opts.proxyUrl);
    viteServer = modules.vite;

    if (opts.verbose) {
      process.stderr.write(
        `Loaded Morning Gazette TS modules via Vite SSR (proxyUrl=${
          opts.proxyUrl ? "configured" : "none"
        }, mode=${opts.deterministicOnly ? "deterministic-only" : "full"}).\n`
      );
    }

    const results = [];
    for (let idx = 0; idx < personas.length; idx += 1) {
      const persona = personas[idx];
      if (idx > 0 && opts.paceMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, opts.paceMs));
      }
      const prevInfo = prevScoresById.get(String(persona.id).toUpperCase()) || null;
      const res = await evaluatePersona({
        persona,
        catalog,
        modules,
        browserEnv,
        opts,
        prevPersonaInfo: prevInfo,
      });
      results.push(res);
    }

    const audits = results.map((r) => r.audit);
    const summary = computeSummary(audits, Boolean(prevRunLabel));

    const report = {
      schema_version: "1.0",
      run_label: opts.runLabel,
      generated_at: new Date().toISOString(),
      mode: opts.deterministicOnly ? "deterministic_only" : "full",
      proxy_url_configured: Boolean(opts.proxyUrl),
      prev_run_label: prevRunLabel,
      summary,
      personas: audits,
    };

    if (opts.outPath) {
      fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
      fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2), "utf-8");
      process.stderr.write(`Wrote audit JSON to ${opts.outPath}\n`);
    }

    if (opts.exportEditionsPath) {
      writeExportedEditions(opts.exportEditionsPath, opts.runLabel, results);
      process.stderr.write(`Exported editions to ${opts.exportEditionsPath}\n`);
    }

    const markdownTable = renderMarkdownTable(audits, summary, opts, prevRunLabel);
    process.stdout.write(`${markdownTable}\n`);
  } finally {
    if (viteServer) {
      await viteServer.close();
    }
  }
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err instanceof Error ? err.stack || err.message : String(err)}\n`);
  process.exit(1);
});
