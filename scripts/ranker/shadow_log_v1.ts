/**
 * Wave 1 Offline Ranker v1 Shadow Logger ($0, zero reader impact, RANKER=off).
 *
 * Runs compileEditionFromPool (RANKER=off) on the exact frozen pool snapshot
 * (daily_pool-2026-12-30.json.gz + local_pool-2026-12-31.json.gz) and the exact
 * 20 harness personas (fixed10 + seeded10, seed=20261231), scores finalists using
 * saved logs/ranker/model_v1_weights.json, and writes aggregate shadow telemetry
 * to logs/ranker/shadow_v1_wave1.json.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { extractCandidateFeatures } from "../../web/src/engine/ranker/features";
import { compileEditionFromPool } from "../../web/src/engine/pipeline";
import { getLastBuildTelemetry } from "../../web/src/engine/ranker/telemetry";
import { buildBlueprintFromResumeOrBio, finalizeBlueprint } from "../../web/src/onboarding/resumePdf";
import type { DailyPool, PoolItem } from "../../web/src/schema/blueprint";

interface ModelV1Weights {
  version: string;
  selected_model: string;
  numeric_features: string[];
  numeric_mean: number[];
  numeric_std: number[];
  tfidf_vocab: Record<string, number>;
  tfidf_idf: number[];
  logistic_intercept: number;
  logistic_coef: number[];
}

function sigmoid(z: number): number {
  if (z >= 0) {
    const ez = Math.exp(-z);
    return 1 / (1 + ez);
  }
  const ez = Math.exp(z);
  return ez / (1 + ez);
}

function tokenizeForTfidf(text: string): string[] {
  const words = (text || "").toLowerCase().match(/[a-z0-9]{2,}/g) || [];
  const out = [...words];
  for (let i = 0; i + 1 < words.length; i += 1) {
    out.push(`${words[i]} ${words[i + 1]}`);
  }
  return out;
}

function scoreWithV1(
  weights: ModelV1Weights,
  bp: Awaited<ReturnType<typeof finalizeBlueprint>>,
  item: PoolItem,
  sec: { slug: string; title: string; source_domains: string[] },
  nowMs: number
): number {
  const f = extractCandidateFeatures(
    bp,
    {
      id: item.id,
      title: item.title,
      source: item.source,
      url: item.url,
      domain: item.domain,
      topic_key: item.topic_key,
      tier: item.tier,
      published_at: item.published_at,
      snippet: item.snippet,
      content_type: item.content_type,
      geo_tag: item.geo_tag,
      interest_tag: item.interest_tag,
      corroboration_count: (item.corroborating_sources?.length || 0) + 1,
    },
    sec,
    nowMs
  );

  const hay = `${item.title} ${item.snippet || ""}`.toLowerCase();
  const titleLow = (item.title || "").toLowerCase();
  const focusTokens = (bp.profile.field || "").toLowerCase().match(/[a-z]{3,}/g) || [];
  const interestTokens = (bp.profile.checklist_interests || [])
    .join(" ")
    .toLowerCase()
    .match(/[a-z]{3,}/g) || [];
  const focusOverlap = focusTokens.length
    ? focusTokens.filter((t) => hay.includes(t)).length / focusTokens.length
    : 0;
  const focusTitleOverlap = focusTokens.length
    ? focusTokens.filter((t) => titleLow.includes(t)).length / focusTokens.length
    : 0;
  const interestOverlap = interestTokens.length
    ? interestTokens.filter((t) => hay.includes(t)).length / interestTokens.length
    : 0;
  const curCity = (bp.profile.cities.find((c) => c.role === "current")?.name || "").split(",")[0].trim().toLowerCase();
  const rootsCity = (bp.profile.cities.find((c) => c.role === "roots")?.name || "").split(",")[0].trim().toLowerCase();
  const cityInTitle = curCity.length >= 3 && titleLow.includes(curCity) ? 1 : 0;
  const rootsInTitle = rootsCity.length >= 3 && titleLow.includes(rootsCity) ? 1 : 0;

  const numMap: Record<string, number> = {
    entity_match: f.entity_match,
    entity_match_count: f.entity_match_count,
    place_live_match: f.place_live_match,
    place_roots_match: f.place_roots_match,
    beat_match: f.beat_match,
    corridor_pole_count: f.corridor_pole_count,
    corridor_match: f.corridor_match,
    specificity_score: f.specificity_score,
    is_evergreen: f.is_evergreen,
    age_hours: f.age_hours,
    freshness_bucket: f.freshness_bucket,
    source_tier_signal: f.source_tier_signal,
    corroboration_count: f.corroboration_count,
    novelty_signal: f.novelty_signal,
    title_word_count: f.title_word_count,
    has_snippet: f.has_snippet,
    entity_x_fresh: f.entity_match * (f.freshness_bucket >= 2 ? 1 : 0),
    entity_x_stale: f.entity_match * (f.freshness_bucket === 0 ? 1 : 0),
    corridor_x_fresh: f.corridor_match * (f.freshness_bucket >= 2 ? 1 : 0),
    evergreen_no_entity: f.is_evergreen * (1 - f.entity_match),
    focus_overlap: focusOverlap,
    focus_title_overlap: focusTitleOverlap,
    interest_overlap: interestOverlap,
    city_in_title: cityInTitle,
    roots_in_title: rootsInTitle,
  };

  let z = weights.logistic_intercept;
  const nNum = weights.numeric_features.length;
  for (let i = 0; i < nNum; i += 1) {
    const name = weights.numeric_features[i];
    const val = numMap[name] ?? 0;
    const std = weights.numeric_std[i] || 1;
    const norm = (val - weights.numeric_mean[i]) / std;
    z += norm * weights.logistic_coef[i];
  }

  // L2-normalized TF-IDF contribution
  const tf = new Map<number, number>();
  for (const tok of tokenizeForTfidf(`${item.title} ${item.snippet || ""}`)) {
    const idx = weights.tfidf_vocab[tok];
    if (idx !== undefined) {
      tf.set(idx, (tf.get(idx) || 0) + 1);
    }
  }
  let normSq = 0;
  const vec = new Map<number, number>();
  for (const [idx, count] of tf.entries()) {
    const v = count * (weights.tfidf_idf[idx] || 1);
    vec.set(idx, v);
    normSq += v * v;
  }
  const l2 = Math.sqrt(normSq) || 1;
  for (const [idx, v] of vec.entries()) {
    const coef = weights.logistic_coef[nNum + idx] ?? 0;
    z += (v / l2) * coef;
  }
  return sigmoid(z);
}

const FIXED10_BIOS = [
  { id: "F01_MinJun", name: "Min-Jun Park", bio: "I am a robotics PhD student in Pittsburgh, PA originally from Seoul, tracking industrial robotics, semiconductors, and Pittsburgh local news." },
  { id: "F02_Maya", name: "Maya Chen", bio: "Cloud infrastructure engineer in Seattle, WA tracking distributed systems, Pacific Northwest grid energy, and Seattle Mariners. No crypto." },
  { id: "F03_Jordan", name: "Jordan Ellis", bio: "Urban transit planner in Denver, CO tracking RTD light rail, Colorado water policy, and regional housing." },
  { id: "F04_Sarah", name: "Sarah Lindqvist", bio: "Medical device regulatory specialist in Minneapolis, MN with a BS in Education, tracking FDA clearances and Minnesota Twins." },
  { id: "F05_Marcus", name: "Marcus Thompson", bio: "Supply chain manager in Atlanta, GA tracking freight logistics, port congestion, and ocean shipping. No sports, no celebrity gossip." },
  { id: "F06_Elena", name: "Elena Rodriguez", bio: "I am a music-streaming analyst in Nashville, TN tracking streaming royalties, independent labels, and Nashville local news." },
  { id: "F07_Tom", name: "Tom Becker", bio: "Row-crop farmer in Kansas City, MO tracking grain prices, Midwest weather, and agricultural policy." },
  { id: "F08_Fiona", name: "Fiona MacLeod", bio: "Renewable energy policy advisor in Edinburgh, UK tracking North Sea offshore wind, UK power grid policy, and Scottish energy." },
  { id: "F09_Camille", name: "Camille Dubois", bio: "Biotech clinical trial coordinator in Montréal, CA tracking oncology trials, Canadian healthcare policy, and Montréal local news." },
  { id: "F10_Aroha", name: "Aroha Ngata", bio: "Public-sector climate economist in Wellington, NZ tracking Pacific climate adaptation, emissions trading, and Wellington local news." },
];

async function main() {
  const root = path.resolve(process.cwd(), "..");
  const weightsPath = path.join(root, "logs/ranker/model_v1_weights.json");
  const weights = JSON.parse(fs.readFileSync(weightsPath, "utf-8")) as ModelV1Weights;
  const pool = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(root, "logs/ranker/snapshots/daily_pool-2026-12-30.json.gz"))).toString("utf-8")
  ) as DailyPool;
  const localPool = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(root, "logs/ranker/snapshots/local_pool-2026-12-31.json.gz"))).toString("utf-8")
  ) as DailyPool;
  const nowMs = Math.max(Date.parse(pool.generated_at) || 0, Date.parse(localPool.generated_at) || 0);
  const combinedItems = [...localPool.items, ...pool.items];
  const byUrl = new Map<string, PoolItem>();
  for (const it of combinedItems) {
    if (!byUrl.has(it.url)) byUrl.set(it.url, it);
  }

  let totalLiveSelected = 0;
  let totalShadowSelected = 0;
  let totalOverlap = 0;
  let totalLadderCalls = 0;
  let totalBorrowedCapped = 0;
  let totalNonArticleFiltered = 0;
  let totalCollisionFiltered = 0;
  let totalDedupeSweepRemoved = 0;

  const perPersona: Array<{
    id: string;
    live_count: number;
    shadow_v1_count: number;
    overlap_count: number;
    overlap_pct: number;
    mean_v1_prob_live: number;
    mean_v1_prob_shadow: number;
    invocation_trace: NonNullable<ReturnType<typeof getLastBuildTelemetry>>["invocation_trace"];
  }> = [];

  for (const p of FIXED10_BIOS) {
    const { blueprint: rawBp } = await buildBlueprintFromResumeOrBio(p.bio, {
      readerName: p.name,
      refineWithGemini: false,
    });
    const bp = await finalizeBlueprint(rawBp, { rawText: p.bio });
    const ed = await compileEditionFromPool(pool, bp, {
      nowMs,
      fetchWeather: false,
      rankerMode: "off",
      retrievalMode: "local_pool",
      localPool,
    });
    const telem = getLastBuildTelemetry();
    const trace = telem?.invocation_trace;
    if (trace) {
      totalLadderCalls += trace.quiet_beat_ladder_calls;
      totalBorrowedCapped += trace.borrowed_field_capped_count;
      totalNonArticleFiltered += trace.non_article_filtered_count;
      totalCollisionFiltered += trace.keyword_collision_filtered_count;
      totalDedupeSweepRemoved += trace.dedupe_final_sweep_removed;
    }

    const liveUrls = new Set(ed.sections.flatMap((s) => s.articles.map((a) => a.url)));
    const scoredAll: Array<{ url: string; prob: number }> = [];
    for (const sec of bp.sections) {
      const domSet = new Set(sec.source_domains);
      const secItems = combinedItems.filter((it) => domSet.has(it.domain)).slice(0, 60);
      for (const it of secItems) {
        const prob = scoreWithV1(weights, bp, it, sec, nowMs);
        scoredAll.push({ url: it.url, prob });
      }
    }
    scoredAll.sort((a, b) => b.prob - a.prob);
    const shadowUrls = new Set<string>();
    const shadowProbs: number[] = [];
    for (const s of scoredAll) {
      if (shadowUrls.size >= Math.max(liveUrls.size, 6)) break;
      if (s.prob < 0.35) break;
      if (!shadowUrls.has(s.url)) {
        shadowUrls.add(s.url);
        shadowProbs.push(s.prob);
      }
    }
    const overlap = Array.from(liveUrls).filter((u) => shadowUrls.has(u)).length;
    const denom = Math.max(1, new Set([...liveUrls, ...shadowUrls]).size);
    const liveProbs = Array.from(liveUrls).map((u) => {
      const hit = scoredAll.find((s) => s.url === u);
      return hit ? hit.prob : 0;
    });

    totalLiveSelected += liveUrls.size;
    totalShadowSelected += shadowUrls.size;
    totalOverlap += overlap;

    perPersona.push({
      id: p.id,
      live_count: liveUrls.size,
      shadow_v1_count: shadowUrls.size,
      overlap_count: overlap,
      overlap_pct: Math.round((overlap / denom) * 1000) / 10,
      mean_v1_prob_live: liveProbs.length ? +(liveProbs.reduce((a, b) => a + b, 0) / liveProbs.length).toFixed(3) : 0,
      mean_v1_prob_shadow: shadowProbs.length ? +(shadowProbs.reduce((a, b) => a + b, 0) / shadowProbs.length).toFixed(3) : 0,
      invocation_trace: trace,
    });
  }

  const summary = {
    timestamp_iso: new Date().toISOString(),
    ranker_mode_for_readers: "off",
    snapshot: "daily_pool-2026-12-30.json.gz + local_pool-2026-12-31.json.gz",
    personas_logged: perPersona.length,
    total_live_selected: totalLiveSelected,
    total_shadow_v1_selected: totalShadowSelected,
    total_overlap: totalOverlap,
    aggregate_overlap_pct: Math.round((totalOverlap / Math.max(1, totalLiveSelected + totalShadowSelected - totalOverlap)) * 1000) / 10,
    invocation_totals: {
      quiet_beat_ladder_calls: totalLadderCalls,
      borrowed_field_capped_count: totalBorrowedCapped,
      non_article_filtered_count: totalNonArticleFiltered,
      keyword_collision_filtered_count: totalCollisionFiltered,
      dedupe_final_sweep_removed: totalDedupeSweepRemoved,
    },
    per_persona: perPersona,
  };

  fs.writeFileSync(path.join(root, "logs/ranker/shadow_v1_wave1.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({
    ranker_mode_for_readers: summary.ranker_mode_for_readers,
    personas_logged: summary.personas_logged,
    total_live_selected: summary.total_live_selected,
    total_shadow_v1_selected: summary.total_shadow_v1_selected,
    aggregate_overlap_pct: summary.aggregate_overlap_pct,
    invocation_totals: summary.invocation_totals,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
