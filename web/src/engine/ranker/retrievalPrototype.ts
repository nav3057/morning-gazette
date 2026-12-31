/**
 * Step 2 Offline Retrieval Prototype (behind default-off flag RETRIEVAL_PROTO=off|on).
 * Zero reader-facing change; zero Worker edits.
 *
 * Provides:
 *  1. Top city-tier local-outlet registry (US Tier 1/2 + major global metros)
 *  2. Per-beat targeted query generator covering live city, roots, field_focus, and each pole
 */
import type { Blueprint } from "../../schema/blueprint";
import { getPlaceAliasesForCity, getRootsAliases } from "./features";

export type RetrievalProtoFlag = "off" | "on";

export interface LocalOutletEntry {
  metroKey: string;
  cityLabel: string;
  countryCode: string;
  outlets: string[];
  metroTerms: string[];
}

export interface PerBeatQuerySpec {
  pole: "local_live" | "roots" | "field_focus" | "interest_beat";
  label: string;
  section_slug: string;
  query: string;
  preferred_outlets: string[];
  match_terms: string[];
}

/**
 * Curated local-outlet registry for top US + global city tiers (offline prototype).
 */
export const LOCAL_OUTLET_REGISTRY: Record<string, LocalOutletEntry> = {
  "pittsburgh": {
    metroKey: "pittsburgh",
    cityLabel: "Pittsburgh, PA",
    countryCode: "US",
    outlets: ["Pittsburgh Post-Gazette", "TribLIVE", "WESA", "PublicSource"],
    metroTerms: ["pittsburgh", "allegheny county", "western pennsylvania"],
  },
  "nashville": {
    metroKey: "nashville",
    cityLabel: "Nashville, TN",
    countryCode: "US",
    outlets: ["The Tennessean", "Nashville Banner", "WPLN", "Nashville Business Journal"],
    metroTerms: ["nashville", "davidson county", "middle tennessee"],
  },
  "kansas city": {
    metroKey: "kansas city",
    cityLabel: "Kansas City, MO",
    countryCode: "US",
    outlets: ["Kansas City Star", "KCUR", "The Beacon", "Kansas City Business Journal"],
    metroTerms: ["kansas city", "jackson county", "johnson county"],
  },
  "denver": {
    metroKey: "denver",
    cityLabel: "Denver, CO",
    countryCode: "US",
    outlets: ["Denver Post", "Colorado Sun", "CPR News", "Denverite"],
    metroTerms: ["denver", "colorado", "front range"],
  },
  "minneapolis": {
    metroKey: "minneapolis",
    cityLabel: "Minneapolis, MN",
    countryCode: "US",
    outlets: ["Star Tribune", "MinnPost", "MPR News", "Sahan Journal"],
    metroTerms: ["minneapolis", "st. paul", "twin cities", "minnesota"],
  },
  "seattle": {
    metroKey: "seattle",
    cityLabel: "Seattle, WA",
    countryCode: "US",
    outlets: ["Seattle Times", "KUOW", "GeekWire", "Crosscut"],
    metroTerms: ["seattle", "puget sound", "bellevue", "king county"],
  },
  "atlanta": {
    metroKey: "atlanta",
    cityLabel: "Atlanta, GA",
    countryCode: "US",
    outlets: ["Atlanta Journal-Constitution", "WABE", "Atlanta Civic Circle", "SaportaReport"],
    metroTerms: ["atlanta", "fulton county", "georgia"],
  },
  "san jose": {
    metroKey: "san jose",
    cityLabel: "San Jose, CA",
    countryCode: "US",
    outlets: ["San Jose Spotlight", "Mercury News", "KQED", "Silicon Valley Business Journal"],
    metroTerms: ["san jose", "silicon valley", "santa clara county", "bay area"],
  },
  "new york": {
    metroKey: "new york",
    cityLabel: "New York, NY",
    countryCode: "US",
    outlets: ["THE CITY", "Gothamist", "New York Times", "Crain's New York"],
    metroTerms: ["new york", "nyc", "manhattan", "brooklyn", "mta"],
  },
  "boston": {
    metroKey: "boston",
    cityLabel: "Boston, MA",
    countryCode: "US",
    outlets: ["Boston Globe", "WBUR", "GBH News", "Boston Business Journal"],
    metroTerms: ["boston", "cambridge", "massachusetts", "mbta"],
  },
  "chicago": {
    metroKey: "chicago",
    cityLabel: "Chicago, IL",
    countryCode: "US",
    outlets: ["Chicago Tribune", "Block Club Chicago", "WBEZ", "Crain's Chicago"],
    metroTerms: ["chicago", "cook county", "illinois", "cta"],
  },
  "austin": {
    metroKey: "austin",
    cityLabel: "Austin, TX",
    countryCode: "US",
    outlets: ["Austin American-Statesman", "KUT", "Texas Tribune", "Austin Monitor"],
    metroTerms: ["austin", "travis county", "central texas"],
  },
  "london": {
    metroKey: "london",
    cityLabel: "London, UK",
    countryCode: "GB",
    outlets: ["Evening Standard", "BBC London", "Financial Times", "City A.M."],
    metroTerms: ["london", "greater london", "tfl", "westminster", "canary wharf"],
  },
  "edinburgh": {
    metroKey: "edinburgh",
    cityLabel: "Edinburgh, UK",
    countryCode: "GB",
    outlets: ["The Scotsman", "BBC Scotland", "Edinburgh Evening News", "Herald Scotland"],
    metroTerms: ["edinburgh", "scotland", "scottish"],
  },
  "montreal": {
    metroKey: "montreal",
    cityLabel: "Montréal, CA",
    countryCode: "CA",
    outlets: ["Montreal Gazette", "CBC Montreal", "La Presse", "Cult MTL"],
    metroTerms: ["montreal", "montréal", "quebec", "québec"],
  },
  "sydney": {
    metroKey: "sydney",
    cityLabel: "Sydney, AU",
    countryCode: "AU",
    outlets: ["Sydney Morning Herald", "ABC News Australia", "Australian Financial Review"],
    metroTerms: ["sydney", "new south wales", "nsw", "australia"],
  },
  "wellington": {
    metroKey: "wellington",
    cityLabel: "Wellington, NZ",
    countryCode: "NZ",
    outlets: ["RNZ", "The Post", "Stuff NZ", "NZ Herald"],
    metroTerms: ["wellington", "new zealand", "aotearoa"],
  },
  "singapore": {
    metroKey: "singapore",
    cityLabel: "Singapore",
    countryCode: "SG",
    outlets: ["Straits Times", "Channel NewsAsia", "Business Times Singapore"],
    metroTerms: ["singapore", "mas", "marina bay"],
  },
  "mumbai": {
    metroKey: "mumbai",
    cityLabel: "Mumbai, IN",
    countryCode: "IN",
    outlets: ["Mint", "Indian Express", "Hindustan Times", "Economic Times"],
    metroTerms: ["mumbai", "maharashtra", "rbi", "bse", "dalal street"],
  },
  "bengaluru": {
    metroKey: "bengaluru",
    cityLabel: "Bengaluru, IN",
    countryCode: "IN",
    outlets: ["Deccan Herald", "The Hindu", "Mint", "Economic Times"],
    metroTerms: ["bengaluru", "bangalore", "karnataka"],
  },
  "dubai": {
    metroKey: "dubai",
    cityLabel: "Dubai, AE",
    countryCode: "AE",
    outlets: ["The National", "Gulf News", "Khaleej Times", "Arabian Business"],
    metroTerms: ["dubai", "uae", "emirates", "difc", "abu dhabi"],
  },
  "zurich": {
    metroKey: "zurich",
    cityLabel: "Zurich, CH",
    countryCode: "CH",
    outlets: ["Swissinfo", "NZZ", "Reuters Switzerland", "Finews"],
    metroTerms: ["zurich", "zürich", "switzerland", "swiss", "snb"],
  },
};

