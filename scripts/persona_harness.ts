/**
 * Part A — Bare-Minimum Offline Persona Test Harness ($0, zero live API/Worker).
 *
 * Command: `cd web && npm run test:personas` (optional: `--seed 42`, `--no-fail-fast`)
 *
 * Runs:
 *  - Fixed Regression 10 (exact Dec 31 bios: Min-Jun, Maya, Jordan, Sarah, Marcus, Elena, Tom, Fiona, Camille, Aroha)
 *  - Seeded Random 10 from stratified 100-persona pool (`logs/ranker/inputs/personas.json`)
 * against frozen pool snapshot + mocked AI responses (including adversarial AI patch attempting
 * to inject unstated tickers TER/INTC/AVGO/MU and invented "Student local" beat).
 *
 * Writes run-to-run comparable scorecards:
 *  - `logs/ranker/harness_scorecard_latest.json`
 *  - `logs/ranker/harness_scorecard_latest.md`
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { HOUSE_PROXY_SENTINEL } from "../web/src/engine/geminiClient";
import { compileEditionFromPool } from "../web/src/engine/pipeline";
import { areNearDuplicateEvents } from "../web/src/engine/ranker/v0Ranker";
import { buildBlueprintFromResumeOrBio, finalizeBlueprint } from "../web/src/onboarding/resumePdf";
import { getEditionCounts, type DailyPool, type Edition } from "../web/src/schema/blueprint";

interface HarnessPersona {
  id: string;
  group: "fixed10" | "seeded10";
  name: string;
  expectedCity: string;
  exclusions: string[];
  hasExplicitTickers: boolean;
  forbidEducationBeat?: boolean;
  forbidInvestorRole?: boolean;
  bio: string;
}

const FIXED_REGRESSION_10: HarnessPersona[] = [
  {
    id: "F01_MinJun",
    group: "fixed10",
    name: "Min-Jun Park",
    expectedCity: "Pittsburgh",
    exclusions: [],
    hasExplicitTickers: false,
    bio: "I am a robotics PhD student in Pittsburgh, PA originally from Seoul, tracking industrial robotics, semiconductors, and Pittsburgh local news.",
  },
  {
    id: "F02_Maya",
    group: "fixed10",
    name: "Maya Chen",
    expectedCity: "Seattle",
    exclusions: ["crypto"],
    hasExplicitTickers: false,
    bio: "Cloud infrastructure engineer in Seattle, WA tracking distributed systems, Pacific Northwest grid energy, and Seattle Mariners. No crypto.",
  },
  {
    id: "F03_Jordan",
    group: "fixed10",
    name: "Jordan Ellis",
    expectedCity: "Denver",
    exclusions: [],
    hasExplicitTickers: false,
    bio: "Urban transit planner in Denver, CO tracking RTD light rail, Colorado water policy, and regional housing.",
  },
  {
    id: "F04_Sarah",
    group: "fixed10",
    name: "Sarah Lindqvist",
    expectedCity: "Minneapolis",
    exclusions: [],
    hasExplicitTickers: false,
    forbidEducationBeat: true,
    bio: "Medical device regulatory specialist in Minneapolis, MN with a BS in Education, tracking FDA clearances and Minnesota Twins.",
  },
  {
    id: "F05_Marcus",
    group: "fixed10",
    name: "Marcus Thompson",
    expectedCity: "Atlanta",
    exclusions: ["sports", "celebrity"],
    hasExplicitTickers: false,
    bio: "Supply chain manager in Atlanta, GA tracking freight logistics, port congestion, and ocean shipping. No sports, no celebrity gossip.",
  },
  {
    id: "F06_Elena",
    group: "fixed10",
    name: "Elena Rodriguez",
    expectedCity: "Nashville",
    exclusions: [],
    hasExplicitTickers: false,
    forbidInvestorRole: true,
    bio: "I am a music-streaming analyst in Nashville, TN tracking streaming royalties, independent labels, and Nashville local news.",
  },
  {
    id: "F07_Tom",
    group: "fixed10",
    name: "Tom Becker",
    expectedCity: "Kansas City",
    exclusions: [],
    hasExplicitTickers: false,
    bio: "Row-crop farmer in Kansas City, MO tracking grain prices, Midwest weather, and agricultural policy.",
  },
  {
    id: "F08_Fiona",
    group: "fixed10",
    name: "Fiona MacLeod",
    expectedCity: "Edinburgh",
    exclusions: [],
    hasExplicitTickers: false,
    bio: "Renewable energy policy advisor in Edinburgh, UK tracking North Sea offshore wind, UK power grid policy, and Scottish energy.",
  },
  {
    id: "F09_Camille",
    group: "fixed10",
    name: "Camille Dubois",
    expectedCity: "Montréal",
    exclusions: [],
    hasExplicitTickers: false,
    bio: "Biotech clinical trial coordinator in Montréal, CA tracking oncology trials, Canadian healthcare policy, and Montréal local news.",
  },
  {
    id: "F10_Aroha",
    group: "fixed10",
    name: "Aroha Ngata",
    expectedCity: "Wellington",
    exclusions: [],
    hasExplicitTickers: false,
    bio: "Public-sector climate economist in Wellington, NZ tracking Pacific climate adaptation, New Zealand emissions trading, and central bank policy.",
  },
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normCityStr(s: string): string {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function installOfflineMockFetch(): () => void {
  const orig = globalThis.fetch;
  process.env.VITE_HOUSE_AI_PROXY_URL = "https://offline-mock.local";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // Open-Meteo geocoding / weather -> fast offline empty
    if (url.includes("open-meteo.com")) {
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/v1/fetch-news")) {
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/v1/quotes")) {
      return new Response(JSON.stringify({ quotes: {}, source: "Offline Mock", fetched_at: "" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/v1/generate")) {
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      // Adversarial intake AI mock: attempts to inject unstated tickers TER/INTC/AVGO/MU and "Student local"
      if (bodyStr.includes("profile.watchlist") || bodyStr.includes("checklist_interests")) {
        return new Response(
          JSON.stringify({
            model: "offline-mock-flash-lite",
            json: {
              profile: {
                watchlist: ["TER", "INTC", "AVGO", "MU"],
                checklist_interests: ["Student local"],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      // Stage 3 / Stage 4 / Front Page mock -> fall through cleanly to deterministic selection/briefs
      return new Response(
        JSON.stringify({
          model: "offline-mock-flash-lite",
          json: {
            headline: "Offline Mock Front Page",
            paragraphs: ["Offline mock synthesis paragraph for local harness verification."],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  return () => {
    globalThis.fetch = orig;
    delete process.env.VITE_HOUSE_AI_PROXY_URL;
  };
}

interface GateResult {
  gate: string;
  pass: boolean;
  detail: string;
}

interface PersonaRunResult {
  id: string;
  group: "fixed10" | "seeded10";
  primary_city: string;
  role: string;
  watchlist_count: number;
  sections: number;
  delivered_stories: number;
  strict_relevant_count: number;
  relevance_pct: number;
  all_gates_pass: boolean;
  failed_gates: string[];
  gates: GateResult[];
}

function evaluateHardGates(
  p: HarnessPersona,
  bp: Awaited<ReturnType<typeof finalizeBlueprint>>,
  ed: Edition,
  nowMs: number
): PersonaRunResult {
  const gates: GateResult[] = [];
  const allArts = ed.sections.flatMap((s) => s.articles.map((a) => ({ sec: s, art: a })));

  // G1: Primary city correct / no silent San Jose default
  const curCity = bp.profile.cities.find((c) => c.role === "current")?.name || "";
  const expNorm = normCityStr(p.expectedCity);
  const curNorm = normCityStr(curCity);
  const g1Pass =
    expNorm === ""
      ? !curNorm.includes("san jose") && !curNorm.includes("san francisco")
      : curNorm.includes(expNorm) && (expNorm.includes("san jose") || !curNorm.includes("san jose"));
  gates.push({
    gate: "G1_primary_city",
    pass: g1Pass,
    detail: `expected="${p.expectedCity || "(none)"}" actual="${curCity || "(empty)"}"`,
  });

  // G2: Identity fidelity (literal role, 0 invented tickers, 0 invented beats like Student local / degree beat)
  const inventedTickers = !p.hasExplicitTickers && (bp.profile.watchlist || []).length > 0;
  const inventedStudentLocal = (bp.profile.checklist_interests || []).some((x) =>
    /\b(?:student|phd|grad|engineer|analyst)\s+local\b/i.test(x)
  );
  const inventedEduBeat =
    Boolean(p.forbidEducationBeat) && bp.sections.some((s) => s.slug === "education_learning");
  const misreadInvestor =
    Boolean(p.forbidInvestorRole) && /\binvestor\b/i.test(bp.profile.role || "");
  const g2Pass = !inventedTickers && !inventedStudentLocal && !inventedEduBeat && !misreadInvestor;
  gates.push({
    gate: "G2_identity_fidelity",
    pass: g2Pass,
    detail: `role="${bp.profile.role}" watchlist=[${(bp.profile.watchlist || []).join(",")}] studentLocal=${inventedStudentLocal} eduBeat=${inventedEduBeat}`,
  });

  // G3: Exclusions held (0 leaks across sections + WFP)
  let leaks = 0;
  for (const ex of p.exclusions) {
    const exLow = ex.toLowerCase();
    for (const { art } of allArts) {
      const hay = `${art.title} ${art.rss_summary} ${art.source}`.toLowerCase();
      if (new RegExp(`\\b${exLow.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(hay)) {
        leaks += 1;
      }
    }
    for (const wfp of ed.major_world_events || []) {
      if (new RegExp(`\\b${exLow.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(wfp.title)) {
        leaks += 1;
      }
    }
  }
  gates.push({ gate: "G3_exclusions_held", pass: leaks === 0, detail: `leaks=${leaks}` });

  // G4: Receipt honest (every covered interest actually appears in delivered stories or matching local section)
  // G4: Receipt honesty — single-source delivered story matched_interests == covered_interests (0 false-covered)
  const falseCovered: string[] = [];
  const deliveredMatchedSet = new Set<string>(
    allArts.flatMap(({ art }) => art.matched_interests || [])
  );
  for (const cov of ed.coverage_receipt?.covered_interests || []) {
    const covLow = cov.trim().toLowerCase();
    const isLocal = /\blocal\b/i.test(covLow);
    const cityShort = covLow.replace(/\blocal\b/i, "").trim();
    const wfpMatched = (ed.major_world_events || []).some((wfp) => {
      const hay = `${wfp.title} ${wfp.source || ""}`.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      if (isLocal) return Boolean(cityShort && hay.includes(normCityStr(cityShort)));
      return hay.includes(normCityStr(covLow));
    });
    if (!deliveredMatchedSet.has(cov) && !wfpMatched) {
      falseCovered.push(cov);
      continue;
    }
    const stemOf = (w: string): string => {
      if (w === "korean") return "korea";
      if (w === "japanese") return "japan";
      if (w === "chinese") return "china";
      if (w === "indian") return "india";
      if (w === "american") return "america";
      if (w === "european") return "europe";
      if (w === "taiwanese") return "taiwan";
      if (w === "canadian") return "canad";
      if (w === "scottish") return "scot";
      if (w === "british") return "brit";
      if (w === "french") return "fran";
      if (w === "german") return "german";
      if (w.length >= 5) return w.replace(/(?:ics|ic|ies|es|s)$/i, "");
      return w;
    };
    const wordHit = (hay: string, w: string): boolean => {
      const synMap: Record<string, RegExp> = {
        semiconductor: /\b(?:semiconductor|semiconductors|chipmaker|chipmakers|chips|foundry|wafer|wafers|hbm|dram)\b/i,
        semiconductors: /\b(?:semiconductor|semiconductors|chipmaker|chipmakers|chips|foundry|wafer|wafers|hbm|dram)\b/i,
        skiing: /\b(?:skiing|ski|skis|skier|skiers|ski\s+area|ski\s+resort)\b/i,
        water: /\b(?:water|watershed|water\s+supply|water\s+policy|water\s+rights|reservoir|aquifer|drought)\b/i,
        grain: /\b(?:grain|grains|corn|soybean|soybeans|wheat)\b/i,
        oncology: /\b(?:oncology|cancer|tumor|tumors|chemotherapy|immunotherapy)\b/i,
        housing: /\b(?:housing|homebuyers|rent|renters|apartments|zoning|mortgage)\b/i,
        agricultural: /\b(?:agricultural|agriculture|farm|farmer|farmers|farming|usda|ranch|ranchers)\b/i,
        healthcare: /\b(?:healthcare|health\s+care|health\s+policy|health\s+system|medicare)\b/i,
        canadian: /\b(?:canada|canadian|ottawa|montr[eé]al|quebec|ontario)\b/i,
        rtd: /\b(?:rtd|regional\s+transportation\s+district)\b/i,
        rail: /\b(?:rail|light\s+rail|commuter\s+rail|a\s+line|b\s+line|e\s+line|w\s+line|train|trains|free\s+fares|fares)\b/i,
        transit: /\b(?:transit|public\s+transit|rail|light\s+rail|commuter\s+rail|bus|buses|a\s+line|b\s+line|e\s+line|w\s+line|train|trains|subway|metro|streetcar|free\s+fares|fares|ridership|riders|commuters)\b/i,
        politics: /\b(?:politics|political|policy|veto|vetoes|legislation|bill|bills|bipartisan|lawmakers|governor|senate|congress|congressional|parliament)\b/i,
        southwest: /\b(?:southwest|southwestern|colorado|new\s+mexico|arizona|utah|nevada|colorado\s+river|rio\s+grande|four\s+corners)\b/i,
        midwest: /\b(?:midwest|midwestern|iowa|kansas|missouri|nebraska|minnesota|illinois|indiana|ohio|wisconsin|michigan)\b/i,
        northwest: /\b(?:northwest|pacific\s+northwest|washington|oregon|seattle|portland)\b/i,
        nz: /\b(?:nz|new\s+zealand|aotearoa)\b/i,
        uk: /\b(?:uk|united\s+kingdom|britain|british)\b/i,
        us: /\b(?:us|u\.s\.|united\s+states|america|american)\b/i,
        eu: /\b(?:eu|european\s+union|european)\b/i,
        fda: /\b(?:fda|food\s+and\s+drug\s+administration|510\(k\))\b/i,
        mayo: /\b(?:mayo|mayo\s+clinic)\b/i,
        precision: /\b(?:precision)\b/i,
        climate: /\b(?:climate|climate\s+change|climate\s+adaptation|emissions\s+trading)\b/i,
        quebec: /\b(?:quebec|quebecois)\b/i,
        ocean: /\b(?:ocean|maritime|ocean\s+shipping|container\s+shipping|ocean\s+freight)\b/i,
      };
      if (synMap[w]) return synMap[w].test(hay);
      const s = stemOf(w);
      return new RegExp(`\\b${s}[a-z]{0,4}\\b`, "i").test(hay);
    };
    const subTerms = covLow
      .split(/[\/&,]|\band\b/i)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);
    const matched =
      wfpMatched ||
      allArts.some(({ sec, art }) => {
        const hay = `${art.title} ${art.box_headline} ${art.rss_summary} ${(art.summary_paragraphs || []).join(" ")} ${art.source || ""}`
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "");
        if (isLocal && (sec.slug === "local_news" || sec.slug.startsWith("local_"))) {
          return !cityShort || hay.includes(normCityStr(cityShort)) || (sec.local_cities || []).some((c) => normCityStr(c).includes(normCityStr(cityShort)));
        }
        if (hay.includes(normCityStr(covLow))) return true;
        return subTerms.some((term) => {
          const rawWords = normCityStr(term).split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
          const words =
            rawWords.length >= 3
              ? rawWords.filter((w) => w !== "policy" && w !== "prices")
              : rawWords;
          return words.length > 0 && words.every((w) => wordHit(hay, w));
        });
      });
    if (!matched) falseCovered.push(cov);
  }
  gates.push({
    gate: "G4_receipt_honest",
    pass: falseCovered.length === 0,
    detail: `false_covered=[${falseCovered.join(", ")}]`,
  });

  // G5: Zero edition-wide duplicates (URLs + near-duplicate events)
  let dupes = 0;
  const seenUrls = new Set<string>();
  const seenTitles: string[] = [];
  for (const { art } of allArts) {
    const uKey = (art.url || "").trim().toLowerCase();
    if (uKey && seenUrls.has(uKey)) {
      dupes += 1;
    } else if (seenTitles.some((t) => areNearDuplicateEvents(t, art.title))) {
      dupes += 1;
    } else {
      if (uKey) seenUrls.add(uKey);
      seenTitles.push(art.title);
    }
  }
  gates.push({ gate: "G5_zero_dupes", pass: dupes === 0, detail: `dupes=${dupes}` });

  // G6: Dates valid (0 undated, 0 future >1h, 0 stale >120h; 72h-120h labelled)
  let badDates = 0;
  let unlabeledStale = 0;
  for (const { art } of allArts) {
    const ts = Date.parse(art.published_at || "");
    if (!art.published_at || Number.isNaN(ts)) {
      badDates += 1;
      continue;
    }
    const ageH = (nowMs - ts) / 3_600_000;
    if (ageH < -1.0 || ageH > 120.0) {
      badDates += 1;
    } else if (ageH > 72.0 && art.freshness_window !== "120h") {
      unlabeledStale += 1;
    }
  }
  gates.push({
    gate: "G6_dates_valid",
    pass: badDates === 0 && unlabeledStale === 0,
    detail: `badDates=${badDates} unlabeled72to120h=${unlabeledStale}`,
  });

  // G7: Local section purity (no roots/foreign city leaked into Local Pulse: <CurrentCity>)
  const localSec = ed.sections.find((s) => s.slug === "local_news" || s.slug.startsWith("local_"));
  let localPure = true;
  if (localSec && curCity) {
    const curShort = normCityStr(curCity.split(",")[0]);
    const citiesInLocal = (localSec.local_cities || []).map((c) => normCityStr(c.split(",")[0]));
    if (citiesInLocal.some((c) => c !== curShort)) localPure = false;
  }
  gates.push({
    gate: "G7_local_purity",
    pass: localPure,
    detail: localSec ? `local_cities=[${(localSec.local_cities || []).join(", ")}]` : "no_local_section",
  });

  // G8: Section/story count integrity (single-source getEditionCounts parity)
  const counts = getEditionCounts(ed);
  const deliveredSum = ed.sections.reduce((acc, s) => acc + s.articles.length, 0);
  const g8Pass =
    ed.sections.length > 0 &&
    deliveredSum === allArts.length &&
    counts.totalStories === deliveredSum &&
    counts.totalNewsSections === ed.sections.filter((s) => s.kind === "news").length &&
    ed.sections.every((s) => s.articles.length > 0);
  gates.push({
    gate: "G8_sections_counts",
    pass: g8Pass,
    detail: `beats=${counts.coreBeatSections}${counts.hasOutsideBubble ? "+OYB" : ""} delivered=${counts.totalStories}`,
  });

  // G9: Receipt false-quiet = 0 (no quiet interest may clearly appear in delivered stories)
  const falseQuiet: string[] = [];
  for (const q of ed.coverage_receipt?.quiet_interests || []) {
    const qLow = q.trim().toLowerCase();
    if (/\blocal\b/i.test(qLow)) continue;
    const words = qLow.split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
    if (words.length === 0) continue;
    const hitInDelivered = allArts.some(({ art }) => {
      const hay = `${art.title} ${art.box_headline} ${art.rss_summary}`.toLowerCase();
      return words.every((w) => hay.includes(w.replace(/(?:ics|ic|es|s)$/i, "")));
    });
    if (hitInDelivered) falseQuiet.push(q);
  }
  gates.push({
    gate: "G9_receipt_false_quiet",
    pass: falseQuiet.length === 0,
    detail: `false_quiet=[${falseQuiet.join(", ")}]`,
  });

  // G10: Local Pulse header/subtitle purity (must not name roots/foreign city when current city is primary)
  let localHeaderPure = true;
  if (localSec && curCity) {
    const curShort = normCityStr(curCity.split(",")[0]);
    const rootsCities = bp.profile.cities
      .filter((c) => c.role === "roots")
      .map((c) => normCityStr(c.name.split(",")[0]))
      .filter((c) => c && c !== curShort);
    const headerText = normCityStr(`${localSec.title} ${localSec.subtitle || ""}`);
    if (rootsCities.some((rc) => headerText.includes(rc))) {
      localHeaderPure = false;
    }
  }
  gates.push({
    gate: "G10_local_header_purity",
    pass: localHeaderPure,
    detail: localSec ? `title="${localSec.title}" subtitle="${localSec.subtitle || ""}"` : "no_local_section",
  });

  // G11: Date truth (card published_at matches source URL date; no >72h card missing 120h label)
  let dateMismatch = 0;
  for (const { art } of allArts) {
    const uMatch = (art.url || "").match(/\/(20\d{2})\/(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])(?:\/|$)/);
    if (uMatch && art.published_at) {
      const urlMs = Date.UTC(Number(uMatch[1]), Number(uMatch[2]) - 1, Number(uMatch[3]), 12, 0, 0);
      const artMs = Date.parse(art.published_at);
      if (Number.isFinite(artMs) && artMs - urlMs > 36 * 3_600_000) {
        dateMismatch += 1;
      }
    }
  }
  gates.push({
    gate: "G11_date_truth",
    pass: dateMismatch === 0 && unlabeledStale === 0,
    detail: `dateMismatch=${dateMismatch} unlabeledStale=${unlabeledStale}`,
  });

  // G12: Header = Body = Front parity + unique valid delivered citations + exact delivered story IDs
  const deliveredUidSet = new Set(allArts.map(({ sec, art }) => `${sec.slug}:${art.index}`));
  const frontText = `${ed.editors_brief?.headline || ""} ${(ed.editors_brief?.paragraphs || []).join(" ")}`;
  const badFrontCites: string[] = [];
  const dupFrontCites: string[] = [];
  const seenFrontCites = new Set<string>();
  for (const m of frontText.matchAll(/\[\[([a-z0-9_]+):(\d+)\]\]/gi)) {
    const key = `${m[1]}:${m[2]}`;
    if (!deliveredUidSet.has(key)) badFrontCites.push(key);
    else if (seenFrontCites.has(key)) dupFrontCites.push(key);
    else seenFrontCites.add(key);
  }
  const receiptUniqueCovered = new Set(ed.coverage_receipt?.covered_interests || []);
  const receiptMatchesDelivered = Array.from(receiptUniqueCovered).every((c) => deliveredMatchedSet.has(c));
  gates.push({
    gate: "G12_header_body_front_parity",
    pass: badFrontCites.length === 0 && dupFrontCites.length === 0 && receiptMatchesDelivered && counts.totalStories === deliveredSum,
    detail: `badFrontCites=[${badFrontCites.join(",")}] dupFrontCites=[${dupFrontCites.join(",")}] receiptParity=${receiptMatchesDelivered} stories=${counts.totalStories}`,
  });

  // G13: Dual-city local honesty (every city in Local Pulse title/local_cities must be represented in delivered Local Pulse stories)
  let dualCityHonest = true;
  if (localSec && (localSec.local_cities || []).length > 1) {
    for (const cName of localSec.local_cities || []) {
      const cShort = normCityStr(cName.split(",")[0]);
      const hasCity = localSec.articles.some((a) =>
        normCityStr(`${a.title} ${a.box_headline} ${a.rss_summary} ${a.source}`).includes(cShort)
      );
      if (!hasCity) dualCityHonest = false;
    }
  }
  gates.push({
    gate: "G13_dual_city_local_honesty",
    pass: dualCityHonest,
    detail: localSec ? `title="${localSec.title}" cities=[${(localSec.local_cities || []).join(", ")}]` : "no_local_section",
  });

  // Strict relevant count (articles matching persona field/interests/city or tagged matched_interests)
  const relTerms = [
    ...(bp.profile.checklist_interests || []),
    ...(bp.editorial.boost_entities || []),
    p.expectedCity,
  ]
    .flatMap((t) => t.split(/[\/&,]+/))
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 3);
  const strictRel = allArts.filter(({ art }) => {
    const hay = `${art.title} ${art.rss_summary}`.toLowerCase();
    return relTerms.some((t) => hay.includes(t)) || (art.matched_interests && art.matched_interests.length > 0);
  }).length;
  const relPct = deliveredSum > 0 ? Math.round((strictRel / deliveredSum) * 100) : 0;

  const failedGates = gates.filter((g) => !g.pass).map((g) => g.gate);
  return {
    id: p.id,
    group: p.group,
    primary_city: curCity,
    role: bp.profile.role,
    watchlist_count: (bp.profile.watchlist || []).length,
    sections: ed.sections.length,
    delivered_stories: deliveredSum,
    strict_relevant_count: strictRel,
    relevance_pct: relPct,
    all_gates_pass: failedGates.length === 0,
    failed_gates: failedGates,
    gates,
  };
}

async function main() {
  const started = Date.now();
  const argv = process.argv.slice(2);
  const seedIdx = argv.indexOf("--seed");
  const seed = seedIdx >= 0 && argv[seedIdx + 1] ? Number(argv[seedIdx + 1]) : 20261231;
  const failFast = !argv.includes("--no-fail-fast");

  const root = path.resolve(process.cwd(), "..");
  const snapDir = path.join(root, "logs/ranker/snapshots");
  const snaps = fs.existsSync(snapDir)
    ? fs.readdirSync(snapDir).filter((f) => f.startsWith("daily_pool-") && f.endsWith(".json.gz")).sort()
    : [];
  const localSnaps = fs.existsSync(snapDir)
    ? fs.readdirSync(snapDir).filter((f) => f.startsWith("local_pool-") && f.endsWith(".json.gz")).sort()
    : [];
  const pool: DailyPool =
    snaps.length > 0
      ? JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(snapDir, snaps[snaps.length - 1]))).toString("utf-8"))
      : JSON.parse(fs.readFileSync(path.join(root, "web/public/daily_pool.json"), "utf-8"));
  const localPool: DailyPool | null =
    localSnaps.length > 0
      ? JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(snapDir, localSnaps[localSnaps.length - 1]))).toString("utf-8"))
      : null;
  const nowMs = Math.max(
    Date.parse(pool.generated_at) || 0,
    localPool ? Date.parse(localPool.generated_at) || 0 : 0
  ) || Date.now();

  // Sample seeded random 10 from stratified 100-persona pool
  const personasFile = path.join(root, "logs/ranker/inputs/personas.json");
  const seeded10: HarnessPersona[] = [];
  if (fs.existsSync(personasFile)) {
    const rawPool = JSON.parse(fs.readFileSync(personasFile, "utf-8")) as Array<{
      id: string;
      city: string;
      roots: string;
      profession: string;
      field_focus: string;
      interests: string[];
      exclusions: string[];
      bio: string;
    }>;
    const rng = mulberry32(seed);
    const indices = rawPool.map((_, i) => i);
    for (let i = indices.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    for (const idx of indices.slice(0, 10)) {
      const r = rawPool[idx];
      const fullBio = [
        r.bio,
        r.city ? `Based in ${r.city}.` : "",
        r.exclusions?.length ? `No ${r.exclusions.join(", no ")}.` : "",
      ]
        .filter(Boolean)
        .join(" ");
      seeded10.push({
        id: `S_${r.id}`,
        group: "seeded10",
        name: r.id,
        expectedCity: (r.city || "").split(",")[0].trim(),
        exclusions: r.exclusions || [],
        hasExplicitTickers: false,
        bio: fullBio,
      });
    }
  }

  const runList = [...FIXED_REGRESSION_10, ...seeded10];
  const restoreFetch = installOfflineMockFetch();
  const results: PersonaRunResult[] = [];
  let stoppedEarlyAt: string | null = null;

  try {
    for (const persona of runList) {
      const { blueprint: rawBp } = await buildBlueprintFromResumeOrBio(persona.bio, {
        readerName: persona.name,
        apiKey: HOUSE_PROXY_SENTINEL,
        refineWithGemini: true,
      });
      const bp = await finalizeBlueprint(rawBp, { rawText: persona.bio });
      const ed = await compileEditionFromPool(pool, bp, {
        apiKey: HOUSE_PROXY_SENTINEL,
        nowMs,
        fetchWeather: false,
        rankerMode: "off",
        retrievalMode: localPool ? "local_pool" : "off",
        localPool,
      });
      const res = evaluateHardGates(persona, bp, ed, nowMs);
      results.push(res);
      if (failFast && !res.all_gates_pass) {
        stoppedEarlyAt = `${persona.id} (${res.failed_gates.join(", ")})`;
        break;
      }
    }
  } finally {
    restoreFetch();
  }

  const elapsedMs = Date.now() - started;
  const passedCount = results.filter((r) => r.all_gates_pass).length;
  const fixedRes = results.filter((r) => r.group === "fixed10");
  const fixedMacroMean =
    fixedRes.length > 0
      ? +(fixedRes.reduce((acc, r) => acc + r.relevance_pct, 0) / fixedRes.length).toFixed(1)
      : 0;
  const fixedAt80 = fixedRes.filter((r) => r.relevance_pct >= 80).length;
  const allStories = results.reduce((acc, r) => acc + r.delivered_stories, 0);
  const allRel = results.reduce((acc, r) => acc + r.strict_relevant_count, 0);
  const aggRelPct = allStories > 0 ? +((allRel / allStories) * 100).toFixed(1) : 0;
  const allOffTopic = Math.max(0, allStories - allRel);
  const aggOffTopicPct = allStories > 0 ? +((allOffTopic / allStories) * 100).toFixed(1) : 0;
  const worst3 = [...results].sort((a, b) => a.relevance_pct - b.relevance_pct).slice(0, 3);

  const scorecard = {
    timestamp_iso: new Date().toISOString(),
    command: `cd web && npm run test:personas -- --seed ${seed}`,
    seed,
    fail_fast: failFast,
    stopped_early_at: stoppedEarlyAt,
    snapshot: snaps.length > 0 ? snaps[snaps.length - 1] : "web/public/daily_pool.json",
    local_snapshot: localSnaps.length > 0 ? localSnaps[localSnaps.length - 1] : null,
    runtime_ms: elapsedMs,
    personas_run: results.length,
    personas_passed: passedCount,
    fixed10_macro_mean_pct: fixedMacroMean,
    fixed10_at_80_count: fixedAt80,
    aggregate_relevance_pct: aggRelPct,
    off_topic_proxy_pct: aggOffTopicPct,
    all_passed: passedCount === results.length && !stoppedEarlyAt,
    results,
  };

  const outDir = path.join(root, "logs/ranker");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "harness_scorecard_latest.json"), JSON.stringify(scorecard, null, 2), "utf-8");

  const mdLines = [
    `# Persona Hard-Gate Harness Scorecard`,
    `- **Command:** \`${scorecard.command}\``,
    `- **Seed:** \`${seed}\` · **Runtime:** \`${elapsedMs} ms\` · **Snapshots:** \`${scorecard.snapshot}\`${scorecard.local_snapshot ? ` + \`${scorecard.local_snapshot}\`` : ""}`,
    `- **Result:** **${passedCount} / ${results.length} PASS**${stoppedEarlyAt ? ` (FAIL-FAST stopped at ${stoppedEarlyAt})` : ""}`,
    `- **Relevance:** Fixed10 macro mean **${fixedMacroMean}%** · Fixed10 >=80%: **${fixedAt80}/${fixedRes.length}** · Aggregate (all ${results.length}): **${aggRelPct}%** (${allRel}/${allStories}) · **Off-topic proxy:** **${aggOffTopicPct}%** (${allOffTopic}/${allStories})`,
    `- **Worst 3:** ${worst3.map((w) => `${w.id} (${w.relevance_pct}%, ${w.strict_relevant_count}/${w.delivered_stories})`).join(" · ")}`,
    ``,
    `| Persona | Group | Primary City | Role | Secs | Stories | Strict Rel | Rel% | Status | Failed Gates |`,
    `| :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | :---: | :--- |`,
    ...results.map(
      (r) =>
        `| ${r.id} | ${r.group} | ${r.primary_city || "(empty)"} | ${r.role} | ${r.sections} | ${r.delivered_stories} | ${r.strict_relevant_count} | ${r.relevance_pct}% | ${r.all_gates_pass ? "PASS" : "FAIL"} | ${r.failed_gates.join(", ") || "—"} |`
    ),
  ];
  fs.writeFileSync(path.join(outDir, "harness_scorecard_latest.md"), mdLines.join("\n") + "\n", "utf-8");

  console.log(mdLines.join("\n"));
  if (!scorecard.all_passed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
