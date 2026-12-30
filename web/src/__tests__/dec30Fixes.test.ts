import { describe, expect, it } from "vitest";
import {
  buildLadderEscalationQueries,
  buildLiveQueriesForBlueprint,
  extractExplicitWatchlistTickers,
  extractHardExclusions,
  finalizeBlueprint,
  inferBlueprintFromText,
} from "../onboarding/resumePdf";
import { parseAiContextResponse } from "../onboarding/aiContextPrompt";
import { generateInferredSuggestions } from "../onboarding/ecosystemGraph";
import {
  cleanBriefText,
  compileEditionFromPool,
  detectMajorWorldEvents,
  resolveCitations,
  selectWithRelevanceLadder,
} from "../engine/pipeline";
import { createDefaultBlueprint, type DailyPool, type Edition, type PoolItem } from "../schema/blueprint";

const NOW_ISO = "2026-12-29T18:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makePoolItem(overrides: Partial<PoolItem> & { id: string; title: string; source: string; domain: string }): PoolItem {
  return {
    url: `https://example.org/${overrides.id}`,
    topic_key: overrides.domain,
    tier: "tier_1_primary",
    full_text_allowed: true,
    content_type: "article",
    published_at: "2026-12-29T14:00:00.000Z",
    snippet: `${overrides.title} reported in detail by ${overrides.source}.`,
    ...overrides,
  };
}

