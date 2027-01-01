/**
 * Shared zero-DOM types for the Morning Gazette ranker (V0 heuristic & future v1 ML)
 * and client-side BuildTelemetry.
 * Safe to import in both browser (Vite/PWA) and Node (offline training/eval).
 */
import type { Blueprint } from "../../schema/blueprint";

export type RankerFlag = "off" | "v0" | "shadow" | "live";

export type RetrievalFlag = "off" | "local_pool";

export type V0SelectionPolicy = "per_pole_topk" | "threshold";

export type RankerReasonCode =
  | "ENTITY_MATCH"
  | "PLACE_LIVE"
  | "PLACE_ROOTS"
  | "BEAT_MATCH"
  | "CORRIDOR_2PLUS"
  | "SPECIFIC_EVENT"
  | "EVERGREEN_GENERIC"
  | "FRESH_24H"
  | "FRESH_48H"
  | "FRESH_72H"
  | "FRESH_120H"
  | "STALE"
  | "SOURCE_T1"
  | "SOURCE_LOW"
  | "NOVEL"
  | "DUPLICATE_PENALTY"
  | "BELOW_THRESHOLD";

/**
 * Minimal candidate shape required by the ranker (satisfied by pipeline.ts CandidateItem).
 */
export interface RankerCandidate {
  id: string;
  title: string;
  source: string;
  url: string;
  domain: string;
  topic_key?: string;
  tier?: string;
  published_at: string;
  snippet?: string;
  content_type?: string;
  geo_tag?: string;
  interest_tag?: string;
  corroboration_count?: number;
  is_outside_bubble?: boolean;
  /** Optional stage-2 heuristic score for shadow diagnostics */
  stage2_score?: number;
}

export interface RankerSectionContext {
  slug: string;
  title: string;
  source_domains: string[];
  is_outside_bubble_section?: boolean;
}

/**
 * Derived features computed deterministically from (blueprint, candidate, section).
 * Shared 1-to-1 between V0 heuristic and Sat v1 Logistic/GBM training.
 */
export interface CandidateFeatures {
  entity_match: number; // 0 or 1
  entity_match_count: number;
  place_live_match: number; // 0 or 1
  place_roots_match: number; // 0 or 1
  beat_match: number; // 0 or 1
  corridor_pole_count: number; // count of distinct matched poles (entity, place_live, place_roots, beat)
  corridor_match: number; // 1 if corridor_pole_count >= 2 else 0
  specificity_score: number; // 0..1 (concrete event/numbers/entities vs generic evergreen)
  is_evergreen: number; // 0 or 1
  age_hours: number;
  freshness_bucket: number; // 4 (<=24h), 3 (<=48h), 2 (<=72h), 1 (<=120h), 0 (>120h)
  source_tier_signal: number; // 1 (tier_1/corroborated), 0 (standard), -1 (low/aggregator)
  corroboration_count: number;
  novelty_signal: number; // 1 if novel/distinct, 0 if near-duplicate/seen
  title_word_count: number;
  has_snippet: number; // 0 or 1
}

export interface RankedCandidateResult {
  id: string;
  section_slug: string;
  score: number;
  reasons: RankerReasonCode[];
  features: CandidateFeatures;
  passes_threshold: boolean;
}

export interface BorrowedFieldPlaceholder {
  label: string;
  enabled: boolean;
  reason: string;
}

export interface V0SectionSelection {
  section_slug: string;
  section_title: string;
  policy: V0SelectionPolicy;
  floor_used: number;
  candidates_fetched: number;
  scored: RankedCandidateResult[];
  selected_ids: string[];
  rejected_ids: string[];
  quiet: boolean;
  quiet_reason?: string;
  borrowed_field_slot?: BorrowedFieldPlaceholder;
}

export interface BeatCoverageEntry {
  pole: string;
  section_slug: string;
  candidates_fetched: number;
  relevant_selected: number;
  quiet: boolean;
  quiet_reason?: string;
}

export interface TelemetryApiCall {
  stage: string;
  provider: string;
  model: string;
  prompt_chars: number;
  response_chars: number;
  est_prompt_tokens: number;
  est_response_tokens: number;
  latency_ms: number;
  ok: boolean;
}

export interface BuildTelemetry {
  build_id: string;
  timestamp_iso: string;
  ranker_flag: RankerFlag;
  mode_label: "house_ai" | "byok" | "deterministic";
  profile_graph: {
    role: string;
    field: string;
    current_employer?: string;
    primary_city?: string;
    roots_country?: string;
    cities: Array<{ name: string; role?: string; country_code?: string }>;
    watchlist: string[];
    checklist_interests: string[];
    poles: string[];
  };
  candidate_ids: string[];
  selected_ids: string[];
  rejected_ids: string[];
  api_calls: TelemetryApiCall[];
  totals: {
    api_call_count: number;
    prompt_chars: number;
    response_chars: number;
    est_prompt_tokens: number;
    est_response_tokens: number;
    est_total_tokens: number;
    do_rpc_count: number;
  };
  beat_coverage: BeatCoverageEntry[];
  invocation_trace?: {
    quiet_beat_ladder_calls: number;
    borrowed_field_capped_count: number;
    non_article_filtered_count: number;
    keyword_collision_filtered_count: number;
    no_reader_sanitized: boolean;
    roots_cities_count: number;
    watchlist_count: number;
    receipt_delivered_story_count: number;
    dedupe_final_sweep_removed: number;
  };
  ranker_shadow?: {
    policy: V0SelectionPolicy;
    threshold: number;
    global_cap: number;
    v0_selected_ids: string[];
    live_selected_ids: string[];
    overlap_count: number;
    overlap_pct: number;
    per_section: Array<{
      section_slug: string;
      candidates_fetched: number;
      v0_selected: number;
      quiet: boolean;
      quiet_reason?: string;
      borrowed_field_slot?: BorrowedFieldPlaceholder;
      top_scores: Array<{ id: string; score: number; reasons: RankerReasonCode[] }>;
    }>;
  };
}

