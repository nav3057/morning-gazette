import { describe, expect, it } from "vitest";
import { compileEditionFromPool, detectMajorWorldEvents } from "../engine/pipeline";
import { getLastBuildTelemetry } from "../engine/ranker/telemetry";
import { parseAiContextResponse } from "../onboarding/aiContextPrompt";
import { buildBlueprintFromResumeOrBio, finalizeBlueprint } from "../onboarding/resumePdf";
import { compileMorningAudioScript } from "../outputs/audioPlayer";
import type { DailyPool, PoolItem } from "../schema/blueprint";

const NOW_MS = Date.parse("2026-12-31T14:00:00Z");

function makeItem(overrides: Partial<PoolItem>): PoolItem {
  return {
    id: overrides.id || `item-${Math.random().toString(36).slice(2, 8)}`,
    title: overrides.title || "Generic Story",
    url: overrides.url || "https://example.com/news/story",
    source: overrides.source || "Reuters",
    domain: overrides.domain || "semiconductors",
    topic_key: overrides.topic_key || "semiconductors",
    tier: overrides.tier || "tier_1_primary",
    full_text_allowed: overrides.full_text_allowed ?? true,
    published_at: overrides.published_at || "2026-12-31T10:00:00Z",
    snippet: overrides.snippet || "Detailed factual reporting with concrete industry numbers and dates.",
    content_type: overrides.content_type || "article",
    corroborating_sources: overrides.corroborating_sources || [],
    ...overrides,
  };
}

