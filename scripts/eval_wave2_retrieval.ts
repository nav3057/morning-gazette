/**
 * Wave 2 Offline Evaluator: Before vs After Two-Layer Gap Retrieval + P1/P2 Packs.
 *
 * Runs on the EXACT SAME frozen base pool (daily_pool-2026-12-30.json.gz + local_pool-2026-12-31.json.gz)
 * plus frozen pack snapshot (pack_pool_wave2.json.gz), measuring:
 *  - Per-beat coverage before/after
 *  - Relevant-candidate % vs 18.5% ceiling
 *  - Off-topic proxy before/after
 *  - Worst personas & P1/P2 golden personas
 *  - Fetch count / cache hits / timeouts / latency / source-tier mix
 *  - Trust hard gates (zero false-covered, zero dupes, zero exclusion leaks)
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  assessBeatGaps,
  clearGapRetrievalCache,
  runTwoLayerGapRetrieval,
  type DomainPackRegistry,
  type SourceTierBucket,
} from "../web/src/engine/gapRetrieval";
import { compileEditionFromPool } from "../web/src/engine/pipeline";
import { areNearDuplicateEvents } from "../web/src/engine/ranker/v0Ranker";
import { buildBlueprintFromResumeOrBio, finalizeBlueprint } from "../web/src/onboarding/resumePdf";
import type { DailyPool, Edition, PoolItem } from "../web/src/schema/blueprint";

interface EvalPersona {
  id: string;
  group: "fixed10" | "p1_golden" | "p2_golden";
  name: string;
  expectedCity: string;
  exclusions: string[];
  bio: string;
}

const FIXED10: EvalPersona[] = [
  { id: "F01_MinJun", group: "fixed10", name: "Min-Jun Park", expectedCity: "Pittsburgh", exclusions: [], bio: "I am a robotics PhD student in Pittsburgh, PA originally from Seoul, tracking industrial robotics, semiconductors, and Pittsburgh local news." },
  { id: "F02_Maya", group: "fixed10", name: "Maya Chen", expectedCity: "Seattle", exclusions: ["crypto"], bio: "Cloud infrastructure engineer in Seattle, WA tracking distributed systems, Pacific Northwest grid energy, and Seattle Mariners. No crypto." },
  { id: "F03_Jordan", group: "fixed10", name: "Jordan Ellis", expectedCity: "Denver", exclusions: [], bio: "Urban transit planner in Denver, CO tracking RTD light rail, Colorado water policy, and regional housing." },
  { id: "F04_Sarah", group: "fixed10", name: "Sarah Lindqvist", expectedCity: "Minneapolis", exclusions: [], bio: "Medical device regulatory specialist in Minneapolis, MN with a BS in Education, tracking FDA clearances and Minnesota Twins." },
  { id: "F05_Marcus", group: "fixed10", name: "Marcus Thompson", expectedCity: "Atlanta", exclusions: ["sports", "celebrity"], bio: "Supply chain manager in Atlanta, GA tracking freight logistics, port congestion, and ocean shipping. No sports, no celebrity gossip." },
  { id: "F06_Elena", group: "fixed10", name: "Elena Rodriguez", expectedCity: "Nashville", exclusions: [], bio: "I am a music-streaming analyst in Nashville, TN tracking streaming royalties, independent labels, and Nashville local news." },
  { id: "F07_Tom", group: "fixed10", name: "Tom Becker", expectedCity: "Kansas City", exclusions: [], bio: "Row-crop farmer in Kansas City, MO tracking grain prices, Midwest weather, and agricultural policy." },
  { id: "F08_Fiona", group: "fixed10", name: "Fiona MacLeod", expectedCity: "Edinburgh", exclusions: [], bio: "Renewable energy policy advisor in Edinburgh, UK tracking North Sea offshore wind, UK power grid policy, and Scottish energy." },
  { id: "F09_Camille", group: "fixed10", name: "Camille Dubois", expectedCity: "Montréal", exclusions: [], bio: "Biotech clinical trial coordinator in Montréal, CA tracking oncology trials, Canadian healthcare policy, and Montréal local news." },
  { id: "F10_Aroha", group: "fixed10", name: "Aroha Ngata", expectedCity: "Wellington", exclusions: [], bio: "Public-sector climate economist in Wellington, NZ tracking Pacific climate adaptation, emissions trading, and Wellington local news." },
];

function checkTrustDefects(p: EvalPersona, ed: Edition): number {
  let defects = 0;
  const allArts = ed.sections.flatMap((s) => s.articles);
  // 1. Cross-section dupes
  const urls = new Set<string>();
  const titles: string[] = [];
  for (const a of allArts) {
    const u = (a.url || "").toLowerCase();
    if (urls.has(u)) defects += 1;
    if (titles.some((t) => areNearDuplicateEvents(t, a.title))) defects += 1;
    urls.add(u);
    titles.push(a.title);
  }
  // 2. Exclusions
  for (const ex of p.exclusions) {
    const re = new RegExp(`\\b${ex.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    for (const a of allArts) {
      if (re.test(`${a.title} ${a.rss_summary} ${a.source}`)) defects += 1;
    }
  }
  // 3. Receipt false-covered check: every covered_interest must be in delivered matched_interests or WFP
  const matchedSet = new Set(allArts.flatMap((a) => a.matched_interests || []));
  for (const cov of ed.coverage_receipt?.covered_interests || []) {
    const wfpHit = (ed.major_world_events || []).some((w) =>
      `${w.title} ${w.source || ""}`.toLowerCase().includes(cov.replace(/\blocal\b/i, "").trim().toLowerCase())
    );
    if (!matchedSet.has(cov) && !wfpHit) defects += 1;
  }
  return defects;
}

function measureEditionRelevance(ed: Edition): { delivered: number; strictRel: number; relPct: number; offTopicPct: number; coveredBeats: number; totalBeats: number } {
  const allArts = ed.sections.flatMap((s) => s.articles);
  const delivered = allArts.length;
  const strictRel = allArts.filter((a) => (a.matched_interests?.length || 0) > 0).length;
  const relPct = delivered > 0 ? +((strictRel / delivered) * 100).toFixed(1) : 0;
  const offTopicPct = delivered > 0 ? +(((delivered - strictRel) / delivered) * 100).toFixed(1) : 0;
  const coveredBeats = ed.coverage_receipt?.covered_interests?.length || 0;
  const quietBeats = ed.coverage_receipt?.quiet_interests?.length || 0;
  return { delivered, strictRel, relPct, offTopicPct, coveredBeats, totalBeats: coveredBeats + quietBeats };
}

async function main() {
  const root = path.resolve(process.cwd(), "..");
  const pool = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(root, "logs/ranker/snapshots/daily_pool-2026-12-30.json.gz"))).toString("utf-8")
  ) as DailyPool;
  const localPool = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(root, "logs/ranker/snapshots/local_pool-2026-12-31.json.gz"))).toString("utf-8")
  ) as DailyPool;
  const packSnap = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(root, "logs/ranker/snapshots/pack_pool_wave2.json.gz"))).toString("utf-8")
  ) as { generated_at: string; items: Array<PoolItem & { source_key?: string; tier_bucket?: SourceTierBucket; pack_id?: string }> };

  const p1 = JSON.parse(fs.readFileSync(path.join(root, "registries/packs/p1_semiconductor_india.json"), "utf-8")) as DomainPackRegistry & {
    golden_personas: Array<{ id: string; name: string; expectedCity: string; exclusions: string[]; bio: string }>;
  };
  const p2 = JSON.parse(fs.readFileSync(path.join(root, "registries/packs/p2_agriculture_kc.json"), "utf-8")) as DomainPackRegistry & {
    golden_personas: Array<{ id: string; name: string; expectedCity: string; exclusions: string[]; bio: string }>;
  };
  const packs: DomainPackRegistry[] = [p1, p2];

  // Freeze nowMs to base snapshot time, and shift pack snapshot timestamps relative to nowMs
  // so offline pack items simulate same-day fresh retrieval on the frozen base snapshot!
  const nowMs = Math.max(Date.parse(pool.generated_at) || 0, Date.parse(localPool.generated_at) || 0);
  const packGenMs = Date.parse(packSnap.generated_at) || nowMs;
  const shiftMs = nowMs - packGenMs;
  const alignedPackItems = packSnap.items.map((it) => {
    const origT = Date.parse(it.published_at || "");
    const shiftedIso = Number.isFinite(origT)
      ? new Date(origT + shiftMs).toISOString()
      : new Date(nowMs - 6 * 3_600_000).toISOString();
    return { ...it, published_at: shiftedIso };
  });

  const allPersonas: EvalPersona[] = [
    ...FIXED10,
    ...p1.golden_personas.map((g) => ({ ...g, group: "p1_golden" as const })),
    ...p2.golden_personas.map((g) => ({ ...g, group: "p2_golden" as const })),
  ];

  const baseItems = [...localPool.items, ...pool.items];

  clearGapRetrievalCache();
  let totalFetches = 0;
  let totalCacheHits = 0;
  let totalTimeouts = 0;
  let totalLatencyMs = 0;
  const tierMixTotals: Record<SourceTierBucket, number> = {
    tier_1_local_outlet: 0,
    tier_2_official_niche: 0,
    tier_3_public_newsletter: 0,
    tier_4_search_fallback: 0,
  };

  let beforeDelivered = 0;
  let beforeRel = 0;
  let afterDelivered = 0;
  let afterRel = 0;
  let beforeCoveredBeats = 0;
  let afterCoveredBeats = 0;
  let totalBeatsAll = 0;
  let trustDefectsBefore = 0;
  let trustDefectsAfter = 0;

  let beforeCandTotal = 0;
  let beforeCandRel = 0;
  let afterCandTotal = 0;
  let afterCandRel = 0;

  const perPersonaRows: Array<{
    id: string;
    group: string;
    before_rel_pct: number;
    after_rel_pct: number;
    before_beats: string;
    after_beats: string;
    gap_items_added: number;
    trust_defects_after: number;
  }> = [];

  for (const p of allPersonas) {
    const { blueprint: rawBp } = await buildBlueprintFromResumeOrBio(p.bio, {
      readerName: p.name,
      refineWithGemini: false,
    });
    const bp = await finalizeBlueprint(rawBp, { rawText: p.bio });

    // Before (base pool only, gapRetrievalMode="off")
    const beforeEd = await compileEditionFromPool(pool, bp, {
      nowMs,
      fetchWeather: false,
      rankerMode: "off",
      retrievalMode: "local_pool",
      localPool,
      gapRetrievalMode: "off",
    });
    const bStats = measureEditionRelevance(beforeEd);
    trustDefectsBefore += checkTrustDefects(p, beforeEd);

    // Measure candidate-pool relevant density before vs after for this persona's beats
    const beforeGaps = assessBeatGaps(baseItems, bp, nowMs, 2, packs);
    const gapRes = await runTwoLayerGapRetrieval(baseItems, bp, {
      mode: "pack_offline",
      nowMs,
      packs,
      offlinePackItems: alignedPackItems,
    });
    const afterGaps = assessBeatGaps([...gapRes.items, ...baseItems], bp, nowMs, 2, packs);

    // Candidate density on section-domain candidates (capped 50/persona)
    const secDomains = new Set(bp.sections.flatMap((s) => s.source_domains));
    const baseDomainCands = baseItems.filter((it) => secDomains.has(it.domain)).slice(0, 50);
    const afterDomainCands = [...gapRes.items, ...baseDomainCands].slice(0, 50);
    const beatTerms = (bp.profile.checklist_interests || [])
      .flatMap((b) => b.toLowerCase().split(/[\s/&,-]+/))
      .filter((w) => w.length >= 4 && w !== "local" && w !== "news");
    const curCityLow = p.expectedCity.toLowerCase();
    const isCandRel = (it: PoolItem) => {
      const h = `${it.title} ${it.snippet || ""} ${it.geo_tag || ""}`.toLowerCase();
      return (curCityLow.length >= 3 && h.includes(curCityLow)) || beatTerms.some((t) => h.includes(t));
    };
    beforeCandTotal += baseDomainCands.length;
    beforeCandRel += baseDomainCands.filter(isCandRel).length;
    afterCandTotal += afterDomainCands.length;
    afterCandRel += afterDomainCands.filter(isCandRel).length;

    totalFetches += gapRes.telemetry.fetch_count;
    totalCacheHits += gapRes.telemetry.cache_hits;
    totalTimeouts += gapRes.telemetry.timeouts;
    totalLatencyMs += gapRes.telemetry.total_latency_ms;
    for (const tb of Object.keys(tierMixTotals) as SourceTierBucket[]) {
      tierMixTotals[tb] += gapRes.telemetry.source_tier_mix[tb];
    }

    // After (two-layer gap retrieval ON offline/flagged)
    const afterEd = await compileEditionFromPool(pool, bp, {
      nowMs,
      fetchWeather: false,
      rankerMode: "off",
      retrievalMode: "local_pool",
      localPool,
      gapRetrievalMode: "pack_offline",
      gapRetrievalPacks: packs,
      offlinePackItems: alignedPackItems,
    });
    const aStats = measureEditionRelevance(afterEd);
    const aDefects = checkTrustDefects(p, afterEd);
    trustDefectsAfter += aDefects;

    beforeDelivered += bStats.delivered;
    beforeRel += bStats.strictRel;
    afterDelivered += aStats.delivered;
    afterRel += aStats.strictRel;
    beforeCoveredBeats += beforeGaps.filter((g) => !g.is_gap).length;
    afterCoveredBeats += afterGaps.filter((g) => !g.is_gap).length;
    totalBeatsAll += beforeGaps.length;

    perPersonaRows.push({
      id: p.id,
      group: p.group,
      before_rel_pct: bStats.relPct,
      after_rel_pct: aStats.relPct,
      before_beats: `${beforeGaps.filter((g) => !g.is_gap).length}/${beforeGaps.length}`,
      after_beats: `${afterGaps.filter((g) => !g.is_gap).length}/${afterGaps.length}`,
      gap_items_added: gapRes.items.length,
      trust_defects_after: aDefects,
    });
  }

  const p2Rows = perPersonaRows.filter((r) => r.group === "p2_golden" || r.id === "F07_Tom");
  const p1Rows = perPersonaRows.filter((r) => r.group === "p1_golden");
  const report = {
    timestamp_iso: new Date().toISOString(),
    base_snapshot: "daily_pool-2026-12-30.json.gz + local_pool-2026-12-31.json.gz",
    pack_snapshot: "pack_pool_wave2.json.gz",
    personas_evaluated: allPersonas.length,
    before: {
      candidate_rel_pct: +((beforeCandRel / Math.max(1, beforeCandTotal)) * 100).toFixed(1),
      edition_rel_pct: +((beforeRel / Math.max(1, beforeDelivered)) * 100).toFixed(1),
      off_topic_proxy_pct: +(((beforeDelivered - beforeRel) / Math.max(1, beforeDelivered)) * 100).toFixed(1),
      beats_above_threshold: `${beforeCoveredBeats}/${totalBeatsAll}`,
      trust_defects: trustDefectsBefore,
    },
    after: {
      candidate_rel_pct: +((afterCandRel / Math.max(1, afterCandTotal)) * 100).toFixed(1),
      edition_rel_pct: +((afterRel / Math.max(1, afterDelivered)) * 100).toFixed(1),
      off_topic_proxy_pct: +(((afterDelivered - afterRel) / Math.max(1, afterDelivered)) * 100).toFixed(1),
      beats_above_threshold: `${afterCoveredBeats}/${totalBeatsAll}`,
      trust_defects: trustDefectsAfter,
    },
    p1_semiconductor_india_golden: {
      before_mean_rel_pct: +(p1Rows.reduce((s, r) => s + r.before_rel_pct, 0) / Math.max(1, p1Rows.length)).toFixed(1),
      after_mean_rel_pct: +(p1Rows.reduce((s, r) => s + r.after_rel_pct, 0) / Math.max(1, p1Rows.length)).toFixed(1),
      rows: p1Rows,
    },
    p2_agriculture_kc_worst_category: {
      before_mean_rel_pct: +(p2Rows.reduce((s, r) => s + r.before_rel_pct, 0) / Math.max(1, p2Rows.length)).toFixed(1),
      after_mean_rel_pct: +(p2Rows.reduce((s, r) => s + r.after_rel_pct, 0) / Math.max(1, p2Rows.length)).toFixed(1),
      rows: p2Rows,
    },
    fetch_telemetry: {
      fetch_count: totalFetches,
      cache_hits: totalCacheHits,
      timeouts: totalTimeouts,
      total_latency_ms: totalLatencyMs,
      source_tier_mix: tierMixTotals,
    },
  };

  fs.writeFileSync(path.join(root, "logs/ranker/eval_wave2_report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
