import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  compileEditionFromPool,
  getLocalDateAndHour,
  keywordMatchesBounded,
} from "../src/compiler.js";
import { D1RelayStore, MemoryD1Database } from "../src/db.js";
import { buildEpubBytes, buildEpubFiles, crc32 } from "../src/epub.js";
import worker, { handleRequest, runScheduledDispatch } from "../src/index.js";
import { createGmailCliMailer } from "../src/local-server.js";
import {
  buildResendPayload,
  buildSesRawEmailPayload,
  sendKindleEpub,
  signAwsV4Request,
} from "../src/mailer.js";
import {
  base64ToUint8Array,
  buildRawMimeMessage,
  encodeRfc2047IfNeeded,
} from "../src/mime.js";
import type { Blueprint, DailyPool, RelayEnv } from "../src/types.js";
import { sanitizeBlueprint, validateKindleEmail } from "../src/validate.js";

function parseStoredZipEntries(zipBytes: Uint8Array): Array<{
  name: string;
  compressionMethod: number;
  extraLen: number;
  crc: number;
  size: number;
  data: Uint8Array;
}> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const entries: Array<{
    name: string;
    compressionMethod: number;
    extraLen: number;
    crc: number;
    size: number;
    data: Uint8Array;
  }> = [];

  let offset = 0;
  while (offset + 4 <= zipBytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const compressionMethod = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const compSize = view.getUint32(offset + 18, true);
    const uncompSize = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    expect(compSize).toBe(uncompSize);
    const nameStart = offset + 30;
    const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const data = zipBytes.subarray(dataStart, dataStart + compSize);
    expect(crc32(data)).toBe(crc);
    entries.push({ name, compressionMethod, extraLen, crc, size: uncompSize, data });
    offset = dataStart + compSize;
  }
  return entries;
}

function makeSampleBlueprint(overrides?: Partial<Blueprint>): Blueprint {
  return {
    version: "1.0",
    profile: {
      name: "Alex Reader",
      role: "Semiconductor Engineer",
      field: "Chips & AI Systems",
      watchlist: ["NVDA", "TSM"],
      cities: [{ name: "San Jose, CA", lat: 37.3382, lon: -121.8863, role: "current" }],
      growth_goals: ["Primary hardware breakthroughs"],
      outside_bubble_locked: true,
    },
    sections: [
      {
        slug: "tech_ai",
        title: "Frontier Tech & AI",
        source_domains: ["tech_ai", "semiconductors"],
        stories: 6,
        include_podcasts: true,
        outside_bubble_slot: true,
      },
      {
        slug: "world_macro",
        title: "World & Macro",
        source_domains: ["world_news", "finance_macro"],
        stories: 4,
        include_podcasts: false,
        outside_bubble_slot: true,
      },
    ],
    editorial: {
      tone: "economist_sharp",
      weekday_brief_words: 160,
      weekend_brief_words: 240,
      news_vs_growth_ratio: 0.7,
      boost_entities: ["TSMC", "ALD"],
      mute_entities: ["CryptoSpam"],
      mute_sources: ["Muted Daily"],
      ecosystem_lenses: [
        {
          id: "semis_lens",
          anchor: "Etch & Deposition",
          domain: "semiconductors",
          title: "Wafer Fab Equipment",
          focus: 3,
          aspects: [
            {
              id: "process",
              label: "Process Tech",
              enabled: true,
              keywords: ["ALD", "GAA", "EUV"],
              boost_papers: true,
            },
          ],
        },
      ],
    },
    presentation: {
      theme: "broadsheet",
      audio_style: "executive_5m",
    },
    ...overrides,
  };
}

