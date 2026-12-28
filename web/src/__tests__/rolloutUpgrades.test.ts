import { describe, expect, it } from "vitest";
import {
  buildResumeFollowUpAiPrompt,
  parseAiContextResponse,
} from "../onboarding/aiContextPrompt";
import { inferBlueprintFromText, inferCareerTimeline } from "../onboarding/resumePdf";
import { fuseBlueprintsCumulatively } from "../onboarding/dossierFusion";
import { compileEditionFromPool, stage2ScoreFinalists } from "../engine/pipeline";
import { detectAiProvider, normalizeHouseProxyUrl, sanitizeApiKey } from "../engine/geminiClient";
import { getNextEditionSchedule } from "../outputs/FiniteEditionFooter";
import { compileMorningAudioScript } from "../outputs/audioPlayer";
import { resolveEditorialMood } from "../editor/moodEngine";
import {
  createDefaultBlueprint,
  validateBlueprint,
  type DailyPool,
} from "../schema/blueprint";
import { createEmptyTasteProfile } from "../storage/db";

describe("AI Context Copy-Paste Prompt Parser", () => {
  it("parses fenced JSON from ChatGPT/Claude/Gemini with politics/business & podcasts", () => {
    const aiReply = `Here is your Morning Gazette profile:
\`\`\`json
{
  "name": "Maya",
  "role": "Staff Device Physicist",
  "field": "Semiconductor Devices & Photonics",
  "education_level": "phd",
  "research_depth": 92,
  "cities": ["Austin, TX"],
  "companies_and_orgs": ["TSMC", "IMEC"],
  "watchlist": ["TSM", "ASML", "NVDA"],
  "politics_vs_business": "business_heavy",
  "topics_to_boost": ["GAAFET", "silicon photonics", "packaging"],
  "topics_to_mute": ["celebrity gossip"],
  "favorite_podcasts": ["Asianometry", "BG2Pod"],
  "tracked_voices": ["Jensen Huang", "Lisa Su"],
  "growth_goals": ["High-NA EUV scaling limits"]
}
\`\`\``;

    const { blueprint, parsedStructuredJson } = parseAiContextResponse(aiReply);
    expect(parsedStructuredJson).toBe(true);
    expect(validateBlueprint(blueprint).valid).toBe(true);
    expect(blueprint.profile.name).toBe("Maya");
    expect(blueprint.profile.education_level).toBe("phd");
    expect(blueprint.profile.research_depth).toBe(92);
    expect(blueprint.editorial.politics_vs_business).toBe("business_heavy");
    expect(blueprint.editorial.favorite_podcasts).toContain("Asianometry");
    expect(blueprint.editorial.tracked_voices).toContain("Jensen Huang");
    expect(blueprint.sections.some((s) => s.slug === "podcast_pulse")).toBe(true);
  });
});

