import type {
  AudioStyle,
  Blueprint,
  BlueprintCity,
  BlueprintCustomFeed,
  BlueprintEditorial,
  BlueprintPresentation,
  BlueprintProfile,
  BlueprintSection,
  CareerStage,
  CityRole,
  EcosystemAspect,
  EcosystemLens,
  EditorialMood,
  EditorialTone,
  EducationLevel,
  PoliticsBusinessBias,
  SectionEmphasis,
  ThemeMode,
} from "./types.js";

export const MAX_BLUEPRINT_BYTES = 48 * 1024;
export const MAX_REQUEST_BYTES = 64 * 1024;

const UNSAFE_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BASIC_EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,189}\.[a-z]{2,24}$/i;
const CTRL_OR_CRLF_RE = /[\x00-\x1f\x7f\r\n]/;
const SLUG_RE = /^[a-z0-9_]{1,40}$/;
const DOMAIN_RE = /^[a-z0-9_]{1,48}$/;
const TICKER_RE = /^[A-Z0-9^.=_-]{1,12}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const VALID_TONES = new Set<EditorialTone>([
  "economist_sharp",
  "blunt_bullets",
  "cozy_warm",
  "academic_rigorous",
]);
const VALID_THEMES = new Set<ThemeMode>(["broadsheet", "modern", "eink_bw"]);
const VALID_AUDIO = new Set<AudioStyle>([
  "executive_5m",
  "deep_dive_10m",
  "cozy_5m",
  "none",
]);
const VALID_EDUCATION = new Set<EducationLevel>([
  "phd",
  "md",
  "jd",
  "mba",
  "ms",
  "bs",
  "student",
  "other",
]);
const VALID_CAREER = new Set<CareerStage>([
  "student_new_grad",
  "early_career",
  "mid_career_specialist",
  "senior_leader",
  "research_academic",
]);
const VALID_CITY_ROLES = new Set<CityRole>(["current", "work", "roots", "travel"]);
const VALID_EMPHASIS = new Set<SectionEmphasis>(["less", "auto", "more"]);
const VALID_BIAS = new Set<PoliticsBusinessBias>([
  "politics_heavy",
  "balanced",
  "business_heavy",
]);
const VALID_MOODS = new Set<EditorialMood>([
  "auto",
  "sharp_brief",
  "deep_curious",
  "calm_reflective",
  "contrarian_bold",
]);

export function hasPrototypePollutionKeys(val: unknown): boolean {
  if (Array.isArray(val)) {
    return val.some((item) => hasPrototypePollutionKeys(item));
  }
  if (val && typeof val === "object") {
    for (const key of Object.getOwnPropertyNames(val)) {
      if (UNSAFE_PROTO_KEYS.has(key)) return true;
      if (hasPrototypePollutionKeys((val as Record<string, unknown>)[key])) {
        return true;
      }
    }
  }
  return false;
}

export function safeHttpUrl(raw?: unknown): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || CTRL_OR_CRLF_RE.test(trimmed)) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {
    return "";
  }
  return "";
}

export function isSafePublicFeedUrl(raw?: unknown): boolean {
  const safe = safeHttpUrl(raw);
  if (!safe) return false;
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host.startsWith("127.") ||
      host.startsWith("10.") ||
      host.startsWith("169.254.") ||
      host.startsWith("192.168.") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80:")
    ) {
      return false;
    }
    const m172 = host.match(/^172\.(\d{1,3})\./);
    if (m172) {
      const second = Number(m172[1]);
      if (second >= 16 && second <= 31) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function validateKindleEmail(raw: unknown): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  if (typeof raw !== "string") {
    return { valid: false, normalized: "", error: "kindle_email must be a string" };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 254 || CTRL_OR_CRLF_RE.test(trimmed)) {
    return { valid: false, normalized: "", error: "Invalid kindle_email format" };
  }
  const lower = trimmed.toLowerCase();
  if (!BASIC_EMAIL_RE.test(lower) || lower.includes("..")) {
    return { valid: false, normalized: "", error: "Invalid kindle_email RFC format" };
  }
  if (!lower.endsWith("@kindle.com") && !lower.endsWith("@free.kindle.com")) {
    return {
      valid: false,
      normalized: "",
      error: "kindle_email must end with @kindle.com or @free.kindle.com",
    };
  }
  return { valid: true, normalized: lower };
}

