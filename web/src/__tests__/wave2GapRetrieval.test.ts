import { describe, expect, it } from "vitest";
import {
  assessBeatGaps,
  clearGapRetrievalCache,
  resolveGapRetrievalFlag,
  runTwoLayerGapRetrieval,
  type DomainPackRegistry,
} from "../engine/gapRetrieval";
import { buildBlueprintFromResumeOrBio, finalizeBlueprint } from "../onboarding/resumePdf";
import type { PoolItem } from "../schema/blueprint";

const NOW_MS = Date.parse("2026-12-31T14:00:00Z");

const MOCK_PACK: DomainPackRegistry = {
  schema_version: "1.0",
  pack_id: "test_ag_pack",
  name: "Test Agriculture Pack",
  description: "Test pack",
  beats: [
    {
      beat_id: "grain_markets",
      label: "Grain Prices",
      domain: "climate_earth",
      keywords: ["grain", "corn", "soybean", "usda", "wheat"],
    },
    {
      beat_id: "kc_local",
      label: "Kansas City Local",
      domain: "local_news",
      keywords: ["kansas city", "missouri"],
    },
  ],
  entities: [
    { id: "usda", canonical: "USDA", aliases: ["wasde"], domain: "climate_earth" },
  ],
  exclusions: [],
  sources: [
    {
      key: "src_search_4",
      source: "GDELT Grain",
      url: "https://api.gdeltproject.org/test",
      tier_bucket: "tier_4_search_fallback",
      tier: "tier_2_trade",
      domain: "climate_earth",
      geo_tag: "",
      metro_key: "",
      beat_ids: ["grain_markets"],
      full_text_allowed: false,
    },
    {
      key: "src_newsletter_3",
      source: "farmdoc daily",
      url: "https://farmdoc.example.com/feed",
      tier_bucket: "tier_3_public_newsletter",
      tier: "tier_1_primary",
      domain: "climate_earth",
      geo_tag: "",
      metro_key: "",
      beat_ids: ["grain_markets"],
      full_text_allowed: false,
    },
    {
      key: "src_official_2",
      source: "USDA News",
      url: "https://usda.gov/rss",
      tier_bucket: "tier_2_official_niche",
      tier: "tier_1_primary",
      domain: "climate_earth",
      geo_tag: "",
      metro_key: "",
      beat_ids: ["grain_markets"],
      full_text_allowed: false,
    },
    {
      key: "src_local_1",
      source: "The Beacon KC",
      url: "https://kcbeacon.org/feed",
      tier_bucket: "tier_1_local_outlet",
      tier: "tier_1_primary",
      domain: "local_news",
      geo_tag: "Kansas City, MO",
      metro_key: "kansas city",
      beat_ids: ["kc_local"],
      full_text_allowed: false,
    },
  ],
};

function makePoolItem(id: string, title: string, url: string, domain = "climate_earth"): PoolItem {
  return {
    id,
    title,
    url,
    source: "Test Wire",
    domain,
    topic_key: domain,
    tier: "tier_1_primary",
    full_text_allowed: false,
    published_at: "2026-12-31T10:00:00Z",
    snippet: title,
    content_type: "article",
    corroborating_sources: [],
  };
}

describe("Wave 2: Two-layer gap retrieval", () => {
  it("defaults GAP_RETRIEVAL flag to off", () => {
    expect(resolveGapRetrievalFlag()).toBe("off");
  });

  it("fires ONLY for beats below fresh-relevant threshold and respects tier order + cache + fetch cap", async () => {
    clearGapRetrievalCache();
    const { blueprint: rawBp } = await buildBlueprintFromResumeOrBio(
      "Row-crop farmer in Kansas City, MO tracking grain prices and Kansas City local news.",
      { refineWithGemini: false }
    );
    const bp = await finalizeBlueprint(rawBp, {
      rawText: "Row-crop farmer in Kansas City, MO tracking grain prices and Kansas City local news.",
    });

    // Base pool already has 2 fresh Kansas City local items, but 0 grain price items!
    const basePool: PoolItem[] = [
      makePoolItem("kc-1", "Kansas City approves streetcar extension budget", "https://kc.example/1", "local_news"),
      makePoolItem("kc-2", "Kansas City winter water main repairs underway", "https://kc.example/2", "local_news"),
    ];

    const assessments = assessBeatGaps(basePool, bp, NOW_MS, 2, [MOCK_PACK]);
    const kcAssessment = assessments.find((a) => /kansas city local/i.test(a.beat));
    const grainAssessment = assessments.find((a) => /grain/i.test(a.beat));
    expect(kcAssessment?.is_gap).toBe(false);
    expect(grainAssessment?.is_gap).toBe(true);

    const fetchOrder: string[] = [];
    const res1 = await runTwoLayerGapRetrieval(basePool, bp, {
      mode: "live_flagged",
      nowMs: NOW_MS,
      packs: [MOCK_PACK],
      maxFetchesPerBeat: 2,
      maxFetchesPerBuild: 4,
      fetcher: async (src) => {
        fetchOrder.push(src.tier_bucket);
        return [makePoolItem(`g-${src.key}`, `USDA corn and grain report from ${src.source}`, `https://ag.example/${src.key}`)];
      },
    });

    // Must follow strict tier order: tier_2_official_niche BEFORE tier_3_public_newsletter (and cap at 2 per beat, skipping tier_4!)
    expect(fetchOrder).toEqual(["tier_2_official_niche", "tier_3_public_newsletter"]);
    expect(res1.telemetry.fetch_count).toBe(2);
    expect(res1.telemetry.cache_hits).toBe(0);
    expect(res1.items).toHaveLength(2);
    expect(res1.items.every((it) => it.full_text_allowed === false)).toBe(true);

    // Second call on same beat+city+day hits cache with 0 new fetches!
    const res2 = await runTwoLayerGapRetrieval(basePool, bp, {
      mode: "live_flagged",
      nowMs: NOW_MS,
      packs: [MOCK_PACK],
      maxFetchesPerBeat: 2,
      fetcher: async () => {
        throw new Error("should not fetch when cached");
      },
    });
    expect(res2.telemetry.fetch_count).toBe(0);
    expect(res2.telemetry.cache_hits).toBe(2);
    expect(res2.items).toHaveLength(2);
  });

  it("handles fetch timeout gracefully => honest thin without throwing", async () => {
    clearGapRetrievalCache();
    const { blueprint: rawBp } = await buildBlueprintFromResumeOrBio(
      "Row-crop farmer in Kansas City, MO tracking grain prices.",
      { refineWithGemini: false }
    );
    const bp = await finalizeBlueprint(rawBp, {
      rawText: "Row-crop farmer in Kansas City, MO tracking grain prices.",
    });

    const res = await runTwoLayerGapRetrieval([], bp, {
      mode: "live_flagged",
      nowMs: NOW_MS,
      packs: [MOCK_PACK],
      timeoutMs: 30,
      maxFetchesPerBeat: 1,
      maxFetchesPerBuild: 1,
      fetcher: async () => new Promise<PoolItem[]>(() => {}), // never resolves
    });

    expect(res.telemetry.timeouts).toBe(1);
    expect(res.items).toHaveLength(0);
  });
});
