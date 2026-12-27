import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateGeminiAudio } from "../engine/geminiClient";
import { compileEditionFromPool, runFreshOnOpen } from "../engine/pipeline";
import { buildBlueprintFromResumeOrBio, inferBlueprintFromText } from "../onboarding/resumePdf";
import { DEMO_BLUEPRINTS } from "../personalize/demoBlueprints";
import { evaluateContextGaps } from "../onboarding/aiContextPrompt";
import { buildEpubUint8Array } from "../outputs/epubExport";
import {
  createDefaultBlueprint,
  validateBlueprint,
  type DailyPool,
  type Edition,
  type PoolItem,
  type SourcesCatalog,
} from "../schema/blueprint";

const { mockClientConfigs, mockInteractionsCreate } = vi.hoisted(() => ({
  mockClientConfigs: [] as Array<Record<string, unknown>>,
  mockInteractionsCreate: vi.fn(),
}));

vi.mock("@google/genai", () => {
  return {
    GoogleGenAI: class MockGoogleGenAI {
      interactions = { create: mockInteractionsCreate };
      constructor(cfg: Record<string, unknown>) {
        mockClientConfigs.push(cfg);
      }
    },
  };
});
import {
  clearAllState,
  exportAllState,
  getBlueprint,
  getEdition,
  getSetting,
  getTasteProfile,
  importAllState,
  saveBlueprint,
  saveEdition,
  saveTasteProfile,
  setSetting,
} from "../storage/db";

const PROJECT_ROOT = path.resolve(process.cwd(), "..");
const WEB_PUBLIC_DEMOS = path.join(process.cwd(), "public", "demos");

function makePoolItem(
  idx: number,
  overrides: Partial<PoolItem> = {}
): PoolItem {
  return {
    id: `item_${idx}_hash`,
    title: `Unique Chip Process Development ${idx} Advances Foundry Yield`,
    source: `Pub${idx}`,
    url: `https://example.org/news/${idx}`,
    domain: "semiconductors",
    topic_key: "semiconductor_work",
    tier: "tier_2_trade",
    full_text_allowed: true,
    content_type: "article",
    lang: "en",
    published_at: new Date().toISOString(),
    snippet: "Wafer processing metrology update with measurable yield gains across pilot lines.",
    ...overrides,
  };
}