export function validateOwnerEmail(raw: unknown): {
  valid: boolean;
  normalized: string | null;
  error?: string;
} {
  if (raw === undefined || raw === null || raw === "") {
    return { valid: true, normalized: null };
  }
  if (typeof raw !== "string") {
    return { valid: false, normalized: null, error: "owner_email must be a string" };
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return { valid: true, normalized: null };
  if (
    trimmed.length > 254 ||
    CTRL_OR_CRLF_RE.test(trimmed) ||
    !BASIC_EMAIL_RE.test(trimmed) ||
    trimmed.includes("..")
  ) {
    return { valid: false, normalized: null, error: "Invalid owner_email format" };
  }
  return { valid: true, normalized: trimmed };
}

export function validateTimezone(raw: unknown): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  if (typeof raw !== "string") {
    return { valid: false, normalized: "", error: "timezone must be a valid IANA string" };
  }
  const tz = raw.trim();
  if (!tz || tz.length > 64 || CTRL_OR_CRLF_RE.test(tz)) {
    return { valid: false, normalized: "", error: "Invalid timezone string" };
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return { valid: true, normalized: tz };
  } catch {
    return { valid: false, normalized: "", error: `Unknown IANA timezone: ${tz}` };
  }
}

export function validateDeliveryHour(raw: unknown): {
  valid: boolean;
  hour: number;
  error?: string;
} {
  const num = typeof raw === "number" ? raw : Number.NaN;
  if (!Number.isInteger(num) || num < 0 || num > 23) {
    return {
      valid: false,
      hour: 7,
      error: "delivery_hour must be an integer between 0 and 23",
    };
  }
  return { valid: true, hour: num };
}

function cleanText(raw: unknown, maxLen: number, fallback = ""): string {
  const s = String(raw ?? "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return fallback;
  return s.slice(0, maxLen);
}

function cleanStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= maxItems) break;
    if (typeof item !== "string") continue;
    const c = cleanText(item, maxLen);
    if (!c) continue;
    const key = c.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

function cleanDateOrNull(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return null;
  if (typeof raw === "string" && ISO_DATE_RE.test(raw.trim())) {
    return raw.trim();
  }
  return null;
}

function sanitizeCities(raw: unknown): BlueprintCity[] {
  if (!Array.isArray(raw)) return [];
  const out: BlueprintCity[] = [];
  for (const c of raw) {
    if (out.length >= 5) break;
    if (!c || typeof c !== "object") continue;
    const obj = c as Record<string, unknown>;
    const name = cleanText(obj.name, 80);
    const lat = Number(obj.lat);
    const lon = Number(obj.lon);
    if (
      !name ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      continue;
    }
    const city: BlueprintCity = { name, lat, lon };
    const exp = cleanDateOrNull(obj.expires_at);
    if (exp !== undefined) city.expires_at = exp;
    if (typeof obj.role === "string" && VALID_CITY_ROLES.has(obj.role as CityRole)) {
      city.role = obj.role as CityRole;
    }
    out.push(city);
  }
  return out;
}

