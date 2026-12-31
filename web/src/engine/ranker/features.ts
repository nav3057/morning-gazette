/**
 * Zero-DOM derived feature extractor shared between:
 *  - V0 heuristic ranker (browser & Node)
 *  - Sat v1 Logistic/GBM offline dataset builder & browser inference
 *
 * Uses strict word-boundary matching for short terms/acronyms (never substring `.includes()`).
 * Alias maps (metro place, roots place, field entity vocab) are keyed dynamically by profile values
 * with zero hardcoding of any specific user profile.
 */
import type { Blueprint } from "../../schema/blueprint";
import type { CandidateFeatures, RankerCandidate, RankerSectionContext } from "./types";

const EVERGREEN_TITLE_RE =
  /\b(complete guide|ultimate guide|everything you need to know|what is\b|how to\b|top \d+ tips|best \d+ ways|explained:|explainer:|beginners? guide|101:|faq:|opinion:|editorial:)\b/i;

const SPECIFIC_EVENT_RE =
  /(?:\b\d+(?:\.\d+)?\s*(?:%|billion|million|bn|mn|gw|mw|nm|bps|basis points|jobs|layoffs|barrels|months|years)\b|\$\d+|\b(?:acquires?|acquired|raises?|raised|launches?|launched|approves?|approved|blocks?|blocked|sues?|sued|charges?|charged|ruling|verdict|tariff|tariffs|sanctions?|earnings|q[1-4]\b|ipo\b|merger|contract|order|recall|strike|rate cut|rate hike|guidance|cuts? rates?|raises? rates?|truce|deal|agreement|scandal|warns?|ban|bans|banned)\b)/i;

const LOW_TIER_SOURCE_RE =
  /\b(pr newswire|business wire|globe ?newswire|accesswire|seeking alpha|motley fool|zacks|benzinga|tipranks|yahoo finance|msn|aol|medium|substack)\b/i;

const HIGH_TIER_SOURCE_RE =
  /\b(reuters|associated press|ap news|bloomberg|financial times|wall street journal|wsj|economist|new york times|washington post|bbc|nikkei|nature|science|lancet|nejm|ieee|semiengineering|stratechery|stat news|endpoints news|canary media|ars technica)\b/i;

const STOP_TERMS = new Set([
  "the", "and", "for", "with", "from", "into", "over", "under", "about", "after",
  "news", "local", "global", "world", "market", "markets", "industry", "business",
  "general", "daily", "morning", "brief", "update", "report", "analysis",
]);

/**
 * Generalized metro/place alias map keyed by normalized city name (lowercase).
 */
export const METRO_PLACE_ALIASES: Record<string, string[]> = {
  "san jose": [
    "silicon valley", "santa clara county", "santa clara", "bay area",
    "south bay", "cupertino", "sunnyvale", "mountain view", "palo alto", "milpitas", "fremont",
  ],
  "san francisco": ["bay area", "silicon valley", "oakland", "east bay", "marin", "peninsula"],
  "new york": ["nyc", "manhattan", "brooklyn", "queens", "bronx", "wall street", "tri-state"],
  "london": ["greater london", "city of london", "canary wharf", "westminster", "thames"],
  "pittsburgh": ["allegheny county", "western pennsylvania", "steel city"],
  "boston": ["greater boston", "cambridge", "massachusetts", "new england", "kendall square"],
  "seattle": ["puget sound", "bellevue", "redmond", "king county", "pacific northwest"],
  "austin": ["central texas", "travis county", "silicon hills"],
  "chicago": ["chicagoland", "cook county", "illinois"],
  "bengaluru": ["bangalore", "karnataka", "electronic city", "whitefield"],
  "mumbai": ["bombay", "maharashtra", "navi mumbai", "dalal street"],
  "singapore": ["marina bay", "jurong", "changi"],
  "dubai": ["uae", "emirates", "difc", "abu dhabi"],
  "tokyo": ["greater tokyo", "kanto", "shibuya", "marunouchi"],
  "zurich": ["zürich", "switzerland", "swiss", "paradeplatz"],
  "nashville": ["middle tennessee", "davidson county", "tennessee"],
  "kansas city": ["kc metro", "jackson county", "johnson county"],
  "montreal": ["montréal", "quebec", "québec", "greater montreal"],
  "wellington": ["new zealand", "aotearoa"],
  "houston": ["greater houston", "harris county", "gulf coast"],
  "phoenix": ["maricopa county", "scottsdale", "tempe", "mesa", "arizona"],
};

/**
 * Generalized roots/regional alias map keyed by normalized roots city or country (lowercase).
 */
