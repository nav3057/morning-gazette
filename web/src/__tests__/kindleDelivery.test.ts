import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { compileEditionFromPool } from "../engine/pipeline";
import { buildEpubUint8Array } from "../outputs/epubExport";
import {
  buildStoredZipBytes,
  generateKindleAppsScript,
  validateKindleEmail,
} from "../outputs/kindleAppsScript";
import {
  fetchRelayHealth,
  fetchRelayMockOutbox,
  formatRelayProviderLabel,
  getRelayMockDownloadUrl,
  isLocalhostRelayUrl,
  normalizeRelayUrl,
  sendNowKindleRelay,
  subscribeKindleRelay,
  unsubscribeKindleRelay,
  updateBlueprintKindleRelay,
  validateOwnerEmail,
  verifyKindleRelay,
} from "../outputs/KindleDeliveryModal";
import {
  loadSavedKindlePrefs,
  loadSavedRelaySubscription,
  loadSavedRelayUrl,
  saveKindlePrefs,
  saveRelaySubscription,
  saveRelayUrl,
} from "../outputs/kindleRelayClient";
import {
  createDefaultBlueprint,
  type DailyPool,
  type Edition,
  type PoolItem,
  type PoolPodcastItem,
} from "../schema/blueprint";
import { clearAllState, exportAllState } from "../storage/db";

function makePoolItem(idx: number, overrides: Partial<PoolItem> = {}): PoolItem {
  return {
    id: `item_${idx}`,
    title: `Chip Process Development ${idx} Advances Foundry Yield`,
    source: `Pub${idx}`,
    url: `https://example.org/news/${idx}`,
    domain: "semiconductors",
    topic_key: "semiconductor_work",
    tier: "tier_2_trade",
    full_text_allowed: true,
    content_type: "article",
    lang: "en",
    published_at: "2026-12-26T08:00:00Z",
    snippet: "Wafer metrology update showing measurable yield gains on pilot lines.",
    ...overrides,
  };
}

function makePoolPodcast(overrides: Partial<PoolPodcastItem> = {}): PoolPodcastItem {
  return {
    id: "pod_1",
    podcast_id: "semiconductor_insider",
    podcast_name: "Silicon Deep Dive",
    title: "High-NA EUV Pellicle Physics & Yield Economics",
    url: "https://example.org/podcasts/euv-pellicles",
    domains: ["semiconductors"],
    tier: "tier_1_primary",
    published_at: "2026-12-26T07:00:00Z",
    transcript_source: "youtube_captions",
    transcript_excerpt: "Raw transcript excerpt before pre-enrichment takeaways.",
    youtube_video_id: "abc123XYZ",
    guest: "Dr. Lin",
    ...overrides,
  };
}

