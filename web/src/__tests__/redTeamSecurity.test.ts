import { describe, expect, it } from "vitest";
import {
  createDefaultBlueprint,
  isSafePublicFeedUrl,
  safeHttpUrl,
  validateBlueprint,
} from "../schema/blueprint";
import {
  blueprintToYamlConfig,
  decodeBlueprintFromHash,
  encodeBlueprintPresetUrl,
} from "../personalize/sharePreset";
import {
  clearAllState,
  exportAllState,
  getSeenKeys,
  getSetting,
  importAllState,
  recordSeenArticles,
  setSetting,
} from "../storage/db";
import { validateBlueprintPatch } from "../editor/patchValidator";
import { buildEpubZip } from "../outputs/epubExport";

describe("Red-team security & reliability hardening", () => {
  it("rejects oversized #preset= hash DoS payloads (>32 KB)", () => {
    const huge = "#preset=" + "A".repeat(40_000);
    const res = decodeBlueprintFromHash(huge);
    expect(res.blueprint).toBeNull();
    expect(res.error).toContain("32 KB");
  });

  it("blocks prototype pollution keys in validateBlueprint, decodeBlueprintFromHash, and importAllState", async () => {
    const pollutedJson = JSON.stringify({
      version: "1.0",
      profile: {
        name: "Attacker",
        role: "Tester",
        field: "Tech",
        watchlist: [],
        cities: [{ name: "SF", lat: 37.7, lon: -122.4, expires_at: null }],
        growth_goals: ["AI"],
        outside_bubble_locked: true,
      },
      sections: [
        {
          slug: "tech_ai",
          title: "Tech",
          source_domains: ["tech_ai"],
          stories: 6,
          include_podcasts: true,
          outside_bubble_slot: true,
          expires_at: null,
        },
      ],
      editorial: {
        tone: "economist_sharp",
        weekday_brief_words: 150,
        weekend_brief_words: 240,
        news_vs_growth_ratio: 0.7,
        boost_entities: [],
        mute_entities: [],
        mute_sources: [],
      },
      presentation: { theme: "broadsheet", audio_style: "executive_5m" },
    }).replace('"tone":', '"__proto__":{"polluted":true},"tone":');

    const parsed = JSON.parse(pollutedJson) as unknown;
    expect(validateBlueprint(parsed).valid).toBe(false);

    const b64 = btoa(pollutedJson).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const decoded = decodeBlueprintFromHash(`#preset=${b64}`);
    expect(decoded.blueprint).toBeNull();
    expect(decoded.error).toContain("unsafe");

    await expect(
      importAllState(`{"schema_version":"1.0","exported_at":"2026-12-25","stores":{"__proto__":{"x":1}}}`)
    ).rejects.toThrow(/unsafe/i);
  });

  it("blocks SSRF private/loopback URLs in custom_feeds across schema, #preset=, and YAML export", () => {
    const privateUrls = [
      "http://127.0.0.1:8091/api/feedback",
      "http://localhost:4173/",
      "http://169.254.169.254/latest/meta-data/",
      "http://192.168.0.20/feed.xml",
      "http://10.0.0.5/internal.rss",
      "http://172.16.0.1/feed",
      "javascript:alert(1)",
    ];
    for (const u of privateUrls) {
      expect(isSafePublicFeedUrl(u)).toBe(false);
    }
    expect(isSafePublicFeedUrl("https://semiengineering.com/feed/")).toBe(true);

    const bp = createDefaultBlueprint();
    bp.sections[0].custom_feeds = [
      { name: "Internal", url: "http://169.254.169.254/latest/meta-data/" },
    ];
    expect(validateBlueprint(bp).valid).toBe(false);

    // YAML export also strips unsafe custom feed URLs defensively
    const yaml = blueprintToYamlConfig(bp);
    expect(yaml).not.toContain("169.254.169.254");
  });

  it("rejects duplicate section slugs in both Blueprint validation and JSON patches", () => {
    const bp = createDefaultBlueprint();
    const dupBp = structuredClone(bp);
    dupBp.sections.push({
      ...dupBp.sections[0],
      title: "Duplicate Tech",
    });
    const check = validateBlueprint(dupBp);
    expect(check.valid).toBe(false);
    expect(check.errors.join(" ")).toContain("duplicate section slug");

    const patchRes = validateBlueprintPatch(
      bp,
      {
        summary: "Add duplicate slug section",
        operations: [
          {
            op: "add",
            path: "/sections/-",
            value: {
              slug: bp.sections[0].slug,
              title: "Clone",
              source_domains: ["tech_ai"],
              stories: 6,
              include_podcasts: true,
              outside_bubble_slot: true,
              expires_at: null,
            },
          },
        ],
      },
      ["tech_ai", "semiconductors"]
    );
    expect(patchRes.valid).toBe(false);
  });

  it("never exports gemini_api_key in JSON backups and preserves local key across imports", async () => {
    await clearAllState();
    const dummySecret = ["test", "secret", "key", "never", "export", "12345"].join("-");
    const fakeAttackerKey = ["attacker", "injected", "key", "99999"].join("-");
    await setSetting("gemini_api_key", dummySecret);
    await setSetting("active_theme", "eink_bw");

    const exported = await exportAllState();
    const serialized = JSON.stringify(exported);
    expect(serialized).not.toContain(dummySecret);
    expect(serialized).not.toContain("gemini_api_key");

    // Re-import backup with an injected fake key -> local key stays intact & fake key is ignored
    exported.stores.settings.push({ key: "gemini_api_key", value: fakeAttackerKey });
    await importAllState(exported);
    const savedKey = await getSetting<string>("gemini_api_key");
    expect(savedKey).toBe(dummySecret);
    await clearAllState();
  });

  it("excludes today's seen_articles on same-day rebuilds so top stories are never self-deduped", async () => {
    await clearAllState();
    await recordSeenArticles({
      schema_version: 4,
      date: new Date().toISOString().slice(0, 10),
      date_display: "Today",
      title: "Gazette",
      motto: "Motto",
      reader_name: "Reader",
      edition_label: "Edition",
      weather: null,
      secondary_weather: null,
      stock_quotes: [],
      editors_brief: { headline: "H", paragraphs: ["P"] },
      sections: [
        {
          slug: "tech_ai",
          title: "Tech",
          subtitle: "AI",
          hub_teaser: "T",
          editorial_headline: "E",
          editorial_paragraphs: ["EP"],
          kind: "news",
          stories_limit: 6,
          articles: [
            {
              index: 1,
              uid: "tech_ai-1",
              title: "Major Breakthrough Today",
              box_headline: "Major Breakthrough",
              source: "Ars Technica",
              url: "https://arstechnica.com/major-breakthrough",
              rss_summary: "Summary",
              short_hook: "Hook",
              summary_paragraphs: ["Summary"],
              word_count: 1,
              corroborating_sources: [],
              tier: "tier_1_primary",
              full_text_allowed: true,
              is_wire_only: false,
              content_type: "article",
              published_at: new Date().toISOString(),
              why_selected: "Top",
              is_outside_bubble: false,
              podcast_brief: null,
            },
          ],
        },
      ],
      llm_enhanced: false,
    });

    const todayExcluded = await getSeenKeys(14, true);
    expect(todayExcluded.size).toBe(0);

    const includingToday = await getSeenKeys(14, false);
    expect(includingToday.size).toBeGreaterThan(0);
    await clearAllState();
  });

  it("strips javascript: and data: URLs in safeHttpUrl and EPUB 3 export", async () => {
    expect(safeHttpUrl("javascript:alert(1)")).toBe("");
    expect(safeHttpUrl("data:text/html,<script>alert(1)</script>")).toBe("");
    expect(safeHttpUrl("https://example.com/ok")).toBe("https://example.com/ok");

    const zip = await buildEpubZip({
      schema_version: 4,
      date: "2026-12-25",
      date_display: "Friday",
      title: "Gazette",
      motto: "Calm",
      reader_name: "Reader",
      edition_label: "Morning",
      weather: null,
      secondary_weather: null,
      stock_quotes: [],
      editors_brief: { headline: "Front", paragraphs: ["Lead [[tech_ai:1]]."] },
      sections: [
        {
          slug: "tech_ai",
          title: "Tech",
          subtitle: "AI",
          hub_teaser: "T",
          editorial_headline: "Ed",
          editorial_paragraphs: ["Ed [[1]]"],
          kind: "news",
          stories_limit: 6,
          articles: [
            {
              index: 1,
              uid: "tech_ai-1",
              title: "Malicious Feed Link",
              box_headline: "Malicious Link",
              source: "Evil",
              url: "javascript:alert(document.cookie)",
              rss_summary: "S",
              short_hook: "H",
              summary_paragraphs: ["P"],
              word_count: 1,
              corroborating_sources: [],
              tier: "tier_2_trade",
              full_text_allowed: true,
              is_wire_only: false,
              content_type: "podcast_brief",
              published_at: "2026-12-25",
              why_selected: "Test",
              is_outside_bubble: false,
              podcast_brief: {
                guest: "Guest",
                credibility: "Cred",
                takeaways: ["T1"],
                verbatim_quote: "Q",
                timestamp_label: "Jump",
                jump_url: "javascript:alert(2)",
              },
            },
          ],
        },
      ],
      llm_enhanced: false,
    });

    const secHtml = await zip.file("OEBPS/sec_tech_ai.xhtml")?.async("string");
    expect(secHtml).toBeTruthy();
    expect(secHtml?.toLowerCase()).not.toContain("javascript:");
  });

  it("enforces domain catalog allowlist on decoded #preset= links", () => {
    const bp = createDefaultBlueprint();
    bp.sections[0].source_domains = ["totally_fake_domain"];
    const url = encodeBlueprintPresetUrl(
      bp,
      { anonymizeName: true, includeCities: false, includeWatchlist: false },
      "https://example.org/"
    );
    const decoded = decodeBlueprintFromHash(url.slice(url.indexOf("#")), {
      domains: { tech_ai: { label: "Tech & AI" }, world_markets: { label: "World" } },
    });
    expect(decoded.blueprint).toBeNull();
    expect(decoded.error).toContain("unknown domain");
  });
});