describe("Politics vs. Business Toggle & High-Impact Journals Scoring", () => {
  it("prioritizes peer-reviewed journals (IEEE EDL / Nature Comms) for high research depth", () => {
    const bp = createDefaultBlueprint({
      profile: {
        name: "Dr. Patel",
        role: "Device Physicist",
        field: "Semiconductors",
        education_level: "phd",
        research_depth: 90,
        watchlist: ["TSM"],
        cities: [{ name: "San Jose, CA", lat: 37.33, lon: -121.88, expires_at: null }],
        growth_goals: ["Next-gen transistor physics"],
        outside_bubble_locked: true,
      },
    });
    const nowIso = new Date().toISOString();
    const candidates = [
      {
        cand_id: "preprint",
        title: "Oxide channel stability study in scaled devices",
        source: "arXiv Mesoscale & Semis",
        url: "https://arxiv.org/abs/2612.00001",
        domain: "semiconductors",
        tier: "tier_1_primary" as const,
        full_text_allowed: true,
        is_wire_only: false,
        content_type: "paper" as const,
        is_peer_reviewed_journal: false,
        published_at: nowIso,
        snippet: "A detailed investigation of oxide channel stability across temperature cycles with full measurements and analysis across wafers and materials.".repeat(2),
        corroborating_sources: [],
        corrob_count: 1,
        editorial_score: 0,
        outside_bubble_score: 0,
        podcast_brief: null,
      },
      {
        cand_id: "edl",
        title: "Oxide channel stability study in scaled devices",
        source: "IEEE Electron Device Letters (EDL)",
        url: "https://ieeexplore.ieee.org/document/11755529",
        domain: "semiconductors",
        tier: "tier_1_primary" as const,
        full_text_allowed: true,
        is_wire_only: false,
        content_type: "paper" as const,
        is_peer_reviewed_journal: true,
        published_at: nowIso,
        snippet: "A detailed investigation of oxide channel stability across temperature cycles with full measurements and analysis across wafers and materials.".repeat(2),
        corroborating_sources: [],
        corrob_count: 1,
        editorial_score: 0,
        outside_bubble_score: 0,
        podcast_brief: null,
      },
    ];

    const ranked = stage2ScoreFinalists(candidates, bp, "Semiconductors", createEmptyTasteProfile());
    expect(ranked[0].cand_id).toBe("edl");
    expect(ranked[0].editorial_score).toBeGreaterThan(ranked[1].editorial_score);
  });

  it("shifts World & Markets ranking according to politics_vs_business toggle", () => {
    const nowIso = new Date().toISOString();
    const makeCand = (id: string, domain: string, title: string, snippet: string) => ({
      cand_id: id,
      title,
      source: "Reuters",
      url: `https://example.org/${id}`,
      domain,
      tier: "tier_1_primary" as const,
      full_text_allowed: true,
      is_wire_only: false,
      content_type: "article" as const,
      published_at: nowIso,
      snippet,
      corroborating_sources: [],
      corrob_count: 1,
      editorial_score: 0,
      outside_bubble_score: 0,
      podcast_brief: null,
    });

    const poolCands = [
      makeCand(
        "pol",
        "geopolitics",
        "Senate lawmakers advance sweeping export control legislation and tariffs",
        "Congressional lawmakers and foreign policy officials debated new sanctions, tariffs, and antitrust legislation in Washington today."
      ),
      makeCand(
        "biz",
        "finance_investing",
        "Cloud giants lift quarterly capex guidance after strong earnings beat",
        "Quarterly revenue and operating margin jumped as investors reacted to acquisition deals, IPO demand, and strong corporate earnings."
      ),
    ];

    const polBp = createDefaultBlueprint({
      editorial: {
        ...createDefaultBlueprint().editorial,
        politics_vs_business: "politics_heavy",
      },
    });
    const bizBp = createDefaultBlueprint({
      editorial: {
        ...createDefaultBlueprint().editorial,
        politics_vs_business: "business_heavy",
      },
    });

    const polRanked = stage2ScoreFinalists(structuredClone(poolCands), polBp, "World", createEmptyTasteProfile());
    const bizRanked = stage2ScoreFinalists(structuredClone(poolCands), bizBp, "World", createEmptyTasteProfile());

    expect(polRanked[0].cand_id).toBe("pol");
    expect(bizRanked[0].cand_id).toBe("biz");
  });
});

