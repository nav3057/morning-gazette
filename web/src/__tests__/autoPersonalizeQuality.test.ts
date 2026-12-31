import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { inferBlueprintFromText } from "../onboarding/resumePdf";
import { compileEditionFromPool } from "../engine/pipeline";
import type { DailyPool, SourcesCatalog } from "../schema/blueprint";

const PUBLIC_DIR = path.resolve(process.cwd(), "public");
const catalog = JSON.parse(
  fs.readFileSync(path.join(PUBLIC_DIR, "sources_catalog.json"), "utf8")
) as SourcesCatalog;
const pool = JSON.parse(
  fs.readFileSync(path.join(PUBLIC_DIR, "daily_pool.json"), "utf8")
) as DailyPool;
const poolNowMs = Date.parse(pool.generated_at) + 3_600_000;

describe("Auto-personalization quality across all 27 domains & live daily_pool", () => {
  it("matches diverse non-tech preferences accurately (urbanism, history, neuroscience, climate, law)", () => {
    const bio =
      "Urban planner in Chicago interested in public transit, history, neuroscience, climate tech, and antitrust law. No crypto. Give me blunt bullets.";
    const { blueprint, matchedDomains } = inferBlueprintFromText(bio, { catalog });

    expect(matchedDomains).toContain("urbanism_transit");
    expect(matchedDomains).toContain("history_philosophy");
    expect(matchedDomains).toContain("longevity_neuro");
    expect(matchedDomains).toContain("law_policy");
    expect(blueprint.profile.cities.some((c) => c.name === "Chicago, IL")).toBe(true);
    expect(blueprint.editorial.tone).toBe("blunt_bullets");
    expect(blueprint.editorial.mute_entities).toContain("crypto");
  });

  it("matches Sangli/San Jose semiconductor preferences cleanly", () => {
    const bio =
      "Semiconductor process engineer at Lam Research in San Jose with roots in Sangli, following EUV, chemistry, AI chips, and macro economics.";
    const { blueprint, matchedDomains } = inferBlueprintFromText(bio, { catalog });

    expect(matchedDomains).toContain("semiconductors");
    expect(matchedDomains).toContain("science_chem");
    expect(matchedDomains).toContain("economics_macro");
    expect(blueprint.profile.cities.map((c) => c.name)).toContain("San Jose, CA");
    expect(blueprint.profile.cities.map((c) => c.name)).toContain("Sangli, IN");
    // Step 4 invariant: never invent tickers unless explicitly written in reader text
    expect(blueprint.profile.watchlist).toEqual([]);
  });

  it("compiles clean, readable key-free editions from live daily_pool without robot metadata or sponsor/timestamp noise", async () => {
    const { blueprint } = inferBlueprintFromText(
      "Machine learning researcher in Boston following robotics, semiconductors, biotech, and macro economics.",
      { catalog }
    );
    const edition = await compileEditionFromPool(pool, blueprint, {
      fetchWeather: false,
      nowMs: poolNowMs,
    });

    expect(edition.sections.length).toBeGreaterThanOrEqual(4);
    expect(edition.editors_brief.headline).not.toMatch(/^Morning Briefing for/);
    expect(edition.editors_brief.paragraphs.join(" ")).not.toContain("tracks 4 pillars");

    for (const sec of edition.sections) {
      expect(sec.articles.length).toBeGreaterThan(0);
      expect(sec.editorial_headline).not.toMatch(/^Today in /);
      for (const art of sec.articles) {
        const joined = art.summary_paragraphs.join(" ");
        expect(joined).not.toContain("tier 2 trade");
        expect(joined).not.toContain("tier 1 primary");
        if (art.content_type === "podcast_brief" && art.podcast_brief) {
          const podText = art.podcast_brief.takeaways.join(" ");
          expect(podText).not.toMatch(/\[\d{1,2}:\d{2}\]/);
          expect(podText.toLowerCase()).not.toContain("mosquito net");
        }
      }
    }
  });

  it("compiles a location-based local_news section with city metadata and geo-ranked stories", async () => {
    const { blueprint } = inferBlueprintFromText(
      "Engineer in San Jose with roots in Sangli following AI and world markets.",
      { catalog }
    );
    const withLocal = {
      ...blueprint,
      sections: [
        {
          slug: "local_news",
          title: "Local Pulse: San Jose & Sangli",
          source_domains: ["world_markets", "urbanism_transit", "economics_macro"],
          stories: 6,
          include_podcasts: false,
          outside_bubble_slot: true as const,
          expires_at: null,
        },
        ...blueprint.sections.filter((s) => s.slug !== "local_news"),
      ],
    };

    const edition = await compileEditionFromPool(pool, withLocal, {
      fetchWeather: false,
      nowMs: poolNowMs,
    });
    const localSec = edition.sections.find((s) => s.slug === "local_news");
    expect(localSec).toBeDefined();
    expect(localSec?.local_cities).toEqual(["San Jose, CA", "Sangli, IN"]);
    expect(localSec?.articles.length).toBeGreaterThan(0);
    expect(localSec?.editorial_headline).toContain("San Jose");
    // No double-colon punctuation collision on Page 3 or ellipsis-dash on Page 1
    expect(localSec?.editorial_headline.split(":").length).toBeLessThanOrEqual(2);
    expect(edition.editors_brief.headline).not.toContain("… —");
    // Local Pulse must exclude academic papers and include real California/Bay Area & India coverage
    expect(localSec?.articles.every((a) => a.content_type !== "paper")).toBe(true);
    const localHay = (localSec?.articles || [])
      .map((a) => `${a.title} ${a.rss_summary} ${a.why_selected}`.toLowerCase())
      .join(" ");
    expect(localHay).toMatch(/california|san jose|bay area|silicon valley|san francisco/);
    expect(localHay).toMatch(/india|indian|sangli|maharashtra|bengaluru|mumbai|cricket/);
  });
});