export const ROOTS_PLACE_ALIASES: Record<string, string[]> = {
  "gorakhpur": ["purvanchal", "eastern up", "uttar pradesh", "lucknow", "varanasi"],
  "sangli": ["western maharashtra", "maharashtra", "kolhapur", "pune", "satara"],
  "india": [
    "indian", "new delhi", "delhi", "rbi", "rupee", "nifty", "sensex",
    "mumbai", "bengaluru", "bangalore", "chennai", "hyderabad",
  ],
  "france": ["french", "paris", "lyon", "macron", "cac 40"],
  "china": ["chinese", "beijing", "shanghai", "shenzhen", "pboc", "yuan"],
  "united kingdom": ["uk", "britain", "british", "westminster", "bank of england", "ftse"],
  "germany": ["german", "berlin", "frankfurt", "bundesbank", "dax", "munich"],
  "japan": ["japanese", "tokyo", "boj", "yen", "nikkei"],
  "canada": ["canadian", "ottawa", "toronto", "montreal", "bank of canada"],
};

/**
 * Generalized field entity vocabulary keyed by profile field / role / interests / section title.
 * Activated ONLY when the reader's profile or section matches `fieldRe`.
 */
export const FIELD_ENTITY_VOCAB: Array<{ id: string; fieldRe: RegExp; terms: string[] }> = [
  {
    id: "semiconductor",
    fieldRe: /\b(semiconductor|semiconductors|chip|chips|lithography|etch|wafer|foundry|packaging|euv|hbm)\b/i,
    terms: [
      "lam research", "applied materials", "tsmc", "asml", "nvidia", "intel", "amd",
      "kla", "broadcom", "micron", "sk hynix", "samsung foundry", "tokyo electron",
      "euv", "etch", "lithography", "fab", "fabs", "yield", "wafer", "wafers",
      "hbm", "hbm4", "cowos", "gaa", "sub-2nm", "packaging", "foundry",
      "chipmaker", "chipmakers", "chip", "chips", "chips act", "silicon",
    ],
  },
  {
    id: "ai_ml",
    fieldRe: /\b(ai|artificial intelligence|machine learning|llm|foundation model|deep learning|robotics)\b/i,
    terms: [
      "openai", "anthropic", "deepmind", "gpu", "gpus", "inference", "llm", "llms",
      "foundation model", "transformer", "data center", "data centers", "hyperscaler",
      "ai chip", "ai chips", "robotics", "robots", "autonomous",
    ],
  },
  {
    id: "finance_macro",
    fieldRe: /\b(macro|economics|finance|investing|markets|rates|credit|banking|sovereign)\b/i,
    terms: [
      "federal reserve", "fed", "ecb", "bank of england", "bank of japan", "treasury",
      "inflation", "cpi", "gdp", "tariff", "tariffs", "trade truce", "trade war",
      "sovereign debt", "yield curve", "rate cut", "rate hike", "private credit",
      "bond yield", "central bank", "imf", "currency",
    ],
  },
  {
    id: "chemistry_materials",
    fieldRe: /\b(chemistry|chemical|materials|polymer|catalysis|science|physics)\b/i,
    terms: [
      "catalysis", "catalyst", "polymer", "electrolyte", "cathode", "anode",
      "ald", "cvd", "precursor", "synthesis", "battery", "solid-state",
      "proteome", "superconductor", "nanomaterial", "spectroscopy", "quantum",
    ],
  },
  {
    id: "energy_climate",
    fieldRe: /\b(energy|climate|grid|power|solar|nuclear|lng|oil|gas)\b/i,
    terms: [
      "power grid", "gigawatt", "megawatt", "solar", "nuclear", "smr",
      "battery storage", "lng", "ferc", "ercot", "transmission", "decarbonization",
      "utility", "renewable", "wind power",
    ],
  },
  {
    id: "biotech_pharma",
    fieldRe: /\b(biotech|pharma|healthcare|clinical|medical|oncology|retina|ophthalm)\b/i,
    terms: [
      "fda", "ema", "phase 3", "clinical trial", "oncology", "glp-1",
      "biologics", "crispr", "reimbursement", "medicare", "drug approval", "therapeutics",
    ],
  },
  {
    id: "cybersecurity",
    fieldRe: /\b(cyber|security|ransomware|zero trust|infosec|ciso)\b/i,
    terms: [
      "ransomware", "zero-day", "cve", "breach", "cisa", "vulnerability",
      "zero trust", "threat actor", "malware", "encryption",
    ],
  },
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizePlaceKey(name: string): string {
  return (name || "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Word-boundary matcher (matches AGENTS.md invariant: never substring `.includes()` on short acronyms).
 */
export function kwBoundedMatch(haystack: string, rawTerm: string): boolean {
  const term = (rawTerm || "").trim();
  if (term.length < 2 || !haystack) return false;
  if (STOP_TERMS.has(term.toLowerCase())) return false;
  const re = new RegExp(`(?<![a-z0-9])${escapeRe(term)}(?![a-z0-9])`, "i");
  return re.test(haystack);
}

export function getPlaceAliasesForCity(cityName: string): string[] {
  const key = normalizePlaceKey(cityName);
  const base = (cityName || "").split(",")[0].trim();
  const out = new Set<string>();
  if (base.length >= 3) out.add(base);
  for (const alias of METRO_PLACE_ALIASES[key] || []) {
    out.add(alias);
  }
  return Array.from(out);
}

export function getRootsAliases(rootsCityOrCountry: string): string[] {
  const key = normalizePlaceKey(rootsCityOrCountry);
  const base = (rootsCityOrCountry || "").split(",")[0].trim();
  const out = new Set<string>();
  if (base.length >= 3) out.add(base);
  for (const alias of ROOTS_PLACE_ALIASES[key] || []) {
    out.add(alias);
  }
  return Array.from(out);
}

export function getFieldEntityVocabTerms(
  blueprint: Blueprint,
  section: RankerSectionContext
): string[] {
  const profileContext = [
    blueprint.profile.field || "",
    blueprint.profile.role || "",
    ...(blueprint.profile.checklist_interests || []),
    section.title || "",
  ].join(" ");
  const out = new Set<string>();
  for (const group of FIELD_ENTITY_VOCAB) {
    if (group.fieldRe.test(profileContext)) {
      for (const term of group.terms) out.add(term);
    }
  }
  return Array.from(out);
}

function ageHoursFromIso(iso: string, nowMs: number): number {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return 48;
  return Math.max(0, (nowMs - t) / 3_600_000);
}

export function extractCandidateFeatures(
  blueprint: Blueprint,
  candidate: RankerCandidate,
  section: RankerSectionContext,
  options?: {
    nowMs?: number;
    seenIds?: Set<string>;
    duplicatePenalty?: boolean;
  }
): CandidateFeatures {
  const nowMs = options?.nowMs ?? Date.now();
  const title = candidate.title || "";
  const snippet = candidate.snippet || "";
  const hay = `${title} ${snippet}`;
  const source = candidate.source || "";

  // 1. Entity signals (explicit profile entities + profile-keyed field vocab)
  const explicitEntities = [
    blueprint.profile.current_employer || "",
    ...(blueprint.profile.watchlist || []),
    ...(blueprint.editorial.boost_entities || []),
    ...(blueprint.profile.personal_favorites || []),
  ];
  const fieldVocab = section.is_outside_bubble_section
    ? []
    : getFieldEntityVocabTerms(blueprint, section);

  const entityTerms = Array.from(
    new Set(
      [...explicitEntities, ...fieldVocab]
        .map((t) => String(t || "").trim())
        .filter((t) => t.length >= 2 && !t.startsWith("^"))
    )
  );
  let entityMatchCount = 0;
  for (const term of entityTerms) {
    // Require exact ticker casing for 2-3 letter all-caps explicit tickers (e.g. TSM, LNG)
    if (/^[A-Z]{2,3}$/.test(term)) {
      const exactTickerRe = new RegExp(`(?<![A-Za-z0-9])${escapeRe(term)}(?![A-Za-z0-9])`);
      if (exactTickerRe.test(hay)) entityMatchCount += 1;
    } else if (kwBoundedMatch(hay, term)) {
      entityMatchCount += 1;
    }
  }
  const entityMatch = entityMatchCount > 0 ? 1 : 0;

  // 2. Place signals: live/current city (+ metro aliases) vs roots city/country (+ roots aliases)
  const cities = blueprint.profile.cities || [];
  const liveCities = cities.filter((c) => c.role === "current");
  const rootsCities = cities.filter((c) => c.role === "roots");

  let placeLiveMatch = 0;
  for (const c of liveCities) {
    const aliases = getPlaceAliasesForCity(c.name);
    if (
      candidate.geo_tag &&
      aliases.some((a) => kwBoundedMatch(candidate.geo_tag || "", a))
    ) {
      placeLiveMatch = 1;
      break;
    }
    if (aliases.some((a) => kwBoundedMatch(hay, a))) {
      placeLiveMatch = 1;
      break;
    }
  }

  let placeRootsMatch = 0;
  for (const c of rootsCities) {
    const aliases = getRootsAliases(c.name);
    if (
      candidate.geo_tag &&
      aliases.some((a) => kwBoundedMatch(candidate.geo_tag || "", a))
    ) {
      placeRootsMatch = 1;
      break;
    }
    if (aliases.some((a) => kwBoundedMatch(hay, a))) {
      placeRootsMatch = 1;
      break;
    }
  }
  if (!placeRootsMatch && blueprint.profile.roots_country && blueprint.profile.roots_country.trim().length >= 3) {
    const countryAliases = getRootsAliases(blueprint.profile.roots_country);
    if (countryAliases.some((a) => kwBoundedMatch(hay, a))) {
      placeRootsMatch = 1;
    }
  }

  // 3. Beat / domain / checklist interest match
  const sectionDomainSet = new Set(section.source_domains || []);
  let beatMatch = sectionDomainSet.has(candidate.domain) ? 1 : 0;
  if (!beatMatch && candidate.interest_tag) {
    const tagLow = candidate.interest_tag.toLowerCase();
    const ci = blueprint.profile.checklist_interests || [];
    if (ci.some((x) => x.toLowerCase().includes(tagLow) || tagLow.includes(x.toLowerCase()))) {
      beatMatch = 1;
    }
  }
  if (!beatMatch) {
    const beatTerms = [
      ...(blueprint.profile.checklist_interests || []),
      ...(blueprint.profile.field ? [blueprint.profile.field] : []),
    ]
      .flatMap((x) => x.split(/[\/&,]|\band\b/i))
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);
    if (beatTerms.some((t) => kwBoundedMatch(hay, t))) {
      beatMatch = 1;
    }
  }

  // 4. Genuine Corridor: >= 2 DISTINCT profile poles (never double-counting section domain + same-beat vocab!)
  // Distinct poles: (a) entity/industry pole, (b) live city/metro pole, (c) roots city/country pole,
  // (d) cross-beat pole (matches a second distinct checklist interest / domain outside the current section).
  const crossBeatTerms = (blueprint.profile.checklist_interests || [])
    .flatMap((x) => x.split(/[\/&,]|\band\b/i))
    .map((t) => t.trim())
    .filter((t) => {
      if (t.length < 3) return false;
      const tLow = t.toLowerCase();
      const secTitleLow = (section.title || "").toLowerCase();
      const secSlugLow = (section.slug || "").toLowerCase();
      // Exclude terms that simply restate the current section's own beat
      return !secTitleLow.includes(tLow) && !secSlugLow.includes(tLow);
    });
  const crossBeatMatch = crossBeatTerms.some((t) => kwBoundedMatch(hay, t)) ? 1 : 0;
  const corridorPoleCount = entityMatch + placeLiveMatch + placeRootsMatch + crossBeatMatch;
  const corridorMatch = corridorPoleCount >= 2 ? 1 : 0;

  // 5. Specificity vs evergreen
  const isEvergreen = EVERGREEN_TITLE_RE.test(title) ? 1 : 0;
  const hasSpecificEvent = SPECIFIC_EVENT_RE.test(hay) ? 1 : 0;
  const specificityScore = isEvergreen ? 0 : hasSpecificEvent ? 1 : 0.4;

  // 6. Freshness
  const ageHours = ageHoursFromIso(candidate.published_at, nowMs);
  const freshnessBucket =
    ageHours <= 24 ? 4 : ageHours <= 48 ? 3 : ageHours <= 72 ? 2 : ageHours <= 120 ? 1 : 0;

  // 7. Source signal (+1 high/T1, -1 low/aggregator, 0 neutral)
  const corrob = Math.max(0, Number(candidate.corroboration_count || 0));
  let sourceTierSignal = 0;
  if (LOW_TIER_SOURCE_RE.test(source)) {
    sourceTierSignal = -1;
  } else if (candidate.tier === "tier_1_primary" || corrob >= 2 || HIGH_TIER_SOURCE_RE.test(source)) {
    sourceTierSignal = 1;
  }

  // 8. Novelty
  const alreadySeen = Boolean(options?.seenIds?.has(candidate.id) || options?.duplicatePenalty);
  const noveltySignal = alreadySeen ? 0 : 1;

  const titleWordCount = title.trim().split(/\s+/).filter(Boolean).length;
  const hasSnippet = snippet.trim().length >= 20 ? 1 : 0;

  return {
    entity_match: entityMatch,
    entity_match_count: entityMatchCount,
    place_live_match: placeLiveMatch,
    place_roots_match: placeRootsMatch,
    beat_match: beatMatch,
    corridor_pole_count: corridorPoleCount,
    corridor_match: corridorMatch,
    specificity_score: specificityScore,
    is_evergreen: isEvergreen,
    age_hours: Number(ageHours.toFixed(2)),
    freshness_bucket: freshnessBucket,
    source_tier_signal: sourceTierSignal,
    corroboration_count: corrob,
    novelty_signal: noveltySignal,
    title_word_count: titleWordCount,
    has_snippet: hasSnippet,
  };
}
