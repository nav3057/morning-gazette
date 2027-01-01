/**
 * Wave 2: Two-Layer Gap Retrieval (default-off / flagged).
 *
 * Common pool stays base. Personal gap layer fires ONLY for beats below the
 * fresh-relevant threshold (< 2 fresh <=72h relevant candidates).
 *
 * Strict tier order:
 *   1. tier_1_local_outlet     (local-outlet registry)
 *   2. tier_2_official_niche   (niche/official/company/university RSS)
 *   3. tier_3_public_newsletter (public newsletter feeds)
 *   4. tier_4_search_fallback  (domain-restricted GDELT / news search fallback)
 *
 * Operational guarantees:
 *   - Cache keyed by (beat + city + day)
 *   - Hard fetch cap per build & per beat
 *   - Timeout => honest thin (never blocks or pads)
 *   - Headline + snippet + source + date + link ONLY (full_text_allowed = false)
 *   - Zero PII in queries or logs
 */
import type { Blueprint, PoolItem } from "../schema/blueprint";

export type GapRetrievalFlag = "off" | "pack_offline" | "live_flagged";

export type SourceTierBucket =
  | "tier_1_local_outlet"
  | "tier_2_official_niche"
  | "tier_3_public_newsletter"
  | "tier_4_search_fallback";

export const SOURCE_TIER_ORDER: SourceTierBucket[] = [
  "tier_1_local_outlet",
  "tier_2_official_niche",
  "tier_3_public_newsletter",
  "tier_4_search_fallback",
];

export interface PackEntityDef {
  id: string;
  canonical: string;
  aliases: string[];
  domain: string;
  anti_terms?: string[];
}

export interface PackBeatDef {
  beat_id: string;
  label: string;
  domain: string;
  keywords: string[];
}

export interface PackSourceDef {
  key: string;
  source: string;
  url: string;
  tier_bucket: SourceTierBucket;
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  domain: string;
  geo_tag: string;
  metro_key: string;
  beat_ids: string[];
  full_text_allowed: false;
}

export interface DomainPackRegistry {
  schema_version: string;
  pack_id: string;
  name: string;
  description: string;
  beats: PackBeatDef[];
  entities: PackEntityDef[];
  exclusions: string[];
  sources: PackSourceDef[];
}

export interface BeatGapAssessment {
  beat: string;
  is_local: boolean;
  city_key: string;
  fresh_relevant_count: number;
  is_gap: boolean;
}

export interface GapRetrievalTelemetry {
  mode: GapRetrievalFlag;
  beats_assessed: number;
  gap_beats_detected: string[];
  fetch_count: number;
  cache_hits: number;
  timeouts: number;
  total_latency_ms: number;
  items_added: number;
  source_tier_mix: Record<SourceTierBucket, number>;
}

export interface GapRetrievalOptions {
  mode?: GapRetrievalFlag;
  nowMs: number;
  freshThreshold?: number; // default 2 fresh <=72h relevant items
  maxFetchesPerBuild?: number; // default 6
  maxFetchesPerBeat?: number; // default 2
  timeoutMs?: number; // default 3500
  packs?: DomainPackRegistry[];
  /** Offline pre-fetched pack items keyed by source.key (for deterministic $0 offline eval) */
  offlinePackItems?: Array<PoolItem & { source_key?: string; tier_bucket?: SourceTierBucket; pack_id?: string }>;
  /** Optional custom fetcher for live_flagged mode (never called in off or pack_offline mode) */
  fetcher?: (source: PackSourceDef, timeoutMs: number) => Promise<PoolItem[]>;
}

const gapCache = new Map<string, { items: PoolItem[]; tier_bucket: SourceTierBucket }>();

export function clearGapRetrievalCache(): void {
  gapCache.clear();
}

export function parsePreviewFlags(search?: string): { gap: boolean; distill: boolean } {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== "undefined" && window.location?.search
        ? window.location.search
        : "";
  if (!rawSearch) return { gap: false, distill: false };
  const preview = new URLSearchParams(rawSearch).get("preview");
  if (!preview) return { gap: false, distill: false };
  const tokens = preview
    .toLowerCase()
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  return {
    gap: tokens.includes("gap"),
    distill: tokens.includes("distill"),
  };
}

