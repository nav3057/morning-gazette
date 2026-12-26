import type {
  Blueprint,
  BlueprintSection,
  EditionArticle,
  EditionSection,
  SourcesCatalog,
  TasteProfile,
} from "../schema/blueprint";
import { getTasteProfile, saveTasteProfile } from "../storage/db";
import {
  resolveAllowedDomains,
  validateBlueprintPatch,
  type BlueprintPatchProposal,
} from "./patchValidator";

const KEYWORD_STOPWORDS = new Set([
  "about", "after", "against", "amid", "among", "around", "because", "before",
  "being", "between", "could", "first", "from", "have", "into", "more", "most",
  "over", "report", "reports", "says", "said", "should", "since", "some", "such",
  "than", "that", "their", "them", "then", "there", "these", "they", "this",
  "those", "through", "today", "under", "update", "what", "when", "where",
  "which", "while", "will", "with", "would", "your",
]);

export interface SundayProposal {
  id: string;
  title: string;
  rationale: string;
  patch: BlueprintPatchProposal;
  diffLines: string[];
}

export function extractArticleKeywords(title: string): string[] {
  const words = (title || "").toLowerCase().match(/[a-z0-9]{4,}/g) || [];
  const unique: string[] = [];
  for (const w of words) {
    if (!KEYWORD_STOPWORDS.has(w) && !/^\d+$/.test(w) && !unique.includes(w)) {
      unique.push(w);
      if (unique.length >= 5) break;
    }
  }
  return unique;
}

export async function recordMoreLikeThis(
  article: EditionArticle,
  section?: EditionSection
): Promise<TasteProfile> {
  const profile = await getTasteProfile();
  const domain = article.domain || section?.slug || "";
  if (domain) {
    profile.liked_domains[domain] = (profile.liked_domains[domain] || 0) + 1;
  }
  for (const kw of extractArticleKeywords(article.title)) {
    profile.liked_keywords[kw] = (profile.liked_keywords[kw] || 0) + 1;
  }

  const entry = {
    uid: article.uid,
    title: article.title,
    domain: domain || undefined,
    source: article.source,
    ts: new Date().toISOString(),
  };
  profile.liked_articles = [
    entry,
    ...profile.liked_articles.filter((a) => a.uid !== article.uid),
  ].slice(0, 100);
  profile.skipped_articles = profile.skipped_articles.filter((a) => a.uid !== article.uid);

  await saveTasteProfile(profile);
  return profile;
}

export async function recordSkipTopic(
  article: EditionArticle,
  section?: EditionSection
): Promise<TasteProfile> {
  const profile = await getTasteProfile();
  const domain = article.domain || section?.slug || "";
  if (domain) {
    profile.skipped_domains[domain] = (profile.skipped_domains[domain] || 0) + 1;
  }
  const entry = {
    uid: article.uid,
    title: article.title,
    domain: domain || undefined,
    source: article.source,
    ts: new Date().toISOString(),
  };
  profile.skipped_articles = [
    entry,
    ...profile.skipped_articles.filter((a) => a.uid !== article.uid),
  ].slice(0, 100);
  profile.liked_articles = profile.liked_articles.filter((a) => a.uid !== article.uid);

  await saveTasteProfile(profile);
  return profile;
}

export async function recordMuteSource(sourceName: string): Promise<TasteProfile> {
  const profile = await getTasteProfile();
  const clean = sourceName.trim();
  if (clean) {
    const exists = profile.muted_sources.some(
      (s) => s.trim().toLowerCase() === clean.toLowerCase()
    );
    if (!exists) {
      profile.muted_sources = [...profile.muted_sources, clean].slice(0, 25);
    }
  }
  await saveTasteProfile(profile);
  return profile;
}

export async function markSundayCheckInSeen(dateIso: string): Promise<TasteProfile> {
  const profile = await getTasteProfile();
  profile.last_checkin_date = dateIso;
  await saveTasteProfile(profile);
  return profile;
}

/**
 * Passively records an article opened inside Morning Gazette (or outbound link click).
 * Stored strictly in local IndexedDB, deduplicated per article UID, and respects user pause toggle.
 */
