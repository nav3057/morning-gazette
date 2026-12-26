import type {
  Blueprint,
  BlueprintSection,
  CorroboratingSource,
  DailyPool,
  Edition,
  EditionArticle,
  EditionSection,
  PodcastBrief,
  PoolAiBrief,
  PoolItem,
  PoolPodcastItem,
  StockQuote,
  WeatherData,
} from "./types.js";

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "from", "this", "into", "over", "after",
  "under", "about", "what", "when", "where", "which", "will", "have", "has",
  "been", "were", "their", "they", "them", "more", "than", "also", "just",
  "says", "said", "new", "how", "why", "who", "are", "was", "not", "but",
]);

const SPONSOR_AD_RE =
  /\b(sponsor|sponsored|promo code|use code|give directly|givedirectly|direct cash|mosquito net|betterhelp|athletic greens|ag1|squarespace|nordvpn|shopify|subscribe to our|this episode is brought to you)\b/i;

const WMO_CONDITIONS: Record<number, string> = {
  0: "Clear",
  1: "Mostly Clear",
  2: "Partly Cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Rime Fog",
  51: "Light Drizzle",
  53: "Drizzle",
  55: "Dense Drizzle",
  61: "Light Rain",
  63: "Rain",
  65: "Heavy Rain",
  71: "Light Snow",
  73: "Snow",
  75: "Heavy Snow",
  80: "Rain Showers",
  81: "Showers",
  82: "Heavy Showers",
  95: "Thunderstorm",
};

interface CandidateItem {
  cand_id: string;
  title: string;
  source: string;
  url: string;
  domain: string;
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  full_text_allowed: boolean;
  is_wire_only: boolean;
  content_type: "article" | "paper" | "podcast_brief";
  published_at: string;
  snippet: string;
  corroborating_sources: CorroboratingSource[];
  editorial_score: number;
  outside_bubble_score: number;
  is_outside_bubble: boolean;
  why_selected: string;
  podcast_brief: PodcastBrief | null;
  is_peer_reviewed_journal?: boolean;
  ai_brief?: PoolAiBrief;
  podcast_id?: string;
  podcast_domains?: string[];
  matched_lens_title?: string;
  matched_boost_entity?: string;
}

export function getLocalDateAndHour(
  now: Date,
  timeZone: string
): { localDate: string; localHour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const localDate = `${map.year}-${map.month}-${map.day}`;
  const rawHour = Number(map.hour);
  const localHour = Number.isFinite(rawHour) ? rawHour % 24 : 0;
  return { localDate, localHour };
}

export function formatEditionDateDisplay(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}

export function clipWords(text: string, maxWords: number): string {
  const words = (text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  return words.slice(0, maxWords).join(" ").replace(/[,;:-]+$/, "") + "...";
}

function cleanPaperTeX(text: string): string {
  if (!text || !text.includes("$")) return text;
  return text
    .replace(/\\text\{([^}]*)\}/g, "$1")
    .replace(/\\mathrm\{([^}]*)\}/g, "$1")
    .replace(/\^\{\\circ\}|\^\\circ|\\circ/g, " deg")
    .replace(/[_^]\{([^}]*)\}/g, "$1")
    .replace(/_([0-9a-zA-Z])\b/g, "$1")
    .replace(/\\(?:alpha|beta|gamma|delta|lambda|mu|sigma|omega|pi|theta|phi)/gi, (m) =>
      m.slice(1)
    )
    .replace(/\$([^$]{1,80})\$/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strict word-boundary matcher for short acronyms (EMA, ALD, CVD, GAA, FDA, EPA, IRA)
 * matching Layer 2's keywordMatchesBounded invariant.
 */
export function keywordMatchesBounded(hayLower: string, kwRaw: string): boolean {
  const kw = kwRaw.trim().toLowerCase();
  if (kw.length < 2) return false;
  if (kw.includes(" ") || kw.includes("-") || kw.length >= 6) {
    return hayLower.includes(kw);
  }
  const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(hayLower);
}

export function isSamePublisherFamily(a: string, b: string): boolean {
  const na = (a || "").trim().toLowerCase();
  const nb = (b || "").trim().toLowerCase();
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.startsWith("arxiv") && nb.startsWith("arxiv")) return true;
  if (na.startsWith("pubmed") && nb.startsWith("pubmed")) return true;
  if (na.startsWith("biorxiv") && nb.startsWith("biorxiv")) return true;
  return false;
}