describe("Browser Pipeline, IndexedDB State, EPUB 3 Export, Demos & Resume Mapper", () => {
  beforeEach(async () => {
    await clearAllState();
  });

  it("enforces <=2 publisher cap, 1 outside-bubble slot, why_selected, and wire-only paywall rule", async () => {
    const bp = createDefaultBlueprint();
    bp.sections = [
      {
        slug: "semiconductors",
        title: "Chips & Hardware",
        source_domains: ["semiconductors"],
        stories: 6,
        include_podcasts: true,
        outside_bubble_slot: true,
        expires_at: null,
      },
    ];

    const nowIso = new Date().toISOString();
    const items: PoolItem[] = [
      // 4 items from the same publisher -> must cap at <= 2
      makePoolItem(1, { source: "SamePub", title: "SamePub EUV Tooling Shipment One", published_at: nowIso }),
      makePoolItem(2, { source: "SamePub", title: "SamePub Etch Chamber Release Two", published_at: nowIso }),
      makePoolItem(3, { source: "SamePub", title: "SamePub Deposition System Three", published_at: nowIso }),
      makePoolItem(4, { source: "SamePub", title: "SamePub Inspection Tool Four", published_at: nowIso }),
      // Paywalled wire-only item
      makePoolItem(5, {
        source: "WSJ",
        tier: "tier_1_primary",
        full_text_allowed: false,
        title: "WSJ Foundry Capex Shift Faces Utility Constraints",
        snippet: "Short verified paywalled wire teaser sentence.",
        published_at: nowIso,
      }),
      // Additional distinct publishers
      makePoolItem(6, { source: "SemiEngineering", tier: "tier_2_trade", title: "Hybrid Bonding Copper Interconnect Pitch Shrinks" }),
      makePoolItem(7, { source: "IEEE Spectrum", tier: "tier_1_primary", title: "Optical Interconnects Lower Rack Power Draw" }),
      makePoolItem(8, { source: "Quanta Magazine", tier: "tier_1_primary", title: "Topological Insulators Conduct Without Loss" }),
    ];

    const pool: DailyPool = {
      schema_version: "1.0",
      generated_at: nowIso,
      date: nowIso.slice(0, 10),
      domains: { semiconductors: { label: "Semiconductors", topic_keys: ["semiconductor_work"] } },
      items,
      podcasts: [],
      stats: {
        feed_count: 5,
        ok_feeds: 5,
        failed_feeds: 0,
        item_count: items.length,
        podcast_count: 0,
        domain_count: 1,
      },
    };

    const edition = await compileEditionFromPool(pool, bp, { fetchWeather: false });
    expect(edition.sections).toHaveLength(1);
    const arts = edition.sections[0].articles;
    expect(arts).toHaveLength(6);

    const samePubCount = arts.filter((a) => a.source === "SamePub").length;
    expect(samePubCount).toBeLessThanOrEqual(2);

    const outsideCount = arts.filter((a) => a.is_outside_bubble).length;
    expect(outsideCount).toBe(1);
    expect(arts.every((a) => a.why_selected.trim().length > 0)).toBe(true);

    const wireArt = arts.find((a) => a.source === "WSJ");
    expect(wireArt).toBeDefined();
    expect(wireArt?.is_wire_only).toBe(true);
    expect(wireArt?.summary_paragraphs).toHaveLength(1);
  });

  it("round-trips 100% of state through exportAllState / importAllState", async () => {
    const bp = createDefaultBlueprint();
    await saveBlueprint(bp);
    await setSetting("theme_note", "broadsheet-pref");

    const taste = await getTasteProfile();
    taste.liked_domains.semiconductors = 2;
    taste.muted_sources = ["ClickbaitWire"];
    await saveTasteProfile(taste);

    const sampleEdition: Edition = {
      schema_version: 4,
      date: "2026-12-25",
      date_display: "Friday, December 25, 2026",
      title: "The Morning Gazette",
      motto: "Calm, Finite & Personal",
      reader_name: "Alex",
      edition_label: "Morning Edition",
      weather: null,
      secondary_weather: null,
      stock_quotes: [],
      editors_brief: { headline: "Headline", paragraphs: ["Paragraph one."] },
      sections: [],
      llm_enhanced: false,
    };
    await saveEdition(sampleEdition);

    const exported = await exportAllState();
    const rawJson = JSON.stringify(exported);

    await clearAllState();
    expect(await getBlueprint()).toBeNull();
    expect(await getEdition("2026-12-25")).toBeNull();

    const { importedCounts } = await importAllState(rawJson);
    expect(importedCounts.blueprints).toBe(1);
    expect(importedCounts.editions).toBe(1);
    expect(importedCounts.taste_profile).toBe(1);
    expect(importedCounts.settings).toBe(1);

    expect(await getBlueprint()).toEqual(bp);
    expect(await getEdition("2026-12-25")).toEqual(sampleEdition);
    expect((await getTasteProfile()).muted_sources).toEqual(["ClickbaitWire"]);
    expect(await getSetting("theme_note")).toBe("broadsheet-pref");
  });

  it("builds a valid EPUB 3 archive via JSZip with mimetype STORED first and Outside Your Bubble / Why Selected", async () => {
    const demoPath = path.join(WEB_PUBLIC_DEMOS, "semiconductor-engineer.json");
    const edition = JSON.parse(fs.readFileSync(demoPath, "utf-8")) as Edition;

    const bytes = await buildEpubUint8Array(edition);
    // EPUB local file header starts with "PK\x03\x04", and uncompressed mimetype sits at offset 30
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const firstFileName = new TextDecoder().decode(bytes.slice(30, 38));
    expect(firstFileName).toBe("mimetype");
    const firstPayload = new TextDecoder().decode(bytes.slice(38, 58));
    expect(firstPayload).toBe("application/epub+zip");

    const zip = await JSZip.loadAsync(bytes);
    expect(zip.file("mimetype")).not.toBeNull();
    expect(await zip.file("mimetype")!.async("string")).toBe("application/epub+zip");
    expect(zip.file("META-INF/container.xml")).not.toBeNull();
    expect(zip.file("OEBPS/content.opf")).not.toBeNull();
    expect(zip.file("OEBPS/nav.xhtml")).not.toBeNull();
    expect(zip.file("OEBPS/toc.ncx")).not.toBeNull();

    const secHtml = await zip.file("OEBPS/sec_semiconductors.xhtml")!.async("string");
    expect(secHtml).toContain("Outside Your Bubble");
    expect(secHtml).toContain("Why selected:");
    expect(secHtml).toContain('xml:lang="en"');

    // Kindle strict-XML parity: strip control chars, avoid HTML4 named entities, distinct reader IDs
    const edA: Edition = structuredClone(edition);
    edA.reader_name = "Alex";
    edA.editors_brief.headline = "Chip\u0007 Breakthrough\u000b";
    const edB: Edition = structuredClone(edition);
    edB.reader_name = "Morgan";

    const [zipA, zipB] = await Promise.all([
      JSZip.loadAsync(await buildEpubUint8Array(edA)),
      JSZip.loadAsync(await buildEpubUint8Array(edB)),
    ]);
    const opfA = await zipA.file("OEBPS/content.opf")!.async("string");
    const opfB = await zipB.file("OEBPS/content.opf")!.async("string");
    const frontA = await zipA.file("OEBPS/p1_front.xhtml")!.async("string");
    expect(frontA).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f]/);
    expect(frontA).not.toMatch(/&(middot|nbsp|mdash|ndash|larr|rarr|ldquo|rdquo|deg|bull);/);
    expect(opfA).toContain("morning-gazette-");
    expect(opfA).toContain("-alex");
    expect(opfB).toContain("-morgan");
    expect(opfA).not.toEqual(opfB);
  });

  it("runFreshOnOpen emits instant local interim edition before AI calls finish and keeps total calls <= 4", async () => {
    const bp = createDefaultBlueprint();
    bp.sections = [
      {
        slug: "semiconductors",
        title: "Semiconductors",
        source_domains: ["semiconductors"],
        stories: 3,
        include_podcasts: false,
        outside_bubble_slot: true,
        expires_at: null,
      },
      {
        slug: "tech_ai",
        title: "AI & Systems",
        source_domains: ["tech_ai"],
        stories: 3,
        include_podcasts: false,
        outside_bubble_slot: true,
        expires_at: null,
      },
    ];
    const nowIso = new Date().toISOString();
    const pool: DailyPool = {
      schema_version: "1.0",
      generated_at: nowIso,
      date: nowIso.slice(0, 10),
      domains: {
        semiconductors: { label: "Semiconductors", topic_keys: ["semiconductor_work"] },
        tech_ai: { label: "AI & Systems", topic_keys: ["tech_ai"] },
      },
      items: [
        makePoolItem(1, { domain: "semiconductors", source: "SemiEng" }),
        makePoolItem(2, { domain: "semiconductors", source: "EETimes", title: "Wafer Metrology Speeds Up" }),
        makePoolItem(3, { domain: "semiconductors", source: "Quanta", title: "Quantum Optics Noise Floor Drops" }),
        makePoolItem(4, { domain: "tech_ai", source: "ArsTechnica", title: "Compiler Runtime Cuts Latency" }),
        makePoolItem(5, { domain: "tech_ai", source: "IEEE", title: "Sparse Attention Reduces KV Cache" }),
        makePoolItem(6, { domain: "tech_ai", source: "Nature", title: "Ocean Acoustics Maps Deep Currents" }),
      ],
      podcasts: [],
      stats: {
        feed_count: 2,
        ok_feeds: 2,
        failed_feeds: 0,
        item_count: 6,
        podcast_count: 0,
        domain_count: 2,
      },
    };

    const callOrder: string[] = [];
    let geminiCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("daily_pool.json")) {
        return new Response(JSON.stringify(pool), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("open-meteo.com")) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        geminiCalls += 1;
        callOrder.push(`gemini_${geminiCalls}`);
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        sections: {},
                        headline: "AI Morning Brief",
                        paragraphs: ["Synthesized front brief [[semiconductors:1]]."],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    });

    vi.stubGlobal("fetch", fetchMock);
    try {
      const interimEditions: Edition[] = [];
      const res = await runFreshOnOpen(bp, {
        apiKey: "dummy-browser-key-for-pipeline-test",
        forceRebuild: true,
        onInterimEdition: (ed) => {
          callOrder.push("interim");
          interimEditions.push(ed);
        },
      });
      expect(interimEditions).toHaveLength(1);
      expect(interimEditions[0].llm_enhanced).toBe(false);
      expect(callOrder[0]).toBe("interim");
      expect(geminiCalls).toBeLessThanOrEqual(4);
      expect(res.edition.llm_enhanced).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("validates all 3 zero-key demo editions and deterministic resume/bio mapper makes zero network calls", async () => {
    const idxData = JSON.parse(fs.readFileSync(path.join(WEB_PUBLIC_DEMOS, "index.json"), "utf-8")) as {
      demos: Array<{ id: string; file: string }>;
    };
    expect(idxData.demos.length).toBeGreaterThanOrEqual(4);

    for (const [id, bp] of Object.entries(DEMO_BLUEPRINTS)) {
      const check = validateBlueprint(bp);
      expect(check.valid, `DEMO_BLUEPRINTS[${id}] failed: ${check.errors.join(", ")}`).toBe(true);
      const gaps = evaluateContextGaps(bp);
      expect(gaps.score).toBe(6);
    }

    for (const entry of idxData.demos) {
      const demoFile = path.join(WEB_PUBLIC_DEMOS, `${entry.id}.json`);
      expect(fs.existsSync(demoFile)).toBe(true);
      const ed = JSON.parse(fs.readFileSync(demoFile, "utf-8")) as Edition;
      expect(ed.schema_version).toBe(4);
      expect(ed.is_demo).toBe(true);
      expect(ed.sections.length).toBeGreaterThanOrEqual(2);
      for (const sec of ed.sections) {
        if (sec.kind === "news" && sec.articles.length >= 2) {
          expect(sec.articles.some((a) => a.is_outside_bubble)).toBe(true);
          expect(sec.articles.every((a) => Boolean(a.why_selected))).toBe(true);
        }
      }
    }

    // Resume / bio mapper without Gemini key must make ZERO fetch/network calls
    const catalogPath = path.join(PROJECT_ROOT, "web", "public", "sources_catalog.json");
    const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf-8")) as SourcesCatalog;
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    try {
      const res1 = inferBlueprintFromText(
        "Senior Semiconductor Process Engineer in San Jose working on EUV lithography and wafer etch at a foundry.",
        { catalog, readerName: "Morgan" }
      );
      expect(res1.blueprint.profile.name).toBe("Morgan");
      expect(res1.blueprint.profile.outside_bubble_locked).toBe(true);
      expect(res1.blueprint.sections.some((s) => s.source_domains.includes("semiconductors"))).toBe(true);
      expect(res1.blueprint.profile.cities.some((c) => c.name === "San Jose, CA")).toBe(true);

      const res2 = await buildBlueprintFromResumeOrBio(
        "Computational biologist focused on CRISPR protein design in Boston.",
        { catalog, refineWithGemini: false }
      );
      expect(res2.refinedByAi).toBe(false);
      expect(res2.blueprint.sections.some((s) => s.source_domains.includes("biotech_medicine"))).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects duplicate source_domains in validateBlueprint and validates sources_catalog.json shape", () => {
    const bp = createDefaultBlueprint();
    bp.sections[0].source_domains = ["tech_ai", "tech_ai"];
    const res = validateBlueprint(bp);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes("source_domains"))).toBe(true);

    const catalogPath = path.join(PROJECT_ROOT, "web", "public", "sources_catalog.json");
    const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf-8")) as SourcesCatalog;
    expect(Array.isArray(catalog.allowed_domain_ids)).toBe(true);
    expect(catalog.allowed_domain_ids!.length).toBeGreaterThanOrEqual(25);
    const firstDomId = catalog.allowed_domain_ids![0];
    const domEntry = catalog.domains[firstDomId];
    expect(domEntry).toBeDefined();
    expect(domEntry.label.length).toBeGreaterThan(0);
    expect(Array.isArray(domEntry.sources)).toBe(true);
    expect(domEntry.sources!.length).toBeGreaterThan(0);
  });

  it("synthesizes browser TTS audio with audio/wav response_format, user_input speech_metadata, and decodes output_audio", async () => {
    mockClientConfigs.length = 0;
    mockInteractionsCreate.mockReset();

    const fakeWav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]); // "RIFF$..."
    const b64 = Buffer.from(fakeWav).toString("base64");
    mockInteractionsCreate.mockResolvedValueOnce({
      output_audio: { data: b64, mime_type: "audio/wav" },
    });

    const result = await generateGeminiAudio(
      "dummy-browser-key",
      [
        { speaker: "Anchor", style: "crisp host", text: "Good morning from the studio." },
        { speaker: "Analyst", style: "deep specialist", text: "Here is today's lithography brief." },
      ],
      { voice: "Kore", cohostVoice: "Puck", multiSpeaker: true }
    );

    expect(mockClientConfigs[0]).toEqual({ apiKey: "dummy-browser-key", apiVersion: "v1beta" });
    expect(mockInteractionsCreate).toHaveBeenCalledTimes(1);
    const reqArg = mockInteractionsCreate.mock.calls[0][0] as {
      response_format: { type: string; mime_type: string };
      input: Array<{
        type: string;
        content: Array<{
          type: string;
          text: string;
          annotations: Array<{ type: string; style: string; speaker?: string }>;
        }>;
      }>;
      generation_config: { speech_config: { speakers: Array<{ speaker: string; voice: string }> } };
    };
    expect(reqArg.response_format).toEqual({ type: "audio", mime_type: "audio/wav" });
    expect(reqArg.input[0].type).toBe("user_input");
    expect(reqArg.input[0].content).toHaveLength(2);
    expect(reqArg.input[0].content[0].annotations[0]).toEqual({
      type: "speech_metadata",
      style: "crisp host",
      speaker: "Anchor",
    });
    expect(reqArg.input[0].content[1].annotations[0]).toEqual({
      type: "speech_metadata",
      style: "deep specialist",
      speaker: "Analyst",
    });
    expect(reqArg.generation_config.speech_config.speakers).toEqual([
      { speaker: "Anchor", voice: "Kore" },
      { speaker: "Analyst", voice: "Puck" },
    ]);
    expect(result.mimeType).toBe("audio/wav");
    expect(Array.from(result.audioBytes)).toEqual(Array.from(fakeWav));
  });
});
