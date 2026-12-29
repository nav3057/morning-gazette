import {
  validateBlueprint,
  type Blueprint,
  type CareerStage,
  type PoliticsBusinessBias,
  type SourcesCatalog,
} from "../schema/blueprint";
import { inferBlueprintFromText } from "./resumePdf";

/**
 * Tailored copy-paste prompt users can drop into ChatGPT, Claude, or Gemini
 * (which already has rich memory about them) to produce a privacy-safe
 * Morning Gazette context card in 5 seconds.
 */
export const AI_CONTEXT_PROMPT = `Based on what you already know about me, build a concise, privacy-safe reader profile for my daily personal newspaper (The Morning Gazette). Do NOT include my email, phone, street address, or confidential work details.

Return ONLY a JSON object with these fields:
{
  "name": "My first name (or Reader)",
  "role": "My current role / title",
  "field": "My core industry & sub-specialty",
  "current_employer": "Where I work right now (or empty)",
  "current_tenure_years": 0,
  "graduation_year": 2018,
  "career_stage": "student_new_grad | early_career | mid_career_specialist | senior_leader | research_academic",
  "education_level": "phd | md | jd | mba | ms | bs | student | other",
  "undergrad_field": "My undergrad / foundational major (especially if different from my current industry, e.g. Chemical Engineering, Physics, Economics)",
  "research_depth": 0-100,
  "cities": ["Current City, ST", "Optional Hometown/Roots City, Country"],
  "roots_country": "Optional heritage/second country whose politics & economy I follow closely (e.g. India, UK, Japan, or empty)",
  "companies_and_orgs": ["Current/past employers, labs, or key companies I track"],
  "watchlist": ["UP TO 8 STOCK TICKERS, e.g. NVDA, ASML, LLY"],
  "politics_vs_business": "politics_heavy | balanced | business_heavy",
  "personal_favorites": ["3-6 non-work favorites, hobbies, sports, or cultural threads I love (e.g. Cricket, US-India policy, Personal finance, Space, History)"],
  "mood_preference": "auto | sharp_brief | deep_curious | calm_reflective | contrarian_bold",
  "editor_note": "1-sentence summary of what I am focused on, learning, or excited about right now",
  "topics_to_boost": ["6-10 specific technical, industry, or intellectual themes I care about"],
  "topics_to_mute": ["Up to 5 topics I want less of"],
  "favorite_podcasts": ["Up to 5 podcasts I enjoy or would love, e.g. Dwarkesh, Acquired, All-In, Odd Lots"],
  "tracked_voices": ["Up to 6 industry leaders, founders, or researchers whose podcast interviews I never want to miss"],
  "growth_goals": ["2-3 intellectual or career frontiers I want to grow in this year"]
}`;

/**
 * Resume-aware follow-up prompt: once the user has ALREADY dropped their Resume PDF,
 * this asks ChatGPT/Claude/Gemini to layer on what a resume NEVER shows — hobbies,
 * podcast taste, contrarian interests, current projects, and mood/voice preference!
 */
