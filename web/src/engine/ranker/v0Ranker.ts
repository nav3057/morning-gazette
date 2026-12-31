/**
 * V0 deterministic heuristic ranker over shared CandidateFeatures.
 *
 * Weights (per Thu sprint spec):
 *  - entity:       +30
 *  - place:        +20 (live/current) or +15 (roots)
 *  - beat match:   +20
 *  - corridor:     +10 (>= 2 poles)
 *  - specificity:  +10 (concrete event; 0 if generic evergreen)
 *  - freshness:    +10 (<=24h: 10, <=48h: 7, <=72h: 4, <=120h: 1, >120h: 0)
 *  - source:       ±5  (tier_1/corroborated: +5, low/aggregator: -5)
 *  - novelty:      +5  (novel/non-duplicate)
 *
 * Selection policies (behind flag for A/B):
 *  - "per_pole_topk" (default): rank within each pole/beat, take top 2–6 above low floor (38),
 *    quiet disclosure + labelled borrowed-field placeholder if pole best < floor, global cap 24, no padding.
 *  - "threshold" (legacy A/B): global threshold >= 45, min 2 or quiet, max 6/section, no padding.
 */
import type { Blueprint } from "../../schema/blueprint";
import { extractCandidateFeatures } from "./features";
import {
  resolveV0SelectionPolicy,
  type CandidateFeatures,
  type RankerCandidate,
  type RankerReasonCode,
  type RankerSectionContext,
  type RankedCandidateResult,
  type V0SectionSelection,
  type V0SelectionPolicy,
} from "./types";

export const V0_SELECTION_THRESHOLD = 45;
export const V0_PER_POLE_FLOOR = 38;
export const V0_MIN_STORIES_PER_POLE = 2;
export const V0_MAX_STORIES_PER_SECTION = 6;
export const V0_GLOBAL_CAP = 24;

const EVENT_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "into", "over", "under", "about", "after",
  "amid", "says", "said", "will", "that", "this", "have", "has", "are", "was",
  "were", "its", "new", "more", "than", "first", "country", "report", "news",
  "update", "breaking", "live", "watch", "how", "why", "what", "when", "where",
  "could", "would", "should", "their", "they", "them", "been", "being",
]);

function extractEventTokens(title: string): Set<string> {
  const tokens = (title || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !EVENT_STOPWORDS.has(w));
  return new Set(tokens);
}

function extractProperEntities(title: string): Set<string> {
  const matches = (title || "").match(/\b[A-Z][a-zA-Z0-9]{2,}\b/g) || [];
  const out = new Set<string>();
  for (const m of matches) {
    const low = m.toLowerCase();
    if (!EVENT_STOPWORDS.has(low)) out.add(low);
  }
  return out;
}

/**
 * Returns true when two headlines cover the same underlying news event
 * (e.g., two Singapore/Megaspeed/Nvidia headlines across different outlets).
 */
export function areNearDuplicateEvents(titleA: string, titleB: string): boolean {
  const tokA = extractEventTokens(titleA);
  const tokB = extractEventTokens(titleB);
  if (tokA.size < 2 || tokB.size < 2) return false;

  let sharedTokens = 0;
  for (const t of tokA) {
    if (tokB.has(t)) sharedTokens += 1;
  }
  const unionSize = tokA.size + tokB.size - sharedTokens;
  const jaccard = unionSize > 0 ? sharedTokens / unionSize : 0;
  if (jaccard >= 0.45) return true;

  // Overlap coefficient: catches reworded headlines covering the same event or market report
  // (e.g., "Teradyne Opens New Robotics Hub in Bengaluru" vs "Teradyne Expands Robotics Hub in Bengaluru")
  // without collapsing unrelated local stories that only share a city + 1 generic word.
  const minTokSize = Math.min(tokA.size, tokB.size);
  const overlapCoeff = minTokSize > 0 ? sharedTokens / minTokSize : 0;
  if (sharedTokens >= 4 && overlapCoeff >= 0.55) return true;

  const entA = extractProperEntities(titleA);
  const entB = extractProperEntities(titleB);
  let sharedEntities = 0;
  for (const e of entA) {
    if (entB.has(e)) sharedEntities += 1;
  }
  if (sharedEntities >= 3) return true;
  if (sharedEntities >= 2 && sharedTokens >= 3) return true;
  return false;
}

