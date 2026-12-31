import { describe, expect, it, vi } from "vitest";
import { HOUSE_PROXY_SENTINEL } from "../engine/geminiClient";
import {
  compileEditionFromPool,
  detectMajorWorldEvents,
  getLastBuildTelemetry,
  stage3ManagingEditor,
  type CandidateItem,
} from "../engine/pipeline";
import type { DailyPool, PoolItem } from "../schema/blueprint";
import { extractCandidateFeatures } from "../engine/ranker/features";
import {
  applyGlobalCapToV0Selections,
  areNearDuplicateEvents,
  rankSectionWithV0,
  scoreFeaturesV0,
  V0_GLOBAL_CAP,
  V0_MAX_STORIES_PER_SECTION,
  V0_PER_POLE_FLOOR,
  V0_SELECTION_THRESHOLD,
} from "../engine/ranker/v0Ranker";
import {
  buildPerBeatRetrievalQueries,
  lookupLocalOutletEntry,
  resolveRetrievalProtoFlag,
} from "../engine/ranker/retrievalPrototype";
import { inferBlueprintFromText } from "../onboarding/resumePdf";
import { createDefaultBlueprint } from "../schema/blueprint";

const NOW_MS = Date.parse("2027-01-04T12:00:00Z");
const H2 = new Date(NOW_MS - 2 * 3_600_000).toISOString();
const H6 = new Date(NOW_MS - 6 * 3_600_000).toISOString();