export function resolveRetrievalProtoFlag(explicit?: RetrievalProtoFlag): RetrievalProtoFlag {
  if (explicit === "on" || explicit === "off") return explicit;
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  return g.process?.env?.RETRIEVAL_PROTO === "on" ? "on" : "off";
}

function normalizeCityKey(name: string): string {
  return (name || "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function lookupLocalOutletEntry(cityName: string): LocalOutletEntry | null {
  const key = normalizeCityKey(cityName);
  return LOCAL_OUTLET_REGISTRY[key] || null;
}

/**
 * Generates per-beat targeted retrieval queries covering every profile pole
 * (live city + local outlets, roots, field_focus, and each checklist interest).
 */
export function buildPerBeatRetrievalQueries(blueprint: Blueprint): PerBeatQuerySpec[] {
  const queries: PerBeatQuerySpec[] = [];
  const cities = blueprint.profile.cities || [];
  const primaryCity = cities.find((c) => c.role === "current");

  // 1. Live city local pole with curated local-outlet registry
  if (primaryCity) {
    const reg = lookupLocalOutletEntry(primaryCity.name);
    const aliases = getPlaceAliasesForCity(primaryCity.name);
    const matchTerms = Array.from(new Set([...(reg?.metroTerms || []), ...aliases]));
    queries.push({
      pole: "local_live",
      label: `${primaryCity.name} Local`,
      section_slug: "local_news",
      query: `"${primaryCity.name.split(",")[0].trim()}" (transit OR housing OR infrastructure OR council OR economy OR schools)`,
      preferred_outlets: reg?.outlets || [],
      match_terms: matchTerms,
    });
  }

  // 2. Roots pole (city or country)
  const rootsCity = cities.find((c) => c.role === "roots");
  const rootsTarget = rootsCity?.name || blueprint.profile.roots_country || "";
  if (rootsTarget.trim().length >= 3) {
    const aliases = getRootsAliases(rootsTarget);
    queries.push({
      pole: "roots",
      label: `${rootsTarget} Roots`,
      section_slug: "world_markets",
      query: `"${rootsTarget.split(",")[0].trim()}" (economy OR policy OR infrastructure OR trade OR technology)`,
      preferred_outlets: [],
      match_terms: aliases,
    });
  }

  // 3. Field focus / role pole
  const field = (blueprint.profile.field || "").trim();
  if (field.length >= 3) {
    const tokens = field
      .split(/[—–\-/,|]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3);
    queries.push({
      pole: "field_focus",
      label: field,
      section_slug: blueprint.sections[0]?.slug || "tech_ai",
      query: tokens.slice(0, 2).map((t) => `"${t}"`).join(" AND "),
      preferred_outlets: [],
      match_terms: tokens,
    });
  }

  // 4. Per-beat checklist interests
  for (const interest of (blueprint.profile.checklist_interests || []).slice(0, 6)) {
    const clean = interest.trim();
    if (clean.length < 3) continue;
    queries.push({
      pole: "interest_beat",
      label: clean,
      section_slug: "interest_beat",
      query: `"${clean}" (announced OR report OR policy OR deal OR launch OR study)`,
      preferred_outlets: [],
      match_terms: clean
        .split(/[\/&,]|\band\b/i)
        .map((t) => t.trim())
        .filter((t) => t.length >= 3),
    });
  }

  return queries;
}

export interface LocalPoolItem {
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
  geo_tag?: string;
  metro_key?: string;
}

export interface LocalPoolPayload {
  schema_version: string;
  date: string;
  generated_at: string;
  items: LocalPoolItem[];
}

export interface BorrowedFieldTierResult {
  label: "From your field";
  max_allowed: number;
  items: LocalPoolItem[];
  counted_as_personal_relevance: false;
}

/**
 * Selects matching city + thin-beat items from lazy-loaded local_pool.json
 * (zero API calls, zero Worker DO RPCs, zero reader-facing change when RETRIEVAL_PROTO=off).
 */
export function selectMatchingLocalPoolItems(
  blueprint: Blueprint,
  localPool: LocalPoolPayload | null | undefined
): LocalPoolItem[] {
  if (!localPool || !Array.isArray(localPool.items) || localPool.items.length === 0) return [];
  const cityKeys = new Set(
    (blueprint.profile.cities || [])
      .map((c) => normalizeCityKey(c.name))
      .filter((k) => k.length >= 3)
  );
  const sectionDomains = new Set(
    (blueprint.sections || [])
      .filter((s) => s.slug !== "outside_bubble" && !s.is_outside_bubble_section)
      .flatMap((s) => s.source_domains || [])
  );
  return localPool.items.filter((it) => {
    if (it.domain === "local_news") {
      return Boolean(it.metro_key && cityKeys.has(it.metro_key.toLowerCase()));
    }
    return sectionDomains.has(it.domain);
  });
}

/**
 * Borrowed field-research tier: strictly labelled "From your field", capped at <= 1/3 of total edition stories,
 * never borrowing identity facts or other-city local news, and NEVER counted as personal relevance in receipts.
 */
export function buildBorrowedFieldTier(
  totalPersonalStories: number,
  fieldCandidates: LocalPoolItem[],
  excludeUrls: Set<string>
): BorrowedFieldTierResult {
  const maxAllowed = Math.max(0, Math.floor(totalPersonalStories / 2)); // ensures borrowed / (personal + borrowed) <= 1/3
  const safeCandidates = fieldCandidates.filter(
    (it) => it.domain !== "local_news" && !it.geo_tag && !excludeUrls.has(it.url)
  );
  return {
    label: "From your field",
    max_allowed: maxAllowed,
    items: safeCandidates.slice(0, maxAllowed),
    counted_as_personal_relevance: false,
  };
}