function makeSamplePool(): DailyPool {
  const nowIso = "2026-12-26T12:00:00Z";
  return {
    schema_version: "1.1",
    generated_at: nowIso,
    date: "2026-12-26",
    domains: {
      tech_ai: { label: "Tech & AI" },
      semiconductors: { label: "Semiconductors" },
      world_news: { label: "World News" },
      finance_macro: { label: "Finance & Macro" },
    },
    items: [
      {
        id: "open-ai-1",
        title: "Atomic Layer Deposition Breakthrough for 2nm GAA Transistors",
        source: "IEEE Spectrum",
        url: "https://example.org/ieee-ald-gaa",
        domain: "semiconductors",
        tier: "tier_1_primary",
        full_text_allowed: true,
        content_type: "article",
        published_at: nowIso,
        snippet: "Raw fallback snippet that should be superseded by pre-enriched ai_brief.",
        ai_brief: {
          headline: "New ALD Chemistry Cuts 2nm Gate Leakage",
          hook: "Selective atomic layer deposition trims variability in gate-all-around nanosheets by 18 percent.",
          paragraphs: [
            "Researchers demonstrated a low-temperature selective ALD precursor that coats silicon nanosheet channels uniformly without damaging spacer dielectrics.",
            "Foundry toolmakers expect the chemistry to ease yield bottlenecks as 2nm GAA volume ramps across leading-edge fabs next year.",
          ],
          why_it_matters: "Process control at atomic thickness now dictates 2nm transistor yield.",
        },
      },
      {
        id: "wire-paywall-1",
        title: "Exclusive Paywalled Chip Merger Rumor",
        source: "Paywall Wire",
        url: "https://example.org/paywall-wire-1",
        domain: "semiconductors",
        tier: "tier_1_primary",
        full_text_allowed: false,
        content_type: "article",
        published_at: nowIso,
        snippet: "Short licensed headline blurb from wire publisher.",
        // Even if an upstream bug injected ai_brief on a wire-only item, compiler MUST ignore it!
        ai_brief: {
          headline: "SHOULD_NEVER_APPEAR_WIRE_AI_HEADLINE",
          hook: "SHOULD_NEVER_APPEAR_WIRE_AI_HOOK",
          paragraphs: ["SHOULD_NEVER_APPEAR_WIRE_AI_BODY"],
          why_it_matters: "SHOULD_NEVER_APPEAR_WIRE_WHY",
        },
      },
      {
        id: "arxiv-1",
        title: "Sparse Attention Kernels for $O(N \\log N)$ Long Context",
        source: "arXiv cs.LG",
        url: "https://example.org/arxiv-1",
        domain: "tech_ai",
        tier: "tier_1_primary",
        full_text_allowed: true,
        content_type: "paper",
        published_at: nowIso,
        snippet: "We introduce a hardware-aware sparse kernel reducing HBM bandwidth by 40% across 128k context windows.",
      },
      {
        id: "arxiv-2",
        title: "Quantized Matrix Multipliers on Wafer-Scale SRAM Fabrics",
        source: "arXiv cs.AR",
        url: "https://example.org/arxiv-2",
        domain: "tech_ai",
        tier: "tier_1_primary",
        full_text_allowed: true,
        content_type: "paper",
        published_at: nowIso,
        snippet: "Sub-4-bit block floating formats sustain accuracy while tripling throughput on on-chip SRAM arrays.",
      },
      {
        id: "arxiv-3",
        title: "Third arXiv Paper That Must Hit Publisher Family Cap",
        source: "arXiv cs.AI",
        url: "https://example.org/arxiv-3",
        domain: "tech_ai",
        tier: "tier_1_primary",
        full_text_allowed: true,
        content_type: "paper",
        published_at: nowIso,
        snippet: "A third distinct arXiv paper testing the <= 2 per publisher family cap.",
      },
      {
        id: "tech-ctrl-chars",
        title: "Open Silicon & RISC-V <Next> \x00\x07\x0b\x1f Control Char Test",
        source: "Ars Technica",
        url: "https://example.org/ars-riscv",
        domain: "tech_ai",
        tier: "tier_2_trade",
        full_text_allowed: true,
        content_type: "article",
        published_at: nowIso,
        snippet: "Clean open-source cores\x08 gain server traction with & < > quotes \"and\" 'apostrophes'.",
      },
      {
        id: "world-1",
        title: "Central Banks Weigh Grid Capex Inflation Across Europe",
        source: "Reuters",
        url: "https://example.org/reuters-grid",
        domain: "world_news",
        tier: "tier_1_primary",
        full_text_allowed: true,
        content_type: "article",
        published_at: nowIso,
        snippet: "European transmission operators are accelerating high-voltage interconnect projects as power demand rises.",
      },
      {
        id: "world-2",
        title: "Port Automation Shifts Maritime Trade Corridors in Asia",
        source: "Nikkei Asia",
        url: "https://example.org/nikkei-ports",
        domain: "finance_macro",
        tier: "tier_1_primary",
        full_text_allowed: true,
        content_type: "article",
        published_at: nowIso,
        snippet: "Automated container terminals cut turnaround time by 22 percent across major Pacific trade hubs.",
      },
      {
        id: "world-3",
        title: "Global Sovereign Bond Issuance Lengthens Maturity Profiles",
        source: "Financial Gazette",
        url: "https://example.org/bonds-maturity",
        domain: "finance_macro",
        tier: "tier_2_trade",
        full_text_allowed: true,
        content_type: "article",
        published_at: nowIso,
        snippet: "Finance ministries locked in 15-year tenors to smooth refinancing peaks over the next decade.",
      },
    ],
    podcasts: [
      {
        id: "pod-1",
        podcast_id: "sharp_tech",
        podcast_name: "Silicon Signals Podcast",
        title: "Inside Foundry Packaging & HBM4 Supply Chains",
        url: "https://example.org/podcast/hbm4",
        domains: ["semiconductors", "tech_ai"],
        tier: "tier_1_primary",
        published_at: nowIso,
        transcript_source: "youtube_captions",
        transcript_excerpt: "Raw transcript excerpt.",
        youtube_video_id: "abc123XYZ",
        ai_takeaways: {
          guest: "Dr. Lin Chen",
          credibility: "Packaging architect tracking CoWoS and HBM4 roadmaps",
          takeaways: [
            "Hybrid bonding shifts yield bottlenecks from lithography to thermal alignment.",
            "HBM4 base dies move onto logic foundry nodes for tighter memory-compute coupling.",
          ],
          verbatim_quote: "Packaging is no longer the back end; it is the system architecture.",
        },
      },
    ],
    market_quotes: {
      NVDA: { price: "$142.50", change_pct: "+1.8%", is_up: true },
      TSM: { price: "$204.10", change_pct: "+0.9%", is_up: true },
    },
    stats: {
      feed_count: 10,
      ok_feeds: 10,
      failed_feeds: 0,
      item_count: 9,
      podcast_count: 1,
      domain_count: 4,
      ai_enriched_items: 1,
      ai_enriched_podcasts: 1,
    },
  };
}

function makeTestEnv(overrides?: Partial<RelayEnv>): {
  env: RelayEnv;
  db: MemoryD1Database;
  poolFetcher: ReturnType<typeof vi.fn>;
} {
  const db = new MemoryD1Database();
  const pool = makeSamplePool();
  const poolFetcher = vi.fn(async () => pool);
  const env: RelayEnv = {
    DB: db,
    MAIL_PROVIDER: "mock",
    SENDER_EMAIL: "gazette@example.com",
    SENDER_NAME: "Morning Gazette",
    DAILY_POOL_URL: "https://example.org/daily_pool.json",
    ALLOWED_ORIGIN: "*",
    PUBLIC_BASE_URL: "https://relay.example.org",
    ENABLE_WEATHER: "false",
    POOL_FETCHER: poolFetcher,
    ...overrides,
  };
  return { env, db, poolFetcher };
}