describe("Default Podcast Pulse One-Pager Section", () => {
  it("compiles Podcast Pulse with controversies, notable guests, favorites boost, and mute filter", async () => {
    const nowIso = new Date().toISOString();
    const bp = createDefaultBlueprint({
      sections: [
        {
          slug: "podcast_pulse",
          title: "Podcast Pulse",
          source_domains: ["tech_ai", "semiconductors"],
          stories: 3,
          include_podcasts: true,
          outside_bubble_slot: true,
          expires_at: null,
        },
      ],
      editorial: {
        ...createDefaultBlueprint().editorial,
        favorite_podcasts: ["BG2Pod"],
        muted_podcasts: ["Muted Show"],
        tracked_voices: ["Jensen Huang"],
      },
    });

    const mockPool: DailyPool = {
      schema_version: "1.0",
      generated_at: nowIso,
      date: nowIso.slice(0, 10),
      domains: {
        tech_ai: { label: "Tech & AI", topic_keys: ["tech_ai"] },
        semiconductors: { label: "Semiconductors", topic_keys: ["semiconductor_research"] },
      },
      items: [],
      podcasts: [
        {
          id: "pod_bg2",
          podcast_id: "bg2pod",
          podcast_name: "BG2Pod",
          title: "Jensen Huang | Does AI Revenue Justify Capex?",
          url: "https://example.org/bg2",
          domains: ["tech_ai", "semiconductors"],
          tier: "tier_1_primary",
          published_at: nowIso,
          transcript_source: "show_notes",
          transcript_excerpt: "Jensen Huang argues data center capex is shifting computing from CPU retrieval to GPU reasoning.",
          guest: "Jensen Huang",
          topics: ["Semiconductors & Compute", "Debate & Controversy"],
        },
        {
          id: "pod_muted",
          podcast_id: "muted_show",
          podcast_name: "Muted Show",
          title: "Random episode to exclude",
          url: "https://example.org/muted",
          domains: ["tech_ai"],
          tier: "tier_1_primary",
          published_at: nowIso,
          transcript_source: "show_notes",
          transcript_excerpt: "Should never appear because show is muted.",
        },
        {
          id: "pod_dwarkesh",
          podcast_id: "dwarkesh",
          podcast_name: "Dwarkesh Podcast",
          title: "Sergey Levine – Will we unlock general-purpose robotics in 2027?",
          url: "https://example.org/dwarkesh",
          domains: ["tech_ai"],
          tier: "tier_1_primary",
          published_at: nowIso,
          transcript_source: "youtube_captions",
          transcript_excerpt: "Sergey Levine explains why physical foundation models still struggle with dexterity and long-horizon contact tasks.",
          guest: "Sergey Levine",
          topics: ["Robotics & Hardware"],
        },
        {
          id: "pod_allin",
          podcast_id: "all_in",
          podcast_name: "All-In Podcast",
          title: "Inside the OpenAI Debate & Nvidia Competition",
          url: "https://example.org/allin",
          domains: ["tech_ai", "world_markets"],
          tier: "tier_1_primary",
          published_at: nowIso,
          transcript_source: "show_notes",
          transcript_excerpt: "A heated debate over open-weight models, inference margins, and hyperscaler silicon roadmaps.",
          topics: ["AI & Models", "Debate & Controversy"],
        },
      ],
      stats: {
        feed_count: 1,
        ok_feeds: 1,
        failed_feeds: 0,
        item_count: 0,
        podcast_count: 4,
        domain_count: 2,
      },
    };

    const edition = await compileEditionFromPool(mockPool, bp, {
      tasteProfile: createEmptyTasteProfile(),
      seenKeys: new Set(),
      fetchWeather: false,
    });

    const podSec = edition.sections.find((s) => s.slug === "podcast_pulse");
    expect(podSec).toBeDefined();
    expect(podSec!.articles.length).toBe(3);
    expect(podSec!.articles.some((a) => a.source === "Muted Show")).toBe(false);
    expect(podSec!.articles[0].source).toBe("BG2Pod");
    expect(podSec!.articles.filter((a) => a.is_outside_bubble).length).toBe(1);
    expect(podSec!.podcast_pulse_digest).toBeDefined();
    expect(podSec!.podcast_pulse_digest!.notable_guests.some((g) => g.name === "Jensen Huang")).toBe(true);
    expect(podSec!.podcast_pulse_digest!.controversies.length).toBeGreaterThanOrEqual(2);
  });
});

