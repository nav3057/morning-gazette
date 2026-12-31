import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildLiveQueriesForBlueprint,
  extractHardExclusions,
  extractMentionedCityPhrases,
  finalizeBlueprint,
  inferBlueprintFromText,
  stripPiiBeforeAiPrompt,
  summarizePdfTextForIntake,
} from "../onboarding/resumePdf";
import { parseAiContextResponse } from "../onboarding/aiContextPrompt";
import { clampBlueprintToSchema } from "../schema/blueprint";
import { generateInferredSuggestions } from "../onboarding/ecosystemGraph";
import {
  cleanBriefText,
  clearLiveSignalsPrefetchCache,
  compileEditionFromPool,
  detectMajorWorldEvents,
  prefetchLiveSignalsForBlueprint,
  selectWithRelevanceLadder,
  stripStrayNonLatin,
} from "../engine/pipeline";
import {
  HOUSE_PROXY_SENTINEL,
  generateAiJsonWithMeta,
} from "../engine/geminiClient";
import {
  createDefaultBlueprint,
  validateBlueprint,
  type BuildProgressEvent,
  type DailyPool,
  type PoolItem,
} from "../schema/blueprint";

function makeItem(idx: number, overrides: Partial<PoolItem> = {}): PoolItem {
  return {
    id: `item_${idx}`,
    title: `Verified Report ${idx} on Industry Shift`,
    source: `Outlet ${idx}`,
    url: `https://example.org/story/${idx}`,
    domain: "semiconductors",
    topic_key: "semiconductor_work",
    tier: "tier_1_primary",
    full_text_allowed: true,
    content_type: "article",
    lang: "en",
    published_at: new Date().toISOString(),
    snippet:
      "Detailed reporting with concrete operational figures, regional impact, and multi-quarter supply chain implications for practitioners.",
    ...overrides,
  };
}

function makePool(items: PoolItem[], extra?: Partial<DailyPool>): DailyPool {
  const nowIso = new Date().toISOString();
  return {
    schema_version: "1.0",
    generated_at: nowIso,
    date: nowIso.slice(0, 10),
    domains: {
      semiconductors: { label: "Semiconductors", topic_keys: ["semiconductors"] },
      sports: { label: "Sports", topic_keys: ["sports"] },
      culture: { label: "Culture", topic_keys: ["culture"] },
      urbanism_transit: { label: "Urbanism", topic_keys: ["urbanism_transit"] },
      history_philosophy: { label: "History", topic_keys: ["history_philosophy"] },
      books_essays: { label: "Books", topic_keys: ["books_essays"] },
      climate_earth: { label: "Earth", topic_keys: ["climate_earth"] },
      world_markets: { label: "World", topic_keys: ["world_markets"] },
      tech_ai: { label: "Tech & AI", topic_keys: ["tech_ai"] },
      geopolitics: { label: "Geopolitics", topic_keys: ["geopolitics"] },
    },
    items,
    podcasts: [],
    stats: {
      feed_count: 10,
      ok_feeds: 10,
      failed_feeds: 0,
      item_count: items.length,
      podcast_count: 0,
      domain_count: 10,
    },
    ...extra,
  };
}

describe("Parser Guardrails: Exclusions, Language != Roots, Checklist & Dedicated Outside Your Bubble", () => {
  it("never inverts hyphenated compounds (no-till), idioms (no time/fluff), or positive clause transitions (Iowa Hawkeyes)", () => {
    const farmerBio =
      "I am a corn and soybean farmer near Des Moines, Iowa. I closely track grain commodity prices, farm and agriculture policy, no-till farming practices and John Deere farm equipment, rural broadband expansion, local Iowa news, and I follow Iowa Hawkeyes sports.";

    const excl = extractHardExclusions(farmerBio);
    expect(excl.muteEntities).not.toContain("hawkeyes");
    expect(excl.muteEntities).not.toContain("iowa hawkeyes");
    expect(excl.muteEntities).not.toContain("no-till");
    expect(excl.muteEntities).not.toContain("till");
    expect(excl.muteEntities).toHaveLength(0);
    expect(excl.excludedDomains.size).toBe(0);

    const { blueprint } = inferBlueprintFromText(farmerBio);
    expect(validateBlueprint(blueprint).valid).toBe(true);
    expect(blueprint.editorial.mute_entities).toHaveLength(0);
    expect(blueprint.profile.checklist_interests).toBeDefined();
    const joinedChecklist = blueprint.profile.checklist_interests!.join(" | ").toLowerCase();
    expect(joinedChecklist).toContain("no-till");
    expect(joinedChecklist).toContain("hawkeyes");
    expect(joinedChecklist).toContain("commodity prices");
    expect(joinedChecklist).toContain("rural broadband");

    // Idioms + transition guardrail
    const mixedBio =
      "I have no time for fluff or jargon — avoid crypto and politics, just focus on semiconductors and I follow ASML and cricket.";
    const excl2 = extractHardExclusions(mixedBio);
    expect(excl2.muteEntities).toContain("crypto");
    expect(excl2.muteEntities).toContain("politics");
    expect(excl2.muteEntities).not.toContain("time");
    expect(excl2.muteEntities).not.toContain("fluff");
    expect(excl2.muteEntities).not.toContain("jargon");
    expect(excl2.muteEntities).not.toContain("semiconductors");
    expect(excl2.muteEntities).not.toContain("asml");
    expect(excl2.muteEntities).not.toContain("cricket");
  });

  it("decouples non-English reading language from roots_country (Spanish != Spain, Hindi != India)", () => {
    const erNurseBio =
      "I am an emergency room nurse in Phoenix, AZ working night shifts. I want emergency medicine, hospital staffing, desert hiking, and Phoenix local news. I speak and read in Spanish with many patients, so I'd love to read in Spanish if supported.";
    const { blueprint: nurseBp } = inferBlueprintFromText(erNurseBio);
    expect(validateBlueprint(nurseBp).valid).toBe(true);
    expect(nurseBp.profile.requested_language).toBe("Spanish");
    expect(nurseBp.profile.roots_country).toBeUndefined();
    expect(nurseBp.profile.cities[0].name).toBe("Phoenix, AZ");

    const amesEdgeBio =
      "I live in Ames, Iowa and only want small-town local news for Ames and Story County. No technology, no politics, no sports, and no business news please. I prefer to read in Hindi if available.";
    const { blueprint: amesBp } = inferBlueprintFromText(amesEdgeBio);
    expect(validateBlueprint(amesBp).valid).toBe(true);
    expect(amesBp.profile.requested_language).toBe("Hindi");
    expect(amesBp.profile.roots_country).toBeUndefined();
    expect(amesBp.profile.cities[0].name).toBe("Ames, IA");
    expect(amesBp.editorial.mute_entities).toEqual(
      expect.arrayContaining(["technology", "politics", "sports", "business"])
    );
    expect(amesBp.sections.some((s) => s.slug === "local_news")).toBe(true);
    expect(
      amesBp.sections.some((s) =>
        s.source_domains.some((d) =>
          ["tech_ai", "geopolitics", "sports", "world_markets", "finance_investing"].includes(d)
        )
      )
    ).toBe(false);

    // Explicit origin/heritage cues STILL set roots_country cleanly
    const denverGridBio =
      "I am a power systems and grid engineer living in Denver, CO, originally from Hyderabad, India. I track power grid, battery storage, FERC permitting, skiing, and Denver local news.";
    const { blueprint: gridBp } = inferBlueprintFromText(denverGridBio);
    expect(gridBp.profile.roots_country).toBe("India");
    expect(gridBp.profile.cities[0].name).toBe("Denver, CO");
    expect(gridBp.profile.cities.some((c) => c.name === "Hyderabad, IN" && c.role === "roots")).toBe(true);

    // Unpunctuated "Portland ME" and "Portland Maine" disambiguate cleanly to Portland, ME (never Portland, OR)
    const { blueprint: ptMe1 } = inferBlueprintFromText(
      "Physical therapist in Portland ME following orthopedics and Portland ME local news."
    );
    expect(ptMe1.profile.cities[0].name).toBe("Portland, ME");
    expect(ptMe1.profile.cities.some((c) => c.name === "Portland, OR")).toBe(false);

    const { blueprint: ptMe2 } = inferBlueprintFromText(
      "Physical therapist in Portland Maine following orthopedics and local news."
    );
    expect(ptMe2.profile.cities[0].name).toBe("Portland, ME");
    expect(ptMe2.profile.cities.some((c) => c.name === "Portland, OR")).toBe(false);
  });

  it("creates dedicated locked Outside Your Bubble section with outside_bubble_slot=false on core sections and enforces schema parity", () => {
    const bio =
      "Semiconductor process engineer in San Jose working on etch, lithography, High-NA EUV, ASML, Lam Research, cricket, Bay Area housing, and San Jose local news.";
    const { blueprint } = inferBlueprintFromText(bio);
    expect(validateBlueprint(blueprint).valid).toBe(true);
    expect(blueprint.profile.outside_bubble_locked).toBe(true);

    const obSec = blueprint.sections.find((s) => s.slug === "outside_bubble");
    expect(obSec).toBeDefined();
    expect(obSec!.is_outside_bubble_section).toBe(true);
    expect(obSec!.outside_bubble_slot).toBe(true);
    expect(obSec!.stories).toBe(1);
    expect(obSec!.include_podcasts).toBe(false);

    const coreSecs = blueprint.sections.filter((s) => s.slug !== "outside_bubble");
    expect(coreSecs.length).toBeGreaterThanOrEqual(2);
    expect(coreSecs.every((s) => s.outside_bubble_slot === false)).toBe(true);

    // Anti-echo-chamber schema invariant: setting outside_bubble_slot=false WITHOUT a dedicated outside_bubble section MUST fail
    const badBp = createDefaultBlueprint();
    badBp.sections = [
      {
        slug: "tech_ai",
        title: "Tech",
        source_domains: ["tech_ai"],
        stories: 6,
        include_podcasts: false,
        outside_bubble_slot: false,
        expires_at: null,
      },
    ];
    expect(validateBlueprint(badBp).valid).toBe(false);
  });

  it("plans up to 12 targeted geo + per-interest live queries without reusing boosts.slice(0,2)", () => {
    const bio =
      "I am a power systems and grid engineer living in Denver, CO, originally from Hyderabad, India. I track high-voltage power grid reliability, utility-scale battery storage, FERC permitting, India clean-energy corridor, skiing, and Denver local news.";
    const { blueprint } = inferBlueprintFromText(bio);
    const queries = buildLiveQueriesForBlueprint(blueprint);

    expect(queries.length).toBeGreaterThanOrEqual(5);
    expect(queries.length).toBeLessThanOrEqual(12);

    const geoQueries = queries.filter((q) => q.type === "geo");
    expect(geoQueries.some((q) => q.city === "Denver, CO" && q.domain === "local_news")).toBe(true);
    expect(geoQueries.some((q) => q.city === "Hyderabad, IN" && q.domain === "local_news")).toBe(true);

    const searchQueries = queries.filter((q) => q.type === "search");
    expect(searchQueries.some((q) => /battery storage/i.test(q.query) && q.domain === "climate_energy")).toBe(true);
    expect(searchQueries.some((q) => /ski/i.test(q.query) && q.domain === "sports")).toBe(true);
    // Every search query carries its own distinct query string & interest_tag
    const uniqueQueryTexts = new Set(searchQueries.map((q) => q.query.toLowerCase()));
    expect(uniqueQueryTexts.size).toBe(searchQueries.length);
  });
});

