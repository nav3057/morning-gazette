import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeHistoryItems,
  decodeHistoryProfileFromHash,
  encodeHistoryProfileToHash,
  isSensitiveHistoryEntry,
  parseHistoryText,
} from "../onboarding/historyImport";
import {
  clearReadingHistory,
  recordArticleRead,
  recordSectionVisit,
  setPassiveTrackingEnabled,
} from "../editor/tasteProfile";
import { clearAllState, getTasteProfile } from "../storage/db";
import type { EditionArticle, EditionSection, SourcesCatalog } from "../schema/blueprint";

const PUBLIC_DIR = path.resolve(process.cwd(), "public");
const catalog = JSON.parse(
  fs.readFileSync(path.join(PUBLIC_DIR, "sources_catalog.json"), "utf8")
) as SourcesCatalog;

describe("Local History / Bookmarks / Takeout / OPML importer & privacy filter", () => {
  it("strips sensitive banking, mail, auth, shopping, search, and localhost entries", () => {
    expect(isSensitiveHistoryEntry("https://mail.google.com/mail/u/0/#inbox", "Inbox (12)")).toBe(true);
    expect(isSensitiveHistoryEntry("https://secure.chase.com/web/auth/dashboard", "Chase")).toBe(true);
    expect(isSensitiveHistoryEntry("http://localhost:8091/", "Morning Gazette")).toBe(true);
    expect(isSensitiveHistoryEntry("http://192.168.0.20:4173/", "LAN")).toBe(true);
    expect(isSensitiveHistoryEntry("https://www.google.com/search?q=private+query", "Google Search")).toBe(true);
    expect(isSensitiveHistoryEntry("https://www.amazon.com/gp/cart/view.html", "Shopping Cart")).toBe(true);

    expect(isSensitiveHistoryEntry("https://semiengineering.com/high-na-euv-scaling/", "High-NA EUV Scaling")).toBe(false);
    expect(isSensitiveHistoryEntry("https://www.statnews.com/2026/crispr-readout/", "CRISPR Readout")).toBe(false);
  });

  it("parses Netscape Bookmarks HTML and extracts domains, entities, and local cities while stripping private links", () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>Semiconductors & AI</H3>
  <DL><p>
    <DT><A HREF="https://semiengineering.com/euv-update">ASML High-NA EUV update for TSMC and NVIDIA</A>
    <DT><A HREF="https://semianalysis.com/hbm4">HBM4 Packaging Deep Dive</A>
    <DT><A HREF="https://www.stanford.edu/alumni/news">Stanford University Alumni Engineering Update</A>
    <DT><A HREF="https://www.lamresearch.com/blog/etch">Lam Research Etch Physics Blog</A>
    <DT><A HREF="https://www.mercurynews.com/2026/san-jose-caltrain">San Jose Caltrain Electrification Ridership</A>
    <DT><A HREF="https://www.lokmat.com/sangli/news">Sangli Civic Infrastructure Update</A>
    <DT><A HREF="https://mail.google.com/mail/u/0/#inbox">Inbox (42)</A>
    <DT><A HREF="https://secure.chase.com/dashboard">Bank Statement</A>
  </DL><p>
</DL><p>`;

    const { format, items } = parseHistoryText(html, "bookmarks.html");
    expect(format).toBe("bookmarks_html");
    expect(items.length).toBe(8);

    const res = analyzeHistoryItems(items, format, { catalog });
    expect(res.totalScanned).toBe(8);
    expect(res.filteredPrivateCount).toBe(2);
    expect(res.keptCount).toBe(6);
    expect(res.topDomains.map((d) => d.domain)).toContain("semiconductors");
    expect(res.boostEntities).toContain("ASML");
    expect(res.tickers).toContain("NVDA");
    expect(res.cities.map((c) => c.name)).toContain("San Jose, CA");
    expect(res.cities.map((c) => c.name)).toContain("Sangli, IN");
    expect(res.almaMater).toContain("Stanford University");
    expect(res.pastInstitutions).toContain("Lam Research");
    expect(res.suggestedBlueprint.profile.alma_mater).toContain("Stanford University");
    expect(res.suggestedBlueprint.profile.past_institutions).toContain("Lam Research");
    expect(res.suggestLocalNews).toBe(true);
    expect(res.suggestedBlueprint.sections[0].slug).toBe("local_news");
  });

  it("parses YouTube watch-history.json and OPML subscriptions cleanly", () => {
    const ytJson = JSON.stringify([
      {
        header: "YouTube",
        title: "Watched How ASML Builds EUV Machines",
        titleUrl: "https://www.youtube.com/watch?v=abc123",
        subtitles: [{ name: "Asianometry" }],
        time: new Date().toISOString(),
      },
      {
        header: "YouTube",
        title: "Watched Deep Dive on AI Scaling Laws",
        titleUrl: "https://www.youtube.com/watch?v=def456",
        subtitles: [{ name: "Dwarkesh Patel" }],
        time: new Date().toISOString(),
      },
      {
        header: "YouTube",
        title: "Watched Why Dutch Cities Love Trains",
        titleUrl: "https://www.youtube.com/watch?v=ghi789",
        subtitles: [{ name: "Not Just Bikes" }],
        time: new Date().toISOString(),
      },
    ]);

    const parsedYt = parseHistoryText(ytJson, "watch-history.json");
    expect(parsedYt.format).toBe("youtube_takeout");
    const ytRes = analyzeHistoryItems(parsedYt.items, parsedYt.format, { catalog });
    expect(ytRes.topDomains.map((d) => d.domain)).toContain("semiconductors");
    expect(ytRes.topDomains.map((d) => d.domain)).toContain("tech_ai");
    expect(ytRes.topDomains.map((d) => d.domain)).toContain("urbanism_transit");

    const opml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0"><body>
  <outline text="SemiEngineering" xmlUrl="https://semiengineering.com/feed/" htmlUrl="https://semiengineering.com/"/>
  <outline text="Private Local" xmlUrl="http://127.0.0.1:9000/secret.xml"/>
</body></opml>`;
    const parsedOpml = parseHistoryText(opml, "feeds.opml");
    expect(parsedOpml.format).toBe("opml");
    const opmlRes = analyzeHistoryItems(parsedOpml.items, parsedOpml.format, { catalog });
    expect(opmlRes.opmlFeeds.length).toBe(1);
    expect(opmlRes.opmlFeeds[0].url).toBe("https://semiengineering.com/feed/");
  });

  it("round-trips Chrome Extension #history_profile= handoff and rejects malicious payloads", () => {
    const hash = encodeHistoryProfileToHash({
      v: 1,
      source: "chrome_extension",
      scanned: 240,
      kept: 185,
      filtered: 55,
      domains: [
        { id: "semiconductors", score: 18.4, count: 12 },
        { id: "climate_energy", score: 9.2, count: 6 },
      ],
      boost_entities: ["ASML", "NVIDIA"],
      tickers: ["NVDA", "ASML"],
      cities: [{ name: "San Jose, CA", lat: 37.3382, lon: -121.8863, expires_at: null }],
      alma_mater: ["IIT Bombay", "Stanford University"],
      past_institutions: ["Lam Research", "Intel"],
    });

    const decoded = decodeHistoryProfileFromHash(hash, { catalog });
    expect(decoded.error).toBeUndefined();
    expect(decoded.analysis?.sourceFormat).toBe("chrome_extension");
    expect(decoded.analysis?.filteredPrivateCount).toBe(55);
    expect(decoded.analysis?.topDomains.map((d) => d.domain)).toEqual([
      "semiconductors",
      "climate_energy",
    ]);
    expect(decoded.analysis?.cities[0].name).toBe("San Jose, CA");
    expect(decoded.analysis?.almaMater).toEqual(["IIT Bombay", "Stanford University"]);
    expect(decoded.analysis?.pastInstitutions).toEqual(["Lam Research", "Intel"]);

    // Reject prototype pollution
    const evilB64 = Buffer.from('{"v":1,"__proto__":{"polluted":true},"domains":[]}').toString("base64url");
    const evilRes = decodeHistoryProfileFromHash(`#history_profile=${evilB64}`, { catalog });
    expect(evilRes.analysis).toBeNull();
    expect(evilRes.error).toBeTruthy();
  });

  it("parses comma-separated quick-paste lists including channels, bare domains, alma mater, orgs & cities", () => {
    const pasted = "semiengineering.com, Stanford University, Lam Research, San Jose, Sangli, Dwarkesh Patel";
    const { format, items } = parseHistoryText(pasted, "pasted.txt");
    expect(items.length).toBe(6);
    const res = analyzeHistoryItems(items, format, { catalog });
    expect(res.topDomains.map((d) => d.domain)).toContain("semiconductors");
    expect(res.topDomains.map((d) => d.domain)).toContain("tech_ai");
    expect(res.almaMater).toContain("Stanford University");
    expect(res.pastInstitutions).toContain("Lam Research");
    expect(res.cities.map((c) => c.name)).toContain("San Jose, CA");
    expect(res.cities.map((c) => c.name)).toContain("Sangli, IN");
  });
});

