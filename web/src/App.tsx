import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createDefaultBlueprint,
  hasPrototypePollutionKeys,
  type AudioStyle,
  type Blueprint,
  type BuildProgressEvent,
  type Edition,
  type EditionArticle,
  type EditionSection,
  type EditorialMood,
  type EditorialTone,
  type InferredSuggestion,
  type PoliticsBusinessBias,
  type SectionEmphasis,
  type SourcesCatalog,
  type TasteProfile,
  type ThemeMode,
} from "./schema/blueprint";
import {
  clearAllState,
  clearEditionCacheOnly,
  createEmptyTasteProfile,
  exportAllState,
  getBlueprint,
  getSetting,
  getTasteProfile,
  hardResetBrowserApp,
  importAllState,
  listEditions,
  listSnapshots,
  popSnapshot,
  pushSnapshot,
  saveBlueprint,
  setSetting,
  type BlueprintSnapshot,
} from "./storage/db";
import {
  buildBlueprintFromResumeOrBio,
  extractTextFromPdfFile,
  finalizeBlueprint,
  summarizePdfTextForIntake,
} from "./onboarding/resumePdf";
import { parseAiContextResponse } from "./onboarding/aiContextPrompt";
import { FirstRunLanding } from "./onboarding/FirstRunLanding";
import { QuickPersonalizeSheet } from "./onboarding/QuickPersonalizeSheet";
import {
  MAX_SAMPLE_SHUFFLES,
  SampleLandingOverlay,
} from "./onboarding/SampleLandingOverlay";
import { PersonalPaperBuilder } from "./onboarding/PersonalPaperBuilder";
import {
  EditorialPressroomOverlay,
  type PressroomInputChannels,
} from "./onboarding/EditorialPressroomOverlay";
import {
  fuseBlueprintsCumulatively,
  type FusedSignalSummary,
} from "./onboarding/dossierFusion";
import {
  analyzeHistoryFile,
  analyzeHistoryItems,
  decodeHistoryProfileFromHash,
  parseHistoryText,
  type HistoryAnalysisResult,
} from "./onboarding/historyImport";
import { clearLiveSignalsPrefetchCache, runFreshOnOpen } from "./engine/pipeline";
import {
  clearHouseTrialBuild,
  clearStoredApiKey,
  getProviderDisplayName,
  readStoredApiKey,
  readStoredVerifiedMeta,
  resolveEffectiveApiKey,
  sanitizeApiKey,
  testAiApiKey,
  writeStoredApiKey,
  writeStoredVerifiedMeta,
} from "./engine/geminiClient";
import { BroadsheetView } from "./outputs/BroadsheetView";
import { AskEditorBar } from "./editor/AskEditorBar";
import { SundayCheckIn } from "./editor/SundayCheckIn";
import {
  clearReadingHistory,
  isArticleLiked,
  isArticleSkipped,
  isSourceMutedInProfile,
  markSundayCheckInSeen,
  recordArticleDwell,
  recordArticleRead,
  recordMoreLikeThis,
  recordMuteSource,
  recordSectionVisit,
  recordSkipTopic,
  setPassiveTrackingEnabled,
} from "./editor/tasteProfile";
import {
  PersonalizationStudio,
  type DemoOption,
  type StudioTab,
} from "./personalize/PersonalizationStudio";
import { decodeBlueprintFromHash } from "./personalize/sharePreset";

// BYOK API keys are strictly user-provided and stored in browser localStorage only
// (never baked into the client bundle from build-time env vars).

const FALLBACK_DEMOS: DemoOption[] = [
  {
    id: "semiconductor-engineer",
    title: "Semiconductor Engineer",
    readerName: "Alex Laurent",
    locationTag: "Applied Materials · San Jose / Lyon",
    summary:
      "PhD process engineer at Applied Materials in San Jose, originally from Lyon, France. Tracking sub-2nm molybdenum deposition, High-NA EUV resist chemistry, HBM4 hybrid bonding, Bay Area grid power, and European industrial precision.",
    subtitle: "Applied Materials etch/deposition, HBM4 packaging, San Jose power & Lyon/European optics",
    file: "./demos/semiconductor-engineer.json",
  },
  {
    id: "biotech-researcher",
    title: "Biotech Researcher",
    readerName: "Dr. Maya Lin",
    locationTag: "Translational Biology · Boston / Basel",
    summary:
      "Translational biologist in Boston with roots in Basel, Switzerland. Tracking non-cutting epigenetic editors, closed-loop wet-lab robotics, flow electrochemistry, and cryo-EM physics.",
    subtitle: "Epigenetic editing, wet-lab robotics, bioRxiv preprints & translational chemistry",
    file: "./demos/biotech-researcher.json",
  },
  {
    id: "ai-founder",
    title: "AI Infra Founder",
    readerName: "Arjun Mehta",
    locationTag: "Seed AI Startup · San Francisco",
    summary:
      "Seed-stage AI infrastructure founder in San Francisco. Obsessed with test-time verifier loops, disaggregated prefill-decode latency, inference SaaS gross margins, and operations research.",
    subtitle: "Inference economics, open-weight models, systems infra & venture capital",
    file: "./demos/ai-founder.json",
  },
  {
    id: "fintech-pm",
    title: "Fintech Payments PM",
    readerName: "Priya Deshmukh",
    locationTag: "Payments & Treasury · NYC / Mumbai",
    summary:
      "Payments and treasury PM at a New York fintech, originally from Mumbai. Tracking real-time B2B settlement rails, UPI cross-border corridors, interchange regulation, and Fed liquidity.",
    subtitle: "Real-time settlement rails, UPI corridors, card networks & Fed liquidity",
    file: "./demos/fintech-pm.json",
  },
];

const REVIEW_EDITIONS_FILENAME_RE = /^[a-zA-Z0-9_-]+\.json$/;

interface ReviewEditionBreakdown {
  total: number | null;
  max_possible: number;
  rel: number | null;
  bio: number | null;
  fresh: number | null;
  excl: number | null;
  trust: number | null;
  ic: number | null;
}

interface ReviewEditionEntry {
  id: string;
  short_label: string;
  title: string;
  readerName: string;
  locationTag: string;
  muse_baseline: number | null;
  breakdown: ReviewEditionBreakdown;
  gatesPassed: boolean | null;
  failedGates: string[];
  blueprint?: Blueprint | null;
  edition: Edition;
}