describe("Layer B Inferred Suggestion Engine", () => {
  it("proposes up to 3 opt-in cards from user-stated intersections and respects rejected_suggestions and mutes", () => {
    const { blueprint: gridBp } = inferBlueprintFromText(
      "Power grid engineer in Denver, CO, originally from Hyderabad, India. Tracking power grid, battery storage, skiing, and Denver local news."
    );
    const beforeSnapshot = structuredClone(gridBp);
    const suggestions = generateInferredSuggestions(gridBp);

    expect(suggestions.length).toBeGreaterThanOrEqual(1);
    expect(suggestions.length).toBeLessThanOrEqual(3);
    // Never mutates blueprint
    expect(gridBp).toEqual(beforeSnapshot);
    for (const s of suggestions) {
      expect(s.reason.startsWith("Because:")).toBe(true);
      expect(s.pitch.length).toBeGreaterThan(15);
      expect(s.id.length).toBeGreaterThan(3);
    }

    // Rejecting a suggestion ID removes it permanently from future suggestions
    const rejectedId = suggestions[0].id;
    const afterReject = structuredClone(gridBp);
    afterReject.editorial.rejected_suggestions = [rejectedId];
    const nextSuggestions = generateInferredSuggestions(afterReject);
    expect(nextSuggestions.some((s) => s.id === rejectedId)).toBe(false);

    // M3 Edge persona excluding tech/politics/sports/business must NEVER receive blocked-domain suggestions
    const { blueprint: amesBp } = inferBlueprintFromText(
      "I live in Ames, Iowa and only want small-town local news. No technology, no politics, no sports, no business please."
    );
    const amesSugs = generateInferredSuggestions(amesBp);
    const forbidden = new Set([
      "tech_ai",
      "software_systems",
      "semiconductors",
      "geopolitics",
      "law_policy",
      "sports",
      "world_markets",
      "finance_investing",
      "economics_macro",
    ]);
    expect(amesSugs.every((s) => !forbidden.has(s.target_domain))).toBe(true);
  });
});

