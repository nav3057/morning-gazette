import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  createDefaultBlueprint,
  safeHttpUrl,
  type AudioStyle,
  type Blueprint,
  type Edition,
  type EditionArticle,
  type EditionSection,
  type EditorialMood,
  type EditorialTone,
  type InferredSuggestion,
  type PoliticsBusinessBias,
  type SectionEmphasis,
  type TasteProfile,
  type ThemeMode,
} from "../schema/blueprint";
import { resolveCitations } from "../engine/pipeline";
import {
  detectAiProvider,
  getProviderDisplayName,
  hasEffectiveAiAccess,
  testAiApiKey,
  type ApiKeyTestResult,
} from "../engine/geminiClient";
import { generateStoryDeepDive, type StoryDeepDiveResult } from "../engine/deepDive";
import { getAutoLearningSummary } from "../editor/tasteProfile";
import { MOOD_OPTIONS } from "../editor/moodEngine";
import { downloadEditionEpub } from "./epubExport";
import { KindleDeliveryModal, type KindleDeliveryTab } from "./KindleDeliveryModal";
import {
  compileMorningAudioScript,
  isLocalSpeechSupported,
  startLocalBrowserSpeech,
  synthesizeMorningAudioUrl,
} from "./audioPlayer";
import { PrintBroadsheet } from "./PrintBroadsheet";
import { FiniteEditionFooter } from "./FiniteEditionFooter";
import type { DemoOption } from "../personalize/studioPresets";

export type BroadsheetScreen =
  | { view: "front" }
  | { view: "hub" }
  | { view: "section"; slug: string }
  | { view: "stories"; slug: string }
  | { view: "article"; slug: string; index: number };

interface BroadsheetViewProps {
  edition: Edition;
  blueprint?: Blueprint;
  tasteProfile?: TasteProfile;
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  audioStyle: AudioStyle;
  apiKey?: string;
  verifiedModel?: string;
  onBackToSetup?: () => void;
  onStartPersonalOnboarding?: () => void;
  demos?: DemoOption[];
  activeDemoId?: string;
  onSelectDemo?: (demo: DemoOption) => void;
  onQuickBuildFromSentences?: (
    sentences: string,
    stylePrefs?: { tone?: EditorialTone; theme?: ThemeMode; audio_style?: AudioStyle }
  ) => Promise<void>;
  onSaveStyle?: (stylePrefs: {
    tone: EditorialTone;
    theme: ThemeMode;
    audio_style: AudioStyle;
  }) => Promise<void>;
  onShuffleDemo?: () => void;
  shufflesLeft?: number;
  nextDemoLabel?: string;
  onOpenAiKeySetup?: () => void;
  onSaveApiKeyInline?: (key: string) => Promise<void>;
  onChangePoliticsBusiness?: (bias: PoliticsBusinessBias) => Promise<void>;
  onChangeMood?: (mood: EditorialMood) => Promise<void>;
  onSaveEditorNote?: (note: string) => Promise<void>;
  onUpdateTopicMix?: (updates: Record<string, SectionEmphasis>) => Promise<void>;
  onToggleFollowPodcast?: (showName: string) => Promise<void>;
  onMutePodcastShow?: (showName: string) => Promise<void>;
  onClearEditionCache?: () => Promise<void>;
  onHardResetCache?: () => Promise<void>;
  onOpenShare?: () => void;
  onRefreshEdition?: () => void;
  onQuickPersonalizeForExport?: (nextBlueprint: Blueprint) => Promise<Edition>;
  isRefreshing?: boolean;
  /** M6 extension slots */
  editorBarSlot?: React.ReactNode;
  sundayCheckInSlot?: React.ReactNode;
  renderArticleActions?: (article: EditionArticle, section: EditionSection) => React.ReactNode;
  onArticleRead?: (
    article: EditionArticle,
    section: EditionSection,
    opts?: { openedSource?: boolean }
  ) => void;
  onArticleDwell?: (
    article: EditionArticle,
    section: EditionSection,
    dwellMs: number
  ) => void;
  onSectionVisit?: (section: EditionSection) => void;
  onAcceptSuggestion?: (suggestion: InferredSuggestion) => void | Promise<void>;
  onRejectSuggestion?: (id: string) => void | Promise<void>;
}

const AUDIO_STYLE_LABELS: Record<AudioStyle, string> = {
  executive_5m: "Executive",
  deep_dive_10m: "Deep Dive",
  cozy_5m: "Cozy",
  none: "Executive",
};

function formatWeatherEmoji(raw?: string): string {
  const s = (raw || "").trim().toLowerCase();
  if (!s) return "☀";
  if (s === "sun" || s === "clear" || s === "sunny") return "☀";
  if (s === "partly_cloudy" || s === "partly-cloudy" || s === "partly cloudy") return "⛅";
  if (s === "cloud" || s === "cloudy" || s === "overcast") return "☁";
  if (s === "rain" || s === "showers" || s === "drizzle") return "🌧";
  if (s === "snow" || s === "sleet") return "❄";
  if (s === "fog" || s === "mist" || s === "haze") return "🌫";
  if (s === "storm" || s === "thunderstorm") return "⛈";
  if (/^[a-z0-9_-]{3,}$/.test(s)) return "⛅";
  return raw || "☀";
}

function formatClockHHMM(iso?: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function isOutsideBubbleSection(sec: EditionSection): boolean {
  return sec.slug === "outside_bubble" || Boolean(sec.is_outside_bubble_section);
}

function formatPoolFreshness(iso?: string): {
  builtLabel: string;
  mastheadDate: string;
  isStale: boolean;
  ageHours: number;
} | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const d = new Date(ts);
  const ageHours = (Date.now() - ts) / 3_600_000;
  let builtLabel: string;
  let mastheadDate: string;
  try {
    builtLabel = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(d);
    mastheadDate = new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    }).format(d);
  } catch {
    builtLabel = d.toISOString();
    mastheadDate = d.toISOString().slice(0, 10);
  }
  return { builtLabel, mastheadDate, isStale: ageHours > 12, ageHours };
}

function formatShortStoryDate(iso?: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(ts));
  } catch {
    return iso.slice(0, 10);
  }
}