describe("Strict-XML EPUB 3 compliance & ZIP layout", () => {
  it("writes uncompressed STORED mimetype first with zero extra field, zero control chars, zero HTML4 entities, and distinct per-reader IDs", async () => {
    const pool = makeSamplePool();
    const bp1 = makeSampleBlueprint();
    const bp2 = makeSampleBlueprint({
      profile: { ...makeSampleBlueprint().profile, name: "Jordan Smith" },
    });

    const ed1 = await compileEditionFromPool(pool, bp1, {
      editionDate: "2026-12-26",
      fetchWeather: false,
    });
    const ed2 = await compileEditionFromPool(pool, bp2, {
      editionDate: "2026-12-26",
      fetchWeather: false,
    });

    // Inject an unsafe javascript: URL to ensure EPUB drops it cleanly
    ed1.sections[0].articles[0].url = "javascript:alert(1)";

    const bytes1 = buildEpubBytes(ed1, {
      verifyCode: "654321",
      readerId: "sub-alpha-001",
      unsubscribeUrl: "https://relay.example.org/api/unsubscribe?token=abc",
    });
    const bytes2 = buildEpubBytes(ed2, { readerId: "sub-beta-002" });

    // Check raw binary header at offset 0 and uncompressed mimetype at offset 30
    expect(bytes1[0]).toBe(0x50); // P
    expect(bytes1[1]).toBe(0x4b); // K
    expect(bytes1[2]).toBe(0x03);
    expect(bytes1[3]).toBe(0x04);
    const headerView = new DataView(bytes1.buffer, bytes1.byteOffset, bytes1.byteLength);
    expect(headerView.getUint16(8, true)).toBe(0); // compression method = STORE
    expect(headerView.getUint16(26, true)).toBe(8); // filename length = "mimetype".length
    expect(headerView.getUint16(28, true)).toBe(0); // extra field length = 0
    const decoder = new TextDecoder();
    expect(decoder.decode(bytes1.subarray(30, 38))).toBe("mimetype");
    expect(decoder.decode(bytes1.subarray(38, 58))).toBe("application/epub+zip");

    // Parse full ZIP and validate every entry CRC & XML hygiene
    const entries = parseStoredZipEntries(bytes1);
    expect(entries[0].name).toBe("mimetype");
    expect(entries[0].compressionMethod).toBe(0);
    expect(entries[0].extraLen).toBe(0);
    expect(entries.map((e) => e.name)).toContain("META-INF/container.xml");
    expect(entries.map((e) => e.name)).toContain("OEBPS/nav.xhtml");
    expect(entries.map((e) => e.name)).toContain("OEBPS/toc.ncx");
    expect(entries.map((e) => e.name)).toContain("OEBPS/content.opf");
    expect(entries.map((e) => e.name)).toContain("OEBPS/p1_front.xhtml");
    expect(entries.map((e) => e.name)).toContain("OEBPS/p2_hub.xhtml");

    const xmlCtrlRe = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff]/;
    const html4NamedEntityRe = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)[a-zA-Z]+;/;

    for (const entry of entries) {
      if (!/\.(xhtml|opf|ncx|xml)$/.test(entry.name)) continue;
      const text = decoder.decode(entry.data);
      expect(xmlCtrlRe.test(text), `XML control char in ${entry.name}`).toBe(false);
      expect(html4NamedEntityRe.test(text), `HTML4 named entity in ${entry.name}`).toBe(false);
      expect(text).not.toContain("javascript:alert");
      if (entry.name.endsWith(".xhtml") || entry.name.endsWith(".opf")) {
        expect(text).toContain('xml:lang="en"');
      }
    }

    // Page 1 verification callout present in ed1, absent in ed2
    const front1 = buildEpubFiles(ed1, { verifyCode: "654321", readerId: "sub-alpha-001" }).get(
      "OEBPS/p1_front.xhtml"
    )!;
    expect(front1).toContain("654321");
    expect(front1).toContain("Kindle Delivery Verification Code");

    // Distinct per-reader dc:identifier
    const opf1 = decoder.decode(entries.find((e) => e.name === "OEBPS/content.opf")!.data);
    const opf2 = decoder.decode(
      parseStoredZipEntries(bytes2).find((e) => e.name === "OEBPS/content.opf")!.data
    );
    const id1 = opf1.match(/<dc:identifier[^>]*>([^<]+)<\/dc:identifier>/)?.[1];
    const id2 = opf2.match(/<dc:identifier[^>]*>([^<]+)<\/dc:identifier>/)?.[1];
    expect(id1).toBeTruthy();
    expect(id2).toBeTruthy();
    expect(id1).not.toBe(id2);

    // Distinct dc:identifier per mode (verify vs daily vs two manual sends on the SAME day for the SAME reader)
    const dailyOpf = buildEpubFiles(ed1, { readerId: "sub-alpha-001", mode: "daily" }).get(
      "OEBPS/content.opf"
    )!;
    const manual1Opf = buildEpubFiles(ed1, {
      readerId: "sub-alpha-001",
      mode: "manual",
      deliveryId: "run001",
    }).get("OEBPS/content.opf")!;
    const manual2Opf = buildEpubFiles(ed1, {
      readerId: "sub-alpha-001",
      mode: "manual",
      deliveryId: "run002",
    }).get("OEBPS/content.opf")!;
    const modeIds = new Set([
      id1,
      dailyOpf.match(/<dc:identifier[^>]*>([^<]+)<\/dc:identifier>/)?.[1],
      manual1Opf.match(/<dc:identifier[^>]*>([^<]+)<\/dc:identifier>/)?.[1],
      manual2Opf.match(/<dc:identifier[^>]*>([^<]+)<\/dc:identifier>/)?.[1],
    ]);
    expect(modeIds.size).toBe(4);

    // Standard NCX metadata present
    const ncx = decoder.decode(entries.find((e) => e.name === "OEBPS/toc.ncx")!.data);
    expect(ncx).toContain('name="dtb:totalPageCount" content="0"');
    expect(ncx).toContain('name="dtb:maxPageNumber" content="0"');
  });

  it("preserves exact UTF-8 multi-byte lengths & CRC-32 for Unicode content in ZIP local & central headers", async () => {
    const pool = makeSamplePool();
    pool.items[0].title = "2nm Fab Yield — Café éüñ ₹850Cr 半導体 72°F “Smart Quotes” 📰";
    pool.items[0].ai_brief = {
      headline: "Semiconductors — ₹850Cr Fab & 半導体 Update",
      hook: "“Selective ALD” cuts drift at 72°F across Zurich & München fabs.",
      paragraphs: [
        "Engineers in München, Bengaluru (₹850Cr capex), and Osaka (半導体) verified sub-nanometer films — a 20% gain.",
      ],
      why_it_matters: "Unicode prose — dashes, currencies ₹/€/¥, and CJK — must round-trip byte-perfect.",
    };
    const bp = makeSampleBlueprint({
      profile: { ...makeSampleBlueprint().profile, name: "Søren Café" },
    });
    const ed = await compileEditionFromPool(pool, bp, {
      editionDate: "2026-12-26",
      fetchWeather: false,
    });
    const zipBytes = buildEpubBytes(ed, { readerId: "uni-1", mode: "daily" });
    const entries = parseStoredZipEntries(zipBytes);
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const secEntry = entries.find((e) => e.name === "OEBPS/sec_tech_ai.xhtml")!;
    expect(secEntry).toBeDefined();
    const secText = decoder.decode(secEntry.data);
    // UTF-8 byte length strictly exceeds UTF-16 string length due to multi-byte chars
    expect(secEntry.size).toBe(encoder.encode(secText).byteLength);
    expect(secEntry.size).toBeGreaterThan(secText.length);
    expect(secText).toContain("₹850Cr");
    expect(secText).toContain("半導体");
    expect(secText).toContain("München");

    // Verify Central Directory entry sizes & offsets match local headers too
    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    const eocdOffset = zipBytes.length - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
    const cdCount = view.getUint16(eocdOffset + 10, true);
    const cdStart = view.getUint32(eocdOffset + 16, true);
    expect(cdCount).toBe(entries.length);

    let cdPos = cdStart;
    for (const localEntry of entries) {
      expect(view.getUint32(cdPos, true)).toBe(0x02014b50);
      expect(view.getUint32(cdPos + 16, true)).toBe(localEntry.crc);
      expect(view.getUint32(cdPos + 20, true)).toBe(localEntry.size);
      expect(view.getUint32(cdPos + 24, true)).toBe(localEntry.size);
      const nameLen = view.getUint16(cdPos + 28, true);
      expect(decoder.decode(zipBytes.subarray(cdPos + 46, cdPos + 46 + nameLen))).toBe(
        localEntry.name
      );
      cdPos += 46 + nameLen;
    }
  });
});

