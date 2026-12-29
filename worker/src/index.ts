/**
 * Stateless House-Trial AI Proxy + Live Persona News & Quotes Worker for The Morning Gazette.
 *
 * - Keeps GEMINI_API_KEY strictly server-side (Cloudflare Worker Secret).
 * - Enforces 3 free AI paper builds per anonymous user (30-day window, max 4–6 LLM
 *   calls per X-MG-Build-Id so a paper never cuts off halfway) and a hard global
 *   cap of 200 calls/day across all visitors.
 * - `/v1/fetch-news`: Up to 12 targeted `geo` (Google News Geo RSS + curated local outlets)
 *   and `search` (Google News `when:2d` + Bing News RSS rich-snippet enrichment) queries
 *   with strict 72h freshness enforcement, deduping, and 25-min KV caching (`nc:<sha256>`).
 * - `/v1/quotes`: Yahoo Finance live quotes with 10-min per-symbol KV caching (`nc:<sha256>`),
 *   returning `{ quotes, source: "Yahoo Finance", fetched_at }`.
 */

import { lookupLocalOutlets } from "./localOutlets";
import { QuotaLedgerDO, type QuotaCheckRequest, type QuotaCheckResponse } from "./quotaLedger";
export { QuotaLedgerDO };

export interface Env {
  GEMINI_API_KEY: string;
  MG_QUOTA?: KVNamespace;
  MG_NEWS_CACHE?: KVNamespace;
  QUOTA_LEDGER?: DurableObjectNamespace;
  TEST_MODE?: string;
  HOUSE_AI_ENABLED?: string;
  OWNER_BYPASS_SECRET?: string;
  USER_FREE_BUILDS?: string;
  MAX_CALLS_PER_BUILD?: string;
  GLOBAL_DAILY_LIMIT?: string;
  IP_DAILY_GENERATE_LIMIT?: string;
  IP_DAILY_FETCH_LIMIT?: string;
  ALLOWED_ORIGINS?: string;
}

const MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite-preview",
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
];

const NEWS_CACHE_TTL_SECONDS = 1500; // 25 minutes
const QUOTE_CACHE_TTL_SECONDS = 600; // 10 minutes
const MAX_NEWS_QUERIES = 12;
const MAX_ARTICLE_AGE_MS = 72 * 3_600_000; // Strict 72-hour freshness cap
const MAX_FUTURE_SKEW_MS = 3_600_000; // Reject > now + 1 hour

interface UserQuotaRecord {
  builds: Record<string, number>;
}

interface FetchNewsQueryInput {
  query?: string;
  domain?: string;
  label?: string;
  type?: "search" | "geo";
  city?: string;
  interest_tag?: string;
  max_age_hours?: number;
  ladder_level?: "L0" | "L1" | "L2";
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
  snippet_quality: "rich" | "headline_only";
  query_label?: string;
  interest_tag?: string;
  geo_tag?: string;
  ladder_level?: "L0" | "L1" | "L2";
  freshness_window?: "72h" | "120h";
}

interface CachedQuoteEntry {
  price: string;
  change_pct: string;
  is_up: boolean;
  fetched_at: string;
}

function isOriginAllowed(origin: string, allowedCsv: string): boolean {
  const allowed = allowedCsv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowed.length === 0 || allowed.includes("*")) return true;
  if (!origin) return false;
  return allowed.includes(origin);
}

function isOwnerBypassValid(request: Request, env: Env): boolean {
  const secret = (env.OWNER_BYPASS_SECRET || "").trim();
  if (secret.length < 16) return false;
  const provided = (request.headers.get("X-MG-Owner-Bypass") || "").trim();
  if (provided.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i += 1) {
    diff |= secret.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return diff === 0;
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
    "Access-Control-Allow-Headers": "Content-Type, X-MG-Client-Id, X-MG-Build-Id, X-MG-Owner-Bypass",
    Vary: "Origin",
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
  maxOutputTokens: number,
  timeoutMs = 25_000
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(aiStudioUrl, {
      method: "POST",
      headers: reqHeaders,
      body: payload,
      signal: controller.signal,
    });
    if (!resp.ok && apiKey.trim().startsWith("AQ.") && (resp.status === 401 || resp.status === 403)) {
      const vertexUrl = `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(
        model
      )}:generateContent`;
      return await fetch(vertexUrl, {
        method: "POST",
        headers: reqHeaders,
        body: payload,
        signal: controller.signal,
      });
    }
    return resp;
  } catch (err) {
    // Convert upstream timeout/abort into HTTP 504 so model fallback loop cleanly steps to next model
    const isAbort = err instanceof Error && err.name === "AbortError";
    return new Response(
      JSON.stringify({ error: isAbort ? `Upstream model ${model} timed out after ${timeoutMs}ms` : String(err) }),
      { status: isAbort ? 504 : 502 }
    );
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlNamedEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&hellip;/gi, "...")
    .replace(/&rsquo;|&lsquo;|&#8217;|&#8216;|&#x2019;|&#x2018;/gi, "'")
    .replace(/&rdquo;|&ldquo;|&#8220;|&#8221;|&#x201c;|&#x201d;/gi, '"')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function decodeXmlEntities(s: string): string {
  if (!s) return "";
  // Unwrap CDATA, decode XML entities (including double-encoded HTML inside RSS descriptions), strip tags
  const unwrapped = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const firstPass = decodeHtmlNamedEntities(unwrapped);
  const noScriptsOrLists = firstPass
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeHtmlNamedEntities(noScriptsOrLists).replace(/\s+/g, " ").trim();
}

function extractRawXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = block.match(re);
  return m ? m[1] : "";
}

function extractXmlTag(block: string, tag: string): string {
  return decodeXmlEntities(extractRawXmlTag(block, tag));
}

function extractLinkFromBlock(block: string): string {
  // Standard RSS <link>https://...</link>
  const rssLink = extractXmlTag(block, "link");
  if (rssLink && /^https?:\/\//i.test(rssLink)) return rssLink;

  // Atom <link rel="alternate" href="https://..."/> or <link href="https://..."/>
  const altMatch = block.match(/<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i)
    || block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']alternate["'][^>]*\/?>/i)
    || block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (altMatch) return decodeHtmlNamedEntities(altMatch[1]).trim();

  // Fallback to <guid isPermaLink="true"> or http guid
  const guid = extractXmlTag(block, "guid");
  if (guid && /^https?:\/\//i.test(guid)) return guid;
  return rssLink;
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

function isGoogleNewsRedirectUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "news.google.com" || host.endsWith(".news.google.com");
  } catch {
    return false;
  }
}

function normalizeUrlForDedup(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    const dropParams = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "fbclid",
      "gclid",
      "mc_cid",
      "mc_eid",
      "oc",
      "ref",
      "rss",
      "src",
    ];
    for (const p of dropParams) parsed.searchParams.delete(p);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const path = parsed.pathname.replace(/\/+$/, "") || "/";
    const qs = parsed.searchParams.toString();
    return `${host}${path}${qs ? `?${qs}` : ""}`;
  } catch {
    return (rawUrl || "").trim().toLowerCase();
  }
}