function titleTokens(title: string): Set<string> {
  const matches = (title || "").toLowerCase().match(/[a-z0-9]{3,}/g) || [];
  const out = new Set<string>();
  for (const w of matches) {
    if (!STOPWORDS.has(w) && !/^\d+$/.test(w)) {
      out.add(w);
    }
  }
  return out;
}

function isSameEvent(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  let shared = 0;
  for (const t of a) {
    if (b.has(t)) shared += 1;
  }
  if (shared >= 3) return true;
  const unionSize = a.size + b.size - shared;
  return unionSize > 0 && shared / unionSize >= 0.36 && shared >= 2;
}

function ageHoursFromIso(iso: string, refTimeMs: number): number {
  if (!iso) return 24;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 24;
  return Math.max(0, Math.min(240, (refTimeMs - ts) / 3_600_000));
}

function cleanTranscriptExcerpt(raw: string): string {
  return (raw || "")
    .replace(/\.\.\.\s*\[(?:MIDDLE|LATER)\s+SEGMENT\]\s*\.\.\./gi, " ")
    .replace(/\[\d{1,2}:\d{2}(?::\d{2})?\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractCleanSentences(text: string): string[] {
  return cleanTranscriptExcerpt(text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length >= 38 &&
        /^[A-Z"\u201c]/.test(s) &&
        !SPONSOR_AD_RE.test(s) &&
        !/^[-\u2013\u2014]/.test(s)
    );
}

function podcastToCandidate(pod: PoolPodcastItem, idx: number): CandidateItem {
  const rawExcerpt = (pod.transcript_excerpt || "").trim();
  const sentences = extractCleanSentences(rawExcerpt);
  const ai = pod.ai_takeaways;

  const aiTakeaways = Array.isArray(ai?.takeaways)
    ? ai.takeaways.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
    : [];

  const fallbackTakeaways = sentences.slice(0, 3).map((s) => clipWords(s, 36));
  const takeaways =
    aiTakeaways.length > 0
      ? aiTakeaways
      : fallbackTakeaways.length > 0
        ? fallbackTakeaways
        : [`New episode on ${pod.podcast_name}: ${pod.title}. Open the episode link below for full discussion.`];

  const detectedGuest = (ai?.guest || pod.guest || "").trim();
  const credibility =
    (ai?.credibility || "").trim() ||
    (detectedGuest
      ? `${detectedGuest} on ${pod.podcast_name}`
      : `${pod.podcast_name} (${pod.transcript_source.replace(/_/g, " ")})`);
  const quote =
    (ai?.verbatim_quote || "").trim() ||
    (sentences[3] ? clipWords(sentences[3], 30) : takeaways[0]);

  const jumpUrl = pod.youtube_video_id
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(pod.youtube_video_id)}`
    : pod.url;

  const brief: PodcastBrief = {
    episode_title: pod.title,
    podcast_name: pod.podcast_name,
    guest: detectedGuest || pod.podcast_name,
    credibility,
    takeaways,
    verbatim_quote: quote,
    timestamp_label: pod.youtube_video_id ? "Watch Episode on YouTube" : "Open Full Episode",
    jump_url: jumpUrl,
    box_headline: clipWords(pod.title, 10),
    short_hook: clipWords(takeaways[0] || pod.title, 22),
  };

  return {
    cand_id: `pod_${idx}_${pod.id}`,
    title: pod.title,
    source: pod.podcast_name,
    url: pod.url,
    domain: pod.domains[0] || "tech_ai",
    tier: pod.tier,
    full_text_allowed: true,
    is_wire_only: false,
    content_type: "podcast_brief",
    published_at: pod.published_at,
    snippet: clipWords(rawExcerpt || pod.title, 220),
    corroborating_sources: [],
    editorial_score: 0,
    outside_bubble_score: 0.35,
    is_outside_bubble: false,
    why_selected: "",
    podcast_brief: brief,
    podcast_id: pod.podcast_id,
    podcast_domains: pod.domains,
  };
}

function poolItemToCandidate(item: PoolItem, idx: number): CandidateItem {
  const rawCorrob = item.corroborating_sources || [];
  const corrob = rawCorrob.filter((c) => !isSamePublisherFamily(c.source, item.source));
  const isWireOnly =
    item.content_type === "article" && !item.full_text_allowed && corrob.length === 0;
  const cleanTitle = item.content_type === "paper" ? cleanPaperTeX(item.title) : item.title;
  const cleanSnippet = item.content_type === "paper" ? cleanPaperTeX(item.snippet) : item.snippet;

  return {
    cand_id: `art_${idx}_${item.id}`,
    title: cleanTitle,
    source: item.source,
    url: item.url,
    domain: item.domain,
    tier: item.tier,
    full_text_allowed: item.full_text_allowed,
    is_wire_only: isWireOnly,
    content_type: item.content_type,
    published_at: item.published_at,
    snippet: cleanSnippet,
    corroborating_sources: corrob,
    editorial_score: 0,
    outside_bubble_score: 0,
    is_outside_bubble: false,
    why_selected: "",
    podcast_brief: null,
    is_peer_reviewed_journal: item.is_peer_reviewed_journal,
    // STRICT PAYWALL WIRE RULE: never attach or consume ai_brief on wire-only paywalled items!
    ai_brief: !isWireOnly && item.ai_brief ? item.ai_brief : undefined,
  };
}

function computeSectionLimit(sec: BlueprintSection): number {
  const base = Math.max(3, Math.min(18, sec.stories || 6));
  if (sec.emphasis === "less") return Math.max(3, Math.round(base * 0.7));
  if (sec.emphasis === "more") return Math.min(18, Math.round(base * 1.3));
  return base;
}

function scoreCandidate(
  cand: CandidateItem,
  blueprint: Blueprint,
  refTimeMs: number
): void {
  const hayLower = `${cand.title} ${cand.snippet} ${cand.source}`.toLowerCase();

  let score = 1.0;
  if (cand.tier === "tier_1_primary") score += 2.2;
  else if (cand.tier === "tier_2_trade") score += 1.3;
  else score += 0.6;

  // Corroboration & full text bonus
  if (cand.corroborating_sources.length > 0) {
    score += Math.min(2.6, cand.corroborating_sources.length * 0.9);
  }
  if (cand.full_text_allowed) score += 0.6;
  if (cand.ai_brief && !cand.is_wire_only) score += 0.45;
  if (cand.is_peer_reviewed_journal) score += 0.5;

  // Recency decay (48h half-life)
  const ageHrs = ageHoursFromIso(cand.published_at, refTimeMs);
  score += Math.max(0, 2.0 * Math.exp(-ageHrs / 48));

  // Research depth / academic paper affinity
  const researchDepth = blueprint.profile.research_depth ?? 50;
  if (cand.content_type === "paper") {
    score += ((researchDepth - 45) / 55) * 1.4;
  }

  // Boost entities & profile anchors
  let personalMatch = false;
  const boostList = [
    ...(blueprint.editorial.boost_entities || []),
    ...(blueprint.profile.watchlist || []),
    ...(blueprint.profile.alma_mater || []),
    ...(blueprint.profile.past_institutions || []),
    ...(blueprint.profile.current_employer ? [blueprint.profile.current_employer] : []),
  ];
  for (const ent of boostList) {
    if (keywordMatchesBounded(hayLower, ent)) {
      score += 1.8;
      personalMatch = true;
      if (!cand.matched_boost_entity) cand.matched_boost_entity = ent;
      break;
    }
  }

  // Domain-scoped, word-boundary Ecosystem Lenses
  for (const lens of blueprint.editorial.ecosystem_lenses || []) {
    const focusMult = lens.focus === 3 ? 1.5 : lens.focus === 1 ? 0.65 : 1.0;
    for (const aspect of lens.aspects || []) {
      if (!aspect.enabled) continue;
      const allowedDomains = new Set<string>([lens.domain, ...(aspect.extra_domains || [])]);
      if (!allowedDomains.has(cand.domain)) continue;
      let matched = false;
      for (const kw of aspect.keywords || []) {
        if (keywordMatchesBounded(hayLower, kw)) {
          matched = true;
          break;
        }
      }
      if (matched) {
        score += 1.9 * focusMult;
        if (aspect.boost_papers && cand.content_type === "paper") {
          score += 0.9 * focusMult;
        }
        personalMatch = true;
        if (!cand.matched_lens_title) cand.matched_lens_title = lens.title;
        break;
      }
    }
  }

  // Favorite podcasts boost
  if (cand.content_type === "podcast_brief") {
    const favs = (blueprint.editorial.favorite_podcasts || []).map((s) => s.toLowerCase());
    if (
      favs.some(
        (f) =>
          cand.source.toLowerCase().includes(f) ||
          (cand.podcast_id && cand.podcast_id.toLowerCase() === f)
      )
    ) {
      score += 2.0;
      personalMatch = true;
    }
  }

  // Outside-your-bubble score prefers high-quality stories NOT already narrowly boosted
  let outsideScore = 0.5;
  if (cand.tier === "tier_1_primary") outsideScore += 1.4;
  if (cand.corroborating_sources.length > 0) outsideScore += 1.0;
  if (!personalMatch) outsideScore += 1.3;
  if (cand.full_text_allowed) outsideScore += 0.4;
  if (cand.content_type === "podcast_brief") outsideScore -= 0.8;

  cand.editorial_score = score;
  cand.outside_bubble_score = outsideScore;
}

function buildWhySelected(cand: CandidateItem, isOutsideBubble: boolean): string {
  if (isOutsideBubble) {
    return `Outside Your Bubble pick from ${cand.source} to broaden perspective beyond core focus areas.`;
  }
  if (cand.content_type === "podcast_brief") {
    return `Curated podcast brief from ${cand.source} matching this section's domain.`;
  }
  if (cand.matched_lens_title) {
    return `Matches your "${cand.matched_lens_title}" lens (${cand.source}).`;
  }
  if (cand.matched_boost_entity) {
    return `Tracks your focus topic "${cand.matched_boost_entity}" (${cand.source}).`;
  }
  if (cand.corroborating_sources.length > 0) {
    return `Corroborated across ${cand.corroborating_sources.length + 1} reputable sources led by ${cand.source}.`;
  }
  if (cand.content_type === "paper") {
    return `Primary research dispatch from ${cand.source}.`;
  }
  return `High-signal ${cand.tier.replace(/_/g, " ")} reporting from ${cand.source}.`;
}

function candidateToEditionArticle(cand: CandidateItem, index: number): EditionArticle {
  let boxHeadline = clipWords(cand.title, 10);
  let shortHook = clipWords(cand.snippet || cand.title, 22);
  let summaryParagraphs: string[];
  let whyItMatters: string | undefined;
  let aiEnriched = false;

  if (cand.content_type === "podcast_brief" && cand.podcast_brief) {
    boxHeadline = cand.podcast_brief.box_headline || boxHeadline;
    shortHook = cand.podcast_brief.short_hook || shortHook;
    summaryParagraphs = [
      `Guest & Context: ${cand.podcast_brief.credibility}`,
      ...cand.podcast_brief.takeaways,
      `"${cand.podcast_brief.verbatim_quote}"`,
    ];
  } else if (cand.is_wire_only) {
    // STRICT PAYWALL WIRE RULE: concise wire note only, never AI-fabricated body
    const wireNote = clipWords(
      cand.snippet ||
        `${cand.source} reports on ${cand.title}. Open the original publisher link below for full paywalled coverage.`,
      38
    );
    summaryParagraphs = [wireNote];
  } else if (
    cand.ai_brief &&
    Array.isArray(cand.ai_brief.paragraphs) &&
    cand.ai_brief.paragraphs.length > 0
  ) {
    // Consume pre-enriched daily_pool.json ai_brief on open-access / corroborated items
    const ai = cand.ai_brief;
    if (ai.headline && ai.headline.trim()) {
      boxHeadline = clipWords(ai.headline.trim(), 12);
    }
    if (ai.hook && ai.hook.trim()) {
      shortHook = clipWords(ai.hook.trim(), 26);
    }
    summaryParagraphs = ai.paragraphs
      .map((p) => String(p).trim())
      .filter(Boolean)
      .slice(0, 4);
    if (ai.why_it_matters && ai.why_it_matters.trim()) {
      whyItMatters = ai.why_it_matters.trim();
    }
    aiEnriched = true;
  } else {
    const cleanSnip = (cand.snippet || "").trim();
    const sents = cleanSnip
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 15);
    if (sents.length >= 3) {
      const splitAt = Math.ceil(sents.length / 2);
      summaryParagraphs = [
        sents.slice(0, splitAt).join(" "),
        sents.slice(splitAt).join(" "),
      ];
      shortHook = clipWords(sents[0], 22);
    } else if (cleanSnip) {
      summaryParagraphs = [clipWords(cleanSnip, 160)];
      shortHook = clipWords(cleanSnip, 22);
    } else {
      summaryParagraphs = [
        `Full text is available directly at ${cand.source}. Open the original article below for complete reporting.`,
      ];
      shortHook = clipWords(`Latest dispatch from ${cand.source}.`, 22);
    }

    if (cand.corroborating_sources.length > 0) {
      const angles = cand.corroborating_sources.slice(0, 4).map((c) => {
        const cleanTitle = (c.title || "").replace(/[.!?]+$/, "").trim();
        const extra = c.summary ? ` - ${clipWords(c.summary, 24)}` : "";
        return `${c.source} reports "${cleanTitle}"${extra}.`;
      });
      summaryParagraphs.push(
        `Corroborated across ${cand.corroborating_sources.length + 1} outlets: ${angles.join(" ")}`
      );
    }
  }

  const wordCount = summaryParagraphs.reduce(
    (sum, p) => sum + p.split(/\s+/).filter(Boolean).length,
    0
  );

  return {
    index,
    uid: cand.cand_id,
    title: cand.title,
    box_headline: boxHeadline,
    source: cand.source,
    domain: cand.domain,
    url: cand.url,
    short_hook: shortHook,
    summary_paragraphs: summaryParagraphs,
    ...(whyItMatters ? { why_it_matters: whyItMatters } : {}),
    word_count: wordCount,
    corroborating_sources: cand.corroborating_sources,
    tier: cand.tier,
    full_text_allowed: cand.full_text_allowed,
    is_wire_only: cand.is_wire_only,
    content_type: cand.content_type,
    published_at: cand.published_at,
    why_selected: cand.why_selected || buildWhySelected(cand, cand.is_outside_bubble),
    is_outside_bubble: cand.is_outside_bubble,
    podcast_brief: cand.podcast_brief,
    is_peer_reviewed_journal: cand.is_peer_reviewed_journal,
    ...(aiEnriched ? { ai_enriched: true } : {}),
  };
}

export async function fetchOpenMeteoWeather(
  lat: number,
  lon: number,
  locationName: string,
  fetchImpl: typeof fetch = fetch
): Promise<WeatherData | null> {
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(String(lat))}` +
      `&longitude=${encodeURIComponent(String(lon))}` +
      `&current=temperature_2m,apparent_temperature,weather_code` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code` +
      `&temperature_unit=fahrenheit&timezone=auto&forecast_days=2`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const resp = await fetchImpl(url, { signal: controller.signal });
      if (!resp.ok) return null;
      const data = (await resp.json()) as {
        current?: {
          temperature_2m?: number;
          apparent_temperature?: number;
          weather_code?: number;
        };
        daily?: {
          temperature_2m_max?: number[];
          temperature_2m_min?: number[];
          precipitation_probability_max?: number[];
          weather_code?: number[];
        };
      };
      const cur = data.current;
      const daily = data.daily;
      if (!cur || typeof cur.temperature_2m !== "number") return null;
      const wcode = cur.weather_code ?? daily?.weather_code?.[0] ?? 0;
      return {
        location: locationName,
        unit_symbol: "F",
        current_temp: Math.round(cur.temperature_2m),
        feels_like: Math.round(cur.apparent_temperature ?? cur.temperature_2m),
        high: Math.round(daily?.temperature_2m_max?.[0] ?? cur.temperature_2m),
        low: Math.round(daily?.temperature_2m_min?.[0] ?? cur.temperature_2m),
        condition: WMO_CONDITIONS[wcode] || "Mixed Skies",
        precip_pct: Math.round(daily?.precipitation_probability_max?.[0] ?? 0),
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export interface CompileEditionOptions {
  editionDate?: string;
  fetchWeather?: boolean;
  weatherFetcher?: (lat: number, lon: number, name: string) => Promise<WeatherData | null>;
  fetchImpl?: typeof fetch;
  now?: Date;
}

export async function compileEditionFromPool(
  pool: DailyPool,
  blueprint: Blueprint,
  options: CompileEditionOptions = {}
): Promise<Edition> {
  const now = options.now ?? new Date();
  const editionDate = options.editionDate || pool.date || now.toISOString().slice(0, 10);
  const refTimeMs = now.getTime();

  const mutedSources = new Set(
    (blueprint.editorial.mute_sources || []).map((s) => s.trim().toLowerCase()).filter(Boolean)
  );
  const mutedEntities = (blueprint.editorial.mute_entities || [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const mutedPodcasts = new Set(
    (blueprint.editorial.muted_podcasts || []).map((s) => s.trim().toLowerCase()).filter(Boolean)
  );

  const isMuted = (cand: CandidateItem): boolean => {
    const srcLow = cand.source.toLowerCase();
    for (const ms of mutedSources) {
      if (srcLow.includes(ms)) return true;
    }
    if (cand.content_type === "podcast_brief") {
      for (const mp of mutedPodcasts) {
        if (srcLow.includes(mp) || (cand.podcast_id && cand.podcast_id.toLowerCase() === mp)) {
          return true;
        }
      }
    }
    if (mutedEntities.length > 0) {
      const hay = `${cand.title} ${cand.snippet}`.toLowerCase();
      for (const me of mutedEntities) {
        if (keywordMatchesBounded(hay, me)) return true;
      }
    }
    return false;
  };

  // Convert pool items + podcasts into candidates and score them once
  const articleCandidates: CandidateItem[] = (pool.items || [])
    .map((item, idx) => poolItemToCandidate(item, idx))
    .filter((c) => !isMuted(c));
  const podcastCandidates: CandidateItem[] = (pool.podcasts || [])
    .map((pod, idx) => podcastToCandidate(pod, idx))
    .filter((c) => !isMuted(c));

  for (const c of articleCandidates) scoreCandidate(c, blueprint, refTimeMs);
  for (const c of podcastCandidates) scoreCandidate(c, blueprint, refTimeMs);

  const usedUrls = new Set<string>();
  const editionSections: EditionSection[] = [];

  for (const sec of blueprint.sections || []) {
    if (sec.expires_at && sec.expires_at < editionDate) continue;
    const limit = computeSectionLimit(sec);
    const domainSet = new Set(sec.source_domains);
    const isPodcastOnlySec = sec.slug === "podcast_pulse";

    const matchingArticles = isPodcastOnlySec
      ? []
      : articleCandidates
          .filter((c) => domainSet.has(c.domain) && !usedUrls.has(c.url))
          .sort((a, b) => b.editorial_score - a.editorial_score);

    const matchingPodcasts =
      sec.include_podcasts || isPodcastOnlySec
        ? podcastCandidates
            .filter(
              (p) =>
                !usedUrls.has(p.url) &&
                (isPodcastOnlySec ||
                  (p.podcast_domains || []).some((d) => domainSet.has(d)))
            )
            .sort((a, b) => b.editorial_score - a.editorial_score)
        : [];

    const picked: CandidateItem[] = [];
    const pickedTitleTokens: Set<string>[] = [];

    const tryAdd = (cand: CandidateItem): boolean => {
      if (picked.length >= limit) return false;
      if (usedUrls.has(cand.url)) return false;

      // Enforce <= 2 stories per publisher family per section
      let samePubCount = 0;
      for (const p of picked) {
        if (isSamePublisherFamily(p.source, cand.source)) samePubCount += 1;
      }
      if (samePubCount >= 2) return false;

      // Deduplicate same-event stories within section
      const toks = titleTokens(cand.title);
      if (pickedTitleTokens.some((existing) => isSameEvent(existing, toks))) {
        return false;
      }

      picked.push({ ...cand, is_outside_bubble: false, why_selected: "" });
      pickedTitleTokens.push(toks);
      usedUrls.add(cand.url);
      return true;
    };

    if (isPodcastOnlySec) {
      for (const p of matchingPodcasts) {
        if (picked.length >= limit) break;
        tryAdd(p);
      }
    } else {
      // Reserve up to 1 slot for a matching podcast if include_podcasts is enabled
      const articleTarget =
        sec.include_podcasts && matchingPodcasts.length > 0 && limit >= 3 ? limit - 1 : limit;

      for (const a of matchingArticles) {
        if (picked.length >= articleTarget) break;
        tryAdd(a);
      }
      if (sec.include_podcasts && matchingPodcasts.length > 0 && picked.length < limit) {
        for (const p of matchingPodcasts) {
          if (tryAdd(p)) break;
        }
      }
      // Fill any remaining slots with articles
      for (const a of matchingArticles) {
        if (picked.length >= limit) break;
        tryAdd(a);
      }
    }

    // Fallback: if a custom section had 0 matching domain items in the pool, pull top unused pool items
    // so the section is never an awkward blank page
    if (picked.length === 0) {
      const fallbackPool = articleCandidates
        .filter((c) => !usedUrls.has(c.url))
        .sort((a, b) => b.editorial_score - a.editorial_score);
      for (const c of fallbackPool) {
        if (picked.length >= Math.min(3, limit)) break;
        tryAdd(c);
      }
    }

    // ANTI-ECHO-CHAMBER LOCK: enforce EXACTLY 1 outside_bubble_slot when >= 2 stories exist
    if (picked.length >= 2) {
      let bestIdx = -1;
      let bestScore = -Infinity;
      picked.forEach((p, idx) => {
        if (
          (isPodcastOnlySec || p.content_type !== "podcast_brief") &&
          p.outside_bubble_score > bestScore
        ) {
          bestScore = p.outside_bubble_score;
          bestIdx = idx;
        }
      });
      const chosenIdx = bestIdx >= 0 ? bestIdx : picked.length - 1;
      picked.forEach((p, idx) => {
        p.is_outside_bubble = idx === chosenIdx;
        p.why_selected = buildWhySelected(p, p.is_outside_bubble);
      });
    } else if (picked.length === 1) {
      picked[0].is_outside_bubble = false;
      picked[0].why_selected = buildWhySelected(picked[0], false);
    }

    // Place podcast brief at the end of mixed sections so #1 lead is news/research
    if (!isPodcastOnlySec) {
      picked.sort((a, b) => {
        const pa = a.content_type === "podcast_brief" ? 1 : 0;
        const pb = b.content_type === "podcast_brief" ? 1 : 0;
        return pa - pb;
      });
    }

    const articles = picked.map((c, i) => candidateToEditionArticle(c, i + 1));
    if (articles.length === 0) continue;

    const lead = articles[0];
    const second = articles[1];
    const outsideArt = articles.find((a) => a.is_outside_bubble);

    const editorialParas: string[] = [
      `Today's ${sec.title} desk leads with ${lead.source}'s report on ${lead.box_headline} [[${sec.slug}:${lead.index}]]: ${lead.short_hook}`,
    ];
    if (second) {
      editorialParas.push(
        `Also shaping the desk: ${second.box_headline} via ${second.source} [[${sec.slug}:${second.index}]], alongside ${Math.max(0, articles.length - 2)} additional dispatches curated for your brief.`
      );
    }
    if (outsideArt && outsideArt.index !== lead.index && outsideArt.index !== second?.index) {
      editorialParas.push(
        `Outside Your Bubble highlight: ${outsideArt.box_headline} (${outsideArt.source}) [[${sec.slug}:${outsideArt.index}]].`
      );
    }

    editionSections.push({
      slug: sec.slug,
      title: sec.title,
      subtitle: sec.source_domains.join(" / "),
      hub_teaser: clipWords(`${lead.box_headline} — ${lead.short_hook}`, 22),
      editorial_headline: `${sec.title}: ${clipWords(lead.box_headline, 10)}`,
      editorial_paragraphs: editorialParas,
      kind: "news",
      stories_limit: limit,
      articles,
    });
  }

  // Optional Open-Meteo Weather for active non-expired cities
  let weather: WeatherData | null = null;
  let secondaryWeather: WeatherData | null = null;
  const activeCities = (blueprint.profile.cities || []).filter(
    (c) => !c.expires_at || c.expires_at >= editionDate
  );
  if (options.fetchWeather !== false && activeCities.length > 0) {
    const fetcher =
      options.weatherFetcher ||
      ((lat: number, lon: number, name: string) =>
        fetchOpenMeteoWeather(lat, lon, name, options.fetchImpl));
    const [w1, w2] = await Promise.all([
      fetcher(activeCities[0].lat, activeCities[0].lon, activeCities[0].name),
      activeCities[1]
        ? fetcher(activeCities[1].lat, activeCities[1].lon, activeCities[1].name)
        : Promise.resolve(null),
    ]);
    weather = w1;
    secondaryWeather = w2;
  }

  // Watchlist quotes from daily_pool.json
  const quotesMap = pool.market_quotes || {};
  const stockQuotes: StockQuote[] = (blueprint.profile.watchlist || []).map((sym) => {
    const q = quotesMap[sym];
    return {
      symbol: sym,
      label: sym,
      price: q?.price || "--",
      change_pct: q?.change_pct || "",
      is_up: q?.is_up ?? true,
    };
  });

  // Front Page Editorial Brief with [[slug:1]] cross-section citations
  const frontLeads = editionSections.slice(0, 4);
  const frontParagraphs: string[] = [];
  if (frontLeads.length > 0) {
    const leadHighlights = frontLeads
      .map(
        (s) =>
          `In ${s.title}, ${s.articles[0].source} spotlights "${s.articles[0].box_headline}" [[${s.slug}:1]]`
      )
      .join(". ");
    frontParagraphs.push(
      `Good morning, ${blueprint.profile.name}. ${leadHighlights}.`
    );
  }
  const secondPicks = editionSections
    .filter((s) => s.articles.length >= 2)
    .slice(0, 3)
    .map((s) => `${s.articles[1].box_headline} (${s.articles[1].source}) [[${s.slug}:2]]`);
  if (secondPicks.length > 0) {
    frontParagraphs.push(
      `Further inside today's broadsheet: ${secondPicks.join("; ")}. Every section preserves one locked Outside Your Bubble perspective to counter echo chambers.`
    );
  }
  if (frontParagraphs.length === 0) {
    frontParagraphs.push(
      `Good morning, ${blueprint.profile.name}. Your personalized Morning Gazette edition is ready inside.`
    );
  }

  const totalArticles = editionSections.reduce((sum, s) => sum + s.articles.length, 0);
  const leadHeadline =
    frontLeads.length >= 2
      ? `${clipWords(frontLeads[0].articles[0].box_headline, 7)}; ${clipWords(frontLeads[1].articles[0].box_headline, 7)}`
      : frontLeads[0]
        ? frontLeads[0].articles[0].box_headline
        : "Today's Morning Briefing";

  return {
    schema_version: 2,
    date: editionDate,
    date_display: formatEditionDateDisplay(editionDate),
    title: "The Morning Gazette",
    motto: `Prepared for ${blueprint.profile.name}`,
    reader_name: blueprint.profile.name || "Reader",
    edition_label: "Kindle Morning Edition",
    weather,
    secondary_weather: secondaryWeather,
    stock_quotes: stockQuotes,
    editors_brief: {
      headline: leadHeadline,
      paragraphs: frontParagraphs,
    },
    sections: editionSections,
    pool_generated_at: pool.generated_at,
    article_count: totalArticles,
  };
}

export interface CitationSegment {
  type: "text" | "cite";
  text: string;
  slug?: string;
  index?: number;
  citeNum?: number;
  article?: EditionArticle;
}

export interface CitedReference {
  citeNum: number;
  slug: string;
  index: number;
  article: EditionArticle;
}

export function resolveCitations(
  paragraphs: string[],
  edition: Edition,
  currentSlug?: string
): {
  paragraphs: Array<{ segments: CitationSegment[] }>;
  references: CitedReference[];
} {
  const lookup = new Map<string, EditionArticle>();
  for (const sec of edition.sections || []) {
    if (sec.kind !== "news") continue;
    for (const art of sec.articles || []) {
      lookup.set(`${sec.slug}:${art.index}`, art);
    }
  }

  const refMap = new Map<string, CitedReference>();
  const references: CitedReference[] = [];

  const register = (slug: string, idx: number): CitedReference | null => {
    const key = `${slug}:${idx}`;
    const art = lookup.get(key);
    if (!art) return null;
    const existing = refMap.get(key);
    if (existing) return existing;
    const created: CitedReference = {
      citeNum: references.length + 1,
      slug,
      index: idx,
      article: art,
    };
    refMap.set(key, created);
    references.push(created);
    return created;
  };

  const blockRe = /\[\[([^\[\]]+)\]\]/g;
  const itemRe = /^(?:([a-z0-9_]+)\s*:\s*)?(\d+)$/i;

  const parsedParas = (paragraphs || []).map((raw) => {
    const segments: CitationSegment[] = [];
    let pos = 0;
    for (const match of raw.matchAll(blockRe)) {
      const idx = match.index ?? 0;
      if (idx > pos) {
        segments.push({ type: "text", text: raw.slice(pos, idx) });
      }
      pos = idx + match[0].length;
      const tokens = match[1]
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      for (const tok of tokens) {
        const m = tok.match(itemRe);
        if (!m) continue;
        const slug = (m[1] || currentSlug || "").trim();
        const artIdx = Number(m[2]);
        const ref = register(slug, artIdx);
        if (ref) {
          segments.push({
            type: "cite",
            text: `[${ref.citeNum}]`,
            slug: ref.slug,
            index: ref.index,
            citeNum: ref.citeNum,
            article: ref.article,
          });
        }
      }
    }
    if (pos < raw.length) {
      segments.push({ type: "text", text: raw.slice(pos) });
    }
    return { segments };
  });

  return { paragraphs: parsedParas, references };
}
