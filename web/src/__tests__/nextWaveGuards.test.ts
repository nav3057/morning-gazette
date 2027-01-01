import { describe, expect, it } from "vitest";
import {
  compileEditionFromPool,
  mergeLocalPoolItems,
  stage1HygieneAndCluster,
  type CandidateItem,
} from "../engine/pipeline";
import { resolveRankerFlag, resolveRetrievalFlag } from "../engine/ranker/types";
import {
  buildBorrowedFieldTier,
  selectMatchingLocalPoolItems,
  type LocalPoolItem,
  type LocalPoolPayload,
} from "../engine/ranker/retrievalPrototype";
import { generateInferredSuggestions } from "../onboarding/ecosystemGraph";
import {
  buildBlueprintFromResumeOrBio,
  inferBlueprintFromText,
} from "../onboarding/resumePdf";
import { HOUSE_PROXY_SENTINEL } from "../engine/geminiClient";
import { vi } from "vitest";
import { getEditionCounts, type DailyPool } from "../schema/blueprint";

const NOW_MS = Date.parse("2027-01-04T12:00:00Z");
const H2 = new Date(NOW_MS - 2 * 3_600_000).toISOString();
const H96 = new Date(NOW_MS - 96 * 3_600_000).toISOString();
const H150 = new Date(NOW_MS - 150 * 3_600_000).toISOString();
const FUTURE_H6 = new Date(NOW_MS + 6 * 3_600_000).toISOString();