describe("Send-to-Kindle Experience: Apps Script EPUB 3, ai_brief Pipeline & Cloud Relay Helpers", () => {
  beforeEach(async () => {
    await clearAllState();
  });

  it("buildStoredZipBytes writes uncompressed mimetype at offset 30 and produces valid PKZIP readable by JSZip", async () => {
    const bytes = buildStoredZipBytes([
      { name: "mimetype", data: "application/epub+zip" },
      { name: "OEBPS/hello.txt", data: "Morning Gazette — Café & Lithography 2026" },
    ]);

    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
    // Compression method at offset 8..9 must be 0 (STORE)
    expect(bytes[8]).toBe(0);
    expect(bytes[9]).toBe(0);
    // Extra field length at offset 28..29 must be 0
    expect(bytes[28]).toBe(0);
    expect(bytes[29]).toBe(0);

    expect(new TextDecoder().decode(bytes.slice(30, 38))).toBe("mimetype");
    expect(new TextDecoder().decode(bytes.slice(38, 58))).toBe("application/epub+zip");

    const zip = await JSZip.loadAsync(bytes);
    expect(await zip.file("mimetype")!.async("string")).toBe("application/epub+zip");
    expect(await zip.file("OEBPS/hello.txt")!.async("string")).toBe(
      "Morning Gazette — Café & Lithography 2026"
    );
  });

  it("generateKindleAppsScript outputs valid JS whose embedded EPUB generator passes strict EPUB 3 & XML invariants", async () => {
    const bp = createDefaultBlueprint();
    bp.profile.name = "Alex";
    bp.sections = [
      {
        slug: "semiconductors",
        title: "Chips & Hardware",
        source_domains: ["semiconductors"],
        stories: 5,
        emphasis: "more",
        include_podcasts: true,
        outside_bubble_slot: true,
        expires_at: null,
      },
    ];

    const scriptAlex = generateKindleAppsScript(bp, {
      kindleEmail: "alex-gazette@kindle.com",
      deliveryHour: 6,
      timezone: "America/Los_Angeles",
    });

    // Verify key Apps Script entrypoints exist
    expect(scriptAlex).toContain("function sendTodaysGazetteNow()");
    expect(scriptAlex).toContain("function setupDailyTrigger()");
    expect(scriptAlex).toContain("function removeDailyTrigger()");
    expect(scriptAlex).toContain('var KINDLE_EMAIL = "alex-gazette@kindle.com";');
    expect(scriptAlex).toContain("var DELIVERY_HOUR = 6;");

    const mockPool: DailyPool = {
      schema_version: "1.0",
      generated_at: "2026-12-26T09:00:00Z",
      date: "2026-12-26",
      domains: {
        semiconductors: { label: "Semiconductors", topic_keys: ["semiconductor_work"] },
      },
      items: [
        makePoolItem(1, {
          source: "SemiEngineering",
          tier: "tier_1_primary",
          title: "Atomic\u0007 Layer Etch Hits Sub-Nanometer\u000b Uniformity & Precision",
          ai_brief: {
            headline: "Sub-Nanometer ALE Hits Production Uniformity",
            hook: "New plasma pulsing slashes gate-all-around defectivity by 34%.",
            paragraphs: [
              "Foundry teams validated cyclic atomic layer etch across 300mm wafers with sub-angstrom repeatability.",
              "Tooling vendors expect rapid adoption across 2nm backside power rails next year.",
            ],
            why_it_matters: "Raises usable wafer yield at leading-edge gate-all-around nodes.",
          },
        }),
        makePoolItem(2, {
          source: "WSJ",
          tier: "tier_1_primary",
          full_text_allowed: false,
          title: "Paywalled Foundry Expansion Plan",
          snippet: "Verified short paywalled wire teaser sentence.",
          ai_brief: {
            headline: "FORBIDDEN WIRE AI HEADLINE",
            hook: "FORBIDDEN WIRE AI HOOK",
            paragraphs: ["FORBIDDEN WIRE AI PARAGRAPH SHOULD NEVER APPEAR"],
            why_it_matters: "FORBIDDEN WIRE AI WHY",
          },
        }),
        makePoolItem(3, {
          source: "SamePub",
          title: "SamePub Wafer Tooling Report Alpha",
          url: "javascript:alert(1)",
        }),
        makePoolItem(4, {
          source: "SamePub",
          title: "SamePub Wafer Tooling Report Beta",
        }),
        makePoolItem(5, {
          source: "SamePub",
          title: "SamePub Wafer Tooling Report Gamma Should Be Capped",
        }),
        makePoolItem(6, {
          source: "Quanta Magazine",
          tier: "tier_1_primary",
          title: "Topological Photonics Guides Light Around Sharp Corners",
        }),
      ],
      podcasts: [
        makePoolPodcast({
          ai_takeaways: {
            guest: "Dr. Mei Lin",
            credibility: "Principal lithography physicist with 20 years in EUV optics",
            takeaways: [
              "Carbon-nanotube pellicles pass 600W source durability tests.",
              "Mask defect inspection remains the primary cost bottleneck.",
            ],
            verbatim_quote: "High-NA is no longer an optics problem; it is a metrology problem.",
          },
        }),
      ],
      stats: {
        feed_count: 4,
        ok_feeds: 4,
        failed_feeds: 0,
        item_count: 6,
        podcast_count: 1,
        domain_count: 1,
        ai_enriched_items: 1,
        ai_enriched_podcasts: 1,
      },
    };

    // Execute generated Code.gs directly inside a sandboxed Function scope (verifies valid JS syntax!)
    const runnerAlex = new Function(
      "pool",
      "weather",
      `${scriptAlex}\nreturn buildKindleEpubFromPool_(pool, weather);`
    );
    const builtAlex = runnerAlex(mockPool, [
      { location: "San Jose, CA", unit_symbol: "F", current_temp: 64, high: 69, low: 48, condition: "Clear Skies" },
    ]) as { edition: { sections: Array<{ articles: Array<{ source: string }> }> }; bytes: Uint8Array; filename: string };

    expect(builtAlex.filename).toBe("morning-gazette-2026-12-26.epub");
    const bytes = builtAlex.bytes;
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[8]).toBe(0); // STORE uncompressed
    expect(bytes[28]).toBe(0); // zero extra field
    expect(new TextDecoder().decode(bytes.slice(30, 38))).toBe("mimetype");
    expect(new TextDecoder().decode(bytes.slice(38, 58))).toBe("application/epub+zip");

    // Verify publisher cap <= 2 in compiled Apps Script edition
    const samePubCount = builtAlex.edition.sections[0].articles.filter(
      (a) => a.source === "SamePub"
    ).length;
    expect(samePubCount).toBeLessThanOrEqual(2);

    const zipAlex = await JSZip.loadAsync(bytes);
    expect(await zipAlex.file("mimetype")!.async("string")).toBe("application/epub+zip");
    expect(zipAlex.file("META-INF/container.xml")).not.toBeNull();
    expect(zipAlex.file("OEBPS/content.opf")).not.toBeNull();
    expect(zipAlex.file("OEBPS/nav.xhtml")).not.toBeNull();
    expect(zipAlex.file("OEBPS/toc.ncx")).not.toBeNull();

    // Check strict XML well-formedness across ALL XML/XHTML files in the EPUB
    const xmlFiles = Object.keys(zipAlex.files).filter((f) =>
      /\.(xhtml|xml|opf|ncx)$/i.test(f)
    );
    expect(xmlFiles.length).toBeGreaterThanOrEqual(6);
    for (const fileName of xmlFiles) {
      const content = await zipAlex.file(fileName)!.async("string");
      expect(content).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f]/);
      expect(content).not.toMatch(/&(middot|nbsp|mdash|ndash|larr|rarr|ldquo|rdquo|deg|bull);/);
      expect(content.toLowerCase()).not.toContain("javascript:");
    }

    const opfAlex = await zipAlex.file("OEBPS/content.opf")!.async("string");
    expect(opfAlex).toContain('xml:lang="en"');
    expect(opfAlex).toContain("urn:uuid:morning-gazette-2026-12-26-alex");

    const secHtml = await zipAlex.file("OEBPS/sec_semiconductors.xhtml")!.async("string");
    expect(secHtml).toContain('xml:lang="en"');
    expect(secHtml).toContain("Outside Your Bubble");
    expect(secHtml).toContain("Why selected:");
    // Open-access ai_brief must be rendered
    expect(secHtml).toContain("Sub-Nanometer ALE Hits Production Uniformity");
    expect(secHtml).toContain("Why it matters: Raises usable wafer yield");
    // Paywalled wire-only ai_brief must NEVER be rendered
    expect(secHtml).not.toContain("FORBIDDEN WIRE AI");
    // Podcast ai_takeaways must be rendered
    expect(secHtml).toContain("Carbon-nanotube pellicles pass 600W source durability tests.");

    // Verify distinct per-reader dc:identifier AND strict XML escaping of special chars in dc:title
    const bpMorgan = structuredClone(bp);
    bpMorgan.profile.name = "Morgan & Lab <R&D>\u0007";
    const scriptMorgan = generateKindleAppsScript(bpMorgan, {
      kindleEmail: "reader1@kindle.com",
      deliveryHour: 7,
      timezone: "America/New_York",
    });
    const runnerMorgan = new Function(
      "pool",
      "weather",
      `${scriptMorgan}\nreturn buildKindleEpubFromPool_(pool, weather);`
    );
    const builtMorgan = runnerMorgan(mockPool, []) as { bytes: Uint8Array };
    const zipMorgan = await JSZip.loadAsync(builtMorgan.bytes);
    const opfMorgan = await zipMorgan.file("OEBPS/content.opf")!.async("string");
    expect(opfMorgan).toContain("urn:uuid:morning-gazette-2026-12-26-morgan-lab-r-d");
    expect(opfMorgan).toContain(
      "<dc:title>The Morning Gazette &#8212; Morgan &amp; Lab &lt;R&amp;D&gt; (2026-12-26)</dc:title>"
    );
    expect(opfMorgan).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f]/);
    expect(opfMorgan).not.toEqual(opfAlex);
  });

  it("pipeline.ts consumes ai_brief on open-access items, populates podcast ai_takeaways, and NEVER uses ai_brief on paywalled wire-only items", async () => {
    const bp = createDefaultBlueprint();
    bp.sections = [
      {
        slug: "semiconductors",
        title: "Chips & Hardware",
        source_domains: ["semiconductors"],
        stories: 5,
        include_podcasts: true,
        outside_bubble_slot: true,
        expires_at: null,
      },
    ];

    const pool: DailyPool = {
      schema_version: "1.0",
      generated_at: "2026-12-26T09:00:00Z",
      date: "2026-12-26",
      domains: {
        semiconductors: { label: "Semiconductors", topic_keys: ["semiconductor_work"] },
      },
      items: [
        makePoolItem(1, {
          source: "Ars Technica",
          tier: "tier_1_primary",
          full_text_allowed: true,
          title: "Open Access Lithography Breakthrough",
          snippet: "Raw RSS snippet text.",
          ai_brief: {
            headline: "Laser Plasma EUV Cuts Fab Power 22%",
            hook: "New solid-state drive laser boosts wafer throughput per megawatt.",
            paragraphs: [
              "Researchers demonstrated a solid-state pump replacing legacy CO2 lasers inside EUV scanners.",
              "Early fab simulations point to significant facility cooling savings at 2nm.",
            ],
            why_it_matters: "Electricity availability is now the top constraint for new fab buildouts.",
          },
        }),
        makePoolItem(2, {
          source: "Financial Times",
          tier: "tier_1_primary",
          full_text_allowed: false,
          corroborating_sources: [],
          title: "Paywalled Fab Deal Negotiations",
          snippet: "Short verified paywalled wire teaser sentence.",
          ai_brief: {
            headline: "SHOULD NOT BE USED ON WIRE ONLY",
            hook: "SHOULD NOT BE USED HOOK",
            paragraphs: ["SHOULD NOT BE USED PARAGRAPH"],
            why_it_matters: "SHOULD NOT BE USED WHY",
          },
        }),
        makePoolItem(3, {
          source: "IEEE Spectrum",
          tier: "tier_1_primary",
          full_text_allowed: true,
          title: "Backside Power Delivery Enters Pilot Risk Production",
        }),
      ],
      podcasts: [
        makePoolPodcast({
          ai_takeaways: {
            guest: "Dr. Lin",
            credibility: "Lead process integration fellow at major foundry",
            takeaways: [
              "Backside power rails reduce IR drop by over 30%.",
              "Thermal dissipation becomes tighter under stacked logic tiers.",
            ],
            verbatim_quote: "Power delivery now dictates transistor layout more than lithography.",
          },
        }),
      ],
      stats: {
        feed_count: 3,
        ok_feeds: 3,
        failed_feeds: 0,
        item_count: 3,
        podcast_count: 1,
        domain_count: 1,
        ai_enriched_items: 1,
        ai_enriched_podcasts: 1,
      },
    };

    const edition = await compileEditionFromPool(pool, bp, {
      fetchWeather: false,
      nowMs: Date.parse("2026-12-26T10:00:00Z"),
    });
    const arts = edition.sections[0].articles;

    const openArt = arts.find((a) => a.source === "Ars Technica");
    expect(openArt).toBeDefined();
    expect(openArt!.is_wire_only).toBe(false);
    expect(openArt!.box_headline).toBe("Laser Plasma EUV Cuts Fab Power 22%");
    expect(openArt!.short_hook).toContain("New solid-state drive laser");
    expect(openArt!.summary_paragraphs).toHaveLength(3);
    expect(openArt!.summary_paragraphs[0]).toContain("solid-state pump");
    expect(openArt!.summary_paragraphs[2]).toBe(
      "Why it matters: Electricity availability is now the top constraint for new fab buildouts."
    );

    const wireArt = arts.find((a) => a.source === "Financial Times");
    expect(wireArt).toBeDefined();
    expect(wireArt!.is_wire_only).toBe(true);
    expect(wireArt!.box_headline).not.toContain("SHOULD NOT BE USED");
    expect(wireArt!.short_hook).not.toContain("SHOULD NOT BE USED");
    expect(wireArt!.summary_paragraphs).toHaveLength(1);
    expect(wireArt!.summary_paragraphs[0]).toBe("Short verified paywalled wire teaser sentence.");
    expect(wireArt!.summary_paragraphs.join(" ")).not.toContain("SHOULD NOT BE USED");

    const podArt = arts.find((a) => a.content_type === "podcast_brief");
    expect(podArt).toBeDefined();
    expect(podArt!.podcast_brief).not.toBeNull();
    expect(podArt!.podcast_brief!.guest).toBe("Dr. Lin");
    expect(podArt!.podcast_brief!.credibility).toContain("Lead process integration fellow");
    expect(podArt!.podcast_brief!.takeaways).toHaveLength(2);
    expect(podArt!.podcast_brief!.verbatim_quote).toContain("Power delivery now dictates");
  });

  it("validates @kindle.com emails, owner emails, and relay URLs strictly", () => {
    expect(validateKindleEmail("alex-gazette@kindle.com").valid).toBe(true);
    expect(validateKindleEmail("  READER1@KINDLE.COM ").normalized).toBe("reader1@kindle.com");
    expect(validateKindleEmail(["reader1", "free.kindle.com"].join("@")).valid).toBe(true);
    expect(validateKindleEmail(["reader2", "kindle.co.uk"].join("@")).valid).toBe(true);

    expect(validateKindleEmail("").valid).toBe(false);
    expect(validateKindleEmail("alex@gmail.com").valid).toBe(false);
    expect(validateKindleEmail("alice@example.com").valid).toBe(false);
    expect(validateKindleEmail("alex-gazette@kindle.com\r\nBcc:leak@example.com").valid).toBe(false);

    expect(validateOwnerEmail("").valid).toBe(true);
    expect(validateOwnerEmail("reader@example.com").valid).toBe(true);
    expect(validateOwnerEmail("not-an-email").valid).toBe(false);

    expect(normalizeRelayUrl("http://localhost:8787/").url).toBe("http://localhost:8787");
    expect(normalizeRelayUrl("http://127.0.0.1:8787").valid).toBe(true);
    expect(normalizeRelayUrl("https://gazette-relay.example.workers.dev/").url).toBe(
      "https://gazette-relay.example.workers.dev"
    );
    expect(normalizeRelayUrl("http://remote-insecure.example.com").valid).toBe(false);
    expect(normalizeRelayUrl("javascript:alert(1)").valid).toBe(false);
  });

  it("exercises full Cloud Relay REST API helpers & persists relay settings safely in IndexedDB", async () => {
    const bp = createDefaultBlueprint();
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });

      if (url.endsWith("/api/health") && method === "GET") {
        return new Response(
          JSON.stringify({
            ok: true,
            provider: "mock",
            sender_email: "noreply@example.com",
            pool_url: "https://nav3057.github.io/morning-gazette/daily_pool.json",
            mock_mode: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/api/subscribe") && method === "POST") {
        return new Response(
          JSON.stringify({
            ok: true,
            subscriber_id: "sub_001",
            manage_token: "tok_secret_local",
            sender_email: "noreply@example.com",
            status: "pending_verification",
            test_sent: true,
            mock_verify_code: "482910",
            delivery_note: "Test edition queued in mock outbox.",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/api/verify") && method === "POST") {
        return new Response(
          JSON.stringify({
            ok: true,
            status: "verified",
            next_delivery_note: "Next delivery tomorrow at 06:00 AM.",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/api/send-now") && method === "POST") {
        return new Response(
          JSON.stringify({
            ok: true,
            sent_at: "2026-12-26T12:00:00Z",
            edition_date: "2026-12-26",
            article_count: 18,
            epub_bytes: 42800,
            provider: "mock",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/api/update-blueprint") && method === "POST") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/mock/outbox") && method === "GET") {
        return new Response(
          JSON.stringify({
            ok: true,
            deliveries: [
              {
                id: "msg_42",
                to: "alex-gazette@kindle.com",
                subject: "The Morning Gazette — Dec 26",
                sent_at: "2026-12-26T12:00:00Z",
                filename: "morning-gazette-2026-12-26.epub",
                epub_bytes: 42800,
                verify_code: "482910",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/api/subscribe") && method === "DELETE") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: false, error: "Not found" }), { status: 404 });
    });

    const relay = "http://localhost:8787";
    const health = await fetchRelayHealth(relay, mockFetch as unknown as typeof fetch);
    expect(health.ok).toBe(true);
    expect(health.mock_mode).toBe(true);
    expect(health.sender_email).toBe("noreply@example.com");

    const sub = await subscribeKindleRelay(
      relay,
      {
        kindle_email: "alex-gazette@kindle.com",
        owner_email: "reader@example.com",
        timezone: "America/Los_Angeles",
        delivery_hour: 6,
        blueprint: bp,
      },
      mockFetch as unknown as typeof fetch
    );
    expect(sub.subscriber_id).toBe("sub_001");
    expect(sub.mock_verify_code).toBe("482910");

    // Persist in IndexedDB & confirm manage_token is redacted from JSON state exports
    await saveRelayUrl(relay);
    expect(await loadSavedRelayUrl()).toBe(relay);
    await saveRelaySubscription({
      relay_url: relay,
      subscriber_id: sub.subscriber_id,
      manage_token: sub.manage_token,
      kindle_email: "alex-gazette@kindle.com",
      owner_email: "reader@example.com",
      sender_email: sub.sender_email,
      timezone: "America/Los_Angeles",
      delivery_hour: 6,
      status: sub.status,
      mock_mode: true,
      mock_verify_code: sub.mock_verify_code,
      updated_at: "2026-12-26T12:00:00Z",
    });
    const loadedSub = await loadSavedRelaySubscription();
    expect(loadedSub?.subscriber_id).toBe("sub_001");

    const exportedJson = JSON.stringify(await exportAllState());
    expect(exportedJson).not.toContain("tok_secret_local");

    const verified = await verifyKindleRelay(
      relay,
      sub.subscriber_id,
      "482910",
      mockFetch as unknown as typeof fetch
    );
    expect(verified.status).toBe("verified");

    const sent = await sendNowKindleRelay(
      relay,
      sub.subscriber_id,
      sub.manage_token,
      mockFetch as unknown as typeof fetch
    );
    expect(sent.article_count).toBe(18);
    expect(sent.epub_bytes).toBe(42800);

    const updated = await updateBlueprintKindleRelay(
      relay,
      {
        subscriber_id: sub.subscriber_id,
        manage_token: sub.manage_token,
        blueprint: bp,
        delivery_hour: 7,
        timezone: "America/New_York",
      },
      mockFetch as unknown as typeof fetch
    );
    expect(updated.ok).toBe(true);

    const outbox = await fetchRelayMockOutbox(
      relay,
      sub.subscriber_id,
      mockFetch as unknown as typeof fetch
    );
    expect(outbox).toHaveLength(1);
    expect(outbox[0].id).toBe("msg_42");
    expect(outbox[0].verify_code).toBe("482910");
    expect(outbox[0].epub_bytes).toBe(42800);
    expect(getRelayMockDownloadUrl(relay, outbox[0].id)).toBe(
      "http://localhost:8787/api/mock/download?id=msg_42"
    );

    const unsub = await unsubscribeKindleRelay(
      relay,
      sub.subscriber_id,
      sub.manage_token,
      mockFetch as unknown as typeof fetch
    );
    expect(unsub.ok).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.url.replace(relay, "")}`)).toEqual([
      "GET /api/health",
      "POST /api/subscribe",
      "POST /api/verify",
      "POST /api/send-now",
      "POST /api/update-blueprint",
      "GET /api/mock/outbox?subscriber_id=sub_001",
      "DELETE /api/subscribe",
    ]);

    // Verify gmail-cli provider labeling, localhost helper, and redacted synced prefs
    expect(formatRelayProviderLabel("gmail-cli", false)).toBe(
      "Local Gmail CLI (Live Kindle Delivery)"
    );
    expect(formatRelayProviderLabel("mock", true)).toContain("Local Mock Mode");
    expect(isLocalhostRelayUrl("http://localhost:8787")).toBe(true);
    expect(isLocalhostRelayUrl("http://127.0.0.1:8787")).toBe(true);
    expect(isLocalhostRelayUrl("https://gazette-relay.example.workers.dev")).toBe(false);

    await saveKindlePrefs({
      kindle_email: "reader1@kindle.com",
      owner_email: "reader@example.com",
      delivery_hour: 7,
      timezone: "America/New_York",
    });
    expect((await loadSavedKindlePrefs())?.kindle_email).toBe("reader1@kindle.com");
    expect(JSON.stringify(await exportAllState())).not.toContain("reader1@kindle.com");
  });

  it("executes generated Code.gs inside a strict GAS V8 simulator (no TextEncoder, signed -128..127 bytes, real Unicode + lone surrogates)", async () => {
    const bp = createDefaultBlueprint();
    bp.profile.name = "Élodie Müller";
    bp.sections = [
      {
        slug: "semiconductors",
        title: "Chips & Optics",
        source_domains: ["semiconductors"],
        stories: 4,
        include_podcasts: false,
        outside_bubble_slot: true,
        expires_at: null,
      },
      {
        slug: "empty_beat",
        title: "Quiet Beat",
        source_domains: ["nonexistent_domain_for_empty_test"],
        stories: 4,
        include_podcasts: false,
        outside_bubble_slot: true,
        expires_at: null,
      },
    ];

    const script = generateKindleAppsScript(bp, {
      kindleEmail: "reader1@kindle.com",
      deliveryHour: 6,
      timezone: "Invalid/Fallback_Zone",
    });

    const unicodePool: DailyPool = {
      schema_version: "1.0",
      generated_at: "2026-12-26T09:00:00Z",
      date: "2026-12-26",
      domains: {
        semiconductors: { label: "Semiconductors", topic_keys: ["semiconductor_work"] },
      },
      items: [
        makePoolItem(1, {
          source: "São Paulo Tech",
          tier: "tier_1_primary",
          title: "“Sub-2nm” Wafer Fab — ₹8,500 Cr & 22°C Cooling 🚀🔬\ud83d",
          snippet: "Accented café metrology report with em-dash — and rupee ₹ pricing.",
        }),
        makePoolItem(2, {
          source: "Zürich Science",
          tier: "tier_1_primary",
          title: "Müller-Lyer Optical Interference Shifts 3.5° at 4K",
          snippet: "Broadening physics signal outside daily foundry coverage.",
        }),
      ],
      podcasts: [],
      stats: {
        feed_count: 2,
        ok_feeds: 2,
        failed_feeds: 0,
        item_count: 2,
        podcast_count: 0,
        domain_count: 1,
      },
    };

    let sentBlobSigned: number[] | null = null;
    let sentMime = "";
    let sentFilename = "";
    let sentSubject = "";
    let sentTo = "";
    const triggers: Array<{ handler: string; tz?: string }> = [
      { handler: "sendTodaysGazetteNow", tz: "UTC" },
    ];
    let deletedTriggerCount = 0;

    const mockUrlFetch = {
      fetch: (url: string) => {
        if (url.includes("daily_pool.json")) {
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify(unicodePool) };
        }
        return {
          getResponseCode: () => 200,
          getContentText: () =>
            JSON.stringify({
              current: { temperature_2m: 64, weather_code: 1 },
              daily: { temperature_2m_max: [70], temperature_2m_min: [50] },
            }),
        };
      },
    };
    const mockUtilities = {
      newBlob: (signedBytes: number[], mime: string, name: string) => {
        expect(Array.isArray(signedBytes)).toBe(true);
        for (let i = 0; i < signedBytes.length; i += 1) {
          const b = signedBytes[i];
          if (!Number.isInteger(b) || b < -128 || b > 127) {
            throw new Error(`Byte ${i} out of Java signed byte range [-128,127]: ${b}`);
          }
        }
        sentBlobSigned = signedBytes;
        sentMime = mime;
        sentFilename = name;
        return { signedBytes, mime, name };
      },
    };
    const mockMailApp = {
      sendEmail: (opts: { to: string; subject: string; body: string; attachments: unknown[] }) => {
        sentTo = opts.to;
        sentSubject = opts.subject;
        expect(opts.attachments).toHaveLength(1);
      },
    };
    const mockScriptApp = {
      getProjectTriggers: () =>
        triggers.map((t) => ({ getHandlerFunction: () => t.handler, _ref: t })),
      deleteTrigger: (trig: { _ref: { handler: string } }) => {
        const idx = triggers.indexOf(trig._ref);
        if (idx >= 0) {
          triggers.splice(idx, 1);
          deletedTriggerCount += 1;
        }
      },
      newTrigger: (handler: string) => ({
        timeBased: () => ({
          everyDays: () => ({
            atHour: () => ({
              inTimezone: (tz: string) => ({
                create: () => {
                  if (tz === "Invalid/Fallback_Zone") {
                    throw new Error("Unknown timezone");
                  }
                  triggers.push({ handler, tz });
                },
              }),
              create: () => {
                triggers.push({ handler, tz: "script-default" });
              },
            }),
          }),
        }),
      }),
    };
    const mockSession = { getScriptTimeZone: () => "America/Los_Angeles" };
    const mockLogger = { log: () => {} };

    // Explicitly shadow TextEncoder & TextDecoder as undefined to emulate real GAS V8
    const gasExec = new Function(
      "TextEncoder",
      "TextDecoder",
      "UrlFetchApp",
      "Utilities",
      "MailApp",
      "ScriptApp",
      "Session",
      "Logger",
      `${script}
      sendTodaysGazetteNow();
      setupDailyTrigger();
      setupDailyTrigger();`
    );

    gasExec(
      undefined,
      undefined,
      mockUrlFetch,
      mockUtilities,
      mockMailApp,
      mockScriptApp,
      mockSession,
      mockLogger
    );

    expect(sentTo).toBe("reader1@kindle.com");
    expect(sentMime).toBe("application/epub+zip");
    expect(sentFilename).toBe("morning-gazette-2026-12-26.epub");
    // Subject must be clean ASCII for strict SMTP/Amazon gateways
    expect(/^[\x20-\x7e]+$/.test(sentSubject)).toBe(true);
    // setupDailyTrigger must be idempotent and gracefully handle timezone fallback
    expect(deletedTriggerCount).toBe(2);
    expect(triggers).toHaveLength(1);

    expect(sentBlobSigned).not.toBeNull();
    const epubBytes = new Uint8Array(sentBlobSigned!.map((b) => (b < 0 ? b + 256 : b)));
    expect(epubBytes[0]).toBe(0x50);
    expect(epubBytes[1]).toBe(0x4b);
    expect(epubBytes[8]).toBe(0);
    expect(epubBytes[28]).toBe(0);
    expect(new TextDecoder().decode(epubBytes.slice(30, 38))).toBe("mimetype");
    expect(new TextDecoder().decode(epubBytes.slice(38, 58))).toBe("application/epub+zip");

    const zip = await JSZip.loadAsync(epubBytes);
    const secHtml = await zip.file("OEBPS/sec_semiconductors.xhtml")!.async("string");
    expect(secHtml).toContain("₹8,500 Cr");
    expect(secHtml).toContain("22°C");
    expect(secHtml).toContain("🚀🔬");
    expect(secHtml).toContain("São Paulo Tech");
    expect(secHtml).toContain("Zürich Science");
    expect(secHtml).toContain("Outside Your Bubble");
    // Broken lone surrogate must have been stripped cleanly while keeping valid emoji pairs
    expect(secHtml).not.toMatch(/(?:[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff])/);
    expect(secHtml).not.toContain("\ufffd");

    // Empty section must NOT emit an empty <table class="grid-table"></table>
    const emptySecHtml = await zip.file("OEBPS/sec_empty_beat.xhtml")!.async("string");
    expect(emptySecHtml).not.toContain('<table class="grid-table"></table>');
    expect(emptySecHtml).toContain("No fresh stories matched");
  });

  it("epubExport.ts strips lone surrogates, avoids empty tables, and preserves distinct dc:identifier for non-ASCII readers", async () => {
    const baseEd: Edition = {
      schema_version: 4,
      date: "2026-12-26",
      date_display: "Saturday, December 26, 2026",
      title: "The Morning Gazette",
      motto: "Calm, Finite & Personal",
      reader_name: "山田太郎",
      edition_label: "Morning Edition",
      weather: null,
      secondary_weather: null,
      stock_quotes: [],
      editors_brief: { headline: "Wafer Breakthrough 🚀\ud83d", paragraphs: ["Clean brief."] },
      sections: [
        {
          slug: "empty_sec",
          title: "Quiet Section",
          subtitle: "None",
          hub_teaser: "Waiting",
          editorial_headline: "Quiet Day",
          editorial_paragraphs: ["No stories today."],
          kind: "news",
          stories_limit: 6,
          articles: [],
        },
      ],
      llm_enhanced: false,
    };

    const bytesA = await buildEpubUint8Array(baseEd);
    const edB = structuredClone(baseEd);
    edB.reader_name = "佐藤花子";
    const bytesB = await buildEpubUint8Array(edB);

    const [zipA, zipB] = await Promise.all([JSZip.loadAsync(bytesA), JSZip.loadAsync(bytesB)]);
    const opfA = await zipA.file("OEBPS/content.opf")!.async("string");
    const opfB = await zipB.file("OEBPS/content.opf")!.async("string");
    expect(opfA).not.toEqual(opfB);

    const frontA = await zipA.file("OEBPS/p1_front.xhtml")!.async("string");
    expect(frontA).toContain("🚀");
    expect(frontA).not.toMatch(/(?:[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff])/);
    expect(frontA).not.toContain("\ufffd");

    const emptyHtml = await zipA.file("OEBPS/sec_empty_sec.xhtml")!.async("string");
    expect(emptyHtml).not.toContain('<table class="grid-table">');
  });
});