export async function recordArticleRead(
  article: EditionArticle,
  section?: EditionSection,
  options?: { openedSource?: boolean }
): Promise<TasteProfile> {
  const profile = await getTasteProfile();
  if (profile.passive_tracking_enabled === false) {
    return profile;
  }

  const history = Array.isArray(profile.read_history) ? profile.read_history : [];
  const existing = history.find((r) => r.uid === article.uid);
  const openedSource = Boolean(options?.openedSource);

  // Deduplicate: only add passive domain/keyword signal on first open or first outbound source click
  const shouldBoost = !existing || (openedSource && !existing.opened_source);
  const weight = openedSource ? 0.5 : 0.35;
  const domain = article.domain || section?.slug || "";

  if (shouldBoost) {
    if (domain && domain !== "local_news") {
      profile.liked_domains[domain] = Number(
        Math.min(25, (profile.liked_domains[domain] || 0) + weight).toFixed(2)
      );
    }
    for (const kw of extractArticleKeywords(article.title)) {
      profile.liked_keywords[kw] = Number(
        Math.min(15, (profile.liked_keywords[kw] || 0) + weight * 0.7).toFixed(2)
      );
    }
  }

  const nextEntry = {
    uid: article.uid,
    title: article.title,
    domain: domain || undefined,
    source: article.source,
    ts: new Date().toISOString(),
    opened_source: Boolean(existing?.opened_source || openedSource),
    dwell_ms: existing?.dwell_ms,
    content_type: article.content_type,
    signal: openedSource ? ("deep_read" as const) : existing?.signal || ("read" as const),
  };
  profile.read_history = [
    nextEntry,
    ...history.filter((r) => r.uid !== article.uid),
  ].slice(0, 150);

  if (shouldBoost && article.content_type === "paper") {
    profile.paper_affinity = Number(
      Math.min(10, (profile.paper_affinity || 0) + (openedSource ? 0.6 : 0.35)).toFixed(2)
    );
  }
  profile.last_auto_tune = new Date().toISOString();

  await saveTasteProfile(profile);
  return profile;
}

/**
 * Automatic Silent Reinforcement Learning: records dwell time on Page 5 briefs.
 * - Quick bounce (< 4s without opening original): gentle negative reinforcement.
 * - Engaged read (15s - 44s): positive domain + keyword + paper-affinity reinforcement.
 * - Deep read (>= 45s): strong positive reinforcement.
 * Stored 100% locally in IndexedDB; auto-applied every morning with 21-day recency decay.
 */
export async function recordArticleDwell(
  article: EditionArticle,
  section: EditionSection | undefined,
  dwellMs: number
): Promise<TasteProfile> {
  const profile = await getTasteProfile();
  if (profile.passive_tracking_enabled === false || !Number.isFinite(dwellMs) || dwellMs < 800) {
    return profile;
  }

  const history = Array.isArray(profile.read_history) ? profile.read_history : [];
  const existing = history.find((r) => r.uid === article.uid);
  const totalDwell = Math.min(600_000, (existing?.dwell_ms || 0) + Math.round(dwellMs));
  const domain = article.domain || section?.slug || "";

  let signal: "bounce" | "read" | "deep_read" = "read";
  let delta = 0;
  if (totalDwell < 4_000 && !existing?.opened_source) {
    signal = "bounce";
    delta = existing?.signal === "bounce" ? 0 : -0.25;
  } else if (totalDwell >= 45_000 || existing?.opened_source) {
    signal = "deep_read";
    delta = existing?.signal === "deep_read" ? 0 : 0.9;
  } else if (totalDwell >= 15_000) {
    signal = "read";
    delta = existing?.signal === "read" || existing?.signal === "deep_read" ? 0 : 0.45;
  }

  if (delta !== 0) {
    if (domain && domain !== "local_news") {
      if (delta > 0) {
        profile.liked_domains[domain] = Number(
          Math.min(25, (profile.liked_domains[domain] || 0) + delta).toFixed(2)
        );
      } else {
        profile.skipped_domains[domain] = Number(
          Math.min(25, (profile.skipped_domains[domain] || 0) + Math.abs(delta)).toFixed(2)
        );
      }
    }
    const entWeights = profile.entity_weights || {};
    for (const kw of extractArticleKeywords(article.title)) {
      const nextVal = Math.max(-5, Math.min(15, (entWeights[kw] || 0) + delta * 0.75));
      entWeights[kw] = Number(nextVal.toFixed(2));
      if (delta > 0) {
        profile.liked_keywords[kw] = Number(
          Math.min(15, (profile.liked_keywords[kw] || 0) + delta * 0.6).toFixed(2)
        );
      }
    }
    profile.entity_weights = entWeights;

    if (article.content_type === "paper") {
      profile.paper_affinity = Number(
        Math.max(-3, Math.min(10, (profile.paper_affinity || 0) + delta * 0.55)).toFixed(2)
      );
    }
    profile.last_auto_tune = new Date().toISOString();
  }

  const nextEntry = {
    uid: article.uid,
    title: article.title,
    domain: domain || undefined,
    source: article.source,
    ts: new Date().toISOString(),
    opened_source: Boolean(existing?.opened_source),
    dwell_ms: totalDwell,
    content_type: article.content_type,
    signal,
  };
  profile.read_history = [
    nextEntry,
    ...history.filter((r) => r.uid !== article.uid),
  ].slice(0, 150);

  await saveTasteProfile(profile);
  return profile;
}