describe("Compiler invariants (ai_brief, wire rule, word-boundary lens, publisher cap, outside bubble)", () => {
  it("consumes ai_brief & ai_takeaways on open items, blocks ai_brief on paywalled wire-only items, enforces <=2 publisher cap & 1 outside-bubble slot", async () => {
    const pool = makeSamplePool();
    const bp = makeSampleBlueprint();
    const edition = await compileEditionFromPool(pool, bp, {
      editionDate: "2026-12-26",
      fetchWeather: false,
    });

    const techSec = edition.sections.find((s) => s.slug === "tech_ai")!;
    expect(techSec).toBeDefined();

    // 1. Open-access item uses pre-enriched ai_brief
    const aldArt = techSec.articles.find((a) => a.url === "https://example.org/ieee-ald-gaa")!;
    expect(aldArt).toBeDefined();
    expect(aldArt.box_headline).toBe("New ALD Chemistry Cuts 2nm Gate Leakage");
    expect(aldArt.short_hook).toContain("gate-all-around nanosheets");
    expect(aldArt.summary_paragraphs[0]).toContain("low-temperature selective ALD precursor");
    expect(aldArt.why_it_matters).toContain("2nm transistor yield");

    // 2. Paywalled wire-only item NEVER consumes ai_brief
    const wireArt = techSec.articles.find((a) => a.url === "https://example.org/paywall-wire-1");
    if (wireArt) {
      expect(wireArt.is_wire_only).toBe(true);
      expect(wireArt.box_headline).not.toContain("SHOULD_NEVER_APPEAR");
      expect(wireArt.short_hook).not.toContain("SHOULD_NEVER_APPEAR");
      expect(wireArt.summary_paragraphs.join(" ")).not.toContain("SHOULD_NEVER_APPEAR");
      expect(wireArt.why_it_matters).toBeUndefined();
    }

    // 3. Podcast brief consumes ai_takeaways
    const podArt = techSec.articles.find((a) => a.content_type === "podcast_brief")!;
    expect(podArt).toBeDefined();
    expect(podArt.podcast_brief?.guest).toBe("Dr. Lin Chen");
    expect(podArt.podcast_brief?.takeaways[0]).toContain("Hybrid bonding");
    expect(podArt.podcast_brief?.verbatim_quote).toContain("system architecture");

    // 4. Publisher family cap: <= 2 arXiv papers in section
    const arxivCount = techSec.articles.filter((a) =>
      a.source.toLowerCase().startsWith("arxiv")
    ).length;
    expect(arxivCount).toBeLessThanOrEqual(2);

    // 5. Anti-Echo-Chamber lock: EXACTLY 1 outside_bubble story per news section with >= 2 stories
    for (const sec of edition.sections) {
      if (sec.articles.length >= 2) {
        const outsideCount = sec.articles.filter((a) => a.is_outside_bubble).length;
        expect(outsideCount).toBe(1);
      }
    }
  });

  it("uses strict word-boundary matching for short acronyms", () => {
    expect(keywordMatchesBounded("new ald process for 2nm chips", "ALD")).toBe(true);
    expect(keywordMatchesBounded("donald visited the emerald valley", "ALD")).toBe(false);
    expect(keywordMatchesBounded("ema approves new biologic therapy", "EMA")).toBe(true);
    expect(keywordMatchesBounded("cinema email system update", "EMA")).toBe(false);
  });
});