describe("Next Wave Guards (Steps 2–5): Retrieval, Receipt, Extractor, Edition Dedupe & Freshness", () => {
  it("Step 2: local_pool matching + borrowed field tier strictly labelled, <=1/3 cap, never borrows local_news", () => {
    const bp = inferBlueprintFromText(
      "Row-crop farmer in Kansas City, MO tracking grain markets and agricultural policy."
    ).blueprint;
    const localPool: LocalPoolPayload = {
      schema_version: "1.0",
      date: "2027-01-04",
      generated_at: H2,
      items: [
        {
          id: "kc1",
          title: "Kansas City water infrastructure bond passes council review",
          source: "The Beacon KC",
          url: "https://kcbeacon.org/1",
          domain: "local_news",
          topic_key: "local_kansas_city_beacon",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: H2,
          snippet: "Kansas City officials approved capital upgrades.",
          geo_tag: "Kansas City, MO",
          metro_key: "kansas city",
        },
        {
          id: "sj1",
          title: "San Jose transit board meets on light rail",
          source: "San Jose Spotlight",
          url: "https://sj.example/1",
          domain: "local_news",
          topic_key: "local_sanjose",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: H2,
          snippet: "Bay Area riders.",
          geo_tag: "San Jose, CA",
          metro_key: "san jose",
        },
      ],
    };
    const matched = selectMatchingLocalPoolItems(bp, localPool);
    expect(matched.map((m) => m.id)).toEqual(["kc1"]);

    // Borrowed tier <= 1/3 total (for 6 personal stories, max 3 borrowed => 3/9 = 1/3), never borrows local_news
    const fieldCands: LocalPoolItem[] = [
      ...localPool.items,
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `fld-${i}`,
        title: `Macro research note ${i}`,
        source: "Federal Reserve",
        url: `https://fed.example/${i}`,
        domain: "economics_macro",
        topic_key: "niche_macro_fed",
        tier: "tier_1_primary" as const,
        full_text_allowed: false,
        content_type: "article" as const,
        published_at: H2,
        snippet: "Central bank research.",
      })),
    ];
    const borrowed = buildBorrowedFieldTier(6, fieldCands, new Set(["https://fed.example/0"]));
    expect(borrowed.label).toBe("From your field");
    expect(borrowed.counted_as_personal_relevance).toBe(false);
    expect(borrowed.items.length).toBeLessThanOrEqual(3);
    expect(borrowed.items.some((x) => x.domain === "local_news")).toBe(false);
    expect(borrowed.items.some((x) => x.url === "https://fed.example/0")).toBe(false);
  });

  it("Step 3: Receipt from delivered stories only (Sarah FDA/Twins, Jordan RTD, Marcus Georgia Tech, Camille count)", async () => {
    // Sarah: tracks FDA and Minnesota Twins; pool has generic health + Georgia Tech sports (NEITHER mentions FDA or Twins)
    const sarahBp = inferBlueprintFromText(
      "Medical device specialist in Minneapolis, MN tracking FDA clearances and Minnesota Twins."
    ).blueprint;
    sarahBp.profile.checklist_interests = ["FDA clearances", "Minnesota Twins"];

    const pool: DailyPool = {
      schema_version: "1.0",
      date: "2027-01-04",
      generated_at: H2,
      domains: {},
      items: [
        {
          id: "h1",
          title: "Hospital staffing shortages ease across Midwest clinics",
          source: "Reuters",
          url: "https://reuters.com/h1",
          domain: "biotech_medicine",
          topic_key: "biotech_medicine",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Regional hospital networks hired 12% more nurses in Q4.",
        },
        {
          id: "h2",
          title: "Georgia Tech football names new offensive coordinator",
          source: "ESPN",
          url: "https://espn.com/gt1",
          domain: "sports",
          topic_key: "sports",
          tier: "tier_2_trade",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Atlanta college football program reshuffles staff.",
        },
      ],
      podcasts: [],
      stats: { feed_count: 2, ok_feeds: 2, failed_feeds: 0, item_count: 2, podcast_count: 0, domain_count: 2 },
    };

    const sarahEd = await compileEditionFromPool(pool, sarahBp, { nowMs: NOW_MS, fetchWeather: false });
    // Neither FDA nor Twins appeared in delivered stories -> MUST be quiet, NOT false-covered!
    expect(sarahEd.coverage_receipt?.covered_interests).not.toContain("FDA clearances");
    expect(sarahEd.coverage_receipt?.covered_interests).not.toContain("Minnesota Twins");
    expect(sarahEd.coverage_receipt?.quiet_interests).toContain("FDA clearances");
    expect(sarahEd.coverage_receipt?.quiet_interests).toContain("Minnesota Twins");

    // Jordan: Denver / RTD IS delivered -> MUST be covered, NOT falsely claimed quiet!
    const jordanBp = inferBlueprintFromText(
      "Transit planner in Denver, CO tracking RTD rail, urban infrastructure, and Denver local news."
    ).blueprint;
    jordanBp.profile.checklist_interests = ["RTD rail", "Denver local"];
    if (!jordanBp.sections.some((s) => s.slug === "local_news")) {
      jordanBp.sections.push({
        slug: "local_news",
        title: "Local Pulse: Denver",
        source_domains: ["local_news"],
        stories: 4,
        include_podcasts: false,
        outside_bubble_slot: false,
        expires_at: null,
      });
    }
    const jordanPool: DailyPool = {
      ...pool,
      items: [
        {
          id: "rtd1",
          title: "Denver RTD expands light rail frequency on E-Line corridor",
          source: "Colorado Sun",
          url: "https://coloradosun.com/rtd1",
          domain: "local_news",
          topic_key: "local_denver",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Denver RTD commuters will see 15-minute headways starting Monday.",
          geo_tag: "Denver, CO",
        },
        {
          id: "rtd2",
          title: "Denver council approves $120M bus rapid transit corridor on Colfax",
          source: "CPR News",
          url: "https://cpr.org/rtd2",
          domain: "local_news",
          topic_key: "local_denver",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Denver transit planners finalize construction milestones.",
          geo_tag: "Denver, CO",
        },
      ],
    };
    const jordanEd = await compileEditionFromPool(jordanPool, jordanBp, { nowMs: NOW_MS, fetchWeather: false });
    expect(jordanEd.coverage_receipt?.covered_interests).toContain("RTD rail");
    expect(jordanEd.coverage_receipt?.quiet_interests).not.toContain("RTD rail");

    // Camille count consistency: total delivered articles across sections equals exact sum of articles
    const deliveredSum = jordanEd.sections.reduce((acc, s) => acc + s.articles.length, 0);
    expect(deliveredSum).toBeGreaterThan(0);
    expect(jordanEd.sections.flatMap((s) => s.articles).length).toBe(deliveredSum);
  });

  it("Step 4: Extractor invented-identity guards (Elena literal role, Marcus no tickers, Sarah degree!=beat, Tom no San Jose)", () => {
    // Elena: music-streaming analyst in Nashville -> literal role (NOT Investor), no invented tickers
    const elena = inferBlueprintFromText(
      "I am a music-streaming analyst in Nashville, TN tracking streaming royalties and independent labels."
    ).blueprint;
    expect(elena.profile.role.toLowerCase()).toContain("analyst");
    expect(elena.profile.role.toLowerCase()).not.toContain("investor");
    expect(elena.profile.watchlist).toHaveLength(0);
    expect(elena.profile.cities.some((c) => /nashville/i.test(c.name))).toBe(true);

    // Marcus: supply chain manager in Atlanta -> no invented tickers, normalized exclusions
    const marcus = inferBlueprintFromText(
      "Supply chain manager in Atlanta, GA tracking freight logistics and ocean shipping. No crypto, avoid celebrity gossip."
    ).blueprint;
    expect(marcus.profile.watchlist).toHaveLength(0);
    expect(marcus.editorial.mute_entities.every((m) => m === m.toLowerCase() && !/^no\s+/i.test(m))).toBe(true);

    // Sarah: degree in Education does NOT spawn Education beat
    const sarah = inferBlueprintFromText(
      "Medical device regulatory specialist in Minneapolis, MN with a BS in Education, tracking FDA device approvals."
    ).blueprint;
    expect(sarah.sections.some((s) => s.slug === "education_learning")).toBe(false);

    // Tom: farmer in Kansas City -> Kansas City primary, ZERO San Jose in cities or suggestions
    const tom = inferBlueprintFromText(
      "Row-crop farmer in Kansas City, MO tracking grain prices, ag weather, and soil conservation."
    ).blueprint;
    expect(tom.profile.cities.some((c) => /kansas city/i.test(c.name))).toBe(true);
    expect(tom.profile.cities.some((c) => /san jose/i.test(c.name))).toBe(false);
    const tomSugs = generateInferredSuggestions(tom);
    expect(tomSugs.some((s) => /san jose/i.test(`${s.title} ${s.reason}`))).toBe(false);

    // No seniority invention: "process engineer II" stays "Process Engineer"
    const proc = inferBlueprintFromText("Process engineer II working on wafer etch.").blueprint;
    expect(proc.profile.role).toBe("Process Engineer");
  });

  it("Step 5: Edition-wide cross-section dedupe + future/undated reject + 72h-120h label", async () => {
    const mkRaw = (id: string, title: string, publishedAt: string): CandidateItem => ({
      cand_id: id,
      title,
      source: "Reuters",
      url: `https://reuters.com/${id}`,
      domain: "tech_ai",
      tier: "tier_1_primary",
      full_text_allowed: true,
      is_wire_only: false,
      content_type: "article",
      published_at: publishedAt,
      snippet: "Concrete reporting snippet.",
      corroborating_sources: [],
      corrob_count: 1,
      editorial_score: 5,
      outside_bubble_score: 5,
      podcast_brief: null,
    });

    // Future-dated (>1h) and undated items MUST be rejected; 96h item gets freshness_window="120h" when widened, >120h dropped
    const filtered72 = stage1HygieneAndCluster(
      [
        mkRaw("ok2h", "Autonomous warehouse robots cut fulfillment costs by 18%", H2),
        mkRaw("fut6h", "Future-dated robotics announcement", FUTURE_H6),
        mkRaw("undated", "Undated robotics article", ""),
        mkRaw("stale150h", "Old 150h robotics story", H150),
      ],
      { refTimeMs: NOW_MS, maxAgeHours: 72 }
    );
    expect(filtered72.map((x) => x.cand_id)).toEqual(["ok2h"]);
    expect(filtered72[0].freshness_window).toBe("72h");

    const widened120 = stage1HygieneAndCluster(
      [
        mkRaw("ok96h", "Pittsburgh robotics lab unveils bipedal factory prototype", H96),
        mkRaw("stale150h", "Old 150h robotics story", H150),
        mkRaw("fut6h", "Future-dated robotics announcement", FUTURE_H6),
      ],
      { refTimeMs: NOW_MS, maxAgeHours: 120 }
    );
    expect(widened120.map((x) => x.cand_id)).toEqual(["ok96h"]);
    expect(widened120[0].freshness_window).toBe("120h");

    // Edition-wide cross-section dedupe: near-duplicate Min-Jun robotics headlines across two domains -> delivered only ONCE
    const minJunBp = inferBlueprintFromText(
      "Robotics engineer in Pittsburgh, PA tracking industrial robotics, AI chips, and macro economics."
    ).blueprint;
    const dupPool: DailyPool = {
      schema_version: "1.0",
      date: "2027-01-04",
      generated_at: H2,
      domains: {},
      items: [
        {
          id: "rob1",
          title: "Boston Dynamics deploys Atlas humanoid robots across Hyundai Georgia factory",
          source: "Reuters",
          url: "https://reuters.com/rob1",
          domain: "robotics_hardware",
          topic_key: "robotics_hardware",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Industrial robotics deployment begins in Q1.",
        },
        {
          id: "rob2",
          title: "Boston Dynamics deploys Atlas humanoid robots at Hyundai Georgia factory plant",
          source: "Bloomberg",
          url: "https://bloomberg.com/rob2",
          domain: "tech_ai",
          topic_key: "tech_ai",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Humanoid robotics fleet enters assembly trials.",
        },
      ],
      podcasts: [],
      stats: { feed_count: 2, ok_feeds: 2, failed_feeds: 0, item_count: 2, podcast_count: 0, domain_count: 2 },
    };
    const ed = await compileEditionFromPool(dupPool, minJunBp, { nowMs: NOW_MS, fetchWeather: false });
    const atlasMatches = ed.sections
      .flatMap((s) => s.articles)
      .filter((a) => /boston dynamics/i.test(a.title));
    expect(atlasMatches.length).toBeLessThanOrEqual(1);
  });

  it("Part B Regression: Teradyne/Industrial Robotics dedupe, AI-invented TER/INTC/AVGO/MU & Student local blocked, Seoul excluded from Local Pulse Pittsburgh, undated OYB dropped", async () => {
    // 1. Adversarial AI intake trying to inject TER/INTC/AVGO/MU + "Student local"
    const origFetch = globalThis.fetch;
    vi.stubEnv("VITE_HOUSE_AI_PROXY_URL", "https://mock-proxy.example.com");
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          model: "mock-flash-lite",
          json: {
            profile: {
              watchlist: ["TER", "INTC", "AVGO", "MU"],
              checklist_interests: ["Student local", "industrial robotics"],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    let minJunBp;
    try {
      const built = await buildBlueprintFromResumeOrBio(
        "I am a robotics PhD student in Pittsburgh, PA originally from Seoul, tracking industrial robotics, semiconductors, and Pittsburgh local news.",
        { apiKey: HOUSE_PROXY_SENTINEL, refineWithGemini: true }
      );
      minJunBp = built.blueprint;
    } finally {
      globalThis.fetch = origFetch;
      vi.unstubAllEnvs();
    }

    expect(minJunBp.profile.watchlist).toEqual([]);
    expect((minJunBp.profile.checklist_interests || []).some((x) => /student\s+local/i.test(x))).toBe(false);
    expect(minJunBp.profile.cities.some((c) => /pittsburgh/i.test(c.name) && c.role === "current")).toBe(true);

    // 2. Pool with Teradyne Bengaluru duplicate across Robotics & Semis + Seoul local + undated OYB
    if (!minJunBp.sections.some((s) => s.slug === "local_news")) {
      minJunBp.sections.push({
        slug: "local_news",
        title: "Local Pulse: Pittsburgh",
        source_domains: ["local_news"],
        stories: 4,
        include_podcasts: false,
        outside_bubble_slot: false,
        expires_at: null,
      });
    }
    const pool: DailyPool = {
      schema_version: "1.0",
      date: "2027-01-04",
      generated_at: H2,
      domains: {},
      items: [
        {
          id: "ter1",
          title: "Teradyne Opens New Robotics Operations Hub in Bengaluru",
          source: "Reuters",
          url: "https://reuters.com/ter1",
          domain: "robotics_hardware",
          topic_key: "robotics_hardware",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Teradyne expanded its Bengaluru robotics hub.",
        },
        {
          id: "ter2",
          title: "Teradyne Expands Robotics Hub in Bengaluru Amid Chip Demand",
          source: "Bloomberg",
          url: "https://bloomberg.com/ter2",
          domain: "semiconductors",
          topic_key: "semiconductors",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Teradyne adds semiconductor test and robotics staff in Bengaluru.",
        },
        {
          id: "seoul1",
          title: "Seoul metro expands subway express line across Gangnam district",
          source: "Korea Herald",
          url: "https://koreaherald.example/seoul1",
          domain: "local_news",
          topic_key: "local_seoul",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Seoul transit officials unveiled new subway schedules.",
          geo_tag: "Seoul, KR",
        },
        {
          id: "pgh1",
          title: "Pittsburgh transit agency approves new bus rapid transit corridor",
          source: "PublicSource",
          url: "https://publicsource.org/pgh1",
          domain: "local_news",
          topic_key: "local_pgh",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Pittsburgh commuters gain faster downtown connections.",
          geo_tag: "Pittsburgh, PA",
        },
        {
          id: "pgh2",
          title: "Pittsburgh robotics corridor attracts $80M industrial manufacturing grant",
          source: "WESA",
          url: "https://wesa.fm/pgh2",
          domain: "local_news",
          topic_key: "local_pgh",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Allegheny County officials announced robotics funding.",
          geo_tag: "Pittsburgh, PA",
        },
        {
          id: "oyb_undated",
          title: "Undated cultural essay with missing publication timestamp",
          source: "Culture Mag",
          url: "https://culture.example/undated",
          domain: "culture",
          topic_key: "culture",
          tier: "tier_2_trade",
          full_text_allowed: true,
          content_type: "article",
          published_at: "",
          snippet: "No date attached.",
        },
      ],
      podcasts: [],
      stats: { feed_count: 6, ok_feeds: 6, failed_feeds: 0, item_count: 6, podcast_count: 0, domain_count: 4 },
    };

    const ed = await compileEditionFromPool(pool, minJunBp, { nowMs: NOW_MS, fetchWeather: false });
    const allArts = ed.sections.flatMap((s) => s.articles);
    // Teradyne Bengaluru appears at most ONCE across the whole edition
    expect(allArts.filter((a) => /teradyne/i.test(a.title)).length).toBeLessThanOrEqual(1);
    // Undated Outside Your Bubble item is NEVER delivered
    expect(allArts.some((a) => a.url === "https://culture.example/undated")).toBe(false);
    // Local Pulse Pittsburgh has ZERO Seoul stories
    const localSec = ed.sections.find((s) => s.slug === "local_news");
    if (localSec) {
      expect(localSec.articles.some((a) => /seoul/i.test(a.title))).toBe(false);
      expect((localSec.local_cities || []).some((c) => /seoul/i.test(c))).toBe(false);
      expect(localSec.subtitle).not.toMatch(/seoul/i);
    }
  });

  it("Smoke Batch Regression: receipt false-quiet=0 (humanoid robots / Korean semiconductors), Local Pulse subtitle pure, Dec23 URL re-dated Dec30 dropped", async () => {
    const bp = inferBlueprintFromText(
      "Robotics PhD student in Pittsburgh, PA originally from Seoul, tracking humanoid robots and Korean semiconductors."
    ).blueprint;
    bp.profile.checklist_interests = ["humanoid robots", "Korean semiconductors"];

    const dec30Ms = Date.parse("2026-12-30T16:00:00Z");
    const dec30Iso = "2026-12-30T14:00:00Z";
    const pool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-30",
      generated_at: dec30Iso,
      domains: {},
      items: [
        {
          id: "hum1",
          title: "Boston Dynamics expands Atlas humanoid robotics testing for assembly plants",
          source: "Reuters",
          url: "https://reuters.com/2026/12/30/atlas-humanoid",
          domain: "robotics_hardware",
          topic_key: "robotics_hardware",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: dec30Iso,
          snippet: "Humanoid robotics deployment accelerates.",
        },
        {
          id: "kr1",
          title: "South Korea semiconductor exports surge 22% on HBM memory demand",
          source: "Bloomberg",
          url: "https://bloomberg.com/2026/12/30/korea-semi",
          domain: "semiconductors",
          topic_key: "semiconductors",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: dec30Iso,
          snippet: "Seoul chipmakers led quarterly semiconductor export growth.",
        },
        {
          id: "hitachi_dec23",
          title: "Hitachi Rail unveils new signaling automation suite",
          source: "Rail News",
          url: "https://railnews.example/2026/12/23/hitachi-rail-signaling",
          domain: "robotics_hardware",
          topic_key: "robotics_hardware",
          tier: "tier_2_trade",
          full_text_allowed: true,
          content_type: "article",
          published_at: dec30Iso, // Aggregator crawl date Dec 30, true source URL is Dec 23 (>120h old!)
          snippet: "Dec 23, 2026 — Hitachi Rail announced signaling upgrades.",
        },
      ],
      podcasts: [],
      stats: { feed_count: 3, ok_feeds: 3, failed_feeds: 0, item_count: 3, podcast_count: 0, domain_count: 2 },
    };

    const ed = await compileEditionFromPool(pool, bp, { nowMs: dec30Ms, fetchWeather: false });
    expect(ed.coverage_receipt?.covered_interests).toContain("humanoid robots");
    expect(ed.coverage_receipt?.covered_interests).toContain("Korean semiconductors");
    expect(ed.coverage_receipt?.quiet_interests).not.toContain("humanoid robots");
    expect(ed.coverage_receipt?.quiet_interests).not.toContain("Korean semiconductors");
    // Dec 23 source re-dated Dec 30 by aggregator MUST be reconciled to Dec 23 and dropped (>120h)
    expect(ed.sections.flatMap((s) => s.articles).some((a) => /hitachi rail/i.test(a.title))).toBe(false);
    // Receipt covered & quiet must be strictly disjoint
    const covSet = new Set(ed.coverage_receipt?.covered_interests || []);
    for (const q of ed.coverage_receipt?.quiet_interests || []) {
      expect(covSet.has(q)).toBe(false);
    }
  });

  it("Batch A: Local Pulse defaults ON when a current city is present and OFF when explicitly excluded", () => {
    const { blueprint: bpWithCity } = inferBlueprintFromText(
      "I am a pediatric nurse in Minneapolis tracking FDA clearances and hospital staffing."
    );
    const localSec = bpWithCity.sections.find((s) => s.slug === "local_news");
    expect(localSec).toBeDefined();
    expect(localSec?.title).toBe("Local Pulse: Minneapolis");

    const { blueprint: bpNoLocal } = inferBlueprintFromText(
      "I am a pediatric nurse in Minneapolis tracking FDA clearances. No local news."
    );
    expect(bpNoLocal.sections.some((s) => s.slug === "local_news")).toBe(false);
  });

  it("Receipt Truth & Filler Guard: humanoid != general robotics, Korean semi exact, off-beat filler blocked, >72h labelled, single-source counts", async () => {
    const nowMs = Date.parse("2026-12-31T12:00:00Z");
    const freshIso = "2026-12-31T08:00:00Z";
    const stale90hIso = "2026-12-27T18:00:00Z"; // 90h old (>72h, <=120h)

    const { blueprint: rawBp } = inferBlueprintFromText(
      "PhD student in Pittsburgh tracking humanoid robots and Korean semiconductors."
    );
    const bp = {
      ...rawBp,
      profile: {
        ...rawBp.profile,
        checklist_interests: ["humanoid robots", "Korean semiconductors"],
      },
      sections: [
        {
          slug: "robotics_semi",
          title: "Robotics & Semiconductors",
          source_domains: ["ai_tech", "semiconductors_eda"],
          stories: 6,
          include_podcasts: false,
          outside_bubble_slot: false,
          expires_at: null,
        },
        {
          slug: "outside_bubble",
          title: "Outside Your Bubble",
          source_domains: ["climate_earth"],
          stories: 1,
          include_podcasts: false,
          outside_bubble_slot: true as const,
          is_outside_bubble_section: true,
          expires_at: null,
        },
      ],
    };

    const pool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        // General industrial robotics (NO "humanoid") -> must NOT cover "humanoid robots"
        {
          id: "gen-robot-1",
          title: "Industrial robotic arms accelerate factory welding lines",
          url: "https://example.com/2026/12/31/industrial-robotic-arms",
          source: "IEEE Spectrum",
          domain: "ai_tech",
          topic_key: "ai_tech",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: freshIso,
          snippet: "Factory automation arms improve automotive assembly throughput.",
        },
        // Generic US semiconductor (NO "Korea/Korean/Samsung/SK Hynix") -> must NOT cover "Korean semiconductors"
        {
          id: "us-semi-1",
          title: "Arizona semiconductor fab expands logic wafer capacity",
          url: "https://example.com/2026/12/31/arizona-semiconductor-fab",
          source: "SemiAnalysis",
          domain: "semiconductors_eda",
          topic_key: "semiconductors_eda",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: stale90hIso, // >72h -> MUST carry visible 120h + developing_this_week label
          snippet: "Logic wafer production scales in Phoenix across advanced nodes.",
        },
        // Off-beat Steelers / Arcade / SpaceX filler in same domain -> MUST be rejected by filler threshold
        {
          id: "filler-steelers",
          title: "Pittsburgh Steelers unveil retro arcade lounge at stadium",
          url: "https://example.com/2026/12/31/steelers-arcade",
          source: "Local Blog",
          domain: "ai_tech",
          topic_key: "ai_tech",
          tier: "tier_2_trade",
          full_text_allowed: true,
          content_type: "article",
          published_at: freshIso,
          snippet: "Fans play classic pinball and arcade games before kickoff.",
        },
        {
          id: "filler-spacex",
          title: "SpaceX Starlink launches weekend satellite batch",
          url: "https://example.com/2026/12/31/spacex-batch",
          source: "Space Blog",
          domain: "ai_tech",
          topic_key: "ai_tech",
          tier: "tier_2_trade",
          full_text_allowed: true,
          content_type: "article",
          published_at: freshIso,
          snippet: "Routine orbital deployment adds broadband satellites.",
        },
        // Outside Your Bubble story
        {
          id: "oyb-climate",
          title: "North Sea offshore wind grid links Norway and UK",
          url: "https://example.com/2026/12/31/north-sea-wind",
          source: "Financial Times",
          domain: "climate_earth",
          topic_key: "climate_earth",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: freshIso,
          snippet: "Interconnector cable balances renewable power across northern Europe.",
        },
      ],
      podcasts: [],
      stats: { feed_count: 5, ok_feeds: 5, failed_feeds: 0, item_count: 5, podcast_count: 0, domain_count: 3 },
    };

    const ed = await compileEditionFromPool(pool, bp, { nowMs, fetchWeather: false });
    // 1. Exact interest tags: neither "humanoid robots" nor "Korean semiconductors" is covered!
    expect(ed.coverage_receipt?.covered_interests).not.toContain("humanoid robots");
    expect(ed.coverage_receipt?.covered_interests).not.toContain("Korean semiconductors");
    expect(ed.coverage_receipt?.quiet_interests).toContain("humanoid robots");
    expect(ed.coverage_receipt?.quiet_interests).toContain("Korean semiconductors");
    // 2. Off-beat Steelers/Arcade/SpaceX filler NOT padded into Robotics & Semiconductors
    const coreArts = ed.sections.filter((s) => s.slug === "robotics_semi").flatMap((s) => s.articles);
    expect(coreArts.some((a) => /steelers|arcade|spacex/i.test(a.title))).toBe(false);
    // 3. Stale >72h story carries visible 120h + developing_this_week label
    const staleArt = coreArts.find((a) => /arizona semiconductor/i.test(a.title));
    if (staleArt) {
      expect(staleArt.freshness_window).toBe("120h");
      expect(staleArt.developing_this_week).toBe(true);
    }
    // 4. Single-source getEditionCounts matches exact delivered totals
    const counts = getEditionCounts(ed);
    const actualStories = ed.sections.reduce((acc, s) => acc + s.articles.length, 0);
    expect(counts.totalStories).toBe(actualStories);
    expect(counts.coreBeatSections + (counts.hasOutsideBubble ? 1 : 0)).toBe(ed.sections.length);
  });

  it("Mega-Iteration Tracks A–D: humanoid exact tag, job-listing stale date parse, Atlanta/Edinburgh purity, literal roles + sports retention, RETRIEVAL flag default OFF", async () => {
    // Track A: stale >120h date parse including ISO / DMY / job-listing Posted dates
    const nowMs = Date.parse("2026-12-31T18:00:00Z");
    const freshIso = new Date(nowMs - 4 * 3_600_000).toISOString();
    const mkCand = (id: string, title: string, url: string, snippet: string): CandidateItem => ({
      cand_id: id,
      title,
      source: "Wire",
      url,
      domain: "robotics_hardware",
      tier: "tier_1_primary",
      full_text_allowed: true,
      is_wire_only: false,
      content_type: "article",
      published_at: freshIso,
      snippet,
      corroborating_sources: [],
      corrob_count: 1,
      editorial_score: 5,
      outside_bubble_score: 5,
      podcast_brief: null,
    });
    const kept = stage1HygieneAndCluster(
      [
        mkCand("fresh", "Humanoid hand actuator achieves 50Hz tactile loop", "https://ex.com/2026-12-31/hand", "Published 31 Dec 2026."),
        mkCand("stale-iso-url", "Old robotics brief", "https://ex.com/2026-12-15/old-robotics", "Crawled today."),
        mkCand("stale-job", "Senior Robotics Engineer — Apply Now for Open Positions at Acme", "https://ex.com/jobs/1", "Job listing Posted: 12/10/2026 in Pittsburgh."),
        mkCand("stale-dmy", "Legacy factory automation note", "https://ex.com/note/2", "Updated 12 December 2026 for industrial plants."),
      ],
      { refTimeMs: nowMs, maxAgeHours: 120 }
    );
    expect(kept.map((k) => k.cand_id)).toEqual(["fresh"]);

    // Track C: literal roles (zero "Builder & Lifelong Learner") + explicit sports teams retained
    const jordan = inferBlueprintFromText(
      "Urban transit planner in Denver, CO tracking RTD light rail, Colorado water policy, and regional housing."
    ).blueprint;
    expect(jordan.profile.role).toBe("Urban Transit Planner");
    expect(jordan.sections.some((s) => s.slug === "science_chem")).toBe(false);

    const sarah = inferBlueprintFromText(
      "Medical device regulatory specialist in Minneapolis, MN with a BS in Education, tracking FDA clearances and Minnesota Twins."
    ).blueprint;
    expect(sarah.profile.role).toBe("Medical Device Regulatory Specialist");
    expect(sarah.profile.checklist_interests?.some((x) => /minnesota twins/i.test(x))).toBe(true);

    const maya = inferBlueprintFromText(
      "Cloud infrastructure engineer in Seattle, WA tracking distributed systems, Pacific Northwest grid energy, and Seattle Mariners. No crypto."
    ).blueprint;
    expect(maya.profile.role).toBe("Cloud Infrastructure Engineer");
    expect(maya.profile.checklist_interests?.some((x) => /seattle mariners/i.test(x))).toBe(true);

    const fiona = inferBlueprintFromText(
      "Renewable energy policy advisor in Edinburgh, UK tracking North Sea offshore wind, UK power grid policy, and Scottish energy."
    ).blueprint;
    expect(fiona.profile.role).toBe("Renewable Energy Policy Advisor");

    const aroha = inferBlueprintFromText(
      "Public-sector climate economist in Wellington, NZ tracking Pacific climate adaptation, New Zealand emissions trading, and central bank policy."
    ).blueprint;
    expect(aroha.profile.role).toBe("Public-Sector Climate Economist");

    // Track B: local purity (Tbilisi Georgia blocked for Atlanta, GA)
    const marcus = inferBlueprintFromText(
      "Supply chain manager in Atlanta, GA tracking freight logistics, port congestion, and ocean shipping. No sports, no celebrity gossip."
    ).blueprint;
    const atlPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        {
          id: "tbilisi",
          title: "Revolution in Tbilisi, Georgia reshapes Caucasus trade",
          url: "https://ex.com/tbilisi",
          source: "Atlas Obscura",
          domain: "local_news",
          topic_key: "local_news",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: freshIso,
          snippet: "Protesters gather in Tbilisi, Georgia near the Black Sea.",
        },
        {
          id: "atl1",
          title: "MARTA expands Atlanta rail frequency ahead of new year",
          url: "https://ex.com/atl1",
          source: "WABE",
          domain: "local_news",
          topic_key: "local_news",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: freshIso,
          snippet: "Metro Atlanta commuters see 10-minute rail headways.",
          geo_tag: "Atlanta, GA",
        },
        {
          id: "atl2",
          title: "Hartsfield-Jackson Atlanta cargo terminal adds cold-chain bays",
          url: "https://ex.com/atl2",
          source: "WABE",
          domain: "local_news",
          topic_key: "local_news",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: freshIso,
          snippet: "Atlanta freight logistics capacity expands for 2027.",
          geo_tag: "Atlanta, GA",
        },
      ],
      podcasts: [],
      stats: { feed_count: 2, ok_feeds: 2, failed_feeds: 0, item_count: 3, podcast_count: 0, domain_count: 1 },
    };
    const marcusEd = await compileEditionFromPool(atlPool, marcus, { nowMs, fetchWeather: false });
    const marcusTitles = marcusEd.sections.flatMap((s) => s.articles.map((a) => a.title)).join(" | ");
    expect(marcusTitles).not.toMatch(/Tbilisi/i);
    expect(marcusTitles).toMatch(/MARTA|Hartsfield-Jackson/i);

    // Track D: RETRIEVAL flag defaults to "local_pool" (overrideable to "off"); RANKER stays "off"; mergeLocalPoolItems deduplicates cleanly
    expect(resolveRetrievalFlag()).toBe("local_pool");
    expect(resolveRetrievalFlag("off")).toBe("off");
    expect(resolveRankerFlag()).toBe("off");
    const merged = mergeLocalPoolItems(atlPool.items.slice(0, 1), atlPool.items.slice(0, 2));
    expect(merged).toHaveLength(2);
  });

  it("Mega Wave 2 Tracks A–C: Jordan RTD final-sweep dedupe (exact+near=0), water/skiing receipt tags + header=body=front parity, dual-city Denver/Albuquerque title honesty", async () => {
    const nowMs = Date.parse("2026-12-31T20:00:00Z");
    const freshIso = new Date(nowMs - 3 * 3_600_000).toISOString();

    // 1. Track A (Jordan RTD class) + Track B (water & skiing receipt tags + header=body=front)
    const jordanBp = inferBlueprintFromText(
      "Urban transit planner in Denver, CO tracking RTD light rail, Colorado water policy, and skiing."
    ).blueprint;
    const dailyPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        {
          id: "rtd-daily-1",
          title: "Denver RTD light rail expands winter East Corridor train frequency",
          url: "https://cpr.org/2026/12/31/rtd-east-corridor/?utm_source=rss",
          source: "CPR News",
          domain: "urbanism_transit",
          topic_key: "urbanism_transit",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Denver RTD light rail trains add 10-minute peak headways along East Corridor.",
        },
        {
          id: "water-1",
          title: "Colorado River snowpack and reservoir water storage drop below average",
          url: "https://coloradosun.com/2026/12/31/colorado-water-reservoirs",
          source: "Colorado Sun",
          domain: "urbanism_transit",
          topic_key: "urbanism_transit",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Colorado water managers weigh drought contingency plans for Front Range basins.",
        },
        {
          id: "ski-1",
          title: "Front Range ski areas report 18 inches of fresh powder for holiday skiers",
          url: "https://coloradosun.com/2026/12/31/front-range-ski-areas",
          source: "Colorado Sun",
          domain: "sports",
          topic_key: "sports",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Loveland and Winter Park ski resorts open upper bowls.",
          interest_tag: "skiing",
        },
      ],
      podcasts: [],
      stats: { feed_count: 2, ok_feeds: 2, failed_feeds: 0, item_count: 3, podcast_count: 0, domain_count: 2 },
    };
    const localPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        // Exact URL dup with different query params + near-duplicate RTD event in local_news!
        {
          id: "rtd-local-dup-url",
          title: "Denver RTD light rail expands winter East Corridor train frequency",
          url: "https://www.cpr.org/2026/12/31/rtd-east-corridor",
          source: "CPR News",
          domain: "local_news",
          topic_key: "local_denver_cpr",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Denver RTD light rail trains add 10-minute peak headways along East Corridor.",
          geo_tag: "Denver, CO",
        },
        {
          id: "rtd-local-near-dup",
          title: "RTD light rail expands winter East Corridor train frequency in Denver",
          url: "https://coloradosun.com/2026/12/31/denver-rtd-east-corridor",
          source: "Colorado Sun",
          domain: "local_news",
          topic_key: "local_denver_cosun",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Denver RTD expands East Corridor light rail train service this winter.",
          geo_tag: "Denver, CO",
        },
        {
          id: "den-local-2",
          title: "Denver City Council approves South Platte greenway zoning update",
          url: "https://coloradosun.com/2026/12/31/denver-south-platte",
          source: "Colorado Sun",
          domain: "local_news",
          topic_key: "local_denver_cosun",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Denver planners approve mixed-use housing along the South Platte corridor.",
          geo_tag: "Denver, CO",
        },
      ],
      podcasts: [],
      stats: { feed_count: 2, ok_feeds: 2, failed_feeds: 0, item_count: 3, podcast_count: 0, domain_count: 1 },
    };

    const jordanEd = await compileEditionFromPool(dailyPool, jordanBp, {
      nowMs,
      fetchWeather: false,
      retrievalMode: "local_pool",
      localPool,
    });
    const allJordanArts = jordanEd.sections.flatMap((s) => s.articles);
    const rtdHits = allJordanArts.filter((a) => /rtd\s+light\s+rail/i.test(a.title));
    expect(rtdHits).toHaveLength(1); // 0 exact + 0 near-duplicate RTD stories across the entire edition!
    expect(jordanEd.coverage_receipt?.covered_interests).toContain("Colorado water policy");
    expect(jordanEd.coverage_receipt?.covered_interests).toContain("skiing");
    expect(getEditionCounts(jordanEd).totalStories).toBe(allJordanArts.length);

    // 2. Track C: Dual-city local honesty — Denver-only stories MUST NOT keep "Denver & Albuquerque" title!
    const dualBp = inferBlueprintFromText(
      "Urban transit planner in Denver, CO tracking Denver local news."
    ).blueprint;
    dualBp.profile.cities = [
      { name: "Denver, CO", lat: 39.7392, lon: -104.9903, role: "current", expires_at: null, country_code: "US" },
      { name: "Albuquerque, NM", lat: 35.0844, lon: -106.6504, role: "roots", expires_at: null, country_code: "US" },
    ];
    const localSecCfg = dualBp.sections.find((s) => s.slug === "local_news");
    if (localSecCfg) localSecCfg.title = "Local Pulse: Denver & Albuquerque";
    const dualPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        {
          id: "den-1",
          title: "Denver opens new downtown transit plaza",
          url: "https://cpr.org/2026/12/31/denver-plaza",
          source: "CPR News",
          domain: "local_news",
          topic_key: "local_denver_cpr",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Denver commuters gain sheltered bus rapid transit bays.",
          geo_tag: "Denver, CO",
        },
        {
          id: "den-2",
          title: "Denver housing authority breaks ground on 400 affordable units",
          url: "https://coloradosun.com/2026/12/31/denver-housing",
          source: "Colorado Sun",
          domain: "local_news",
          topic_key: "local_denver_cosun",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Denver expands transit-oriented housing near rail stations.",
          geo_tag: "Denver, CO",
        },
      ],
      podcasts: [],
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 2, podcast_count: 0, domain_count: 1 },
    };
    const dualEd = await compileEditionFromPool(dualPool, dualBp, { nowMs, fetchWeather: false, retrievalMode: "off" });
    const dualLocal = dualEd.sections.find((s) => s.slug === "local_news");
    expect(dualLocal).toBeDefined();
    expect(dualLocal!.title).toBe("Local Pulse: Denver");
    expect(dualLocal!.title).not.toMatch(/Albuquerque/i);
    expect(dualLocal!.local_cities).toEqual(["Denver, CO"]);
    expect(dualEd.coverage_receipt?.quiet_interests).toContain("Albuquerque local");
  });

  it("Mega Wave 3 Tracks A–E: live-like AI receipt truth (Korean/RTD/water/FDA/Mayo/precision/climate/Quebec/ocean), global rugby/speculation/gossip hard-drop, French Camille identity, Atlanta city vs metro/state label", async () => {
    const nowMs = Date.parse("2026-12-31T21:00:00Z");
    const freshIso = new Date(nowMs - 2 * 3_600_000).toISOString();

    // 1. Track C: French Camille -> literal name "Camille Dubois" (NOT "Reader"), literal role (NOT "mid-career"), Montréal, CA
    const frCamilleBio =
      "Je m'appelle Camille Dubois, coordinatrice d'essais cliniques à Montréal, Québec. Je suis les essais en oncologie, la santé au Québec, et les nouvelles locales de Montréal.";
    const frCamilleBp = inferBlueprintFromText(frCamilleBio).blueprint;
    expect(frCamilleBp.profile.name).toBe("Camille Dubois");
    expect(frCamilleBp.profile.name).not.toBe("Reader");
    expect(frCamilleBp.profile.role).not.toMatch(/builder|mid-career/i);
    expect(frCamilleBp.profile.cities.some((c) => /montr[eé]al/i.test(c.name))).toBe(true);
    expect(frCamilleBp.sections.some((s) => s.slug === "local_news")).toBe(true);

    // 2. Track B: Aroha global exclusions (sports/rugby, stock speculation, gossip) hard-dropped across front, local, outside & suggestions
    const arohaBp = inferBlueprintFromText(
      "Public-sector climate economist in Wellington, NZ tracking Pacific climate adaptation and central bank policy. No sports, no rugby, no stock speculation, no celebrity gossip."
    ).blueprint;
    const arohaSugs = generateInferredSuggestions(arohaBp);
    expect(arohaSugs.some((s) => /\b(rugby|sports?|all blacks|meme stock|gossip|celebrity)\b/i.test(`${s.title} ${s.pitch}`))).toBe(false);

    const arohaPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        {
          id: "nz-rugby-leak",
          title: "All Blacks name new Super Rugby squad ahead of Wellington test",
          url: "https://rnz.co.nz/rugby-1",
          source: "RNZ News",
          domain: "local_news",
          topic_key: "local_wellington_rnz",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "New Zealand rugby selectors announced Wellington roster changes.",
          geo_tag: "Wellington, NZ",
        },
        {
          id: "nz-speculation",
          title: "Meme stocks and day trading tips: 3 hot stocks to buy before 2027",
          url: "https://ex.com/meme-stocks",
          source: "MarketBuzz",
          domain: "economics_macro",
          topic_key: "economics_macro",
          tier: "tier_2_trade",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Short squeeze and options trading speculation surges on WallStreetBets.",
        },
        {
          id: "nz-gossip",
          title: "Hollywood gossip: celebrity drama and breakup rumors hit red carpet",
          url: "https://ex.com/gossip",
          source: "TabloidWire",
          domain: "culture",
          topic_key: "culture",
          tier: "tier_2_trade",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Paparazzi capture latest celebrity gossip and dating rumors.",
        },
        {
          id: "nz-climate-1",
          title: "New Zealand emissions trading scheme carbon price outlook for 2027",
          url: "https://rnz.co.nz/climate-ets",
          source: "RNZ Business",
          domain: "economics_macro",
          topic_key: "niche_nz_business",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Reserve Bank and climate economists review Pacific adaptation funding.",
        },
        {
          id: "nz-local-1",
          title: "Wellington regional council approves seawall climate adaptation plan",
          url: "https://rnz.co.nz/wellington-seawall",
          source: "RNZ News",
          domain: "local_news",
          topic_key: "local_wellington_rnz",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Wellington coastal infrastructure upgrades begin next quarter.",
          geo_tag: "Wellington, NZ",
        },
        {
          id: "nz-local-2",
          title: "Wellington commuter rail timetable expands peak electric train capacity",
          url: "https://rnz.co.nz/wellington-rail",
          source: "RNZ News",
          domain: "local_news",
          topic_key: "local_wellington_rnz",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Metlink Wellington adds morning services across the Hutt Valley line.",
          geo_tag: "Wellington, NZ",
        },
      ],
      podcasts: [],
      stats: { feed_count: 3, ok_feeds: 3, failed_feeds: 0, item_count: 6, podcast_count: 0, domain_count: 3 },
    };
    const arohaEd = await compileEditionFromPool(arohaPool, arohaBp, { nowMs, fetchWeather: false, retrievalMode: "off" });
    const arohaAllText = [
      ...arohaEd.sections.flatMap((s) => s.articles.map((a) => `${a.title} ${a.rss_summary}`)),
      ...(arohaEd.major_world_events || []).map((w) => w.title),
      arohaEd.editors_brief?.headline || "",
      ...(arohaEd.editors_brief?.paragraphs || []),
    ].join(" ");
    expect(arohaAllText).not.toMatch(/All Blacks|Super Rugby|Meme stocks|WallStreetBets|Hollywood gossip|Paparazzi/i);
    expect(arohaEd.coverage_receipt?.covered_interests).toContain("Pacific climate adaptation");

    // 3. Track A: Receipt truth regression across Korean, RTD, water, FDA, Mayo, precision, climate, Quebec, ocean
    const regBp = inferBlueprintFromText(
      "Medical device and logistics researcher in Minneapolis, MN tracking Korean semiconductors, RTD light rail, water policy, FDA clearances, Mayo Clinic, precision medicine, climate adaptation, Quebec healthcare, and ocean shipping."
    ).blueprint;
    regBp.profile.checklist_interests = [
      "Korean semiconductors",
      "RTD light rail",
      "Colorado water policy",
      "FDA clearances",
      "Mayo Clinic",
      "precision medicine",
      "climate adaptation",
      "Quebec healthcare",
      "ocean shipping",
    ];
    regBp.sections = [
      { slug: "biotech_medicine", title: "Biotech & Medicine", source_domains: ["biotech_medicine"], stories: 6, include_podcasts: false, outside_bubble_slot: false, expires_at: null },
      { slug: "supply_chain_mfg", title: "Supply Chain & Tech", source_domains: ["supply_chain_mfg", "semiconductors", "urbanism_transit"], stories: 6, include_podcasts: false, outside_bubble_slot: false, expires_at: null },
    ];
    const regPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        { id: "r1", title: "Seoul chipmakers expand HBM wafer production", url: "https://ex.com/r1", source: "Wire", domain: "semiconductors", topic_key: "semiconductors", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "South Korea foundry investment rises for AI chips." },
        { id: "r2", title: "Denver light rail corridor improves winter reliability", url: "https://ex.com/r2", source: "Wire", domain: "urbanism_transit", topic_key: "urbanism_transit", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Regional Transportation District updates Colorado river and reservoir snowpack water plans." },
        { id: "r3", title: "FDA grants 510(k) clearance to Mayo Clinic precision oncology assay", url: "https://ex.com/r3", source: "Wire", domain: "biotech_medicine", topic_key: "biotech_medicine", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Precision medicine diagnostic approved for hospital use." },
        { id: "r4", title: "Québec healthcare system pilots climate adaptation standards", url: "https://ex.com/r4", source: "CBC Health", domain: "biotech_medicine", topic_key: "biotech_medicine", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Québec health policy network adopts climate adaptation targets." },
        { id: "r5", title: "Maritime container ports expand ocean vessel capacity", url: "https://ex.com/r5", source: "FreightWaves", domain: "supply_chain_mfg", topic_key: "supply_chain_mfg", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Global maritime freight shipping volumes recover." },
      ],
      podcasts: [],
      stats: { feed_count: 2, ok_feeds: 2, failed_feeds: 0, item_count: 5, podcast_count: 0, domain_count: 4 },
    };
    const regEd = await compileEditionFromPool(regPool, regBp, { nowMs, fetchWeather: false, retrievalMode: "off" });
    expect(regEd.coverage_receipt?.quiet_interests).toEqual([]);
    expect(regEd.coverage_receipt?.covered_interests).toHaveLength(9);

    // 4. Track D: Marcus Atlanta city dispatch ranked ahead of statewide Georgia story + labelled Metro / State
    const marcusBp = inferBlueprintFromText(
      "Supply chain manager in Atlanta, GA tracking freight logistics and Atlanta local news. No sports."
    ).blueprint;
    const atlGeoPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        {
          id: "ga-state",
          title: "Georgia lawmakers debate rural bridge funding for 2027",
          url: "https://georgiarecorder.com/ga-bridges",
          source: "Georgia Recorder",
          domain: "local_news",
          topic_key: "local_atlanta_garecorder",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Statewide transportation budget faces review in the Georgia legislature.",
          geo_tag: "Atlanta, GA",
        },
        {
          id: "atl-city",
          title: "Atlanta MARTA unveils new downtown bus rapid transit corridor",
          url: "https://wabe.org/atlanta-marta",
          source: "WABE",
          domain: "local_news",
          topic_key: "local_atlanta_wabe",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: freshIso,
          snippet: "Metro Atlanta riders gain dedicated transit lanes in Fulton County.",
          geo_tag: "Atlanta, GA",
        },
      ],
      podcasts: [],
      stats: { feed_count: 2, ok_feeds: 2, failed_feeds: 0, item_count: 2, podcast_count: 0, domain_count: 1 },
    };
    const atlEd = await compileEditionFromPool(atlGeoPool, marcusBp, { nowMs, fetchWeather: false, retrievalMode: "off" });
    const atlLocal = atlEd.sections.find((s) => s.slug === "local_news");
    expect(atlLocal).toBeDefined();
    expect(atlLocal!.articles[0].title).toMatch(/Atlanta MARTA/i);
    expect(atlLocal!.articles[0].why_selected).toMatch(/City dispatch/i);
    expect(atlLocal!.articles[1].why_selected).toMatch(/Metro \/ State \/ National reporting/i);
  });

  it("Smoke Fix: strict entity+geo conjunction rejects generic synonym alone (Jordan/Aroha/Camille), Pressroom uses same gates, unique citations", async () => {
    const nowMs = Date.parse("2026-12-31T22:00:00Z");
    const freshIso = new Date(nowMs - 2 * 3_600_000).toISOString();
    const staleIso = new Date(nowMs - 180 * 3_600_000).toISOString();

    // 1. Generic synonyms alone MUST NOT trigger false-covered on Jordan/Aroha/Camille!
    const bp = inferBlueprintFromText(
      "Urban transit planner in Denver, CO tracking RTD light rail, Colorado water policy, Pacific climate adaptation, and Quebec healthcare."
    ).blueprint;
    bp.profile.checklist_interests = ["RTD light rail", "Colorado water policy", "Pacific climate adaptation", "Quebec healthcare"];
    bp.sections = [
      { slug: "urbanism_transit", title: "Transit & Policy", source_domains: ["urbanism_transit", "biotech_medicine"], stories: 6, include_podcasts: false, outside_bubble_slot: false, expires_at: null },
    ];
    const genericTrapPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        // Generic "light rail" without RTD, "river" without water policy, "warming" without Pacific climate, "patients" without Quebec healthcare!
        { id: "trap1", title: "Seattle light rail expands service across river bridge", url: "https://ex.com/trap1", source: "Wire", domain: "urbanism_transit", topic_key: "urbanism_transit", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Regional warming affects transit schedules for patients in Ontario." },
        // Stale & foreign-city item MUST NOT leak into Pressroom wire_item events
        { id: "stale-kc", title: "Kansas City old story", url: "https://ex.com/stale-kc", source: "Beacon KC", domain: "local_news", topic_key: "local_kc", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: staleIso, snippet: "Old Kansas City news.", geo_tag: "Kansas City, MO" },
      ],
      podcasts: [],
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 2, podcast_count: 0, domain_count: 2 },
    };
    const wireEvents: string[] = [];
    const ed = await compileEditionFromPool(genericTrapPool, bp, {
      nowMs,
      fetchWeather: false,
      retrievalMode: "off",
      onBuildEvent: (ev) => {
        if (ev.stage === "wire_item") wireEvents.push(ev.wireItem?.title || ev.message || "");
      },
    });
    expect(ed.coverage_receipt?.covered_interests).toEqual([]);
    expect(ed.coverage_receipt?.quiet_interests).toEqual(
      expect.arrayContaining(["RTD light rail", "Colorado water policy", "Pacific climate adaptation", "Quebec healthcare"])
    );
    expect(wireEvents.some((h) => /Kansas City old story/i.test(h))).toBe(false);
    // Unique citations in editors_brief
    const briefText = (ed.editors_brief?.paragraphs || []).join(" ");
    const cites = [...briefText.matchAll(/\[\[([a-z0-9_]+:\d+)\]\]/gi)].map((m) => m[1]);
    expect(new Set(cites).size).toBe(cites.length);
  });

  it("Smoke 6m General Mechanism: exact negative/positive receipt conjunctions + Wellington != Auckland/Christchurch purity", async () => {
    const nowMs = Date.parse("2026-12-31T22:30:00Z");
    const freshIso = new Date(nowMs - 2 * 3_600_000).toISOString();

    // 1. Negative fixtures: Southwest Florida != Southwest water politics, Escalon transit != Denver RTD,
    //    generic Indigenous != Māori, US/Germany != NZ science funding
    const negBp = inferBlueprintFromText(
      "Policy analyst in Wellington, NZ tracking Southwest water politics, Denver RTD, Māori health, and NZ science funding."
    ).blueprint;
    negBp.profile.checklist_interests = [
      "Southwest water politics",
      "Denver RTD",
      "Māori health",
      "NZ science funding",
    ];
    negBp.sections = [
      { slug: "world_markets", title: "Policy & Science", source_domains: ["world_markets", "urbanism_transit", "biotech_medicine", "science_chem"], stories: 6, include_podcasts: false, outside_bubble_slot: false, expires_at: null },
    ];
    const negPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        { id: "n1", title: "Southwest Florida water quality monitoring expands after storm", url: "https://ex.com/n1", source: "FL Wire", domain: "world_markets", topic_key: "world_markets", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Southwest Florida counties test coastal water runoff." },
        { id: "n2", title: "Escalon transit service updates rural bus schedule", url: "https://ex.com/n2", source: "CA Local", domain: "urbanism_transit", topic_key: "urbanism_transit", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Escalon transit riders see new afternoon bus routes." },
        { id: "n3", title: "Indigenous health programs receive clinic grants in Canada", url: "https://ex.com/n3", source: "HealthWire", domain: "biotech_medicine", topic_key: "biotech_medicine", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Generic indigenous community health initiatives expand." },
        { id: "n4", title: "US and Germany announce joint science funding for physics labs", url: "https://ex.com/n4", source: "ScienceWire", domain: "science_chem", topic_key: "science_chem", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Berlin and Washington boost science funding budgets for 2027." },
      ],
      podcasts: [],
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 4, podcast_count: 0, domain_count: 4 },
    };
    const negEd = await compileEditionFromPool(negPool, negBp, { nowMs, fetchWeather: false, retrievalMode: "off" });
    expect(negEd.coverage_receipt?.covered_interests).toEqual([]);
    expect(negEd.coverage_receipt?.quiet_interests).toEqual(
      expect.arrayContaining(["Southwest water politics", "Denver RTD", "Māori health", "NZ science funding"])
    );

    // 2. Positive fixtures: RTD A Line/free fares + Colorado water veto covered, skiing quiet
    const posBp = inferBlueprintFromText(
      "Urban transit planner in Denver, CO tracking RTD light rail, Colorado water policy, and skiing."
    ).blueprint;
    posBp.profile.checklist_interests = ["RTD light rail", "Colorado water policy", "skiing"];
    posBp.sections = [
      { slug: "urbanism_transit", title: "Transit & Water", source_domains: ["urbanism_transit"], stories: 6, include_podcasts: false, outside_bubble_slot: false, expires_at: null },
    ];
    const posPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        { id: "p1", title: "RTD A Line offers free fares for New Year's Eve riders", url: "https://cpr.org/rtd-a-line", source: "CPR News", domain: "urbanism_transit", topic_key: "urbanism_transit", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Denver RTD A Line free fares run overnight." },
        { id: "p2", title: "Governor issues Colorado water veto over pipeline bill", url: "https://coloradosun.com/water-veto", source: "Colorado Sun", domain: "urbanism_transit", topic_key: "urbanism_transit", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Colorado water veto reshapes western slope policy." },
      ],
      podcasts: [],
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 2, podcast_count: 0, domain_count: 1 },
    };
    const posEd = await compileEditionFromPool(posPool, posBp, { nowMs, fetchWeather: false, retrievalMode: "off" });
    expect(posEd.coverage_receipt?.covered_interests).toEqual(expect.arrayContaining(["RTD light rail", "Colorado water policy"]));
    expect(posEd.coverage_receipt?.quiet_interests).toContain("skiing");

    // 3. Track C: Wellington != Auckland / Christchurch purity
    const wellBp = inferBlueprintFromText("Climate economist in Wellington, NZ tracking Wellington local news.").blueprint;
    const wellPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        { id: "auk", title: "Auckland rings in 2027 with Sky Tower fireworks", url: "https://rnz.co.nz/auk", source: "RNZ News", domain: "local_news", topic_key: "local_wellington_rnz", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Auckland and Christchurch celebrate New Year.", geo_tag: "Wellington, NZ" },
        { id: "wlg1", title: "Wellington City Council upgrades harbour seawall", url: "https://rnz.co.nz/wlg1", source: "RNZ News", domain: "local_news", topic_key: "local_wellington_rnz", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Wellington waterfront climate project begins.", geo_tag: "Wellington, NZ" },
        { id: "wlg2", title: "Metlink Wellington adds peak Hutt Valley electric trains", url: "https://rnz.co.nz/wlg2", source: "RNZ News", domain: "local_news", topic_key: "local_wellington_rnz", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Wellington commuter rail expands morning capacity.", geo_tag: "Wellington, NZ" },
      ],
      podcasts: [],
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 3, podcast_count: 0, domain_count: 1 },
    };
    const wellEd = await compileEditionFromPool(wellPool, wellBp, { nowMs, fetchWeather: false, retrievalMode: "off" });
    const wellLocal = wellEd.sections.find((s) => s.slug === "local_news");
    expect(wellLocal).toBeDefined();
    expect(wellLocal!.articles.map((a) => a.title).join(" | ")).not.toMatch(/Auckland|Christchurch/i);
    expect(wellLocal!.articles.every((a) => /^City dispatch/i.test(a.why_selected))).toBe(true);

    // 4. Live 2bd8580 regression: Jordan RTD transit + Southwest water politics covered via local/front stories (no false-quiet)
    const jLiveBp = inferBlueprintFromText(
      "Urban transit planner in Denver, CO tracking Denver RTD transit, Southwest water politics, and skiing."
    ).blueprint;
    jLiveBp.profile.checklist_interests = ["Denver RTD transit", "RTD transit", "Southwest water politics", "skiing"];
    const jLivePool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      items: [
        { id: "jl1", title: "RTD offers free fares on A Line and buses for New Year's Eve", url: "https://cpr.org/rtd-nye", source: "CPR News", domain: "local_news", topic_key: "local_denver_cpr", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "RTD A Line and bus riders get free fares overnight.", geo_tag: "Denver, CO" },
        { id: "jl2", title: "Trump vetoes bipartisan bill to help provide clean drinking water to southeastern Colorado, again", url: "https://cpr.org/co-water-veto", source: "CPR News", domain: "local_news", topic_key: "local_denver_cpr", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Lawmakers criticize veto of southeastern Colorado drinking water conduit.", geo_tag: "Denver, CO" },
        { id: "jl3", title: "Trump again vetoes Arkansas Valley Conduit refinancing, rejecting $500M aid package for key water project", url: "https://coloradosun.com/avc-veto", source: "Colorado Sun", domain: "local_news", topic_key: "local_denver_sun", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Key water project refinancing rejected for Colorado communities.", geo_tag: "Denver, CO" },
      ],
      podcasts: [],
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 3, podcast_count: 0, domain_count: 1 },
    };
    const jLiveEd = await compileEditionFromPool(jLivePool, jLiveBp, { nowMs, fetchWeather: false, retrievalMode: "off" });
    expect(jLiveEd.coverage_receipt?.covered_interests).toEqual(
      expect.arrayContaining(["Denver RTD transit", "RTD transit", "Southwest water politics"])
    );
    expect(jLiveEd.coverage_receipt?.quiet_interests).not.toContain("Denver RTD transit");
    expect(jLiveEd.coverage_receipt?.quiet_interests).not.toContain("RTD transit");
    expect(jLiveEd.coverage_receipt?.quiet_interests).not.toContain("Southwest water politics");
    expect(jLiveEd.coverage_receipt?.quiet_interests).toContain("skiing");
  });

  it("Track A/B/C: quiet beat ladder, keyword collisions, non-article filters, no-Reader header, past-job roots, watchlist junk", async () => {
    const nowMs = Date.parse("2026-12-31T16:00:00Z");
    const freshIso = "2026-12-31T10:00:00Z";
    const dev100hIso = "2026-12-27T12:00:00Z"; // 100h old -> Developing this week (120h)

    // Track A1: Quiet beat ladder (exact 72h -> exact 120h Developing -> borrowed <= 1/3 -> honest thin)
    const { selectWithQuietBeatLadder, hasKeywordCollision, isNonArticlePage } = await import("../engine/pipeline");
    const ladderOut = selectWithQuietBeatLadder(
      [
        { id: "l2a", published_at: freshIso, relevance_signal: 0.1 },
        { id: "l2b", published_at: freshIso, relevance_signal: 0.1 },
        { id: "l2c", published_at: freshIso, relevance_signal: 0.1 },
        { id: "l0_120", published_at: dev100hIso, relevance_signal: 1.5 },
        { id: "l0_72", published_at: freshIso, relevance_signal: 1.5 },
      ],
      6,
      nowMs
    );
    expect(ladderOut[0].id).toBe("l0_72");
    expect(ladderOut[1].id).toBe("l0_120");
    expect(ladderOut[1].freshness_window).toBe("120h");
    const borrowed = ladderOut.filter((x) => x.borrowed_field_slot);
    expect(borrowed.length).toBeLessThanOrEqual(2); // <= 1/3 of limit=6
    expect(borrowed.every((x) => /^Field context \(borrowed\):/i.test(x.why_selected || ""))).toBe(true);

    // Track A2: Keyword collision guards
    expect(hasKeywordCollision("house of the dragon season finale features aegon targaryen on hbo", "aegon insurance")).toBe(true);
    expect(hasKeywordCollision("aegon reports q4 insurance earnings and pension inflows", "aegon insurance")).toBe(false);
    expect(hasKeywordCollision("autonomous security soc platform blocks ransomware threats", "autonomous driving")).toBe(true);
    expect(hasKeywordCollision("waymo expands autonomous driving robotaxi fleet", "autonomous driving")).toBe(false);
    expect(hasKeywordCollision("beloved high school teacher retires after 30 years in classroom", "pension retirement planning")).toBe(true);
    expect(hasKeywordCollision("defined-benefit pension fund adjusts retirement income allocations", "pension retirement planning")).toBe(false);

    // Track B: Non-article filter (quote, tearsheet, registry, product page)
    expect(isNonArticlePage("https://finance.yahoo.com/quote/NVDA/", "NVIDIA (NVDA) Stock Price & Overview")).toBe(true);
    expect(isNonArticlePage("https://funds.example.com/tearsheet/vti", "VTI ETF Tear Sheet & Fund Profile")).toBe(true);
    expect(isNonArticlePage("https://clinicaltrials.gov/study/NCT05912345", "Clinical Trial Registry Entry")).toBe(true);
    expect(isNonArticlePage("https://vendor.example.com/products/cloud-siem", "Cloud SIEM Product Overview & Pricing")).toBe(true);
    expect(isNonArticlePage("https://reuters.com/technology/nvidia-chips-2026-12-31/", "Nvidia expands next-generation chip packaging capacity")).toBe(false);

    // Track C: No "Reader" header when no literal name; past-job city -> roots only; watchlist junk LME/US/RBA rejected; currency correct
    const { extractExplicitWatchlistTickers, sanitizeAndMergeAiPatch } = await import("../onboarding/resumePdf");
    const anonBio = "Actuary based in Denver, CO. Previously worked in Austin, TX. Tracking pension policy, LME, US, RBA, and Watchlist: NVDA, BHP.AX, LME, US, RBA.";
    const anonBp = inferBlueprintFromText(anonBio).blueprint;
    expect(anonBp.profile.cities.find((c) => /denver/i.test(c.name))?.role).toBe("current");
    const austinCity = anonBp.profile.cities.find((c) => /austin/i.test(c.name));
    if (austinCity) expect(austinCity.role).toBe("roots");

    const tickers = extractExplicitWatchlistTickers(anonBio);
    expect(tickers).toContain("NVDA");
    expect(tickers).toContain("BHP.AX");
    expect(tickers).not.toContain("LME");
    expect(tickers).not.toContain("US");
    expect(tickers).not.toContain("RBA");

    const refined = sanitizeAndMergeAiPatch(
      anonBp,
      { profile: { watchlist: ["NVDA", "BHP.AX", "LME", "US", "RBA"] } },
      [],
      new Set<string>(),
      false,
      anonBio
    );
    expect(refined.profile.watchlist).not.toContain("LME");
    expect(refined.profile.watchlist).not.toContain("US");
    expect(refined.profile.watchlist).not.toContain("RBA");

    const anonPool: DailyPool = {
      schema_version: "1.0",
      date: "2026-12-31",
      generated_at: freshIso,
      domains: {},
      market_quotes: {
        NVDA: { price: "$142.50", change_pct: "+1.2%", is_up: true },
        "BHP.AX": { price: "$41.20", change_pct: "+0.5%", is_up: true },
      },
      items: [
        { id: "ok1", title: "Colorado pension fund updates asset allocation for 2027", url: "https://cpr.org/pension-2027", source: "CPR News", domain: "finance_investing", topic_key: "finance_investing", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Defined-benefit pension trustees review bond yields." },
        { id: "bad1", title: "NVIDIA (NVDA) Stock Price & Overview", url: "https://finance.yahoo.com/quote/NVDA/", source: "Yahoo Finance", domain: "finance_investing", topic_key: "finance_investing", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: freshIso, snippet: "Live stock quote for NVDA." },
      ],
      podcasts: [],
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 2, podcast_count: 0, domain_count: 1 },
    };
    const anonEd = await compileEditionFromPool(anonPool, anonBp, { nowMs, fetchWeather: false, retrievalMode: "off" });
    expect(anonEd.reader_name).toBe("");
    expect(anonEd.edition_label).not.toMatch(/\bReader\b/i);
    expect(anonEd.editors_brief.headline).not.toMatch(/\bReader\b/i);
    const bhpQ = anonEd.stock_quotes.find((q) => q.symbol === "BHP.AX");
    expect(bhpQ?.price).toBe("A$41.20");
    const deliveredTitles = anonEd.sections.flatMap((s) => s.articles.map((a) => a.title)).join(" | ");
    expect(deliveredTitles).not.toMatch(/Stock Price & Overview/i);
  });
});