/**
 * Computes recency-decayed (21-day half-life) automatic RL weights for Stage 2 ranking.
 */
export function computeEffectiveTasteWeights(
  profile: TasteProfile,
  nowMs: number = Date.now()
): {
  domainBonus: Record<string, number>;
  keywordBonus: Record<string, number>;
  paperBonus: number;
} {
  const domainBonus: Record<string, number> = {};
  const keywordBonus: Record<string, number> = {};
  const HALF_LIFE_MS = 21 * 24 * 3_600_000;

  const decayFor = (iso?: string): number => {
    if (!iso) return 0.6;
    const ts = Date.parse(iso);
    if (Number.isNaN(ts)) return 0.6;
    const age = Math.max(0, nowMs - ts);
    return Math.pow(0.5, age / HALF_LIFE_MS);
  };

  // Baseline explicit + cumulative signals (gently damped)
  for (const [dom, score] of Object.entries(profile.liked_domains || {})) {
    domainBonus[dom] = (domainBonus[dom] || 0) + Math.min(5, score * 0.65);
  }
  for (const [dom, score] of Object.entries(profile.skipped_domains || {})) {
    domainBonus[dom] = (domainBonus[dom] || 0) - Math.min(5, score * 0.75);
  }
  for (const [kw, score] of Object.entries(profile.liked_keywords || {})) {
    keywordBonus[kw] = (keywordBonus[kw] || 0) + Math.min(3.5, score * 0.5);
  }
  for (const [kw, score] of Object.entries(profile.entity_weights || {})) {
    keywordBonus[kw] = (keywordBonus[kw] || 0) + Math.max(-2.5, Math.min(3.5, score * 0.55));
  }

  // Recency-weighted dwell/read reinforcement from recent read_history
  let paperScore = (profile.paper_affinity || 0) * 0.5;
  for (const entry of profile.read_history || []) {
    const w = decayFor(entry.ts);
    const mult =
      entry.signal === "deep_read" || entry.opened_source
        ? 1.15
        : entry.signal === "bounce"
          ? -0.35
          : 0.45;
    if (entry.domain && entry.domain !== "local_news") {
      domainBonus[entry.domain] = (domainBonus[entry.domain] || 0) + mult * w;
    }
    for (const kw of extractArticleKeywords(entry.title)) {
      keywordBonus[kw] = (keywordBonus[kw] || 0) + mult * 0.5 * w;
    }
    if (entry.content_type === "paper") {
      paperScore += mult * 0.45 * w;
    }
  }

  // Clamp cleanly so RL enhances relevance without creating an echo chamber
  for (const k of Object.keys(domainBonus)) {
    domainBonus[k] = Number(Math.max(-6, Math.min(7, domainBonus[k])).toFixed(2));
  }
  for (const k of Object.keys(keywordBonus)) {
    keywordBonus[k] = Number(Math.max(-3, Math.min(5, keywordBonus[k])).toFixed(2));
  }

  return {
    domainBonus,
    keywordBonus,
    paperBonus: Number(Math.max(-2, Math.min(6, paperScore)).toFixed(2)),
  };
}