describe("Wave 1: Live-path invocation trace & trust gates", () => {
  it("invokes quiet-beat ladder, caps borrowed L2 filler, filters non-article pages (incl. WFP), and emits invocation_trace", async () => {
    const { blueprint: rawBp } = await buildBlueprintFromResumeOrBio(
      "I am a robotics engineer living in Denver, CO. Previously worked in Austin, TX. Tracking industrial robotics and Denver local news.",
      { refineWithGemini: false }
    );
    const bp = await finalizeBlueprint(rawBp, {
      rawText:
        "I am a robotics engineer living in Denver, CO. Previously worked in Austin, TX. Tracking industrial robotics and Denver local news.",
    });

    // Past-city roots check: Denver is current, Austin is roots
    expect(bp.profile.cities.some((c) => /denver/i.test(c.name) && c.role === "current")).toBe(true);
    expect(bp.profile.cities.some((c) => /austin/i.test(c.name) && c.role === "roots")).toBe(true);

    const pool: DailyPool = {
      schema_version: "1.0",
      generated_at: "2026-12-31T14:00:00Z",
      date: "2026-12-31",
      domains: {},
      items: [
        makeItem({
          id: "rob-1",
          title: "ABB launches next-gen industrial robotics assembly line for EV plants",
          url: "https://reuters.com/tech/abb-robotics-ev",
          domain: "robotics_autonomy",
          topic_key: "robotics_autonomy",
        }),
        makeItem({
          id: "non-art-1",
          title: "NVDA Stock Price & Overview — Live Stock Quote",
          url: "https://finance.example.com/quote/NVDA",
          domain: "world_markets",
          topic_key: "world_markets",
        }),
        makeItem({
          id: "collision-1",
          title: "Autonomous security SOC platform blocks phishing and ransomware threats",
          url: "https://cyber.example.com/autonomous-soc-siem",
          domain: "robotics_autonomy",
          topic_key: "robotics_autonomy",
        }),
        makeItem({
          id: "den-1",
          title: "Denver city council approves new transit corridor funding for 2027",
          url: "https://denverpost.com/2026/12/31/denver-transit-corridor",
          source: "The Denver Post",
          domain: "local_news",
          topic_key: "local_news",
          geo_tag: "Denver, CO",
        }),
        makeItem({
          id: "den-2",
          title: "Denver airport expands regional rail shuttle schedule ahead of winter peak",
          url: "https://cpr.org/2026/12/31/denver-airport-rail",
          source: "Colorado Public Radio",
          domain: "local_news",
          topic_key: "local_news",
          geo_tag: "Denver, CO",
        }),
      ],
      podcasts: [],
      market_quotes: {},
      stats: { feed_count: 5, ok_feeds: 5, failed_feeds: 0, item_count: 5, podcast_count: 0, domain_count: 3 },
    };

    const ed = await compileEditionFromPool(pool, bp, {
      nowMs: NOW_MS,
      fetchWeather: false,
      rankerMode: "off",
      retrievalMode: "off",
    });

    const telem = getLastBuildTelemetry();
    expect(telem?.invocation_trace).toBeDefined();
    expect(telem!.invocation_trace!.quiet_beat_ladder_calls).toBeGreaterThan(0);
    expect(telem!.invocation_trace!.no_reader_sanitized).toBe(true);
    expect(telem!.invocation_trace!.roots_cities_count).toBeGreaterThanOrEqual(1);
    expect(telem!.invocation_trace!.receipt_delivered_story_count).toBeGreaterThan(0);

    // No-Reader invariant across edition & audio script
    expect(ed.reader_name).toBe("");
    const audio = compileMorningAudioScript(ed, "executive_5m");
    expect(audio.scriptText).not.toMatch(/Good morning,\s*(?:Reader|\.)/i);
    expect(audio.scriptText).toMatch(/^Good morning\./);

    // Non-article page excluded from WFP as well
    const wfp = detectMajorWorldEvents(
      [
        makeItem({
          id: "wfp-quote",
          title: "AAPL Stock Price Today (AAPL) — Live Stock Quote",
          url: "https://market.example.com/quote/AAPL",
          domain: "world_markets",
          corroborating_sources: [
            { source: "Bloomberg", title: "AAPL Stock Price Today", url: "https://b.com/q" },
            { source: "FT", title: "AAPL Stock Price Today", url: "https://ft.com/q" },
          ],
        }),
      ],
      NOW_MS
    );
    expect(wfp).toHaveLength(0);
  });

  it("strips NON_TICKER_ACRONYMS globally across AI Prompt JSON and finalizeBlueprint", async () => {
    const aiBp = parseAiContextResponse(
      JSON.stringify({
        name: "Reader",
        role: "Metals Analyst",
        field: "Commodities",
        cities: ["London, UK"],
        watchlist: ["LME", "US", "RBA", "SHEL", "RIO"],
        interests: ["copper markets", "London local"],
      })
    );
    expect(aiBp.blueprint?.profile.watchlist).toEqual(["SHEL", "RIO"]);

    // Even if mutated before finalizeBlueprint, finalizeBlueprint strips junk acronyms
    aiBp.blueprint!.profile.watchlist.push("ECB", "FDA", "GDP");
    const finalized = await finalizeBlueprint(aiBp.blueprint!, { rawText: "Metals analyst in London, UK" });
    expect(finalized.profile.watchlist).toEqual(["SHEL", "RIO"]);
  });

  it("does not poison cross-section dedupe when a 1-story local_news section is dropped", async () => {
    const { blueprint: rawBp } = await buildBlueprintFromResumeOrBio(
      "I am a semiconductor engineer in Austin, TX tracking semiconductors and Austin local news.",
      { refineWithGemini: false }
    );
    const bp = await finalizeBlueprint(rawBp, {
      rawText: "I am a semiconductor engineer in Austin, TX tracking semiconductors and Austin local news.",
    });

    const sharedStory = makeItem({
      id: "austin-fab-1",
      title: "Samsung expands Austin semiconductor wafer fab equipment orders for 2027",
      url: "https://reuters.com/tech/samsung-austin-fab-2027",
      domain: "semiconductors",
      topic_key: "semiconductors",
      geo_tag: "Austin, TX",
    });

    const pool: DailyPool = {
      schema_version: "1.0",
      generated_at: "2026-12-31T14:00:00Z",
      date: "2026-12-31",
      domains: {},
      items: [sharedStory],
      podcasts: [],
      market_quotes: {},
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 1, podcast_count: 0, domain_count: 1 },
    };

    const ed = await compileEditionFromPool(pool, bp, {
      nowMs: NOW_MS,
      fetchWeather: false,
      rankerMode: "off",
      retrievalMode: "off",
    });

    // local_news had only 1 story so it was dropped, but the story MUST still appear in the semiconductor section!
    const allUrls = ed.sections.flatMap((s) => s.articles.map((a) => a.url));
    expect(allUrls).toContain(sharedStory.url);
    expect(ed.sections.some((s) => s.slug === "local_news")).toBe(false);
  });
});
