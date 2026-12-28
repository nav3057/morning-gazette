import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createDefaultBlueprint,
  type AudioStyle,
  type Blueprint,
  type Edition,
  type EditionArticle,
  type EditionSection,
  type EditorialMood,
  type EditorialTone,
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
import { runFreshOnOpen } from "./engine/pipeline";
import {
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
  const [sampleRevealFast, setSampleRevealFast] = useState<boolean>(false);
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
  const [historyPreview, setHistoryPreview] = useState<HistoryAnalysisResult | null>(null);
  const [signalSummary, setSignalSummary] = useState<FusedSignalSummary>({
    hasResume: false,
    hasHistory: false,
    hasBio: false,
  });
  const compileRunIdRef = useRef<number>(0);
  const demoCacheRef = useRef<Record<string, Edition>>({});

  const activeBlueprint = useMemo(() => {
    if (blueprint) return blueprint;
    if (edition) return blueprintFromEdition(edition);
    return createDefaultBlueprint();
  }, [blueprint, edition]);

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
              const { edition: sharedEd } = await runFreshOnOpen(sharedBp, {
                apiKey: effectiveBootKey || undefined,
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
            try {
              const { edition: fresh, fromCache, poolError } = await runFreshOnOpen(savedBp, {
                apiKey: effectiveBootKey || undefined,
                onProgress: (msg) => {
                  if (compileRunIdRef.current !== runId) return;
                  setBootProgress(msg);
                  if (cachedLatest) {
                    setStatusMsg(`✨ ${msg} (you can read while it updates)`);
                  }
                },
                onInterimEdition: (interim) => {
                  if (compileRunIdRef.current !== runId) return;
                  if (!cachedLatest) {
                    setEdition(interim);
                    setShowStudio(false);
                    setBooting(false);
                  }
                  setStatusMsg(
                    "✨ Showing fast local draft — AI Editor polishing today's briefing in the background…"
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
                      ? `Key issue: ${fresh.llm_error}`
                      : `Compiled fresh edition (${fresh.date}) locally.`
                );
              }
            } catch {
              if (compileRunIdRef.current !== runId) return;
              if (!cachedLatest) {
                setShowStudio(true);
                setBooting(false);
              } else {
                setStatusMsg("Offline — showing your latest local edition.");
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
    apiKeyOverride?: string
  ) => {
    const runId = ++compileRunIdRef.current;
    setBusy(true);
    setBgRefreshing(false);
    setErrorMsg(null);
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
          }
        },
      });
      if (compileRunIdRef.current !== runId) return;
      setEdition(compiled);
      setShowStudio(false);
      setSharedBanner(null);
      if (compiled.llm_model) {
        setVerifiedModel(compiled.llm_model);
        writeStoredVerifiedMeta(compiled.llm_model, compiled.llm_provider || "");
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
      setErrorMsg(
        err instanceof Error
          ? `Blueprint saved! ${err.message}`
          : "Blueprint saved locally, but daily_pool.json could not be loaded."
      );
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
    const { blueprint: built } = await buildBlueprintFromResumeOrBio(text, {
      catalog,
      apiKey: apiKey || undefined,
      refineWithGemini: refineWithAi && Boolean(apiKey),
    });
    return built;
  };

  const handleFirstRunParseAiContext = async (rawText: string): Promise<Blueprint | null> => {
    if (!rawText.trim()) return null;
    const { blueprint: built } = parseAiContextResponse(rawText, { catalog });
    return built;
  };

  const handleQuickBuildFromSentences = async (
    sentences: string,
    stylePrefs?: { tone?: EditorialTone; theme?: ThemeMode; audio_style?: AudioStyle }
  ): Promise<void> => {
    const trimmed = sentences.trim();
    if (!trimmed) return;
    const { blueprint: built } = await buildBlueprintFromResumeOrBio(trimmed, {
      catalog,
      apiKey: apiKey || undefined,
      refineWithGemini: refineWithAi && Boolean(apiKey),
    });
    if (stylePrefs) {
      if (stylePrefs.tone) built.editorial.tone = stylePrefs.tone;
      if (stylePrefs.theme) built.presentation.theme = stylePrefs.theme;
      if (stylePrefs.audio_style) built.presentation.audio_style = stylePrefs.audio_style;
    }
    await compileWithBlueprint(built, true, Boolean(blueprint));
  };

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
    setStatusMsg("Your newspaper style has been saved to this browser.");
    if (blueprint && edition && !edition.is_demo) {
      await compileWithBlueprint(updated, true, true);
    }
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
    await compileWithBlueprint(next, true, Boolean(blueprint));
  };

  const handleChangeMood = async (mood: EditorialMood) => {
    const next = structuredClone(activeBlueprint);
    next.editorial.mood = mood;
    await compileWithBlueprint(next, true, false);
  };

  const handleSaveEditorNote = async (note: string) => {
    const next = structuredClone(activeBlueprint);
    const trimmed = note.trim().slice(0, 240);
    if (trimmed) {
      next.editorial.editor_note = trimmed;
    } else {
      delete next.editorial.editor_note;
    }
    await compileWithBlueprint(next, true, false);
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
    await compileWithBlueprint(next, true, Boolean(blueprint));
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
      !window.confirm("Reset all local Morning Gazette profile data, saved editions, and preferences on this device?")
    ) {
      return;
    }
    await clearAllState();
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const toRemove: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith("mg_")) toRemove.push(k);
        }
        for (const k of toRemove) window.localStorage.removeItem(k);
      }
    } catch {
      // ignore storage errors
    }
    setBlueprint(null);
    setSnapshots([]);
    setTasteProfile(createEmptyTasteProfile());
    setEdition(null);
    setApiKey("");
    setSharedBanner(null);
    setShowStudio(true);
    setStudioTab("start");
    setStatusMsg("Cleared all local IndexedDB data on this device.");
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

  if (showBuilderPage) {
    return (
      <PersonalPaperBuilder
        catalog={catalog}
        existingBlueprint={blueprint}
        apiKey={apiKey}
        theme={theme}
        busy={busy}
        onBack={() => setShowBuilderPage(false)}
        onThemeChange={handleThemeChange}
        onSaveApiKey={handleSaveApiKey}
        onBuildAndSave={async (builtBp) => {
          setShowBuilderPage(false);
          setSampleOverlayMode(null);
          await compileWithBlueprint(builtBp, true, Boolean(blueprint));
        }}
      />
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
    return (
      <div className="app-shell">
        {sampleOverlayMode === "reveal" && edition.is_demo && activeSampleDemo && (
          <SampleLandingOverlay
            mode="reveal"
            demo={activeSampleDemo}
            edition={edition}
            totalDemos={demos.length}
            shufflesLeft={sampleShufflesLeft}
            fast={sampleRevealFast}
            onRandomize={() => void handleShuffleDemo()}
            onStartReveal={() => setSampleOverlayMode("reveal")}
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
          edition={edition}
          blueprint={activeBlueprint}
          tasteProfile={tasteProfile}
          theme={theme}
          onThemeChange={handleThemeChange}
          audioStyle={activeBlueprint.presentation.audio_style || "executive_5m"}
          apiKey={apiKey}
          verifiedModel={verifiedModel}
          isRefreshing={busy || bgRefreshing}
          onBackToSetup={() => {
            setStudioTab("start");
            setShowStudio(true);
          }}
          onStartPersonalOnboarding={() => {
            setShowBuilderPage(true);
          }}
          demos={demos}
          activeDemoId={edition.demo_id || demos[activeDemoIndex]?.id}
          onSelectDemo={handleOpenDemo}
          onQuickBuildFromSentences={handleQuickBuildFromSentences}
          onSaveStyle={handleSaveStyle}
          onShuffleDemo={demos.length > 1 ? handleShuffleDemo : undefined}
          shufflesLeft={sampleShufflesLeft}
          nextDemoLabel={
            demos.length > 1 ? demos[(activeDemoIndex + 1) % demos.length]?.title : undefined
          }
          onOpenAiKeySetup={() => {
            setStudioTab("ai");
            setShowStudio(true);
          }}
          onSaveApiKeyInline={async (newKey) => {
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
          }}
          onClearEditionCache={handleClearEditionCache}
          onHardResetCache={handleHardResetCache}
          onChangePoliticsBusiness={
            blueprint && !edition.is_demo ? handleChangePoliticsBusiness : undefined
          }
          onChangeMood={blueprint && !edition.is_demo ? handleChangeMood : undefined}
          onSaveEditorNote={blueprint && !edition.is_demo ? handleSaveEditorNote : undefined}
          onUpdateTopicMix={blueprint && !edition.is_demo ? handleUpdateTopicMix : undefined}
          onToggleFollowPodcast={handleToggleFollowPodcast}
          onMutePodcastShow={handleMutePodcastShow}
          onOpenShare={() => {
            setStudioTab("share");
            setShowStudio(true);
          }}
          onRefreshEdition={
            blueprint && !edition.is_demo
              ? async () => {
                  await compileWithBlueprint(blueprint, true, false);
                }
              : undefined
          }
          onQuickPersonalizeForExport={
            !edition.is_demo ? handleQuickPersonalizeBeforeExport : undefined
          }
          editorBarSlot={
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
          }
          sundayCheckInSlot={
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
          }
          renderArticleActions={renderArticleActions}
          onArticleRead={handleArticleRead}
          onArticleDwell={handleArticleDwell}
          onSectionVisit={handleSectionVisit}
        />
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
      </div>
    );
  }

  // First-time visitor landing page (focused, low-friction, zero studio clutter)
  if (!blueprint && !showStudio) {
    return (
      <div className="app-shell" data-theme={theme}>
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