describe("Layer A + C + D Pipeline: Local News Gate, Hard Exclusions, Relevance Floor, Events & Prefetch", () => {
  beforeEach(() => {
    clearLiveSignalsPrefetchCache();
  });

  it("accepts geo_tag local items without literal city name, never pads local_news with national fallback, and drops local_news if <2 verified stories", async () => {
    const { blueprint: sjBp } = inferBlueprintFromText(
      "Semiconductor engineer in San Jose, CA following etch, lithography, and San Jose local news."
    );
    const nowIso = new Date().toISOString();

    // Case 1: 2 verified geo_tag local items (even without literal "San Jose" in headline) -> local_news survives cleanly
    const geoPool = makePool([
      makeItem(1, {
        title: "VTA Board Approves Light Rail Maintenance Plan for Santa Clara County",
        source: "Mercury News",
        domain: "local_news",
        geo_tag: "San Jose, CA",
        is_live_wire: true,
        published_at: nowIso,
        snippet: "County transit planners approved overnight track upgrades and bus rapid transit corridors.",
      }),
      makeItem(2, {
        title: "District Approves New STEM Lab Funding Across East Side Schools",
        source: "San Jose Spotlight",
        domain: "local_news",
        geo_tag: "San Jose, CA",
        is_live_wire: true,
        published_at: nowIso,
        snippet: "Local trustees voted unanimously to expand laboratory classrooms before the fall semester.",
      }),
      makeItem(3, {
        title: "National Federal Reserve Officials Signal Steady Interest Rates",
        source: "National Wire",
        domain: "urbanism_transit",
        published_at: nowIso,
        snippet: "Policymakers in Washington held borrowing benchmarks unchanged amid national housing data.",
      }),
      makeItem(4, {
        title: "ASML Ships Next High-NA EUV Lithography Tool for 2nm Wafer Lines",
        source: "SemiEngineering",
        domain: "semiconductors",
        published_at: nowIso,
        snippet: "Foundries are calibrating high-NA EUV etch and lithography steps for volume chip production.",
      }),
      makeItem(5, {
        title: "Ancient Mediterranean Trade Routes Mapped Through Bronze Age Shipwrecks",
        source: "Aeon",
        domain: "history_philosophy",
        published_at: nowIso,
        snippet: "Marine archaeologists reconstructed Bronze Age commercial links across Mediterranean harbors.",
      }),
    ]);

    const edWithLocal = await compileEditionFromPool(geoPool, sjBp, { fetchWeather: false });
    const localSec = edWithLocal.sections.find((s) => s.slug === "local_news");
    expect(localSec).toBeDefined();
    expect(localSec!.articles).toHaveLength(2);
    // National fallback must NOT be padded into local_news
    expect(localSec!.articles.some((a) => a.title.includes("Federal Reserve"))).toBe(false);

    // Dedicated Outside Your Bubble section has exactly 1 badged story, core sections have 0
    const obSec = edWithLocal.sections.find((s) => s.slug === "outside_bubble");
    expect(obSec).toBeDefined();
    expect(obSec!.is_outside_bubble_section).toBe(true);
    expect(obSec!.articles).toHaveLength(1);
    expect(obSec!.articles[0].is_outside_bubble).toBe(true);
    const semiSec = edWithLocal.sections.find((s) => s.slug === "semiconductors");
    expect(semiSec!.articles.every((a) => a.is_outside_bubble === false)).toBe(true);

    // Case 2: Only 1 local story -> local_news is DROPPED and recorded honestly in coverage_receipt.quiet_interests
    const scarcePool = makePool(geoPool.items.slice(1));
    const edDroppedLocal = await compileEditionFromPool(scarcePool, sjBp, { fetchWeather: false });
    expect(edDroppedLocal.sections.some((s) => s.slug === "local_news")).toBe(false);
    expect(
      edDroppedLocal.coverage_receipt?.quiet_interests.some((q) => /san jose local/i.test(q))
    ).toBe(true);

    // Case 3: "Portland, Maine" (full state name) rejects Oregon/TriMet/OregonLive stories via antiTerms
    const maineBp = createDefaultBlueprint({
      profile: {
        ...createDefaultBlueprint().profile,
        cities: [{ name: "Portland, Maine", lat: 43.6591, lon: -70.2568, expires_at: null, role: "current" }],
      },
      sections: [
        {
          slug: "local_news",
          title: "Local Pulse: Portland",
          source_domains: ["urbanism_transit"],
          stories: 4,
          include_podcasts: false,
          outside_bubble_slot: true,
          expires_at: null,
        },
      ],
    });
    const portlandMixedPool = makePool([
      makeItem(10, {
        title: "Portland City Council Approves Casco Bay Ferry Pier Repairs in Maine",
        source: "Portland Press Herald",
        domain: "local_news",
        geo_tag: "Portland, Maine",
        published_at: nowIso,
      }),
      makeItem(11, {
        title: "Cumberland County Expands Maine Bus Rapid Transit Study",
        source: "Maine Public",
        domain: "local_news",
        geo_tag: "Portland, Maine",
        published_at: nowIso,
      }),
      makeItem(12, {
        title: "Portland TriMet Light Rail Expansion Hits Multnomah County Milestone",
        source: "OregonLive",
        domain: "local_news",
        published_at: nowIso,
        snippet: "Oregon transit leaders approved the Willamette bridge crossing in Portland.",
      }),
    ]);
    const maineEd = await compileEditionFromPool(portlandMixedPool, maineBp, { fetchWeather: false });
    const maineLocal = maineEd.sections.find((s) => s.slug === "local_news");
    expect(maineLocal).toBeDefined();
    expect(maineLocal!.articles).toHaveLength(2);
    expect(maineLocal!.articles.some((a) => /trimet|oregon/i.test(`${a.title} ${a.source}`))).toBe(false);
  });

  it("enforces hard exclusions across local_news and outside_bubble (skipping outside_bubble when no compliant story exists) and emits language notice", async () => {
    const { blueprint: amesBp } = inferBlueprintFromText(
      "I live in Ames, Iowa and only want small-town local news for Ames and Story County. No technology, no politics, no sports, and no business news please. I prefer to read in Hindi if available."
    );
    const nowIso = new Date().toISOString();

    const pool = makePool([
      makeItem(1, {
        title: "Ames Public Library Opens Summer Seed Exchange and Community Garden",
        source: "Ames Tribune",
        domain: "local_news",
        geo_tag: "Ames, IA",
        is_live_wire: true,
        published_at: nowIso,
        snippet: "Story County residents gathered for gardening workshops and neighborhood park restoration.",
      }),
      makeItem(2, {
        title: "Story County Parks Complete Trail Bridge Repair Ahead of Spring",
        source: "Iowa Public Radio",
        domain: "local_news",
        geo_tag: "Ames, IA",
        is_live_wire: true,
        published_at: nowIso,
        snippet: "Local trail crews reopened the pedestrian crossing near Ada Hayden Heritage Park.",
      }),
      // Excluded sports story in Ames -> MUST be filtered!
      makeItem(3, {
        title: "Ames Cyclones Basketball Roster Prepares for NCAA Tournament Playoffs",
        source: "Des Moines Register",
        domain: "local_news",
        geo_tag: "Ames, IA",
        is_live_wire: true,
        published_at: nowIso,
        snippet: "The college basketball team finalized its tournament schedule.",
      }),
      // Excluded politics story in history_philosophy (an outside_bubble domain!) -> MUST be filtered so outside_bubble is skipped!
      makeItem(4, {
        title: "Senate Lawmakers Debate Presidential Election Ballot Legislation",
        source: "Policy Review",
        domain: "history_philosophy",
        published_at: nowIso,
        snippet: "Congressional leaders clashed over election law and campaign rules.",
      }),
    ]);

    const edition = await compileEditionFromPool(pool, amesBp, { fetchWeather: false });
    expect(edition.requested_language_notice).toBe(
      "Coming soon in Hindi! Version 1 of The Morning Gazette is edited in English."
    );
    const localSec = edition.sections.find((s) => s.slug === "local_news");
    expect(localSec).toBeDefined();
    expect(localSec!.articles).toHaveLength(2);
    expect(localSec!.articles.some((a) => /basketball|ncaa/i.test(a.title))).toBe(false);
    // localOnly omits outside_bubble cleanly and records filtered excluded local items!
    expect(edition.sections.some((s) => s.slug === "outside_bubble")).toBe(false);
    expect(edition.coverage_receipt!.excluded_filtered_count).toBeGreaterThanOrEqual(1);

    // Non-localOnly persona with exclusions (N4 Pilot excluding crypto & politics) also filters outside_bubble strictly
    const { blueprint: pilotBp } = inferBlueprintFromText(
      "Commercial airline pilot in Atlanta, GA following aviation safety, FAA, Boeing, woodworking. No crypto and no politics please."
    );
    const pilotPool = makePool([
      makeItem(21, {
        title: "FAA Updates Runway Safety Rules for Commercial Airline Fleets",
        source: "Aviation Week",
        domain: "aviation_aerospace",
        interest_tag: "aviation safety & FAA",
        is_live_wire: true,
        published_at: nowIso,
      }),
      // Excluded politics story in outside_bubble domain -> must be dropped so outside_bubble is skipped!
      makeItem(22, {
        title: "Senate Lawmakers Clash Over Election Ballot Legislation",
        source: "Policy Review",
        domain: pilotBp.sections.find((s) => s.slug === "outside_bubble")!.source_domains[0],
        published_at: nowIso,
      }),
    ]);
    const pilotEd = await compileEditionFromPool(pilotPool, pilotBp, { fetchWeather: false });
    expect(pilotEd.sections.some((s) => s.slug === "outside_bubble")).toBe(false);
    expect(pilotEd.coverage_receipt!.excluded_filtered_count).toBeGreaterThanOrEqual(1);
  });

  it("emits real BuildProgressEvent stream, uses human subtitles with zero underscores, bans boilerplate, and reuses 90s prefetch cache", async () => {
    const { blueprint } = inferBlueprintFromText(
      "Fintech PM in New York, NY following payments, stablecoins, AI agents, Broadway, New York Knicks, and NYC local news."
    );
    const nowIso = new Date().toISOString();
    const pool = makePool(
      [
        makeItem(1, {
          title: "FedNow Instant Payments Volume Surges Across Regional Banks",
          source: "Financial Times",
          domain: "finance_investing",
          interest_tag: "payments",
          published_at: nowIso,
        }),
        makeItem(2, {
          title: "Enterprise AI Agents Gain Audit Trails in Bank Workflows",
          source: "Ars Technica",
          domain: "tech_ai",
          interest_tag: "AI agents",
          published_at: nowIso,
        }),
        makeItem(3, {
          title: "Broadway Spring Box Office Climbs as New Musicals Open",
          source: "Playbill",
          domain: "culture",
          interest_tag: "Broadway & theater",
          published_at: nowIso,
        }),
        makeItem(4, {
          title: "New York Knicks Lock In Defensive Rotation Ahead of Playoff Push",
          source: "The Athletic",
          domain: "sports",
          interest_tag: "New York Knicks",
          published_at: nowIso,
        }),
        makeItem(5, {
          title: "MTA Expands Contactless Subway Gate Upgrades Across Manhattan",
          source: "Gothamist",
          domain: "local_news",
          geo_tag: "New York, NY",
          published_at: nowIso,
        }),
        makeItem(6, {
          title: "Brooklyn Waterfront Park Adds Flood Resilience Walkways",
          source: "THE CITY",
          domain: "local_news",
          geo_tag: "New York, NY",
          published_at: nowIso,
        }),
      ],
      {
        market_quotes: {
          "^GSPC": { price: "5,920.10", change_pct: "+0.6%", is_up: true },
        },
      }
    );

    const events: BuildProgressEvent[] = [];
    const edition = await compileEditionFromPool(pool, blueprint, {
      fetchWeather: false,
      onBuildEvent: (ev) => events.push(ev),
    });

    const stages = new Set(events.map((e) => e.stage));
    expect(stages.has("context")).toBe(true);
    expect(stages.has("keywords")).toBe(true);
    expect(stages.has("links")).toBe(true);
    expect(stages.has("wire_item")).toBe(true);
    expect(stages.has("wire_summary")).toBe(true);
    expect(stages.has("section_done")).toBe(true);
    expect(stages.has("front_done")).toBe(true);
    expect(stages.has("ready")).toBe(true);

    // Zero raw domain slug underscores in subtitles
    for (const sec of edition.sections) {
      expect(sec.subtitle).not.toContain("_");
      for (const art of sec.articles) {
        expect(art.why_selected.toLowerCase()).not.toContain("high-signal source for your beat");
      }
    }
    // Zero "Leading your ... briefing" scaffolding on Front Page
    expect(edition.editors_brief.paragraphs.join(" ").toLowerCase()).not.toContain("leading your");

    // Watchlist provenance populated cleanly
    if (edition.stock_quotes.length > 0) {
      expect(edition.quotes_source).toBe("Yahoo Finance");
      expect(edition.quotes_fetched_at).toBeTruthy();
    }

    // Verify 90s prefetch cache avoids duplicate weather/fetch calls
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("open-meteo.com")) {
        return new Response(
          JSON.stringify({
            current: { temperature_2m: 64, apparent_temperature: 62, weather_code: 1 },
            daily: {
              time: ["2026-12-28"],
              weather_code: [1],
              temperature_2m_max: [68],
              temperature_2m_min: [52],
              precipitation_probability_max: [10],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ items: [], quotes: {} }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      prefetchLiveSignalsForBlueprint(blueprint);
      const callsAfterPrefetch = fetchMock.mock.calls.length;
      expect(callsAfterPrefetch).toBeGreaterThanOrEqual(1);
      const edWarm = await compileEditionFromPool(pool, blueprint, { fetchWeather: true });
      // Must reuse prefetched Open-Meteo weather with ZERO duplicate fetch calls!
      expect(fetchMock.mock.calls.length).toBe(callsAfterPrefetch);
      expect(edWarm.weather?.location).toBe("New York, NY");
    } finally {
      vi.unstubAllGlobals();
      clearLiveSignalsPrefetchCache();
    }
  });
});

describe("Iteration 2 Surgical Fixes: N3/N5/N1/M2/M3/M4 & Strict <=72h / <=24h Gates", () => {
  it("N3 Columbus OH gets role='current' with zero San Jose timezone fallback, and N5 New England != United Kingdom", () => {
    const n3Bio =
      "I am a high school history teacher and varsity coach in Columbus, OH. I love deep US and world history writing, public education policy and school funding, Ohio State Buckeyes football, Columbus local news, and practical coverage of teacher retirement and public pensions.";
    const { blueprint: n3Bp, usedTimezoneFallback } = inferBlueprintFromText(n3Bio);
    expect(validateBlueprint(n3Bp).valid).toBe(true);
    expect(usedTimezoneFallback).toBe(false);
    expect(n3Bp.profile.cities[0].name).toBe("Columbus, OH");
    expect(n3Bp.profile.cities[0].role).toBe("current");
    expect(n3Bp.profile.cities.some((c) => c.name.includes("San Jose"))).toBe(false);

    const n5Bio =
      "I am a physical therapist and new parent living in Portland, Maine. I follow orthopedics and sports rehabilitation research, childcare policy and family leave, the New England food and restaurant scene, Portland, ME local news, and road and gravel cycling.";
    const { blueprint: n5Bp } = inferBlueprintFromText(n5Bio);
    expect(validateBlueprint(n5Bp).valid).toBe(true);
    expect(n5Bp.profile.cities[0].name).toBe("Portland, ME");
    expect(n5Bp.profile.roots_country).toBeUndefined();
  });

  it("M2 & N2 never emit bare 'civic' or 'tours' garbage fragments or unqualified live queries", () => {
    const m2Bio =
      "I'm a fintech product manager based in New York, NY focused on real-time payments rails, stablecoins and regulated digital settlement, and enterprise AI agents in financial workflows. Outside work I love Broadway theater openings, follow the New York Knicks closely, and read New York City local transit and civic news.";
    const { blueprint: m2Bp } = inferBlueprintFromText(m2Bio);
    const m2Queries = buildLiveQueriesForBlueprint(m2Bp);
    expect(m2Bp.profile.checklist_interests?.some((x) => /^civic$/i.test(x))).toBe(false);
    expect(m2Queries.some((q) => /^civic$/i.test(q.query))).toBe(false);
    expect(m2Queries.some((q) => /new york knicks/i.test(q.query))).toBe(true);

    const n2Bio =
      "I am an independent game developer based in Seattle, WA. I follow indie games and Steam store economics, real-time graphics and shader programming, and independent music releases and tours. Locally I care about Seattle news and Seattle transit and housing debates.";
    const { blueprint: n2Bp } = inferBlueprintFromText(n2Bio);
    const n2Queries = buildLiveQueriesForBlueprint(n2Bp);
    expect(n2Bp.profile.checklist_interests?.some((x) => /^tours$/i.test(x))).toBe(false);
    expect(n2Queries.some((q) => /^tours$/i.test(q.query))).toBe(false);
    expect(n2Bp.sections.some((s) => s.slug === "local_news")).toBe(true);
  });

  it("M3 Ames Edge blocks subtle politics/business/sports leaks, omits outside_bubble, and plans clean community queries", async () => {
    const m3Bio =
      "I live in Ames, Iowa and only want small-town local news for Ames and Story County — community events, local schools, neighborhood updates, and local weather. No technology, no politics, no sports, and no business news please. I prefer to read in Hindi if available.";
    const { blueprint: m3Bp } = inferBlueprintFromText(m3Bio);
    expect(validateBlueprint(m3Bp).valid).toBe(true);
    expect(m3Bp.sections.some((s) => s.slug === "outside_bubble")).toBe(false);

    const queries = buildLiveQueriesForBlueprint(m3Bp);
    expect(queries.some((q) => q.type === "geo" && q.city === "Ames, IA")).toBe(true);
    expect(queries.some((q) => /community|parks|library/i.test(q.query))).toBe(true);

    const nowIso = new Date().toISOString();
    const pool = makePool([
      makeItem(1, {
        title: "Ames Public Library Launches Weekend Storytelling Series for Families",
        source: "Ames Tribune",
        domain: "local_news",
        geo_tag: "Ames, IA",
        is_live_wire: true,
        published_at: nowIso,
        snippet: "Local volunteers organized spring reading rooms and children's workshops in Story County.",
      }),
      makeItem(2, {
        title: "Story County Conservation Reopens Ada Hayden Walking Loop After Spring Repairs",
        source: "Iowa Public Radio",
        domain: "local_news",
        geo_tag: "Ames, IA",
        is_live_wire: true,
        published_at: nowIso,
        snippet: "Park rangers completed gravel trail grading and birdwatching boardwalk maintenance.",
      }),
      // Subtle Iteration 1 leaks that MUST ALL BE BLOCKED!
      makeItem(3, {
        title: "Lawmakers Debate DEI Programs at Iowa College Campuses",
        source: "Iowa Capital Dispatch",
        domain: "local_news",
        geo_tag: "Ames, IA",
        published_at: nowIso,
        snippet: "State legislators introduced a new higher-education bill.",
      }),
      makeItem(4, {
        title: "Iowa Growers Seek to Protect Hemp Following Federal Ban",
        source: "Des Moines Register",
        domain: "local_news",
        geo_tag: "Ames, IA",
        published_at: nowIso,
        snippet: "Producers are weighing legal options after federal restrictions.",
      }),
      makeItem(5, {
        title: "4 Iowa Farmers Explain How New Practices Boost Profits",
        source: "Des Moines Register",
        domain: "local_news",
        geo_tag: "Ames, IA",
        published_at: nowIso,
        snippet: "Midwest operators discuss farm revenue and cost margins.",
      }),
      makeItem(6, {
        title: "LSU Defeats Opponent in Liberty Bowl Thriller",
        source: "KCCI",
        domain: "local_news",
        geo_tag: "Ames, IA",
        published_at: nowIso,
        snippet: "Quarterback threw three touchdowns in the postseason bowl game.",
      }),
      makeItem(7, {
        title: "Immigration Crackdown Undermines a $20M Bid to Revive Texas Fishing",
        source: "Longform Desk",
        domain: "history_philosophy",
        published_at: nowIso,
        snippet: "Federal deportation policies reshaped coastal labor markets.",
      }),
    ]);

    const ed = await compileEditionFromPool(pool, m3Bp, { fetchWeather: false });
    const allTitles = ed.sections.flatMap((s) => s.articles.map((a) => a.title));
    expect(allTitles).toHaveLength(2);
    expect(allTitles.some((t) => /DEI|hemp|Profits|Liberty Bowl|Immigration/i.test(t))).toBe(false);
    expect(ed.sections.some((s) => s.slug === "outside_bubble")).toBe(false);
  });

  it("enforces strict <=72h cap on papers, promotes <=24h lead, removes front headline count bug, blocks betting spam & Portland OR leaks, and keeps N1 primary city majority", async () => {
    const nowMs = Date.now();
    const fresh4h = new Date(nowMs - 4 * 3_600_000).toISOString();
    const mid48h = new Date(nowMs - 48 * 3_600_000).toISOString();
    const stale10d = new Date(nowMs - 10 * 24 * 3_600_000).toISOString();

    // 1. M4 ER Nurse: rejects 10-day stale paper AND unrelated CRISPR static item, keeps <=24h lead, no "and X More Key Shifts"
    const { blueprint: m4Bp } = inferBlueprintFromText(
      "I am an emergency room nurse in Phoenix, AZ working night shifts. I want emergency medicine, night shift clinician wellness, hospital staffing shortages, desert hiking, and Phoenix local news."
    );
    const m4Pool = makePool([
      makeItem(1, {
        title: "CRISPR Base Editing Alters Murine Liver Enzymes in Lab Study",
        source: "Nature Medicine",
        domain: "biotech_medicine",
        content_type: "paper",
        published_at: stale10d,
        snippet: "Preclinical molecular genetics paper with zero clinical emergency medicine connection.",
      }),
      makeItem(2, {
        title: "Fresh CRISPR Gene Therapy Enters Phase 1 Oncology Study",
        source: "STAT News",
        domain: "biotech_medicine",
        published_at: fresh4h,
        snippet: "Biotech startup launches early oncology trial with gene editing.",
      }),
      makeItem(3, {
        title: "Hospital Staffing Ratios Reshape Emergency Department Triage Times",
        source: "MedPage Today",
        domain: "biotech_medicine",
        interest_tag: "hospital staffing",
        is_live_wire: true,
        published_at: mid48h,
        snippet: "Emergency medicine directors report faster intake after adjusting nurse staffing ratios.",
      }),
      makeItem(4, {
        title: "Night Shift Clinician Wellness Program Cuts ER Nurse Burnout 18%",
        source: "HealthLeaders",
        domain: "biotech_medicine",
        interest_tag: "night shift healthcare",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Hospitals piloting rotating emergency room night shift recovery schedules report lower turnover.",
      }),
      makeItem(5, {
        title: "Top Cricket Betting Sites and Sportsbook Parlay Picks for 2026",
        source: "SEO Spam",
        domain: "sports",
        published_at: fresh4h,
        snippet: "Compare online betting guides and promo codes.",
      }),
      makeItem(6, {
        title: "Sonoran Desert Hiking Trails Open Early Spring Guided Loops Near Phoenix",
        source: "AZCentral",
        domain: "sports",
        interest_tag: "desert hiking",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Desert hiking advocates unveiled shaded trailhead signage across Maricopa County.",
      }),
    ]);

    const m4Ed = await compileEditionFromPool(m4Pool, m4Bp, { fetchWeather: false });
    const allM4Arts = m4Ed.sections.flatMap((s) => s.articles);
    expect(allM4Arts.some((a) => /CRISPR/i.test(a.title))).toBe(false);
    expect(allM4Arts.some((a) => /Betting Sites/i.test(a.title))).toBe(false);
    expect(allM4Arts.some((a) => /Night Shift/i.test(a.title))).toBe(true);
    expect(allM4Arts.some((a) => /Hospital Staffing/i.test(a.title))).toBe(true);
    // Lead story MUST be <=24h old
    const leadAgeH = (nowMs - Date.parse(m4Ed.sections[0].articles[0].published_at)) / 3_600_000;
    expect(leadAgeH).toBeLessThanOrEqual(24);
    // No "and X More Key Shifts" count bug in Front Page headline
    expect(m4Ed.editors_brief.headline).not.toMatch(/and \d+ More/i);

    // 2. N1 Grid Engineer (Denver current + Hyderabad roots): Denver gets >=4 of 6 local stories, Hyderabad capped <=2
    const { blueprint: n1Bp } = inferBlueprintFromText(
      "I am a power grid engineer living in Denver, CO, originally from Hyderabad, India. I track power grid, battery storage, skiing, and Denver local news."
    );
    const denverHeadlines = [
      "Denver RTD Expands Airport Rail Frequency for Morning Commuters",
      "Front Range Water Board Approves Reservoir Conservation Plan",
      "Denver City Council Votes on Downtown Housing Zoning Overlay",
      "Colorado Parks Opens New Bike Greenway Along South Platte River",
      "Denver Public Library Extends Evening Hours Across Five Branches",
    ];
    const hydHeadlines = [
      "Hyderabad Metro Rail Begins Airport Express Corridor Survey",
      "Telangana Announces Solar Rooftop Incentives for Residential Blocks",
      "Hyderabad Outer Ring Road Adds Automated Toll Lanes",
      "Telangana Irrigation Department Reports Tank Restoration Progress",
      "Hyderabad Civic Body Launches Monsoon Stormwater Drain Upgrade",
    ];
    const n1LocalItems: PoolItem[] = [
      ...denverHeadlines.map((title, i) =>
        makeItem(100 + i, {
          title,
          source: `Denver Outlet ${i + 1}`,
          domain: "local_news",
          geo_tag: "Denver, CO",
          is_live_wire: true,
          published_at: fresh4h,
          snippet: `${title} — detailed local reporting for Denver metro residents.`,
        })
      ),
      ...hydHeadlines.map((title, i) =>
        makeItem(200 + i, {
          title,
          source: `Hyderabad Outlet ${i + 1}`,
          domain: "local_news",
          geo_tag: "Hyderabad, IN",
          is_live_wire: true,
          published_at: fresh4h,
          snippet: `${title} — detailed municipal reporting for Hyderabad residents.`,
        })
      ),
    ];
    const n1Ed = await compileEditionFromPool(makePool(n1LocalItems), n1Bp, { fetchWeather: false });
    const n1Local = n1Ed.sections.find((s) => s.slug === "local_news");
    expect(n1Local).toBeDefined();
    const denverCount = n1Local!.articles.filter((a) => /denver|front range|colorado/i.test(a.title)).length;
    const hydCount = n1Local!.articles.filter((a) => /hyderabad|telangana/i.test(a.title)).length;
    expect(denverCount).toBeGreaterThanOrEqual(4);
    expect(hydCount).toBeLessThanOrEqual(2);

    // 3. N5 Portland ME blocks Portland Trail Blazers & Blue Star Donuts across ALL sections (not just local_news)
    const { blueprint: n5Bp } = inferBlueprintFromText(
      "Physical therapist in Portland, Maine following orthopedics, New England food scene, Portland, ME local news, and road cycling."
    );
    const n5Pool = makePool([
      makeItem(301, {
        title: "Portland Trail Blazers Trade Talks Heat Up Ahead of NBA Deadline",
        source: "ESPN",
        domain: "sports",
        published_at: fresh4h,
        snippet: "The Blazers front office weighed roster moves in Oregon.",
      }),
      makeItem(302, {
        title: "Blue Star Donuts Expands Portland Bakery Menu Across Multnomah County",
        source: "Eater",
        domain: "culture",
        published_at: fresh4h,
        snippet: "The Oregon doughnut chain added seasonal glazes.",
      }),
      makeItem(303, {
        title: "Maine Coastal Gravel Cycling Series Announces Summer Route Near Casco Bay",
        source: "VeloNews",
        domain: "sports",
        interest_tag: "cycling",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Road and gravel cycling riders gather in southern Maine for the coastal stage.",
      }),
    ]);
    const n5Ed = await compileEditionFromPool(n5Pool, n5Bp, { fetchWeather: false });
    const allN5Text = n5Ed.sections.flatMap((s) => s.articles.map((a) => a.title)).join(" ");
    expect(allN5Text).not.toMatch(/Trail Blazers|Blue Star Donuts/i);
    expect(allN5Text).toMatch(/Cycling/i);
  });

  it("Iteration 3: retries generic HTTP 429 once on House Proxy & direct Gemini but stops immediately on HOUSE_LIMIT_REACHED", async () => {
    vi.stubEnv("VITE_HOUSE_AI_PROXY_URL", "https://mock-proxy.example.com");
    const fetchMock = vi
      .fn()
      // First call: transient upstream 429 (NOT HOUSE_LIMIT_REACHED)
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => JSON.stringify({ error: "Upstream Gemini rate limited" }),
      })
      // Second call: succeeds with 200
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ json: { ok: true, step: "recovered" }, model: "gemini-3.5-flash-lite" }),
      });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const recovered = await generateAiJsonWithMeta<{ ok: boolean; step: string }>(
        HOUSE_PROXY_SENTINEL,
        "Return JSON",
        { retryDelayMs: 5 }
      );
      expect(recovered.data).toEqual({ ok: true, step: "recovered" });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Verify explicit HOUSE_LIMIT_REACHED throws immediately WITHOUT retry
      const quotaMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => JSON.stringify({ code: "HOUSE_LIMIT_REACHED", error: "Trial exhausted" }),
      });
      vi.stubGlobal("fetch", quotaMock);
      await expect(
        generateAiJsonWithMeta(HOUSE_PROXY_SENTINEL, "Return JSON", { retryDelayMs: 5 })
      ).rejects.toThrow(/HOUSE_LIMIT_REACHED/);
      expect(quotaMock).toHaveBeenCalledTimes(1);

      // Verify direct Gemini API transient 429 also retries once on the primary model before stepping
      const directMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          json: async () => ({ error: { message: "RESOURCE_EXHAUSTED", status: "RESOURCE_EXHAUSTED" } }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ ok: true, direct: 1 }) }] } }],
          }),
        });
      vi.stubGlobal("fetch", directMock);
      const directRes = await generateAiJsonWithMeta<{ ok: boolean; direct: number }>(
        "test-gemini-mock-key",
        "Return JSON",
        { retryDelayMs: 5 }
      );
      expect(directRes.data).toEqual({ ok: true, direct: 1 });
      expect(directMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("Iteration 3: blocks M3 23-point outing basketball leak, N4 airstrikes & WWII museum pieces, and junk fillers", async () => {
    const fresh4h = new Date(Date.now() - 4 * 3_600_000).toISOString();

    // 1. M3 Ames Edge: blocks "Iowa State hosts New Hampshire after Zan's 23-point outing" but preserves legit civic "hosts"
    const { blueprint: m3Bp } = inferBlueprintFromText(
      "I live in Ames, Iowa and only want small-town local news for Ames and Story County. No technology, no politics, no sports, and no business news please. I prefer to read in Hindi if available."
    );
    const m3Pool = makePool([
      makeItem(401, {
        title: "Iowa State hosts New Hampshire after Zan's 23-point outing",
        source: "Ames Tribune",
        domain: "local_news",
        geo_tag: "Ames, IA",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Ames arena crowd prepares for Tuesday tip-off after a 23-point outing.",
      }),
      makeItem(402, {
        title: "Ames Public Library hosts winter book festival after roof renovation",
        source: "Ames Tribune",
        domain: "local_news",
        geo_tag: "Ames, IA",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Story County residents gathered at the Ames library for Saturday readings and youth workshops.",
      }),
      makeItem(403, {
        title: "Ames Parks Department Opens Ada Hayden Winter Trail Clearing Schedule",
        source: "Iowa Public Radio",
        domain: "local_news",
        geo_tag: "Ames, IA",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Story County crews outlined snow-clearing times for Ames neighborhood paths.",
      }),
    ]);
    const m3Ed = await compileEditionFromPool(m3Pool, m3Bp, { fetchWeather: false });
    const m3Titles = m3Ed.sections.flatMap((s) => s.articles.map((a) => a.title)).join(" | ");
    expect(m3Titles).not.toMatch(/23-point outing|Iowa State hosts New Hampshire/i);
    expect(m3Titles).toMatch(/Ames Public Library hosts/i);
    expect(m3Titles).toMatch(/Ada Hayden/i);

    // 2. N4 Pilot ATL: blocks airstrikes (politics) & WWII vintage Avro Anson / Caldwell Collection; scopes aviation queries
    const { blueprint: n4Bp } = inferBlueprintFromText(
      "I am a commercial airline pilot based in Atlanta, GA. I want aviation safety and FAA rulemaking, Boeing and Airbus fleet and certification updates, jet stream and aviation weather patterns, Atlanta local news, and fine woodworking on my days off. No crypto and no politics please."
    );
    const n4Queries = buildLiveQueriesForBlueprint(n4Bp).map((q) => q.query).join(" | ");
    expect(n4Queries).toMatch(/commercial aviation FAA OR Boeing OR Airbus/i);

    const n4Pool = makePool([
      makeItem(411, {
        title: "Metro Atlanta Cuban community reacts to U.S. airstrikes abroad",
        source: "AJC",
        domain: "local_news",
        geo_tag: "Atlanta, GA",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Residents in Atlanta gathered after U.S. airstrikes sparked foreign policy debate.",
      }),
      makeItem(412, {
        title: "Restored WWII Avro Anson Joins Caldwell Collection Vintage Aircraft Display",
        source: "Aero Vintage",
        domain: "aviation_aerospace",
        is_live_wire: true,
        interest_tag: "aviation safety & FAA",
        published_at: fresh4h,
        snippet: "The historic World War II warbird completed a museum flight.",
      }),
      makeItem(413, {
        title: "FAA Issues Updated Cabin Pressurization Inspection Rule for Airbus A321neo Fleet",
        source: "Aviation Week",
        domain: "aviation_aerospace",
        is_live_wire: true,
        interest_tag: "aviation safety & FAA",
        published_at: fresh4h,
        snippet: "Commercial airline operators received a 60-day FAA airworthiness directive.",
      }),
      makeItem(414, {
        title: "Hartsfield-Jackson Atlanta International Opens Expanded Concourse Lighting Upgrade",
        source: "AJC",
        domain: "local_news",
        geo_tag: "Atlanta, GA",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Atlanta transit and airport crews completed overnight concourse improvements.",
      }),
      makeItem(415, {
        title: "Atlanta BeltLine Southside Trail Paving Reaches Boulevard Crossing",
        source: "WABE",
        domain: "local_news",
        geo_tag: "Atlanta, GA",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Fulton County residents gained another paved neighborhood segment in Atlanta.",
      }),
    ]);
    const n4Ed = await compileEditionFromPool(n4Pool, n4Bp, { fetchWeather: false });
    const n4Titles = n4Ed.sections.flatMap((s) => s.articles.map((a) => a.title)).join(" | ");
    expect(n4Titles).not.toMatch(/airstrikes|Avro Anson|Caldwell Collection/i);
    expect(n4Titles).toMatch(/FAA Issues Updated Cabin Pressurization/i);
  });

  it("Iteration 3: generates crisp M4 night-shift/desert-hiking, N1 skiing, M5 US rural broadband & N2 shader queries and filters junk/blotter/Nuggets", async () => {
    const fresh4h = new Date(Date.now() - 4 * 3_600_000).toISOString();

    // 1. M4 ER Phoenix query planning + orphaned desert hiking routing + crime blotter suppression
    const { blueprint: m4Bp } = inferBlueprintFromText(
      "I am an emergency room nurse in Phoenix, AZ working night shifts at a busy trauma center. I want coverage of emergency medicine, night shift clinician wellness, hospital staffing shortages and nursing ratios, desert hiking around the Sonoran trails, and Phoenix local news. I speak and read in Spanish with many of my patients, so I'd love to read in Spanish if supported."
    );
    const m4Queries = buildLiveQueriesForBlueprint(m4Bp);
    expect(m4Queries.some((q) => /hospital nurse shift OR staffing/i.test(q.query))).toBe(true);
    expect(m4Queries.some((q) => /Arizona hiking trail OR Phoenix parks/i.test(q.query))).toBe(true);

    const m4Pool = makePool([
      makeItem(501, {
        title: "Chandler man charged in fatal shooting death outside apartment complex",
        source: "AZCentral",
        domain: "local_news",
        geo_tag: "Phoenix, AZ",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Maricopa County prosecutors charged the suspect in the shooting death near Phoenix.",
      }),
      makeItem(5011, {
        title: "Phoenix Cuban community reacts to U.S. airstrikes abroad",
        source: "AZCentral",
        domain: "local_news",
        geo_tag: "Phoenix, AZ",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Maricopa County residents gathered in Phoenix to respond to overseas U.S. airstrikes.",
      }),
      makeItem(5012, {
        title: "11 best Arizona cities on $1,600 Social Security for retirees",
        source: "MoneyList",
        domain: "sports",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Retirement budget rankings across Arizona towns.",
      }),
      makeItem(502, {
        title: "Phoenix Valley Metro Expands South Central Light Rail Weekend Frequency",
        source: "KJZZ",
        domain: "local_news",
        geo_tag: "Phoenix, AZ",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Phoenix transit riders see shorter headways along Central Avenue.",
      }),
      makeItem(503, {
        title: "Maricopa County Libraries Launch Cool-Corridor Extended Evening Hours in Phoenix",
        source: "AZFamily",
        domain: "local_news",
        geo_tag: "Phoenix, AZ",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Phoenix public branches add evening study and community meeting rooms.",
      }),
      makeItem(504, {
        title: "Phoenix Water Services Approves Desert Xeriscape Rebate Expansion for Homeowners",
        source: "AZCentral",
        domain: "local_news",
        geo_tag: "Phoenix, AZ",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Phoenix residents can apply for upgraded turf-conversion rebates.",
      }),
      makeItem(505, {
        title: "Phoenix Sky Harbor Terminal 3 Adds Upgraded Shaded Curbside Pick-Up Lanes",
        source: "12News",
        domain: "local_news",
        geo_tag: "Phoenix, AZ",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Phoenix travelers gain faster pickup routing ahead of winter travel.",
      }),
      makeItem(506, {
        title: "McDowell Sonoran Preserve Opens New Sunrise Ridge Desert Hiking Loop Near Phoenix",
        source: "Phoenix Trail Guide",
        domain: "sports",
        interest_tag: "desert hiking",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Arizona desert hiking enthusiasts gain a 4-mile Sonoran trailhead connector.",
      }),
      makeItem(507, {
        title: "Trauma Centers Pilot Circadian Scheduling to Cut Night Shift Nurse Fatigue",
        source: "Modern Healthcare",
        domain: "biotech_medicine",
        interest_tag: "night shift healthcare",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Hospital emergency rooms report lower turnover after redesigning night shift clinician rotations.",
      }),
      makeItem(508, {
        title: "Arizona Hospital Staffing Ratios Under Review as ER Patient Acuity Climbs",
        source: "STAT",
        domain: "biotech_medicine",
        interest_tag: "hospital staffing",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Nursing unions and trauma center directors negotiate emergency medicine staffing benchmarks.",
      }),
    ]);
    const m4Ed = await compileEditionFromPool(m4Pool, m4Bp, { fetchWeather: false });
    const m4Titles = m4Ed.sections.flatMap((s) => s.articles.map((a) => a.title)).join(" | ");
    expect(m4Titles).toMatch(/Sonoran Preserve.*Desert Hiking/i);
    expect(m4Titles).toMatch(/Night Shift Nurse Fatigue/i);
    expect(m4Titles).not.toMatch(/charged in fatal shooting|airstrikes|11 best Arizona cities/i);

    // 2. N1 Denver skiing query + blocks Sunday Puzzle, Nuggets DeMar DeRozan & crop/grain spillover in clean_materials/supply_chain
    const { blueprint: n1Bp } = inferBlueprintFromText(
      "I am a power systems and grid engineer living in Denver, CO, originally from Hyderabad, India. I track high-voltage power grid reliability, utility-scale battery storage, FERC interconnection and transmission permitting, and India's clean-energy and solar-storage corridor. Outside work I ski the Colorado Front Range and follow Denver local news."
    );
    const n1Queries = buildLiveQueriesForBlueprint(n1Bp);
    expect(n1Queries.some((q) => /Colorado ski OR skiing Front Range/i.test(q.query))).toBe(true);

    const n1Pool = makePool([
      makeItem(521, {
        title: "Sunday Puzzle: Word Ladders for Winter Readers",
        source: "NPR",
        domain: "local_news",
        geo_tag: "Denver, CO",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Weekly word puzzle in Denver.",
      }),
      makeItem(522, {
        title: "Denver Nuggets Rumors: Should Front Office Trade for DeMar DeRozan?",
        source: "Denver Sports",
        domain: "local_news",
        geo_tag: "Denver, CO",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "NBA trade rumors swirl around Denver's starting lineup.",
      }),
      makeItem(5221, {
        title: "U.S. Soybean Meal Exports and Winter Wheat Grain Markets Rally",
        source: "AgWire",
        domain: "clean_materials",
        published_at: fresh4h,
        snippet: "Grain markets and winter wheat futures rose on Midwest export demand.",
      }),
      makeItem(523, {
        title: "Colorado Front Range Ski Areas Report Fresh 14-Inch Powder Ahead of Weekend",
        source: "Colorado Sun",
        domain: "sports",
        interest_tag: "skiing",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Loveland and Arapahoe Basin open upper bowls for Front Range skiers.",
      }),
      makeItem(524, {
        title: "Denver RTD Adds Direct Winter Rail Service Along East Corridor",
        source: "Denverite",
        domain: "local_news",
        geo_tag: "Denver, CO",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Denver commuters see more reliable peak-hour trains.",
      }),
      makeItem(525, {
        title: "Denver City Council Approves South Platte Riverbank Flood Mitigation Phase",
        source: "CPR",
        domain: "local_news",
        geo_tag: "Denver, CO",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Colorado engineers begin drainage upgrades near downtown Denver.",
      }),
    ]);
    const n1Ed = await compileEditionFromPool(n1Pool, n1Bp, { fetchWeather: false });
    const n1Titles = n1Ed.sections.flatMap((s) => s.articles.map((a) => a.title)).join(" | ");
    expect(n1Titles).toMatch(/Front Range Ski Areas/i);
    expect(n1Titles).not.toMatch(/Sunday Puzzle|DeMar DeRozan|Nuggets|Soybean Meal|Winter Wheat/i);

    // 3. M3 Ames Edge broad OR local queries + M5 rural broadband / TRAI filter / Top Chef & Future of Math + N2 shader query
    const { blueprint: m3BpCheck } = inferBlueprintFromText(
      "I live in Ames, Iowa and only want small-town local news for Ames and Story County. No technology, no politics, no sports, and no business news please."
    );
    expect(
      buildLiveQueriesForBlueprint(m3BpCheck).some((q) =>
        /Story County OR Ames Iowa weather OR community OR schools OR library/i.test(q.query)
      )
    ).toBe(true);

    const { blueprint: m5Bp } = inferBlueprintFromText(
      "I am a corn and soybean farmer near Des Moines, Iowa. I closely track grain commodity prices, farm and agriculture policy, no-till farming practices and John Deere farm equipment, rural broadband expansion, local Iowa news, and I follow Iowa Hawkeyes sports."
    );
    const m5Queries = buildLiveQueriesForBlueprint(m5Bp);
    expect(m5Queries.some((q) => /rural broadband internet/i.test(q.query))).toBe(true);
    expect(m5Queries.some((q) => /Iowa Hawkeyes/i.test(q.query))).toBe(true);
    const m5Pool = makePool([
      makeItem(5281, {
        title: "TRAI Announces India's Rural Broadband Tariff Review for Telecom Carriers",
        source: "Telecom India",
        domain: "economics_macro",
        interest_tag: "rural broadband",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "India telecom regulator TRAI revised rural broadband spectrum fees.",
      }),
      makeItem(5282, {
        title: "Top Chef Corn Festival Episode Draws Food Critics",
        source: "FoodBlog",
        domain: "economics_macro",
        published_at: fresh4h,
        snippet: "Culinary television contestants cooked sweet corn dishes.",
      }),
      makeItem(5283, {
        title: "The Future of Math Education in Abstract Topology",
        source: "MathWire",
        domain: "economics_macro",
        published_at: fresh4h,
        snippet: "Researchers debate pure mathematics curriculum.",
      }),
      makeItem(5284, {
        title: "Iowa Hawkeyes Announce Starting Lineup Ahead of Bowl Matchup",
        source: "Des Moines Register",
        domain: "sports",
        interest_tag: "Iowa Hawkeyes",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Iowa Hawkeyes coaches finalized roster updates before kickoff.",
      }),
      makeItem(5285, {
        title: "Midwest Rural Broadband Fiber Grants Expand Across Iowa Counties",
        source: "Iowa Capital Dispatch",
        domain: "economics_macro",
        interest_tag: "rural broadband",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Iowa rural internet providers received new state and federal fiber expansion funding.",
      }),
    ]);
    const m5Ed = await compileEditionFromPool(m5Pool, m5Bp, { fetchWeather: false });
    const m5Titles = m5Ed.sections.flatMap((s) => s.articles.map((a) => a.title)).join(" | ");
    expect(m5Titles).toMatch(/Iowa Hawkeyes/i);
    expect(m5Titles).toMatch(/Midwest Rural Broadband Fiber/i);
    expect(m5Titles).not.toMatch(/TRAI|Top Chef|Future of Math/i);

    const { blueprint: n2Bp } = inferBlueprintFromText(
      "I am an independent game developer based in Seattle, WA. I follow indie games and Steam store economics, real-time graphics and shader programming, and independent music releases and tours. Locally I care about Seattle news and Seattle transit and housing debates."
    );
    expect(
      buildLiveQueriesForBlueprint(n2Bp).some((q) => /shader programming OR Vulkan OR WebGPU/i.test(q.query))
    ).toBe(true);

    const n2Pool = makePool([
      makeItem(531, {
        title: "Seattle Expands Real Time Crime Center Camera Network Downtown",
        source: "Local Wire",
        domain: "software_systems",
        interest_tag: "graphics & shaders",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Police department surveillance hub adds live feeds.",
      }),
      makeItem(532, {
        title: "Steam Down: Gamers Report Brief Login Outage",
        source: "TechTracker",
        domain: "software_systems",
        interest_tag: "indie games & Steam",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Outage tracker spikes for twenty minutes.",
      }),
      makeItem(533, {
        title: "Alamo Bowl prediction, pick, odds, spread and best bets",
        source: "OddsWire",
        domain: "software_systems",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Sportsbook odds ahead of kickoff.",
      }),
      makeItem(534, {
        title: "ARCHIVE: Classic 1998 Retro Console Feature",
        source: "OldMag",
        domain: "software_systems",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "From the archive.",
      }),
      makeItem(535, {
        title: "Latest Polls: Statewide Voter Approval Ratings Shift",
        source: "PollWatch",
        domain: "software_systems",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Polling roundup.",
      }),
      makeItem(536, {
        title: "Vulkan 1.4 Mesh Shader Pipeline Benchmarks Show 22% Frame-Time Gain for Indie Engines",
        source: "Game Developer",
        domain: "software_systems",
        interest_tag: "graphics & shaders",
        is_live_wire: true,
        published_at: fresh4h,
        snippet: "Independent studios adopt mesh shaders and WebGPU compute passes.",
      }),
    ]);
    const n2Ed = await compileEditionFromPool(n2Pool, n2Bp, { fetchWeather: false });
    const n2Titles = n2Ed.sections.flatMap((s) => s.articles.map((a) => a.title)).join(" | ");
    expect(n2Titles).toMatch(/Vulkan 1\.4 Mesh Shader/i);
    expect(n2Titles).not.toMatch(/Real Time Crime Center|Steam Down|Alamo Bowl|ARCHIVE:|Latest Polls/i);
  });

  it("C2: rejects all-caps stock tickers as cities, preserves Paris TX, clamps >5 alma_mater, and unifies AI-prompt intake", async () => {
    // 1. Ticker pairs never geocode as cities; Paris, Texas resolves
    const tickerPhrases = extractMentionedCityPhrases("Watchlist: BA, DAL, UAL. I hold MUB, TLT, VTEB.");
    expect(tickerPhrases).toHaveLength(0);
    const parisPhrases = extractMentionedCityPhrases("Based in Paris, Texas covering energy.");
    expect(parisPhrases.map((p) => p.query)).toContain("Paris, Texas");

    // 2. Schema clamp prevents /profile/alma_mater > 5 crash
    const bp = inferBlueprintFromText("Semiconductor engineer in San Jose.").blueprint;
    bp.profile.alma_mater = ["MIT", "Stanford", "IIT Delhi", "ETH Zurich", "CMU", "Caltech", "Oxford", "Cambridge"];
    const clamped = clampBlueprintToSchema(bp);
    expect(clamped.profile.alma_mater).toHaveLength(5);
    expect(validateBlueprint(clamped).valid).toBe(true);

    // 3. LinkedIn PDF smart trim stays under intake cap while retaining education/skills
    const longLinkedin = `ELENA VANCE\nSenior Analyst, Chicago\n${"Experience bullet. ".repeat(300)}\nEducation\nMBA University of Chicago\nSkills: Municipal Bonds, Fixed Income`;
    const trimmed = summarizePdfTextForIntake(longLinkedin, 1200);
    expect(trimmed.length).toBeLessThanOrEqual(1200);
    expect(trimmed).toContain("ELENA VANCE");
    expect(trimmed).toContain("Education");

    // 4. AI-prompt JSON populates checklist_interests and rawCities for finalizeBlueprint
    const aiJson = JSON.stringify({
      name: "Kenichi",
      role: "Portfolio Strategist",
      field: "Global Fixed Income",
      cities: ["Vienna, Austria", "Kyoto, Japan"],
      roots_country: "Japan",
      watchlist: ["EURJPY=X"],
      topics_to_boost: ["classical music", "European arts funding", "Japanese bonds"],
      personal_favorites: ["Austrian rail"],
    });
    const parsed = parseAiContextResponse(aiJson);
    expect(parsed.rawCities).toEqual(["Vienna, Austria", "Kyoto, Japan"]);
    expect(parsed.blueprint.profile.checklist_interests).toContain("classical music");
    expect(parsed.blueprint.profile.watchlist).toEqual(["EURJPY=X"]);

    // 5. finalizeBlueprint clears roots_country when identical to primary city's country
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes("Vienna")) {
        return new Response(JSON.stringify({ results: [{ name: "Vienna", latitude: 48.2082, longitude: 16.3738, country_code: "AT", country: "Austria" }] }), { status: 200 });
      }
      if (u.includes("Kyoto")) {
        return new Response(JSON.stringify({ results: [{ name: "Kyoto", latitude: 35.0116, longitude: 135.7681, country_code: "JP", country: "Japan" }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;
    try {
      const finalized = await finalizeBlueprint(parsed.blueprint, { rawCityStrings: parsed.rawCities });
      expect(finalized.profile.cities[0].name).toBe("Vienna, Austria");
      expect(finalized.profile.cities[0].country_code).toBe("AT");
      expect(finalized.profile.cities[1].name).toBe("Kyoto, Japan");
      expect(finalized.profile.cities[1].country_code).toBe("JP");
      expect(finalized.profile.roots_country).toBe("Japan");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("C3: Relevance Ladder fills L0->L1->L2 in 72h before widening to 120h (Developing this week)", () => {
    const nowMs = Date.parse("2027-01-04T12:00:00Z");
    const hAgo = (h: number) => new Date(nowMs - h * 3_600_000).toISOString();

    // Case 1: 72h has L0 + L1 + L2 (>=3 stories) -> NEVER pulls 120h L0 item!
    const poolWith72 = [
      { id: "l0_120", published_at: hAgo(96), relevance_level: "L0" as const },
      { id: "l2_72", published_at: hAgo(12), relevance_level: "L2" as const },
      { id: "l1_72", published_at: hAgo(18), relevance_level: "L1" as const },
      { id: "l0_72", published_at: hAgo(8), relevance_level: "L0" as const },
    ];
    const picked72 = selectWithRelevanceLadder(poolWith72, 4, nowMs);
    expect(picked72.map((x) => x.id)).toEqual(["l0_72", "l1_72", "l2_72"]);
    expect(picked72.every((x) => x.freshness_window === "72h")).toBe(true);

    // Case 2: 72h has 0 stories -> widens to 120h in exact L0 -> L1 -> L2 order
    const poolSparse = [
      { id: "l2_100", published_at: hAgo(100), relevance_level: "L2" as const },
      { id: "l0_90", published_at: hAgo(90), relevance_level: "L0" as const },
      { id: "l1_95", published_at: hAgo(95), relevance_level: "L1" as const },
      { id: "too_old", published_at: hAgo(140), relevance_level: "L0" as const },
    ];
    const picked120 = selectWithRelevanceLadder(poolSparse, 4, nowMs);
    expect(picked120.map((x) => x.id)).toEqual(["l0_90", "l1_95", "l2_100"]);
    expect(picked120.every((x) => x.freshness_window === "120h")).toBe(true);
  });

  it("C4: guarantees AI Front Page even when Stage 4 fails/times out and records ai_stages", async () => {
    const bp = inferBlueprintFromText(
      "Semiconductor process engineer in San Jose following EUV, ASML, Lam Research, macro economics, and AI chips."
    ).blueprint;
    const nowIso = new Date().toISOString();
    const pool: DailyPool = {
      schema_version: "1.0",
      generated_at: nowIso,
      date: nowIso.slice(0, 10),
      domains: {
        semiconductors: { label: "Semiconductors", topic_keys: ["semiconductors"] },
        tech_ai: { label: "Tech & AI", topic_keys: ["tech_ai"] },
        economics_macro: { label: "Macro", topic_keys: ["economics_macro"] },
      },
      items: [
        { id: "s1", title: "ASML ships next High-NA EUV scanner to foundry", source: "Reuters", url: "https://example.org/s1", domain: "semiconductors", topic_key: "semiconductors", tier: "tier_1_primary", full_text_allowed: true, content_type: "article", published_at: nowIso, snippet: "ASML delivered a High-NA EUV system supporting sub-2nm logic production." },
        { id: "s2", title: "Lam Research expands etch chamber capacity for 2nm nodes", source: "EE Times", url: "https://example.org/s2", domain: "semiconductors", topic_key: "semiconductors", tier: "tier_2_trade", full_text_allowed: true, content_type: "article", published_at: nowIso, snippet: "Lam Research announced new etch tooling throughput milestones." },
        { id: "t1", title: "AI chip packaging demand lifts HBM4 memory orders", source: "Bloomberg", url: "https://example.org/t1", domain: "tech_ai", topic_key: "tech_ai", tier: "tier_1_primary", full_text_allowed: true, content_type: "article", published_at: nowIso, snippet: "Data center AI chip demand accelerates HBM4 memory ramp." },
        { id: "t2", title: "Foundry AI accelerators drive advanced substrate spending", source: "WSJ", url: "https://example.org/t2", domain: "tech_ai", topic_key: "tech_ai", tier: "tier_1_primary", full_text_allowed: true, content_type: "article", published_at: nowIso, snippet: "Advanced packaging investment surges across leading foundries." },
      ],
      podcasts: [],
      stats: { feed_count: 4, ok_feeds: 4, failed_feeds: 0, item_count: 4, podcast_count: 0, domain_count: 3 },
    };

    const origFetch = globalThis.fetch;
    let callNum = 0;
    globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
      const bodyStr = String(init?.body || "");
      callNum += 1;
      // Front Page call: succeeds!
      if (bodyStr.includes("Editor-in-Chief")) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ headline: "High-NA EUV Delivery Tightens 2nm Packaging Race", paragraphs: ["ASML delivered its latest High-NA EUV scanner [[semiconductors:1]] as HBM4 orders surge.", "Lam Research etch expansion reinforces the sub-2nm bottleneck.", "Watch next quarter's wafer-start guidance closely."] }) }] } }],
          }),
          { status: 200 }
        );
      }
      // Stage 4 call: simulate timeout/504!
      if (bodyStr.includes("senior editorial desk")) {
        return new Response(JSON.stringify({ error: "timeout" }), { status: 504 });
      }
      // Stage 3 call: succeeds!
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ sections: {} }) }] } }],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    try {
      const ed = await compileEditionFromPool(pool, bp, {
        apiKey: "test-mock-key",
        fetchWeather: false,
      });
      expect(ed.editors_brief.headline).toBe("High-NA EUV Delivery Tightens 2nm Packaging Race");
      expect(ed.ai_stages?.front_page).toBe("ai");
      expect(ed.ai_stages?.stage4).toBe("fallback");
      expect((ed.llm_call_count || 0)).toBeLessThanOrEqual(6);
      expect(callNum).toBeGreaterThanOrEqual(2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("C5: strips raw [[n]] citation tokens & stray non-Latin scripts from briefs, and flags >=4-outlet Major World Events", () => {
    expect(cleanBriefText("Foundry margins jumped 12% [[5]] after new tooling [2].")).toBe(
      "Foundry margins jumped 12% after new tooling."
    );
    expect(stripStrayNonLatin("Cork weather sits at 9°চন্দ্রC today.")).toBe("Cork weather sits at 9°C today.");

    const nowMs = Date.parse("2027-01-04T12:00:00Z");
    const h2 = new Date(nowMs - 2 * 3_600_000).toISOString();
    const worldPool: PoolItem[] = [
      { id: "w1", title: "US Launches Major Military Strike Against Targets in Cuba", source: "Reuters", url: "https://reuters.com/w1", domain: "geopolitics", topic_key: "geopolitics", tier: "tier_1_primary", full_text_allowed: true, content_type: "article", published_at: h2, snippet: "US forces carried out coordinated strikes across Cuban installations." },
      { id: "w2", title: "US Launches Military Strike Against Targets in Cuba, Officials Confirm", source: "Associated Press", url: "https://apnews.com/w2", domain: "geopolitics", topic_key: "geopolitics", tier: "tier_1_primary", full_text_allowed: true, content_type: "article", published_at: h2, snippet: "Pentagon officials confirmed overnight strikes." },
      { id: "w3", title: "US Military Strike Hits Targets in Cuba Amid Regional Escalation", source: "BBC News", url: "https://bbc.co.uk/w3", domain: "world_markets", topic_key: "world_markets", tier: "tier_1_primary", full_text_allowed: true, content_type: "article", published_at: h2, snippet: "Regional governments called emergency security sessions." },
      { id: "w4", title: "Markets React After US Military Strike Against Targets in Cuba", source: "Financial Times", url: "https://ft.com/w4", domain: "world_markets", topic_key: "world_markets", tier: "tier_1_primary", full_text_allowed: false, content_type: "article", published_at: h2, snippet: "Oil and gold jumped on breaking strike reports." },
    ];
    const eventsVisible = detectMajorWorldEvents(worldPool, nowMs, []);
    expect(eventsVisible).toHaveLength(1);
    expect(eventsVisible[0].outlet_count).toBe(4);
    expect(eventsVisible[0].hidden_by_exclusion).toBeUndefined();

    const eventsHidden = detectMajorWorldEvents(worldPool, nowMs, ["politics"]);
    expect(eventsHidden).toHaveLength(1);
    expect(eventsHidden[0].hidden_by_exclusion).toBe(true);
  });

  it("C7: strips email addresses and phone numbers from résumé text before sending to AI", () => {
    const rawResume =
      "ELENA VANCE | elena.vance@example.com | +1 (312) 555-0194 | Chicago, IL. Senior Municipal Bond Analyst.";
    const cleaned = stripPiiBeforeAiPrompt(rawResume);
    expect(cleaned).not.toContain("elena.vance@example.com");
    expect(cleaned).not.toContain("555-0194");
    expect(cleaned).toContain("ELENA VANCE");
    expect(cleaned).toContain("Senior Municipal Bond Analyst");
  });
});