describe("Dec 30 Consolidated Fixes (Groq + Muse Audits + Geo World's Front Page)", () => {
  it("D2: never inverts 'Zero trust' into exclusions and never maps 'Medicare reimbursement' to retirement/pensions or emergency care", () => {
    const cyberBio =
      "Cybersecurity CTO in Seattle specializing in Zero trust, Ransomware defense, Cloud security, IAM, and SOC operations.";
    const excl = extractHardExclusions(cyberBio);
    expect(excl.muteEntities).toEqual([]);
    expect(excl.excludedDomains.size).toBe(0);

    const retinaBio =
      "I'm Dr. Elena Rostova, an ophthalmic surgeon in Phoenix focusing on retina procedures, Medicare reimbursement for retina procedures, and ambulatory surgery centers.";
    const { blueprint: retinaBp } = inferBlueprintFromText(retinaBio);
    expect(retinaBp.profile.name).toBe("Elena Rostova");
    expect(retinaBp.sections.some((s) => s.source_domains.includes("biotech_medicine"))).toBe(true);
    const interestsLow = (retinaBp.profile.checklist_interests || []).map((s) => s.toLowerCase());
    expect(interestsLow.some((s) => s.includes("retirement") || s.includes("pension"))).toBe(false);

    const lngIndiaRoots =
      "Arjun Mehta, Head of LNG Trading in Singapore (originally from Mumbai, India) at Global Energy Desk. Watchlist: LNG, SHEL.";
    const { blueprint: lngRootsBp } = inferBlueprintFromText(lngIndiaRoots);
    expect((lngRootsBp.profile.checklist_interests || []).some((s) => /india\s+clean\s+energy/i.test(s))).toBe(false);

    const suggestions = generateInferredSuggestions(retinaBp);
    for (const s of suggestions) {
      expect(s.reason.toLowerCase()).not.toContain("emergency care");
      expect(s.reason.toLowerCase()).not.toContain("public education");
    }
  });

  it("D2: preserves explicit Watchlist tickers like LNG & SHEL and never invents San Jose for Dubai AI-prompt personas", async () => {
    const lngBio =
      "Head of LNG Trading in Singapore tracking JKM, TTF, and Gulf maritime chokepoints. Watchlist: LNG, SHEL, TTE, WDS, HSBA.L, LT.NS, PGHN.SW.";
    const explicit = extractExplicitWatchlistTickers(lngBio);
    expect(explicit).toContain("LNG");
    expect(explicit).toContain("SHEL");
    expect(explicit).toContain("HSBA.L");
    expect(explicit).toContain("LT.NS");
    expect(explicit).toContain("PGHN.SW");
    const { blueprint: lngBp } = inferBlueprintFromText(lngBio);
    expect(lngBp.profile.watchlist).toContain("LNG");
    expect(lngBp.profile.watchlist).toContain("SHEL");
    expect(lngBp.profile.cities[0].name).toBe("Singapore");
    expect(lngBp.profile.cities[0].country_code).toBe("SG");

    const omarJson = JSON.stringify({
      name: "Omar Haddad",
      role: "Strategy Consultant",
      field: "Gulf Business & Energy Transition",
      cities: ["Dubai, AE", "Beirut, LB"],
      roots_country: "Lebanon",
      topics_to_boost: ["Gulf business", "Dubai real estate", "Islamic finance", "climate tech", "Silicon Valley startups"],
      personal_favorites: ["Formula 1", "chess"],
      watchlist: [],
    });
    const parsedOmar = parseAiContextResponse(omarJson);
    const finalOmar = await finalizeBlueprint(parsedOmar.blueprint, {
      rawText: omarJson,
      rawCityStrings: parsedOmar.rawCities,
    });
    expect(finalOmar.profile.name).toBe("Omar Haddad");
    expect(finalOmar.profile.cities[0].name).toContain("Dubai");
    expect(finalOmar.profile.cities[0].name).not.toContain("San Jose");
    expect(finalOmar.profile.watchlist).toEqual([]);
    expect((finalOmar.editorial.interest_ladder || []).length).toBeGreaterThan(0);
    // Ensure Omar doesn't get false "work in energy/grid systems" suggestion
    const omarSugs = generateInferredSuggestions(finalOmar);
    for (const s of omarSugs) {
      expect(s.reason.toLowerCase()).not.toContain("work in energy/grid systems");
    }
  });

  it("D3: never sends bare ticker queries (KKR, REGN) and escalates missed L0 interests to L1/L2 with 120h window", async () => {
    const kadantJson = JSON.stringify({
      name: "Claire Novak",
      role: "Investor Relations Director",
      field: "Industrial Machinery & Pulp and Paper Equipment",
      current_employer: "Kadant",
      cities: ["Boston, MA"],
      topics_to_boost: ["Kadant", "KKR", "REGN", "pulp and paper equipment"],
      watchlist: ["KAI", "KKR", "REGN"],
    });
    const parsed = parseAiContextResponse(kadantJson);
    const finalized = await finalizeBlueprint(parsed.blueprint, {
      rawText: kadantJson,
      rawCityStrings: parsed.rawCities,
    });
    const queries = buildLiveQueriesForBlueprint(finalized);
    for (const q of queries) {
      expect(q.query.trim()).not.toBe("KKR");
      expect(q.query.trim()).not.toBe("REGN");
    }
    const kkrQ = queries.find((q) => q.interest_tag === "KKR");
    const regnQ = queries.find((q) => q.interest_tag === "REGN");
    if (kkrQ) expect(kkrQ.query.toLowerCase()).toContain("private equity");
    if (regnQ) expect(regnQ.query.toLowerCase()).toContain("regeneron");

    // Escalation queries send L1 + L2 with 120h window when L0 returns 0
    const esc = buildLadderEscalationQueries(finalized, ["Kadant"]);
    expect(esc.some((q) => q.ladder_level === "L1" && q.max_age_hours === 120)).toBe(true);
    expect(esc.some((q) => q.ladder_level === "L2" && q.max_age_hours === 120)).toBe(true);

    // Printed L1 story preserves its L1 label (not overwritten to L0) and 96h story gets freshness_window="120h"
    const ladderOut = selectWithRelevanceLadder(
      [
        {
          id: "l1_96h",
          published_at: new Date(NOW_MS - 96 * 3_600_000).toISOString(),
          relevance_level: "L1" as const,
          relevance_signal: 2.5,
        },
      ],
      5,
      NOW_MS
    );
    expect(ladderOut.length).toBe(1);
    expect(ladderOut[0].relevance_level).toBe("L1");
    expect(ladderOut[0].freshness_window).toBe("120h");
  });

  it("D4: clusters differently worded Cuba strike headlines to rank #1 and geo-tags UK/India/US regional breaking events", () => {
    const items: PoolItem[] = [
      // 6 differently worded Cuba strike headlines across 6 independent outlets
      makePoolItem({ id: "c1", title: "US Forces Launch Overnight Strikes on Targets Across Cuba", source: "BBC News", domain: "geopolitics" }),
      makePoolItem({ id: "c2", title: "Pentagon Confirms Military Air Strikes in Cuba After Tensions Escalate", source: "WSJ", domain: "geopolitics" }),
      makePoolItem({ id: "c3", title: "Havana Condemns American Missile Attack on Cuban Coastal Bases", source: "Financial Times", domain: "world_markets" }),
      makePoolItem({ id: "c4", title: "Emergency UN Security Council Session Called Over Cuba Strikes", source: "NPR", domain: "geopolitics" }),
      makePoolItem({ id: "c5", title: "European Capitals React to US Military Operation in Cuba", source: "DW", domain: "geopolitics" }),
      makePoolItem({ id: "c6", title: "Oil Markets Jolt Following Overnight Strikes in Cuba", source: "CNBC", domain: "world_markets" }),
      // 4 near-identical Google cyber breach headlines
      makePoolItem({ id: "g1", title: "Google says attacker stole code of Gemini AI models in cyber breach", source: "CNBC", domain: "tech_ai" }),
      makePoolItem({ id: "g2", title: "Google says attacker stole code of Gemini AI models in cyber breach", source: "Reuters", domain: "tech_ai" }),
      makePoolItem({ id: "g3", title: "Google says attacker stole code of Gemini AI models in cyber breach", source: "TechCrunch", domain: "tech_ai" }),
      makePoolItem({ id: "g4", title: "Google says attacker stole code of Gemini AI models in cyber breach", source: "Bloomberg", domain: "tech_ai" }),
      // 3 UK-specific breaking headlines
      makePoolItem({ id: "uk1", title: "Bank of England Signals Emergency Rate Review Amid London Bond Volatility", source: "BBC News", domain: "economics_macro" }),
      makePoolItem({ id: "uk2", title: "UK Gilts Tumble as Bank of England Calls Rate Stability Briefing", source: "Financial Times", domain: "economics_macro" }),
      makePoolItem({ id: "uk3", title: "London Traders Brace for Bank of England Emergency Rate Move", source: "The Guardian", domain: "economics_macro" }),
      // 3 India-specific breaking headlines
      makePoolItem({ id: "in1", title: "RBI Intervenes in Rupee Markets as Mumbai Yields Spike", source: "Economic Times", domain: "economics_macro" }),
      makePoolItem({ id: "in2", title: "India Central Bank RBI Steps In to Stabilize Rupee Volatility", source: "Mint", domain: "economics_macro" }),
      makePoolItem({ id: "in3", title: "RBI Rupee Defense Calms New Delhi Bond Desks", source: "The Hindu", domain: "economics_macro" }),
    ];

    const ukEvents = detectMajorWorldEvents(items, NOW_MS, [], { primaryCountryCode: "GB" });
    expect(ukEvents[0].title.toLowerCase()).toContain("cuba");
    expect(ukEvents[0].geo_scope).toBe("GLOBAL");
    expect(ukEvents[0].outlet_count).toBeGreaterThanOrEqual(5);
    expect(ukEvents.some((e) => e.geo_scope === "UK")).toBe(true);
    expect(ukEvents.some((e) => e.geo_scope === "INDIA")).toBe(false);
    expect(ukEvents.length).toBeLessThanOrEqual(3);

    const indiaEvents = detectMajorWorldEvents(items, NOW_MS, [], { primaryCountryCode: "IN" });
    expect(indiaEvents[0].title.toLowerCase()).toContain("cuba");
    expect(indiaEvents.some((e) => e.geo_scope === "INDIA")).toBe(true);
    expect(indiaEvents.some((e) => e.geo_scope === "UK")).toBe(false);
  });

  it("D4: normalizes malformed [[1], [2]] citations and strips stray [[ tokens from briefs", () => {
    expect(cleanBriefText("Power Grid placed an order [[1], [2]] and expanded [[3")).toBe(
      "Power Grid placed an order and expanded"
    );

    const mockEdition = {
      sections: [
        {
          slug: "energy",
          title: "Energy",
          kind: "news",
          articles: [
            { index: 1, uid: "e-1", box_headline: "Story One", title: "Story One", source: "Reuters" },
            { index: 2, uid: "e-2", box_headline: "Story Two", title: "Story Two", source: "FT" },
          ],
        },
      ],
    } as unknown as Edition;

    const resolved = resolveCitations(
      ["Reactor permitting accelerated [[1], [2]] across Texas."],
      mockEdition,
      "energy"
    );
    const cites = resolved.paragraphs[0].segments.filter((s) => s.type === "cite");
    expect(cites.length).toBe(2);
    expect(resolved.references.map((r) => r.index)).toEqual([1, 2]);
  });

  it("D3/D4: honest coverage receipt checks title + snippet only (never why_selected) and isolates hobby orphans from technical sections", async () => {
    const bp = createDefaultBlueprint({
      profile: {
        name: "Zurich PM",
        role: "Private Credit Portfolio Manager",
        field: "Private Credit & Macro",
        checklist_interests: ["SNB rates", "ECB policy", "private credit"],
        watchlist: ["PGHN.SW"],
        cities: [{ name: "Zurich, CH", lat: 47.3769, lon: 8.5417, expires_at: null, role: "current", country_code: "CH" }],
        growth_goals: ["European private credit spreads"],
        outside_bubble_locked: true,
      },
      sections: [
        {
          slug: "finance_investing",
          title: "Finance & Private Credit",
          source_domains: ["finance_investing", "economics_macro"],
          stories: 5,
          include_podcasts: false,
          outside_bubble_slot: false,
          expires_at: null,
        },
        {
          slug: "outside_bubble",
          title: "Outside Your Bubble",
          source_domains: ["science_chem", "culture"],
          stories: 1,
          include_podcasts: false,
          outside_bubble_slot: true,
          is_outside_bubble_section: true,
          expires_at: null,
        },
      ],
    });

    const pool: DailyPool = {
      schema_version: "1.0",
      generated_at: NOW_ISO,
      date: "2026-12-29",
      domains: {
        finance_investing: { label: "Finance", topic_keys: ["finance"] },
        sports: { label: "Sports", topic_keys: ["sports"] },
        science_chem: { label: "Science", topic_keys: ["science"] },
      },
      items: [
        makePoolItem({
          id: "pc1",
          title: "European Private Credit Direct Lenders Expand Corporate Facilities",
          source: "Financial Times",
          domain: "finance_investing",
          snippet: "Direct lending funds raised record capital for mid-market European borrowers.",
        }),
        makePoolItem({
          id: "pc2",
          title: "Private Credit Defaults Stay Contained Across Mid-Market Loans",
          source: "Bloomberg",
          domain: "finance_investing",
          snippet: "Private credit portfolios reported stable coverage ratios in Q4.",
        }),
        // Orphan hobby item that must NEVER land in Finance & Private Credit
        makePoolItem({
          id: "hob1",
          title: "Sepang Denies Formula 1 Opener Rumors Ahead of Motorsport Calendar",
          source: "Autosport",
          domain: "sports",
          interest_tag: "Formula 1",
          is_live_wire: true,
        }),
        makePoolItem({
          id: "oyb1",
          title: "Deep-Sea Vent Microbes Reveal New Nitrogen-Fixing Enzyme Pathway",
          source: "Nature",
          domain: "science_chem",
        }),
      ],
      podcasts: [],
      stats: { feed_count: 3, ok_feeds: 3, failed_feeds: 0, item_count: 4, podcast_count: 0, domain_count: 3 },
    };

    const edition = await compileEditionFromPool(pool, bp, { fetchWeather: false, nowMs: NOW_MS });
    const finSec = edition.sections.find((s) => s.slug === "finance_investing");
    expect(finSec).toBeDefined();
    expect(finSec!.articles.some((a) => /formula 1|sepang/i.test(a.title))).toBe(false);

    // SNB rates & ECB policy have zero stories in title/snippet -> must be quiet, NOT covered!
    expect(edition.coverage_receipt?.covered_interests).toContain("private credit");
    expect(edition.coverage_receipt?.covered_interests).not.toContain("SNB rates");
    expect(edition.coverage_receipt?.covered_interests).not.toContain("ECB policy");
    expect(edition.coverage_receipt?.quiet_interests).toContain("SNB rates");
    expect(edition.coverage_receipt?.quiet_interests).toContain("ECB policy");
  });
});