describe("REST API flows (subscribe, verify, send-now, update, unsubscribe, mock outbox, anti-abuse)", () => {
  it("runs complete subscribe -> mock outbox/download -> verify -> send-now -> update-blueprint -> unsubscribe flow", async () => {
    const { env } = makeTestEnv();

    // 1. Health & CORS preflight
    const optRes = await handleRequest(
      new Request("https://relay.example.org/api/subscribe", { method: "OPTIONS" }),
      env
    );
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const healthRes = await handleRequest(
      new Request("https://relay.example.org/api/health"),
      env
    );
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health).toEqual({
      ok: true,
      service: "morning-gazette-kindle-relay",
      provider: "mock",
      sender_email: "gazette@example.com",
      pool_url: "https://example.org/daily_pool.json",
      mock_mode: true,
    });

    // 2. Subscribe (with unknown secret field that must be stripped)
    const dirtyBlueprint = {
      ...makeSampleBlueprint(),
      gemini_api_key: "dummy-secret-should-be-stripped",
      profile: {
        ...makeSampleBlueprint().profile,
        secret_token: "dummy-token-should-be-stripped",
      },
    };
    const subRes = await handleRequest(
      new Request("https://relay.example.org/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kindle_email: "Reader1@Kindle.com",
          owner_email: "reader@example.com",
          timezone: "America/Los_Angeles",
          delivery_hour: 7,
          blueprint: dirtyBlueprint,
        }),
      }),
      env
    );
    expect(subRes.status).toBe(200);
    const subBody = (await subRes.json()) as {
      ok: boolean;
      subscriber_id: string;
      manage_token: string;
      sender_email: string;
      status: string;
      test_sent: boolean;
      mock_verify_code: string;
      delivery_note: string;
    };
    expect(subBody.ok).toBe(true);
    expect(subBody.status).toBe("pending_verification");
    expect(subBody.test_sent).toBe(true);
    expect(subBody.sender_email).toBe("gazette@example.com");
    expect(subBody.mock_verify_code).toMatch(/^\d{6}$/);

    // Ensure stripped secrets never persisted in D1
    const store = new D1RelayStore(env.DB);
    const storedRow = await store.getSubscriberById(subBody.subscriber_id);
    expect(storedRow).not.toBeNull();
    expect(storedRow!.blueprint_json).not.toContain("dummy-secret-should-be-stripped");
    expect(storedRow!.blueprint_json).not.toContain("dummy-token-should-be-stripped");
    expect(storedRow!.kindle_email).toBe("reader1@kindle.com");

    // 3. Mock Outbox & raw EPUB download
    const outboxRes = await handleRequest(
      new Request(
        `https://relay.example.org/api/mock/outbox?subscriber_id=${encodeURIComponent(subBody.subscriber_id)}`
      ),
      env
    );
    expect(outboxRes.status).toBe(200);
    const outbox = (await outboxRes.json()) as {
      ok: boolean;
      deliveries: Array<{ id: string; to: string; verify_code: string; epub_bytes: number }>;
    };
    expect(outbox.ok).toBe(true);
    expect(outbox.deliveries.length).toBe(1);
    expect(outbox.deliveries[0].verify_code).toBe(subBody.mock_verify_code);

    const dlRes = await handleRequest(
      new Request(
        `https://relay.example.org/api/mock/download?id=${encodeURIComponent(outbox.deliveries[0].id)}`
      ),
      env
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("Content-Type")).toBe("application/epub+zip");
    const epubBytes = new Uint8Array(await dlRes.arrayBuffer());
    expect(epubBytes.byteLength).toBe(outbox.deliveries[0].epub_bytes);
    const parsedEntries = parseStoredZipEntries(epubBytes);
    const frontHtml = new TextDecoder().decode(
      parsedEntries.find((e) => e.name === "OEBPS/p1_front.xhtml")!.data
    );
    expect(frontHtml).toContain(subBody.mock_verify_code);

    // 4. Verify (wrong code fails, right code activates)
    const badVerify = await handleRequest(
      new Request("https://relay.example.org/api/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscriber_id: subBody.subscriber_id, code: "000000" }),
      }),
      env
    );
    expect(badVerify.status).toBe(400);

    const okVerify = await handleRequest(
      new Request("https://relay.example.org/api/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscriber_id: subBody.subscriber_id,
          code: subBody.mock_verify_code,
        }),
      }),
      env
    );
    expect(okVerify.status).toBe(200);
    const verifyBody = (await okVerify.json()) as {
      ok: boolean;
      status: string;
      next_delivery_note: string;
    };
    expect(verifyBody.ok).toBe(true);
    expect(verifyBody.status).toBe("active");
    expect(verifyBody.next_delivery_note).toContain("07:00");

    // 5. Send-Now (unauthorized rejected, authorized succeeds)
    const badSendNow = await handleRequest(
      new Request("https://relay.example.org/api/send-now", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscriber_id: subBody.subscriber_id,
          manage_token: "wrong-token",
        }),
      }),
      env
    );
    expect(badSendNow.status).toBe(401);

    const sendNowRes = await handleRequest(
      new Request("https://relay.example.org/api/send-now", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscriber_id: subBody.subscriber_id,
          manage_token: subBody.manage_token,
        }),
      }),
      env
    );
    expect(sendNowRes.status).toBe(200);
    const sendNowBody = (await sendNowRes.json()) as {
      ok: boolean;
      sent_at: string;
      edition_date: string;
      article_count: number;
      epub_bytes: number;
      provider: string;
    };
    expect(sendNowBody.ok).toBe(true);
    expect(sendNowBody.article_count).toBeGreaterThan(0);
    expect(sendNowBody.epub_bytes).toBeGreaterThan(1000);
    expect(sendNowBody.provider).toBe("mock");

    // 6. Update Blueprint + Hour + Timezone
    const updRes = await handleRequest(
      new Request("https://relay.example.org/api/update-blueprint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscriber_id: subBody.subscriber_id,
          manage_token: subBody.manage_token,
          delivery_hour: 9,
          timezone: "America/New_York",
          blueprint: makeSampleBlueprint({
            profile: { ...makeSampleBlueprint().profile, name: "Updated Alex" },
          }),
        }),
      }),
      env
    );
    expect(updRes.status).toBe(200);
    const updatedRow = await store.getSubscriberById(subBody.subscriber_id);
    expect(updatedRow!.delivery_hour).toBe(9);
    expect(updatedRow!.timezone).toBe("America/New_York");
    expect(updatedRow!.blueprint_json).toContain("Updated Alex");

    // 7. Unsubscribe via GET /api/unsubscribe?token=...
    const unsubRes = await handleRequest(
      new Request(
        `https://relay.example.org/api/unsubscribe?token=${encodeURIComponent(updatedRow!.unsubscribe_token)}`
      ),
      env
    );
    expect(unsubRes.status).toBe(200);
    expect(unsubRes.headers.get("Content-Type")).toContain("text/html");
    const unsubHtml = await unsubRes.text();
    expect(unsubHtml).toContain("Unsubscribed Successfully");
    expect(await store.getSubscriberById(subBody.subscriber_id)).toBeNull();

    // 8. Second subscriber deleted via DELETE /api/subscribe
    const sub2Res = await handleRequest(
      new Request("https://relay.example.org/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kindle_email: "reader2@kindle.com",
          timezone: "UTC",
          delivery_hour: 6,
          blueprint: makeSampleBlueprint(),
        }),
      }),
      env
    );
    const sub2 = (await sub2Res.json()) as { subscriber_id: string; manage_token: string };
    const delRes = await handleRequest(
      new Request("https://relay.example.org/api/subscribe", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscriber_id: sub2.subscriber_id,
          manage_token: sub2.manage_token,
        }),
      }),
      env
    );
    expect(delRes.status).toBe(200);
    expect(await store.getSubscriberById(sub2.subscriber_id)).toBeNull();
  });

  it("enforces anti-abuse validation (email domain, 48 KB blueprint cap, prototype pollution, rate limit)", async () => {
    // Email validator unit checks
    expect(validateKindleEmail("reader1@kindle.com").valid).toBe(true);
    expect(validateKindleEmail("reader1" + "@free.kindle.com").valid).toBe(true);
    expect(validateKindleEmail("reader@example.com").valid).toBe(false);
    expect(validateKindleEmail("reader1@kindle.com\r\nBcc: evil@example.com").valid).toBe(false);

    // Blueprint > 48 KB rejected & prototype pollution rejected
    const hugeNote = "x".repeat(50 * 1024);
    const tooBig = sanitizeBlueprint({
      ...makeSampleBlueprint(),
      editorial: { ...makeSampleBlueprint().editorial, editor_note: hugeNote },
    });
    expect(tooBig.valid).toBe(false);
    expect(tooBig.statusCode).toBe(413);

    const protoDirty = JSON.parse('{"__proto__":{"polluted":true},"profile":{},"sections":[]}');
    expect(sanitizeBlueprint(protoDirty).valid).toBe(false);

    // Rate-limit: 6th subscribe attempt for same email within 1 hour returns 429
    const { env } = makeTestEnv();
    for (let i = 0; i < 5; i += 1) {
      const r = await handleRequest(
        new Request("https://relay.example.org/api/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kindle_email: "alex-gazette@kindle.com",
            timezone: "UTC",
            delivery_hour: 7,
            blueprint: makeSampleBlueprint(),
          }),
        }),
        env
      );
      expect(r.status).toBe(200);
    }
    const sixth = await handleRequest(
      new Request("https://relay.example.org/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kindle_email: "alex-gazette@kindle.com",
          timezone: "UTC",
          delivery_hour: 7,
          blueprint: makeSampleBlueprint(),
        }),
      }),
      env
    );
    expect(sixth.status).toBe(429);
  });

  it("blocks mock outbox/download endpoints and omits mock_verify_code when provider is resend", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ id: "resend-msg-001" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const { env } = makeTestEnv({
      MAIL_PROVIDER: "resend",
      RESEND_API_KEY: "dummy-resend-key",
      FETCH_IMPL: fetchMock as unknown as typeof fetch,
    });

    const subRes = await handleRequest(
      new Request("https://relay.example.org/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kindle_email: "reader1@kindle.com",
          timezone: "UTC",
          delivery_hour: 7,
          blueprint: makeSampleBlueprint(),
        }),
      }),
      env
    );
    expect(subRes.status).toBe(200);
    const subBody = (await subRes.json()) as Record<string, unknown>;
    expect(subBody.mock_verify_code).toBeUndefined();
    expect(subBody.test_sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const outboxRes = await handleRequest(
      new Request("https://relay.example.org/api/mock/outbox"),
      env
    );
    expect(outboxRes.status).toBe(404);
    const dlRes = await handleRequest(
      new Request("https://relay.example.org/api/mock/download?id=any"),
      env
    );
    expect(dlRes.status).toBe(404);
  });
});