export function scoreFeaturesV0(
  features: CandidateFeatures,
  floorForReason = V0_PER_POLE_FLOOR
): {
  score: number;
  reasons: RankerReasonCode[];
} {
  // Hard stale reject: stories > 120h (freshness_bucket === 0) are never eligible regardless of entity/place score
  if (features.freshness_bucket === 0) {
    return { score: 0, reasons: ["STALE", "BELOW_THRESHOLD"] };
  }

  let score = 0;
  const reasons: RankerReasonCode[] = [];

  // Entity (+30)
  if (features.entity_match > 0) {
    score += 30;
    reasons.push("ENTITY_MATCH");
  }

  // Place: live (+20) / roots (+15) — take stronger pole
  if (features.place_live_match > 0) {
    score += 20;
    reasons.push("PLACE_LIVE");
  } else if (features.place_roots_match > 0) {
    score += 15;
    reasons.push("PLACE_ROOTS");
  }

  // Beat match (+20)
  if (features.beat_match > 0) {
    score += 20;
    reasons.push("BEAT_MATCH");
  }

  // Corridor >= 2 poles (+10)
  if (features.corridor_match > 0) {
    score += 10;
    reasons.push("CORRIDOR_2PLUS");
  }

  // Specificity (+10)
  if (features.is_evergreen > 0) {
    reasons.push("EVERGREEN_GENERIC");
  } else {
    const specPts = Math.round(features.specificity_score * 10);
    score += specPts;
    if (specPts >= 8) reasons.push("SPECIFIC_EVENT");
  }

  // Freshness (+10)
  if (features.freshness_bucket === 4) {
    score += 10;
    reasons.push("FRESH_24H");
  } else if (features.freshness_bucket === 3) {
    score += 7;
    reasons.push("FRESH_48H");
  } else if (features.freshness_bucket === 2) {
    score += 4;
    reasons.push("FRESH_72H");
  } else if (features.freshness_bucket === 1) {
    score += 1;
    reasons.push("FRESH_120H");
  } else {
    reasons.push("STALE");
  }

  // Source (±5)
  if (features.source_tier_signal > 0) {
    score += 5;
    reasons.push("SOURCE_T1");
  } else if (features.source_tier_signal < 0) {
    score -= 5;
    reasons.push("SOURCE_LOW");
  }

  // Novelty (+5)
  if (features.novelty_signal > 0) {
    score += 5;
    reasons.push("NOVEL");
  } else {
    reasons.push("DUPLICATE_PENALTY");
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  if (clamped < floorForReason) {
    reasons.push("BELOW_THRESHOLD");
  }
  return { score: clamped, reasons };
}

export function rankSectionWithV0(
  blueprint: Blueprint,
  candidates: RankerCandidate[],
  section: RankerSectionContext,
  options?: {
    nowMs?: number;
    seenIds?: Set<string>;
    policy?: V0SelectionPolicy;
    floor?: number;
    threshold?: number;
    minPerPole?: number;
    maxPerSection?: number;
  }
): V0SectionSelection {
  const policy = resolveV0SelectionPolicy(options?.policy);
  const floorUsed =
    policy === "threshold"
      ? (options?.threshold ?? V0_SELECTION_THRESHOLD)
      : (options?.floor ?? V0_PER_POLE_FLOOR);
  const minPerPole = section.is_outside_bubble_section
    ? 1
    : (options?.minPerPole ?? V0_MIN_STORIES_PER_POLE);
  const maxPerSection = section.is_outside_bubble_section
    ? 1
    : Math.min(V0_MAX_STORIES_PER_SECTION, options?.maxPerSection ?? V0_MAX_STORIES_PER_SECTION);

  const scored: RankedCandidateResult[] = candidates.map((cand) => {
    const features = extractCandidateFeatures(blueprint, cand, section, {
      nowMs: options?.nowMs,
      seenIds: options?.seenIds,
    });
    const { score, reasons } = scoreFeaturesV0(features, floorUsed);
    return {
      id: cand.id,
      section_slug: section.slug,
      score,
      reasons,
      features,
      passes_threshold: features.freshness_bucket > 0 && score >= floorUsed,
    };
  });

  // Deterministic tie-break: score desc -> freshness desc -> id asc
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.features.age_hours !== b.features.age_hours) return a.features.age_hours - b.features.age_hours;
    return a.id.localeCompare(b.id);
  });

  // Event-cluster deduplication within the pole: keep only the highest-scoring representative per event
  const titleById = new Map(candidates.map((c) => [c.id, c.title || ""]));
  const acceptedTitles: string[] = [];
  const dedupedQualifying: RankedCandidateResult[] = [];
  for (const s of scored) {
    if (!s.passes_threshold) continue;
    const t = titleById.get(s.id) || "";
    if (acceptedTitles.some((prev) => areNearDuplicateEvents(prev, t))) {
      if (!s.reasons.includes("DUPLICATE_PENALTY")) {
        s.reasons.push("DUPLICATE_PENALTY");
      }
      continue;
    }
    acceptedTitles.push(t);
    dedupedQualifying.push(s);
  }

  const qualifying = dedupedQualifying;
  const bestScore = scored[0]?.score ?? 0;

  let isQuiet = false;
  let selected: RankedCandidateResult[] = [];
  if (policy === "per_pole_topk") {
    // Per-pole top-k: if pole best < floor, quiet disclosure (no padding).
    // Otherwise take top qualifying stories up to maxPerSection (never padding below floor).
    if (qualifying.length === 0 || bestScore < floorUsed) {
      isQuiet = true;
      selected = [];
    } else if (!section.is_outside_bubble_section && qualifying.length < minPerPole && qualifying.length === 1 && bestScore < floorUsed + 6) {
      // Single marginal story barely above floor -> quiet disclosure rather than thin/padded pole
      isQuiet = true;
      selected = [];
    } else {
      selected = qualifying.slice(0, maxPerSection);
    }
  } else {
    // Legacy threshold mode (A/B): require >= minPerPole above threshold 45
    isQuiet = qualifying.length < minPerPole;
    selected = isQuiet ? [] : qualifying.slice(0, maxPerSection);
  }

  const selectedSet = new Set(selected.map((s) => s.id));
  const rejectedIds = scored.filter((s) => !selectedSet.has(s.id)).map((s) => s.id);

  return {
    section_slug: section.slug,
    section_title: section.title,
    policy,
    floor_used: floorUsed,
    candidates_fetched: candidates.length,
    scored,
    selected_ids: selected.map((s) => s.id),
    rejected_ids: rejectedIds,
    quiet: isQuiet,
    ...(isQuiet
      ? {
          quiet_reason:
            candidates.length === 0
              ? "no_candidates_fetched"
              : `best_score_${bestScore}_below_floor_${floorUsed}_or_thin_pole`,
          borrowed_field_slot: {
            label: "From your field (placeholder)",
            enabled: false,
            reason: "quiet_pole_no_retrieval_yet",
          },
        }
      : {}),
  };
}