export function getAutoLearningSummary(profile: TasteProfile): {
  enabled: boolean;
  totalReads: number;
  deepReads: number;
  topDomains: string[];
  paperAffinity: number;
} {
  const reads = profile.read_history || [];
  const deepReads = reads.filter(
    (r) => r.signal === "deep_read" || r.opened_source || (r.dwell_ms || 0) >= 45_000
  ).length;
  const eff = computeEffectiveTasteWeights(profile);
  const topDomains = Object.entries(eff.domainBonus)
    .filter(([, v]) => v > 0.5)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([d]) => formatDomainTitle(d));
  return {
    enabled: profile.passive_tracking_enabled !== false,
    totalReads: reads.length,
    deepReads,
    topDomains,
    paperAffinity: eff.paperBonus,
  };
}

export async function recordSectionVisit(section: EditionSection): Promise<TasteProfile> {
  const profile = await getTasteProfile();
  if (profile.passive_tracking_enabled === false) {
    return profile;
  }
  const visits = profile.section_visits || {};
  visits[section.slug] = (visits[section.slug] || 0) + 1;
  profile.section_visits = visits;
  await saveTasteProfile(profile);
  return profile;
}

export async function setPassiveTrackingEnabled(enabled: boolean): Promise<TasteProfile> {
  const profile = await getTasteProfile();
  profile.passive_tracking_enabled = enabled;
  await saveTasteProfile(profile);
  return profile;
}

export async function clearReadingHistory(): Promise<TasteProfile> {
  const profile = await getTasteProfile();
  profile.read_history = [];
  profile.section_visits = {};
  profile.liked_domains = {};
  profile.liked_keywords = {};
  profile.entity_weights = {};
  profile.paper_affinity = 0;
  await saveTasteProfile(profile);
  return profile;
}

export function isSourceMutedInProfile(sourceName: string, profile: TasteProfile): boolean {
  const lower = (sourceName || "").trim().toLowerCase();
  return profile.muted_sources.some((s) => s.trim().toLowerCase() === lower);
}

export function isArticleLiked(uid: string, profile: TasteProfile): boolean {
  return profile.liked_articles.some((a) => a.uid === uid);
}

export function isArticleSkipped(uid: string, profile: TasteProfile): boolean {
  return profile.skipped_articles.some((a) => a.uid === uid);
}

const PRETTY_DOMAIN_TITLES: Record<string, string> = {
  climate_energy: "Climate & Energy Grid",
  biotech_medicine: "Biotech & Medicine",
  economics_macro: "Economics & Macro",
  geopolitics: "Geopolitics & Strategy",
  history_philosophy: "History & Philosophy",
  cybersecurity: "Cybersecurity",
  robotics_hardware: "Robotics & Hardware",
  physics_space: "Physics & Space",
  science_chem: "Science & Chemistry",
  semiconductors: "Semiconductors",
  tech_ai: "Tech & AI",
  software_systems: "Software & Systems",
  data_ml_research: "Data & ML Research",
  finance_investing: "Finance & Investing",
  law_policy: "Law & Tech Policy",
  longevity_neuro: "Longevity & Neuroscience",
  clean_materials: "Clean Materials",
  architecture_design: "Architecture & Design",
  urbanism_transit: "Urbanism & Transit",
  books_essays: "Books & Essays",
  world_markets: "World News & Markets",
};

function formatDomainTitle(domain: string): string {
  return (
    PRETTY_DOMAIN_TITLES[domain] ||
    domain
      .split("_")
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
      .join(" ")
  );
}