describe("Mood Engine, Free Multi-Provider Keys & Live Market Quotes", () => {
  it("auto-detects Gemini (AIza and AQ.), Groq, and OpenRouter API key prefixes and strips whitespace", () => {
    expect(detectAiProvider("AIzaSyFakeKey123456")).toBe("gemini");
    expect(detectAiProvider("AQ.AbCdEf123456")).toBe("gemini");
    expect(detectAiProvider("gsk_FakeGroqKey123456")).toBe("groq");
    expect(detectAiProvider("sk-or-v1-FakeOpenRouterKey")).toBe("openrouter");
    expect(sanitizeApiKey("  AQ.Fake\nKey\t123  ")).toBe("AQ.FakeKey123");
    expect(
      normalizeHouseProxyUrl(
        "[https://morning-gazette-ai-proxy.morning-gazette.workers.dev](https://morning-gazette-ai-proxy.morning-gazette.workers.dev)/"
      )
    ).toBe("https://morning-gazette-ai-proxy.morning-gazette.workers.dev");
  });

  it("uses 2x daily Morning/Evening schedule and grammatically clean audio greeting", () => {
    const morning = getNextEditionSchedule(new Date("2026-12-27T09:00:00"));
    expect(morning.currentWindow).toBe("Morning");
    expect(morning.nextLabel).toContain("Evening Edition");
    const evening = getNextEditionSchedule(new Date("2026-12-27T19:00:00"));
    expect(evening.currentWindow).toBe("Evening");
    expect(evening.nextLabel).toContain("Morning Edition");

    const script = compileMorningAudioScript(
      {
        schema_version: 4,
        date: "2026-12-27",
        date_display: "Sunday, December 27, 2026",
        title: "The Morning Gazette",
        motto: "Calm, Finite & Personal",
        reader_name: "Alex",
        edition_label: "Alex's Morning Edition",
        weather: null,
        secondary_weather: null,
        stock_quotes: [],
        editors_brief: { headline: "Test", paragraphs: ["Summary paragraph."] },
        sections: [],
        llm_enhanced: false,
      },
      "executive_5m"
    );
    expect(script.scriptText).toContain("Here is your Morning Gazette briefing");
    expect(script.scriptText).not.toContain("Here is your The Morning Gazette");
  });

  it("infers calm reflective mood on rainy Sunday and honors explicit mood & editor note", () => {
    const bp = createDefaultBlueprint();
    const sundayMorning = new Date("2026-12-27T09:00:00"); // Sunday
    const autoMood = resolveEditorialMood(bp, {
      now: sundayMorning,
      weather: {
        location: "Austin, TX",
        unit_symbol: "°F",
        current_temp: 58,
        feels_like: 56,
        high: 62,
        low: 50,
        condition: "Light Rain",
        icon: "rain",
        precip_pct: 80,
        forecast: [],
      },
    });
    expect(autoMood.effectiveMood).toBe("calm_reflective");
    expect(autoMood.promptDirective).toContain("CALM & REFLECTIVE");

    const customBp = createDefaultBlueprint({
      editorial: {
        ...bp.editorial,
        mood: "contrarian_bold",
        editor_note: "Prepping for semiconductor architecture interviews this week",
      },
    });
    const customMood = resolveEditorialMood(customBp, { now: sundayMorning });
    expect(customMood.effectiveMood).toBe("contrarian_bold");
    expect(customMood.promptDirective).toContain("semiconductor architecture interviews");
  });

  it("hydrates live daily market_quotes from daily_pool into Watchlist", async () => {
    const nowIso = new Date().toISOString();
    const bp = createDefaultBlueprint({
      profile: {
        ...createDefaultBlueprint().profile,
        watchlist: ["NVDA", "ASML"],
      },
    });
    const mockPool: DailyPool = {
      schema_version: "1.0",
      generated_at: nowIso,
      date: nowIso.slice(0, 10),
      domains: { tech_ai: { label: "Tech & AI", topic_keys: ["tech_ai"] } },
      items: [],
      podcasts: [],
      market_quotes: {
        NVDA: { price: "$141.83", change_pct: "+3.0%", is_up: true },
        ASML: { price: "$1,344", change_pct: "-3.7%", is_up: false },
      },
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 0, podcast_count: 0, domain_count: 1 },
    };
    const ed = await compileEditionFromPool(mockPool, bp, { fetchWeather: false });
    expect(ed.stock_quotes[0]).toMatchObject({ symbol: "NVDA", price: "$141.83", change_pct: "+3.0%", is_up: true });
    expect(ed.stock_quotes[1]).toMatchObject({ symbol: "ASML", price: "$1,344", change_pct: "-3.7%", is_up: false });
  });
});