export function buildResumeFollowUpAiPrompt(bp: Blueprint): string {
  const resumeFacts = [
    `Role: ${bp.profile.role} (${bp.profile.field})`,
    bp.profile.current_employer
      ? `Current employer: ${bp.profile.current_employer}${
          bp.profile.current_tenure_years ? ` (${bp.profile.current_tenure_years} yrs)` : ""
        }`
      : "",
    bp.profile.graduation_year ? `Graduated: ${bp.profile.graduation_year}` : "",
    bp.profile.cities.length ? `Cities: ${bp.profile.cities.map((c) => c.name).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return `My daily personal newspaper (The Morning Gazette) ALREADY parsed my resume (${resumeFacts}).
Do NOT repeat my resume! Instead, based on what you know about me from our conversations — my side interests, intellectual obsessions, favorite thinkers/podcasts, current goals, and reading taste — fill in what a resume cannot show. Do NOT include private PII or work secrets.

Return ONLY a JSON object:
{
  "undergrad_field": "My undergrad/foundational degree if not obvious from my current job (or empty)",
  "roots_country": "Another country/region whose politics & economy I follow closely besides where I live (e.g. India, UK, Japan, or empty)",
  "personal_favorites": ["3-6 non-work favorites, hobbies, sports, or cultural threads I enjoy (e.g. Cricket, US-India policy, History, Space, Personal finance)"],
  "politics_vs_business": "politics_heavy | balanced | business_heavy",
  "mood_preference": "auto | sharp_brief | deep_curious | calm_reflective | contrarian_bold",
  "editor_note": "1-sentence summary of what I am thinking about, learning, or prioritizing right now",
  "topics_to_boost": ["6-10 niche interests, non-work curiosities, or specific technical/market themes I love"],
  "topics_to_mute": ["Up to 5 topics, hype cycles, or clickbait areas I want filtered out"],
  "watchlist": ["Extra stock tickers or indices I watch beyond my resume"],
  "favorite_podcasts": ["Up to 6 podcasts I enjoy or should hear"],
  "tracked_voices": ["Up to 6 founders, scientists, investors, or writers whose podcast appearances I never want to miss"],
  "growth_goals": ["2-3 things I want to get smarter about this year"]
}`;
}

const DOMAIN_STARTER_PODCASTS: Record<string, string[]> = {
  semiconductors: ["Asianometry", "BG2Pod", "Oxide and Friends", "Dwarkesh Podcast"],
  tech_ai: ["Dwarkesh Podcast", "Latent Space Podcast", "No Priors", "All-In Podcast", "Hard Fork"],
  data_ml_research: ["Dwarkesh Podcast", "Latent Space Podcast", "The Cognitive Revolution", "No Priors"],
  software_systems: ["Oxide and Friends", "Software Engineering Daily", "Hard Fork", "Lenny's Podcast"],
  biotech_medicine: ["Nature Podcast", "The Peter Attia Drive", "a16z Podcast"],
  longevity_neuro: ["The Peter Attia Drive", "Huberman Lab", "Nature Podcast"],
  science_chem: ["Nature Podcast", "Chemistry World Podcast", "Sean Carroll's Mindscape"],
  physics_space: ["Sean Carroll's Mindscape", "Nature Podcast", "Dwarkesh Podcast"],
  world_markets: ["Acquired", "Bloomberg Odd Lots", "WSJ The Journal", "All-In Podcast"],
  finance_investing: ["Invest Like the Best", "Acquired", "BG2Pod", "The Twenty Minute VC (20VC)"],
  economics_macro: ["Conversations with Tyler", "Bloomberg Odd Lots", "EconTalk"],
  geopolitics: ["The Rest Is Politics", "The Ezra Klein Show", "All-In Podcast"],
  law_policy: ["The Ezra Klein Show", "The Rest Is Politics", "WSJ The Journal"],
  climate_energy: ["Volts", "Bloomberg Odd Lots"],
  clean_materials: ["Volts", "Nature Podcast", "Chemistry World Podcast"],
  robotics_hardware: ["Oxide and Friends", "Dwarkesh Podcast", "Lex Fridman Podcast"],
  cybersecurity: ["Darknet Diaries", "Risky Business"],
};

const DOMAIN_STARTER_VOICES: Record<string, string[]> = {
  semiconductors: ["Jensen Huang", "Lisa Su", "Pat Gelsinger", "Jim Keller", "Dylan Patel"],
  tech_ai: ["Dario Amodei", "Demis Hassabis", "Sam Altman", "Andrej Karpathy", "Satya Nadella"],
  data_ml_research: ["Ilya Sutskever", "Yann LeCun", "Andrej Karpathy", "Demis Hassabis"],
  biotech_medicine: ["Jennifer Doudna", "David Baker", "Peter Attia"],
  finance_investing: ["Brad Gerstner", "Bill Gurley", "Howard Marks", "Patrick Collison"],
  world_markets: ["Patrick Collison", "Satya Nadella", "Jerome Powell"],
  geopolitics: ["Ezra Klein", "Rory Stewart", "Tyler Cowen"],
  robotics_hardware: ["Sergey Levine", "Brett Adcock", "Jensen Huang"],
  science_chem: ["Sean Carroll", "David Baker", "Demis Hassabis"],
};

export function inferStarterPodcastPreferences(
  domains: string[],
  rawText = ""
): { favoritePodcasts: string[]; trackedVoices: string[] } {
  const favs: string[] = [];
  const voices: string[] = [];
  const low = rawText.toLowerCase();

  for (const dom of domains) {
    for (const p of DOMAIN_STARTER_PODCASTS[dom] || []) {
      if (!favs.includes(p) && favs.length < 5) favs.push(p);
    }
    for (const v of DOMAIN_STARTER_VOICES[dom] || []) {
      if (!voices.includes(v) && voices.length < 6) voices.push(v);
    }
  }

  // Also check if any known podcast names were explicitly mentioned in the user's text
  const knownShows = Array.from(new Set(Object.values(DOMAIN_STARTER_PODCASTS).flat()));
  for (const show of knownShows) {
    const shortKey = show.replace(/\s*\([^)]*\)/g, "").replace(/\s+podcast$/i, "").trim().toLowerCase();
    if (shortKey.length >= 4 && low.includes(shortKey) && !favs.includes(show)) {
      favs.unshift(show);
    }
  }

  if (favs.length === 0) {
    favs.push("Dwarkesh Podcast", "Acquired", "Bloomberg Odd Lots", "All-In Podcast");
  }
  if (voices.length === 0) {
    voices.push("Jensen Huang", "Demis Hassabis", "Patrick Collison", "Tyler Cowen");
  }

  return {
    favoritePodcasts: favs.slice(0, 6),
    trackedVoices: voices.slice(0, 6),
  };
}

interface ParsedAiContextJson {
  name?: string;
  role?: string;
  field?: string;
  current_employer?: string;
  current_tenure_years?: number;
  graduation_year?: number;
  career_stage?: string;
  education_level?: string;
  undergrad_field?: string;
  research_depth?: number;
  cities?: string[];
  roots_country?: string;
  personal_favorites?: string[];
  companies_and_orgs?: string[];
  watchlist?: string[];
  politics_vs_business?: string;
  mood_preference?: string;
  editor_note?: string;
  topics_to_boost?: string[];
  topics_to_mute?: string[];
  favorite_podcasts?: string[];
  tracked_voices?: string[];
  growth_goals?: string[];
}

function tryExtractJsonObject(raw: string): ParsedAiContextJson | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as ParsedAiContextJson;
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeBias(raw?: string): PoliticsBusinessBias | undefined {
  const s = (raw || "").toLowerCase().trim();
  if (!s) return undefined;
  if (s.includes("politic") || s.includes("policy")) return "politics_heavy";
  if (s.includes("business") || s.includes("market")) return "business_heavy";
  if (s.includes("balanc")) return "balanced";
  return undefined;
}

function sanitizeStringArray(arr: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(arr)) return [];
  return Array.from(
    new Set(
      arr
        .map((x) => String(x || "").trim().slice(0, maxLen))
        .filter((x) => x.length >= 2)
    )
  ).slice(0, maxItems);
}

/**
 * Parses either a structured JSON reply or freeform text from ChatGPT / Claude / Gemini
 * into a validated Morning Gazette Blueprint.
 */
export function parseAiContextResponse(
  rawText: string,
  options?: { catalog?: SourcesCatalog | null; readerName?: string }
): { blueprint: Blueprint; matchedDomains: string[]; parsedStructuredJson: boolean; rawCities: string[] } {
  const parsedJson = tryExtractJsonObject(rawText);

  // Build clean narrative text strictly from JSON values (never raw JSON keys like "cities")
  const narrativeParts = parsedJson
    ? [
        parsedJson.role || "",
        parsedJson.field || "",
        parsedJson.current_employer || "",
        parsedJson.undergrad_field || "",
        parsedJson.roots_country || "",
        ...(parsedJson.companies_and_orgs || []),
        ...(parsedJson.cities || []),
        ...(parsedJson.topics_to_boost || []),
        ...(parsedJson.personal_favorites || []),
        ...(parsedJson.growth_goals || []),
        parsedJson.education_level || "",
      ]
    : [rawText];
  const base = inferBlueprintFromText(narrativeParts.join("\n"), {
    catalog: options?.catalog,
    readerName: options?.readerName || (parsedJson?.name ? String(parsedJson.name).trim() : undefined),
  });

  if (!parsedJson) {
    return { ...base, parsedStructuredJson: false, rawCities: [] };
  }
  const rawCities = sanitizeStringArray(parsedJson.cities, 5, 80);

  const next = structuredClone(base.blueprint);
  if (parsedJson.name && String(parsedJson.name).trim()) {
    next.profile.name = String(parsedJson.name).trim().slice(0, 60);
  }
  if (parsedJson.role && String(parsedJson.role).trim()) {
    next.profile.role = String(parsedJson.role).trim().slice(0, 100);
  }
  if (parsedJson.field && String(parsedJson.field).trim()) {
    next.profile.field = String(parsedJson.field).trim().slice(0, 100);
  }
  if (parsedJson.current_employer && String(parsedJson.current_employer).trim()) {
    next.profile.current_employer = String(parsedJson.current_employer).trim().slice(0, 80);
  }
  if (
    typeof parsedJson.current_tenure_years === "number" &&
    Number.isFinite(parsedJson.current_tenure_years) &&
    parsedJson.current_tenure_years >= 0 &&
    parsedJson.current_tenure_years <= 60
  ) {
    next.profile.current_tenure_years = Math.round(parsedJson.current_tenure_years * 10) / 10;
  }
  if (
    typeof parsedJson.graduation_year === "number" &&
    Number.isInteger(parsedJson.graduation_year) &&
    parsedJson.graduation_year >= 1950 &&
    parsedJson.graduation_year <= 2035
  ) {
    next.profile.graduation_year = parsedJson.graduation_year;
  }
  const validStages = new Set([
    "student_new_grad",
    "early_career",
    "mid_career_specialist",
    "senior_leader",
    "research_academic",
  ]);
  if (parsedJson.career_stage && validStages.has(String(parsedJson.career_stage).toLowerCase())) {
    next.profile.career_stage = String(parsedJson.career_stage).toLowerCase() as CareerStage;
  }
  const validMoods = new Set([
    "auto",
    "sharp_brief",
    "deep_curious",
    "calm_reflective",
    "contrarian_bold",
  ]);
  if (parsedJson.mood_preference && validMoods.has(String(parsedJson.mood_preference).toLowerCase())) {
    next.editorial.mood = String(parsedJson.mood_preference).toLowerCase() as Blueprint["editorial"]["mood"];
  }
  if (parsedJson.editor_note && String(parsedJson.editor_note).trim()) {
    next.editorial.editor_note = String(parsedJson.editor_note).trim().slice(0, 240);
  }
  const validEdus = new Set(["phd", "md", "jd", "mba", "ms", "bs", "student", "other"]);
  if (parsedJson.education_level && validEdus.has(String(parsedJson.education_level).toLowerCase())) {
    const edu = String(parsedJson.education_level).toLowerCase() as Blueprint["profile"]["education_level"];
    if (edu && edu !== "other") next.profile.education_level = edu;
  }
  if (parsedJson.undergrad_field && String(parsedJson.undergrad_field).trim()) {
    next.profile.undergrad_field = String(parsedJson.undergrad_field).trim().slice(0, 80);
  }
  if (parsedJson.roots_country && String(parsedJson.roots_country).trim()) {
    next.profile.roots_country = String(parsedJson.roots_country).trim().slice(0, 60);
  }
  const favs = sanitizeStringArray(parsedJson.personal_favorites, 10, 60);
  if (favs.length > 0) {
    next.profile.personal_favorites = Array.from(
      new Set([...favs, ...(next.profile.personal_favorites || [])])
    ).slice(0, 10);
  }
  if (typeof parsedJson.research_depth === "number" && Number.isFinite(parsedJson.research_depth)) {
    next.profile.research_depth = Math.max(0, Math.min(100, Math.round(parsedJson.research_depth)));
  }

  const orgs = sanitizeStringArray(parsedJson.companies_and_orgs, 8, 80);
  if (orgs.length > 0) {
    next.profile.past_institutions = Array.from(
      new Set([...orgs, ...(next.profile.past_institutions || [])])
    ).slice(0, 8);
  }

  const tickers = sanitizeStringArray(parsedJson.watchlist, 12, 12)
    .map((t) => t.toUpperCase())
    .filter((t) => /^[A-Z0-9^.=_-]{1,12}$/.test(t));
  if (Array.isArray(parsedJson.watchlist)) {
    next.profile.watchlist = Array.from(new Set(tickers)).slice(0, 15);
  }

  const goals = sanitizeStringArray(parsedJson.growth_goals, 8, 120);
  if (goals.length > 0) {
    next.profile.growth_goals = goals;
  }

  const boosts = sanitizeStringArray(parsedJson.topics_to_boost, 18, 60);
  if (boosts.length > 0) {
    next.editorial.boost_entities = Array.from(
      new Set([...boosts, ...next.editorial.boost_entities])
    ).slice(0, 22);
  }

  // Map explicit topics_to_boost + personal_favorites into checklist_interests so AI-prompt beats aren't lost!
  const explicitInterests = Array.from(new Set([...boosts, ...favs])).slice(0, 12);
  if (explicitInterests.length > 0) {
    next.profile.checklist_interests = explicitInterests;
  }

  const mutes = sanitizeStringArray(parsedJson.topics_to_mute, 15, 60);
  if (mutes.length > 0) {
    next.editorial.mute_entities = Array.from(
      new Set([...mutes, ...next.editorial.mute_entities])
    ).slice(0, 15);
  }

  const bias = normalizeBias(parsedJson.politics_vs_business);
  if (bias) {
    next.editorial.politics_vs_business = bias;
  }

  const favPods = sanitizeStringArray(parsedJson.favorite_podcasts, 10, 80);
  if (favPods.length > 0) {
    next.editorial.favorite_podcasts = Array.from(
      new Set([...favPods, ...(next.editorial.favorite_podcasts || [])])
    ).slice(0, 12);
  }

  const voices = sanitizeStringArray(parsedJson.tracked_voices, 12, 80);
  if (voices.length > 0) {
    next.editorial.tracked_voices = Array.from(
      new Set([...voices, ...(next.editorial.tracked_voices || [])])
    ).slice(0, 15);
  }

  if (
    (favPods.length > 0 || voices.length > 0) &&
    !next.sections.some((s) => s.slug === "podcast_pulse") &&
    next.sections.length < 6
  ) {
    next.sections.push({
      slug: "podcast_pulse",
      title: "Podcast Pulse",
      source_domains: Array.from(
        new Set(next.sections.flatMap((s) => s.source_domains).concat(["tech_ai", "world_markets"]))
      ).slice(0, 5),
      stories: 5,
      include_podcasts: true,
      outside_bubble_slot: true,
      expires_at: null,
    });
  }

  const check = validateBlueprint(next);
  return {
    blueprint: check.valid ? next : base.blueprint,
    matchedDomains: base.matchedDomains,
    parsedStructuredJson: true,
    rawCities,
  };
}

export interface ContextGapReport {
  score: number;
  total: number;
  missingEmployer: boolean;
  missingUndergrad: boolean;
  missingDualGeo: boolean;
  missingPersonalFavorites: boolean;
  missingResearchCalibration: boolean;
  missingMacroLean: boolean;
}

/**
 * Evaluates how completely a Blueprint captures the 6 personal-journey layers
 * (career craft, undergrad/intellectual bridge, research ratio, dual geography,
 * politics/business lens, and non-work personal favorites) so onboarding can ask
 * only pointed follow-up questions for missing threads.
 */
export function evaluateContextGaps(bp: Blueprint): ContextGapReport {
  const missingEmployer = !bp.profile.current_employer?.trim();
  const missingUndergrad = !bp.profile.undergrad_field?.trim();
  const missingDualGeo = !bp.profile.roots_country?.trim() && bp.profile.cities.length < 2;
  const missingPersonalFavorites = (bp.profile.personal_favorites?.length ?? 0) === 0;
  const missingResearchCalibration =
    !bp.profile.education_level || bp.profile.education_level === "other";
  const missingMacroLean = !bp.editorial.politics_vs_business;

  const missingCount = [
    missingEmployer,
    missingUndergrad,
    missingDualGeo,
    missingPersonalFavorites,
    missingResearchCalibration,
    missingMacroLean,
  ].filter(Boolean).length;

  return {
    score: 6 - missingCount,
    total: 6,
    missingEmployer,
    missingUndergrad,
    missingDualGeo,
    missingPersonalFavorites,
    missingResearchCalibration,
    missingMacroLean,
  };
}