function normalizeTitleForDedup(title: string): string {
  return (title || "")
    .toLowerCase()
    .replace(/['’"`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const LIVE_JUNK_RE =
  /\b(?:daily\s+deal|guitar\s+lessons|mukbang|promo\s+code|coupon\s+code|horoscope|astrology|wordle\s+hint|connections\s+hint|strands\s+hint|crossword\s+answers?|sunday\s+puzzle|gift\s+guide|happy\s+holidays|merry\s+christmas|obituary|obituaries|donate\s+to\s+streetsblog|winning\s+lottery\s+numbers|powerball\s+numbers|mega\s+millions\s+numbers|sponsored\s+content|advertorial|betting\s+sites?|betting\s+guide|best\s+betting|best\s+bets|sportsbook|parlay\s+picks|odds\s+and\s+picks|prediction,?\s+pick,?\s+odds|odds,?\s+spread|top\s+\d+\s+best\s+real\s+estate|real\s+estate\s+agents?\s+in|cbse\s+class|board\s+exam\s+date\s+sheet|sports\s+calendar|tv\s+schedule)\b|\breplay\s*:|^\s*(?:steam\s+down|latest\s+polls)\b|^\s*archive\s*:/i;

const PROMO_SNIPPET_PATTERNS: readonly RegExp[] = [
  /(?:^|\s)the\s+post\s+[^.!?]{2,120}\s+appeared\s+first\s+on\s+[^.!?]+[.!?]?/gi,
  /(?:^|\s)subscribe\s+to\s+(?:our|the)\s+[^.!?]{0,60}newsletter[^.!?]*[.!?]?/gi,
  /(?:^|\s)sign\s+up\s+for\s+(?:our|the)\s+[^.!?]{0,60}newsletter[^.!?]*[.!?]?/gi,
  /(?:^|\s)follow\s+us\s+on\s+google\s+news[^.!?]*[.!?]?/gi,
  /(?:^|\s)support\s+(?:local|independent)\s+journalism[^.!?]*[.!?]?/gi,
  /(?:^|\s)become\s+a\s+(?:member|subscriber)\s+to\s+(?:read|continue)[^.!?]*[.!?]?/gi,
  /(?:^|\s)get\s+the\s+latest\s+[^.!?]{3,60}\s+delivered\s+to\s+your\s+inbox[^.!?]*[.!?]?/gi,
  /(?:^|\s)(?:continue\s+reading|read\s+more\s+at)\b[^.!?]*[.!?]?/gi,
];

function stripPromoBoilerplate(snippet: string): string {
  let out = snippet || "";
  for (const re of PROMO_SNIPPET_PATTERNS) {
    out = out.replace(re, " ");
  }
  return out.replace(/\s+/g, " ").trim();
}

const NON_ARTICLE_PAGE_RE =
  /\b(?:current\s+weather|hourly\s+weather|10-day\s+forecast|extended\s+forecast|weather\s+forecast|air\s+quality\s+index|aqi\s+today|exchange\s+rate\s+today|live\s+rate\s+chart|currency\s+converter|stock\s+price\s+history|share\s+price\s+history|historical\s+stock\s+price|stock\s+forecast|price\s+forecast|price\s+target\s+and\s+forecast|grade\s*(?:&|and)\s*metrics|quant\s+rating|valuation\s+metrics|dividend\s+history|market\s+cap\s+history|live\s+share\s+price|share\s+price\s+today|stock\s+quote|is\s+hiring|now\s+hiring|jobs?\s+in\s+[A-Z]|careers?\s+at\s+)\b|^\s*convert\s+\d+(?:\.\d+)?\s+[a-z0-9]{2,8}\b.*\bto\s+[a-z0-9]{2,8}\b|,\s*(?:LP|L\.P\.|Inc\.|Corp\.|PLC|Ltd\.?)\s*\([A-Z0-9.:-]{1,8}\)\s*$|\([A-Z]{1,5}\)\s*(?:stock|share\s+price|quote|chart|forecast|history|price|metrics)?\s*$/i;

const FOREIGN_LATIN_STOPWORDS: Record<string, Set<string>> = {
  es: new Set(["el", "la", "los", "las", "del", "para", "con", "una", "por", "que", "como", "sobre", "tras", "ante"]),
  fr: new Set(["le", "la", "les", "des", "du", "dans", "pour", "avec", "sur", "une", "est", "sont", "aux", "par"]),
  de: new Set(["der", "die", "das", "und", "mit", "für", "von", "ein", "eine", "ist", "sind", "nach", "über", "bei"]),
  pt: new Set(["dos", "das", "com", "para", "uma", "pelo", "pela", "não", "mais", "como", "sobre", "após"]),
  da: new Set(["og", "det", "der", "med", "til", "fra", "som", "på", "af", "efter", "bliver", "ikke", "kan", "vil", "mod", "vejr", "regn", "dansk", "danmark", "vejrudsigt", "blæst", "sne", "byger", "grader"]),
  nl: new Set(["het", "een", "van", "voor", "met", "op", "aan", "door", "maar", "niet", "zijn", "wordt", "naar", "over"]),
  vi: new Set(["của", "và", "các", "trong", "cho", "tại", "với", "được", "này", "khi", "sau", "từ", "về", "không", "những", "người"]),
};
const VIETNAMESE_SPECIFIC_RE = /[\u0102\u0103\u0110\u0111\u01A0\u01A1\u01AF\u01B0\u1EA0-\u1EF9]/g;
const SCANDINAVIAN_WEATHER_RE = /\b(?:regn|byger|vejr|vejrudsigt|blæst|slud|nedbør|tordenvejr|solskin)\b/i;
const ENGLISH_TITLE_STOPWORDS = new Set([
  "the", "of", "to", "in", "for", "on", "with", "at", "by", "from", "as", "is", "are", "was", "after", "over", "new",
]);

function isLikelyForeignLatinTitle(title: string): boolean {
  const raw = title || "";
  // Vietnamese uses distinctive stacked diacritics absent in English
  const viChars = raw.match(VIETNAMESE_SPECIFIC_RE) || [];
  if (viChars.length >= 2) return true;
  if (SCANDINAVIAN_WEATHER_RE.test(raw)) return true;

  const words = raw.toLowerCase().match(/[a-z\u00c0-\u024f\u1e00-\u1eff]{2,}/g) || [];
  if (words.length < 4) return false;
  let enHits = 0;
  for (const w of words) {
    if (ENGLISH_TITLE_STOPWORDS.has(w)) enHits += 1;
  }
  for (const sw of Object.values(FOREIGN_LATIN_STOPWORDS)) {
    let fHits = 0;
    for (const w of words) {
      if (sw.has(w)) fHits += 1;
    }
    if ((fHits >= 3 && fHits > enHits) || (fHits >= 2 && enHits === 0)) return true;
  }
  return false;
}

const GENERIC_NON_QUALIFYING_TERMS = new Set([
  "public", "policy", "risk", "health", "energy", "services", "costs", "cost", "market", "markets",
  "industry", "sector", "global", "national", "regional", "system", "report", "guide", "management",
  "operations", "analysis", "strategy", "finance", "economic", "research", "science", "data", "work",
  "world", "local", "news", "city", "latest", "today", "update", "updates", "general",
]);

function isPredominantlyLatinEnglish(text: string): boolean {
  const letters = text.match(/\p{L}/gu) || [];
  if (letters.length === 0) return false;
  const latin = text.match(/[A-Za-z\u00C0-\u024F]/g) || [];
  if (latin.length / letters.length < 0.65) return false;
  return !isLikelyForeignLatinTitle(text);
}

function tokenizeWords(text: string): string[] {
  return (text || "").toLowerCase().match(/[a-z0-9\u00c0-\u024f]{2,}/g) || [];
}

/**
 * Classify snippet richness: "rich" iff the snippet adds >= 12 unique words beyond the title.
 */
function classifySnippetQuality(title: string, snippet: string): "rich" | "headline_only" {
  const cleanSnippet = (snippet || "").trim();
  const cleanTitle = (title || "").trim();
  if (!cleanSnippet || cleanSnippet.toLowerCase() === cleanTitle.toLowerCase()) {
    return "headline_only";
  }
  const titleWords = new Set(tokenizeWords(cleanTitle));
  const extraUnique = new Set<string>();
  for (const w of tokenizeWords(cleanSnippet)) {
    if (!titleWords.has(w)) {
      extraUnique.add(w);
    }
  }
  return extraUnique.size >= 12 ? "rich" : "headline_only";
}

const QUERY_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "news", "local", "city", "latest", "today", "update", "updates", "when",
]);

function extractQueryTerms(query: string): string[] {
  const cleaned = (query || "")
    .toLowerCase()
    .replace(/\b(?:when|site|intitle|inurl):\S+/g, " ")
    .replace(/\b(?:or|and|not)\b/g, " ");
  const longTerms = Array.from(
    new Set(cleaned.match(/[a-z0-9\u00c0-\u024f]{3,}/g) || [])
  ).filter((w) => !QUERY_STOPWORDS.has(w));
  if (longTerms.length > 0) return longTerms;
  return Array.from(new Set(cleaned.match(/[a-z0-9]{2,}/g) || [])).filter(
    (w) => !QUERY_STOPWORDS.has(w)
  );
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileQueryTermRegex(term: string): RegExp {
  const escaped = escapeRegExp(term);
  // Strict full word boundaries for ALL terms so "North" never matches "Northeast" and "ipl" never matches "multiple".
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
}

function extractQuotedPhrases(query: string): string[] {
  const phrases: string[] = [];
  for (const m of (query || "").matchAll(/"([^"]{3,60})"/g)) {
    const p = m[1].trim().toLowerCase();
    if (p) phrases.push(p);
  }
  return phrases;
}

function matchesSearchQueryStrictly(hay: string, rawQuery: string, queryTerms: string[]): boolean {
  if (queryTerms.length === 0) return true;
  const lowHay = hay.toLowerCase();
  const quoted = extractQuotedPhrases(rawQuery);
  if (quoted.length > 0 && quoted.some((p) => lowHay.includes(p))) {
    return true;
  }
  const hasOrOperator = /\bOR\b/.test(rawQuery);
  const distinctiveTerms = queryTerms.filter((t) => !GENERIC_NON_QUALIFYING_TERMS.has(t));
  const distinctiveHits = distinctiveTerms.filter((t) => compileQueryTermRegex(t).test(hay));
  const allHits = queryTerms.filter((t) => compileQueryTermRegex(t).test(hay));

  // Must match at least 1 distinctive (non-generic) term!
  if (distinctiveTerms.length > 0 && distinctiveHits.length === 0) {
    return false;
  }
  // For multi-word non-OR queries (e.g. "Hull risk", "marine insurance hull"), require >=2 query terms
  // so "Hull City v Leeds United" fails "Hull risk"!
  if (!hasOrOperator && queryTerms.length >= 2) {
    return allHits.length >= 2;
  }
  return distinctiveHits.length >= 1 || allHits.length >= 1;
}

function stripTrailingPublisher(title: string, source: string): string {
  const t = title.trim();
  if (!source) return t;
  const escaped = escapeRegExp(source);
  const stripped = t.replace(new RegExp(`\\s[-–—|]\\s*${escaped}\\s*$`, "i"), "").trim();
  return stripped.length >= 12 ? stripped : t;
}

interface ParseRssOptions {
  domain: string;
  queryLabel: string;
  rawQuery?: string;
  interestTag?: string;
  geoTag?: string;
  maxItems: number;
  maxAgeMs?: number;
  queryTerms?: string[];
  fallbackSource?: string;
  defaultTier?: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  ladderLevel?: "L0" | "L1" | "L2";
}

export function parseRssItems(xml: string, opts: ParseRssOptions): LiveNewsItem[] {
  const nowMs = Date.now();
  const ageLimitMs = opts.maxAgeMs ?? MAX_ARTICLE_AGE_MS;
  const out: LiveNewsItem[] = [];
  const rssItems = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const atomEntries = rssItems.length === 0 ? xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [] : [];
  const blocks = rssItems.length > 0 ? rssItems : atomEntries;
  const queryTerms = opts.queryTerms || [];
  const seenUrlKeys = new Set<string>();
  const seenTitleKeys = new Set<string>();

  for (let i = 0; i < blocks.length && out.length < opts.maxItems; i += 1) {
    const blk = blocks[i];
    let title = extractXmlTag(blk, "title");
    const rawLink = extractLinkFromBlock(blk);
    const url = unwrapRedirectUrl(rawLink);
    let source =
      extractXmlTag(blk, "News:Source") ||
      extractXmlTag(blk, "source") ||
      opts.fallbackSource ||
      "";
    const pubRaw =
      extractXmlTag(blk, "pubDate") ||
      extractXmlTag(blk, "published") ||
      extractXmlTag(blk, "updated") ||
      extractXmlTag(blk, "dc:date");

    if (!title || !url || !/^https?:\/\//i.test(url)) continue;
    if (!isPredominantlyLatinEnglish(title)) continue;
    // Reject section/index pages with titles of 3 words or fewer, weather/quote/job pages
    if (title.trim().split(/\s+/).length <= 3) continue;
    if (NON_ARTICLE_PAGE_RE.test(title)) continue;

    // Extract publisher from trailing " - Source Name" if missing, and strip duplicate suffix from title
    if (!source && title.includes(" - ")) {
      const idx = title.lastIndexOf(" - ");
      const tail = title.slice(idx + 3).trim();
      if (tail.length >= 2 && tail.length <= 48) {
        source = tail;
        title = title.slice(0, idx).trim();
      }
    } else if (source) {
      title = stripTrailingPublisher(title, source);
    }

    if (!source) {
      try {
        source = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        source = "Live News";
      }
    }

    const rawDesc =
      extractRawXmlTag(blk, "description") ||
      extractRawXmlTag(blk, "summary") ||
      extractRawXmlTag(blk, "content:encoded") ||
      extractRawXmlTag(blk, "content");

    // Google News RSS descriptions only echo <a href="news.google.com/...">Title</a> Source (or <ol> link lists)
    const isGoogleAggStub =
      isGoogleNewsRedirectUrl(url) &&
      /(?:news\.google\.com\/rss\/articles|<ol>)/i.test(decodeHtmlNamedEntities(rawDesc));

    let snippet = isGoogleAggStub
      ? ""
      : stripPromoBoilerplate(decodeXmlEntities(rawDesc)).slice(0, 480);

    // Avoid echoing "Title - Source" as snippet
    if (snippet && normalizeTitleForDedup(snippet) === normalizeTitleForDedup(title)) {
      snippet = "";
    }

    if (LIVE_JUNK_RE.test(`${title} ${snippet}`) || NON_ARTICLE_PAGE_RE.test(`${title} ${snippet}`)) continue;

    // Require distinctive term(s) of the query (full word boundaries; >=2 terms for multi-word queries)
    if (queryTerms.length > 0) {
      const hay = `${title} ${snippet}`;
      if (!matchesSearchQueryStrictly(hay, opts.rawQuery || queryTerms.join(" "), queryTerms)) continue;
    }

    const pubMs = pubRaw ? Date.parse(pubRaw) : NaN;
    if (Number.isNaN(pubMs)) continue;
    if (pubMs > nowMs + MAX_FUTURE_SKEW_MS) continue; // Reject future-dated (> now + 1h)
    if (nowMs - pubMs > ageLimitMs) continue; // Strict age cap (72h default, 120h on 5-day ladder)

    const urlKey = normalizeUrlForDedup(url);
    const titleKey = normalizeTitleForDedup(title);
    if (!titleKey || seenUrlKeys.has(urlKey) || seenTitleKeys.has(titleKey)) continue;
    seenUrlKeys.add(urlKey);
    seenTitleKeys.add(titleKey);

    const finalSnippet = snippet || title;
    const snippetQuality = isGoogleAggStub ? "headline_only" : classifySnippetQuality(title, finalSnippet);
    const publishedIso = new Date(pubMs).toISOString();

    const ageHours = (nowMs - pubMs) / 3_600_000;
    const item: LiveNewsItem = {
      id: `live_${opts.domain}_${i}_${Math.abs(pubMs).toString(36)}`,
      title,
      source,
      url,
      domain: opts.domain,
      topic_key: `live_${opts.domain}`,
      tier: opts.defaultTier || "tier_2_trade",
      full_text_allowed: snippetQuality === "rich",
      content_type: "article",
      published_at: publishedIso,
      snippet: finalSnippet,
      snippet_quality: snippetQuality,
      query_label: opts.queryLabel,
      ...(opts.interestTag ? { interest_tag: opts.interestTag } : {}),
      ...(opts.geoTag ? { geo_tag: opts.geoTag } : {}),
      ...(opts.ladderLevel ? { ladder_level: opts.ladderLevel } : {}),
      freshness_window: ageHours > 72 ? "120h" : "72h",
    };
    out.push(item);
  }
  return out;
}

/**
 * Deduplicate items by normalized URL and normalized title.
 * When a duplicate arrives with a richer snippet (or direct non-Google URL), upgrade the existing entry in place.
 */
function mergeAndDedupeItems(lists: LiveNewsItem[][], maxItems?: number): LiveNewsItem[] {
  const merged: LiveNewsItem[] = [];
  const byUrl = new Map<string, number>();
  const byTitle = new Map<string, number>();

  for (const list of lists) {
    for (const item of list) {
      const urlKey = normalizeUrlForDedup(item.url);
      const titleKey = normalizeTitleForDedup(item.title);
      if (!titleKey) continue;

      const existingIdx = byUrl.has(urlKey)
        ? byUrl.get(urlKey)!
        : byTitle.has(titleKey)
          ? byTitle.get(titleKey)!
          : -1;

      if (existingIdx !== -1) {
        const prev = merged[existingIdx];
        // Upgrade headline_only -> rich, or Google News redirect -> direct publisher URL
        const shouldUpgradeSnippet =
          prev.snippet_quality !== "rich" && item.snippet_quality === "rich";
        const shouldUpgradeUrl =
          isGoogleNewsRedirectUrl(prev.url) && !isGoogleNewsRedirectUrl(item.url);
        if (shouldUpgradeSnippet || shouldUpgradeUrl) {
          merged[existingIdx] = {
            ...prev,
            ...(shouldUpgradeSnippet
              ? { snippet: item.snippet, snippet_quality: item.snippet_quality }
              : {}),
            ...(shouldUpgradeUrl ? { url: item.url, source: item.source } : {}),
            geo_tag: prev.geo_tag || item.geo_tag,
            interest_tag: prev.interest_tag || item.interest_tag,
          };
          byUrl.set(normalizeUrlForDedup(merged[existingIdx].url), existingIdx);
        } else if (!prev.geo_tag && item.geo_tag) {
          merged[existingIdx] = { ...prev, geo_tag: item.geo_tag };
        }
        continue;
      }

      const idx = merged.length;
      merged.push(item);
      byUrl.set(urlKey, idx);
      byTitle.set(titleKey, idx);
    }
  }

  // Prioritize rich-snippet items first, then fresher published_at
  merged.sort((a, b) => {
    const aRich = a.snippet_quality === "rich" ? 1 : 0;
    const bRich = b.snippet_quality === "rich" ? 1 : 0;
    if (aRich !== bRich) return bRich - aRich;
    return Date.parse(b.published_at) - Date.parse(a.published_at);
  });

  return typeof maxItems === "number" ? merged.slice(0, maxItems) : merged;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function fetchRssWithTimeout(rssUrl: string, timeoutMs = 4800): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(rssUrl, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept-Language": "en-US,en;q=0.9",
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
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

// Option A Isolated Cache: fast in-isolate memory Map (0 KV writes) + optional separate MG_NEWS_CACHE KV.
// NEVER reads or writes to env.MG_QUOTA!
const ISOLATE_CACHE = new Map<string, { value: string; expiresAt: number }>();
const MAX_ISOLATE_CACHE_ENTRIES = 250;

async function readIsolatedCache(env: Env, key: string): Promise<string | null> {
  const mem = ISOLATE_CACHE.get(key);
  if (mem) {
    if (Date.now() < mem.expiresAt) return mem.value;
    ISOLATE_CACHE.delete(key);
  }
  if (!env.MG_NEWS_CACHE) return null;
  try {
    const val = await env.MG_NEWS_CACHE.get(key);
    if (val) {
      ISOLATE_CACHE.set(key, { value: val, expiresAt: Date.now() + 300_000 });
    }
    return val;
  } catch {
    return null;
  }
}

function writeIsolatedCache(
  env: Env,
  key: string,
  value: string,
  ttlSeconds: number,
  ctx?: ExecutionContext
): void {
  if (ISOLATE_CACHE.size >= MAX_ISOLATE_CACHE_ENTRIES) {
    const firstKey = ISOLATE_CACHE.keys().next().value;
    if (firstKey) ISOLATE_CACHE.delete(firstKey);
  }
  ISOLATE_CACHE.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  if (!env.MG_NEWS_CACHE) return;
  const p = env.MG_NEWS_CACHE.put(key, value, { expirationTtl: ttlSeconds }).catch(() => {
    // Gracefully skip if secondary cache KV write limit is reached — never impacts AI quotas!
  });
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(p);
  }
}

async function callQuotaLedger(env: Env, payload: QuotaCheckRequest): Promise<QuotaCheckResponse> {
  if (env.QUOTA_LEDGER) {
    const id = env.QUOTA_LEDGER.idFromName("global-ledger-v1");
    const stub = env.QUOTA_LEDGER.get(id);
    const resp = await stub.fetch("https://quota-ledger.internal/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return (await resp.json()) as QuotaCheckResponse;
  }
  // Safe fallback if DO binding is absent
  return {
    allowed: true,
    remaining_free_builds: payload.userFreeBuilds || 3,
    global_calls_today: 0,
    global_calls_remaining: payload.globalLimit || 250,
    metrics_today: { ok_200: 0, err_429: 0, err_5xx: 0 },
  };
}

async function safeKvGet(kv: KVNamespace | undefined, key: string): Promise<string | null> {
  if (!kv) return null;
  try {
    return await kv.get(key);
  } catch {
    return null;
  }
}

function scheduleKvPut(
  kv: KVNamespace | undefined,
  key: string,
  value: string,
  expirationTtl: number,
  ctx?: ExecutionContext
): void {
  if (!kv) return;
  const p = kv.put(key, value, { expirationTtl }).catch(() => {
    // Gracefully degrade if KV write quota is reached
  });
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(p);
  }
}

function rehydrateCachedNewsItems(
  cached: LiveNewsItem[],
  domain: string,
  queryLabel: string,
  interestTag: string,
  geoTag?: string,
  maxAgeMs: number = MAX_ARTICLE_AGE_MS,
  ladderLevel?: "L0" | "L1" | "L2"
): LiveNewsItem[] {
  const nowMs = Date.now();
  const out: LiveNewsItem[] = [];
  for (const item of cached) {
    const pubMs = Date.parse(item.published_at);
    if (Number.isNaN(pubMs)) continue;
    if (pubMs > nowMs + MAX_FUTURE_SKEW_MS) continue;
    if (nowMs - pubMs > maxAgeMs) continue;
    const ageHours = (nowMs - pubMs) / 3_600_000;
    out.push({
      ...item,
      domain,
      topic_key: `live_${domain}`,
      query_label: queryLabel,
      interest_tag: interestTag,
      ...(geoTag ? { geo_tag: geoTag } : {}),
      ...(ladderLevel ? { ladder_level: ladderLevel } : {}),
      freshness_window: ageHours > 72 ? "120h" : "72h",
    });
  }
  return out;
}

async function fetchLiveGeoNews(
  city: string,
  label: string,
  interestTag: string,
  maxItems: number,
  env: Env,
  ctx?: ExecutionContext
): Promise<{ items: LiveNewsItem[]; cacheHit: boolean }> {
  const cleanCity = city.trim().slice(0, 100);
  if (!cleanCity) return { items: [], cacheHit: false };

  const domain = "local_news";
  const cacheHash = await sha256Hex(`v4|geo|${cleanCity.toLowerCase()}|${maxItems}`);
  const cacheKey = `nc:${cacheHash}`;

  const cachedRaw = await readIsolatedCache(env, cacheKey);
  if (cachedRaw) {
    try {
      const parsed = JSON.parse(cachedRaw) as LiveNewsItem[];
      if (Array.isArray(parsed)) {
        return {
          items: rehydrateCachedNewsItems(parsed, domain, label, interestTag, cleanCity),
          cacheHit: true,
        };
      }
    } catch {
      // Ignore corrupt cache entry and refetch
    }
  }

  const gnewsGeoUrl = `https://news.google.com/rss/headlines/section/geo/${encodeURIComponent(
    cleanCity
  )}?hl=en-US&gl=US&ceid=US:en`;
  const localFeeds = lookupLocalOutlets(cleanCity, 3);

  const [geoXml, ...outletXmls] = await Promise.all([
    fetchRssWithTimeout(gnewsGeoUrl, 4800),
    ...localFeeds.map((f) => fetchRssWithTimeout(f.url, 4200)),
  ]);

  const parsedBatches: LiveNewsItem[][] = [];

  // Parse curated local outlet feeds first (direct publisher URLs + rich summaries)
  const perOutletCap = Math.max(3, Math.ceil(maxItems / 2));
  for (let i = 0; i < localFeeds.length; i += 1) {
    const xml = outletXmls[i];
    if (!xml) continue;
    const feed = localFeeds[i];
    const tier =
      feed.kind === "npr" || feed.kind === "nonprofit" || feed.kind === "newspaper" || feed.kind === "public"
        ? "tier_1_primary"
        : "tier_2_trade";
    parsedBatches.push(
      parseRssItems(xml, {
        domain,
        queryLabel: label,
        interestTag,
        geoTag: cleanCity,
        maxItems: perOutletCap,
        fallbackSource: feed.name,
        defaultTier: tier,
      })
    );
  }

  // Parse Google News Geo RSS
  if (geoXml) {
    parsedBatches.push(
      parseRssItems(geoXml, {
        domain,
        queryLabel: label,
        interestTag,
        geoTag: cleanCity,
        maxItems: Math.max(maxItems, 8),
        defaultTier: "tier_2_trade",
      })
    );
  }

  let items = mergeAndDedupeItems(parsedBatches, maxItems);

  // Fallback for unlisted/international cities if Google News Geo returned fewer than 3 fresh items.
  // Never quote "City, CC" (e.g. "Rotterdam, NL" returns 0 results); search bare city + expanded country name!
  if (items.length < 3) {
    const cityParts = cleanCity.split(",").map((p) => p.trim()).filter(Boolean);
    const bareCity = cityParts[0] || cleanCity;
    const regionPart = cityParts[1] || "";
    const CC_NAME_MAP: Record<string, string> = {
      NL: "Netherlands", NO: "Norway", ES: "Spain", CA: "Canada", AT: "Austria",
      JP: "Japan", GB: "UK", UK: "UK", IE: "Ireland", CO: "Colombia", DE: "Germany",
      FR: "France", CH: "Switzerland", SG: "Singapore", IN: "India", BR: "Brazil",
      MX: "Mexico", AU: "Australia",
    };
    const expandedRegion = CC_NAME_MAP[regionPart.toUpperCase()] || regionPart;
    const fallbackSearch = `${bareCity} ${expandedRegion}`.replace(/\s+/g, " ").trim();
    const fallbackGUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
      `${fallbackSearch} news when:2d`
    )}&hl=en-US&gl=US&ceid=US:en`;
    const fallbackBUrl = `https://www.bing.com/news/search?q=${encodeURIComponent(
      `${fallbackSearch} news`
    )}&format=rss&qft=interval%3d%227%22&mkt=en-US&setlang=en-US`;
    const [fgXml, fbXml] = await Promise.all([
      fetchRssWithTimeout(fallbackGUrl, 4000),
      fetchRssWithTimeout(fallbackBUrl, 4000),
    ]);
    const extra: LiveNewsItem[][] = [items];
    const cityTerms = extractQueryTerms(bareCity);
    if (fbXml) {
      extra.push(
        parseRssItems(fbXml, {
          domain,
          queryLabel: label,
          interestTag,
          geoTag: cleanCity,
          maxItems,
          queryTerms: cityTerms,
        })
      );
    }
    if (fgXml) {
      extra.push(
        parseRssItems(fgXml, {
          domain,
          queryLabel: label,
          interestTag,
          geoTag: cleanCity,
          maxItems,
          queryTerms: cityTerms,
        })
      );
    }
    items = mergeAndDedupeItems(extra, maxItems);
  }

  if (items.length > 0) {
    writeIsolatedCache(env, cacheKey, JSON.stringify(items), NEWS_CACHE_TTL_SECONDS, ctx);
  }
  return { items, cacheHit: false };
}

async function fetchLiveSearchNews(
  query: string,
  domain: string,
  label: string,
  interestTag: string,
  maxItems: number,
  env: Env,
  ctx?: ExecutionContext,
  maxAgeHours: number = 72,
  ladderLevel?: "L0" | "L1" | "L2"
): Promise<{ items: LiveNewsItem[]; cacheHit: boolean }> {
  const cleanQ = query.trim().slice(0, 140);
  if (!cleanQ) return { items: [], cacheHit: false };

  const clampedHours = Math.max(24, Math.min(120, Math.round(maxAgeHours || 72)));
  const ageLimitMs = clampedHours * 3_600_000;
  const gnewsWhen = clampedHours > 72 ? "5d" : "2d";

  const cacheHash = await sha256Hex(`v6|search|${cleanQ.toLowerCase()}|${maxItems}|${clampedHours}`);
  const cacheKey = `nc:${cacheHash}`;

  const cachedRaw = await readIsolatedCache(env, cacheKey);
  if (cachedRaw) {
    try {
      const parsed = JSON.parse(cachedRaw) as LiveNewsItem[];
      if (Array.isArray(parsed)) {
        return {
          items: rehydrateCachedNewsItems(parsed, domain, label, interestTag, undefined, ageLimitMs, ladderLevel),
          cacheHit: true,
        };
      }
    } catch {
      // Ignore corrupt cache entry and refetch
    }
  }

  const qTerms = extractQueryTerms(cleanQ);
  // Primary: Google News RSS (2-day default or 5-day on 120h ladder, English US)
  const gnewsUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
    `${cleanQ} when:${gnewsWhen}`
  )}&hl=en-US&gl=US&ceid=US:en`;
  const gXml = await fetchRssWithTimeout(gnewsUrl, 4800);
  const gItems = gXml
    ? parseRssItems(gXml, {
        domain,
        queryLabel: label,
        rawQuery: cleanQ,
        interestTag,
        maxItems: Math.max(maxItems, 10),
        maxAgeMs: ageLimitMs,
        queryTerms: qTerms,
        ladderLevel,
      })
    : [];

  const richCount = gItems.filter((it) => it.snippet_quality === "rich").length;
  const batches: LiveNewsItem[][] = [gItems];

  // Enrich with Bing News RSS whenever Google News returns < 5 rich items
  if (richCount < 5) {
    const bingUrl = `https://www.bing.com/news/search?q=${encodeURIComponent(
      cleanQ
    )}&format=rss&qft=interval%3d%227%22&mkt=en-US&setlang=en-US`;
    const bingXml = await fetchRssWithTimeout(bingUrl, 4500);
    if (bingXml) {
      const bingItems = parseRssItems(bingXml, {
        domain,
        queryLabel: label,
        rawQuery: cleanQ,
        interestTag,
        maxItems: Math.max(maxItems, 10),
        maxAgeMs: ageLimitMs,
        queryTerms: qTerms,
        ladderLevel,
      });
      // Place Bing first so rich descriptions & unwrapped direct URLs win dedup merges
      batches.unshift(bingItems);
    }
  }

  const items = mergeAndDedupeItems(batches, maxItems);
  if (items.length > 0) {
    writeIsolatedCache(env, cacheKey, JSON.stringify(items), NEWS_CACHE_TTL_SECONDS, ctx);
  }
  return { items, cacheHit: false };
}