describe("Resend payload & Amazon SES v2 Raw MIME + Web Crypto AWS SigV4", () => {
  it("formats Resend JSON payload with base64 application/epub+zip attachment", () => {
    const { env } = makeTestEnv({
      MAIL_PROVIDER: "resend",
      RESEND_API_KEY: "dummy-resend-key",
      SENDER_EMAIL: "gazette@example.com",
    });
    const sampleBytes = new TextEncoder().encode("PK\x03\x04sample-epub");
    const payload = buildResendPayload(env, {
      subscriberId: "sub-1",
      toEmail: "reader1@kindle.com",
      subject: "Morning Gazette - Dec 26, 2026",
      textBody: "Your edition is attached.",
      filename: "morning-gazette-2026-12-26.epub",
      epubBytes: sampleBytes,
      unsubscribeUrl: "https://relay.example.org/api/unsubscribe?token=xyz",
    });

    expect(payload.from).toBe("Morning Gazette <gazette@example.com>");
    expect(payload.to).toEqual(["reader1@kindle.com"]);
    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments[0].content_type).toBe("application/epub+zip");
    expect(payload.attachments[0].filename).toBe("morning-gazette-2026-12-26.epub");
    expect(base64ToUint8Array(payload.attachments[0].content)).toEqual(sampleBytes);
    expect(payload.headers?.["List-Unsubscribe"]).toBe(
      "<https://relay.example.org/api/unsubscribe?token=xyz>"
    );
  });

  it("builds RFC 5322 multipart/mixed Raw MIME and signs Amazon SES v2 requests with pure Web Crypto AWS SigV4", async () => {
    const sampleBytes = new Uint8Array(120).fill(65);
    const rawMime = buildRawMimeMessage({
      fromEmail: "gazette@example.com",
      fromName: "Morning Gazette",
      toEmail: "reader1@kindle.com",
      subject: "Morning Gazette\r\nBcc: injected@example.com",
      textBody: "Daily broadsheet attached.",
      attachmentFilename: "morning-gazette-2026-12-26.epub",
      attachmentBytes: sampleBytes,
      unsubscribeUrl: "https://relay.example.org/api/unsubscribe?token=t1",
      boundary: "test_boundary_123",
      date: new Date("2026-12-26T15:00:00Z"),
    });

    expect(rawMime).toContain("From: Morning Gazette <gazette@example.com>\r\n");
    expect(rawMime).toContain("To: reader1@kindle.com\r\n");
    // CRLF header injection must be collapsed into a single safe Subject line
    expect(rawMime).not.toContain("\r\nBcc: injected@example.com");
    expect(rawMime).toContain('Content-Type: multipart/mixed; boundary="test_boundary_123"\r\n');
    expect(rawMime).toContain('Content-Type: application/epub+zip; name="morning-gazette-2026-12-26.epub"\r\n');
    expect(rawMime).toContain("Content-Transfer-Encoding: base64\r\n");
    expect(rawMime).toContain("List-Unsubscribe: <https://relay.example.org/api/unsubscribe?token=t1>\r\n");

    const sesFetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      return new Response(JSON.stringify({ MessageId: "ses-msg-999" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const { env } = makeTestEnv({
      MAIL_PROVIDER: "ses",
      AWS_REGION: "us-west-2",
      AWS_ACCESS_KEY_ID: "dummy-access-key-id",
      AWS_SECRET_ACCESS_KEY: "dummy-secret-access-key",
      FETCH_IMPL: sesFetchMock as unknown as typeof fetch,
    });

    const fixedDate = new Date("2026-12-26T15:00:00Z");
    const sesBuilt = buildSesRawEmailPayload(env, {
      subscriberId: "sub-ses",
      toEmail: "reader1@kindle.com",
      subject: "Morning Gazette",
      textBody: "Attached.",
      filename: "morning-gazette-2026-12-26.epub",
      epubBytes: sampleBytes,
      now: fixedDate,
    });
    expect(sesBuilt.endpoint).toBe("https://email.us-west-2.amazonaws.com/v2/email/outbound-emails");

    const sigHeaders = await signAwsV4Request({
      method: "POST",
      url: sesBuilt.endpoint,
      body: sesBuilt.bodyJson,
      region: "us-west-2",
      service: "ses",
      accessKeyId: "dummy-access-key-id",
      secretAccessKey: "dummy-secret-access-key",
      date: fixedDate,
    });

    expect(sigHeaders["X-Amz-Date"]).toBe("20261226T150000Z");
    expect(sigHeaders["X-Amz-Content-Sha256"]).toMatch(/^[0-9a-f]{64}$/);
    expect(sigHeaders.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=dummy-access-key-id\/20261226\/us-west-2\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
    );

    const store = new D1RelayStore(env.DB);
    const res = await sendKindleEpub(env, store, {
      subscriberId: "sub-ses",
      toEmail: "reader1@kindle.com",
      subject: "Morning Gazette",
      textBody: "Attached.",
      filename: "morning-gazette-2026-12-26.epub",
      epubBytes: sampleBytes,
      now: fixedDate,
    });
    expect(res.ok).toBe(true);
    expect(res.provider).toBe("ses");
    expect(res.messageId).toBe("ses-msg-999");
    expect(sesFetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = sesFetchMock.mock.calls[0];
    expect(calledUrl).toBe("https://email.us-west-2.amazonaws.com/v2/email/outbound-emails");
    const hdrs = calledInit?.headers as Record<string, string>;
    expect(hdrs.Authorization).toContain("AWS4-HMAC-SHA256 Credential=dummy-access-key-id/");
  });

  it("RFC-2047 encodes long non-ASCII subjects into <=75 char UTF-8 Base64 words and 7-bit wraps Unicode body", () => {
    const unicodeSubject =
      "The Morning Gazette — Saturday, December 26, 2026 · Café Edition 📰";
    const encoded = encodeRfc2047IfNeeded(unicodeSubject);
    const words = encoded.split("\r\n ");
    expect(words.length).toBeGreaterThanOrEqual(2);

    const decodedParts: Uint8Array[] = [];
    for (const w of words) {
      expect(w.length).toBeLessThanOrEqual(75);
      expect(w).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      const b64 = w.slice("=?UTF-8?B?".length, -2);
      decodedParts.push(base64ToUint8Array(b64));
    }
    const totalLen = decodedParts.reduce((s, a) => s + a.length, 0);
    const merged = new Uint8Array(totalLen);
    let pos = 0;
    for (const part of decodedParts) {
      merged.set(part, pos);
      pos += part.length;
    }
    expect(new TextDecoder().decode(merged)).toBe(unicodeSubject);

    const rawMime = buildRawMimeMessage({
      fromEmail: "gazette@example.com",
      fromName: "Morning Gazette — Desk",
      toEmail: "reader1@kindle.com",
      subject: unicodeSubject,
      textBody: "Good morning — 72°F in San Jose · Café brief attached.",
      attachmentFilename: "morning-gazette-2026-12-26.epub",
      attachmentBytes: new Uint8Array(180).fill(66),
      boundary: "bnd_rfc2047",
      date: new Date("2026-12-26T15:00:00Z"),
    });

    // Entire raw MIME message must be 100% 7-bit clean (no raw non-ASCII bytes)
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(rawMime)).toBe(true);
    expect(rawMime).toContain("MIME-Version: 1.0\r\n");
    expect(rawMime).toContain("Subject: =?UTF-8?B?");
    expect(rawMime).toContain('Content-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: base64\r\n');
    expect(rawMime).toContain(
      'Content-Type: application/epub+zip; name="morning-gazette-2026-12-26.epub"\r\n' +
        'Content-Disposition: attachment; filename="morning-gazette-2026-12-26.epub"\r\n' +
        "Content-Transfer-Encoding: base64\r\n"
    );
    // Attachment base64 lines must be <= 76 chars
    const attSection = rawMime.split("Content-Disposition: attachment;")[1].split("--bnd_rfc2047--")[0];
    const b64Lines = attSection.split("\r\n").slice(3).filter(Boolean);
    expect(b64Lines.length).toBeGreaterThanOrEqual(3);
    for (const line of b64Lines) {
      expect(line.length).toBeLessThanOrEqual(76);
    }
  });
});

describe("Local-dev gmail-cli provider & upstream error/CORS resilience", () => {
  it("invokes gmail mutate send-with-attachment with AGY_ACCOUNT, writes/cleans temp .epub, omits mock_verify_code, and records outbox copy", async () => {
    const observedCalls: Array<{
      file: string;
      args: string[];
      agyAccount?: string;
      tmpPath: string;
      tmpBytesLen: number;
    }> = [];

    const mockExec = vi.fn(
      async (
        file: string,
        args: string[],
        options: { env?: NodeJS.ProcessEnv; timeout?: number }
      ) => {
        const fileFlagIdx = args.indexOf("--file");
        expect(fileFlagIdx).toBeGreaterThan(-1);
        const tmpPath = args[fileFlagIdx + 1];
        expect(tmpPath.endsWith(".epub")).toBe(true);
        const diskBytes = await readFile(tmpPath);
        observedCalls.push({
          file,
          args,
          agyAccount: options.env?.AGY_ACCOUNT,
          tmpPath,
          tmpBytesLen: diskBytes.byteLength,
        });
        return { stdout: '{"id":"gmail-sent-42"}', stderr: "" };
      }
    );

    const mailer = createGmailCliMailer({
      gmailAccount: "you@example.com",
      execFileImpl: mockExec,
    });

    const { env } = makeTestEnv({
      MAIL_PROVIDER: "gmail-cli",
      SENDER_EMAIL: "you@example.com",
      CUSTOM_MAILER: mailer,
    });

    // 1. Health reports gmail-cli and mock_mode: false
    const healthRes = await handleRequest(
      new Request("https://relay.example.org/api/health"),
      env
    );
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({
      ok: true,
      provider: "gmail-cli",
      sender_email: "you@example.com",
      mock_mode: false,
    });

    // 2. Subscribe delivers via gmail-cli and MUST NOT leak mock_verify_code
    const subRes = await handleRequest(
      new Request("https://relay.example.org/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kindle_email: "reader1@kindle.com",
          timezone: "America/Los_Angeles",
          delivery_hour: 7,
          blueprint: makeSampleBlueprint(),
        }),
      }),
      env
    );
    expect(subRes.status).toBe(200);
    const subBody = (await subRes.json()) as Record<string, unknown>;
    expect(subBody.ok).toBe(true);
    expect(subBody.test_sent).toBe(true);
    expect(subBody.mock_verify_code).toBeUndefined();

    expect(observedCalls).toHaveLength(1);
    expect(observedCalls[0].file).toBe("gmail");
    expect(observedCalls[0].args.slice(0, 2)).toEqual(["mutate", "send-with-attachment"]);
    expect(observedCalls[0].args).toContain("--to");
    expect(observedCalls[0].args).toContain("reader1@kindle.com");
    expect(observedCalls[0].agyAccount).toBe("you@example.com");
    expect(observedCalls[0].tmpBytesLen).toBeGreaterThan(1000);
    // Temp file and parent temp directory MUST be deleted in finally
    expect(existsSync(observedCalls[0].tmpPath)).toBe(false);
    expect(existsSync(path.dirname(observedCalls[0].tmpPath))).toBe(false);

    // 3. Outbox copy recorded (with verify_code: null in JSON) and downloadable as strict EPUB
    const outboxRes = await handleRequest(
      new Request(
        `https://relay.example.org/api/mock/outbox?subscriber_id=${encodeURIComponent(String(subBody.subscriber_id))}`
      ),
      env
    );
    expect(outboxRes.status).toBe(200);
    const outbox = (await outboxRes.json()) as {
      ok: boolean;
      deliveries: Array<{ id: string; verify_code: string | null; epub_bytes: number }>;
    };
    expect(outbox.deliveries).toHaveLength(1);
    expect(outbox.deliveries[0].verify_code).toBeNull();
    expect(outbox.deliveries[0].epub_bytes).toBe(observedCalls[0].tmpBytesLen);

    // 4. Temp file is ALSO cleaned up when gmail CLI errors out
    let failedTmpPath = "";
    const failingMailer = createGmailCliMailer({
      execFileImpl: async (_file, args) => {
        failedTmpPath = args[args.indexOf("--file") + 1];
        expect(existsSync(failedTmpPath)).toBe(true);
        throw new Error("simulated gmail auth failure");
      },
    });
    const failRes = await failingMailer({
      subscriberId: "s1",
      toEmail: "reader1@kindle.com",
      subject: "Test",
      textBody: "Body",
      filename: "test.epub",
      epubBytes: new Uint8Array([1, 2, 3]),
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toContain("simulated gmail auth failure");
    expect(existsSync(failedTmpPath)).toBe(false);
    expect(existsSync(path.dirname(failedTmpPath))).toBe(false);
  });

  it("preserves CORS headers when DAILY_POOL_URL fails or Open-Meteo errors out", async () => {
    const failingPoolFetch = vi.fn(async () => new Response("Service Unavailable", { status: 503 }));
    const { env } = makeTestEnv({
      POOL_FETCHER: undefined,
      FETCH_IMPL: failingPoolFetch as unknown as typeof fetch,
      ENABLE_WEATHER: "true",
      WEATHER_FETCHER: async () => null,
    });

    const subRes = await handleRequest(
      new Request("https://relay.example.org/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:4173" },
        body: JSON.stringify({
          kindle_email: "reader2@kindle.com",
          timezone: "UTC",
          delivery_hour: 7,
          blueprint: makeSampleBlueprint(),
        }),
      }),
      env
    );
    expect(subRes.status).toBe(200);
    expect(subRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const subBody = (await subRes.json()) as {
      ok: boolean;
      test_sent: boolean;
      subscriber_id: string;
      manage_token: string;
    };
    expect(subBody.ok).toBe(true);
    expect(subBody.test_sent).toBe(false);

    // send-now returns 502 WITH CORS headers when upstream pool returns 503
    const sendRes = await handleRequest(
      new Request("https://relay.example.org/api/send-now", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:4173" },
        body: JSON.stringify({
          subscriber_id: subBody.subscriber_id,
          manage_token: subBody.manage_token,
        }),
      }),
      env
    );
    expect(sendRes.status).toBe(502);
    expect(sendRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const errBody = (await sendRes.json()) as { ok: boolean; error: string };
    expect(errBody.ok).toBe(false);
    expect(errBody.error).toContain("HTTP 503");
  });
});