/**
 * Cross-section event-cluster deduplication (one representative per event across the whole edition)
 * followed by global edition cap (~24 stories) without dropping any non-quiet pole below 2 stories.
 */
export function applyGlobalCapToV0Selections(
  v0BySlug: Record<string, V0SectionSelection>,
  globalCap = V0_GLOBAL_CAP,
  titleLookup?: Map<string, string>
): void {
  // 1. Cross-section event dedupe: keep highest-scoring representative per event cluster
  if (titleLookup && titleLookup.size > 0) {
    const allPicked: Array<{ slug: string; id: string; score: number; title: string }> = [];
    for (const [slug, sec] of Object.entries(v0BySlug)) {
      for (const id of sec.selected_ids) {
        const sc = sec.scored.find((s) => s.id === id)?.score ?? 0;
        allPicked.push({ slug, id, score: sc, title: titleLookup.get(id) || "" });
      }
    }
    allPicked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

    const keptTitles: string[] = [];
    const dropIdsBySlug = new Map<string, Set<string>>();
    for (const item of allPicked) {
      if (keptTitles.some((prev) => areNearDuplicateEvents(prev, item.title))) {
        const set = dropIdsBySlug.get(item.slug) || new Set<string>();
        set.add(item.id);
        dropIdsBySlug.set(item.slug, set);
      } else {
        keptTitles.push(item.title);
      }
    }
    for (const [slug, dropSet] of dropIdsBySlug.entries()) {
      const sec = v0BySlug[slug];
      if (!sec) continue;
      sec.selected_ids = sec.selected_ids.filter((id) => !dropSet.has(id));
      for (const id of dropSet) {
        if (!sec.rejected_ids.includes(id)) sec.rejected_ids.push(id);
        const entry = sec.scored.find((s) => s.id === id);
        if (entry && !entry.reasons.includes("DUPLICATE_PENALTY")) {
          entry.reasons.push("DUPLICATE_PENALTY");
        }
      }
    }
  }

  // 2. Enforce global edition cap (~24)
  const countTotal = () =>
    Object.values(v0BySlug).reduce((sum, sec) => sum + sec.selected_ids.length, 0);

  while (countTotal() > globalCap) {
    // Find the section with >2 stories whose last (lowest-scoring) selected item has the lowest score
    let victimSlug: string | null = null;
    let lowestScore = Infinity;

    for (const [slug, sec] of Object.entries(v0BySlug)) {
      if (sec.selected_ids.length <= V0_MIN_STORIES_PER_POLE) continue;
      const lastId = sec.selected_ids[sec.selected_ids.length - 1];
      const lastScore = sec.scored.find((s) => s.id === lastId)?.score ?? 0;
      if (lastScore < lowestScore) {
        lowestScore = lastScore;
        victimSlug = slug;
      }
    }
    if (!victimSlug) break;
    const victim = v0BySlug[victimSlug];
    const removed = victim.selected_ids.pop();
    if (removed) {
      victim.rejected_ids.push(removed);
    }
  }
}