export function formatQuotePrice(symbol: string, price: number, currency?: string): string {
  const sym = symbol.trim().toUpperCase();
  const numStr =
    price >= 1000
      ? Math.round(price).toLocaleString("en-US")
      : price.toFixed(2);

  // Market indices and FX pairs carry no currency prefix
  if (sym.startsWith("^") || sym.includes("=X")) {
    return numStr;
  }

  const cur = (currency || "").trim();
  const curUp = cur.toUpperCase();

  // London pence (Yahoo Finance returns "GBp" or "GBX", or ".L" suffix)
  if (cur === "GBp" || curUp === "GBX" || (sym.endsWith(".L") && (!cur || cur === "GBp" || curUp === "GBX"))) {
    const pStr = price >= 100 ? price.toFixed(1).replace(/\.0$/, "") : price.toFixed(2);
    return `${pStr}p`;
  }
  if (curUp === "GBP") return `£${numStr}`;
  if (curUp === "INR" || (!cur && (sym.endsWith(".NS") || sym.endsWith(".BO")))) return `₹${numStr}`;
  if (curUp === "CHF" || (!cur && sym.endsWith(".SW"))) return `CHF ${numStr}`;
  if (
    curUp === "EUR" ||
    (!cur && /\.(?:PA|DE|AS|MI|MC|BR|VI|HE|IR|F)$/.test(sym))
  ) {
    return `€${numStr}`;
  }
  if (curUp === "JPY" || curUp === "CNY" || curUp === "CNH" || (!cur && /\.(?:T|SS|SZ)$/.test(sym))) {
    return `¥${numStr}`;
  }
  if (curUp === "HKD" || (!cur && sym.endsWith(".HK"))) return `HK$${numStr}`;
  if (curUp === "SGD" || (!cur && sym.endsWith(".SI"))) return `S$${numStr}`;
  if (curUp === "AUD" || (!cur && sym.endsWith(".AX"))) return `A$${numStr}`;
  if (curUp === "CAD" || (!cur && /\.(?:TO|V)$/.test(sym))) return `C$${numStr}`;
  if (curUp === "KRW" || (!cur && /\.(?:KS|KQ)$/.test(sym))) return `₩${numStr}`;
  if (curUp === "SEK" || curUp === "NOK" || curUp === "DKK" || curUp === "AED" || curUp === "SAR" || curUp === "ZAR") {
    return `${curUp} ${numStr}`;
  }
  return `$${numStr}`;
}