export const BroadsheetView: React.FC<BroadsheetViewProps> = ({
  edition,
  blueprint,
  tasteProfile,
  theme,
  onThemeChange,
  audioStyle,
  apiKey,
  verifiedModel,
  onBackToSetup,
  onStartPersonalOnboarding,
  demos,
  activeDemoId,
  onSelectDemo,
  onQuickBuildFromSentences: _onQuickBuildFromSentences,
  onSaveStyle: _onSaveStyle,
  onShuffleDemo,
  shufflesLeft,
  nextDemoLabel: _nextDemoLabel,
  onOpenAiKeySetup,
  onSaveApiKeyInline,
  onChangePoliticsBusiness,
  onChangeMood,
  onSaveEditorNote,
  onUpdateTopicMix,
  onToggleFollowPodcast,
  onMutePodcastShow,
  onClearEditionCache,
  onHardResetCache,
  onOpenShare,
  onRefreshEdition,
  onQuickPersonalizeForExport,
  isRefreshing,
  editorBarSlot,
  sundayCheckInSlot,
  renderArticleActions,
  onArticleRead,
  onArticleDwell,
  onSectionVisit,
  onAcceptSuggestion,
  onRejectSuggestion,
}) => {
  const [screen, setScreen] = useState<BroadsheetScreen>({ view: "front" });
  const [visitedSectionSlugs, setVisitedSectionSlugs] = useState<string[]>([]);
  const [largePrint, setLargePrint] = useState<boolean>(() => {
    try {
      return (
        typeof window !== "undefined" &&
        window.localStorage?.getItem("mg_large_print") === "true"
      );
    } catch {
      return false;
    }
  });
  const [acceptedSuggestionIds, setAcceptedSuggestionIds] = useState<string[]>([]);
  const [dismissedSuggestionIds, setDismissedSuggestionIds] = useState<string[]>([]);
  const [epubBusy, setEpubBusy] = useState(false);
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [expandedStoriesBySlug, setExpandedStoriesBySlug] = useState<Record<string, boolean>>({});
  const [sampleCtaTick, setSampleCtaTick] = useState(0);

  useEffect(() => {
    if (!edition.is_demo) return;
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) return;
    const iv = window.setInterval(() => {
      setSampleCtaTick((t) => t + 1);
    }, 2200);
    return () => window.clearInterval(iv);
  }, [edition.is_demo]);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioModel, setAudioModel] = useState<string | null>(null);
  const [showScript, setShowScript] = useState(false);
  const [showDeskDrawer, setShowDeskDrawer] = useState(false);
  const [revealHiddenWorldEvents, setRevealHiddenWorldEvents] = useState(false);
  const [studioUnlockConfirm, setStudioUnlockConfirm] = useState(false);
  const [inlineKeyInput, setInlineKeyInput] = useState(apiKey || "");
  const [inlineKeyBusy, setInlineKeyBusy] = useState(false);
  const [keyTestBusy, setKeyTestBusy] = useState(false);
  const [keyTestResult, setKeyTestResult] = useState<ApiKeyTestResult | null>(null);
  const [editorNoteDraft, setEditorNoteDraft] = useState(blueprint?.editorial.editor_note || "");
  const [editorNoteBusy, setEditorNoteBusy] = useState(false);
  const [deskMixDraft, setDeskMixDraft] = useState<Record<string, SectionEmphasis>>({});
  const [deskMixBusy, setDeskMixBusy] = useState(false);
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [speechRate, setSpeechRate] = useState<number>(1.05);
  const localSpeechStopRef = useRef<(() => void) | null>(null);
  const [copiedStoryAi, setCopiedStoryAi] = useState(false);

  // On-demand Page 5 Deep Dive state (cached per article UID)
  const [deepDiveMap, setDeepDiveMap] = useState<Record<string, StoryDeepDiveResult>>({});
  const [deepDiveLoadingUid, setDeepDiveLoadingUid] = useState<string | null>(null);

  // Pre-PDF / Pre-EPUB Optional Personalization Quick-Check Modal
  const [exportModalMode, setExportModalMode] = useState<null | "pdf" | "epub">(null);
  const [kindleModalOpen, setKindleModalOpen] = useState(false);
  const [kindleModalTab, setKindleModalTab] = useState<KindleDeliveryTab>("instant");
  const [expName, setExpName] = useState("");
  const [expResearchDepth, setExpResearchDepth] = useState(40);
  const [expTone, setExpTone] = useState<EditorialTone>("economist_sharp");
  const [expIncludeLocal, setExpIncludeLocal] = useState(false);
  const [expLensFocus, setExpLensFocus] = useState<1 | 2 | 3>(2);
  const [expBusy, setExpBusy] = useState(false);

  const effectiveBlueprint = blueprint ?? createDefaultBlueprint();
  const autoLearn = tasteProfile ? getAutoLearningSummary(tasteProfile) : null;
  const articleEnterRef = useRef<{
    article: EditionArticle;
    section: EditionSection;
    enteredAt: number;
  } | null>(null);

  const newsSections = (edition.sections || []).filter((s) => s.kind === "news");
  const podcastPulseSection = newsSections.find((s) => s.slug === "podcast_pulse");
  const favPodsLower = new Set(
    (effectiveBlueprint.editorial.favorite_podcasts || []).map((p) => p.toLowerCase())
  );
  const mutedPodsLower = new Set(
    (effectiveBlueprint.editorial.muted_podcasts || []).map((p) => p.toLowerCase())
  );

  // Reset per-edition reading progress whenever a new edition is compiled or switched
  useEffect(() => {
    setVisitedSectionSlugs([]);
    setDeepDiveMap({});
    setAcceptedSuggestionIds([]);
    setDismissedSuggestionIds([]);
  }, [edition.compiled_at, edition.blueprint_hash, edition.reader_name, edition.demo_id]);

  const handleToggleLargePrint = () => {
    setLargePrint((prev) => {
      const next = !prev;
      try {
        window.localStorage?.setItem("mg_large_print", next ? "true" : "false");
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  // Close Editorial Desk drawer on Escape key
  useEffect(() => {
    if (!showDeskDrawer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowDeskDrawer(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showDeskDrawer]);

  // Always scroll to top when navigating between sections, grids, or articles
  const screenSlug = "slug" in screen ? screen.slug : "";
  const screenIndex = "index" in screen ? screen.index : 0;
  useEffect(() => {
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo({ top: 0, behavior: "auto" });
    }
  }, [screen.view, screenSlug, screenIndex]);

  useEffect(() => {
    if (screen.view === "section" || screen.view === "stories" || screen.view === "article") {
      setVisitedSectionSlugs((prev) => (prev.includes(screen.slug) ? prev : [...prev, screen.slug]));
    }
  }, [screen]);

  const totalEditionStories = useMemo(
    () =>
      (edition.sections || [])
        .filter((s) => s.kind === "news")
        .reduce((acc, s) => acc + (s.articles?.length || 0), 0),
    [edition.sections]
  );
  const estReadMinutes = Math.max(4, Math.round(totalEditionStories * 0.75));
  const newsSectionsList = useMemo(
    () => (edition.sections || []).filter((s) => s.kind === "news"),
    [edition.sections]
  );
  const visitedNewsCount = useMemo(
    () => newsSectionsList.filter((s) => visitedSectionSlugs.includes(s.slug)).length,
    [newsSectionsList, visitedSectionSlugs]
  );
  const hasReachedEditionEnd =
    newsSectionsList.length > 0 &&
    newsSectionsList.every((s) => visitedSectionSlugs.includes(s.slug));

  useEffect(() => {
    setInlineKeyInput(apiKey || "");
  }, [apiKey]);

  useEffect(() => {
    setEditorNoteDraft(blueprint?.editorial.editor_note || "");
  }, [blueprint?.editorial.editor_note]);

  useEffect(() => {
    const map: Record<string, SectionEmphasis> = {};
    for (const s of effectiveBlueprint.sections) {
      map[s.slug] = s.emphasis || "auto";
    }
    setDeskMixDraft(map);
  }, [effectiveBlueprint.sections]);

  useEffect(() => {
    return () => {
      localSpeechStopRef.current?.();
      localSpeechStopRef.current = null;
    };
  }, []);

  const handleToggleLocalAudio = () => {
    if (localSpeaking) {
      localSpeechStopRef.current?.();
      localSpeechStopRef.current = null;
      setLocalSpeaking(false);
      return;
    }
    setAudioError(null);
    setLocalSpeaking(true);
    const ctrl = startLocalBrowserSpeech(compiledScript.scriptText, {
      rate: speechRate,
      onEnd: () => {
        setLocalSpeaking(false);
        localSpeechStopRef.current = null;
      },
      onError: (msg) => {
        setLocalSpeaking(false);
        setAudioError(msg);
      },
    });
    localSpeechStopRef.current = ctrl.stop;
  };

  const handleCopyStoryForExternalAi = async (art: EditionArticle, sec: EditionSection) => {
    const prompt = `Analyze this story from my Morning Gazette (${sec.title}) for me (${effectiveBlueprint.profile.role}, focused on ${effectiveBlueprint.profile.field}):\n\nHeadline: ${art.title}\nSource: ${art.source}\nSummary: ${(art.summary_paragraphs || []).join(" ")}\n\nGive me: (1) the underlying mechanism or business/policy reality, (2) second-order ripple effects on my industry, and (3) one sharp contrarian angle.`;
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedStoryAi(true);
      window.setTimeout(() => setCopiedStoryAi(false), 2400);
    } catch {
      // ignore clipboard errors
    }
  };

  useEffect(() => {
    setScreen({ view: "front" });
  }, [edition.date, edition.reader_name, edition.demo_id]);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  const openExportModal = (mode: "pdf" | "epub") => {
    setExpName(effectiveBlueprint.profile.name || edition.reader_name || "Reader");
    setExpResearchDepth(effectiveBlueprint.profile.research_depth ?? 40);
    setExpTone(effectiveBlueprint.editorial.tone || "economist_sharp");
    setExpIncludeLocal(effectiveBlueprint.sections.some((s) => s.slug === "local_news"));
    setExpLensFocus(effectiveBlueprint.editorial.ecosystem_lenses?.[0]?.focus ?? 2);
    setExportModalMode(mode);
  };

  const runDirectExport = async (mode: "pdf" | "epub", targetEdition: Edition = edition) => {
    setExportModalMode(null);
    if (mode === "pdf") {
      setTimeout(() => window.print(), 60);
      return;
    }
    setEpubBusy(true);
    try {
      await downloadEditionEpub(targetEdition);
    } finally {
      setEpubBusy(false);
    }
  };

  const handleApplyAndExport = async () => {
    if (!exportModalMode) return;
    const mode = exportModalMode;
    if (!onQuickPersonalizeForExport) {
      await runDirectExport(mode, edition);
      return;
    }
    setExpBusy(true);
    try {
      const nextBp = structuredClone(effectiveBlueprint);
      nextBp.profile.name = expName.trim() || "Reader";
      nextBp.profile.research_depth = expResearchDepth;
      nextBp.editorial.tone = expTone;
      if (nextBp.editorial.ecosystem_lenses?.length) {
        nextBp.editorial.ecosystem_lenses = nextBp.editorial.ecosystem_lenses.map((l) => ({
          ...l,
          focus: expLensFocus,
        }));
      }
      const hasLocal = nextBp.sections.some((s) => s.slug === "local_news");
      if (expIncludeLocal && !hasLocal && nextBp.sections.length < 12) {
        const cityLabel = nextBp.profile.cities
          .map((c) => c.name.split(",")[0].trim())
          .filter(Boolean)
          .slice(0, 2)
          .join(" & ");
        nextBp.sections = [
          {
            slug: "local_news",
            title: cityLabel ? `Local Pulse: ${cityLabel}` : "Local Pulse",
            source_domains: ["world_markets", "urbanism_transit", "economics_macro"],
            stories: 6,
            include_podcasts: false,
            outside_bubble_slot: true,
            expires_at: null,
          },
          ...nextBp.sections,
        ];
      } else if (!expIncludeLocal && hasLocal && nextBp.sections.length > 1) {
        nextBp.sections = nextBp.sections.filter((s) => s.slug !== "local_news");
      }
      const updated = await onQuickPersonalizeForExport(nextBp);
      await runDirectExport(mode, updated);
    } finally {
      setExpBusy(false);
    }
  };

  const handleDeepDiveClick = async (art: EditionArticle, sec: EditionSection) => {
    if (deepDiveMap[art.uid] || deepDiveLoadingUid === art.uid) return;
    setDeepDiveLoadingUid(art.uid);
    try {
      const res = await generateStoryDeepDive(art, sec, effectiveBlueprint, apiKey);
      setDeepDiveMap((prev) => ({ ...prev, [art.uid]: res }));
    } finally {
      setDeepDiveLoadingUid(null);
    }
  };

  const handleGenerateAudio = async () => {
    if (!apiKey?.trim()) {
      setAudioError("Enter a Gemini API key in Settings to synthesize spoken Morning Audio.");
      return;
    }
    const style = audioStyle === "none" ? "executive_5m" : audioStyle;
    setAudioBusy(true);
    setAudioError(null);
    try {
      const res = await synthesizeMorningAudioUrl(edition, apiKey, style);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      setAudioUrl(res.blobUrl);
      setAudioModel(res.modelUsed);
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : String(err));
    } finally {
      setAudioBusy(false);
    }
  };

  const compiledScript = compileMorningAudioScript(
    edition,
    audioStyle === "none" ? "executive_5m" : audioStyle
  );

  const currentSection =
    screen.view === "section" || screen.view === "stories" || screen.view === "article"
      ? newsSections.find((s) => s.slug === screen.slug) || newsSections[0]
      : undefined;

  const currentArticle =
    screen.view === "article" && currentSection
      ? currentSection.articles.find((a) => a.index === screen.index) || currentSection.articles[0]
      : undefined;

  useEffect(() => {
    if (screen.view === "section" && currentSection && onSectionVisit) {
      onSectionVisit(currentSection);
    }
  }, [screen.view, currentSection?.slug]);

  useEffect(() => {
    if (screen.view === "article" && currentArticle && currentSection) {
      onArticleRead?.(currentArticle, currentSection, { openedSource: false });
      articleEnterRef.current = {
        article: currentArticle,
        section: currentSection,
        enteredAt: Date.now(),
      };
      return () => {
        const active = articleEnterRef.current;
        if (active && onArticleDwell) {
          const dwellMs = Date.now() - active.enteredAt;
          if (dwellMs >= 800) {
            onArticleDwell(active.article, active.section, dwellMs);
          }
        }
        articleEnterRef.current = null;
      };
    }
    return undefined;
  }, [screen.view, currentArticle?.uid, currentSection?.slug]);

  const renderCitedBlock = (paragraphs: string[], slugScope?: string) => {
    const { paragraphs: parsed, references } = resolveCitations(paragraphs, edition, slugScope);
    return (
      <>
        {parsed.map((p, idx) => (
          <p className="body-p" key={idx}>
            {p.segments.map((seg, sIdx) =>
              seg.type === "text" ? (
                <React.Fragment key={sIdx}>{seg.text}</React.Fragment>
              ) : (
                <button
                  key={sIdx}
                  type="button"
                  className="cite-btn"
                  title={seg.article ? `${seg.article.source}: ${seg.article.title}` : undefined}
                  onClick={() => {
                    if (seg.slug && seg.index) {
                      setScreen({ view: "article", slug: seg.slug, index: seg.index });
                    }
                  }}
                >
                  {seg.text}
                </button>
              )
            )}
          </p>
        ))}
        {references.length > 0 && (
          <div className="sources-cited">
            <p className="kicker">Sources Cited</p>
            {references.map((ref) => (
              <div key={`${ref.slug}-${ref.index}`} style={{ marginBottom: 4 }}>
                <strong>[{ref.citeNum}]</strong>{" "}
                <button
                  type="button"
                  className="cite-btn"
                  onClick={() =>
                    setScreen({ view: "article", slug: ref.slug, index: ref.index })
                  }
                >
                  {ref.article.box_headline}
                </button>{" "}
                <span>({ref.article.source})</span>
              </div>
            ))}
          </div>
        )}
      </>
    );
  };

  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const hasByokKey = Boolean((apiKey || "").trim());

  const handleBroadsheetTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1) return;
    swipeStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const handleBroadsheetTouchEnd = (e: React.TouchEvent<HTMLElement>) => {
    if (!swipeStartRef.current || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - swipeStartRef.current.x;
    const dy = e.changedTouches[0].clientY - swipeStartRef.current.y;
    swipeStartRef.current = null;
    if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    const orderedPages: Array<{ view: "front" } | { view: "hub" } | { view: "section"; slug: string }> = [
      { view: "front" },
      { view: "hub" },
      ...newsSections.map((s) => ({ view: "section" as const, slug: s.slug })),
    ];
    const curIdx = orderedPages.findIndex((p) =>
      p.view === "section"
        ? (screen.view === "section" || screen.view === "stories" || screen.view === "article") &&
          screen.slug === p.slug
        : screen.view === p.view
    );
    if (curIdx === -1) return;
    const nextIdx = dx < 0 ? curIdx + 1 : curIdx - 1;
    if (nextIdx >= 0 && nextIdx < orderedPages.length) {
      setScreen(orderedPages[nextIdx]);
      if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  return (
    <div data-theme={theme} data-large-print={largePrint ? "true" : undefined}>
      <div className="no-print">
        <header className="topbar">
          <div className="topbar-inner">
            <button
              type="button"
              className="brand-btn"
              onClick={() => setScreen({ view: "front" })}
            >
              THE MORNING GAZETTE
            </button>
            <nav className="nav-actions" aria-label="Newspaper navigation">
              <button
                type="button"
                className={`nav-tab nav-tab-primary ${screen.view === "front" ? "is-active" : ""}`}
                onClick={() => setScreen({ view: "front" })}
              >
                Front Page
              </button>
              <button
                type="button"
                className={`nav-tab nav-tab-primary ${screen.view === "hub" || screen.view === "section" || screen.view === "stories" ? "is-active" : ""}`}
                onClick={() => setScreen({ view: "hub" })}
              >
                Sections
              </button>
              {podcastPulseSection && (
                <button
                  type="button"
                  className={`nav-tab ${
                    (screen.view === "section" || screen.view === "stories") &&
                    screen.slug === "podcast_pulse"
                      ? "is-active"
                      : ""
                  }`}
                  onClick={() => setScreen({ view: "section", slug: "podcast_pulse" })}
                >
                  🎙 Podcast Pulse
                </button>
              )}
              <span className="nav-sep" aria-hidden="true" />
              <button
                type="button"
                className={`btn btn-sm large-print-toggle ${largePrint ? "btn-dark" : "btn-ghost"}`}
                aria-pressed={largePrint}
                aria-label={largePrint ? "Disable Large Print mode" : "Enable Large Print mode"}
                title="Toggle Large Print typography (1.22×)"
                onClick={handleToggleLargePrint}
              >
                {largePrint ? "A+ Large" : "A / A+"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => openExportModal("pdf")}
              >
                Print PDF
              </button>
              <button
                type="button"
                className="btn btn-sm btn-dark"
                disabled={epubBusy}
                onClick={() => {
                  setKindleModalTab("instant");
                  setKindleModalOpen(true);
                }}
              >
                {epubBusy ? "Building…" : "Kindle Delivery"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-subtle"
                title="Editorial Desk & Settings"
                onClick={() => {
                  setStudioUnlockConfirm(false);
                  setShowDeskDrawer(true);
                }}
              >
                ⚙ Desk
              </button>
            </nav>
          </div>
        </header>

        <main
          className="main-container"
          onTouchStart={handleBroadsheetTouchStart}
          onTouchEnd={handleBroadsheetTouchEnd}
        >
          {/* Multi-Page Newspaper Navigation Strip: Page 1 (Front) → Page 2 (Section Hub) → Page 3+ (Section Editorials) */}
          <nav
            aria-label="Broadsheet pages"
            className="no-print"
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
              padding: "6px 0 10px",
              marginBottom: 8,
              borderBottom: "1px solid var(--border)",
            }}
          >
            <button
              type="button"
              className={`btn btn-sm ${screen.view === "front" ? "btn-dark" : ""}`}
              onClick={() => setScreen({ view: "front" })}
            >
              Page 1 · Front Page
            </button>
            <button
              type="button"
              className={`btn btn-sm ${screen.view === "hub" ? "btn-dark" : ""}`}
              onClick={() => setScreen({ view: "hub" })}
            >
              Page 2 · Section Hub
            </button>
            {newsSections.map((sec, sIdx) => {
              const pageNumber = 3 + sIdx;
              const isActive =
                (screen.view === "section" || screen.view === "stories" || screen.view === "article") &&
                screen.slug === sec.slug;
              return (
                <button
                  key={sec.slug}
                  type="button"
                  className={`btn btn-sm ${isActive ? "btn-dark" : ""}`}
                  onClick={() => setScreen({ view: "section", slug: sec.slug })}
                >
                  Page {pageNumber} · {sec.title}
                </button>
              );
            })}
          </nav>

          {edition.is_demo && onStartPersonalOnboarding && (
            <div
              className="persona-compact-cta no-print"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                marginBottom: 10,
                padding: "6px 10px",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <span style={{ fontSize: "0.8rem", color: "var(--ink-soft)" }}>
                Sample edition · <strong>{totalEditionStories} stories</strong> · ~{estReadMinutes} min read
              </span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {onShuffleDemo && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={typeof shufflesLeft === "number" && shufflesLeft <= 0}
                    title={
                      typeof shufflesLeft === "number" && shufflesLeft <= 0
                        ? "All 3 sample shuffles used"
                        : "Randomize reader profile"
                    }
                    onClick={onShuffleDemo}
                  >
                    🎲 Randomize Reader
                    {typeof shufflesLeft === "number" ? ` (${shufflesLeft} left)` : ""}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-dark"
                  onClick={() => onStartPersonalOnboarding()}
                >
                  Build Your Own Personal Paper →
                </button>
              </div>
            </div>
          )}

          {/* SCREEN 1: FRONT EDITORIAL MORNING SUMMARY */}
          {screen.view === "front" && (() => {
            const freshness = formatPoolFreshness(edition.pool_generated_at);
            const compiledFreshness = formatPoolFreshness(edition.compiled_at);
            const compiledHHMM = formatClockHHMM(edition.compiled_at);
            const poolHHMM = formatClockHHMM(edition.pool_generated_at);
            const honestDateDisplay =
              compiledFreshness?.mastheadDate || freshness?.mastheadDate || edition.date_display;
            const aiBadgeLabel = edition.llm_enhanced
              ? `✨ AI-Edited · ${edition.llm_provider || (apiKey ? getProviderDisplayName(apiKey) : "AI")}${
                  edition.llm_model || verifiedModel ? ` (${edition.llm_model || verifiedModel})` : ""
                }`
              : edition.is_demo
                ? "Sample Edition"
                : "AI Key Required";
            const provenanceParts = [
              compiledHHMM ? `Edition compiled ${compiledHHMM}` : "",
              poolHHMM ? `News wire updated ${poolHHMM}` : "",
              `${totalEditionStories} stories (~${estReadMinutes} min)`,
              "Curated English-language feeds",
            ].filter(Boolean);
            return (
            <>
              <article className="paper-box">
                <div className="masthead">
                  <div className="masthead-circulation">
                    CIRCULATION: 1 · EDITED FOR{" "}
                    {(edition.reader_name || "YOU").toUpperCase()}
                  </div>
                  <h1>{edition.title.toUpperCase()}</h1>
                  <div className="masthead-sub">
                    {honestDateDisplay} · {edition.edition_label}
                    {" · "}
                    <span className={edition.llm_enhanced ? "ai-model-badge" : "local-mode-badge"}>
                      {aiBadgeLabel}
                    </span>
                    {autoLearn && autoLearn.enabled && autoLearn.totalReads > 0
                      ? ` · 🧠 Auto-Learning (${autoLearn.totalReads} ${autoLearn.totalReads === 1 ? "read" : "reads"})`
                      : ""}
                  </div>
                  {provenanceParts.length > 0 && (
                    <div className="masthead-built-at" style={{ fontSize: "0.74rem", color: "var(--ink-soft)", marginTop: 4 }}>
                      {provenanceParts.join(" · ")}
                    </div>
                  )}
                </div>

                {edition.weather && (
                  <div className="front-weather-strip" aria-label="Local weather summary">
                    <div className="front-weather-pills">
                      <span className="front-weather-pill">
                        <span aria-hidden="true">{formatWeatherEmoji(edition.weather.icon)}</span>
                        <strong>{edition.weather.location}</strong>
                        <span>
                          {edition.weather.current_temp}
                          {edition.weather.unit_symbol} · {edition.weather.condition}
                        </span>
                        <span style={{ color: "var(--ink-soft)" }}>
                          (H {edition.weather.high}° / L {edition.weather.low}°)
                        </span>
                      </span>
                      {edition.secondary_weather && (
                        <span className="front-weather-pill" style={{ color: "var(--ink-soft)" }}>
                          <span aria-hidden="true">{formatWeatherEmoji(edition.secondary_weather.icon)}</span>
                          <span>
                            {edition.secondary_weather.location}: {edition.secondary_weather.current_temp}
                            {edition.secondary_weather.unit_symbol} · {edition.secondary_weather.condition}
                          </span>
                        </span>
                      )}
                    </div>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <span className="watchlist-provenance">
                        Open-Meteo{compiledHHMM || poolHHMM ? ` · ${compiledHHMM || poolHHMM}` : ""}
                      </span>
                      <button
                        type="button"
                        className="link-quiet"
                        onClick={() => setScreen({ view: "hub" })}
                      >
                        Forecast &amp; Markets →
                      </button>
                    </div>
                  </div>
                )}

                {edition.requested_language_notice && (
                  <div className="mg-lang-notice" role="status">
                    {edition.requested_language_notice}
                  </div>
                )}

                {/* Stale News Wire banner removed — live /v1/fetch-news refreshes per build */}

                {edition.is_demo && (() => {
                  const activeDemo = demos?.find((d) => d.id === (activeDemoId || edition.demo_id));
                  if (!activeDemo) return null;
                  const primaryCity = activeDemo.cities?.[0] || edition.weather?.location || "";
                  const tieCity = activeDemo.cities?.[1] || edition.secondary_weather?.location || "";
                  const tiesText = [tieCity, activeDemo.roots_country]
                    .filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i)
                    .join(" / ");
                  return (
                    <div className="persona-summary-quote">
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                          marginBottom: 6,
                        }}
                      >
                        <span className="kicker" style={{ margin: 0 }}>
                          100% Reader Context · Sample Profile ({demos?.length || 10} Profiles)
                        </span>
                        {onShuffleDemo && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={typeof shufflesLeft === "number" && shufflesLeft <= 0}
                            onClick={onShuffleDemo}
                          >
                            🎲 Randomize Reader
                            {typeof shufflesLeft === "number" ? ` (${shufflesLeft} left)` : ""}
                          </button>
                        )}
                      </div>
                      <p className="persona-summary-text" style={{ marginBottom: 6 }}>
                        Edited for <strong>{activeDemo.readerName || edition.reader_name}</strong>
                        {activeDemo.role ? `, ${activeDemo.role}` : ""}
                        {activeDemo.field ? ` in ${activeDemo.field}` : ""}
                        {activeDemo.employer
                          ? ` (${activeDemo.employer}${
                              activeDemo.tenure
                                ? ` · ${/\byrs?\b|\byears?\b/i.test(String(activeDemo.tenure)) ? activeDemo.tenure : `${activeDemo.tenure} yrs`}`
                                : ""
                            })`
                          : activeDemo.tenure
                            ? ` (${/\byrs?\b|\byears?\b/i.test(String(activeDemo.tenure)) ? activeDemo.tenure : `${activeDemo.tenure} yrs`} experience)`
                            : ""}
                        .
                        {primaryCity ? ` Currently based in ${primaryCity}` : ""}
                        {tiesText ? ` with ties to ${tiesText}` : ""}
                        {primaryCity || tiesText ? "." : ""}
                      </p>
                      {activeDemo.summary && (
                        <p className="persona-summary-text" style={{ margin: "0 0 6px 0", fontStyle: "italic" }}>
                          &ldquo;{activeDemo.summary}&rdquo;
                        </p>
                      )}
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
                        {activeDemo.undergrad && (
                          <span className="badge">Roots: {activeDemo.undergrad}</span>
                        )}
                        {activeDemo.watchlist && activeDemo.watchlist.length > 0 && (
                          <span className="badge">
                            Watchlist: {activeDemo.watchlist.slice(0, 5).join(", ")}
                          </span>
                        )}
                        {activeDemo.favorites && activeDemo.favorites.length > 0 && (
                          <span className="badge">
                            Interests: {activeDemo.favorites.slice(0, 3).join(" · ")}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })()}

                <div className="audio-bar">
                  <div>
                    <div className="kicker" style={{ marginBottom: 2 }}>
                      {isLocalSpeechSupported() || audioUrl
                        ? `Morning Audio Briefing (~${compiledScript.estimatedMinutes} min · ${AUDIO_STYLE_LABELS[audioStyle] || "Executive"})`
                        : `Morning Script (~${compiledScript.estimatedMinutes} min · Device voice unavailable in this browser)`}
                    </div>
                    {audioModel ? (
                      <span style={{ fontSize: "0.75rem", fontFamily: "var(--font-sans)" }}>
                        Synthesized via {audioModel}
                      </span>
                    ) : localSpeaking ? (
                      <span style={{ fontSize: "0.75rem", fontFamily: "var(--font-sans)" }}>
                        Speaking locally on your device ({speechRate}x) · Zero API cost
                      </span>
                    ) : null}
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    {isLocalSpeechSupported() && (
                      <>
                        <button
                          type="button"
                          className={`btn btn-sm ${localSpeaking ? "btn-dark" : "btn-dark"}`}
                          onClick={handleToggleLocalAudio}
                        >
                          {localSpeaking ? "⏹ Stop Local Voice" : "🔊 Listen Free (Device Voice)"}
                        </button>
                        <select
                          aria-label="Audio speed"
                          className="select-input"
                          style={{ width: "auto", padding: "3px 6px", fontSize: "0.72rem" }}
                          value={speechRate}
                          onChange={(e) => setSpeechRate(Number(e.target.value))}
                        >
                          <option value={0.95}>1.0x</option>
                          <option value={1.05}>1.1x</option>
                          <option value={1.25}>1.25x</option>
                          <option value={1.5}>1.5x</option>
                        </select>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowScript((v) => !v)}
                    >
                      {showScript ? "Hide Script" : "Read Script"}
                    </button>
                    {apiKey && detectAiProvider(apiKey) === "gemini" && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={audioBusy}
                        onClick={handleGenerateAudio}
                      >
                        {audioBusy ? "Synthesizing…" : "Studio TTS"}
                      </button>
                    )}
                  </div>
                  {audioUrl && (
                    <audio
                      controls
                      preload="none"
                      src={audioUrl}
                      style={{ width: "100%", marginTop: 6 }}
                    />
                  )}
                  {audioError && (
                    <div
                      style={{
                        width: "100%",
                        fontFamily: "var(--font-sans)",
                        fontSize: "0.8rem",
                      }}
                    >
                      {audioError}
                    </div>
                  )}
                </div>

                {showScript && (
                  <div className="privacy-box" style={{ marginBottom: 14 }}>
                    <strong>Compiled Morning Script:</strong>
                    <p style={{ whiteSpace: "pre-line", marginTop: 6 }}>
                      {compiledScript.scriptText}
                    </p>
                  </div>
                )}

                <p className="kicker">Page 1 · Front Editorial Morning Summary</p>
                {edition.llm_error && (
                  <div className="api-upgrade-banner api-error-banner" role="status">
                    <div>
                      <strong>Editorial Desk Notice:</strong> {edition.llm_error}
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm btn-dark"
                      onClick={() => setShowDeskDrawer(true)}
                    >
                      Open Editor&apos;s Desk →
                    </button>
                  </div>
                )}
                {!edition.is_demo &&
                  !edition.llm_enhanced &&
                  !edition.llm_error &&
                  !hasEffectiveAiAccess(apiKey) &&
                  (onSaveApiKeyInline || onOpenAiKeySetup) && (
                    <div className="api-upgrade-banner">
                      <div>
                        <strong>Local Key-Free Mode:</strong> Compiled locally from today&apos;s
                        news pool. Add your own Gemini, Groq, or OpenRouter key in the Editor&apos;s
                        Desk for AI-rewritten headlines &amp; analysis.
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm btn-dark"
                        onClick={() => setShowDeskDrawer(true)}
                      >
                        Editor&apos;s Desk →
                      </button>
                    </div>
                  )}
                <div className="editorial-prose">
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 6,
                      alignItems: "center",
                      marginBottom: 8,
                      fontSize: "0.78rem",
                      fontFamily: "var(--font-sans)",
                      color: "var(--ink-soft)",
                    }}
                  >
                    <span className="badge badge-journal">
                      For you: {newsSectionsList.length} {newsSectionsList.length === 1 ? "beat" : "beats"} · {totalEditionStories} {totalEditionStories === 1 ? "story" : "stories"}
                    </span>
                    {edition.coverage_receipt && edition.coverage_receipt.quiet_interests.length > 0 && (
                      <span className="badge">
                        Quiet today: {edition.coverage_receipt.quiet_interests.slice(0, 2).join(", ")}
                      </span>
                    )}
                  </div>
                  <h2 className="headline">{edition.editors_brief.headline}</h2>
                  {renderCitedBlock(edition.editors_brief.paragraphs || [])}
                  {edition.coverage_receipt &&
                    edition.coverage_receipt.quiet_interests.length > 0 && (
                      <p className="mg-quiet-beats-line">
                        <strong>Quiet beats today:</strong>{" "}
                        {edition.coverage_receipt.quiet_interests.join(", ")} had no major fresh
                        dispatches in the last 72 hours — kept tight rather than padded with filler.
                      </p>
                    )}
                </div>

                {/* World's Front Page · Geo-Tagged Cannot-Miss Breaking Wire (2–3 items, 0 extra AI calls) */}
                {edition.major_world_events && edition.major_world_events.length > 0 && (() => {
                  const visibleEvents = edition.major_world_events.filter((e) => !e.hidden_by_exclusion).slice(0, 3);
                  const hiddenEvents = edition.major_world_events.filter((e) => e.hidden_by_exclusion).slice(0, 3);
                  return (
                    <aside
                      aria-label="World's Front Page major breaking events"
                      style={{
                        marginTop: 14,
                        padding: "10px 12px",
                        border: "1px solid var(--rule-soft)",
                        borderLeft: "3px solid var(--accent-red, #b91c1c)",
                        background: "var(--paper-soft, rgba(0,0,0,0.02))",
                        borderRadius: 4,
                      }}
                    >
                      <div className="kicker" style={{ marginBottom: 6 }}>
                        World&apos;s Front Page · Cannot-Miss Breaking Wire
                      </div>
                      {visibleEvents.map((ev) => (
                        <div key={ev.url || ev.title} style={{ marginBottom: 7, fontSize: "0.86rem", lineHeight: 1.45 }}>
                          {ev.geo_scope && (
                            <span
                              className={`badge ${ev.geo_scope === "GLOBAL" ? "badge-journal" : ""}`}
                              style={{ fontSize: "0.68rem", marginRight: 6, fontWeight: 700 }}
                            >
                              {ev.geo_scope}
                            </span>
                          )}
                          <a
                            href={ev.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ fontWeight: 700, color: "inherit", textDecoration: "underline" }}
                          >
                            {ev.title}
                          </a>{" "}
                          <span className="badge" style={{ fontSize: "0.7rem", marginLeft: 4 }}>
                            {ev.outlet_count} OUTLETS · {ev.source}
                          </span>
                          {ev.summary && ev.summary !== ev.title && (
                            <div style={{ fontSize: "0.8rem", color: "var(--ink-soft)", marginTop: 2 }}>
                              {ev.summary}
                            </div>
                          )}
                        </div>
                      ))}
                      {hiddenEvents.length > 0 && (
                        <div style={{ fontSize: "0.8rem", color: "var(--ink-soft)" }}>
                          <button
                            type="button"
                            className="link-quiet"
                            onClick={() => setRevealHiddenWorldEvents((v) => !v)}
                          >
                            {revealHiddenWorldEvents
                              ? "Hide major world wire filtered by your exclusions ▲"
                              : `${hiddenEvents.length} major world ${hiddenEvents.length === 1 ? "headline" : "headlines"} hidden by your exclusion filter — tap to show ▾`}
                          </button>
                          {revealHiddenWorldEvents &&
                            hiddenEvents.map((ev) => (
                              <div key={ev.url || ev.title} style={{ marginTop: 6, fontSize: "0.84rem" }}>
                                {ev.geo_scope && (
                                  <span className="badge" style={{ fontSize: "0.68rem", marginRight: 6 }}>
                                    {ev.geo_scope}
                                  </span>
                                )}
                                <a
                                  href={ev.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  style={{ fontWeight: 700, color: "inherit", textDecoration: "underline" }}
                                >
                                  {ev.title}
                                </a>{" "}
                                <span className="badge" style={{ fontSize: "0.7rem" }}>
                                  {ev.outlet_count} OUTLETS · {ev.source}
                                </span>
                              </div>
                            ))}
                        </div>
                      )}
                    </aside>
                  );
                })()}

                {/* Upgraded Live-Feed Block CTA — SHOWN ONLY ON SAMPLE EDITIONS (Hidden once user has their own personal paper!) */}
                {edition.is_demo && onStartPersonalOnboarding && (() => {
                  const feedBlocks = [
                    { tag: "LIVE WIRE", text: "Your Role & Industry → Tailored Front Page Editorial" },
                    { tag: "LOCAL PULSE", text: "Your City & Home Country → Live Local News + °F/°C Weather" },
                    { tag: "ZERO PADDING", text: "Your Watchlist & Exclusions → Native Currencies & Hard Filters" },
                    { tag: "5-ARTICLE READ", text: "Page 1 Front → Page 2 Hub → Pages 3+ Section Editorials" },
                  ];
                  const activeBlockIdx = sampleCtaTick % feedBlocks.length;
                  return (
                    <section
                      id="inline-two-sentence-maker"
                      className="inline-two-sentence-box no-print"
                      aria-label="Build Your Own Personal Paper"
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                        borderLeft: "3px solid var(--accent-red, #b91c1c)",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <div>
                          <div className="kicker" style={{ margin: 0 }}>
                            Live Pressroom Preview · Circulation: 1
                          </div>
                          <h3 className="inline-two-sentence-title" style={{ margin: "2px 0 0" }}>
                            Build Your Own Personal Paper
                          </h3>
                        </div>
                        <button
                          type="button"
                          className="btn btn-dark"
                          onClick={onStartPersonalOnboarding}
                        >
                          Build Your Own Personal Paper →
                        </button>
                      </div>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                          gap: 8,
                        }}
                      >
                        {feedBlocks.map((blk, bIdx) => {
                          const isActive = bIdx === activeBlockIdx;
                          return (
                            <div
                              key={blk.tag}
                              style={{
                                padding: "8px 10px",
                                borderRadius: 6,
                                border: isActive
                                  ? "1px solid var(--accent-red, #b91c1c)"
                                  : "1px solid var(--border)",
                                background: isActive
                                  ? "rgba(185, 28, 28, 0.06)"
                                  : "var(--paper-soft, rgba(0,0,0,0.02))",
                                transition: "all 0.35s ease",
                                fontSize: "0.78rem",
                                lineHeight: 1.35,
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  fontWeight: 700,
                                  fontSize: "0.7rem",
                                  letterSpacing: "0.05em",
                                  marginBottom: 3,
                                }}
                              >
                                <span
                                  className={isActive ? "mg-pr-pulse-dot" : undefined}
                                  style={
                                    isActive
                                      ? undefined
                                      : {
                                          display: "inline-block",
                                          width: 6,
                                          height: 6,
                                          borderRadius: "50%",
                                          background: "var(--ink-soft)",
                                          opacity: 0.4,
                                        }
                                  }
                                  aria-hidden="true"
                                />
                                <span>{blk.tag}</span>
                              </div>
                              <div>{blk.text}</div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })()}

                {newsSections.length > 0 && (
                  <section className="front-headlines-strip" aria-label="Today's front-page headlines">
                    <div className="kicker" style={{ marginBottom: 8 }}>
                      Today&apos;s Front-Page Dispatches · {newsSections.length} Sections
                    </div>
                    <div className="front-headlines-grid">
                      {newsSections.slice(0, 4).map((sec) => {
                        const lead = sec.articles?.[0];
                        const isOutside = isOutsideBubbleSection(sec);
                        return (
                          <button
                            key={sec.slug}
                            type="button"
                            className={`front-headline-card ${isOutside ? "is-outside-bubble" : ""}`}
                            onClick={() =>
                              lead
                                ? setScreen({ view: "article", slug: sec.slug, index: lead.index })
                                : setScreen({ view: "section", slug: sec.slug })
                            }
                          >
                            {isOutside ? (
                              <span className="badge badge-bubble" style={{ marginBottom: 4 }}>
                                OUTSIDE YOUR BUBBLE · ADJACENT PERSPECTIVE
                              </span>
                            ) : (
                              <span className="front-headline-sec">{sec.title}</span>
                            )}
                            <strong className="front-headline-title">
                              {lead?.box_headline || lead?.title || sec.editorial_headline}
                            </strong>
                            <span className="front-headline-why">
                              {sec.hub_teaser || lead?.summary_paragraphs?.[0] || ""}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                <div className="screen-nav-footer">
                  <span className="kicker" style={{ margin: 0 }}>
                    {newsSections.length} Curated Sections ·{" "}
                    {edition.llm_enhanced
                      ? `✓ AI Edited${verifiedModel ? ` (${verifiedModel})` : ""}`
                      : edition.is_demo
                        ? "AI-Edited Sample Edition"
                        : "Key-Free Basic Mode"}
                  </span>
                  <button
                    type="button"
                    className="btn btn-dark"
                    onClick={() => setScreen({ view: "hub" })}
                  >
                    Open Weather, Markets &amp; Sections Hub →
                  </button>
                </div>
              </article>

              {edition.is_demo && demos && demos.length > 0 && onSelectDemo && (
                <section
                  className="persona-switcher-bar no-print"
                  style={{ marginTop: 14 }}
                  aria-label={`Switch between ${demos.length} sample personal newspapers`}
                >
                  <div className="persona-switcher-head">
                    <p className="paper-first-line">
                      Browse <strong>{demos.length} sample readers</strong> — same day&apos;s pool,
                      tailored to each craft:
                    </p>
                  </div>
                  <div className="persona-switcher-grid" role="group" aria-label="Sample readers">
                    {demos.map((d) => {
                      const isActive = (activeDemoId || edition.demo_id) === d.id;
                      return (
                        <button
                          key={d.id}
                          type="button"
                          className={`persona-pill-card ${isActive ? "is-active" : ""}`}
                          aria-pressed={isActive}
                          onClick={() => onSelectDemo(d)}
                        >
                          <span className="persona-pill-name">{d.readerName || d.title}</span>
                          <span className="persona-pill-meta">{d.locationTag || d.title}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Editor Mood Strip placed at the bottom of the Front Page feed */}
              {!edition.is_demo && onChangeMood && (
                <section className="paper-box no-print" style={{ marginTop: 14 }}>
                  <div className="mood-strip" style={{ margin: 0 }}>
                    <div className="mood-strip-top">
                      <span className="kicker" style={{ margin: 0 }}>
                        Editor Mood · {edition.mood_label || "Auto"}
                        {!hasByokKey && " · 🔒 BYOK"}
                      </span>
                      {edition.mood_note && (
                        <span className="mood-note-text">{edition.mood_note}</span>
                      )}
                    </div>
                    <div className="mood-pills-row">
                      {MOOD_OPTIONS.map((m) => {
                        const active = (effectiveBlueprint.editorial.mood || "auto") === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className={`mood-pill ${active ? "is-active" : ""}`}
                            title={hasByokKey ? m.shortDesc : "Add your own free Gemini or Groq key in Desk to switch Editor Mood"}
                            disabled={isRefreshing || !hasByokKey}
                            onClick={() => void onChangeMood(m.id)}
                          >
                            <span>{m.icon}</span> {m.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>
              )}

              {sundayCheckInSlot}

              {hasReachedEditionEnd ? (
                <FiniteEditionFooter
                  edition={edition}
                  blueprint={blueprint}
                  isPersonalized={Boolean(blueprint && !edition.is_demo)}
                  onOpenPersonalize={() => onStartPersonalOnboarding?.()}
                  onOpenDesk={() => setShowDeskDrawer(true)}
                />
              ) : (
                <section className="paper-box no-print" style={{ marginTop: 14, textAlign: "center" }}>
                  <p className="kicker" style={{ marginBottom: 4 }}>
                    Today&apos;s Reading Progress
                  </p>
                  <p style={{ margin: "0 0 10px 0", fontSize: "0.9rem", color: "var(--ink-soft)" }}>
                    <strong>{totalEditionStories} stories</strong> · ~{estReadMinutes} min read ·{" "}
                    {visitedNewsCount} of {newsSectionsList.length} sections opened.
                    Stored locally in this browser (no cross-device cloud sync).
                  </p>
                  <button
                    type="button"
                    className="btn btn-dark"
                    onClick={() => setScreen({ view: "hub" })}
                  >
                    Open Sections Hub to Start Reading →
                  </button>
                </section>
              )}
            </>
            );
          })()}

          {/* SCREEN 2: WEATHER + WATCHLIST + 2x3 SECTIONS HUB */}
          {screen.view === "hub" && (
            <section className="paper-box">
              <div className="badge-row" style={{ justifyContent: "space-between" }}>
                <span className="kicker" style={{ margin: 0 }}>
                  Page 2 · Weather, Watchlist &amp; 2×3 Sections Hub
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setScreen({ view: "front" })}
                >
                  ← Back to Front Page
                </button>
              </div>

              <div className="info-strip">
                {(() => {
                  const weatherTime = formatClockHHMM(
                    edition.compiled_at || edition.pool_generated_at
                  );
                  return [edition.weather, edition.secondary_weather, ...(edition.extra_weather || [])]
                    .filter((w): w is NonNullable<typeof w> => Boolean(w))
                    .map((w, wIdx) => (
                      <div key={`${w.location}-${wIdx}`} className="info-card">
                        <div className="watchlist-card-head">
                          <div className="kicker" style={{ margin: 0 }}>
                            {w.location} · Weather
                          </div>
                          <span className="watchlist-provenance">
                            Open-Meteo{weatherTime ? ` · ${weatherTime}` : ""}
                          </span>
                        </div>
                        <strong>
                          {w.current_temp}
                          {w.unit_symbol} · {w.condition}
                        </strong>
                        <div>
                          High {w.high}° / Low {w.low}°
                          {typeof w.precip_pct === "number" ? ` · Precip ${w.precip_pct}%` : ""}
                        </div>
                      </div>
                    ));
                })()}
                {edition.stock_quotes.length > 0 && (() => {
                  const quotesSource =
                    edition.quotes_source ||
                    edition.coverage_receipt?.quotes_source ||
                    "Yahoo Finance";
                  const quotesTime = formatClockHHMM(
                    edition.quotes_fetched_at ||
                      edition.coverage_receipt?.quotes_fetched_at ||
                      edition.compiled_at
                  );
                  return (
                  <div className="info-card">
                    <div className="watchlist-card-head">
                      <div className="kicker" style={{ margin: 0 }}>Watchlist</div>
                      <span className="watchlist-provenance">
                        {quotesSource}
                        {quotesTime ? ` · ${quotesTime}` : ""}
                      </span>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {edition.stock_quotes.map((q) => (
                        <a
                          key={q.symbol}
                          className={`badge quote-pill ${q.price ? (q.is_up ? "quote-up" : "quote-down") : ""}`}
                          style={{ textDecoration: "none" }}
                          href={`https://finance.yahoo.com/quote/${encodeURIComponent(q.symbol)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <strong>{q.symbol}</strong>
                          {q.price && q.price !== "Watchlist"
                            ? ` ${q.price}${q.change_pct ? ` (${q.change_pct})` : ""}`
                            : " ↗"}
                        </a>
                      ))}
                    </div>
                  </div>
                  );
                })()}
              </div>

              <div className="grid-2x3">
                {newsSections.map((sec, sIdx) => {
                  const isOutside = isOutsideBubbleSection(sec);
                  const pageNumber = 3 + sIdx;
                  return (
                  <button
                    key={sec.slug}
                    type="button"
                    className={`grid-card grid-card-clickable ${isOutside ? "grid-card-outside-bubble" : ""}`}
                    onClick={() => setScreen({ view: "section", slug: sec.slug })}
                  >
                    <div>
                      {isOutside ? (
                        <div className="badge-row" style={{ marginBottom: 6 }}>
                          <span className="badge">PAGE {pageNumber}</span>
                          <span className="badge badge-bubble">
                            OUTSIDE YOUR BUBBLE · ADJACENT PERSPECTIVE
                          </span>
                        </div>
                      ) : (
                        <div className="kicker">Page {pageNumber} · {sec.articles.length} {sec.articles.length === 1 ? "Story" : "Stories"}</div>
                      )}
                      <h3 style={{ margin: "0 0 6px 0", fontSize: "1.12rem" }}>{sec.title}</h3>
                      <p style={{ margin: 0, fontSize: "0.9rem", color: "var(--ink-soft)" }}>
                        {sec.hub_teaser}
                      </p>
                    </div>
                    <span className="kicker" style={{ margin: 0, textAlign: "right" }}>
                      {isOutside
                        ? `Read Page ${pageNumber} Adjacent Perspective →`
                        : `Read Page ${pageNumber} Editorial →`}
                    </span>
                  </button>
                  );
                })}
              </div>

              {edition.coverage_receipt && (
                <section className="coverage-receipt-card" aria-label="Honest Coverage Receipt">
                  <div className="badge-row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                    <span className="kicker" style={{ margin: 0 }}>
                      Coverage Receipt · Transparent Pressroom Ledger
                    </span>
                    <span style={{ color: "var(--ink-soft)", fontSize: "0.74rem" }}>
                      Scanned {edition.coverage_receipt.pool_scanned_count.toLocaleString()} pool +{" "}
                      {edition.coverage_receipt.live_fetched_count.toLocaleString()} live wire
                      {edition.coverage_receipt.excluded_filtered_count > 0
                        ? ` · Filtered ${edition.coverage_receipt.excluded_filtered_count.toLocaleString()} muted/duplicates`
                        : ""}
                    </span>
                  </div>
                  <div className="coverage-receipt-rows">
                    {edition.coverage_receipt.covered_interests.length > 0 && (
                      <div>
                        <strong>Covered today:</strong>{" "}
                        {edition.coverage_receipt.covered_interests.join(" · ")}
                      </div>
                    )}
                    {edition.coverage_receipt.quiet_interests.length > 0 && (
                      <div style={{ color: "var(--ink-soft)" }}>
                        <strong>Quiet beats today (unpadded):</strong>{" "}
                        {edition.coverage_receipt.quiet_interests.join(" · ")}
                      </div>
                    )}
                  </div>
                </section>
              )}

              {edition.suggestions &&
                edition.suggestions.filter((s) => !dismissedSuggestionIds.includes(s.id)).length > 0 && (
                  <section
                    className="mg-suggestions-rail no-print"
                    aria-label="Inferred Editor Suggestions"
                  >
                    <div className="kicker" style={{ margin: 0 }}>
                      Editor&apos;s Suggestions · Optional Beats from Your Profile Intersections
                    </div>
                    <div className="mg-suggestions-grid">
                      {edition.suggestions
                        .filter((s) => !dismissedSuggestionIds.includes(s.id))
                        .slice(0, 3)
                        .map((s) => {
                          const isAccepted = acceptedSuggestionIds.includes(s.id);
                          return (
                            <div key={s.id} className="mg-suggestion-card">
                              <div>
                                <h4 className="mg-suggestion-title">{s.title}</h4>
                                <p className="mg-suggestion-reason">{s.reason}</p>
                                <p className="mg-suggestion-pitch">{s.pitch}</p>
                              </div>
                              <div className="mg-suggestion-actions">
                                <button
                                  type="button"
                                  className={`btn btn-sm ${isAccepted ? "btn-dark" : "btn-dark"}`}
                                  disabled={isAccepted}
                                  onClick={() => {
                                    setAcceptedSuggestionIds((prev) =>
                                      prev.includes(s.id) ? prev : [...prev, s.id]
                                    );
                                    void onAcceptSuggestion?.(s);
                                  }}
                                >
                                  {isAccepted ? "✓ Added to Beats" : "✓ Add"}
                                </button>
                                {!isAccepted && (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => {
                                      setDismissedSuggestionIds((prev) =>
                                        prev.includes(s.id) ? prev : [...prev, s.id]
                                      );
                                      void onRejectSuggestion?.(s.id);
                                    }}
                                  >
                                    ✗ Dismiss
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </section>
                )}
            </section>
          )}

          {/* PAGES 3+: DEDICATED SECTION EDITORIAL PAGE WITH BOTTOM "EXPLORE STORIES" DRAWER */}
          {screen.view === "section" && currentSection && (() => {
            const currentSecIdx = newsSections.findIndex((s) => s.slug === currentSection.slug);
            const pageNum = currentSecIdx >= 0 ? 3 + currentSecIdx : 3;
            const prevSec = currentSecIdx > 0 ? newsSections[currentSecIdx - 1] : null;
            const nextSec = currentSecIdx >= 0 && currentSecIdx < newsSections.length - 1 ? newsSections[currentSecIdx + 1] : null;
            const storiesExpanded = Boolean(expandedStoriesBySlug[currentSection.slug]);
            return (
            <article className="paper-box">
              <div className="badge-row" style={{ justifyContent: "space-between" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setScreen({ view: "hub" })}
                >
                  ← Page 2 · Section Hub
                </button>
                <span className="kicker" style={{ margin: 0 }}>
                  {currentSection.slug === "podcast_pulse" ? (
                    `Page ${pageNum} · 🎙 Podcast Pulse Digest`
                  ) : isOutsideBubbleSection(currentSection) ? (
                    <span className="badge badge-bubble">
                      PAGE {pageNum} · OUTSIDE YOUR BUBBLE
                    </span>
                  ) : (
                    `Page ${pageNum} · ${currentSection.title} Editorial`
                  )}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-dark"
                  onClick={() =>
                    setExpandedStoriesBySlug((prev) => ({
                      ...prev,
                      [currentSection.slug]: !prev[currentSection.slug],
                    }))
                  }
                >
                  {storiesExpanded
                    ? `Hide ${currentSection.articles.length} Stories ▲`
                    : `Explore ${currentSection.articles.length} Stories ▼`}
                </button>
              </div>

              <div
                className={`editorial-prose ${
                  isOutsideBubbleSection(currentSection) ? "outside-bubble-editorial-callout" : ""
                }`}
              >
                <h2 className="headline" style={{ marginTop: 12 }}>
                  {currentSection.editorial_headline}
                </h2>
                {currentSection.subtitle && (
                  <p className="section-sub-lead">{currentSection.subtitle}</p>
                )}
              </div>

              {currentSection.slug === "podcast_pulse" && currentSection.podcast_pulse_digest && (
                <div className="pod-pulse-wrap">
                  <div className="pod-pulse-banner">
                    <div className="kicker">This Week in the Podcast World</div>
                    <h3 style={{ margin: "2px 0 0 0", fontSize: "1.18rem" }}>
                      {currentSection.podcast_pulse_digest.debate_headline}
                    </h3>
                  </div>

                  {/* Notable Industry Voices on Mic */}
                  {currentSection.podcast_pulse_digest.notable_guests.length > 0 && (
                    <div className="pod-voices-strip">
                      <div className="kicker" style={{ marginBottom: 8 }}>
                        Notable Industry Voices on Mic
                      </div>
                      <div className="pod-voices-grid">
                        {currentSection.podcast_pulse_digest.notable_guests.map((g, idx) => (
                          <button
                            key={`${g.name}-${idx}`}
                            type="button"
                            className="pod-voice-card"
                            onClick={() => {
                              if (g.article_index) {
                                setScreen({
                                  view: "article",
                                  slug: currentSection.slug,
                                  index: g.article_index,
                                });
                              }
                            }}
                          >
                            <div className="pod-voice-name">{g.name}</div>
                            <div className="pod-voice-show">on {g.show}</div>
                            <p className="pod-voice-why">{g.why_notable}</p>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Key Controversies & Frontier Takes */}
                  {currentSection.podcast_pulse_digest.controversies.length > 0 && (
                    <div className="pod-takes-section">
                      <div className="kicker" style={{ marginBottom: 8 }}>
                        Key Controversies, Debates &amp; Sector Takes
                      </div>
                      <div className="pod-takes-list">
                        {currentSection.podcast_pulse_digest.controversies.map((c, idx) => {
                          const isFav = favPodsLower.has(c.podcast_name.toLowerCase());
                          const isMuted = mutedPodsLower.has(c.podcast_name.toLowerCase());
                          return (
                            <div key={`${c.topic}-${idx}`} className="pod-take-card">
                              <div className="pod-take-num">0{idx + 1}</div>
                              <div style={{ flex: 1 }}>
                                <div className="badge-row" style={{ marginBottom: 4 }}>
                                  <span className="badge badge-podcast">{c.podcast_name}</span>
                                  {c.guest && <span className="badge">{c.guest}</span>}
                                </div>
                                <h4 className="pod-take-title">{c.topic}</h4>
                                <p className="pod-take-body">{c.take}</p>
                                <div className="pod-take-actions">
                                  {c.article_index && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-dark"
                                      onClick={() =>
                                        setScreen({
                                          view: "article",
                                          slug: currentSection.slug,
                                          index: c.article_index!,
                                        })
                                      }
                                    >
                                      Read Episode Brief →
                                    </button>
                                  )}
                                  {onToggleFollowPodcast && c.podcast_name && (
                                    <button
                                      type="button"
                                      className={`btn btn-sm ${isFav ? "btn-dark" : ""}`}
                                      onClick={() => void onToggleFollowPodcast(c.podcast_name)}
                                    >
                                      {isFav ? "★ Following Show" : "☆ Follow Show"}
                                    </button>
                                  )}
                                  {onMutePodcastShow && c.podcast_name && (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-subtle"
                                      disabled={isMuted}
                                      onClick={() => void onMutePodcastShow(c.podcast_name)}
                                    >
                                      {isMuted ? "Muted" : "Less of Show"}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {currentSection.local_cities && currentSection.local_cities.length > 0 && (
                <div className="privacy-box" style={{ marginBottom: 12, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
                  <span>
                    <strong>Location Radar:</strong> Filtered for{" "}
                    {currentSection.local_cities.join(" & ")}
                  </span>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {currentSection.local_cities.map((city) => (
                      <a
                        key={city}
                        className="btn btn-sm"
                        href={`https://news.google.com/search?q=${encodeURIComponent(city + " news")}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Live {city.split(",")[0]} Headlines ↗
                      </a>
                    ))}
                  </div>
                </div>
              )}
              <div className="editorial-prose">
                {renderCitedBlock(currentSection.editorial_paragraphs || [], currentSection.slug)}
              </div>

              {/* Bottom "Explore Stories" Drawer right beneath this Section Editorial */}
              <section
                aria-label={`Explore stories in ${currentSection.title}`}
                style={{
                  marginTop: 18,
                  paddingTop: 14,
                  borderTop: "1px solid var(--border)",
                }}
              >
                <button
                  type="button"
                  className="btn"
                  style={{
                    width: "100%",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "10px 14px",
                  }}
                  onClick={() =>
                    setExpandedStoriesBySlug((prev) => ({
                      ...prev,
                      [currentSection.slug]: !prev[currentSection.slug],
                    }))
                  }
                >
                  <span style={{ textAlign: "left" }}>
                    <strong>
                      {storiesExpanded ? "Hide" : "Explore"} Stories in {currentSection.title} (
                      {currentSection.articles.length})
                    </strong>
                    <span
                      style={{
                        display: "block",
                        fontSize: "0.76rem",
                        color: "var(--ink-soft)",
                        fontWeight: 400,
                      }}
                    >
                      {storiesExpanded
                        ? "Showing the curated source stories behind this editorial"
                        : "Tap to inspect the individual wire stories picked for this section"}
                    </span>
                  </span>
                  <span style={{ fontWeight: 700, fontSize: "0.8rem" }}>
                    {storiesExpanded ? "Collapse ▲" : "Explore ▼"}
                  </span>
                </button>

                {storiesExpanded && (
                  <div className="grid-2x3" style={{ marginTop: 12 }}>
                    {currentSection.articles.map((art) => (
                      <div key={art.uid} className="grid-card">
                        <div
                          role="button"
                          tabIndex={0}
                          style={{ cursor: "pointer" }}
                          onClick={() =>
                            setScreen({
                              view: "article",
                              slug: currentSection.slug,
                              index: art.index,
                            })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setScreen({
                                view: "article",
                                slug: currentSection.slug,
                                index: art.index,
                              });
                            }
                          }}
                        >
                          <div className="badge-row">
                            {art.is_outside_bubble && (
                              <span className="badge badge-bubble">OUTSIDE YOUR BUBBLE</span>
                            )}
                            {(art.developing_this_week || art.freshness_window === "120h") && (
                              <span className="badge">DEVELOPING THIS WEEK</span>
                            )}
                            {art.content_type === "podcast_brief" && (
                              <span className="badge badge-podcast">PODCAST BRIEF</span>
                            )}
                            {art.is_peer_reviewed_journal && (
                              <span className="badge badge-journal">JOURNAL</span>
                            )}
                            {art.is_wire_only && <span className="badge">WIRE</span>}
                            <span className="kicker" style={{ margin: 0 }}>
                              {art.source}
                              {art.published_at ? ` · ${formatShortStoryDate(art.published_at)}` : ""}
                            </span>
                          </div>
                          <h3 style={{ margin: "0 0 6px 0", fontSize: "1.02rem" }}>
                            {art.index}. {art.box_headline}
                          </h3>
                          <p style={{ margin: "0 0 6px 0", fontSize: "0.86rem" }}>
                            {art.short_hook}
                          </p>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 6,
                            justifyContent: "space-between",
                            alignItems: "center",
                            paddingTop: 6,
                            borderTop: "1px solid var(--border)",
                          }}
                        >
                          {renderArticleActions ? renderArticleActions(art, currentSection) : <span />}
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              setScreen({
                                view: "article",
                                slug: currentSection.slug,
                                index: art.index,
                              })
                            }
                          >
                            Read Brief →
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Newspaper Page-Turn Footer */}
              <div className="screen-nav-footer">
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    prevSec
                      ? setScreen({ view: "section", slug: prevSec.slug })
                      : setScreen({ view: "hub" })
                  }
                >
                  {prevSec ? `← Page ${pageNum - 1}: ${prevSec.title}` : "← Page 2: Section Hub"}
                </button>
                {nextSec ? (
                  <button
                    type="button"
                    className="btn btn-dark"
                    onClick={() => setScreen({ view: "section", slug: nextSec.slug })}
                  >
                    Page {pageNum + 1}: {nextSec.title} →
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-dark"
                    onClick={() => setScreen({ view: "front" })}
                  >
                    Back to Page 1: Front Page →
                  </button>
                )}
              </div>
            </article>
            );
          })()}

          {/* SCREEN 4: 2x3 STORY GRID */}
          {screen.view === "stories" && currentSection && (
            <section className="paper-box">
              <div className="badge-row" style={{ justifyContent: "space-between" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setScreen({ view: "section", slug: currentSection.slug })}
                >
                  ← Section Editorial
                </button>
                <span className="kicker" style={{ margin: 0 }}>
                  {isOutsideBubbleSection(currentSection) ? (
                    <span className="badge badge-bubble">
                      OUTSIDE YOUR BUBBLE · ADJACENT PERSPECTIVE
                    </span>
                  ) : (
                    `Page 4 · ${currentSection.title} (${currentSection.articles.length} Stories)`
                  )}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setScreen({ view: "hub" })}
                >
                  Hub
                </button>
              </div>

              <div className="grid-2x3">
                {currentSection.articles.map((art) => (
                  <div key={art.uid} className="grid-card">
                    <div
                      role="button"
                      tabIndex={0}
                      style={{ cursor: "pointer" }}
                      onClick={() =>
                        setScreen({
                          view: "article",
                          slug: currentSection.slug,
                          index: art.index,
                        })
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setScreen({
                            view: "article",
                            slug: currentSection.slug,
                            index: art.index,
                          });
                        }
                      }}
                    >
                      <div className="badge-row">
                        {art.is_outside_bubble && (
                          <span className="badge badge-bubble">OUTSIDE YOUR BUBBLE</span>
                        )}
                        {(art.developing_this_week || art.freshness_window === "120h") && (
                          <span className="badge">DEVELOPING THIS WEEK</span>
                        )}
                        {art.content_type === "podcast_brief" && (
                          <span className="badge badge-podcast">PODCAST BRIEF</span>
                        )}
                        {art.is_peer_reviewed_journal && (
                          <span className="badge badge-journal">JOURNAL</span>
                        )}
                        {art.is_wire_only && <span className="badge">WIRE</span>}
                        <span className="kicker" style={{ margin: 0 }}>
                          {art.source}
                          {art.published_at ? ` · ${formatShortStoryDate(art.published_at)}` : ""}
                        </span>
                      </div>
                      <h3 style={{ margin: "0 0 6px 0", fontSize: "1.04rem" }}>
                        {art.index}. {art.box_headline}
                      </h3>
                      <p style={{ margin: "0 0 6px 0", fontSize: "0.88rem" }}>
                        {art.short_hook}
                      </p>
                      <p
                        style={{
                          margin: 0,
                          fontFamily: "var(--font-sans)",
                          fontSize: "0.75rem",
                          color: "var(--ink-soft)",
                        }}
                      >
                        <strong>Why:</strong> {art.why_selected}
                      </p>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 6,
                        justifyContent: "space-between",
                        alignItems: "center",
                        paddingTop: 6,
                        borderTop: "1px solid var(--border)",
                      }}
                    >
                      {renderArticleActions ? renderArticleActions(art, currentSection) : <span />}
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          setScreen({
                            view: "article",
                            slug: currentSection.slug,
                            index: art.index,
                          })
                        }
                      >
                        Read Brief →
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* SCREEN 5: 1-PAGE STORY BRIEF */}
          {screen.view === "article" && currentSection && currentArticle && (
            <article className="paper-box">
              <div className="badge-row" style={{ justifyContent: "space-between" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setScreen({ view: "stories", slug: currentSection.slug })}
                >
                  ← {currentSection.title} Grid
                </button>
                <span className="kicker" style={{ margin: 0 }}>
                  Page 5 · Story {currentArticle.index} of {currentSection.articles.length}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setScreen({ view: "hub" })}
                >
                  Hub
                </button>
              </div>

              <div className="badge-row" style={{ marginTop: 10 }}>
                {(currentArticle.is_outside_bubble || isOutsideBubbleSection(currentSection)) && (
                  <span className="badge badge-bubble">
                    OUTSIDE YOUR BUBBLE · ADJACENT PERSPECTIVE
                  </span>
                )}
                {(currentArticle.developing_this_week || currentArticle.freshness_window === "120h") && (
                  <span className="badge">DEVELOPING THIS WEEK</span>
                )}
                {currentArticle.content_type === "podcast_brief" && (
                  <span className="badge badge-podcast">PODCAST BRIEF</span>
                )}
                {currentArticle.is_peer_reviewed_journal && (
                  <span className="badge badge-journal">PEER-REVIEWED JOURNAL</span>
                )}
                {currentArticle.is_wire_only && <span className="badge">PAYWALL WIRE</span>}
                <span className="badge">
                  {edition.llm_enhanced ? "AI-EDITED BRIEF" : "FEED SUMMARY"}
                </span>
                <span className="kicker" style={{ margin: 0 }}>
                  {currentArticle.source}
                  {currentArticle.published_at
                    ? ` · ${currentArticle.published_at.slice(0, 10)}`
                    : ""}
                </span>
              </div>

              <h2 className="headline">{currentArticle.box_headline || currentArticle.title}</h2>
              {currentArticle.title &&
                currentArticle.box_headline &&
                currentArticle.title.trim().toLowerCase() !==
                  currentArticle.box_headline.trim().toLowerCase() && (
                  <p
                    className="muted-meta"
                    style={{ margin: "-6px 0 12px 0", fontSize: "0.84rem" }}
                  >
                    Original headline: {currentArticle.title}
                  </p>
                )}

              <div className="why-banner">
                <strong>Why selected:</strong> {currentArticle.why_selected}
              </div>

              {currentArticle.content_type === "podcast_brief" && currentArticle.podcast_brief ? (
                <div className="podcast-panel">
                  <p className="kicker">4-Part Frontier Podcast Brief</p>
                  <p className="body-p">
                    <strong>1. Guest &amp; Credibility:</strong>{" "}
                    {currentArticle.podcast_brief.credibility}
                  </p>
                  <p className="body-p" style={{ marginBottom: 6 }}>
                    <strong>2. Frontier Takeaways:</strong>
                  </p>
                  <ul>
                    {currentArticle.podcast_brief.takeaways.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                  <blockquote style={{ margin: "10px 0", fontStyle: "italic" }}>
                    <strong>3. Verbatim Quote:</strong> "{currentArticle.podcast_brief.verbatim_quote}"
                  </blockquote>
                  {safeHttpUrl(currentArticle.podcast_brief.jump_url) && (
                    <a
                      className="btn btn-sm btn-dark"
                      href={safeHttpUrl(currentArticle.podcast_brief.jump_url)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      4. {currentArticle.podcast_brief.timestamp_label} ↗
                    </a>
                  )}
                </div>
              ) : (
                <>
                  {currentArticle.is_wire_only && (
                    <div className="privacy-box" style={{ marginBottom: 12 }}>
                      <strong>Honest Wire Pointer:</strong> This outlet is paywalled; Morning Gazette
                      never fabricates multi-paragraph summaries from short teasers. Read the
                      original article directly below.
                    </div>
                  )}
                  {(currentArticle.summary_paragraphs || []).map((p, idx) => (
                    <p className="body-p" key={idx}>
                      {p}
                    </p>
                  ))}
                </>
              )}

              {(currentArticle.corroborating_sources || []).length > 0 && (
                <div className="sources-cited">
                  <p className="kicker">
                    Corroborating Reputable Coverage ({(currentArticle.corroborating_sources || []).length + 1} Outlets)
                  </p>
                  {(currentArticle.corroborating_sources || []).map((c, idx) => (
                    <div key={idx} style={{ marginBottom: 6 }}>
                      <strong>{c.source}:</strong>{" "}
                      {safeHttpUrl(c.url) ? (
                        <a href={safeHttpUrl(c.url)} target="_blank" rel="noopener noreferrer">
                          {c.title}
                        </a>
                      ) : (
                        c.title
                      )}
                      {c.summary && (
                        <span style={{ color: "var(--ink-soft)" }}> — {c.summary}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* On-Demand Story Deep Dive Panel */}
              <div className="deep-dive-wrap">
                {!deepDiveMap[currentArticle.uid] ? (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={deepDiveLoadingUid === currentArticle.uid}
                      onClick={() => handleDeepDiveClick(currentArticle, currentSection)}
                    >
                      {deepDiveLoadingUid === currentArticle.uid
                        ? "Analyzing supply-chain & multi-source context…"
                        : apiKey
                          ? "🔍 Deep Dive This Story (AI Analysis)"
                          : "🔍 Deep Dive: Multi-Angle & Ecosystem Context"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-subtle"
                      onClick={() => void handleCopyStoryForExternalAi(currentArticle, currentSection)}
                    >
                      {copiedStoryAi ? "✓ Copied for ChatGPT / Claude!" : "📋 Copy Story Prompt for ChatGPT/Claude"}
                    </button>
                  </div>
                ) : (
                  <div className="deep-dive-box anim-slide-down">
                    <div className="deep-dive-head">
                      <span className="kicker" style={{ margin: 0 }}>
                        🔍 On-Demand Story Deep Dive ·{" "}
                        {deepDiveMap[currentArticle.uid].mode === "gemini"
                          ? "Gemini Analyst"
                          : "Multi-Source Ecosystem Context"}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          setDeepDiveMap((prev) => {
                            const next = { ...prev };
                            delete next[currentArticle.uid];
                            return next;
                          })
                        }
                      >
                        Close
                      </button>
                    </div>
                    <p className="body-p" style={{ fontSize: "0.94rem", marginBottom: 8 }}>
                      <strong>Core Signal:</strong> {deepDiveMap[currentArticle.uid].headline_takeaway}
                    </p>
                    <p className="body-p" style={{ fontSize: "0.92rem", marginBottom: 8 }}>
                      <strong>Mechanism &amp; Context:</strong>{" "}
                      {deepDiveMap[currentArticle.uid].mechanism_and_details}
                    </p>
                    <p className="body-p" style={{ fontSize: "0.92rem", marginBottom: 8 }}>
                      <strong>Supply-Chain &amp; Ecosystem Impact:</strong>{" "}
                      {deepDiveMap[currentArticle.uid].supply_chain_or_ecosystem_impact}
                    </p>
                    <p className="body-p" style={{ fontSize: "0.92rem", marginBottom: 10 }}>
                      <strong>Why It Matters for You:</strong>{" "}
                      {deepDiveMap[currentArticle.uid].why_it_matters_to_you}
                    </p>
                    {deepDiveMap[currentArticle.uid].follow_up_links.length > 0 && (
                      <div className="badge-row" style={{ marginBottom: 0 }}>
                        {deepDiveMap[currentArticle.uid].follow_up_links.map((lk) => (
                          <a
                            key={lk.label}
                            className="btn btn-sm"
                            href={safeHttpUrl(lk.url)}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {lk.label} ↗
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="screen-nav-footer">
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  {safeHttpUrl(currentArticle.url) && (
                    <a
                      className="btn btn-dark"
                      href={safeHttpUrl(currentArticle.url)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() =>
                        onArticleRead?.(currentArticle, currentSection, { openedSource: true })
                      }
                    >
                      Open Original ({currentArticle.source}) ↗
                    </a>
                  )}
                  {renderArticleActions && renderArticleActions(currentArticle, currentSection)}
                </div>

                <div style={{ display: "flex", gap: 6 }}>
                  {currentArticle.index > 1 && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        setScreen({
                          view: "article",
                          slug: currentSection.slug,
                          index: currentArticle.index - 1,
                        })
                      }
                    >
                      ← Prev Story
                    </button>
                  )}
                  {currentArticle.index < currentSection.articles.length && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        setScreen({
                          view: "article",
                          slug: currentSection.slug,
                          index: currentArticle.index + 1,
                        })
                      }
                    >
                      Next Story →
                    </button>
                  )}
                </div>
              </div>
            </article>
          )}
        </main>
      </div>

      {/* Pre-PDF / Pre-EPUB Optional Personalization Quick-Check Modal */}
      {exportModalMode && (
        <div
          className="modal-backdrop no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Pre-export personalization"
          onClick={() => !expBusy && setExportModalMode(null)}
        >
          <div className="paper-box export-modal anim-slide-down" onClick={(e) => e.stopPropagation()}>
            <div className="section-header-bar" style={{ marginBottom: 8 }}>
              <div>
                <p className="kicker" style={{ margin: 0 }}>
                  Optional Pre-{exportModalMode === "pdf" ? "PDF" : "Kindle .epub"} Personalization
                </p>
                <h2 className="headline" style={{ fontSize: "1.22rem", margin: "2px 0 0 0" }}>
                  Ready to Generate Your {exportModalMode === "pdf" ? "2-Page Print PDF" : "Kindle .epub"}?
                </h2>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={expBusy}
                onClick={() => setExportModalMode(null)}
              >
                ✕
              </button>
            </div>
            <p className="muted-meta" style={{ margin: "0 0 12px 0" }}>
              Export your current edition right away, or dial in Research Depth, Voice, or Ecosystem Focus before generating.
            </p>

            {onQuickPersonalizeForExport && (
              <div className="export-modal-grid">
                <div>
                  <label className="field-label" htmlFor="exp-masthead-name">
                    Name on Masthead
                  </label>
                  <input
                    id="exp-masthead-name"
                    className="input-text input-compact"
                    maxLength={60}
                    value={expName}
                    onChange={(e) => setExpName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="exp-voice-select">
                    Editorial Voice
                  </label>
                  <select
                    id="exp-voice-select"
                    className="select-input"
                    value={expTone}
                    onChange={(e) => setExpTone(e.target.value as EditorialTone)}
                  >
                    <option value="economist_sharp">Economist Sharp</option>
                    <option value="academic_rigorous">Research Rigor (PhD / Papers)</option>
                    <option value="blunt_bullets">Executive Bullets</option>
                    <option value="cozy_warm">Cozy &amp; Narrative</option>
                  </select>
                </div>
                <div>
                  <label className="field-label" htmlFor="exp-research-slider">
                    Cutting-Edge Research Paper Boost: <strong>{expResearchDepth}%</strong>
                  </label>
                  <input
                    id="exp-research-slider"
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    style={{ width: "100%" }}
                    value={expResearchDepth}
                    onChange={(e) => setExpResearchDepth(Number(e.target.value))}
                  />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, justifyContent: "center" }}>
                  <label className="toggle-pill">
                    <input
                      type="checkbox"
                      checked={expIncludeLocal}
                      onChange={(e) => setExpIncludeLocal(e.target.checked)}
                    />
                    Include Local Pulse ({effectiveBlueprint.profile.cities.map((c) => c.name.split(",")[0]).slice(0, 2).join(" & ")})
                  </label>
                  {effectiveBlueprint.editorial.ecosystem_lenses?.length ? (
                    <div className="focus-pill-row">
                      <span className="muted-meta" style={{ fontWeight: 700 }}>Ecosystem Focus:</span>
                      {([1, 2, 3] as const).map((lvl) => (
                        <button
                          key={lvl}
                          type="button"
                          className={`btn btn-sm ${expLensFocus === lvl ? "btn-dark" : ""}`}
                          onClick={() => setExpLensFocus(lvl)}
                        >
                          {lvl === 1 ? "Light" : lvl === 2 ? "Core" : "Deep"}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            )}

            <div className="export-modal-actions">
              {exportModalMode === "epub" && (
                <a
                  href="https://www.amazon.com/sendtokindle"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm btn-subtle"
                >
                  Open Amazon Send-to-Kindle ↗
                </a>
              )}
              <button
                type="button"
                className="btn btn-dark"
                disabled={expBusy}
                onClick={() => runDirectExport(exportModalMode, edition)}
              >
                {exportModalMode === "pdf" ? "Print / Save Current PDF Now" : "Download Current .epub Now"}
              </button>
              {onQuickPersonalizeForExport && (
                <button
                  type="button"
                  className="btn"
                  disabled={expBusy}
                  onClick={handleApplyAndExport}
                >
                  {expBusy
                    ? "Personalizing & Generating…"
                    : `Apply Tweaks & Export ${exportModalMode === "pdf" ? "PDF" : ".epub"} →`}
                </button>
              )}
              {onBackToSetup && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={expBusy}
                  onClick={() => {
                    setExportModalMode(null);
                    onBackToSetup();
                  }}
                >
                  Full Studio…
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* RECESSED EDITORIAL DESK DRAWER (ANTI-TINKERING DESIGN) */}
      {showDeskDrawer && (
        <div
          className="modal-backdrop no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Editorial Desk"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowDeskDrawer(false);
          }}
        >
          <div className="desk-drawer">
            <div className="badge-row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
              <div>
                <div className="kicker" style={{ margin: 0 }}>
                  Editorial Desk · Calm Controls
                </div>
                <h3 style={{ margin: "2px 0 0 0" }}>Managing Editor Settings</h3>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowDeskDrawer(false)}
              >
                Close ✕
              </button>
            </div>

            {/* 1. Ask Your Editor (Natural Language) */}
            {editorBarSlot && <div style={{ marginBottom: 14 }}>{editorBarSlot}</div>}

            {/* 2. Politics vs Business Toggle */}
            {onChangePoliticsBusiness && (
              <div className="desk-block">
                <div className="kicker">World Desk: Politics vs. Business</div>
                <div className="desk-seg-row">
                  {(
                    [
                      ["politics_heavy", "Heavy Politics"],
                      ["balanced", "Balanced"],
                      ["business_heavy", "Heavy Business"],
                    ] as const
                  ).map(([val, lbl]) => {
                    const active =
                      (effectiveBlueprint.editorial.politics_vs_business || "balanced") === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        className={`btn btn-sm ${active ? "btn-dark" : ""}`}
                        disabled={isRefreshing}
                        onClick={async () => {
                          await onChangePoliticsBusiness(val);
                          setShowDeskDrawer(false);
                        }}
                      >
                        {lbl}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 2B. Topic Mix: Auto Decide or Quick Less / More */}
            {onUpdateTopicMix && effectiveBlueprint.sections.length > 0 && (
              <div className="desk-block">
                <div className="badge-row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                  <span className="kicker" style={{ margin: 0 }}>
                    Topic Mix (Auto or More / Less)
                  </span>
                  <button
                    type="button"
                    className="link-quiet"
                    onClick={() => {
                      const reset: Record<string, SectionEmphasis> = {};
                      for (const s of effectiveBlueprint.sections) reset[s.slug] = "auto";
                      setDeskMixDraft(reset);
                    }}
                  >
                    ✨ Auto All
                  </button>
                </div>
                <div className="topic-mix-list topic-mix-compact">
                  {effectiveBlueprint.sections.map((s) => {
                    const cur = deskMixDraft[s.slug] || s.emphasis || "auto";
                    return (
                      <div key={s.slug} className="topic-mix-row">
                        <strong style={{ fontSize: "0.84rem" }}>{s.title}</strong>
                        <div className="mix-pills">
                          {(
                            [
                              ["less", "Less"],
                              ["auto", "Auto"],
                              ["more", "More"],
                            ] as const
                          ).map(([val, lbl]) => (
                            <button
                              key={val}
                              type="button"
                              className={`mix-pill ${cur === val ? "is-active" : ""}`}
                              onClick={() =>
                                setDeskMixDraft((prev) => ({ ...prev, [s.slug]: val }))
                              }
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-dark"
                    disabled={deskMixBusy || isRefreshing}
                    onClick={async () => {
                      setDeskMixBusy(true);
                      try {
                        await onUpdateTopicMix(deskMixDraft);
                        setShowDeskDrawer(false);
                      } finally {
                        setDeskMixBusy(false);
                      }
                    }}
                  >
                    {deskMixBusy ? "Applying…" : "Apply Topic Mix"}
                  </button>
                </div>
              </div>
            )}

            {/* 2. Living Personal Note to Your Editor */}
            {onSaveEditorNote && (
              <div className="desk-block">
                <div className="kicker">Personal Note to Your Editor (Mood / Focus Right Now)</div>
                <p className="landing-muted" style={{ margin: "0 0 6px 0", fontSize: "0.78rem" }}>
                  Tell your editor what&apos;s on your mind this week (e.g., &ldquo;Prepping for a
                  semiconductor architecture interview&rdquo; or &ldquo;Keep it calm &amp; science-focused&rdquo;).
                </p>
                <div className="inline-add-row">
                  <input
                    type="text"
                    className="text-input"
                    maxLength={240}
                    placeholder="Optional 1-sentence note to your editor…"
                    value={editorNoteDraft}
                    onChange={(e) => setEditorNoteDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-dark"
                    disabled={editorNoteBusy}
                    onClick={async () => {
                      setEditorNoteBusy(true);
                      try {
                        await onSaveEditorNote(editorNoteDraft);
                        setShowDeskDrawer(false);
                      } finally {
                        setEditorNoteBusy(false);
                      }
                    }}
                  >
                    {editorNoteBusy ? "Updating…" : "Save Note"}
                  </button>
                </div>
              </div>
            )}

            {/* 3. Free Multi-Provider API Key Status / Inline Upgrade */}
            {(onClearEditionCache || onHardResetCache) && (
              <div className="desk-block">
                <div className="kicker" style={{ marginBottom: 6 }}>
                  Local Cache &amp; Reset
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {onClearEditionCache && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={isRefreshing || !hasByokKey}
                      title={hasByokKey ? "Clear cache and rebuild a fresh AI edition" : "Add your own free Gemini or Groq key below to unlock on-demand rebuilds"}
                      onClick={async () => {
                        setShowDeskDrawer(false);
                        await onClearEditionCache();
                      }}
                    >
                      {hasByokKey ? "Rebuild Fresh Edition" : "🔒 Rebuild Fresh Edition (BYOK)"}
                    </button>
                  )}
                  {onHardResetCache && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={isRefreshing}
                      onClick={async () => {
                        setShowDeskDrawer(false);
                        await onHardResetCache();
                      }}
                    >
                      Reset Local Data
                    </button>
                  )}
                </div>
              </div>
            )}
            {onSaveApiKeyInline && (
              <div className="desk-block">
                <div className="badge-row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                  <span className="kicker" style={{ margin: 0 }}>
                    Free AI Engine (
                    {apiKey
                      ? `✓ ${getProviderDisplayName(apiKey)}${verifiedModel ? ` · ${verifiedModel}` : ""}`
                      : "Key-Free Basic Mode"}
                    )
                  </span>
                  <div style={{ display: "flex", gap: 10 }}>
                    <a
                      href="https://aistudio.google.com/apikey"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="link-quiet"
                    >
                      Gemini Free ↗
                    </a>
                    <a
                      href="https://console.groq.com/keys"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="link-quiet"
                    >
                      Groq Free ↗
                    </a>
                  </div>
                </div>
                <div className="inline-add-row">
                  <input
                    type="password"
                    className="text-input"
                    placeholder="Paste Gemini (AIza… / AQ.…), Groq (gsk_…), or OpenRouter (sk-or-…) key"
                    value={inlineKeyInput}
                    onChange={(e) => {
                      setInlineKeyInput(e.target.value);
                      setKeyTestResult(null);
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={keyTestBusy || !inlineKeyInput.trim()}
                    onClick={async () => {
                      setKeyTestBusy(true);
                      try {
                        setKeyTestResult(await testAiApiKey(inlineKeyInput));
                      } finally {
                        setKeyTestBusy(false);
                      }
                    }}
                  >
                    {keyTestBusy ? "Testing…" : "Test Key"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-dark"
                    disabled={inlineKeyBusy || (!inlineKeyInput.trim() && !apiKey)}
                    onClick={async () => {
                      setInlineKeyBusy(true);
                      try {
                        await onSaveApiKeyInline(inlineKeyInput);
                        setShowDeskDrawer(false);
                      } finally {
                        setInlineKeyBusy(false);
                      }
                    }}
                  >
                    {inlineKeyBusy ? "Saving…" : "Save & Re-Edit"}
                  </button>
                </div>
                {keyTestResult && (
                  <div
                    className={`key-test-pill ${keyTestResult.ok ? "is-ok" : "is-err"}`}
                    role="status"
                  >
                    {keyTestResult.ok ? "✓ " : "✕ "}
                    {keyTestResult.message}
                  </div>
                )}
              </div>
            )}

            {/* 4. Theme, Rebuild & Share */}
            <div className="desk-block">
              <div className="kicker">Reading Theme &amp; Actions</div>
              <div className="desk-seg-row" style={{ marginBottom: 10 }}>
                {(
                  [
                    ["broadsheet", "Broadsheet"],
                    ["modern", "Modern"],
                    ["eink_bw", "E-Ink B&W"],
                  ] as const
                ).map(([tId, tLabel]) => (
                  <button
                    key={tId}
                    type="button"
                    className={`btn btn-sm ${theme === tId ? "btn-dark" : ""}`}
                    onClick={() => onThemeChange(tId)}
                  >
                    {tLabel}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-sm btn-dark"
                  onClick={() => {
                    setShowDeskDrawer(false);
                    setKindleModalTab("relay");
                    setKindleModalOpen(true);
                  }}
                >
                  Kindle Delivery (Instant &amp; Daily Autopilot)
                </button>
                {onRefreshEdition && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isRefreshing}
                    onClick={() => {
                      setShowDeskDrawer(false);
                      onRefreshEdition();
                    }}
                  >
                    {isRefreshing ? "Compiling…" : "Rebuild Today's Edition"}
                  </button>
                )}
                {onOpenShare && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setShowDeskDrawer(false);
                      onOpenShare();
                    }}
                  >
                    Share Edition Template
                  </button>
                )}
              </div>
            </div>

            {/* 5. Deliberately Recessed Full Studio Unlock (Prevents Constant Tinkering) */}
            {onBackToSetup && (
              <div className="desk-lock-box">
                <div className="kicker" style={{ marginBottom: 4 }}>
                  Deep Customization (Intentionally Recessed){!hasByokKey ? " · 🔒 BYOK" : ""}
                </div>
                <p className="landing-muted" style={{ margin: "0 0 8px 0", fontSize: "0.82rem" }}>
                  {hasByokKey
                    ? "Morning Gazette is designed to be read calmly, not endlessly tweaked. Silent 21-day Auto-Learning already adapts to what you read and skip."
                    : "Add your own free Gemini or Groq API key above to unlock full Deep Customization."}
                </p>
                {!studioUnlockConfirm ? (
                  <button
                    type="button"
                    className="link-quiet"
                    disabled={!hasByokKey}
                    onClick={() => setStudioUnlockConfirm(true)}
                  >
                    {hasByokKey
                      ? "My role or interests changed — unlock full Setup Studio…"
                      : "🔒 Unlock full Setup Studio (BYOK key required)"}
                  </button>
                ) : (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span style={{ fontSize: "0.8rem", fontWeight: 600 }}>
                      Sure you want to edit feeds &amp; layout?
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-dark"
                      onClick={() => {
                        setShowDeskDrawer(false);
                        setStudioUnlockConfirm(false);
                        onBackToSetup();
                      }}
                    >
                      Open Full Setup Studio
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <KindleDeliveryModal
        open={kindleModalOpen}
        onClose={() => setKindleModalOpen(false)}
        blueprint={effectiveBlueprint}
        edition={edition}
        initialTab={kindleModalTab}
        onQuickPersonalizeForExport={onQuickPersonalizeForExport}
        onOpenFullStudio={onBackToSetup}
      />

      <PrintBroadsheet edition={edition} />
    </div>
  );
};