export function resolveGapRetrievalFlag(explicit?: GapRetrievalFlag, search?: string): GapRetrievalFlag {
  if (explicit === "off" || explicit === "pack_offline" || explicit === "live_flagged") {
    return explicit;
  }
  const g = globalThis as { __MG_GAP_RETRIEVAL__?: string; process?: { env?: Record<string, string | undefined> } };
  const val = g.__MG_GAP_RETRIEVAL__ || g.process?.env?.GAP_RETRIEVAL;
  if (val === "pack_offline" || val === "live_flagged") return val;
  if (parsePreviewFlags(search).gap) return "pack_offline";
  return "off";
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function boundedMatch(hayLower: string, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (t.length < 2) return false;
  return new RegExp(`\\b${escapeRe(t)}\\b`, "i").test(hayLower);
}

function itemAgeHours(publishedAt: string, nowMs: number): number {
  const t = Date.parse(publishedAt || "");
  if (!Number.isFinite(t)) return Number.POSITIVE_INFINITY;
  return (nowMs - t) / 3_600_000;
}

const GENERIC_BEAT_STOPWORDS = new Set([
  "news", "local", "policy", "prices", "price", "market", "markets", "industry",
  "sector", "system", "systems", "report", "reports", "update", "updates", "trade",
  "research", "science", "technology", "company", "companies", "global", "national",
  "regional", "state", "public", "private", "growth", "trends", "analysis", "insights",
  "services", "platform", "management", "development", "strategy", "operations",
]);

function extractDistinctiveBeatTerms(beatLow: string): string[] {
  const words = beatLow
    .split(/[\s/&,-]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !GENERIC_BEAT_STOPWORDS.has(w));
  return Array.from(new Set(words));
}

/**
 * Assess each reader beat against the common base pool.
 * A beat is a gap ONLY if it has < freshThreshold (default 2) fresh (<=72h) relevant candidates.
 */
export function assessBeatGaps(
  basePoolItems: PoolItem[],
  blueprint: Blueprint,
  nowMs: number,
  freshThreshold = 2,
  packs: DomainPackRegistry[] = []
): BeatGapAssessment[] {
  const curCity =
    (blueprint.profile.cities.find((c) => c.role === "current")?.name || blueprint.profile.cities[0]?.name || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
  const beats = Array.from(
    new Set(
      (blueprint.profile.checklist_interests || [])
        .map((b) => b.trim())
        .filter((b) => b.length >= 2)
    )
  );
  if (curCity && !beats.some((b) => /\blocal\b/i.test(b))) {
    beats.push(`${curCity} local`);
  }

  const allPackEntities = packs.flatMap((p) => p.entities);

  return beats.map((beat) => {
    const beatLow = beat.toLowerCase();
    const isLocal = /\blocal\b/i.test(beatLow);
    const cityKey = isLocal ? beatLow.replace(/\blocal\b/i, "").trim() || curCity : curCity;

    // Require exact phrase match OR distinctive non-generic terms (NEVER match "agricultural policy" on bare "policy"!)
    const distinctiveTerms = isLocal ? (cityKey.length >= 3 ? [cityKey] : []) : extractDistinctiveBeatTerms(beatLow);
    const entityTerms: string[] = [];
    if (!isLocal) {
      for (const ent of allPackEntities) {
        if (boundedMatch(beatLow, ent.canonical) || ent.aliases.some((a) => boundedMatch(beatLow, a))) {
          entityTerms.push(ent.canonical.toLowerCase(), ...ent.aliases.map((a) => a.toLowerCase()));
        }
      }
    }

    let freshCount = 0;
    for (const it of basePoolItems) {
      const ageH = itemAgeHours(it.published_at, nowMs);
      if (!Number.isFinite(ageH) || ageH < -1 || ageH > 72) continue;
      const hay = `${it.title} ${it.snippet || ""} ${it.geo_tag || ""}`.toLowerCase();
      if (isLocal) {
        if (cityKey.length >= 3 && boundedMatch(hay, cityKey)) {
          freshCount += 1;
        }
      } else {
        const phraseHit = boundedMatch(hay, beatLow);
        const entityHit = entityTerms.some((t) => boundedMatch(hay, t));
        // For multi-word beats, require either full phrase OR at least 1 highly specific (>=5 char) distinctive term
        // (or all distinctive terms when there are 2+ short terms)
        const termHit =
          distinctiveTerms.length === 1
            ? boundedMatch(hay, distinctiveTerms[0])
            : distinctiveTerms.length >= 2 &&
              distinctiveTerms.filter((t) => boundedMatch(hay, t)).length >=
                Math.min(2, distinctiveTerms.length);
        if (phraseHit || entityHit || termHit) freshCount += 1;
      }
    }

    return {
      beat,
      is_local: isLocal,
      city_key: cityKey,
      fresh_relevant_count: freshCount,
      is_gap: freshCount < freshThreshold,
    };
  });
}

function matchPackSourcesForGapBeat(
  gap: BeatGapAssessment,
  packs: DomainPackRegistry[]
): PackSourceDef[] {
  const beatLow = gap.beat.toLowerCase();
  const distinctive = extractDistinctiveBeatTerms(beatLow);
  const matched: PackSourceDef[] = [];
  const seenKeys = new Set<string>();

  for (const pack of packs) {
    const matchingBeatIds = new Set<string>();
    for (const pb of pack.beats) {
      if (gap.is_local && pb.domain === "local_news") {
        if (
          gap.city_key &&
          (pb.keywords.some((kw) => kw.toLowerCase().includes(gap.city_key) || gap.city_key.includes(kw.toLowerCase())) ||
            pb.label.toLowerCase().includes(gap.city_key))
        ) {
          matchingBeatIds.add(pb.beat_id);
        }
      } else if (!gap.is_local && pb.domain !== "local_news") {
        const kwHit = pb.keywords.some(
          (kw) =>
            beatLow.includes(kw.toLowerCase()) ||
            distinctive.some((w) => w.length >= 4 && boundedMatch(kw.toLowerCase(), w))
        );
        const entHit = pack.entities.some(
          (e) =>
            e.domain === pb.domain &&
            (boundedMatch(beatLow, e.canonical) || e.aliases.some((a) => boundedMatch(beatLow, a)))
        );
        if (kwHit || entHit) {
          matchingBeatIds.add(pb.beat_id);
        }
      }
    }

    for (const src of pack.sources) {
      if (seenKeys.has(src.key)) continue;
      // Non-local beats should prioritize niche/official/newsletter sources, not consume budget on local-only feeds
      if (!gap.is_local && src.tier_bucket === "tier_1_local_outlet" && src.domain === "local_news") {
        continue;
      }
      const byBeat = src.beat_ids.some((id) => matchingBeatIds.has(id));
      const byMetro =
        gap.is_local &&
        Boolean(gap.city_key) &&
        Boolean(src.metro_key) &&
        (src.metro_key.toLowerCase().includes(gap.city_key) || gap.city_key.includes(src.metro_key.toLowerCase()));
      if (byBeat || byMetro) {
        seenKeys.add(src.key);
        matched.push(src);
      }
    }
  }

  // Strictly sort by tier order: local_outlet -> official_niche -> public_newsletter -> search_fallback
  matched.sort(
    (a, b) => SOURCE_TIER_ORDER.indexOf(a.tier_bucket) - SOURCE_TIER_ORDER.indexOf(b.tier_bucket)
  );
  return matched;
}

/**
 * Execute two-layer gap retrieval for gap beats ONLY.
 * Returns extra PoolItems (headline+snippet+source+date+link, full_text_allowed=false) + telemetry.
 */
export async function runTwoLayerGapRetrieval(
  basePoolItems: PoolItem[],
  blueprint: Blueprint,
  options: GapRetrievalOptions
): Promise<{ items: PoolItem[]; telemetry: GapRetrievalTelemetry; assessments: BeatGapAssessment[] }> {
  const mode = resolveGapRetrievalFlag(options.mode);
  const packs = options.packs || [];
  const freshThreshold = options.freshThreshold ?? 2;
  const maxFetchesPerBuild = options.maxFetchesPerBuild ?? 8;
  const maxFetchesPerBeat = options.maxFetchesPerBeat ?? 3;
  const timeoutMs = options.timeoutMs ?? 3500;
  const dayIso = new Date(options.nowMs).toISOString().slice(0, 10);

  const assessments = assessBeatGaps(basePoolItems, blueprint, options.nowMs, freshThreshold, packs);
  const gapBeats = assessments.filter((a) => a.is_gap);

  const tierMix: Record<SourceTierBucket, number> = {
    tier_1_local_outlet: 0,
    tier_2_official_niche: 0,
    tier_3_public_newsletter: 0,
    tier_4_search_fallback: 0,
  };

  const telemetry: GapRetrievalTelemetry = {
    mode,
    beats_assessed: assessments.length,
    gap_beats_detected: gapBeats.map((g) => g.beat),
    fetch_count: 0,
    cache_hits: 0,
    timeouts: 0,
    total_latency_ms: 0,
    items_added: 0,
    source_tier_mix: tierMix,
  };

  if (mode === "off" || gapBeats.length === 0 || packs.length === 0) {
    return { items: [], telemetry, assessments };
  }

  const offlineBySourceKey = new Map<string, PoolItem[]>();
  for (const it of options.offlinePackItems || []) {
    const k = it.source_key || "";
    if (!k) continue;
    const arr = offlineBySourceKey.get(k) || [];
    arr.push({
      ...it,
      full_text_allowed: false,
    });
    offlineBySourceKey.set(k, arr);
  }

  const added: PoolItem[] = [];
  const seenUrls = new Set(basePoolItems.map((it) => (it.url || "").trim().toLowerCase()));
  const startedAll = Date.now();

  for (const gap of gapBeats) {
    if (telemetry.fetch_count >= maxFetchesPerBuild) break;
    const sources = matchPackSourcesForGapBeat(gap, packs);
    let beatFetches = 0;

    for (const src of sources) {
      if (telemetry.fetch_count >= maxFetchesPerBuild || beatFetches >= maxFetchesPerBeat) break;
      const cacheKey = `${src.key}|${gap.city_key || "global"}|${dayIso}`;
      let fetchedItems: PoolItem[] = [];

      const cached = gapCache.get(cacheKey);
      if (cached) {
        telemetry.cache_hits += 1;
        fetchedItems = cached.items;
      } else {
        telemetry.fetch_count += 1;
        const t0 = Date.now();
        try {
          if (mode === "pack_offline") {
            fetchedItems = offlineBySourceKey.get(src.key) || [];
          } else if (mode === "live_flagged" && options.fetcher) {
            fetchedItems = await Promise.race([
              options.fetcher(src, timeoutMs),
              new Promise<PoolItem[]>((_, reject) =>
                setTimeout(() => reject(new Error("gap_fetch_timeout")), timeoutMs)
              ),
            ]);
          }
          // Enforce headline+snippet+source+date+link only AND filter for actual beat relevance (never inject off-topic noise!)
          const distinctive = gap.is_local
            ? gap.city_key.length >= 3
              ? [gap.city_key]
              : []
            : extractDistinctiveBeatTerms(gap.beat.toLowerCase());
          const srcPack = packs.find((p) => p.sources.some((s) => s.key === src.key));
          const packBeatKws = (srcPack?.beats || [])
            .filter((b) => src.beat_ids.includes(b.beat_id))
            .flatMap((b) => b.keywords.map((k) => k.toLowerCase()));
          const packEntTerms = (srcPack?.entities || [])
            .filter((e) => e.domain === src.domain)
            .flatMap((e) => [e.canonical.toLowerCase(), ...e.aliases.map((a) => a.toLowerCase())]);
          fetchedItems = fetchedItems
            .filter((it) => {
              const hay = `${it.title} ${it.snippet || ""} ${it.geo_tag || ""}`.toLowerCase();
              if (gap.is_local) {
                return gap.city_key.length >= 3 && (boundedMatch(hay, gap.city_key) || (src.geo_tag || "").toLowerCase().includes(gap.city_key));
              }
              return (
                boundedMatch(hay, gap.beat.toLowerCase()) ||
                distinctive.some((t) => boundedMatch(hay, t)) ||
                packBeatKws.some((kw) => boundedMatch(hay, kw)) ||
                packEntTerms.some((et) => boundedMatch(hay, et))
              );
            })
            .map((it) => ({
              ...it,
              full_text_allowed: false,
              interest_tag: it.interest_tag || gap.beat,
              ...(src.geo_tag && !it.geo_tag ? { geo_tag: src.geo_tag } : {}),
            }));
          gapCache.set(cacheKey, { items: fetchedItems, tier_bucket: src.tier_bucket });
        } catch (err) {
          if (err instanceof Error && err.message === "gap_fetch_timeout") {
            telemetry.timeouts += 1;
          }
          fetchedItems = [];
        } finally {
          telemetry.total_latency_ms += Date.now() - t0;
        }
      }

      let addedFromSrc = 0;
      for (const it of fetchedItems) {
        const uKey = (it.url || "").trim().toLowerCase();
        if (!uKey || seenUrls.has(uKey)) continue;
        seenUrls.add(uKey);
        added.push(it);
        tierMix[src.tier_bucket] += 1;
        addedFromSrc += 1;
      }
      if (addedFromSrc > 0) {
        beatFetches += 1;
      }
    }
  }

  telemetry.items_added = added.length;
  if (telemetry.total_latency_ms === 0) {
    telemetry.total_latency_ms = Date.now() - startedAll;
  }
  return { items: added, telemetry, assessments };
}