export function generateSundayProposals(
  blueprint: Blueprint,
  tasteProfile: TasteProfile,
  allowedDomains: Iterable<string> | SourcesCatalog,
  now = new Date()
): SundayProposal[] {
  const allowedSet = resolveAllowedDomains(allowedDomains);
  const todayIso = now.toISOString().slice(0, 10);
  const proposals: SundayProposal[] = [];

  const tryPush = (
    id: string,
    title: string,
    rationale: string,
    patch: BlueprintPatchProposal
  ) => {
    if (proposals.length >= 3) return;
    const check = validateBlueprintPatch(blueprint, patch, allowedSet);
    if (check.valid && check.diffLines.length > 0) {
      proposals.push({
        id,
        title,
        rationale,
        patch: { ...patch, source: "sunday_checkin" },
        diffLines: check.diffLines,
      });
    }
  };

  // 1. Graduate muted sources from taste_profile into blueprint.editorial.mute_sources
  const existingMuted = new Set(blueprint.editorial.mute_sources.map((s) => s.toLowerCase()));
  const newMuted = tasteProfile.muted_sources.filter(
    (s) => s.trim() && !existingMuted.has(s.trim().toLowerCase())
  );
  if (newMuted.length > 0) {
    const mergedMuted = [...blueprint.editorial.mute_sources, ...newMuted].slice(0, 25);
    tryPush(
      "sunday_mute_sources",
      "Graduate Muted Sources to Blueprint",
      `You muted ${newMuted.join(", ")} while reading this week. Save this permanently in your editorial blueprint.`,
      {
        summary: `Mute ${newMuted.join(", ")} in editorial blueprint`,
        operations: [{ op: "replace", path: "/editorial/mute_sources", value: mergedMuted }],
      }
    );
  }

  // 2. Prune expired travel weather cities
  const expiredCityIndices = blueprint.profile.cities
    .map((c, idx) => (c.expires_at && c.expires_at < todayIso ? idx : -1))
    .filter((idx) => idx >= 0)
    .reverse();
  if (expiredCityIndices.length > 0) {
    tryPush(
      "sunday_prune_expired_cities",
      "Archive Expired Travel Weather",
      "One or more temporary travel weather cards have passed their expiration date.",
      {
        summary: "Remove expired travel weather cities",
        operations: expiredCityIndices.map((idx) => ({
          op: "remove" as const,
          path: `/profile/cities/${idx}`,
        })),
      }
    );
  }

  // 3. Promote top liked domain or keywords
  const currentDomains = new Set(blueprint.sections.flatMap((s) => s.source_domains));
  const sortedLikedDomains = Object.entries(tasteProfile.liked_domains || {})
    .filter(([dom, cnt]) => cnt > 0 && allowedSet.has(dom))
    .sort((a, b) => b[1] - a[1]);

  const topUnaddedDomain = sortedLikedDomains.find(([dom]) => !currentDomains.has(dom));
  if (topUnaddedDomain && blueprint.sections.length < 12) {
    const [dom, count] = topUnaddedDomain;
    const newSec: BlueprintSection = {
      slug: dom,
      title: formatDomainTitle(dom),
      source_domains: [dom],
      stories: 6,
      include_podcasts: true,
      outside_bubble_slot: true,
      expires_at: null,
    };
    tryPush(
      `sunday_add_domain_${dom}`,
      `Add "${newSec.title}" Section`,
      `You tapped "More like this" ${count} time(s) on ${newSec.title} stories.`,
      {
        summary: `Add dedicated ${newSec.title} section`,
        operations: [{ op: "add", path: "/sections/-", value: newSec }],
      }
    );
  }

  // Boost top liked keywords if not yet boosted
  const existingBoosts = new Set(blueprint.editorial.boost_entities.map((e) => e.toLowerCase()));
  const topKeywords = Object.entries(tasteProfile.liked_keywords || {})
    .filter(([kw, cnt]) => cnt >= 1 && !existingBoosts.has(kw.toLowerCase()))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([kw]) => kw);

  if (topKeywords.length > 0 && blueprint.editorial.boost_entities.length < 23) {
    const mergedBoosts = [...blueprint.editorial.boost_entities, ...topKeywords].slice(0, 25);
    tryPush(
      "sunday_boost_keywords",
      `Boost Emerging Interests (${topKeywords.join(", ")})`,
      `Frequent keywords from your liked stories can guide Stage 2 scoring next week.`,
      {
        summary: `Boost ${topKeywords.join(", ")} in Stage 2 scoring`,
        operations: [{ op: "replace", path: "/editorial/boost_entities", value: mergedBoosts }],
      }
    );
  }

  // 4. Skipped-domain adjustment
  const topSkipped = Object.entries(tasteProfile.skipped_domains || {})
    .filter(([, cnt]) => cnt >= 2)
    .sort((a, b) => b[1] - a[1])[0];
  if (topSkipped) {
    const [skipDom, skipCount] = topSkipped;
    const secIdx = blueprint.sections.findIndex(
      (s) => s.source_domains.includes(skipDom) && s.source_domains.length > 1
    );
    if (secIdx >= 0) {
      const remaining = blueprint.sections[secIdx].source_domains.filter((d) => d !== skipDom);
      tryPush(
        `sunday_trim_skipped_${skipDom}`,
        `Declutter "${blueprint.sections[secIdx].title}"`,
        `You skipped ${skipCount} stories tagged ${formatDomainTitle(skipDom)}. Removing it keeps the section focused.`,
        {
          summary: `Remove ${skipDom} from ${blueprint.sections[secIdx].title}`,
          operations: [
            {
              op: "replace",
              path: `/sections/${secIdx}/source_domains`,
              value: remaining,
            },
          ],
        }
      );
    }
  }

  // 5. Fallback weekend & broadening proposals so Sunday Check-In always offers 2-3 actionable ideas
  const nextWeekendWords = blueprint.editorial.weekend_brief_words < 280 ? 280 : 200;
  tryPush(
    "sunday_weekend_depth",
    nextWeekendWords > blueprint.editorial.weekend_brief_words
      ? "Deepen Weekend Story Briefs"
      : "Crisper Weekend Story Briefs",
    nextWeekendWords > blueprint.editorial.weekend_brief_words
      ? "Expand weekend briefs to 280 words for unhurried Sunday reading."
      : "Trim weekend briefs to 200 words for a faster coffee-table scan.",
    {
      summary: `Set weekend brief length to ${nextWeekendWords} words`,
      operations: [
        {
          op: "replace",
          path: "/editorial/weekend_brief_words",
          value: nextWeekendWords,
        },
      ],
    }
  );

  const broadeningCandidates = [
    "economics_macro",
    "geopolitics",
    "climate_energy",
    "history_philosophy",
    "biotech_medicine",
    "science_chem",
  ];
  const broadDom = broadeningCandidates.find((d) => allowedSet.has(d) && !currentDomains.has(d));
  if (broadDom && blueprint.sections.length < 12) {
    const title = formatDomainTitle(broadDom);
    const sec: BlueprintSection = {
      slug: broadDom,
      title,
      source_domains: [broadDom],
      stories: 6,
      include_podcasts: true,
      outside_bubble_slot: true,
      expires_at: null,
    };
    tryPush(
      `sunday_broaden_${broadDom}`,
      `Explore "${title}" Next Week`,
      `Adding an adjacent domain keeps your morning broadsheet intellectually balanced.`,
      {
        summary: `Add ${title} section`,
        operations: [{ op: "add", path: "/sections/-", value: sec }],
      }
    );
  }

  const nextAudio =
    blueprint.presentation.audio_style === "executive_5m" ? "deep_dive_10m" : "executive_5m";
  tryPush(
    "sunday_audio_style",
    nextAudio === "deep_dive_10m"
      ? "Try 10-Min Two-Host Deep Dive Audio"
      : "Switch to Crisp 5-Min Executive Audio",
    nextAudio === "deep_dive_10m"
      ? "Switch Morning Audio to the conversational two-host format for next week."
      : "Switch Morning Audio to the 5-minute single-anchor headline wire.",
    {
      summary: `Switch Morning Audio to ${nextAudio}`,
      operations: [{ op: "replace", path: "/presentation/audio_style", value: nextAudio }],
    }
  );

  return proposals.slice(0, 3);
}