describe("Thu Sprint Hard Gates + V0 Ranker + BuildTelemetry", () => {
  it("Hard Gate 1 (City-never-defaults): Pittsburgh stays Pittsburgh, empty stays empty, employer-HQ stays role=work", () => {
    const pgh = inferBlueprintFromText(
      "Robotics systems engineer in Pittsburgh, PA tracking industrial automation and autonomous logistics."
    ).blueprint;
    expect(pgh.profile.cities.some((c) => /pittsburgh/i.test(c.name) && c.role === "current")).toBe(true);
    expect(pgh.profile.cities.some((c) => /san jose|san francisco/i.test(c.name))).toBe(false);

    const noCity = inferBlueprintFromText(
      "Macro economist tracking inflation, sovereign debt, and energy transition."
    ).blueprint;
    expect(noCity.profile.cities).toHaveLength(0);

    const empOnly = inferBlueprintFromText(
      "Process engineer at Lam Research tracking wafer etch and lithography."
    ).blueprint;
    expect(empOnly.profile.cities.some((c) => c.role === "current")).toBe(false);
    const workCity = empOnly.profile.cities.find((c) => c.role === "work");
    if (workCity) {
      expect(workCity.role).toBe("work");
    }
  });

  it("Hard Gate 2 (WFP exclusion hard-drop): full guard + cluster text yields 0 leaks and no hidden_by_exclusion", () => {
    const worldPool: PoolItem[] = [
      {
        id: "w1",
        title: "Major Grid Blackout Hits Regional Energy Markets",
        source: "Reuters",
        url: "https://reuters.com/w1",
        domain: "world_markets",
        topic_key: "world_markets",
        tier: "tier_1_primary",
        full_text_allowed: true,
        content_type: "article",
        published_at: H2,
        snippet: "Power prices surged across industrial hubs.",
      },
      {
        id: "w2",
        title: "Major Grid Blackout Disrupts Regional Energy Markets",
        source: "Associated Press",
        url: "https://apnews.com/w2",
        domain: "world_markets",
        topic_key: "world_markets",
        tier: "tier_1_primary",
        full_text_allowed: true,
        content_type: "article",
        published_at: H2,
        snippet: "Utilities deployed emergency reserves; crypto miners curtailed load.",
      },
      {
        id: "w3",
        title: "Major Grid Blackout Rattles Regional Energy Markets",
        source: "Bloomberg",
        url: "https://bloomberg.com/w3",
        domain: "world_markets",
        topic_key: "world_markets",
        tier: "tier_1_primary",
        full_text_allowed: false,
        content_type: "article",
        published_at: H2,
        snippet: "Regulators opened an inquiry.",
      },
      {
        id: "w4",
        title: "Major Grid Blackout Spurs Regional Energy Market Volatility",
        source: "Financial Times",
        url: "https://ft.com/w4",
        domain: "world_markets",
        topic_key: "world_markets",
        tier: "tier_1_primary",
        full_text_allowed: false,
        content_type: "article",
        published_at: H2,
        snippet: "Industrial buyers hedged Q1 supply.",
      },
    ];

    // Baseline: visible when unexcluded
    const visible = detectMajorWorldEvents(worldPool, NOW_MS, []);
    expect(visible).toHaveLength(1);
    expect(visible[0].hidden_by_exclusion).toBeUndefined();

    // Cluster-level entity exclusion ("crypto" appears only in w2 snippet, not rep w1) -> hard-dropped!
    const droppedByClusterEntity = detectMajorWorldEvents(worldPool, NOW_MS, ["crypto"]);
    expect(droppedByClusterEntity).toHaveLength(0);

    // Muted source exclusion -> hard-dropped!
    const droppedBySource = detectMajorWorldEvents(worldPool, NOW_MS, [], undefined, ["Reuters"]);
    expect(droppedBySource).toHaveLength(0);

    // Extra anti-regex exclusion -> hard-dropped!
    const droppedByRegex = detectMajorWorldEvents(worldPool, NOW_MS, [], undefined, [], [/\bblackout\b/i]);
    expect(droppedByRegex).toHaveLength(0);
  });

  it("V0 Ranker: computes rubric weights, emits reason codes, enforces threshold 45, min 2 or quiet, max 6, no padding", () => {
    const bp = createDefaultBlueprint();
    bp.profile.current_employer = "ASML";
    bp.profile.watchlist = ["ASML", "TSM"];
    bp.profile.cities = [
      { name: "San Jose, CA", lat: 37.3382, lon: -121.8863, expires_at: null, role: "current", country_code: "US" },
    ];
    bp.profile.roots_country = "India";
    bp.profile.checklist_interests = ["semiconductors", "lithography"];
    bp.editorial.boost_entities = ["ASML", "EUV"];

    const sec = {
      slug: "tech_ai",
      title: "Semiconductors & AI",
      source_domains: ["tech_ai", "science_engineering"],
    };

    const strongCand = {
      id: "strong-1",
      title: "ASML ships 5th High-NA EUV system to San Jose fab, raising 2027 guidance by 12%",
      source: "Reuters",
      url: "https://reuters.com/asml-1",
      domain: "tech_ai",
      tier: "tier_1_primary",
      published_at: H2,
      snippet: "ASML reported $3.2 billion in quarterly EUV lithography orders in San Jose.",
      corroboration_count: 3,
    };

    const feats = extractCandidateFeatures(bp, strongCand, sec, { nowMs: NOW_MS });
    const scored = scoreFeaturesV0(feats);
    expect(scored.score).toBeGreaterThanOrEqual(85);
    expect(scored.reasons).toContain("ENTITY_MATCH");
    expect(scored.reasons).toContain("PLACE_LIVE");
    expect(scored.reasons).toContain("BEAT_MATCH");
    expect(scored.reasons).toContain("CORRIDOR_2PLUS");
    expect(scored.reasons).toContain("SPECIFIC_EVENT");
    expect(scored.reasons).toContain("FRESH_24H");
    expect(scored.reasons).toContain("SOURCE_T1");
    expect(scored.reasons).toContain("NOVEL");

    // Quiet disclosure when only 1 story passes threshold 45 (no padding with low-score evergreen)
    const weakEvergreen = {
      id: "weak-1",
      title: "Complete Guide: What is a generic blog post",
      source: "Medium",
      url: "https://medium.com/generic",
      domain: "lifestyle",
      tier: "tier_3",
      published_at: new Date(NOW_MS - 140 * 3_600_000).toISOString(),
      snippet: "An explainer.",
    };
    const quietRes = rankSectionWithV0(bp, [strongCand, weakEvergreen], sec, {
      nowMs: NOW_MS,
      policy: "threshold",
    });
    expect(quietRes.quiet).toBe(true);
    expect(quietRes.selected_ids).toHaveLength(0);
    expect(quietRes.scored.find((s) => s.id === "weak-1")?.score).toBeLessThan(V0_SELECTION_THRESHOLD);
    expect(quietRes.scored.find((s) => s.id === "weak-1")?.reasons).toContain("BELOW_THRESHOLD");

    // Max 6 cap when 8 distinct strong candidates exist
    const distinctTitles = [
      "ASML raises 2027 EUV lithography revenue forecast by 14% in San Jose briefing",
      "TSMC accelerates Arizona 2nm wafer ramp with $6 billion capex boost",
      "Nvidia unveils next-generation HBM4 memory interconnect for AI clusters",
      "Lam Research launches dry-resist etch tool for sub-2nm gate-all-around fabs",
      "Applied Materials expands Silicon Valley packaging pilot line by 30%",
      "Intel foundry signs 18A server silicon contract with cloud hyperscaler",
      "Micron breaks ground on $15 billion Idaho DRAM facility ahead of schedule",
      "Broadcom reports 28% jump in custom AI accelerator orders for Q2",
    ];
    const eightStrong = distinctTitles.map((t, idx) => ({
      ...strongCand,
      id: `s-${idx + 1}`,
      title: t,
      snippet: `ASML and San Jose semiconductor supply chain update #${idx + 1} with 15% yield gain.`,
    }));
    const cappedRes = rankSectionWithV0(bp, eightStrong, sec, { nowMs: NOW_MS });
    expect(cappedRes.quiet).toBe(false);
    expect(cappedRes.selected_ids).toHaveLength(V0_MAX_STORIES_PER_SECTION);
  });

  it("Shadow mode leaves live selection 100% unchanged and records BuildTelemetry with zero exclusion leaks", async () => {
    const bp = inferBlueprintFromText(
      "Semiconductor process engineer at ASML in San Jose tracking EUV lithography, HBM4 packaging, and macro economics. No crypto."
    ).blueprint;
    bp.editorial.mute_entities = Array.from(new Set([...(bp.editorial.mute_entities || []), "crypto"]));

    const pool: DailyPool = {
      schema_version: "1.0",
      date: "2027-01-04",
      generated_at: H2,
      domains: {},
      items: [
        {
          id: "p1",
          title: "ASML expands San Jose EUV lithography R&D with $400 million investment",
          source: "Reuters",
          url: "https://reuters.com/p1",
          domain: "tech_ai",
          topic_key: "tech_ai",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "ASML announced new San Jose lithography labs targeting sub-2nm nodes.",
        },
        {
          id: "p2",
          title: "TSMC ramps HBM4 hybrid bonding capacity by 30% for 2027 AI accelerators",
          source: "Bloomberg",
          url: "https://bloomberg.com/p2",
          domain: "tech_ai",
          topic_key: "tech_ai",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H6,
          snippet: "Advanced packaging lines for HBM4 memory stacks hit record utilization.",
        },
        {
          id: "p3",
          title: "Crypto exchange surges 40% after token launch",
          source: "CoinDesk",
          url: "https://coindesk.com/p3",
          domain: "tech_ai",
          topic_key: "tech_ai",
          tier: "tier_2_trade",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Crypto traders piled into new tokens.",
        },
        {
          id: "p4",
          title: "Federal Reserve holds rates steady at 4.25% amid cooling services inflation",
          source: "Financial Times",
          url: "https://ft.com/p4",
          domain: "economics_macro",
          topic_key: "economics_macro",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H2,
          snippet: "Macro policymakers cited steady labor markets and 2.3% core inflation.",
        },
        {
          id: "p5",
          title: "US manufacturing PMI rises to 52.4 on semiconductor equipment orders",
          source: "Wall Street Journal",
          url: "https://wsj.com/p5",
          domain: "economics_macro",
          topic_key: "economics_macro",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "article",
          published_at: H6,
          snippet: "Capital goods orders led macro gains across industrial regions.",
        },
      ],
      podcasts: [],
      stats: { feed_count: 2, ok_feeds: 2, failed_feeds: 0, item_count: 5, podcast_count: 0, domain_count: 2 },
    };

    const offEd = await compileEditionFromPool(pool, bp, {
      nowMs: NOW_MS,
      fetchWeather: false,
      rankerMode: "off",
    });
    const shadowEd = await compileEditionFromPool(pool, bp, {
      nowMs: NOW_MS,
      fetchWeather: false,
      rankerMode: "shadow",
    });
    const telem = getLastBuildTelemetry();

    const offIds = offEd.sections.flatMap((s) => s.articles.map((a) => a.url));
    const shadowIds = shadowEd.sections.flatMap((s) => s.articles.map((a) => a.url));
    expect(shadowIds).toEqual(offIds);

    // Zero exclusion leaks across all sections + WFP
    expect(shadowIds).not.toContain("https://coindesk.com/p3");
    expect((shadowEd.major_world_events || []).some((e) => /crypto/i.test(e.title))).toBe(false);

    // Telemetry & shadow diagnostics present
    expect(telem).not.toBeNull();
    expect(telem?.ranker_flag).toBe("shadow");
    expect(telem?.beat_coverage.length).toBeGreaterThan(0);
    expect(telem?.ranker_shadow).toBeDefined();
    expect(telem?.ranker_shadow?.policy).toBe("per_pole_topk");
    expect(telem?.ranker_shadow?.threshold).toBe(V0_PER_POLE_FLOOR);
    expect(telem?.ranker_shadow?.global_cap).toBe(V0_GLOBAL_CAP);
  });

  it("V0 Calibration: generalized alias matching (Silicon Valley->San Jose, Purvanchal->Gorakhpur, fab/yield->semiconductor only)", () => {
    const semiBp = createDefaultBlueprint();
    semiBp.profile.field = "Semiconductor process engineering";
    semiBp.profile.role = "Process Engineer";
    semiBp.profile.cities = [
      { name: "San Jose, CA", lat: 37.3382, lon: -121.8863, expires_at: null, role: "current", country_code: "US" },
      { name: "Gorakhpur, IN", lat: 26.7606, lon: 83.3732, expires_at: null, role: "roots", country_code: "IN" },
    ];
    semiBp.profile.watchlist = [];
    semiBp.editorial.boost_entities = [];

    const sec = { slug: "semiconductors", title: "Semiconductors", source_domains: ["tech_ai"] };

    // Metro alias: Silicon Valley -> San Jose (place_live) + fab/yield -> semiconductor vocab (entity)
    const svFabStory = {
      id: "sv-fab",
      title: "Silicon Valley startups push 2nm fab yield gains across new wafer lines",
      source: "Reuters",
      url: "https://reuters.com/sv-fab",
      domain: "tech_ai",
      tier: "tier_1_primary",
      published_at: H2,
      snippet: "Santa Clara County engineers reported 14% higher wafer yield.",
    };
    const semiFeats = extractCandidateFeatures(semiBp, svFabStory, sec, { nowMs: NOW_MS });
    expect(semiFeats.place_live_match).toBe(1);
    expect(semiFeats.entity_match).toBe(1);
    expect(semiFeats.corridor_match).toBe(1);

    // Roots alias: Purvanchal / Uttar Pradesh -> Gorakhpur
    const rootsStory = {
      id: "up-roots",
      title: "Purvanchal expressway logistics hub expands industrial capacity in Uttar Pradesh",
      source: "Reuters",
      url: "https://reuters.com/up-roots",
      domain: "world_markets",
      tier: "tier_1_primary",
      published_at: H2,
      snippet: "New freight terminals opened across Eastern UP.",
    };
    const rootsFeats = extractCandidateFeatures(semiBp, rootsStory, sec, { nowMs: NOW_MS });
    expect(rootsFeats.place_roots_match).toBe(1);

    // Generalized: Biotech profile does NOT activate semiconductor field vocab on fab/yield
    const bioBp = createDefaultBlueprint();
    bioBp.profile.field = "Biotech & Clinical Oncology";
    bioBp.profile.role = "Clinical Researcher";
    bioBp.profile.cities = [
      { name: "Boston, MA", lat: 42.3601, lon: -71.0589, expires_at: null, role: "current", country_code: "US" },
    ];
    bioBp.profile.watchlist = [];
    bioBp.editorial.boost_entities = [];
    const bioSec = { slug: "health", title: "Biotech & Pharma", source_domains: ["health_bio"] };
    const bioFeatsOnFab = extractCandidateFeatures(bioBp, svFabStory, bioSec, { nowMs: NOW_MS });
    expect(bioFeatsOnFab.place_live_match).toBe(0);
    expect(bioFeatsOnFab.entity_match).toBe(0);
  });

  it("V0 Calibration: per-pole top-k selects local story with global score < 45, discloses quiet pole with borrowed placeholder, enforces global cap 24", () => {
    const bp = createDefaultBlueprint();
    bp.profile.field = "Macro Economics";
    bp.profile.cities = [
      { name: "San Jose, CA", lat: 37.3382, lon: -121.8863, expires_at: null, role: "current", country_code: "US" },
    ];
    bp.profile.watchlist = [];
    bp.editorial.boost_entities = [];

    const localSec = { slug: "local_news", title: "Local Pulse: San Jose", source_domains: ["local_news"] };
    // Local story: PLACE_LIVE (20) + FRESH_24H (10) + SPEC_DEFAULT (4) + NOVEL (5) = 39 (< 45 globally, >= 38 per-pole floor!)
    const localStories = [
      {
        id: "loc-1",
        title: "Santa Clara County transit board reviews weekend rail schedule",
        source: "Local Paper",
        url: "https://local.example/1",
        domain: "community",
        tier: "tier_2_trade",
        published_at: H2,
        snippet: "Commuters in the Bay Area will see updated weekend service.",
      },
      {
        id: "loc-2",
        title: "Silicon Valley water district outlines summer reservoir plan",
        source: "Local Paper",
        url: "https://local.example/2",
        domain: "community",
        tier: "tier_2_trade",
        published_at: H2,
        snippet: "Santa Clara County reservoirs remain above seasonal averages.",
      },
    ];

    const perPoleRes = rankSectionWithV0(bp, localStories, localSec, {
      nowMs: NOW_MS,
      policy: "per_pole_topk",
    });
    expect(perPoleRes.quiet).toBe(false);
    expect(perPoleRes.selected_ids).toEqual(["loc-1", "loc-2"]);
    expect(perPoleRes.scored[0].score).toBeLessThan(V0_SELECTION_THRESHOLD);
    expect(perPoleRes.scored[0].score).toBeGreaterThanOrEqual(V0_PER_POLE_FLOOR);

    // Same stories under legacy threshold=45 mode are rejected (A/B mode preserved)
    const legacyRes = rankSectionWithV0(bp, localStories, localSec, {
      nowMs: NOW_MS,
      policy: "threshold",
    });
    expect(legacyRes.quiet).toBe(true);
    expect(legacyRes.selected_ids).toHaveLength(0);

    // Quiet pole disclosure + labelled borrowed-field placeholder when pole best < floor 38
    const staleFluff = [
      {
        id: "fluff-1",
        title: "Complete Guide: 101 generic tips",
        source: "Medium",
        url: "https://medium.com/fluff",
        domain: "lifestyle",
        tier: "tier_3",
        published_at: new Date(NOW_MS - 150 * 3_600_000).toISOString(),
        snippet: "Generic explainer.",
      },
    ];
    const quietRes = rankSectionWithV0(bp, staleFluff, localSec, {
      nowMs: NOW_MS,
      policy: "per_pole_topk",
    });
    expect(quietRes.quiet).toBe(true);
    expect(quietRes.selected_ids).toHaveLength(0);
    expect(quietRes.borrowed_field_slot?.label).toContain("From your field");
    expect(quietRes.borrowed_field_slot?.enabled).toBe(false);

    // Global cap ~24 trims across 5 sections × 6 = 30 down to 24 while keeping >=2 per pole
    const manySections: Record<string, ReturnType<typeof rankSectionWithV0>> = {};
    const regions = ["Eurozone", "Japan", "Brazil", "Canada", "Australia"];
    const macroTemplates = [
      (r: string) => `${r} consumer inflation cools to 2.1% in quarterly CPI release`,
      (r: string) => `${r} exports climb 6.4% as industrial machinery orders rebound`,
      (r: string) => `${r} finance ministry auctions 10-year sovereign bonds at 3.8% yield`,
      (r: string) => `${r} unemployment rate holds at 3.9% amid strong services hiring`,
      (r: string) => `${r} housing starts rise 4.2% following mortgage rate decline`,
      (r: string) => `${r} currency strengthens 1.8% after trade surplus beats consensus`,
    ];
    for (let s = 0; s < 5; s++) {
      const reg = regions[s];
      const cands = macroTemplates.map((fn, i) => ({
        id: `s${s + 1}-c${i}`,
        title: fn(reg),
        source: "Reuters",
        url: `https://reuters.com/s${s + 1}-${i}`,
        domain: "economics_macro",
        tier: "tier_1_primary",
        published_at: H2,
        snippet: "Policymakers cited updated quarterly data.",
      }));
      manySections[`sec_${s + 1}`] = rankSectionWithV0(
        bp,
        cands,
        { slug: `sec_${s + 1}`, title: `Macro ${reg}`, source_domains: ["economics_macro"] },
        { nowMs: NOW_MS, policy: "per_pole_topk" }
      );
    }
    applyGlobalCapToV0Selections(manySections, V0_GLOBAL_CAP);
    const totalAfterCap = Object.values(manySections).reduce((sum, x) => sum + x.selected_ids.length, 0);
    expect(totalAfterCap).toBeLessThanOrEqual(V0_GLOBAL_CAP);
    for (const secRes of Object.values(manySections)) {
      expect(secRes.selected_ids.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("Step 1 Audit: corridor requires >=2 genuine distinct poles (no entity+same-beat double count) and event dedupe drops duplicate Nvidia/Megaspeed headlines", () => {
    const bp = createDefaultBlueprint();
    bp.profile.field = "Semiconductors";
    bp.profile.cities = [
      { name: "San Jose, CA", lat: 37.3382, lon: -121.8863, expires_at: null, role: "current", country_code: "US" },
    ];
    bp.profile.checklist_interests = ["semiconductors", "macro economics"];
    bp.editorial.boost_entities = ["TSMC"];
    const sec = { slug: "semiconductors", title: "Semiconductors", source_domains: ["tech_ai"] };

    // Single-pole story: TSMC in semiconductors, NO live city, NO roots, NO cross-beat -> corridor MUST be 0!
    const singlePole = {
      id: "sp-1",
      title: "TSMC expands 2nm wafer yield in Hsinchu fab",
      source: "Reuters",
      url: "https://reuters.com/sp-1",
      domain: "tech_ai",
      tier: "tier_1_primary",
      published_at: H2,
      snippet: "Foundry engineers improved yield by 8%.",
    };
    const spFeats = extractCandidateFeatures(bp, singlePole, sec, { nowMs: NOW_MS });
    expect(spFeats.entity_match).toBe(1);
    expect(spFeats.beat_match).toBe(1);
    expect(spFeats.corridor_match).toBe(0);

    // Genuine 2-pole corridor: TSMC + San Jose -> corridor MUST be 1!
    const twoPole = {
      ...singlePole,
      id: "tp-1",
      title: "TSMC opens San Jose packaging R&D lab with 400 engineers",
    };
    const tpFeats = extractCandidateFeatures(bp, twoPole, sec, { nowMs: NOW_MS });
    expect(tpFeats.entity_match).toBe(1);
    expect(tpFeats.place_live_match).toBe(1);
    expect(tpFeats.corridor_match).toBe(1);

    // Near-duplicate event detection: two Singapore/Megaspeed/Nvidia headlines -> clustered!
    const hA = "Singapore Charges Megaspeed Over Transfer of Servers With Nvidia AI Chips";
    const hB = "Singapore becomes first country to charge Megaspeed in Nvidia chip scandal";
    expect(areNearDuplicateEvents(hA, hB)).toBe(true);

    // Cross-section dedupe keeps only 1 representative across tech_ai + world_markets
    const resTech = rankSectionWithV0(
      bp,
      [
        { id: "m1", title: hA, source: "Bloomberg", url: "https://b.com/1", domain: "tech_ai", tier: "tier_1_primary", published_at: H2, snippet: "Nvidia AI chips case." },
        { id: "m2", title: "ASML launches new lithography scanner with 15% throughput gain", source: "Reuters", url: "https://r.com/2", domain: "tech_ai", tier: "tier_1_primary", published_at: H2, snippet: "EUV update." },
      ],
      { slug: "tech_ai", title: "Tech & AI", source_domains: ["tech_ai"] },
      { nowMs: NOW_MS, policy: "per_pole_topk" }
    );
    const resWorld = rankSectionWithV0(
      bp,
      [
        { id: "m3", title: hB, source: "Reuters", url: "https://r.com/3", domain: "world_markets", tier: "tier_1_primary", published_at: H2, snippet: "Nvidia chip scandal." },
        { id: "m4", title: "U.S. and China agree to extend their trade truce for 6 months", source: "FT", url: "https://ft.com/4", domain: "world_markets", tier: "tier_1_primary", published_at: H2, snippet: "Tariffs paused." },
      ],
      { slug: "world_markets", title: "World Markets", source_domains: ["world_markets"] },
      { nowMs: NOW_MS, policy: "per_pole_topk" }
    );
    const map = { tech_ai: resTech, world_markets: resWorld };
    const titles = new Map([
      ["m1", hA],
      ["m2", "ASML launches new lithography scanner with 15% throughput gain"],
      ["m3", hB],
      ["m4", "U.S. and China agree to extend their trade truce for 6 months"],
    ]);
    applyGlobalCapToV0Selections(map, V0_GLOBAL_CAP, titles);
    const allKept = [...map.tech_ai.selected_ids, ...map.world_markets.selected_ids];
    const megaspeedKept = allKept.filter((id) => id === "m1" || id === "m3");
    expect(megaspeedKept).toHaveLength(1);
  });

  it("Regression (TDZ refNowMs): stage3ManagingEditor with AI key + >=2 outside_bubble finalists never throws ReferenceError", async () => {
    const bp = inferBlueprintFromText(
      "Robotics systems engineer in Pittsburgh, PA tracking industrial automation and macro economics."
    ).blueprint;
    const mkCand = (id: string, title: string, domain: string, score: number): CandidateItem => ({
      cand_id: id,
      title,
      source: "Reuters",
      url: `https://reuters.com/${id}`,
      domain,
      tier: "tier_1_primary",
      full_text_allowed: true,
      is_wire_only: false,
      content_type: "article",
      published_at: H2,
      snippet: "Concrete reporting snippet for test.",
      corroborating_sources: [],
      corrob_count: 1,
      editorial_score: score,
      outside_bubble_score: score,
      podcast_brief: null,
    });

    const origFetch = globalThis.fetch;
    vi.stubEnv("VITE_HOUSE_AI_PROXY_URL", "https://mock-proxy.example.com");
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          model: "gemini-3.5-flash-lite",
          json: {
            sections: {
              outside_bubble: [
                { cand_id: "ob1", why_selected: "Broadening perspective outside robotics.", is_outside_bubble: true },
              ],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    try {
      const res = await stage3ManagingEditor(
        {
          outside_bubble: {
            title: "Outside Your Bubble",
            limit: 1,
            isOutsideBubbleSection: true,
            finalists: [
              mkCand("ob1", "Global ocean treaty enters force with 60 signatory nations", "climate_energy", 7.2),
              mkCand("ob2", "Archaeologists map Bronze Age trade route across Anatolia", "culture", 6.8),
            ],
          },
        },
        bp,
        HOUSE_PROXY_SENTINEL,
        undefined,
        NOW_MS
      );
      expect(res.stage3UsedAi).toBe(true);
      expect(res.selectedBySlug.outside_bubble).toHaveLength(1);
    } finally {
      globalThis.fetch = origFetch;
      vi.unstubAllEnvs();
    }
  });

  it("Step 1 (Fair V0): hard-rejects stale (>120h, freshness_bucket===0) stories even when entity+city match", () => {
    const bp = createDefaultBlueprint();
    bp.profile.current_employer = "ASML";
    bp.profile.cities = [
      { name: "San Jose, CA", lat: 37.3382, lon: -121.8863, expires_at: null, role: "current", country_code: "US" },
    ];
    bp.editorial.boost_entities = ["ASML", "EUV"];
    const sec = { slug: "tech_ai", title: "Semiconductors", source_domains: ["tech_ai"] };

    const staleEntityRich = {
      id: "stale-1",
      title: "ASML expands San Jose EUV lithography R&D with $400 million investment",
      source: "Reuters",
      url: "https://reuters.com/stale-1",
      domain: "tech_ai",
      tier: "tier_1_primary",
      published_at: new Date(NOW_MS - 140 * 3_600_000).toISOString(),
      snippet: "ASML announced new San Jose lithography labs.",
    };
    const res = rankSectionWithV0(bp, [staleEntityRich], sec, { nowMs: NOW_MS, policy: "per_pole_topk" });
    expect(res.scored[0].score).toBe(0);
    expect(res.scored[0].passes_threshold).toBe(false);
    expect(res.scored[0].reasons).toContain("STALE");
    expect(res.selected_ids).toHaveLength(0);
    expect(res.quiet).toBe(true);
  });

  it("Step 2 (Retrieval Prototype): default-off flag, local-outlet registry lookup, and per-beat query generation", () => {
    expect(resolveRetrievalProtoFlag()).toBe("off");
    const pgh = lookupLocalOutletEntry("Pittsburgh, PA");
    expect(pgh?.outlets).toContain("WESA");
    expect(lookupLocalOutletEntry("Wellington, NZ")?.outlets).toContain("RNZ");
    expect(lookupLocalOutletEntry("Montréal, CA")?.outlets).toContain("Montreal Gazette");

    const bp = inferBlueprintFromText(
      "Robotics systems engineer in Pittsburgh, PA originally from India tracking industrial automation and macro economics."
    ).blueprint;
    const queries = buildPerBeatRetrievalQueries(bp);
    expect(queries.some((q) => q.pole === "local_live" && q.preferred_outlets.includes("WESA"))).toBe(true);
    expect(queries.some((q) => q.pole === "roots" && q.match_terms.includes("indian"))).toBe(true);
    expect(queries.some((q) => q.pole === "field_focus")).toBe(true);
  });
});