describe("Passive in-app reading history learning", () => {
  it("records opened stories with deduplication, outbound boosts, pause toggle, and clear", async () => {
    await clearAllState();

    const sampleSection: EditionSection = {
      slug: "semiconductors",
      title: "Semiconductors",
      subtitle: "semiconductors",
      hub_teaser: "Chips",
      editorial_headline: "Chips",
      editorial_paragraphs: [],
      kind: "news",
      stories_limit: 6,
      articles: [],
    };
    const sampleArticle: EditionArticle = {
      index: 1,
      uid: "semiconductors-1",
      title: "ASML Ships Next-Generation High-NA Lithography Tool",
      box_headline: "ASML Ships High-NA Tool",
      source: "SemiEngineering",
      domain: "semiconductors",
      url: "https://semiengineering.com/asml-high-na",
      resolved_url: "https://semiengineering.com/asml-high-na",
      rss_summary: "",
      short_hook: "",
      summary_paragraphs: [],
      word_count: 20,
      corroborating_sources: [],
      tier: "tier_1_primary",
      full_text_allowed: true,
      is_wire_only: false,
      content_type: "article",
      published_at: "2026-12-25T08:00:00Z",
      why_selected: "Tier 1",
      is_outside_bubble: false,
      podcast_brief: null,
    };

    await recordSectionVisit(sampleSection);
    let tp = await recordArticleRead(sampleArticle, sampleSection, { openedSource: false });
    expect(tp.read_history?.length).toBe(1);
    expect(tp.liked_domains.semiconductors).toBeCloseTo(0.35, 2);
    expect(tp.section_visits?.semiconductors).toBe(1);

    // Opening same brief again does not double-count
    tp = await recordArticleRead(sampleArticle, sampleSection, { openedSource: false });
    expect(tp.liked_domains.semiconductors).toBeCloseTo(0.35, 2);

    // Clicking through to original article adds high-intent signal
    tp = await recordArticleRead(sampleArticle, sampleSection, { openedSource: true });
    expect(tp.liked_domains.semiconductors).toBeCloseTo(0.85, 2);
    expect(tp.read_history?.[0].opened_source).toBe(true);

    // Pausing stops recording new reads
    await setPassiveTrackingEnabled(false);
    const secondArt = { ...sampleArticle, uid: "semiconductors-2", domain: "tech_ai" };
    tp = await recordArticleRead(secondArt, sampleSection, { openedSource: false });
    expect(tp.read_history?.length).toBe(1);
    expect(tp.liked_domains.tech_ai).toBeUndefined();

    // Clearing wipes local reading history
    await clearReadingHistory();
    const cleared = await getTasteProfile();
    expect(cleared.read_history?.length).toBe(0);
    expect(Object.keys(cleared.liked_domains)).toHaveLength(0);
  });
});