describe("Career Timeline Inference, Current-Company Tenure Boost & Layered Resume+AI Fusion", () => {
  it("extracts current employer, 5+ year tenure, graduation year & career stage from LinkedIn-style resume", () => {
    const sampleLinkedIn = `
Alex Rivera
Staff Process Engineer at Lam Research
San Jose, California, United States

Experience
Lam Research
5 years 8 months
Staff Process Engineer
January 2023 - Present (3 years 11 months)
Fremont, California
Senior Process Engineer
May 2021 - December 2022 (1 year 8 months)

Intel
Process Integration Engineer
June 2018 - April 2021 (2 years 11 months)

Education
Stanford University
Doctor of Philosophy - PhD, Chemical Engineering
2013 - 2018
`;

    const tl = inferCareerTimeline(sampleLinkedIn, ["Intel", "Lam Research"], "Staff Process Engineer", "phd", 2026);
    expect(tl.currentEmployer).toBe("Lam Research");
    expect(tl.currentTenureYears).toBeGreaterThanOrEqual(5);
    expect(tl.graduationYear).toBe(2018);
    expect(tl.careerStage).toBe("mid_career_specialist");

    const { blueprint } = inferBlueprintFromText(sampleLinkedIn);
    expect(validateBlueprint(blueprint).valid).toBe(true);
    expect(blueprint.profile.current_employer).toBe("Lam Research");
    expect(blueprint.profile.current_tenure_years).toBeGreaterThanOrEqual(5);
    expect(blueprint.profile.graduation_year).toBe(2018);
    // 5+ yr tenure automatically elevates primary Ecosystem Lens focus to 3 (Deep)
    expect(blueprint.editorial.ecosystem_lenses?.[0]?.focus).toBe(3);

    // Follow-up prompt references parsed resume context without asking to repeat it
    const followUp = buildResumeFollowUpAiPrompt(blueprint);
    expect(followUp).toContain("Lam Research");
    expect(followUp).toContain("2018");

    // Cumulatively fusing a personal AI reply preserves current_employer & adds non-work interests
    const aiReply = JSON.stringify({
      politics_vs_business: "business_heavy",
      mood_preference: "deep_curious",
      editor_note: "Exploring high-NA EUV and podcast debates this month",
      favorite_podcasts: ["BG2Pod", "Dwarkesh Podcast"],
      tracked_voices: ["Jensen Huang", "Tim Archer"],
      topics_to_boost: ["atomic layer etching", "AI capex"],
    });
    const { blueprint: aiBp } = parseAiContextResponse(aiReply);
    const merged = fuseBlueprintsCumulatively(blueprint, aiBp, { preferIncomingIdentity: false });
    expect(validateBlueprint(merged).valid).toBe(true);
    expect(merged.profile.current_employer).toBe("Lam Research");
    expect(merged.editorial.favorite_podcasts).toContain("BG2Pod");
    expect(merged.editorial.editor_note).toContain("high-NA EUV");
  });

  it("ranks current long-tenure company significantly above an older past employer", () => {
    const bp = createDefaultBlueprint({
      profile: {
        ...createDefaultBlueprint().profile,
        current_employer: "Lam Research",
        current_tenure_years: 5.7,
        past_institutions: ["Lam Research", "Intel"],
        career_stage: "mid_career_specialist",
      },
      editorial: {
        ...createDefaultBlueprint().editorial,
        ecosystem_lenses: [],
        boost_entities: [],
      },
    });
    const nowIso = new Date().toISOString();
    const makeItem = (id: string, title: string, snippet: string) => ({
      cand_id: id,
      title,
      source: "Reuters",
      url: `https://example.org/${id}`,
      domain: "semiconductors",
      tier: "tier_1_primary" as const,
      full_text_allowed: true,
      is_wire_only: false,
      content_type: "article" as const,
      published_at: nowIso,
      snippet,
      corroborating_sources: [],
      corrob_count: 1,
      editorial_score: 0,
      outside_bubble_score: 0,
      podcast_brief: null,
    });

    const ranked = stage2ScoreFinalists(
      [
        makeItem("old_co", "Intel announces quarterly update on desktop roadmap", "Intel shared an update on consumer desktop CPU shipments across retail channels."),
        makeItem("curr_co", "Lam Research expands etch equipment capacity for next-gen nodes", "Lam Research announced expanded wafer fabrication etch tooling shipments for 2nm lines."),
      ],
      bp,
      "Semiconductors",
      createEmptyTasteProfile()
    );
    expect(ranked[0].cand_id).toBe("curr_co");
    expect(ranked[0].editorial_score).toBeGreaterThan(ranked[1].editorial_score + 1.5);
  });

  it("orders More-emphasized sections first and Less-emphasized sections last with matching story counts", async () => {
    const nowIso = new Date().toISOString();
    const bp = createDefaultBlueprint({
      sections: [
        {
          slug: "world_markets",
          title: "World & Macro",
          source_domains: ["world_markets"],
          stories: 3,
          emphasis: "less",
          include_podcasts: false,
          outside_bubble_slot: true,
          expires_at: null,
        },
        {
          slug: "tech_ai",
          title: "Tech & AI",
          source_domains: ["tech_ai"],
          stories: 6,
          emphasis: "auto",
          include_podcasts: false,
          outside_bubble_slot: true,
          expires_at: null,
        },
        {
          slug: "semiconductors",
          title: "Semiconductors",
          source_domains: ["semiconductors"],
          stories: 9,
          emphasis: "more",
          include_podcasts: false,
          outside_bubble_slot: true,
          expires_at: null,
        },
      ],
    });
    expect(validateBlueprint(bp).valid).toBe(true);
    const mockPool: DailyPool = {
      schema_version: "1.0",
      generated_at: nowIso,
      date: nowIso.slice(0, 10),
      domains: {
        world_markets: { label: "World", topic_keys: ["world_news"] },
        tech_ai: { label: "Tech & AI", topic_keys: ["tech_ai"] },
        semiconductors: { label: "Semis", topic_keys: ["semiconductor_research"] },
      },
      items: [],
      podcasts: [],
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 0, podcast_count: 0, domain_count: 3 },
    };
    const ed = await compileEditionFromPool(mockPool, bp, { fetchWeather: false });
    expect(ed.sections.map((s) => s.slug)).toEqual(["semiconductors", "tech_ai", "world_markets"]);
    expect(ed.sections[0].stories_limit).toBe(9);
    expect(ed.sections[2].stories_limit).toBe(3);
  });
});