interface ReviewEditionsBundle {
  runLabel: string;
  filename: string;
  items: ReviewEditionEntry[];
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function fmtReviewNum(val: number | null): string {
  if (val === null) return "—";
  return Number.isInteger(val) ? String(val) : val.toFixed(1);
}

function parseReviewEditionsBundle(raw: unknown): {
  runLabel: string;
  items: ReviewEditionEntry[];
} | null {
  if (!raw || typeof raw !== "object" || hasPrototypePollutionKeys(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const runLabel =
    typeof obj.run_label === "string" && obj.run_label.trim()
      ? obj.run_label.trim().slice(0, 60)
      : "eval";

  let rawEntries: Array<[string, unknown]> = [];
  if (Array.isArray(raw)) {
    rawEntries = raw.map((item, idx) => [`P${idx + 1}`, item]);
  } else if (Array.isArray(obj.editions)) {
    rawEntries = obj.editions.map((item, idx) => [`P${idx + 1}`, item]);
  } else if (Array.isArray(obj.personas)) {
    rawEntries = obj.personas.map((item, idx) => [`P${idx + 1}`, item]);
  } else {
    rawEntries = Object.entries(obj).filter(
      ([k, v]) =>
        k !== "run_label" &&
        k !== "schema_version" &&
        k !== "generated_at" &&
        Boolean(v && typeof v === "object")
    );
  }

  const items: ReviewEditionEntry[] = [];
  for (const [fallbackId, candidate] of rawEntries) {
    if (!candidate || typeof candidate !== "object") continue;
    const rec = candidate as Record<string, unknown>;
    const ed = rec.edition;
    if (!ed || typeof ed !== "object" || !Array.isArray((ed as Edition).sections)) {
      continue;
    }
    const scoreObj =
      (rec.scores && typeof rec.scores === "object"
        ? (rec.scores as Record<string, unknown>)
        : null) ||
      (rec.breakdown && typeof rec.breakdown === "object"
        ? (rec.breakdown as Record<string, unknown>)
        : null) ||
      {};

    const id =
      typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : fallbackId;
    const shortLabel =
      (typeof rec.short_label === "string" && rec.short_label.trim()) ||
      (typeof rec.name === "string" && rec.name.trim()) ||
      (typeof rec.title === "string" && rec.title.trim()) ||
      id;
    const title =
      (typeof rec.title === "string" && rec.title.trim()) || shortLabel;
    const readerName =
      (typeof rec.readerName === "string" && rec.readerName.trim()) ||
      (typeof rec.reader_name === "string" && rec.reader_name.trim()) ||
      (ed as Edition).reader_name ||
      shortLabel;
    const locationTag =
      typeof rec.locationTag === "string" ? rec.locationTag.trim() : "";
    const museBaseline = toFiniteNumber(rec.muse_baseline);

    const rel = toFiniteNumber(scoreObj.rel ?? scoreObj.relevance);
    const bio = toFiniteNumber(scoreObj.bio ?? scoreObj.bio_coverage);
    const fresh = toFiniteNumber(scoreObj.fresh ?? scoreObj.freshness);
    const excl = toFiniteNumber(scoreObj.excl ?? scoreObj.exclusions_language_city);
    const trust = toFiniteNumber(scoreObj.trust);
    const ic = toFiniteNumber(scoreObj.ic);
    const total = toFiniteNumber(scoreObj.total ?? rec.score);
    const maxPossible = toFiniteNumber(scoreObj.max_possible) ?? 100;

    let gatesPassed: boolean | null = null;
    const failedGates: string[] = [];
    if (rec.gates && typeof rec.gates === "object") {
      const g = rec.gates as Record<string, unknown>;
      if (typeof g.passed === "boolean") {
        gatesPassed = g.passed;
      } else if (typeof g.all_passed === "boolean") {
        gatesPassed = g.all_passed;
      }
      if (Array.isArray(g.failed)) {
        for (const f of g.failed) {
          if (typeof f === "string" && f.trim()) failedGates.push(f.trim());
        }
      } else if (Array.isArray(g.failed_gates)) {
        for (const f of g.failed_gates) {
          if (typeof f === "string" && f.trim()) failedGates.push(f.trim());
        }
      }
      if (gatesPassed === null && failedGates.length === 0) {
        const flags = Object.entries(g).filter(([, v]) => typeof v === "boolean");
        if (flags.length > 0) {
          const bad = flags.filter(([k, v]) =>
            k.includes("fail") || k.includes("trip") || k.includes("leak") ? v === true : v === false
          );
          gatesPassed = bad.length === 0;
        }
      }
    }

    const bp =
      rec.blueprint && typeof rec.blueprint === "object"
        ? (rec.blueprint as Blueprint)
        : null;

    items.push({
      id,
      short_label: shortLabel,
      title,
      readerName,
      locationTag,
      muse_baseline: museBaseline,
      breakdown: {
        total,
        max_possible: maxPossible,
        rel,
        bio,
        fresh,
        excl,
        trust,
        ic,
      },
      gatesPassed,
      failedGates,
      blueprint: bp,
      edition: ed as Edition,
    });
  }

  return items.length > 0 ? { runLabel, items } : null;
}

function blueprintFromEdition(demoEdition: Edition): Blueprint {
  const newsSections = (demoEdition.sections || []).filter((s) => s.kind === "news");
  const sections = newsSections.slice(0, 8).map((sec) => {
    const domains = Array.from(
      new Set(
        (sec.articles || [])
          .map((a) => a.domain)
          .filter((d): d is string => Boolean(d && /^[a-z0-9_]+$/.test(d)))
      )
    );
    return {
      slug: /^[a-z0-9_]+$/.test(sec.slug) ? sec.slug : "tech_ai",
      title: sec.title.slice(0, 60) || "Top Stories",
      source_domains: domains.length > 0 ? domains.slice(0, 5) : ["tech_ai"],
      stories: Math.max(3, Math.min(18, sec.stories_limit || 6)),
      include_podcasts: true,
      outside_bubble_slot: true as const,
      expires_at: null,
    };
  });

  return createDefaultBlueprint({
    profile: {
      name: (demoEdition.reader_name || "Reader").slice(0, 60),
      role: "Demo Reader",
      field: demoEdition.edition_label.slice(0, 100) || "Technology & Science",
      watchlist: (demoEdition.stock_quotes || [])
        .map((q) => q.symbol)
        .filter((s) => /^[A-Z0-9^.=_-]{1,12}$/.test(s))
        .slice(0, 10),
      cities: [
        {
          name: demoEdition.weather?.location || "San Francisco, CA",
          lat: 37.7749,
          lon: -122.4194,
          expires_at: null,
        },
      ],
      growth_goals: ["Primary research breakthroughs", "Cross-disciplinary synthesis"],
      outside_bubble_locked: true,
    },
    ...(sections.length > 0 ? { sections } : {}),
  });
}

export const App: React.FC = () => {
  const [demos, setDemos] = useState<DemoOption[]>(FALLBACK_DEMOS);
  const [catalog, setCatalog] = useState<SourcesCatalog | null>(null);
  const [blueprint, setBlueprint] = useState<Blueprint | null>(null);
  const [snapshots, setSnapshots] = useState<BlueprintSnapshot[]>([]);
  const [tasteProfile, setTasteProfile] = useState<TasteProfile>(createEmptyTasteProfile);
  const [edition, setEdition] = useState<Edition | null>(null);
  const [theme, setTheme] = useState<ThemeMode>("broadsheet");
  const [apiKey, setApiKey] = useState<string>("");
  const [verifiedModel, setVerifiedModel] = useState<string>("");
  const [refineWithAi, setRefineWithAi] = useState<boolean>(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sharedBanner, setSharedBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [bgRefreshing, setBgRefreshing] = useState<boolean>(false);
  const [booting, setBooting] = useState<boolean>(true);
  const [bootProgress, setBootProgress] = useState<string>("Opening your local newspaper…");
  const [bootSlow, setBootSlow] = useState<boolean>(false);
  const [showStudio, setShowStudio] = useState<boolean>(false);
  const [showBuilderPage, setShowBuilderPage] = useState<boolean>(false);
  const [studioTab, setStudioTab] = useState<StudioTab>("start");
  const [activeDemoIndex, setActiveDemoIndex] = useState<number>(0);
  const [sampleOverlayMode, setSampleOverlayMode] = useState<"select" | "reveal" | null>(null);
  const [_sampleRevealFast, setSampleRevealFast] = useState<boolean>(false);
  const [sampleShufflesLeft, setSampleShufflesLeft] = useState<number>(() => {
    try {
      const saved =
        typeof window !== "undefined"
          ? window.sessionStorage?.getItem("mg_sample_shuffles_left")
          : null;
      if (saved !== null) {
        const n = Number(saved);
        if (!Number.isNaN(n) && n >= 0 && n <= MAX_SAMPLE_SHUFFLES) return n;
      }
    } catch {
      // ignore sessionStorage restrictions
    }
    return MAX_SAMPLE_SHUFFLES;
  });
  const [quickPersonalizeOpen, setQuickPersonalizeOpen] = useState<boolean>(false);
  const [pressroomOpen, setPressroomOpen] = useState<boolean>(false);
  const [pressroomBlueprint, setPressroomBlueprint] = useState<Blueprint | null>(null);
  const [pressroomChannels, setPressroomChannels] = useState<PressroomInputChannels>({
    description: true,
    aiPrompt: false,
    resumePdf: false,
    quickBoosters: false,
  });
  const [pressroomEvents, setPressroomEvents] = useState<BuildProgressEvent[]>([]);
  const [pressroomStatus, setPressroomStatus] = useState<string>("");
  const [pressroomReadyEdition, setPressroomReadyEdition] = useState<Edition | null>(null);
  const [pressroomError, setPressroomError] = useState<string | null>(null);
  const [pressroomReturnToBuilder, setPressroomReturnToBuilder] = useState<boolean>(false);
  const [reviewBundle, setReviewBundle] = useState<ReviewEditionsBundle | null>(null);
  const [activeReviewIndex, setActiveReviewIndex] = useState<number>(0);
  const [reviewStripDismissed, setReviewStripDismissed] = useState<boolean>(false);
  const reviewReplayTimersRef = useRef<number[]>([]);
  const [historyPreview, setHistoryPreview] = useState<HistoryAnalysisResult | null>(null);
  const [signalSummary, setSignalSummary] = useState<FusedSignalSummary>({
    hasResume: false,
    hasHistory: false,
    hasBio: false,
  });
  const compileRunIdRef = useRef<number>(0);
  const demoCacheRef = useRef<Record<string, Edition>>({});

  const activeReviewItem = useMemo(
    () =>
      reviewBundle
        ? reviewBundle.items[activeReviewIndex] || reviewBundle.items[0] || null
        : null,
    [reviewBundle, activeReviewIndex]
  );

  const activeBlueprint = useMemo(() => {
    if (activeReviewItem) {
      return activeReviewItem.blueprint || blueprintFromEdition(activeReviewItem.edition);
    }
    if (blueprint) return blueprint;
    if (edition) return blueprintFromEdition(edition);
    return createDefaultBlueprint();
  }, [activeReviewItem, blueprint, edition]);

  const clearReviewReplayTimers = useCallback(() => {
    for (const t of reviewReplayTimersRef.current) {
      window.clearTimeout(t);
    }
    reviewReplayTimersRef.current = [];
  }, []);

  useEffect(() => clearReviewReplayTimers, [clearReviewReplayTimers]);

  const handleReplayReviewPressroom = useCallback(
    (item: ReviewEditionEntry) => {
      clearReviewReplayTimers();
      const targetBp = item.blueprint || blueprintFromEdition(item.edition);
      const targetEd = item.edition;
      const channels: PressroomInputChannels = {
        description: true,
        aiPrompt: false,
        resumePdf: false,
        quickBoosters: Boolean(targetBp.profile.cities?.length || targetBp.profile.roots_country),
      };
      setPressroomOpen(true);
      setPressroomBlueprint(targetBp);
      setPressroomChannels(channels);
      setPressroomEvents([]);
      setPressroomReadyEdition(null);
      setPressroomError(null);
      setPressroomReturnToBuilder(false);
      setPressroomStatus(`Replaying live pressroom pass for ${item.readerName}…`);

      const pushEv = (delayMs: number, ev: BuildProgressEvent, finishEdition?: Edition) => {
        const id = window.setTimeout(() => {
          setPressroomEvents((prev) => [...prev, ev]);
          if (ev.message) setPressroomStatus(ev.message);
          if (finishEdition) setPressroomReadyEdition(finishEdition);
        }, delayMs);
        reviewReplayTimersRef.current.push(id);
      };

      const keywords = Array.from(
        new Set([
          ...(targetBp.profile.checklist_interests || []),
          ...(targetBp.profile.cities || []).map((c) => c.name.split(",")[0]?.trim() || c.name),
          ...(targetBp.profile.roots_country ? [targetBp.profile.roots_country] : []),
          ...(targetBp.editorial.boost_entities || []),
        ])
      )
        .filter(Boolean)
        .slice(0, 10);

      const links: Array<{ from: string; to: string; label: string }> = [];
      const primaryCity = targetBp.profile.cities?.[0]?.name.split(",")[0]?.trim() || "";
      if (primaryCity && targetBp.profile.field) {
        links.push({ from: primaryCity, to: targetBp.profile.field, label: "Local × Beat" });
      }
      if (targetBp.profile.field && targetBp.profile.roots_country) {
        links.push({
          from: targetBp.profile.field,
          to: `${targetBp.profile.roots_country} Corridor`,
          label: "Home Ties",
        });
      }
      if (keywords[0] && keywords[1] && links.length < 3) {
        links.push({ from: keywords[0], to: keywords[1], label: "Cross-Beat Signal" });
      }

      pushEv(120, {
        stage: "context",
        message: `Fused reader context for ${item.readerName}`,
        channels: ["Your Description"],
      });
      pushEv(320, {
        stage: "keywords",
        message: `Captured ${keywords.length} beats, entities & location pins`,
        keywords,
      });
      pushEv(560, {
        stage: "links",
        message:
          links.length > 0
            ? `Mapped ${links.length} cross-beat & regional connections`
            : "Prepared editorial desk lenses",
        links,
      });

      const newsSecs = (targetEd.sections || []).filter((s) => s.kind === "news");
      let t = 820;
      const wireShowcase = newsSecs
        .flatMap((sec) =>
          (sec.articles || []).slice(0, 2).map((art) => ({
            title: art.box_headline || art.title,
            source: art.source,
            beat: sec.title,
            location: sec.local_cities?.[0]?.split(",")[0]?.trim(),
          }))
        )
        .slice(0, 5);

      for (const w of wireShowcase) {
        pushEv(t, {
          stage: "wire_item",
          message: `${w.source} · ${w.location || w.beat} — "${w.title}"`,
          wireItem: w,
        });
        t += 220;
      }

      const rc = targetEd.coverage_receipt;
      pushEv(t + 60, {
        stage: "wire_summary",
        message: `Reviewed ${(rc?.pool_scanned_count ?? 1460).toLocaleString()} pool + ${(rc?.live_fetched_count ?? wireShowcase.length).toLocaleString()} fresh wire dispatches`,
        stats: {
          poolCount: rc?.pool_scanned_count ?? 1460,
          liveCount: rc?.live_fetched_count ?? wireShowcase.length,
          filteredCount: rc?.excluded_filtered_count ?? 0,
        },
      });
      t += 240;

      for (const sec of newsSecs) {
        pushEv(t, {
          stage: "section_done",
          sectionTitle: sec.title,
          message: `Typeset ${sec.title} (${sec.articles.length} ${sec.articles.length === 1 ? "story" : "stories"})`,
        });
        t += 160;
      }

      const frontHeadline = targetEd.editors_brief?.headline || `${item.readerName}'s Morning Edition`;
      pushEv(t + 80, {
        stage: "front_done",
        frontHeadline,
        message: `Front Page ready: ${frontHeadline}`,
      });
      pushEv(
        t + 260,
        {
          stage: "ready",
          frontHeadline,
          message: `Edition ready for ${item.readerName}`,
        },
        targetEd
      );
    },
    [clearReviewReplayTimers]
  );

  // Surface an escape hatch on boot-splash if startup ever takes >4 seconds
  useEffect(() => {
    if (!booting) {
      setBootSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setBootSlow(true), 4000);
    return () => window.clearTimeout(timer);
  }, [booting]);

  useEffect(() => {
    const fetchCatalogOnce = async (): Promise<SourcesCatalog | null> => {
      try {
        const catResp = await fetch("./sources_catalog.json");
        if (catResp.ok) {
          const catData = (await catResp.json()) as SourcesCatalog;
          if (catData?.domains || catData?.allowed_domain_ids) {
            setCatalog(catData);
            return catData;
          }
        }
      } catch {
        // Offline fallback handled cleanly
      }
      return null;
    };

    const catalogPromise = fetchCatalogOnce();

    (async () => {
      let keepBootSplash = false;
      try {
        // Security-hardened Eval Review Mode (?review_editions=<safe_filename>.json)
        // Strict basename-only regex blocks path traversal & external URL SSRF; zero impact when absent.
        const reviewParam =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("review_editions")
            : null;
        if (reviewParam && REVIEW_EDITIONS_FILENAME_RE.test(reviewParam)) {
          setBootProgress("Loading 10-persona review editions…");
          try {
            const revResp = await fetch(`./${reviewParam}`);
            if (revResp.ok) {
              const rawJson: unknown = await revResp.json();
              const parsed = parseReviewEditionsBundle(rawJson);
              if (parsed && parsed.items.length > 0) {
                setReviewBundle({
                  runLabel: parsed.runLabel,
                  filename: reviewParam,
                  items: parsed.items,
                });
                setActiveReviewIndex(0);
                setReviewStripDismissed(false);
                setEdition(parsed.items[0].edition);
                setShowStudio(false);
                setShowBuilderPage(false);
                setSampleOverlayMode(null);
                return;
              }
            }
          } catch {
            // Fall through cleanly to normal startup if review file is missing/invalid
          }
        }

        const [
          savedBp,
          savedEditions,
          legacyIdbKey,
          legacyVerifiedModel,
          savedTheme,
          savedSnaps,
          savedTaste,
        ] = await Promise.all([
          getBlueprint(),
          listEditions(),
          getSetting<string>("gemini_api_key"),
          getSetting<string>("verified_ai_model"),
          getSetting<ThemeMode>("active_theme"),
          listSnapshots(),
          getTasteProfile(),
        ]);
        setSnapshots(savedSnaps);
        setTasteProfile(savedTaste);
        // Primary key storage is localStorage only; migrate any legacy IndexedDB key once and clear IDB copy
        let localKey = readStoredApiKey();
        if (!localKey && legacyIdbKey && sanitizeApiKey(legacyIdbKey)) {
          localKey = writeStoredApiKey(legacyIdbKey);
          await setSetting("gemini_api_key", "");
        }
        const localMeta = readStoredVerifiedMeta();
        const savedVerifiedModel = localMeta.model || legacyVerifiedModel || "";
        if (savedVerifiedModel && !localMeta.model) {
          writeStoredVerifiedMeta(savedVerifiedModel, localKey ? getProviderDisplayName(localKey) : "");
          await setSetting("verified_ai_model", "");
        }
        const effectiveBootKey = sanitizeApiKey(localKey);
        if (effectiveBootKey) {
          setApiKey(effectiveBootKey);
        }
        if (savedVerifiedModel) {
          setVerifiedModel(savedVerifiedModel);
        }
        if (savedTheme) {
          setTheme(savedTheme);
        }

        const hasHashHandoff =
          typeof window !== "undefined" &&
          (window.location.hash.includes("history_profile=") ||
            window.location.hash.includes("preset="));

        // Only block boot on sources_catalog.json if a URL hash needs live domain validation
        const liveCatalog = hasHashHandoff ? await catalogPromise : null;

        // Check for a synced Chrome Extension `#history_profile=` handoff (zero raw URLs)
        if (typeof window !== "undefined" && window.location.hash.includes("history_profile=")) {
          const { analysis, error: histErr } = decodeHistoryProfileFromHash(window.location.hash, {
            catalog: liveCatalog,
            existingBlueprint: savedBp,
          });
          if (savedBp) setBlueprint(savedBp);
          if (analysis) {
            setHistoryPreview(analysis);
            // Returning user -> open studio; first-time user -> stay in clean FirstRunLanding Reveal!
            setShowStudio(Boolean(savedBp));
            setStudioTab("start");
            setSharedBanner(
              `Synced anonymized interests from your Chrome Extension (${analysis.totalScanned} history entries scanned locally; ${analysis.filteredPrivateCount} private/auth URLs stripped; zero raw URLs shared).`
            );
            try {
              window.history.replaceState(null, "", window.location.pathname + window.location.search);
            } catch {
              // ignore history restrictions
            }
            return;
          }
          if (histErr) {
            setErrorMsg(histErr);
          }
        }

        // Check for a friend's shared `#preset=` URL hash — open LIVE broadsheet immediately!
        if (typeof window !== "undefined" && window.location.hash.includes("preset=")) {
          const { blueprint: sharedBp, error: shareErr } = decodeBlueprintFromHash(
            window.location.hash,
            liveCatalog
          );
          if (sharedBp) {
            setTheme(sharedBp.presentation.theme);
            try {
              window.history.replaceState(null, "", window.location.pathname + window.location.search);
            } catch {
              // ignore history restrictions
            }
            const runId = ++compileRunIdRef.current;
            setBgRefreshing(true);
            setBootProgress("Opening shared newspaper template…");
            try {
              const sharedAiKey = resolveEffectiveApiKey(effectiveBootKey);
              const { edition: sharedEd } = await runFreshOnOpen(sharedBp, {
                apiKey: sharedAiKey || undefined,
                forceRebuild: true,
                onProgress: (msg) => {
                  if (compileRunIdRef.current === runId) {
                    setBootProgress(msg);
                    setStatusMsg(`✨ ${msg}`);
                  }
                },
                onInterimEdition: (interim) => {
                  if (compileRunIdRef.current !== runId) return;
                  interim.is_demo = true;
                  setEdition(interim);
                  setShowStudio(false);
                  setBooting(false);
                  setStatusMsg("✨ Opened shared template — AI Editor polishing in the background…");
                },
              });
              if (compileRunIdRef.current === runId) {
                sharedEd.is_demo = true;
                setEdition(sharedEd);
                setShowStudio(false);
                setStatusMsg(
                  `Opened shared newspaper template (${sharedBp.sections.length} sections). Drop your resume anytime to make it yours!`
                );
              }
            } catch {
              if (compileRunIdRef.current === runId) {
                setBlueprint(sharedBp);
                setShowStudio(true);
                setStudioTab("topics");
              }
            } finally {
              if (compileRunIdRef.current === runId) {
                setBgRefreshing(false);
              }
            }
            return;
          }
          if (shareErr) {
            setErrorMsg(shareErr);
          }
        }

        if (savedBp) {
          setBlueprint(savedBp);
          if (!savedTheme) setTheme(savedBp.presentation.theme);

          // INSTANT BOOT: render cached edition in <50ms so returning readers NEVER stall on splash!
          const cachedLatest = savedEditions[0] || null;
          if (cachedLatest) {
            setEdition(cachedLatest);
            setShowStudio(false);
            setBooting(false);
          } else {
            keepBootSplash = true;
          }

          // Background Fresh-on-Open check & progressive AI upgrade
          const runId = ++compileRunIdRef.current;
          setBgRefreshing(true);
          if (cachedLatest) {
            setStatusMsg("Checking for today's fresh edition…");
          } else {
            setBootProgress("Fetching today's daily news pool…");
          }

          void (async () => {
            let showedInterim = false;
            try {
              const bootAiKey = resolveEffectiveApiKey(effectiveBootKey);
              const { edition: fresh, fromCache, poolError } = await runFreshOnOpen(savedBp, {
                apiKey: bootAiKey || undefined,
                onProgress: (msg) => {
                  if (compileRunIdRef.current !== runId) return;
                  setBootProgress(msg);
                  if (cachedLatest) {
                    setStatusMsg(`✨ ${msg} (you can read while it updates)`);
                  }
                },
                onInterimEdition: (interim) => {
                  if (compileRunIdRef.current !== runId) return;
                  showedInterim = true;
                  if (!cachedLatest) {
                    setEdition(interim);
                    setShowStudio(false);
                    setBooting(false);
                  }
                  setStatusMsg(
                    "✨ Showing fast local draft — AI Editor polishing today's briefing in the background (~15–35s)…"
                  );
                },
              });
              if (compileRunIdRef.current !== runId) return;
              setEdition(fresh);
              setShowStudio(false);
              setBooting(false);
              if (fromCache) {
                setStatusMsg(poolError || null);
              } else {
                setStatusMsg(
                  fresh.llm_enhanced
                    ? `Compiled fresh AI-edited edition (${fresh.date}).`
                    : fresh.llm_error
                      ? `Showing local draft — AI polish unavailable: ${fresh.llm_error}`
                      : `Compiled fresh edition (${fresh.date}) locally.`
                );
              }
            } catch (err) {
              if (compileRunIdRef.current !== runId) return;
              const reason = err instanceof Error && err.message ? err.message : "connection interrupted";
              if (!cachedLatest && !showedInterim) {
                setShowStudio(true);
                setBooting(false);
              } else {
                setStatusMsg(
                  `Showing local draft — background AI polish did not finish (${reason}). Tap Refresh to retry.`
                );
              }
            } finally {
              if (compileRunIdRef.current === runId) {
                setBgRefreshing(false);
              }
            }
          })();
          return;
        }

        // First-time visitor landing: load 10-profile manifest, pick a random persona, pre-fetch it,
        // and present the Option B Landing Profile Selector (with 3-shuffle cap + Red-Pencil reveal).
        let demoList: DemoOption[] = FALLBACK_DEMOS;
        try {
          const idxResp = await fetch("./demos/index.json");
          if (idxResp.ok) {
            const idxData = (await idxResp.json()) as { demos?: DemoOption[] };
            if (idxData?.demos?.length) {
              demoList = idxData.demos;
              setDemos(demoList);
            }
          }
        } catch {
          // keep FALLBACK_DEMOS
        }
        const randIdx = Math.floor(Math.random() * demoList.length);
        const initialDemo = demoList[randIdx] || demoList[0];
        if (initialDemo) {
          setActiveDemoIndex(randIdx);
          try {
            const resp = await fetch(initialDemo.file);
            if (resp.ok) {
              const demoEdition = (await resp.json()) as Edition;
              demoCacheRef.current[initialDemo.id] = demoEdition;
              setEdition(demoEdition);
              setShowStudio(false);
              setSampleOverlayMode("select");
            }
          } catch {
            // If offline and demo fails, fall through gracefully to FirstRunLanding
          }
        }
      } catch {
        // Safe startup fallback
      } finally {
        if (!keepBootSplash) {
          setBooting(false);
        }
      }
    })();
  }, []);

  // Also listen for live hashchange so Chrome Extension handoff works on an already-open tab!
  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash.includes("history_profile=")) {
        const { analysis, error: histErr } = decodeHistoryProfileFromHash(window.location.hash, {
          catalog,
          existingBlueprint: blueprint,
        });
        if (analysis) {
          setHistoryPreview(analysis);
          setShowStudio(true);
          setStudioTab("start");
          setSharedBanner(
            `Synced anonymized interests from Chrome Extension (${analysis.totalScanned} scanned locally; ${analysis.filteredPrivateCount} private URLs filtered; zero raw URLs stored).`
          );
          try {
            window.history.replaceState(null, "", window.location.pathname + window.location.search);
          } catch {
            // ignore
          }
        } else if (histErr) {
          setErrorMsg(histErr);
        }
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [catalog, blueprint]);

  const handleThemeChange = useCallback(
    async (nextTheme: ThemeMode) => {
      setTheme(nextTheme);
      await setSetting("active_theme", nextTheme);
      if (blueprint) {
        const updated: Blueprint = {
          ...blueprint,
          presentation: { ...blueprint.presentation, theme: nextTheme },
        };
        setBlueprint(updated);
        await saveBlueprint(updated);
      }
    },
    [blueprint]
  );

  const handleSaveApiKey = async (rawKey: string, verifiedModelHint?: string) => {
    const trimmed = writeStoredApiKey(rawKey);
    // Keep IndexedDB clean so backups never hold API keys
    await Promise.all([
      setSetting("gemini_api_key", ""),
      setSetting("verified_ai_model", ""),
    ]);
    setApiKey(trimmed);
    if (!trimmed) {
      setVerifiedModel("");
      writeStoredVerifiedMeta("", "");
      setStatusMsg("API key cleared from this browser (key-free local mode active).");
      return;
    }
    const providerLabel = getProviderDisplayName(trimmed);
    if (verifiedModelHint) {
      setVerifiedModel(verifiedModelHint);
      writeStoredVerifiedMeta(verifiedModelHint, providerLabel);
      setStatusMsg(`✓ Connected to ${providerLabel} (${verifiedModelHint}) — key saved in browser localStorage.`);
      return;
    }
    const testRes = await testAiApiKey(trimmed);
    if (testRes.ok && testRes.model) {
      setVerifiedModel(testRes.model);
      writeStoredVerifiedMeta(testRes.model, testRes.provider);
      setStatusMsg(`✓ ${testRes.message} Saved in browser localStorage.`);
    } else {
      setVerifiedModel("");
      writeStoredVerifiedMeta("", "");
      setStatusMsg(`Saved key locally, but connection test failed: ${testRes.message}`);
    }
  };

  const handleClearApiKey = async () => {
    clearStoredApiKey();
    setApiKey("");
    setVerifiedModel("");
    await Promise.all([
      setSetting("gemini_api_key", ""),
      setSetting("verified_ai_model", ""),
    ]);
    setStatusMsg("API key removed — switched to key-free local mode.");
  };

  const handleOpenDemo = async (demo: DemoOption) => {
    const demoIdx = demos.findIndex((d) => d.id === demo.id);
    if (demoIdx >= 0) setActiveDemoIndex(demoIdx);
    const cached = demoCacheRef.current[demo.id];
    if (cached) {
      setEdition(cached);
      setShowStudio(false);
      setStatusMsg(null);
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const resp = await fetch(demo.file);
      if (!resp.ok) throw new Error(`Failed to load demo (${resp.status})`);
      const demoEdition = (await resp.json()) as Edition;
      demoCacheRef.current[demo.id] = demoEdition;
      setEdition(demoEdition);
      setShowStudio(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const decrementSampleShuffle = (): number => {
    const next = Math.max(0, sampleShufflesLeft - 1);
    setSampleShufflesLeft(next);
    try {
      window.sessionStorage?.setItem("mg_sample_shuffles_left", String(next));
    } catch {
      // ignore
    }
    return next;
  };

  const handleRandomizeOnLanding = async () => {
    if (demos.length === 0 || sampleShufflesLeft <= 0) return;
    decrementSampleShuffle();
    let nextIdx = (activeDemoIndex + 1) % demos.length;
    if (demos.length > 2) {
      const candidates = demos.map((_, i) => i).filter((i) => i !== activeDemoIndex);
      nextIdx = candidates[Math.floor(Math.random() * candidates.length)];
    }
    setActiveDemoIndex(nextIdx);
    const chosen = demos[nextIdx];
    if (chosen) {
      await handleOpenDemo(chosen);
    }
  };

  const handleShuffleDemo = async () => {
    if (demos.length === 0 || sampleShufflesLeft <= 0) return;
    decrementSampleShuffle();
    let nextIdx = (activeDemoIndex + 1) % demos.length;
    if (demos.length > 2) {
      const candidates = demos.map((_, i) => i).filter((i) => i !== activeDemoIndex);
      nextIdx = candidates[Math.floor(Math.random() * candidates.length)];
    }
    setActiveDemoIndex(nextIdx);
    await handleOpenDemo(demos[nextIdx]);
    setSampleRevealFast(true);
    setSampleOverlayMode("reveal");
    try {
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      // ignore scroll errors
    }
  };

  const compileWithBlueprint = async (
    bp: Blueprint,
    forceRebuild = true,
    recordSnapshot = false,
    apiKeyOverride?: string,
    pressroomOpts?: {
      showPressroom?: boolean;
      inputChannels?: PressroomInputChannels;
      returnToBuilderOnCancel?: boolean;
    }
  ) => {
    const runId = ++compileRunIdRef.current;
    const usePressroom = Boolean(pressroomOpts?.showPressroom);
    setBusy(true);
    setBgRefreshing(false);
    setErrorMsg(null);
    if (usePressroom) {
      setPressroomOpen(true);
      setPressroomBlueprint(bp);
      setPressroomChannels(
        pressroomOpts?.inputChannels || {
          description: true,
          aiPrompt: false,
          resumePdf: false,
          quickBoosters: false,
        }
      );
      setPressroomEvents([]);
      setPressroomReadyEdition(null);
      setPressroomError(null);
      setPressroomStatus("Dialing live news wires and editing your personal edition…");
      setPressroomReturnToBuilder(Boolean(pressroomOpts?.returnToBuilderOnCancel));
    }
    const effectiveKey = resolveEffectiveApiKey(
      apiKeyOverride !== undefined ? apiKeyOverride : apiKey
    );
    try {
      if (recordSnapshot && blueprint) {
        await pushSnapshot(blueprint, "Editorial Desk update");
        setSnapshots(await listSnapshots());
      }
      setBlueprint(bp);
      setTheme(bp.presentation.theme);
      await Promise.all([
        saveBlueprint(bp),
        setSetting("active_theme", bp.presentation.theme),
      ]);
      const { edition: compiled } = await runFreshOnOpen(bp, {
        apiKey: effectiveKey || undefined,
        forceRebuild,
        onProgress: (msg) => {
          if (compileRunIdRef.current === runId) {
            setStatusMsg(`✨ ${msg}`);
            if (usePressroom) setPressroomStatus(msg);
          }
        },
        onBuildEvent: (ev) => {
          if (compileRunIdRef.current === runId && usePressroom) {
            setPressroomEvents((prev) => [...prev, ev]);
            if (ev.message) setPressroomStatus(ev.message);
          }
        },
      });
      if (compileRunIdRef.current !== runId) return;
      setEdition(compiled);
      setShowStudio(false);
      setShowBuilderPage(false);
      setSampleOverlayMode(null);
      setSharedBanner(null);
      if (compiled.llm_model) {
        setVerifiedModel(compiled.llm_model);
        writeStoredVerifiedMeta(compiled.llm_model, compiled.llm_provider || "");
      }
      if (usePressroom) {
        setPressroomReadyEdition(compiled);
        setPressroomStatus("Your Personal Morning Edition is typeset and ready.");
      }
      setStatusMsg(
        compiled.llm_enhanced
          ? `Compiled your AI-edited edition via ${compiled.llm_provider || "AI"}${compiled.llm_model ? ` (${compiled.llm_model})` : ""}.`
          : compiled.llm_error
            ? `${compiled.llm_error}`
            : "Compiled in Key-Free Local Mode — paste a free Gemini, Groq, or OpenRouter key anytime for AI-rewritten headlines & editorials."
      );
    } catch (err) {
      if (compileRunIdRef.current !== runId) return;
      const errText =
        err instanceof Error
          ? `Blueprint saved! ${err.message}`
          : "Blueprint saved locally, but daily_pool.json could not be loaded.";
      setErrorMsg(errText);
      if (usePressroom) {
        setPressroomError(errText);
      }
    } finally {
      if (compileRunIdRef.current === runId) {
        setBusy(false);
      }
    }
  };

  const handleFirstRunParsePdf = async (file: File): Promise<Blueprint | null> => {
    const text = await extractTextFromPdfFile(file);
    if (!text || text.length < 20) {
      throw new Error("Could not extract readable text from that PDF. Try the Copy-Paste AI Prompt instead.");
    }
    const { blueprint: built } = await buildBlueprintFromResumeOrBio(summarizePdfTextForIntake(text), {
      catalog,
      apiKey: apiKey || undefined,
      refineWithGemini: refineWithAi && Boolean(apiKey),
    });
    return finalizeBlueprint(built, { catalog });
  };

  const handleFirstRunParseAiContext = async (rawText: string): Promise<Blueprint | null> => {
    if (!rawText.trim()) return null;
    const { blueprint: built, rawCities } = parseAiContextResponse(rawText, { catalog });
    return finalizeBlueprint(built, {
      rawText,
      rawCityStrings: rawCities,
      catalog,
      apiKey: apiKey || undefined,
      refineWithGemini: refineWithAi && Boolean(apiKey),
    });
  };

  const handleQuickBuildFromSentences = async (
    sentences: string,
    stylePrefs?: { tone?: EditorialTone; theme?: ThemeMode; audio_style?: AudioStyle }
  ): Promise<void> => {
    const trimmed = sentences.trim();
    if (!trimmed) return;
    const quickRunId = ++compileRunIdRef.current;
    const quickChannels: PressroomInputChannels = {
      description: true,
      aiPrompt: false,
      resumePdf: false,
      quickBoosters: false,
    };
    setPressroomOpen(true);
    setPressroomBlueprint(null);
    setPressroomChannels(quickChannels);
    setPressroomEvents([]);
    setPressroomReadyEdition(null);
    setPressroomError(null);
    setPressroomReturnToBuilder(false);
    setPressroomStatus("Analyzing your description, cities, and beats…");
    try {
      const effectiveKey = resolveEffectiveApiKey(apiKey);
      const { blueprint: built } = await buildBlueprintFromResumeOrBio(trimmed, {
        catalog,
        apiKey: effectiveKey || undefined,
        refineWithGemini: refineWithAi && Boolean(effectiveKey),
      });
      if (compileRunIdRef.current !== quickRunId) return;
      if (stylePrefs) {
        if (stylePrefs.tone) built.editorial.tone = stylePrefs.tone;
        if (stylePrefs.theme) built.presentation.theme = stylePrefs.theme;
        if (stylePrefs.audio_style) built.presentation.audio_style = stylePrefs.audio_style;
      }
      await compileWithBlueprint(built, true, Boolean(blueprint), undefined, {
        showPressroom: true,
        inputChannels: quickChannels,
        returnToBuilderOnCancel: false,
      });
    } catch (err) {
      if (compileRunIdRef.current !== quickRunId) return;
      const msg = err instanceof Error ? err.message : "Could not build your personal edition.";
      setErrorMsg(msg);
      setPressroomError(msg);
    }
  };

  const handleAcceptSuggestion = useCallback(
    async (suggestion: InferredSuggestion) => {
      if (reviewBundle) {
        setEdition((prev) =>
          prev && prev.suggestions
            ? { ...prev, suggestions: prev.suggestions.filter((s) => s.id !== suggestion.id) }
            : prev
        );
        setStatusMsg(
          `[Eval Review · Read-Only] Previewed adding "${suggestion.title}" (IndexedDB untouched).`
        );
        return;
      }
      const next = structuredClone(activeBlueprint);
      const tag = suggestion.interest_tag.trim().slice(0, 60);
      if (tag) {
        const curChecklist = [...(next.profile.checklist_interests || [])];
        if (!curChecklist.some((x) => x.toLowerCase() === tag.toLowerCase())) {
          curChecklist.push(tag);
        }
        next.profile.checklist_interests = curChecklist.slice(0, 12);
        if (!next.editorial.boost_entities.some((x) => x.toLowerCase() === tag.toLowerCase())) {
          next.editorial.boost_entities = [...next.editorial.boost_entities, tag].slice(0, 25);
        }
      }
      next.editorial.rejected_suggestions = (next.editorial.rejected_suggestions || []).filter(
        (id) => id !== suggestion.id
      );

      const domain = suggestion.target_domain;
      const hasDomain = next.sections.some((s) => s.source_domains.includes(domain));
      if (domain && /^[a-z0-9_]+$/.test(domain) && !hasDomain && next.sections.length < 12) {
        const slugBase = `beat_${domain}`.replace(/[^a-z0-9_]/g, "_").slice(0, 36);
        const uniqueSlug = next.sections.some((s) => s.slug === slugBase)
          ? `${slugBase}_${next.sections.length}`.slice(0, 40)
          : slugBase;
        const newSec = {
          slug: uniqueSlug,
          title: (suggestion.section_title || suggestion.title).slice(0, 60),
          source_domains: [domain],
          stories: 5,
          include_podcasts: false,
          outside_bubble_slot: next.sections.some((s) => s.outside_bubble_slot === true)
            ? false
            : true,
          expires_at: null,
        };
        const obIdx = next.sections.findIndex(
          (s) => s.slug === "outside_bubble" || s.is_outside_bubble_section
        );
        if (obIdx >= 0) {
          next.sections.splice(obIdx, 0, newSec);
        } else {
          next.sections.push(newSec);
        }
      }

      await pushSnapshot(activeBlueprint, `Added beat: ${suggestion.title}`);
      await saveBlueprint(next);
      setBlueprint(next);
      setSnapshots(await listSnapshots());
      setEdition((prev) =>
        prev && prev.suggestions
          ? { ...prev, suggestions: prev.suggestions.filter((s) => s.id !== suggestion.id) }
          : prev
      );
      setStatusMsg(
        `✓ Added "${suggestion.title}" to your editor's beat list — included in your next refresh (or rebuild anytime in Desk).`
      );
    },
    [activeBlueprint, reviewBundle]
  );

  const handleRejectSuggestion = useCallback(
    async (id: string) => {
      if (reviewBundle) {
        setEdition((prev) =>
          prev && prev.suggestions
            ? { ...prev, suggestions: prev.suggestions.filter((s) => s.id !== id) }
            : prev
        );
        return;
      }
      const next = structuredClone(activeBlueprint);
      const cur = next.editorial.rejected_suggestions || [];
      if (!cur.includes(id)) {
        next.editorial.rejected_suggestions = [...cur, id].slice(-30);
      }
      await saveBlueprint(next);
      setBlueprint(next);
      setEdition((prev) =>
        prev && prev.suggestions
          ? { ...prev, suggestions: prev.suggestions.filter((s) => s.id !== id) }
          : prev
      );
    },
    [activeBlueprint, reviewBundle]
  );

  const handleSaveStyle = async (stylePrefs: {
    tone: EditorialTone;
    theme: ThemeMode;
    audio_style: AudioStyle;
  }): Promise<void> => {
    setTheme(stylePrefs.theme);
    await setSetting("active_theme", stylePrefs.theme);
    const base = blueprint || createDefaultBlueprint();
    const updated: Blueprint = {
      ...base,
      editorial: { ...base.editorial, tone: stylePrefs.tone },
      presentation: {
        ...base.presentation,
        theme: stylePrefs.theme,
        audio_style: stylePrefs.audio_style,
      },
    };
    setBlueprint(updated);
    await saveBlueprint(updated);
    setStatusMsg("Your newspaper style has been saved to this browser (use Refresh Edition to rebuild with AI).");
  };

  const handleClearEditionCache = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await clearEditionCacheOnly();
      if (blueprint) {
        await compileWithBlueprint(blueprint, true, false);
        setStatusMsg("Cleared edition & browser caches and rebuilt fresh from live daily_pool.json.");
      } else {
        setStatusMsg("Cleared local cache. Reloading fresh assets…");
        window.location.reload();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to clear cache.");
    } finally {
      setBusy(false);
    }
  };

  const handleHardResetCache = async () => {
    setBusy(true);
    try {
      await hardResetBrowserApp();
    } finally {
      window.location.reload();
    }
  };

  const handleChangePoliticsBusiness = async (bias: PoliticsBusinessBias) => {
    const next = structuredClone(activeBlueprint);
    next.editorial.politics_vs_business = bias;
    setBlueprint(next);
    await saveBlueprint(next);
    setStatusMsg("Saved politics/business lean locally. Click Refresh Edition when you're ready to rebuild with AI.");
  };

  const handleChangeMood = async (mood: EditorialMood) => {
    const next = structuredClone(activeBlueprint);
    next.editorial.mood = mood;
    setBlueprint(next);
    await saveBlueprint(next);
    setStatusMsg("Saved editorial mood locally. Click Refresh Edition when you're ready to rebuild with AI.");
  };

  const handleSaveEditorNote = async (note: string) => {
    const next = structuredClone(activeBlueprint);
    const trimmed = note.trim().slice(0, 240);
    if (trimmed) {
      next.editorial.editor_note = trimmed;
    } else {
      delete next.editorial.editor_note;
    }
    setBlueprint(next);
    await saveBlueprint(next);
    setStatusMsg("Saved Editor's Note locally. Click Refresh Edition when you're ready to rebuild with AI.");
  };

  const handleUpdateTopicMix = async (updates: Record<string, SectionEmphasis>) => {
    const next = structuredClone(activeBlueprint);
    next.sections = next.sections.map((s) => {
      const emp = updates[s.slug];
      if (!emp) return s;
      return {
        ...s,
        emphasis: emp,
        stories: emp === "more" ? 9 : emp === "less" ? 3 : 6,
      };
    });
    setBlueprint(next);
    await saveBlueprint(next);
    setStatusMsg("Saved section mix locally. Click Refresh Edition when you're ready to rebuild with AI.");
  };

  const handleToggleFollowPodcast = async (showName: string) => {
    const next = structuredClone(activeBlueprint);
    const cur = next.editorial.favorite_podcasts || [];
    const exists = cur.some((s) => s.toLowerCase() === showName.toLowerCase());
    next.editorial.favorite_podcasts = exists
      ? cur.filter((s) => s.toLowerCase() !== showName.toLowerCase())
      : [showName, ...cur].slice(0, 15);
    next.editorial.muted_podcasts = (next.editorial.muted_podcasts || []).filter(
      (s) => s.toLowerCase() !== showName.toLowerCase()
    );
    setBlueprint(next);
    await saveBlueprint(next);
    setStatusMsg(
      exists
        ? `Removed "${showName}" from favorite podcasts.`
        : `★ Following "${showName}" — boosted in your Podcast Pulse.`
    );
  };

  const handleMutePodcastShow = async (showName: string) => {
    const next = structuredClone(activeBlueprint);
    const cur = next.editorial.muted_podcasts || [];
    if (!cur.some((s) => s.toLowerCase() === showName.toLowerCase())) {
      next.editorial.muted_podcasts = [showName, ...cur].slice(0, 15);
    }
    next.editorial.favorite_podcasts = (next.editorial.favorite_podcasts || []).filter(
      (s) => s.toLowerCase() !== showName.toLowerCase()
    );
    setBlueprint(next);
    await saveBlueprint(next);
    setStatusMsg(`Muted "${showName}" — it will be excluded on next edition compile.`);
  };

  const handlePdfFile = async (file: File, nameOverride?: string) => {
    if (!file) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg("Parsing Resume PDF 100% locally in your browser (zero upload)…");
    try {
      const text = await extractTextFromPdfFile(file);
      if (!text || text.length < 20) {
        throw new Error("Could not extract readable text from that PDF. Try the 1-sentence bio instead.");
      }
      const { blueprint: built, refinedByAi, matchedDomains } =
        await buildBlueprintFromResumeOrBio(text, {
          catalog,
          apiKey: apiKey || undefined,
          refineWithGemini: refineWithAi && Boolean(apiKey),
          readerName: nameOverride && nameOverride !== "Reader" ? nameOverride : undefined,
        });
      const fused =
        signalSummary.hasHistory || signalSummary.hasBio
          ? fuseBlueprintsCumulatively(blueprint, built, {
              preferIncomingIdentity: true,
              rawTextHint: text.slice(0, 1200),
            })
          : built;
      setBlueprint(fused);
      setTheme(fused.presentation.theme);
      setSignalSummary((prev) => ({
        ...prev,
        hasResume: true,
        resumeLabel: file.name,
        educationLevel: fused.profile.education_level,
        rootsCountry: fused.profile.roots_country,
      }));
      setStatusMsg(
        `Parsed "${file.name}" locally (${fused.sections.length} sections: ${matchedDomains.join(", ")}` +
          `${fused.profile.education_level ? ` · ${fused.profile.education_level.toUpperCase()} research boost` : ""}` +
          `${fused.editorial.ecosystem_lenses?.length ? ` · ${fused.editorial.ecosystem_lenses.length} ecosystem lens(es)` : ""})` +
          `${refinedByAi ? " + refined with Gemini" : ""}. Tune your lenses & places below or click "Build My Newspaper →"!`
      );
      setBusy(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const handleAutoFillFromBio = async (
    bio: string,
    nameOverride?: string,
    compileNow = true
  ) => {
    if (!bio.trim()) {
      setErrorMsg("Enter a 1-sentence description of your work or interests.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const aiParsed = parseAiContextResponse(bio.trim(), {
        catalog,
        readerName: nameOverride && nameOverride !== "Reader" ? nameOverride : undefined,
      });
      const builtResult = aiParsed.parsedStructuredJson
        ? { blueprint: aiParsed.blueprint, refinedByAi: false, matchedDomains: aiParsed.matchedDomains }
        : await buildBlueprintFromResumeOrBio(bio.trim(), {
            catalog,
            apiKey: apiKey || undefined,
            refineWithGemini: refineWithAi && Boolean(apiKey),
            readerName: nameOverride && nameOverride !== "Reader" ? nameOverride : undefined,
          });
      const { blueprint: built, refinedByAi, matchedDomains } = builtResult;
      const fused =
        blueprint || signalSummary.hasResume || signalSummary.hasHistory
          ? fuseBlueprintsCumulatively(blueprint, built, {
              preferIncomingIdentity: false,
              rawTextHint: bio.trim(),
            })
          : built;
      setSignalSummary((prev) => ({
        ...prev,
        hasBio: true,
        educationLevel: fused.profile.education_level || prev.educationLevel,
        rootsCountry: fused.profile.roots_country || prev.rootsCountry,
      }));
      if (!compileNow) {
        setBlueprint(fused);
        setTheme(fused.presentation.theme);
        setStatusMsg(
          `Merged bio signals (${fused.sections.length} sections: ${matchedDomains.join(", ")})${
            refinedByAi ? " via Gemini" : " locally"
          }. Tune your ecosystem lenses or click "Build My Newspaper →"!`
        );
        setBusy(false);
        return;
      }
      setStatusMsg(
        `Built personalized blueprint (${matchedDomains.join(", ")})${refinedByAi ? " with Gemini" : " locally"}. Compiling today's edition…`
      );
      await compileWithBlueprint(fused, true, Boolean(blueprint));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const handleImportHistoryFile = async (file: File) => {
    if (!file) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg("Analyzing history / bookmarks 100% locally in your browser (zero upload)…");
    try {
      const analysis = await analyzeHistoryFile(file, {
        catalog,
        existingBlueprint: blueprint,
      });
      setHistoryPreview(analysis);
      setStatusMsg(
        `Scanned ${analysis.totalScanned} entries from ${analysis.sourceLabel} locally (${analysis.filteredPrivateCount} private/auth URLs stripped). Review detected interests below!`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAnalyzePastedHistory = (rawText: string) => {
    const clean = rawText.trim();
    if (!clean) return;
    setErrorMsg(null);
    const { format, items } = parseHistoryText(clean, "pasted.txt");
    const analysis = analyzeHistoryItems(items, format, {
      catalog,
      existingBlueprint: blueprint,
    });
    setHistoryPreview(analysis);
    setStatusMsg(
      `Analyzed ${analysis.keptCount} pasted item(s) locally. Review detected topics, locations & background below!`
    );
  };

  const handleApplyHistoryBlueprint = (nextBp: Blueprint) => {
    setBlueprint(nextBp);
    setTheme(nextBp.presentation.theme);
    setSignalSummary((prev) => ({
      ...prev,
      hasHistory: true,
      historyLabel: historyPreview?.sourceLabel || "Reading History",
      educationLevel: nextBp.profile.education_level || prev.educationLevel,
      rootsCountry: nextBp.profile.roots_country || prev.rootsCountry,
    }));
    setHistoryPreview(null);
    setSharedBanner(null);
    setStatusMsg(
      `Merged reading history into your dossier (${nextBp.sections.length} sections + ${
        nextBp.editorial.ecosystem_lenses?.length || 0
      } ecosystem lens(es)). Tune your lenses below or click "Build My Newspaper →"!`
    );
  };

  const handleTogglePassiveTracking = async (enabled: boolean) => {
    const next = await setPassiveTrackingEnabled(enabled);
    setTasteProfile(next);
    setStatusMsg(
      enabled
        ? "In-app reading history learning enabled (stored locally in IndexedDB only)."
        : "In-app reading history learning paused."
    );
  };

  const handleClearReadingHistory = async () => {
    const next = await clearReadingHistory();
    setTasteProfile(next);
    setStatusMsg("Cleared your local in-app reading history and learned topic weights.");
  };

  const handleArticleRead = useCallback(
    (article: EditionArticle, section: EditionSection, opts?: { openedSource?: boolean }) => {
      void recordArticleRead(article, section, opts).then((next) => setTasteProfile(next));
    },
    []
  );

  const handleArticleDwell = useCallback(
    (article: EditionArticle, section: EditionSection, dwellMs: number) => {
      void recordArticleDwell(article, section, dwellMs).then((next) => setTasteProfile(next));
    },
    []
  );

  const handleSectionVisit = useCallback((section: EditionSection) => {
    void recordSectionVisit(section).then((next) => setTasteProfile(next));
  }, []);

  const handleQuickPersonalizeBeforeExport = useCallback(
    async (nextBlueprint: Blueprint): Promise<Edition> => {
      setBusy(true);
      setErrorMsg(null);
      try {
        await pushSnapshot(activeBlueprint, "Pre-export personalization");
        await saveBlueprint(nextBlueprint);
        setBlueprint(nextBlueprint);
        setTheme(nextBlueprint.presentation.theme);
        await setSetting("active_theme", nextBlueprint.presentation.theme);
        setSnapshots(await listSnapshots());
        const { edition: compiled } = await runFreshOnOpen(nextBlueprint, {
          apiKey: apiKey || undefined,
          forceRebuild: true,
        });
        setEdition(compiled);
        setStatusMsg("Personalized and refreshed your edition for export!");
        return compiled;
      } finally {
        setBusy(false);
      }
    },
    [activeBlueprint, apiKey]
  );

  const handleExportState = async () => {
    const exported = await exportAllState();
    const blob = new Blob([JSON.stringify(exported, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `morning-gazette-state-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setStatusMsg("Exported all IndexedDB blueprints, snapshots, editions, and taste profile.");
  };

  const handleImportStateFile = async (file: File) => {
    setErrorMsg(null);
    try {
      const text = await file.text();
      const { importedCounts } = await importAllState(text);
      const [restoredBp, restoredSnaps, restoredTaste, restoredEds] = await Promise.all([
        getBlueprint(),
        listSnapshots(),
        getTasteProfile(),
        listEditions(),
      ]);
      if (restoredBp) {
        setBlueprint(restoredBp);
        setTheme(restoredBp.presentation.theme);
      }
      if (restoredEds.length > 0) {
        setEdition(restoredEds[0]);
      }
      setSnapshots(restoredSnaps);
      setTasteProfile(restoredTaste);
      setStatusMsg(
        `Imported local state (${importedCounts.blueprints} blueprint, ${importedCounts.editions} editions, ${importedCounts.snapshots} snapshots).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleResetLocal = async () => {
    if (
      typeof window !== "undefined" &&
      typeof window.confirm === "function" &&
      !window.confirm("Reset all local Morning Gazette profile data, saved editions, trial state, and preferences on this device?")
    ) {
      return;
    }
    await clearAllState();
    clearHouseTrialBuild();
    clearLiveSignalsPrefetchCache();
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const toRemove: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith("mg_")) toRemove.push(k);
        }
        for (const k of toRemove) window.localStorage.removeItem(k);
      }
      if (typeof window !== "undefined" && window.sessionStorage) {
        const sRemove: string[] = [];
        for (let i = 0; i < window.sessionStorage.length; i += 1) {
          const k = window.sessionStorage.key(i);
          if (k && k.startsWith("mg_")) sRemove.push(k);
        }
        for (const k of sRemove) window.sessionStorage.removeItem(k);
      }
    } catch {
      // ignore storage errors
    }
    setBlueprint(null);
    setSnapshots([]);
    setTasteProfile(createEmptyTasteProfile());
    setApiKey("");
    setSharedBanner(null);
    setErrorMsg(null);
    setShowStudio(false);
    setShowBuilderPage(false);
    setSampleOverlayMode(null);

    // Return user cleanly to the first page showing a fresh default paper
    const defaultDemo = demos[0] || FALLBACK_DEMOS[0];
    if (defaultDemo) {
      const cached = demoCacheRef.current[defaultDemo.id];
      if (cached) {
        setEdition(cached);
        setActiveDemoIndex(0);
      } else {
        try {
          const resp = await fetch(defaultDemo.file);
          if (resp.ok) {
            const demoEdition = (await resp.json()) as Edition;
            demoCacheRef.current[defaultDemo.id] = demoEdition;
            setEdition(demoEdition);
            setActiveDemoIndex(0);
          } else {
            setEdition(null);
          }
        } catch {
          setEdition(null);
        }
      }
    } else {
      setEdition(null);
    }
    setStatusMsg("Local data & trial session reset — back on the front page.");
  };

  const handleApplyBlueprint = useCallback(
    async (nextBlueprint: Blueprint, summary: string) => {
      setBusy(true);
      setErrorMsg(null);
      try {
        await pushSnapshot(activeBlueprint, summary);
        await saveBlueprint(nextBlueprint);
        setBlueprint(nextBlueprint);
        setTheme(nextBlueprint.presentation.theme);
        await setSetting("active_theme", nextBlueprint.presentation.theme);
        setSnapshots(await listSnapshots());

        try {
          const { edition: compiled } = await runFreshOnOpen(nextBlueprint, {
            apiKey: apiKey || undefined,
            forceRebuild: true,
          });
          setEdition(compiled);
          setStatusMsg(`Applied blueprint edit: ${summary}. Recompiled today's edition.`);
        } catch {
          setStatusMsg(
            `Applied blueprint edit: ${summary}. (Saved to IndexedDB; rebuild when daily_pool.json is available.)`
          );
        }
      } finally {
        setBusy(false);
      }
    },
    [activeBlueprint, apiKey]
  );

  const handleUndoLastPatch = useCallback(async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const snap = await popSnapshot();
      if (!snap) {
        setStatusMsg("No blueprint snapshot available to undo.");
        return;
      }
      await saveBlueprint(snap.blueprint);
      setBlueprint(snap.blueprint);
      setTheme(snap.blueprint.presentation.theme);
      await setSetting("active_theme", snap.blueprint.presentation.theme);
      setSnapshots(await listSnapshots());

      try {
        const { edition: compiled } = await runFreshOnOpen(snap.blueprint, {
          apiKey: apiKey || undefined,
          forceRebuild: true,
        });
        setEdition(compiled);
        setStatusMsg(`Undid "${snap.summary}" and restored prior edition.`);
      } catch {
        setStatusMsg(`Undid "${snap.summary}" and restored prior blueprint.`);
      }
    } finally {
      setBusy(false);
    }
  }, [apiKey]);

  const renderArticleActions = useCallback(
    (article: EditionArticle, section: EditionSection) => {
      const liked = isArticleLiked(article.uid, tasteProfile);
      const skipped = isArticleSkipped(article.uid, tasteProfile);
      const muted = isSourceMutedInProfile(article.source, tasteProfile);
      return (
        <div className="taste-actions">
          <button
            type="button"
            className={`btn btn-sm ${liked ? "btn-dark" : ""}`}
            onClick={async () => {
              const next = await recordMoreLikeThis(article, section);
              setTasteProfile(next);
              setStatusMsg(`Saved signal: more like "${article.box_headline}".`);
            }}
          >
            {liked ? "✓ Liked" : "More like this"}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${skipped ? "btn-dark" : ""}`}
            onClick={async () => {
              const next = await recordSkipTopic(article, section);
              setTasteProfile(next);
              setStatusMsg(`Saved signal: skip similar topic.`);
            }}
          >
            {skipped ? "✓ Skipped" : "Skip topic"}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${muted ? "btn-dark" : ""}`}
            disabled={muted}
            onClick={async () => {
              const next = await recordMuteSource(article.source);
              setTasteProfile(next);
              setStatusMsg(`Muted "${article.source}" in taste profile (applied on next compile).`);
            }}
          >
            {muted ? `Muted ${article.source}` : "Mute source"}
          </button>
        </div>
      );
    },
    [tasteProfile]
  );

  if (booting) {
    return (
      <div className="app-shell" data-theme={theme}>
        <div className="boot-splash">
          <div className="kicker">Loading Local Edition</div>
          <h1 style={{ margin: "6px 0 0 0", letterSpacing: "0.06em" }}>THE MORNING GAZETTE</h1>
          <p className="landing-muted" style={{ marginTop: 10 }}>
            {bootProgress}
          </p>
          {bootSlow && (
            <div style={{ display: "flex", gap: 8, justifyContent: "center", marginTop: 16, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-sm btn-dark"
                onClick={() => {
                  compileRunIdRef.current += 1;
                  setBgRefreshing(false);
                  setShowStudio(true);
                  setBooting(false);
                }}
              >
                Open Setup
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleHardResetCache()}
              >
                ↻ Reset Local Cache
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const pressroomOverlayNode = pressroomOpen ? (
    <div data-theme={theme}>
      <EditorialPressroomOverlay
        readerName={pressroomBlueprint?.profile.name || blueprint?.profile.name || "You"}
        blueprint={pressroomBlueprint}
        inputChannels={pressroomChannels}
        events={pressroomEvents}
        statusMessage={pressroomStatus}
        readyEdition={pressroomReadyEdition}
        errorMessage={pressroomError}
        onEnterPaper={() => {
          clearReviewReplayTimers();
          setPressroomOpen(false);
          setPressroomError(null);
          setShowBuilderPage(false);
          setShowStudio(false);
          setSampleOverlayMode(null);
        }}
        onCancel={() => {
          compileRunIdRef.current += 1;
          clearReviewReplayTimers();
          setBusy(false);
          setPressroomOpen(false);
          setPressroomError(null);
          if (pressroomReturnToBuilder) {
            setShowBuilderPage(true);
          }
        }}
      />
    </div>
  ) : null;

  if (showBuilderPage) {
    return (
      <div className="app-shell" data-theme={theme}>
        {pressroomOverlayNode}
        <PersonalPaperBuilder
          catalog={catalog}
          existingBlueprint={blueprint}
          apiKey={apiKey}
          theme={theme}
          busy={busy}
          onBack={() => setShowBuilderPage(false)}
          onThemeChange={handleThemeChange}
          onSaveApiKey={handleSaveApiKey}
          onBuildAndSave={async (builtBp, channels) => {
            setSampleOverlayMode(null);
            await compileWithBlueprint(builtBp, true, Boolean(blueprint), undefined, {
              showPressroom: true,
              inputChannels: channels || {
                description: true,
                aiPrompt: false,
                resumePdf: false,
                quickBoosters: false,
              },
              returnToBuilderOnCancel: true,
            });
          }}
        />
      </div>
    );
  }

  if (!showStudio && edition) {
    const activeSampleDemo = demos[activeDemoIndex] || demos[0];
    if (sampleOverlayMode === "select" && edition.is_demo && activeSampleDemo) {
      return (
        <SampleLandingOverlay
          mode="select"
          demo={activeSampleDemo}
          edition={edition}
          totalDemos={demos.length}
          shufflesLeft={sampleShufflesLeft}
          onRandomize={() => void handleRandomizeOnLanding()}
          onStartReveal={() => {
            setSampleRevealFast(false);
            setSampleOverlayMode("reveal");
          }}
          onEnterPaper={() => setSampleOverlayMode(null)}
          onSkipToPersonalSetup={() => {
            setSampleOverlayMode(null);
            setShowBuilderPage(true);
          }}
        />
      );
    }
    const isReviewMode = Boolean(reviewBundle);
    const reviewMeanScore =
      reviewBundle && reviewBundle.items.length > 0
        ? (() => {
            const nums = reviewBundle.items
              .map((it) => it.breakdown.total)
              .filter((n): n is number => n !== null);
            return nums.length > 0
              ? nums.reduce((a, b) => a + b, 0) / nums.length
              : null;
          })()
        : null;

    return (
      <div className="app-shell">
        {pressroomOverlayNode}
        {reviewBundle && activeReviewItem && !reviewStripDismissed && (
          <section
            className="mg-eval-review-strip no-print"
            aria-label="10-Persona Eval Review Switcher"
          >
            <div className="mg-eval-review-inner">
              <div className="mg-eval-review-head">
                <div className="mg-eval-review-title-group">
                  <span className="mg-eval-review-kicker">
                    EVAL REVIEW · {reviewBundle.runLabel.toUpperCase()}
                  </span>
                  <span className="mg-eval-review-summary">
                    {reviewBundle.items.length} Personas
                    {reviewMeanScore !== null ? ` · Mean ${reviewMeanScore.toFixed(1)}/100` : ""}
                  </span>
                </div>
                <div className="mg-eval-review-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-dark"
                    onClick={() => handleReplayReviewPressroom(activeReviewItem)}
                  >
                    ▶ Replay Pressroom Animation
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label="Dismiss review strip"
                    onClick={() => setReviewStripDismissed(true)}
                  >
                    ✕ Hide Strip
                  </button>
                </div>
              </div>

              <div className="mg-eval-pills" role="tablist" aria-label="Evaluated personas">
                {reviewBundle.items.map((item, idx) => {
                  const isActive = idx === activeReviewIndex;
                  const scoreStr =
                    item.breakdown.total !== null
                      ? `${fmtReviewNum(item.breakdown.total)}/${item.breakdown.max_possible}`
                      : "—";
                  const deltaVsMuse =
                    item.muse_baseline !== null && item.breakdown.total !== null
                      ? item.breakdown.total - item.muse_baseline
                      : null;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`mg-eval-pill ${isActive ? "is-active" : ""}`}
                      onClick={() => {
                        setActiveReviewIndex(idx);
                        setEdition(item.edition);
                        setSampleOverlayMode(null);
                        setStatusMsg(null);
                        try {
                          window.scrollTo({ top: 0, behavior: "auto" });
                        } catch {
                          // ignore
                        }
                      }}
                    >
                      <span className="mg-eval-pill-main">
                        <strong>{item.short_label}</strong> · {scoreStr}
                      </span>
                      {item.muse_baseline !== null && (
                        <span className="mg-eval-pill-muse">
                          vs {item.muse_baseline}
                          {deltaVsMuse !== null
                            ? ` (${deltaVsMuse >= 0 ? "+" : ""}${deltaVsMuse.toFixed(1)})`
                            : ""}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="mg-eval-breakdown">
                <span className="mg-eval-breakdown-persona">
                  <strong>{activeReviewItem.title}</strong>
                  {activeReviewItem.locationTag ? ` · ${activeReviewItem.locationTag}` : ""}
                </span>
                <span className="mg-eval-breakdown-metrics">
                  Rel <strong>{fmtReviewNum(activeReviewItem.breakdown.rel)}</strong>/30 · Bio{" "}
                  <strong>{fmtReviewNum(activeReviewItem.breakdown.bio)}</strong>/20 · Fresh{" "}
                  <strong>{fmtReviewNum(activeReviewItem.breakdown.fresh)}</strong>/20 · Excl{" "}
                  <strong>{fmtReviewNum(activeReviewItem.breakdown.excl)}</strong>/10 · Trust{" "}
                  <strong>{fmtReviewNum(activeReviewItem.breakdown.trust)}</strong>/10 · IC{" "}
                  <strong>{fmtReviewNum(activeReviewItem.breakdown.ic)}</strong>/10
                  {activeReviewItem.gatesPassed !== null && (
                    <span
                      className={`mg-eval-gate-pill ${
                        activeReviewItem.gatesPassed ? "is-pass" : "is-fail"
                      }`}
                    >
                      {activeReviewItem.gatesPassed
                        ? "✓ PASS"
                        : `✕ ${activeReviewItem.failedGates.join(", ") || "FAIL"}`}
                    </span>
                  )}
                </span>
              </div>
            </div>
          </section>
        )}
        {sampleOverlayMode === "reveal" && edition.is_demo && activeSampleDemo && (
          <EditorialPressroomOverlay
            readerName={activeSampleDemo.readerName || activeSampleDemo.title}
            blueprint={activeBlueprint}
            inputChannels={{
              description: true,
              aiPrompt: false,
              resumePdf: Boolean(activeSampleDemo.employer),
              quickBoosters: Boolean(activeSampleDemo.cities?.length),
            }}
            events={[
              {
                stage: "context",
                message: `Curating ${activeSampleDemo.readerName || activeSampleDemo.title}'s sample edition…`,
                channels: [
                  activeSampleDemo.role || activeSampleDemo.title,
                  ...(activeSampleDemo.cities || []).slice(0, 2),
                ].filter(Boolean),
              },
              {
                stage: "keywords",
                message: "Captured beats, cities & watchlist signals",
                keywords: [
                  activeSampleDemo.field || "",
                  ...(activeSampleDemo.cities || []),
                  ...(activeSampleDemo.watchlist || []).slice(0, 4),
                ].filter(Boolean),
              },
              ...edition.sections
                .flatMap((s) =>
                  s.articles.slice(0, 2).map((a) => ({
                    stage: "wire_item" as const,
                    message: `${a.source}: ${a.box_headline}`,
                    wireItem: {
                      title: a.box_headline,
                      source: a.source,
                      beat: s.title,
                    },
                  }))
                )
                .slice(0, 6),
              ...edition.sections.map((s) => ({
                stage: "section_done" as const,
                sectionTitle: s.title,
                message: `Typeset ${s.title} (${s.articles.length} stories)`,
              })),
              {
                stage: "front_done",
                frontHeadline: edition.editors_brief.headline,
                message: `Front Page ready: ${edition.editors_brief.headline}`,
              },
            ]}
            statusMessage="Personal sample edition ready."
            readyEdition={edition}
            errorMessage={null}
            onEnterPaper={() => setSampleOverlayMode(null)}
          />
        )}
        {statusMsg && (
          <div className="no-print main-container" style={{ paddingBottom: 0 }}>
            <div
              className="status-banner"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <span>{statusMsg}</span>
              <button type="button" className="btn btn-sm" onClick={() => setStatusMsg(null)}>
                Dismiss
              </button>
            </div>
          </div>
        )}
        <BroadsheetView
          key={reviewBundle && activeReviewItem ? `review-${activeReviewItem.id}` : "live"}
          edition={edition}
          blueprint={activeBlueprint}
          tasteProfile={isReviewMode ? undefined : tasteProfile}
          theme={theme}
          onThemeChange={isReviewMode ? (nextTheme) => setTheme(nextTheme) : handleThemeChange}
          audioStyle={activeBlueprint.presentation.audio_style || "executive_5m"}
          apiKey={isReviewMode ? "" : apiKey}
          verifiedModel={isReviewMode ? "" : verifiedModel}
          isRefreshing={busy || bgRefreshing}
          onBackToSetup={
            isReviewMode
              ? undefined
              : () => {
                  setStudioTab("start");
                  setShowStudio(true);
                }
          }
          onStartPersonalOnboarding={
            isReviewMode
              ? undefined
              : () => {
                  setShowBuilderPage(true);
                }
          }
          demos={isReviewMode ? undefined : demos}
          activeDemoId={isReviewMode ? undefined : edition.demo_id || demos[activeDemoIndex]?.id}
          onSelectDemo={isReviewMode ? undefined : handleOpenDemo}
          onQuickBuildFromSentences={isReviewMode ? undefined : handleQuickBuildFromSentences}
          onSaveStyle={isReviewMode ? undefined : handleSaveStyle}
          onShuffleDemo={
            isReviewMode ? undefined : demos.length > 1 ? handleShuffleDemo : undefined
          }
          shufflesLeft={isReviewMode ? undefined : sampleShufflesLeft}
          nextDemoLabel={
            isReviewMode
              ? undefined
              : demos.length > 1
                ? demos[(activeDemoIndex + 1) % demos.length]?.title
                : undefined
          }
          onOpenAiKeySetup={
            isReviewMode
              ? undefined
              : () => {
                  setStudioTab("ai");
                  setShowStudio(true);
                }
          }
          onSaveApiKeyInline={
            isReviewMode
              ? undefined
              : async (newKey) => {
                  const trimmed = sanitizeApiKey(newKey);
                  const targetBp = blueprint || activeBlueprint;
                  if (!trimmed) {
                    await handleSaveApiKey("");
                    await compileWithBlueprint(targetBp, true, false, "");
                    return;
                  }
                  const check = await testAiApiKey(trimmed);
                  if (!check.ok) {
                    setErrorMsg(check.message);
                    return;
                  }
                  await handleSaveApiKey(trimmed, check.model);
                  await compileWithBlueprint(targetBp, true, false, trimmed);
                }
          }
          onClearEditionCache={isReviewMode ? undefined : handleClearEditionCache}
          onHardResetCache={isReviewMode ? undefined : handleHardResetCache}
          onChangePoliticsBusiness={
            !isReviewMode && blueprint && !edition.is_demo
              ? handleChangePoliticsBusiness
              : undefined
          }
          onChangeMood={
            !isReviewMode && blueprint && !edition.is_demo ? handleChangeMood : undefined
          }
          onSaveEditorNote={
            !isReviewMode && blueprint && !edition.is_demo ? handleSaveEditorNote : undefined
          }
          onUpdateTopicMix={
            !isReviewMode && blueprint && !edition.is_demo ? handleUpdateTopicMix : undefined
          }
          onToggleFollowPodcast={isReviewMode ? undefined : handleToggleFollowPodcast}
          onMutePodcastShow={isReviewMode ? undefined : handleMutePodcastShow}
          onOpenShare={
            isReviewMode
              ? undefined
              : () => {
                  setStudioTab("share");
                  setShowStudio(true);
                }
          }
          onRefreshEdition={
            !isReviewMode && blueprint && !edition.is_demo
              ? async () => {
                  await compileWithBlueprint(blueprint, true, false);
                }
              : undefined
          }
          onQuickPersonalizeForExport={
            !isReviewMode && !edition.is_demo ? handleQuickPersonalizeBeforeExport : undefined
          }
          editorBarSlot={
            isReviewMode ? undefined : (
              <AskEditorBar
                blueprint={activeBlueprint}
                catalog={catalog}
                apiKey={apiKey}
                snapshotCount={snapshots.length}
                lastSnapshotSummary={snapshots[0]?.summary}
                busy={busy}
                onApplyBlueprint={handleApplyBlueprint}
                onUndoLastPatch={handleUndoLastPatch}
              />
            )
          }
          sundayCheckInSlot={
            isReviewMode ? undefined : (
              <SundayCheckIn
                blueprint={activeBlueprint}
                tasteProfile={tasteProfile}
                catalog={catalog}
                busy={busy}
                onApplyBlueprint={handleApplyBlueprint}
                onMarkCheckedIn={async (dateIso) => {
                  const next = await markSundayCheckInSeen(dateIso);
                  setTasteProfile(next);
                }}
              />
            )
          }
          renderArticleActions={isReviewMode ? undefined : renderArticleActions}
          onArticleRead={isReviewMode ? undefined : handleArticleRead}
          onArticleDwell={isReviewMode ? undefined : handleArticleDwell}
          onSectionVisit={isReviewMode ? undefined : handleSectionVisit}
          onAcceptSuggestion={handleAcceptSuggestion}
          onRejectSuggestion={handleRejectSuggestion}
        />
        {!isReviewMode && (
          <QuickPersonalizeSheet
            open={quickPersonalizeOpen}
            onClose={() => setQuickPersonalizeOpen(false)}
            catalog={catalog}
            currentBlueprint={blueprint}
            isPersonalized={Boolean(blueprint && !edition.is_demo)}
            apiKey={apiKey}
            busy={busy}
            onParsePdf={handleFirstRunParsePdf}
            onParseAiContext={handleFirstRunParseAiContext}
            onApplyBlueprint={(bp) => compileWithBlueprint(bp, true, Boolean(blueprint))}
            onSaveApiKey={handleSaveApiKey}
            onForgetMe={handleResetLocal}
          />
        )}
      </div>
    );
  }

  // First-time visitor landing page (focused, low-friction, zero studio clutter)
  if (!blueprint && !showStudio) {
    return (
      <div className="app-shell" data-theme={theme}>
        {pressroomOverlayNode}
        <main className="main-container">
          {errorMsg && (
            <div className="status-banner" style={{ borderStyle: "double" }}>
              {errorMsg}
            </div>
          )}
          <FirstRunLanding
            catalog={catalog}
            demos={demos}
            apiKey={apiKey}
            busy={busy}
            externalBlueprint={historyPreview ? historyPreview.suggestedBlueprint : null}
            externalNotice={sharedBanner}
            onParsePdf={handleFirstRunParsePdf}
            onParseAiContext={handleFirstRunParseAiContext}
            onSaveApiKey={handleSaveApiKey}
            onFinishAndBuild={(bp, keyOverride, modelHint) => {
              if (modelHint) {
                setVerifiedModel(modelHint);
                void setSetting("verified_ai_model", modelHint);
              }
              return compileWithBlueprint(bp, true, false, keyOverride);
            }}
            onOpenDemo={handleOpenDemo}
            onHardResetCache={handleHardResetCache}
          />
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell" data-theme={theme}>
      {pressroomOverlayNode}
      <header className="topbar">
        <div className="topbar-inner">
          <span className="brand-btn" style={{ cursor: "default" }}>
            THE MORNING GAZETTE
          </span>
          <div className="nav-actions">
            {edition && (
              <button
                type="button"
                className="btn btn-sm btn-dark"
                onClick={() => setShowStudio(false)}
              >
                Return to Edition →
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setStudioTab("share")}
            >
              Share With Friends
            </button>
            <button type="button" className="btn btn-sm" onClick={handleExportState}>
              Export JSON
            </button>
          </div>
        </div>
      </header>

      <main className="main-container">
        {statusMsg && (
          <div
            className="status-banner"
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <span>{statusMsg}</span>
            <button type="button" className="btn btn-sm" onClick={() => setStatusMsg(null)}>
              Dismiss
            </button>
          </div>
        )}
        {errorMsg && (
          <div className="status-banner" style={{ borderStyle: "double" }}>
            {errorMsg}
          </div>
        )}

        <PersonalizationStudio
          blueprint={activeBlueprint}
          catalog={catalog}
          demos={demos}
          apiKey={apiKey}
          refineWithAi={refineWithAi}
          busy={busy}
          initialTab={studioTab}
          hasActiveEdition={Boolean(edition)}
          edition={edition}
          sharedBanner={sharedBanner}
          historyPreview={historyPreview}
          tasteProfile={tasteProfile}
          signalSummary={signalSummary}
          onSaveAndCompile={(next) => compileWithBlueprint(next, true, Boolean(blueprint))}
          onThemePreview={(t) => setTheme(t)}
          onSaveApiKey={handleSaveApiKey}
          onClearApiKey={handleClearApiKey}
          onToggleRefineWithAi={setRefineWithAi}
          onOpenDemo={handleOpenDemo}
          onImportPdf={handlePdfFile}
          onImportHistoryFile={handleImportHistoryFile}
          onAnalyzePastedHistory={handleAnalyzePastedHistory}
          onApplyHistoryBlueprint={handleApplyHistoryBlueprint}
          onDismissHistoryPreview={() => setHistoryPreview(null)}
          onTogglePassiveTracking={handleTogglePassiveTracking}
          onClearReadingHistory={handleClearReadingHistory}
          onBuildFromBio={(bio, name) => handleAutoFillFromBio(bio, name, true)}
          onAutoFillStudioFromBio={(bio, name) => handleAutoFillFromBio(bio, name, false)}
          onExportJson={handleExportState}
          onImportJson={handleImportStateFile}
          onResetAll={handleResetLocal}
          onCancel={edition ? () => setShowStudio(false) : undefined}
        />
      </main>
    </div>
  );
};

export default App;