export function resolveRankerFlag(explicit?: RankerFlag): RankerFlag {
  if (explicit && isValidRankerFlag(explicit)) return explicit;
  // 1. Explicit global override (tests / Node scripts)
  const g = globalThis as { __MG_RANKER__?: string; process?: { env?: Record<string, string | undefined> } };
  if (g.__MG_RANKER__ && isValidRankerFlag(g.__MG_RANKER__)) {
    return g.__MG_RANKER__;
  }
  // 2. Node env var RANKER=off|v0|shadow|live
  const envVal = g.process?.env?.RANKER;
  if (envVal && isValidRankerFlag(envVal)) {
    return envVal;
  }
  // 3. Browser localStorage (safe in Node where localStorage is undefined)
  try {
    if (typeof localStorage !== "undefined") {
      const ls = localStorage.getItem("RANKER") || localStorage.getItem("mg_ranker_mode");
      if (ls && isValidRankerFlag(ls)) return ls;
    }
  } catch {
    // Ignore restricted storage environments
  }
  return "off";
}

export function resolveV0SelectionPolicy(explicit?: V0SelectionPolicy): V0SelectionPolicy {
  if (explicit === "per_pole_topk" || explicit === "threshold") return explicit;
  const g = globalThis as {
    __MG_V0_POLICY__?: string;
    process?: { env?: Record<string, string | undefined> };
  };
  const val = g.__MG_V0_POLICY__ || g.process?.env?.RANKER_V0_POLICY;
  if (val === "threshold" || val === "per_pole_topk") return val;
  try {
    if (typeof localStorage !== "undefined") {
      const ls = localStorage.getItem("RANKER_V0_POLICY");
      if (ls === "threshold" || ls === "per_pole_topk") return ls;
    }
  } catch {
    // Ignore restricted storage environments
  }
  return "per_pole_topk";
}

function isValidRankerFlag(v: string): v is RankerFlag {
  return v === "off" || v === "v0" || v === "shadow" || v === "live";
}

function isValidRetrievalFlag(v: string): v is RetrievalFlag {
  return v === "off" || v === "local_pool";
}

export function resolveRetrievalFlag(explicit?: RetrievalFlag): RetrievalFlag {
  if (explicit && isValidRetrievalFlag(explicit)) return explicit;
  const g = globalThis as { __MG_RETRIEVAL__?: string; process?: { env?: Record<string, string | undefined> } };
  if (g.__MG_RETRIEVAL__ && isValidRetrievalFlag(g.__MG_RETRIEVAL__)) {
    return g.__MG_RETRIEVAL__;
  }
  const envVal = g.process?.env?.RETRIEVAL;
  if (envVal && isValidRetrievalFlag(envVal)) {
    return envVal;
  }
  try {
    if (typeof localStorage !== "undefined") {
      const ls = localStorage.getItem("RETRIEVAL") || localStorage.getItem("mg_retrieval_mode");
      if (ls && isValidRetrievalFlag(ls)) return ls;
    }
  } catch {
    // Ignore restricted storage environments
  }
  return "local_pool";
}

export function extractProfileGraphSummary(blueprint: Blueprint): BuildTelemetry["profile_graph"] {
  const cities = (blueprint.profile.cities || []).map((c) => ({
    name: c.name,
    role: c.role,
    country_code: c.country_code,
  }));
  const primary = cities.find((c) => c.role === "current") || cities[0];
  const poles = Array.from(
    new Set(
      [
        blueprint.profile.field,
        blueprint.profile.current_employer,
        primary?.name,
        blueprint.profile.roots_country,
        ...(blueprint.profile.checklist_interests || []),
        ...(blueprint.sections || [])
          .filter((s) => s.slug !== "outside_bubble" && !s.is_outside_bubble_section)
          .map((s) => s.title),
      ]
        .map((x) => String(x || "").trim())
        .filter(Boolean)
    )
  ).slice(0, 16);

  return {
    role: blueprint.profile.role || "",
    field: blueprint.profile.field || "",
    current_employer: blueprint.profile.current_employer,
    primary_city: primary?.name,
    roots_country: blueprint.profile.roots_country,
    cities,
    watchlist: [...(blueprint.profile.watchlist || [])],
    checklist_interests: [...(blueprint.profile.checklist_interests || [])],
    poles,
  };
}