async function fetchLiveQuote(
  symbol: string,
  env: Env,
  ctx?: ExecutionContext
): Promise<{
  symbol: string;
  price: string;
  change_pct: string;
  is_up: boolean;
  fetched_at: string;
  cacheHit: boolean;
} | null> {
  const sym = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9^.=_-]{1,12}$/.test(sym)) return null;

  const cacheHash = await sha256Hex(`v2:quote:${sym}`);
  const cacheKey = `nc:${cacheHash}`;
  const cachedRaw = await readIsolatedCache(env, cacheKey);
  if (cachedRaw) {
    try {
      const parsed = JSON.parse(cachedRaw) as Partial<CachedQuoteEntry>;
      if (
        typeof parsed.price === "string" &&
        typeof parsed.change_pct === "string" &&
        typeof parsed.is_up === "boolean" &&
        typeof parsed.fetched_at === "string"
      ) {
        return {
          symbol: sym,
          price: parsed.price,
          change_pct: parsed.change_pct,
          is_up: parsed.is_up,
          fetched_at: parsed.fetched_at,
          cacheHit: true,
        };
      }
    } catch {
      // Fall through to live fetch
    }
  }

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
    const formattedPrice = formatQuotePrice(sym, price, meta?.currency);
    const changePct = `${isUp ? "+" : ""}${pct.toFixed(2)}%`;
    const fetchedAt = new Date().toISOString();

    const cacheRecord: CachedQuoteEntry = {
      price: formattedPrice,
      change_pct: changePct,
      is_up: isUp,
      fetched_at: fetchedAt,
    };
    writeIsolatedCache(env, cacheKey, JSON.stringify(cacheRecord), QUOTE_CACHE_TTL_SECONDS, ctx);

    return {
      symbol: sym,
      price: formattedPrice,
      change_pct: changePct,
      is_up: isUp,
      fetched_at: fetchedAt,
      cacheHit: false,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const origin = request.headers.get("Origin") || "";
    const headers = {
      "Content-Type": "application/json",
      ...corsHeaders(origin, env.ALLOWED_ORIGINS || ""),
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);
    const today = new Date().toISOString().slice(0, 10);
    const isTestMode = String(env.TEST_MODE || "").toLowerCase() === "true";
    const houseAiEnabled = String(env.HOUSE_AI_ENABLED ?? "true").toLowerCase() !== "false";
    const userFreeBuilds = Math.max(1, Number(env.USER_FREE_BUILDS || 3));
    const maxCallsPerBuild = Math.max(1, Number(env.MAX_CALLS_PER_BUILD || 7));
    const globalLimit = Math.max(10, Number(env.GLOBAL_DAILY_LIMIT || 250));
    const ipDailyGenerateLimit = Math.max(10, Number(env.IP_DAILY_GENERATE_LIMIT || 40));
    const ipDailyFetchLimit = Math.max(20, Number(env.IP_DAILY_FETCH_LIMIT || 120));
    const ownerBypass = isOwnerBypassValid(request, env);

    if (request.method === "GET" && url.pathname === "/v1/health") {
      const ledgerHealth = await callQuotaLedger(env, {
        action: "health",
        day: today,
        globalLimit,
      });
      return new Response(
        JSON.stringify({
          ok: Boolean(env.GEMINI_API_KEY),
          key_configured: Boolean(env.GEMINI_API_KEY),
          test_mode: isTestMode,
          house_ai_enabled: houseAiEnabled,
          quota_backend: env.QUOTA_LEDGER ? "durable_object" : "fallback",
          user_free_builds: userFreeBuilds,
          max_calls_per_build: maxCallsPerBuild,
          global_daily_limit: globalLimit,
          global_calls_today: ledgerHealth.global_calls_today,
          global_calls_remaining: isTestMode
            ? "unlimited_test_mode"
            : ledgerHealth.global_calls_remaining,
          metrics_today: ledgerHealth.metrics_today || { ok_200: 0, err_429: 0, err_5xx: 0 },
        }),
        { status: 200, headers }
      );
    }

    // Enforce Origin 403 on all POST endpoints (owner bypass header exempted for CLI/eval scripts)
    if (request.method === "POST" && !ownerBypass && !isOriginAllowed(origin, env.ALLOWED_ORIGINS || "")) {
      return new Response(
        JSON.stringify({ error: "Origin not allowed" }),
        { status: 403, headers }
      );
    }

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipHash = await sha256Hex(`ip:${ip}`);

    if (request.method === "POST" && url.pathname === "/v1/fetch-news") {
      const fetchGate = await callQuotaLedger(env, {
        action: "consume_fetch",
        day: today,
        ipHash,
        ipDailyFetchLimit,
        globalLimit,
        isTestMode,
        isOwnerBypass: ownerBypass,
      });
      if (!fetchGate.allowed) {
        return new Response(
          JSON.stringify({ error: "Daily live-news rate limit reached for this network. Please retry tomorrow." }),
          { status: 429, headers }
        );
      }
      let body: {
        queries?: FetchNewsQueryInput[];
        maxPerQuery?: number;
      };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON body" }), { status: 400, headers });
      }
      const queries = Array.isArray(body.queries) ? body.queries.slice(0, MAX_NEWS_QUERIES) : [];
      if (queries.length === 0) {
        return new Response(
          JSON.stringify({ items: [], query_count: 0, cache_hits: 0, fetched_at: new Date().toISOString() }),
          { status: 200, headers }
        );
      }
      const maxPerQuery = Math.max(3, Math.min(15, Number(body.maxPerQuery || 8)));

      const results = await Promise.all(
        queries.map((q) => {
          const type = q?.type === "geo" ? "geo" : "search";
          if (type === "geo") {
            const city = String(q?.city || q?.query || q?.label || "").trim().slice(0, 100);
            const label = String(q?.label || city).trim().slice(0, 80);
            const interestTag = String(q?.interest_tag || label || city).trim().slice(0, 80);
            return fetchLiveGeoNews(city, label, interestTag, maxPerQuery, env, ctx);
          }
          const queryText = String(q?.query || "").trim();
          const domain =
            String(q?.domain || "world_markets")
              .replace(/[^a-z0-9_]/gi, "_")
              .toLowerCase() || "world_markets";
          const label = String(q?.label || queryText).trim().slice(0, 80);
          const interestTag = String(q?.interest_tag || label || queryText).trim().slice(0, 80);
          const maxAgeHours = typeof q?.max_age_hours === "number" ? q.max_age_hours : 72;
          const ladderLevel =
            q?.ladder_level === "L0" || q?.ladder_level === "L1" || q?.ladder_level === "L2"
              ? q.ladder_level
              : undefined;
          return fetchLiveSearchNews(
            queryText,
            domain,
            label,
            interestTag,
            maxPerQuery,
            env,
            ctx,
            maxAgeHours,
            ladderLevel
          );
        })
      );

      const cacheHits = results.filter((r) => r.cacheHit).length;
      const deduped = mergeAndDedupeItems(results.map((r) => r.items));

      return new Response(
        JSON.stringify({
          items: deduped,
          query_count: queries.length,
          cache_hits: cacheHits,
          fetched_at: new Date().toISOString(),
        }),
        { status: 200, headers }
      );
    }

    if (request.method === "POST" && url.pathname === "/v1/quotes") {
      const quoteGate = await callQuotaLedger(env, {
        action: "consume_fetch",
        day: today,
        ipHash,
        ipDailyFetchLimit,
        globalLimit,
        isTestMode,
        isOwnerBypass: ownerBypass,
      });
      if (!quoteGate.allowed) {
        return new Response(
          JSON.stringify({ error: "Daily quotes rate limit reached for this network." }),
          { status: 429, headers }
        );
      }
      let body: { symbols?: string[] };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON body" }), { status: 400, headers });
      }
      const symbols = Array.isArray(body.symbols)
        ? Array.from(new Set(body.symbols.map((s) => String(s || "").trim().toUpperCase()).filter(Boolean))).slice(0, 15)
        : [];
      const results = await Promise.all(symbols.map((s) => fetchLiveQuote(s, env, ctx)));
      const quotes: Record<string, { price: string; change_pct: string; is_up: boolean }> = {};
      let oldestFetchedAt = "";
      for (const r of results) {
        if (!r) continue;
        quotes[r.symbol] = { price: r.price, change_pct: r.change_pct, is_up: r.is_up };
        if (!oldestFetchedAt || r.fetched_at < oldestFetchedAt) {
          oldestFetchedAt = r.fetched_at;
        }
      }
      return new Response(
        JSON.stringify({
          quotes,
          source: "Yahoo Finance",
          fetched_at: oldestFetchedAt || new Date().toISOString(),
        }),
        { status: 200, headers }
      );
    }

    if (request.method !== "POST" || url.pathname !== "/v1/generate") {
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers });
    }

    if (!houseAiEnabled && !ownerBypass) {
      return new Response(
        JSON.stringify({
          code: "HOUSE_LIMIT_REACHED",
          scope: "disabled",
          message:
            "Complimentary House AI editions are temporarily paused. Add your own free Google Gemini, Groq, or OpenRouter key in the Editor's Desk to continue.",
        }),
        { status: 503, headers }
      );
    }

    if (!env.GEMINI_API_KEY) {
      return new Response(
        JSON.stringify({ code: "HOUSE_LIMIT_REACHED", error: "House proxy key not configured" }),
        { status: 503, headers }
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
        { status: 400, headers }
      );
    }

    const clientId = (request.headers.get("X-MG-Client-Id") || "").slice(0, 64);
    const buildId =
      (request.headers.get("X-MG-Build-Id") || "").trim().slice(0, 64) ||
      `single_${Date.now().toString(36)}`;
    const userHash = await sha256Hex(`${ip}:${clientId}`);

    const quota = await callQuotaLedger(env, {
      action: "consume_generate",
      day: today,
      userHash,
      ipHash,
      buildId,
      userFreeBuilds,
      maxCallsPerBuild,
      globalLimit,
      ipDailyGenerateLimit,
      isTestMode,
      isOwnerBypass: ownerBypass,
    });

    if (!quota.allowed) {
      const msg =
        quota.scope === "user"
          ? `You've used all ${userFreeBuilds} complimentary AI-edited editions. Add your own free Gemini, Groq, or OpenRouter key in the Editor's Desk to continue.`
          : quota.scope === "build"
            ? "Complimentary call budget reached for this edition."
            : quota.scope === "ip"
              ? `Daily complimentary edition limit reached for this network (${ipDailyGenerateLimit} calls/day). Add your own free Gemini, Groq, or OpenRouter key in the Editor's Desk to continue.`
              : `Today's complimentary AI edition pool (${globalLimit} calls/day) has reached capacity. Add your own free Gemini, Groq, or OpenRouter key in the Editor's Desk to continue.`;
      return new Response(
        JSON.stringify({
          code: "HOUSE_LIMIT_REACHED",
          scope: quota.scope || "global",
          limit: quota.limit,
          remaining_free_builds: quota.remaining_free_builds ?? 0,
          message: msg,
        }),
        { status: 429, headers }
      );
    }

    let lastStatus = 502;
    let lastErr = "Upstream Gemini call failed";
    let sawRateLimit = false;
    let rateLimitErr = "";
    const temp = typeof body.temperature === "number" ? body.temperature : 0.4;
    const maxTokens = Math.min(16384, Number(body.maxOutputTokens || 8192));

    for (const model of MODELS) {
      let resp = await callUpstreamGemini(env.GEMINI_API_KEY, model, prompt, temp, maxTokens);
      if (resp.status === 429) {
        const jitterMs = 1050 + Math.floor(Math.random() * 350);
        await new Promise((resolve) => setTimeout(resolve, jitterMs));
        resp = await callUpstreamGemini(env.GEMINI_API_KEY, model, prompt, temp, maxTokens);
      }
      if (!resp.ok) {
        lastStatus = resp.status;
        lastErr = (await resp.text()).slice(0, 200);
        if (resp.status === 429) {
          sawRateLimit = true;
          rateLimitErr = lastErr || "Upstream Gemini rate limit exceeded";
          continue;
        }
        if (resp.status === 404 || resp.status === 502 || resp.status === 503 || resp.status === 504) continue;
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

      const recOk = callQuotaLedger(env, {
        action: "record_metric",
        day: today,
        globalLimit,
        metricStatus: "ok_200",
      }).catch(() => {});
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(recOk);

      return new Response(
        JSON.stringify({
          text,
          model,
          remaining_free_builds: quota.remaining_free_builds ?? 0,
          global_calls_remaining: quota.global_calls_remaining,
        }),
        { status: 200, headers }
      );
    }

    const finalStatus = sawRateLimit ? 429 : lastStatus;
    const finalErr = sawRateLimit ? rateLimitErr : lastErr;
    const recErr = callQuotaLedger(env, {
      action: "record_metric",
      day: today,
      globalLimit,
      metricStatus: finalStatus === 429 ? "err_429" : "err_5xx",
    }).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(recErr);

    return new Response(JSON.stringify({ error: finalErr }), { status: finalStatus, headers });
  },
};