function sanitizeLenses(raw: unknown): EcosystemLens[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: EcosystemLens[] = [];
  for (const l of raw) {
    if (out.length >= 6) break;
    if (!l || typeof l !== "object") continue;
    const obj = l as Record<string, unknown>;
    const id = cleanText(obj.id, 48);
    const anchor = cleanText(obj.anchor, 60);
    const domain = cleanText(obj.domain, 48).toLowerCase();
    const title = cleanText(obj.title, 80);
    const rawFocus = Number(obj.focus);
    const focus: 1 | 2 | 3 = rawFocus === 1 ? 1 : rawFocus === 3 ? 3 : 2;
    if (!id || !anchor || !DOMAIN_RE.test(domain) || !title) continue;
    if (!Array.isArray(obj.aspects)) continue;
    const aspects: EcosystemAspect[] = [];
    for (const a of obj.aspects) {
      if (aspects.length >= 6) break;
      if (!a || typeof a !== "object") continue;
      const ao = a as Record<string, unknown>;
      const aid = cleanText(ao.id, 40);
      const label = cleanText(ao.label, 60);
      if (!aid || !label) continue;
      const keywords = cleanStringList(ao.keywords, 16, 50);
      const extraDomains = Array.isArray(ao.extra_domains)
        ? ao.extra_domains
            .filter((d): d is string => typeof d === "string" && DOMAIN_RE.test(d.trim().toLowerCase()))
            .map((d) => d.trim().toLowerCase())
            .slice(0, 4)
        : undefined;
      aspects.push({
        id: aid,
        label,
        enabled: Boolean(ao.enabled),
        keywords,
        ...(typeof ao.boost_papers === "boolean" ? { boost_papers: ao.boost_papers } : {}),
        ...(extraDomains && extraDomains.length > 0 ? { extra_domains: extraDomains } : {}),
      });
    }
    if (aspects.length === 0) continue;
    out.push({ id, anchor, domain, title, focus, aspects });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeSections(raw: unknown): BlueprintSection[] {
  if (!Array.isArray(raw)) return [];
  const out: BlueprintSection[] = [];
  const seenSlugs = new Set<string>();
  for (const s of raw) {
    if (out.length >= 12) break;
    if (!s || typeof s !== "object") continue;
    const obj = s as Record<string, unknown>;
    const rawSlug = cleanText(obj.slug, 40)
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "");
    const title = cleanText(obj.title, 60);
    if (!rawSlug || !SLUG_RE.test(rawSlug) || seenSlugs.has(rawSlug) || !title) {
      continue;
    }
    const domains = Array.isArray(obj.source_domains)
      ? Array.from(
          new Set(
            obj.source_domains
              .filter((d): d is string => typeof d === "string")
              .map((d) => d.trim().toLowerCase())
              .filter((d) => DOMAIN_RE.test(d))
          )
        ).slice(0, 10)
      : [];
    if (domains.length === 0) continue;

    seenSlugs.add(rawSlug);
    const rawStories = Math.round(Number(obj.stories));
    const stories = Number.isFinite(rawStories)
      ? Math.max(3, Math.min(18, rawStories))
      : 6;

    const customFeeds: BlueprintCustomFeed[] = [];
    if (Array.isArray(obj.custom_feeds)) {
      for (const cf of obj.custom_feeds) {
        if (customFeeds.length >= 5) break;
        if (!cf || typeof cf !== "object") continue;
        const cfo = cf as Record<string, unknown>;
        const fname = cleanText(cfo.name, 60);
        const furl = safeHttpUrl(cfo.url);
        if (fname && furl && isSafePublicFeedUrl(furl)) {
          customFeeds.push({ name: fname, url: furl });
        }
      }
    }

    const sec: BlueprintSection = {
      slug: rawSlug,
      title,
      source_domains: domains,
      stories,
      include_podcasts: Boolean(obj.include_podcasts),
      outside_bubble_slot: true,
    };
    if (
      typeof obj.emphasis === "string" &&
      VALID_EMPHASIS.has(obj.emphasis as SectionEmphasis)
    ) {
      sec.emphasis = obj.emphasis as SectionEmphasis;
    }
    const exp = cleanDateOrNull(obj.expires_at);
    if (exp !== undefined) sec.expires_at = exp;
    if (customFeeds.length > 0) sec.custom_feeds = customFeeds;
    out.push(sec);
  }
  return out;
}

export function sanitizeBlueprint(raw: unknown): {
  valid: boolean;
  blueprint?: Blueprint;
  error?: string;
  statusCode?: number;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "blueprint must be a JSON object", statusCode: 400 };
  }
  if (hasPrototypePollutionKeys(raw)) {
    return {
      valid: false,
      error: "blueprint rejected: unsafe prototype key",
      statusCode: 400,
    };
  }

  let serializedSize = 0;
  try {
    serializedSize = new TextEncoder().encode(JSON.stringify(raw)).byteLength;
  } catch {
    return { valid: false, error: "blueprint is not serializable JSON", statusCode: 400 };
  }
  if (serializedSize > MAX_BLUEPRINT_BYTES) {
    return {
      valid: false,
      error: `blueprint exceeds ${MAX_BLUEPRINT_BYTES} byte limit`,
      statusCode: 413,
    };
  }

  const root = raw as Record<string, unknown>;
  const rawProfile =
    root.profile && typeof root.profile === "object" && !Array.isArray(root.profile)
      ? (root.profile as Record<string, unknown>)
      : null;
  const rawEditorial =
    root.editorial && typeof root.editorial === "object" && !Array.isArray(root.editorial)
      ? (root.editorial as Record<string, unknown>)
      : {};
  const rawPresentation =
    root.presentation &&
    typeof root.presentation === "object" &&
    !Array.isArray(root.presentation)
      ? (root.presentation as Record<string, unknown>)
      : {};

  if (!rawProfile) {
    return { valid: false, error: "blueprint.profile is required", statusCode: 400 };
  }

  const sections = sanitizeSections(root.sections);
  if (sections.length === 0) {
    return {
      valid: false,
      error: "blueprint.sections must include at least one valid section",
      statusCode: 400,
    };
  }

  const watchlist = Array.isArray(rawProfile.watchlist)
    ? Array.from(
        new Set(
          rawProfile.watchlist
            .filter((t): t is string => typeof t === "string")
            .map((t) => t.trim().toUpperCase())
            .filter((t) => TICKER_RE.test(t))
        )
      ).slice(0, 15)
    : [];

  const profile: BlueprintProfile = {
    name: cleanText(rawProfile.name, 60, "Reader"),
    role: cleanText(rawProfile.role, 100, "Reader"),
    field: cleanText(rawProfile.field, 100, "General Interest"),
    watchlist,
    cities: sanitizeCities(rawProfile.cities),
    growth_goals: cleanStringList(rawProfile.growth_goals, 10, 120),
    outside_bubble_locked: true,
  };

  const almaMater = cleanStringList(rawProfile.alma_mater, 5, 80);
  if (almaMater.length > 0) profile.alma_mater = almaMater;
  const pastInst = cleanStringList(rawProfile.past_institutions, 8, 80);
  if (pastInst.length > 0) profile.past_institutions = pastInst;
  if (
    typeof rawProfile.education_level === "string" &&
    VALID_EDUCATION.has(rawProfile.education_level as EducationLevel)
  ) {
    profile.education_level = rawProfile.education_level as EducationLevel;
  }
  if (typeof rawProfile.research_depth === "number" && Number.isFinite(rawProfile.research_depth)) {
    profile.research_depth = Math.max(0, Math.min(100, Math.round(rawProfile.research_depth)));
  }
  const rootsCountry = cleanText(rawProfile.roots_country, 60);
  if (rootsCountry) profile.roots_country = rootsCountry;
  const currentEmployer = cleanText(rawProfile.current_employer, 80);
  if (currentEmployer) profile.current_employer = currentEmployer;
  if (
    typeof rawProfile.current_tenure_years === "number" &&
    Number.isFinite(rawProfile.current_tenure_years)
  ) {
    profile.current_tenure_years = Math.max(0, Math.min(60, rawProfile.current_tenure_years));
  }
  if (
    typeof rawProfile.graduation_year === "number" &&
    Number.isInteger(rawProfile.graduation_year) &&
    rawProfile.graduation_year >= 1950 &&
    rawProfile.graduation_year <= 2035
  ) {
    profile.graduation_year = rawProfile.graduation_year;
  }
  if (
    typeof rawProfile.career_stage === "string" &&
    VALID_CAREER.has(rawProfile.career_stage as CareerStage)
  ) {
    profile.career_stage = rawProfile.career_stage as CareerStage;
  }

  const tone: EditorialTone =
    typeof rawEditorial.tone === "string" && VALID_TONES.has(rawEditorial.tone as EditorialTone)
      ? (rawEditorial.tone as EditorialTone)
      : "economist_sharp";
  const weekdayWords = Number(rawEditorial.weekday_brief_words);
  const weekendWords = Number(rawEditorial.weekend_brief_words);
  const ratio = Number(rawEditorial.news_vs_growth_ratio);

  const editorial: BlueprintEditorial = {
    tone,
    weekday_brief_words: Number.isFinite(weekdayWords)
      ? Math.max(80, Math.min(300, Math.round(weekdayWords)))
      : 160,
    weekend_brief_words: Number.isFinite(weekendWords)
      ? Math.max(120, Math.min(400, Math.round(weekendWords)))
      : 240,
    news_vs_growth_ratio: Number.isFinite(ratio)
      ? Math.max(0.3, Math.min(0.9, ratio))
      : 0.7,
    boost_entities: cleanStringList(rawEditorial.boost_entities, 25, 60),
    mute_entities: cleanStringList(rawEditorial.mute_entities, 25, 60),
    mute_sources: cleanStringList(rawEditorial.mute_sources, 25, 80),
  };

  const lenses = sanitizeLenses(rawEditorial.ecosystem_lenses);
  if (lenses) editorial.ecosystem_lenses = lenses;
  if (
    typeof rawEditorial.politics_vs_business === "string" &&
    VALID_BIAS.has(rawEditorial.politics_vs_business as PoliticsBusinessBias)
  ) {
    editorial.politics_vs_business = rawEditorial.politics_vs_business as PoliticsBusinessBias;
  }
  const favPods = cleanStringList(rawEditorial.favorite_podcasts, 15, 80);
  if (favPods.length > 0) editorial.favorite_podcasts = favPods;
  const mutedPods = cleanStringList(rawEditorial.muted_podcasts, 15, 80);
  if (mutedPods.length > 0) editorial.muted_podcasts = mutedPods;
  const trackedVoices = cleanStringList(rawEditorial.tracked_voices, 20, 80);
  if (trackedVoices.length > 0) editorial.tracked_voices = trackedVoices;
  if (typeof rawEditorial.mood === "string" && VALID_MOODS.has(rawEditorial.mood as EditorialMood)) {
    editorial.mood = rawEditorial.mood as EditorialMood;
  }
  const editorNote = cleanText(rawEditorial.editor_note, 240);
  if (editorNote) editorial.editor_note = editorNote;

  const presentation: BlueprintPresentation = {
    theme:
      typeof rawPresentation.theme === "string" &&
      VALID_THEMES.has(rawPresentation.theme as ThemeMode)
        ? (rawPresentation.theme as ThemeMode)
        : "broadsheet",
    audio_style:
      typeof rawPresentation.audio_style === "string" &&
      VALID_AUDIO.has(rawPresentation.audio_style as AudioStyle)
        ? (rawPresentation.audio_style as AudioStyle)
        : "executive_5m",
  };

  const sanitized: Blueprint = {
    version: "1.0",
    profile,
    sections,
    editorial,
    presentation,
  };

  return { valid: true, blueprint: sanitized };
}

export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (ba[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

export function generateRandomHex(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function generateSixDigitCode(): string {
  // Unbiased 100000..999999 numeric code using Web Crypto
  const buf = new Uint32Array(1);
  const range = 900_000;
  const limit = Math.floor(0x1_0000_0000 / range) * range;
  let val = 0;
  do {
    crypto.getRandomValues(buf);
    val = buf[0];
  } while (val >= limit);
  return String(100_000 + (val % range));
}