describe("Hourly timezone cron & same-day deduplication", () => {
  it("dispatches due verified subscribers across timezones with single pool fetch and deduplicates same local day", async () => {
    const { env, poolFetcher } = makeTestEnv();
    const store = new D1RelayStore(env.DB);
    const bpJson = JSON.stringify(makeSampleBlueprint());
    const nowIso = "2026-12-26T00:00:00Z";

    // Sub A: America/Los_Angeles (UTC-8 in Dec) -> delivery_hour 7 === 15:00 UTC
    await store.createSubscriber({
      id: "sub-la",
      kindle_email: "reader1@kindle.com",
      owner_email: null,
      timezone: "America/Los_Angeles",
      delivery_hour: 7,
      blueprint_json: bpJson,
      verified: 1,
      verify_code: "111111",
      verify_attempts: 0,
      manage_token: "tok-a",
      unsubscribe_token: "unsub-a",
      last_sent_date: null,
      last_sent_at: null,
      send_count: 0,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
      verified_at: nowIso,
    });

    // Sub B: Europe/London (UTC+0 in Dec) -> delivery_hour 15 === 15:00 UTC
    await store.createSubscriber({
      id: "sub-lon",
      kindle_email: "reader2@kindle.com",
      owner_email: null,
      timezone: "Europe/London",
      delivery_hour: 15,
      blueprint_json: bpJson,
      verified: 1,
      verify_code: "222222",
      verify_attempts: 0,
      manage_token: "tok-b",
      unsubscribe_token: "unsub-b",
      last_sent_date: null,
      last_sent_at: null,
      send_count: 0,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
      verified_at: nowIso,
    });

    // Sub C: Unverified at matching hour (MUST NOT be sent)
    await store.createSubscriber({
      id: "sub-unverified",
      kindle_email: "alex-gazette@kindle.com",
      owner_email: null,
      timezone: "America/Los_Angeles",
      delivery_hour: 7,
      blueprint_json: bpJson,
      verified: 0,
      verify_code: "333333",
      verify_attempts: 0,
      manage_token: "tok-c",
      unsubscribe_token: "unsub-c",
      last_sent_date: null,
      last_sent_at: null,
      send_count: 0,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
      verified_at: null,
    });

    // Sanity check timezone helper
    expect(getLocalDateAndHour(new Date("2026-12-26T15:00:00Z"), "America/Los_Angeles")).toEqual({
      localDate: "2026-12-26",
      localHour: 7,
    });

    // 1. Run at 15:00 UTC -> both sub-la and sub-lon due, pool fetched ONCE
    const run1 = await runScheduledDispatch(env, new Date("2026-12-26T15:00:00Z"));
    expect(run1).toEqual({ checked: 2, due: 2, sent: 2, failed: 0, skipped: 0 });
    expect(poolFetcher).toHaveBeenCalledTimes(1);

    const subLaAfter1 = await store.getSubscriberById("sub-la");
    expect(subLaAfter1!.last_sent_date).toBe("2026-12-26");
    expect(subLaAfter1!.send_count).toBe(1);

    // 2. Re-run 30 minutes later (same local hour & date) -> deduplicated, 0 sends, 0 pool fetches
    const run2 = await runScheduledDispatch(env, new Date("2026-12-26T15:30:00Z"));
    expect(run2).toEqual({ checked: 2, due: 0, sent: 0, failed: 0, skipped: 2 });
    expect(poolFetcher).toHaveBeenCalledTimes(1);

    // 3. Run via Worker scheduled() wrapper next day at 15:00 UTC -> sends again!
    const waitPromises: Promise<unknown>[] = [];
    await worker.scheduled(
      { scheduledTime: Date.parse("2026-12-27T15:00:00Z"), cron: "0 * * * *" },
      env,
      { waitUntil: (p) => waitPromises.push(p) }
    );
    await Promise.all(waitPromises);
    expect(poolFetcher).toHaveBeenCalledTimes(2);
    const subLaAfter3 = await store.getSubscriberById("sub-la");
    expect(subLaAfter3!.last_sent_date).toBe("2026-12-27");
    expect(subLaAfter3!.send_count).toBe(2);
  });
});
