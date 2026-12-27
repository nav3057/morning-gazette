import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  createDefaultBlueprint,
  validateBlueprint,
  type Blueprint,
  type BlueprintCity,
  type BlueprintSection,
  type EcosystemLens,
  type Edition,
  type EducationLevel,
  type SourcesCatalog,
  type TasteProfile,
  type ThemeMode,
} from "../schema/blueprint";
import {
  getProviderDisplayName,
  sanitizeApiKey,
  testAiApiKey,
  type ApiKeyTestResult,
} from "../engine/geminiClient";
import {
  detectExactCityViaGeolocation,
  GEMINI_KEY_PRIVACY_NOTICE,
} from "../onboarding/resumePdf";
import {
  buildEcosystemLensesForProfile,
  deriveSignalsFromEcosystemLenses,
  expandCustomEcosystemLensWithGemini,
} from "../onboarding/ecosystemGraph";
import { type FusedSignalSummary } from "../onboarding/dossierFusion";
import { getAutoLearningSummary } from "../editor/tasteProfile";
import { type HistoryAnalysisResult } from "../onboarding/historyImport";
import {
  blueprintToYamlConfig,
  encodeBlueprintPresetUrl,
  type ShareOptions,
} from "./sharePreset";
import {
  AUDIO_OPTIONS,
  buildLocalSectionTitle,
  ensureUniqueSlug,
  makeLocalNewsSection,
  mapInitialTabToStep,
  shortCityName,
  STARTER_COMBOS,
  summarizeCitiesShort,
  THEME_OPTIONS,
  TONE_OPTIONS,
  TOPIC_TILES,
  US_GLOBAL_CITIES,
  type DemoOption,
  type StarterCombo,
  type StepId,
  type StudioTab,
  type TopicTile,
} from "./studioPresets";
import { DossierIntakeCard } from "./DossierIntakeCard";
import { HistoryReviewCard } from "./HistoryReviewCard";
import { EcosystemStudioCard } from "./EcosystemStudioCard";
import { StepTopicsView } from "./StepTopicsView";
import { AdvancedFineTuneDrawer } from "./AdvancedFineTuneDrawer";
import { KindleDeliveryModal, type KindleDeliveryTab } from "../outputs/KindleDeliveryModal";

export type { StudioTab, DemoOption };

interface PersonalizationStudioProps {
  blueprint: Blueprint;
  catalog: SourcesCatalog | null;
  demos: DemoOption[];
  apiKey: string;
  refineWithAi: boolean;
  busy: boolean;
  initialTab?: StudioTab;
  hasActiveEdition: boolean;
  edition?: Edition | null;
  sharedBanner?: string | null;
  historyPreview?: HistoryAnalysisResult | null;
  tasteProfile?: TasteProfile;
  signalSummary?: FusedSignalSummary;
  onSaveAndCompile: (next: Blueprint) => Promise<void>;
  onThemePreview: (theme: ThemeMode) => void;
  onSaveApiKey: (key: string) => Promise<void>;
  onClearApiKey: () => Promise<void>;
  onToggleRefineWithAi: (next: boolean) => void;
  onOpenDemo: (demo: DemoOption) => Promise<void>;
  onImportPdf: (file: File, readerName?: string) => Promise<void>;
  onImportHistoryFile?: (file: File) => Promise<void>;
  onAnalyzePastedHistory?: (rawText: string) => void;
  onApplyHistoryBlueprint?: (next: Blueprint) => void;
  onDismissHistoryPreview?: () => void;
  onTogglePassiveTracking?: (enabled: boolean) => Promise<void>;
  onClearReadingHistory?: () => Promise<void>;
  onBuildFromBio: (bio: string, readerName?: string) => Promise<void>;
  onAutoFillStudioFromBio: (bio: string, readerName?: string) => Promise<void>;
  onExportJson: () => Promise<void>;
  onImportJson: (file: File) => Promise<void>;
  onResetAll: () => Promise<void>;
  onCancel?: () => void;
}

export const PersonalizationStudio: React.FC<PersonalizationStudioProps> = ({
  blueprint,
  catalog,
  demos,
  apiKey,
  refineWithAi,
  busy,
  initialTab = "start",
  hasActiveEdition,
  edition,
  sharedBanner,
  historyPreview,
  tasteProfile,
  signalSummary,
  onSaveAndCompile,
  onThemePreview,
  onSaveApiKey,
  onClearApiKey,
  onToggleRefineWithAi,
  onOpenDemo,
  onImportPdf,
  onImportHistoryFile,
  onAnalyzePastedHistory,
  onApplyHistoryBlueprint,
  onDismissHistoryPreview,
  onTogglePassiveTracking,
  onClearReadingHistory,
  onBuildFromBio,
  onAutoFillStudioFromBio,
  onExportJson,
  onImportJson,
  onResetAll,
  onCancel,
}) => {
  const [step, setStep] = useState<StepId>(() => mapInitialTabToStep(initialTab));
  const [draft, setDraft] = useState<Blueprint>(() => structuredClone(blueprint));
  const [activeComboId, setActiveComboId] = useState<string | null>(null);
  const [previewPulse, setPreviewPulse] = useState(0);
  const [inlineToast, setInlineToast] = useState<string | null>(null);
  const [focusHighlight, setFocusHighlight] = useState<"share" | "ai" | null>(null);
  const [kindleModalTab, setKindleModalTab] = useState<KindleDeliveryTab | null>(null);

  // Async action indicators
  const [lensExpanding, setLensExpanding] = useState(false);
  const [geoDetecting, setGeoDetecting] = useState(false);

  const autoLearnStats = useMemo(
    () => (tasteProfile ? getAutoLearningSummary(tasteProfile) : null),
    [tasteProfile]
  );

  const activeLenses: EcosystemLens[] = useMemo(() => {
    if (draft.editorial.ecosystem_lenses && draft.editorial.ecosystem_lenses.length > 0) {
      return draft.editorial.ecosystem_lenses;
    }
    return buildEcosystemLensesForProfile({
      rawText: `${draft.profile.role} ${draft.profile.field}`,
      pastInstitutions: draft.profile.past_institutions,
      domains: draft.sections.flatMap((s) => s.source_domains),
      educationLevel: draft.profile.education_level,
      researchDepth: draft.profile.research_depth,
    });
  }, [
    draft.editorial.ecosystem_lenses,
    draft.profile.role,
    draft.profile.field,
    draft.profile.past_institutions,
    draft.profile.education_level,
    draft.profile.research_depth,
    draft.sections,
  ]);

  const updateLenses = (nextLenses: EcosystemLens[]) => {
    const signals = deriveSignalsFromEcosystemLenses(nextLenses);
    setDraft((prev) => ({
      ...prev,
      editorial: {
        ...prev.editorial,
        ecosystem_lenses: nextLenses.slice(0, 6),
        boost_entities: Array.from(
          new Set([...signals.boostKeywords, ...prev.editorial.boost_entities])
        ).slice(0, 25),
      },
    }));
    triggerPreviewPulse();
  };

  const toggleLensAspect = (lensId: string, aspectId: string) => {
    const next = activeLenses.map((l) =>
      l.id !== lensId
        ? l
        : {
            ...l,
            aspects: l.aspects.map((a) =>
              a.id === aspectId ? { ...a, enabled: !a.enabled } : a
            ),
          }
    );
    updateLenses(next);
  };

  const setLensFocus = (lensId: string, focus: 1 | 2 | 3) => {
    const next = activeLenses.map((l) => (l.id === lensId ? { ...l, focus } : l));
    updateLenses(next);
  };

  const removeLens = (lensId: string) => {
    const next = activeLenses.filter((l) => l.id !== lensId);
    updateLenses(next);
  };

  const handleAddCustomLens = async (rawAnchor: string): Promise<boolean> => {
    const anchor = rawAnchor.trim();
    if (!anchor) return false;
    setLensExpanding(true);
    try {
      let created: EcosystemLens | null = null;
      if (apiKey?.trim()) {
        created = await expandCustomEcosystemLensWithGemini(anchor, draft, apiKey);
      }
      if (!created) {
        const built = buildEcosystemLensesForProfile({
          rawText: anchor,
          pastInstitutions: [anchor],
          domains: draft.sections.flatMap((s) => s.source_domains),
          educationLevel: draft.profile.education_level,
          researchDepth: draft.profile.research_depth,
        });
        created = built[0] || null;
      }
      if (created) {
        const filtered = activeLenses.filter((l) => l.id !== created!.id);
        updateLenses([created, ...filtered].slice(0, 4));
        showToast(`Added "${created.anchor}" ecosystem & supply-chain lens!`);
        return true;
      }
      return false;
    } finally {
      setLensExpanding(false);
    }
  };

  const setEducationPreset = (edu: EducationLevel, depth: number) => {
    const researchHeavy = depth >= 70;
    const syncedLenses = activeLenses.map((l) => ({
      ...l,
      aspects: l.aspects.map((a) =>
        a.id === "cutting_edge_research" ? { ...a, enabled: researchHeavy } : a
      ),
    }));
    setDraft((prev) => ({
      ...prev,
      profile: {
        ...prev.profile,
        education_level: edu,
        research_depth: depth,
      },
      editorial: {
        ...prev.editorial,
        tone: edu === "phd" ? "academic_rigorous" : prev.editorial.tone,
        news_vs_growth_ratio: edu === "phd" ? 0.5 : prev.editorial.news_vs_growth_ratio,
        ecosystem_lenses: syncedLenses,
      },
    }));
    triggerPreviewPulse();
    showToast(
      edu === "phd"
        ? "PhD mode ON — primary research papers (arXiv/bioRxiv/PubMed) boosted!"
        : `Research depth calibrated to ${depth}%`
    );
  };

  const handleDetectMyCity = async () => {
    setGeoDetecting(true);
    try {
      const detected = await detectExactCityViaGeolocation();
      const filtered = draft.profile.cities.filter(
        (c) => c.name.toLowerCase() !== detected.name.toLowerCase()
      );
      updateProfile({ cities: [detected, ...filtered].slice(0, 5) });
      triggerPreviewPulse();
      showToast(`Detected your current location: ${detected.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not detect location.");
    } finally {
      setGeoDetecting(false);
    }
  };

  const addAlmaMater = (raw: string) => {
    const items = raw
      .split(",")
      .map((s) => s.trim().slice(0, 80))
      .filter(Boolean);
    if (items.length === 0) return;
    const merged = Array.from(new Set([...(draft.profile.alma_mater || []), ...items])).slice(0, 5);
    updateProfile({ alma_mater: merged });
  };

  const addPastInstitution = (raw: string) => {
    const items = raw
      .split(",")
      .map((s) => s.trim().slice(0, 80))
      .filter(Boolean);
    if (items.length === 0) return;
    const merged = Array.from(
      new Set([...(draft.profile.past_institutions || []), ...items])
    ).slice(0, 8);
    const updatedLenses = buildEcosystemLensesForProfile({
      rawText: `${draft.profile.field} ${merged.join(" ")}`,
      pastInstitutions: merged,
      domains: draft.sections.flatMap((s) => s.source_domains),
      educationLevel: draft.profile.education_level,
      researchDepth: draft.profile.research_depth,
      existingLenses: draft.editorial.ecosystem_lenses,
    });
    const lensSigs = deriveSignalsFromEcosystemLenses(updatedLenses);
    setDraft((prev) => ({
      ...prev,
      profile: { ...prev.profile, past_institutions: merged },
      editorial: {
        ...prev.editorial,
        ecosystem_lenses: updatedLenses,
        boost_entities: Array.from(
          new Set([...lensSigs.boostKeywords, ...prev.editorial.boost_entities])
        ).slice(0, 25),
      },
    }));
    triggerPreviewPulse();
  };

  // API key & Share
  const [apiKeyInput, setApiKeyInput] = useState(apiKey);
  const [keyTestBusy, setKeyTestBusy] = useState(false);
  const [keyTestResult, setKeyTestResult] = useState<ApiKeyTestResult | null>(null);
  const [shareOpts, setShareOpts] = useState<ShareOptions>({
    anonymizeName: true,
    includeCities: false,
    includeWatchlist: true,
  });
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  const shareCardRef = useRef<HTMLElement | null>(null);
  const aiCardRef = useRef<HTMLElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (msg: string) => {
    setInlineToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setInlineToast(null), 3200);
  };

  useEffect(() => {
    setDraft(structuredClone(blueprint));
  }, [blueprint]);

  useEffect(() => {
    setApiKeyInput(apiKey);
  }, [apiKey]);

  useEffect(() => {
    setStep(mapInitialTabToStep(initialTab));
    if (initialTab === "share" || initialTab === "ai") {
      setFocusHighlight(initialTab);
      const t = window.setTimeout(() => {
        const el = initialTab === "share" ? shareCardRef.current : aiCardRef.current;
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 120);
      const t2 = window.setTimeout(() => setFocusHighlight(null), 2200);
      return () => {
        window.clearTimeout(t);
        window.clearTimeout(t2);
      };
    }
    return undefined;
  }, [initialTab]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const validation = useMemo(() => validateBlueprint(draft), [draft]);

  const hasLocalNews = useMemo(
    () => draft.sections.some((s) => s.slug === "local_news" || s.slug.startsWith("local_")),
    [draft.sections]
  );

  const selectedDomainSet = useMemo(
    () =>
      new Set(
        draft.sections
          .filter((s) => s.slug !== "local_news" && !s.slug.startsWith("local_"))
          .flatMap((s) => s.source_domains)
      ),
    [draft.sections]
  );

  const domainEntries = useMemo(() => {
    const entries = Object.entries(catalog?.domains || {}).map(([id, info]) => ({
      id,
      label: info.label || id,
      feedCount: info.feed_count ?? info.feeds?.length ?? info.sources?.length ?? 0,
    }));
    if (entries.length > 0) return entries.sort((a, b) => a.label.localeCompare(b.label));
    return TOPIC_TILES.map((t) => ({ id: t.domain, label: t.title, feedCount: 4 }));
  }, [catalog]);

  const domainFeedCount = useMemo(() => {
    const map: Record<string, number> = {};
    for (const d of domainEntries) map[d.id] = d.feedCount;
    return map;
  }, [domainEntries]);

  const allCatalogSources = useMemo(() => {
    const names = new Set<string>();
    for (const info of Object.values(catalog?.domains || {})) {
      for (const s of info.sources || info.feeds || []) {
        if (s.name) names.add(s.name);
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [catalog]);

  const shareUrl = useMemo(() => {
    if (!validation.valid) return "";
    return encodeBlueprintPresetUrl(draft, shareOpts);
  }, [draft, shareOpts, validation.valid]);

  const triggerPreviewPulse = () => setPreviewPulse((p) => p + 1);

  // Draft updaters
  const updateProfile = (patch: Partial<Blueprint["profile"]>) => {
    setDraft((prev) => {
      const nextCities = patch.cities ?? prev.profile.cities;
      const nextSections =
        patch.cities && prev.sections.some((s) => s.slug === "local_news")
          ? prev.sections.map((s) =>
              s.slug === "local_news" ? { ...s, title: buildLocalSectionTitle(nextCities) } : s
            )
          : prev.sections;
      return {
        ...prev,
        profile: { ...prev.profile, ...patch, outside_bubble_locked: true },
        sections: nextSections,
      };
    });
  };

  const updateEditorial = (patch: Partial<Blueprint["editorial"]>) => {
    setDraft((prev) => ({
      ...prev,
      editorial: { ...prev.editorial, ...patch },
    }));
  };

  const updatePresentation = (patch: Partial<Blueprint["presentation"]>) => {
    setDraft((prev) => ({
      ...prev,
      presentation: { ...prev.presentation, ...patch },
    }));
    if (patch.theme) onThemePreview(patch.theme);
  };

  const updateSection = (idx: number, patch: Partial<BlueprintSection>) => {
    setDraft((prev) => ({
      ...prev,
      sections: prev.sections.map((s, i) =>
        i === idx ? { ...s, ...patch, outside_bubble_slot: true } : s
      ),
    }));
  };

  // 1-click Starter Combo
  const applyStarterCombo = (combo: StarterCombo) => {
    setActiveComboId(combo.id);
    setDraft((prev) => {
      const hasDefaultSingleCity =
        prev.profile.cities.length === 1 &&
        prev.profile.cities[0].name === "San Francisco, CA";
      const nextCities =
        combo.suggestedCities && hasDefaultSingleCity
          ? combo.suggestedCities
          : prev.profile.cities.length > 0
          ? prev.profile.cities
          : [US_GLOBAL_CITIES[0]];

      const hadLocalBefore = prev.sections.some((s) => s.slug === "local_news");
      const wantLocal = Boolean(combo.includeLocalNews || hadLocalBefore);

      const comboSections: BlueprintSection[] = combo.sections.map((s) => ({
        slug: s.slug,
        title: s.title,
        source_domains: [...s.source_domains],
        stories: 6,
        include_podcasts: s.include_podcasts ?? true,
        outside_bubble_slot: true,
        expires_at: null,
      }));

      const sections = wantLocal
        ? [makeLocalNewsSection(nextCities), ...comboSections].slice(0, 12)
        : comboSections;

      return {
        ...prev,
        profile: {
          ...prev.profile,
          role: combo.role,
          field: combo.field,
          watchlist: [...combo.watchlist],
          cities: nextCities,
          growth_goals: [...combo.growthGoals],
          outside_bubble_locked: true,
        },
        editorial: {
          ...prev.editorial,
          tone: combo.tone,
        },
        sections,
      };
    });
    triggerPreviewPulse();
    showToast(`Loaded "${combo.title}" — customize your city & topics or build now!`);
  };

  // Toggle Location-Based Local News ON/OFF
  const toggleLocalNews = () => {
    if (hasLocalNews) {
      const remaining = draft.sections.filter(
        (s) => s.slug !== "local_news" && !s.slug.startsWith("local_")
      );
      if (remaining.length === 0) {
        showToast("Pick at least 1 other topic before turning off Local News.");
        return;
      }
      setDraft((prev) => ({
        ...prev,
        sections: prev.sections.filter(
          (s) => s.slug !== "local_news" && !s.slug.startsWith("local_")
        ),
      }));
      triggerPreviewPulse();
      showToast("Removed Local News section (your cities stay in the Weather strip).");
      return;
    }

    if (draft.sections.length >= 12) {
      showToast("Max 12 sections reached — remove one topic to add Local News.");
      return;
    }

    const cities =
      draft.profile.cities.length > 0 ? draft.profile.cities : [US_GLOBAL_CITIES[0]];
    const localSec = makeLocalNewsSection(cities);
    setDraft((prev) => ({
      ...prev,
      profile: { ...prev.profile, cities },
      sections: [localSec, ...prev.sections],
    }));
    triggerPreviewPulse();
    showToast(`Added "${localSec.title}" to the front of your paper!`);
  };

  // Toggle a City Quick Chip
  const toggleCityChip = (city: BlueprintCity) => {
    const exists = draft.profile.cities.some(
      (c) => c.name.toLowerCase() === city.name.toLowerCase()
    );
    if (exists) {
      if (draft.profile.cities.length <= 1) {
        showToast("Keep at least 1 home city for weather & local news.");
        return;
      }
      updateProfile({
        cities: draft.profile.cities.filter(
          (c) => c.name.toLowerCase() !== city.name.toLowerCase()
        ),
      });
      triggerPreviewPulse();
      return;
    }
    if (draft.profile.cities.length >= 5) {
      showToast("Up to 5 cities supported — remove one first.");
      return;
    }
    updateProfile({ cities: [...draft.profile.cities, city] });
    triggerPreviewPulse();
  };

  // Toggle a 1-Tap Topic Tile
  const toggleTopicTile = (tile: TopicTile) => {
    const isActive = selectedDomainSet.has(tile.domain);
    if (isActive) {
      // Remove section or strip domain from multi-domain section
      const nextSections: BlueprintSection[] = [];
      for (const sec of draft.sections) {
        if (sec.slug === "local_news" || sec.slug.startsWith("local_")) {
          nextSections.push(sec);
          continue;
        }
        if (sec.source_domains.includes(tile.domain)) {
          if (sec.source_domains.length <= 1) {
            // drop this section
            continue;
          }
          nextSections.push({
            ...sec,
            source_domains: sec.source_domains.filter((d) => d !== tile.domain),
          });
        } else {
          nextSections.push(sec);
        }
      }
      if (nextSections.length === 0) {
        showToast("Keep at least 1 section in your newspaper.");
        return;
      }
      setDraft((prev) => ({ ...prev, sections: nextSections }));
      triggerPreviewPulse();
      return;
    }

    if (draft.sections.length >= 12) {
      showToast("Max 12 sections reached — tap an active topic to remove one.");
      return;
    }
    const newSec: BlueprintSection = {
      slug: ensureUniqueSlug(tile.domain, -1, draft.sections),
      title: tile.title,
      source_domains: [tile.domain],
      stories: 6,
      include_podcasts: tile.domain !== "sports",
      outside_bubble_slot: true,
      expires_at: null,
    };
    setDraft((prev) => ({ ...prev, sections: [...prev.sections, newSec] }));
    triggerPreviewPulse();
  };

  const moveSection = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= draft.sections.length) return;
    setDraft((prev) => {
      const arr = [...prev.sections];
      const [moved] = arr.splice(idx, 1);
      arr.splice(target, 0, moved);
      return { ...prev, sections: arr };
    });
  };

  const removeSection = (idx: number) => {
    if (draft.sections.length <= 1) {
      showToast("Keep at least 1 section in your newspaper.");
      return;
    }
    setDraft((prev) => ({
      ...prev,
      sections: prev.sections.filter((_, i) => i !== idx),
    }));
  };

  const cycleStoryCount = (idx: number) => {
    const cur = draft.sections[idx]?.stories || 6;
    const next = cur <= 6 ? 9 : cur <= 9 ? 12 : 6;
    updateSection(idx, { stories: next });
  };

  const toggleDomainInSection = (secIdx: number, domainId: string) => {
    setDraft((prev) => {
      const target = prev.sections[secIdx];
      if (!target) return prev;
      const has = target.source_domains.includes(domainId);
      if (has && target.source_domains.length <= 1) return prev;
      if (!has && target.source_domains.length >= 10) return prev;
      const nextDomains = has
        ? target.source_domains.filter((d) => d !== domainId)
        : [...target.source_domains, domainId];
      return {
        ...prev,
        sections: prev.sections.map((s, i) =>
          i === secIdx ? { ...s, source_domains: nextDomains } : s
        ),
      };
    });
  };

  const addSearchedCity = (city: BlueprintCity) => {
    if (!draft.profile.cities.some((c) => c.name.toLowerCase() === city.name.toLowerCase())) {
      updateProfile({ cities: [...draft.profile.cities, city] });
      triggerPreviewPulse();
    }
  };

  const copyToClipboard = async (text: string, label: string) => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        setCopiedNotice(`${label} copied to clipboard!`);
        setTimeout(() => setCopiedNotice(null), 3500);
        return;
      }
    } catch {
      // Fallback for non-HTTPS LAN IPs
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "true");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      setCopiedNotice(
        ok
          ? `${label} copied to clipboard!`
          : "Copy failed — select and copy manually from the box."
      );
      setTimeout(() => setCopiedNotice(null), 3500);
    } catch {
      setCopiedNotice("Copy failed — select and copy manually from the box.");
    }
  };

  const downloadYaml = () => {
    const yaml = blueprintToYamlConfig(draft);
    const blob = new Blob([yaml], { type: "text/yaml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "config.yaml";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const handleCompileClick = () => {
    const safeDraft: Blueprint = {
      ...draft,
      profile: {
        ...draft.profile,
        name: draft.profile.name.trim() || "Reader",
        role: draft.profile.role.trim() || "Reader",
        field: draft.profile.field.trim() || "Technology & World",
      },
    };
    onSaveAndCompile(safeDraft);
  };

  const stepIndex = step === "start" ? 1 : step === "topics" ? 2 : 3;

  return (
    <div className="studio-wrap wizard-wrap">
      {sharedBanner && (
        <div className="status-banner studio-shared-banner anim-slide-down">
          <span>{sharedBanner}</span>
        </div>
      )}

      {/* Compact Live Mini-Broadsheet Preview Strip */}
      <section
        key={`preview-${previewPulse}`}
        className={`paper-box live-preview-card ${previewPulse > 0 ? "anim-preview-pulse" : ""}`}
      >
        <div className="live-preview-top">
          <div>
            <div className="live-preview-kicker">
              LIVE NEWSPAPER PREVIEW ·{" "}
              {draft.profile.cities.map((c) => shortCityName(c.name)).join(" · ") || "San Francisco"}
              {hasLocalNews ? " · 📍 Local News ON" : ""}
            </div>
            <h1 className="live-preview-title">
              {draft.profile.name.trim() && draft.profile.name.trim() !== "Reader"
                ? `${draft.profile.name.trim()}’s Morning Gazette`
                : "Your Morning Gazette"}
            </h1>
          </div>
          <div className="live-preview-actions">
            {hasActiveEdition && onCancel && (
              <button type="button" className="btn btn-sm" onClick={onCancel}>
                Back to Paper
              </button>
            )}
            <button
              type="button"
              className="btn btn-dark btn-cta"
              disabled={busy || !validation.valid}
              onClick={handleCompileClick}
            >
              {busy ? "Building Edition…" : "Build My Newspaper →"}
            </button>
          </div>
        </div>

        <div className="live-preview-chips" aria-label="Selected sections preview">
          {draft.sections.map((sec) => (
            <span
              key={sec.slug}
              className={`preview-chip anim-chip-pop ${
                sec.slug === "local_news" ? "preview-chip-local" : ""
              }`}
            >
              {sec.slug === "local_news" ? "📍 " : ""}
              {sec.title}
            </span>
          ))}
        </div>

        <div className="live-preview-meta">
          <span>
            <strong>{draft.sections.length}</strong> sections ·{" "}
            {TONE_OPTIONS.find((t) => t.value === draft.editorial.tone)?.label} ·{" "}
            {THEME_OPTIONS.find((t) => t.value === draft.presentation.theme)?.label}
            {draft.profile.alma_mater?.length
              ? ` · 🎓 ${draft.profile.alma_mater.slice(0, 2).join(", ")}`
              : ""}
            {draft.profile.past_institutions?.length
              ? ` · 🏢 ${draft.profile.past_institutions.slice(0, 2).join(", ")}`
              : ""}
            {draft.profile.education_level && draft.profile.education_level !== "other"
              ? ` · 🔬 ${draft.profile.education_level.toUpperCase()} (${draft.profile.research_depth ?? 40}% papers)`
              : ""}
            {draft.profile.roots_country ? ` · 🌏 Roots: ${draft.profile.roots_country}` : ""}
          </span>
          <div className="quick-demo-strip">
            <span className="muted-meta">Or peek a sample:</span>
            {demos.map((d) => (
              <button
                key={d.id}
                type="button"
                className="link-pill"
                disabled={busy}
                onClick={() => onOpenDemo(d)}
              >
                {d.title}
              </button>
            ))}
          </div>
        </div>

        {inlineToast && (
          <div className="inline-toast anim-slide-down" role="status">
            {inlineToast}
          </div>
        )}
      </section>

      {/* Animated 3-Step Progress Stepper */}
      <nav className="wizard-stepper" aria-label="Customization steps">
        <div
          className="wizard-progress-track"
          aria-hidden="true"
        >
          <div
            className="wizard-progress-fill"
            style={{ width: `${((stepIndex - 1) / 2) * 100}%` }}
          />
        </div>
        {(
          [
            {
              id: "start",
              num: 1,
              title: hasActiveEdition || signalSummary?.hasResume ? "Your Context & AI" : "Start",
              sub: "Resume, AI prompt & lenses",
            },
            { id: "topics", num: 2, title: "Local & Topics", sub: "City + 1-tap tiles" },
            { id: "finish", num: 3, title: "Style & Share", sub: "Voice, look & link" },
          ] as Array<{ id: StepId; num: number; title: string; sub: string }>
        ).map((item) => {
          const isCurrent = step === item.id;
          const isDone = stepIndex > item.num;
          return (
            <button
              key={item.id}
              type="button"
              className={`wizard-step-btn ${isCurrent ? "is-current" : ""} ${
                isDone ? "is-done" : ""
              }`}
              aria-current={isCurrent ? "step" : undefined}
              onClick={() => setStep(item.id)}
            >
              <span className="wizard-step-dot">{isDone ? "✓" : item.num}</span>
              <span className="wizard-step-text">
                <strong>{item.title}</strong>
                <span>{item.sub}</span>
              </span>
            </button>
          );
        })}
      </nav>

      {/* ==================== STEP 1: STARTER COMBOS OR MAGIC AUTO-FILL ==================== */}
      {step === "start" && (
        <div className="wizard-panel anim-step-enter" key="step-start">
          {/* Interactive History / Bookmarks / Chrome Extension Review Card */}
          {historyPreview && (
            <HistoryReviewCard
              historyPreview={historyPreview}
              draft={draft}
              catalog={catalog}
              onDismiss={onDismissHistoryPreview}
              onApply={(nextBp) => {
                setDraft(nextBp);
                triggerPreviewPulse();
                if (onApplyHistoryBlueprint) onApplyHistoryBlueprint(nextBp);
              }}
            />
          )}

          {/* Unified Zero-Friction Drop Everything Dossier (Cumulative Multi-Signal Fusion) */}
          <DossierIntakeCard
            draft={draft}
            busy={busy}
            signalSummary={signalSummary}
            onUpdateProfile={updateProfile}
            onImportPdf={onImportPdf}
            onImportHistoryFile={onImportHistoryFile}
            onAnalyzePastedHistory={onAnalyzePastedHistory}
            onAutoFillStudioFromBio={onAutoFillStudioFromBio}
            onBuildFromBio={onBuildFromBio}
            onAddAlmaMater={addAlmaMater}
            onAddPastInstitution={addPastInstitution}
            onCopyToClipboard={copyToClipboard}
            onShowToast={showToast}
          />

          {/* Interactive Broad -> Specific Ecosystem Lenses + Education Research Depth + Smart Places */}
          <EcosystemStudioCard
            draft={draft}
            activeLenses={activeLenses}
            hasLocalNews={hasLocalNews}
            geoDetecting={geoDetecting}
            lensExpanding={lensExpanding}
            onDetectMyCity={handleDetectMyCity}
            onToggleCityChip={toggleCityChip}
            onToggleLocalNews={toggleLocalNews}
            onSetEducationPreset={setEducationPreset}
            onChangeResearchDepth={(depth) => updateProfile({ research_depth: depth })}
            onSetLensFocus={setLensFocus}
            onRemoveLens={removeLens}
            onToggleLensAspect={toggleLensAspect}
            onAddCustomLens={handleAddCustomLens}
          />

          {/* Hide Starter Combos when user already has a Resume/personal blueprint so it never feels like a ghost reset */}
          {hasActiveEdition ||
          signalSummary?.hasResume ||
          Boolean(draft.profile.current_employer) ||
          draft.profile.name !== "Reader" ? (
            <details className="paper-box" style={{ padding: "14px 18px" }}>
              <summary className="kicker" style={{ cursor: "pointer", margin: 0 }}>
                Need a clean slate? Expand optional 1-tap Starter Templates (replaces current sections)
              </summary>
              <div className="combo-grid" style={{ marginTop: 12 }}>
                {STARTER_COMBOS.map((combo, idx) => {
                  const isSelected = activeComboId === combo.id;
                  return (
                    <button
                      key={combo.id}
                      type="button"
                      style={{ animationDelay: `${idx * 40}ms` }}
                      className={`combo-card anim-card-rise ${isSelected ? "combo-card-active" : ""}`}
                      onClick={() => applyStarterCombo(combo)}
                    >
                      <div className="combo-card-top">
                        <span className="combo-icon" aria-hidden="true">
                          {combo.icon}
                        </span>
                        <span className={`combo-badge ${isSelected ? "combo-badge-active" : ""}`}>
                          {isSelected ? "✓ Selected" : combo.badge}
                        </span>
                      </div>
                      <h3 className="combo-title">{combo.title}</h3>
                      <p className="combo-tagline">{combo.tagline}</p>
                      <div className="combo-pills">
                        {combo.includeLocalNews && (
                          <span className="mini-pill mini-pill-local">📍 Local Pulse</span>
                        )}
                        {combo.sections.map((s) => (
                          <span key={s.slug} className="mini-pill">
                            {s.title}
                          </span>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </details>
          ) : (
            <section className="paper-box">
              <div className="step-intro" style={{ marginBottom: 10 }}>
                <div>
                  <p className="kicker">Or 1-Tap Starter Combos · Zero Files Needed</p>
                  <h2 className="headline" style={{ fontSize: "1.24rem", marginBottom: 2 }}>
                    Pick a Ready-Made Newspaper Vibe
                  </h2>
                </div>
              </div>

              <div className="combo-grid">
                {STARTER_COMBOS.map((combo, idx) => {
                  const isSelected = activeComboId === combo.id;
                  return (
                    <button
                      key={combo.id}
                      type="button"
                      style={{ animationDelay: `${idx * 40}ms` }}
                      className={`combo-card anim-card-rise ${isSelected ? "combo-card-active" : ""}`}
                      onClick={() => applyStarterCombo(combo)}
                    >
                      <div className="combo-card-top">
                        <span className="combo-icon" aria-hidden="true">
                          {combo.icon}
                        </span>
                        <span className={`combo-badge ${isSelected ? "combo-badge-active" : ""}`}>
                          {isSelected ? "✓ Selected" : combo.badge}
                        </span>
                      </div>
                      <h3 className="combo-title">{combo.title}</h3>
                      <p className="combo-tagline">{combo.tagline}</p>
                      <div className="combo-pills">
                        {combo.includeLocalNews && (
                          <span className="mini-pill mini-pill-local">📍 Local Pulse</span>
                        )}
                        {combo.sections.map((s) => (
                          <span key={s.slug} className="mini-pill">
                            {s.title}
                          </span>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ==================== STEP 2: LOCATION-BASED LOCAL NEWS + 1-TAP TOPIC TILES ==================== */}
      {step === "topics" && (
        <StepTopicsView
          draft={draft}
          hasLocalNews={hasLocalNews}
          selectedDomainSet={selectedDomainSet}
          domainFeedCount={domainFeedCount}
          onToggleLocalNews={toggleLocalNews}
          onToggleCityChip={toggleCityChip}
          onAddCity={addSearchedCity}
          onToggleTopicTile={toggleTopicTile}
          onCycleStoryCount={cycleStoryCount}
          onMoveSection={moveSection}
          onRemoveSection={removeSection}
          onShowToast={showToast}
        />
      )}

      {/* ==================== STEP 3: STYLE, AUDIO, AI KEY, SHARE + FINE-TUNE DRAWER ==================== */}
      {step === "finish" && (
        <div className="wizard-panel anim-step-enter" key="step-finish">
          <div className="studio-grid-2">
            {/* Editorial Voice */}
            <section className="paper-box">
              <p className="kicker">Step 3A · Writing Style</p>
              <h2 className="headline" style={{ fontSize: "1.22rem" }}>
                Editorial Voice
              </h2>
              <div className="option-card-grid">
                {TONE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`option-card option-card-animated ${
                      draft.editorial.tone === opt.value ? "option-card-active" : ""
                    }`}
                    onClick={() => updateEditorial({ tone: opt.value })}
                  >
                    <strong>
                      {opt.icon} {opt.label}
                    </strong>
                    <span>{opt.desc}</span>
                  </button>
                ))}
              </div>
            </section>

            {/* Newspaper Look (Live Preview) */}
            <section className="paper-box">
              <p className="kicker">Step 3B · Live Visual Theme</p>
              <h2 className="headline" style={{ fontSize: "1.22rem" }}>
                Newspaper Look
              </h2>
              <div className="theme-card-stack">
                {THEME_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`option-card option-card-animated theme-row-card ${
                      draft.presentation.theme === opt.value ? "option-card-active" : ""
                    }`}
                    onClick={() => updatePresentation({ theme: opt.value })}
                  >
                    <div className="swatch-row" aria-hidden="true">
                      {opt.swatches.map((hex, i) => (
                        <span
                          key={i}
                          className="swatch-dot"
                          style={{ background: hex }}
                        />
                      ))}
                    </div>
                    <div className="theme-row-text">
                      <strong>{opt.label}</strong>
                      <span>{opt.desc}</span>
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {/* Morning Audio */}
            <section className="paper-box">
              <p className="kicker">Step 3C · Spoken Digest</p>
              <h2 className="headline" style={{ fontSize: "1.22rem" }}>
                Morning Audio Style
              </h2>
              <div className="option-card-grid">
                {AUDIO_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`option-card option-card-animated ${
                      draft.presentation.audio_style === opt.value ? "option-card-active" : ""
                    }`}
                    onClick={() => updatePresentation({ audio_style: opt.value })}
                  >
                    <strong>
                      {opt.icon} {opt.label}
                    </strong>
                    <span>{opt.desc}</span>
                  </button>
                ))}
              </div>
            </section>

            {/* Optional AI Editor Key (BYOK) */}
            <section
              ref={aiCardRef}
              id="studio-ai-card"
              className={`paper-box ${focusHighlight === "ai" ? "card-highlight-pulse" : ""}`}
            >
              <p className="kicker">Optional · Stored in Browser localStorage Only</p>
              <h2 className="headline" style={{ fontSize: "1.22rem" }}>
                AI Editor API Key (BYOK)
              </h2>
              <p className="muted-meta" style={{ marginTop: 0, marginBottom: 10 }}>
                {apiKey
                  ? `✓ Active (${getProviderDisplayName(apiKey)}) — AI-rewritten headlines, why-it-matters lines & editorials enabled.`
                  : "Works in key-free local mode! Paste your own free Gemini (AIza… / AQ.…), Groq (gsk_…), or OpenRouter (sk-or-…) key for AI-edited headlines & analysis."}
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input
                  type="password"
                  aria-label="AI Editor API Key"
                  className="input-text"
                  style={{ flex: "1 1 200px" }}
                  placeholder="Gemini (AIza… / AQ.…), Groq (gsk_…), or OpenRouter (sk-or-…)"
                  value={apiKeyInput}
                  onChange={(e) => {
                    setApiKeyInput(e.target.value);
                    setKeyTestResult(null);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={keyTestBusy || !sanitizeApiKey(apiKeyInput)}
                  onClick={async () => {
                    setKeyTestBusy(true);
                    try {
                      const res = await testAiApiKey(apiKeyInput);
                      setKeyTestResult(res);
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
                  onClick={async () => {
                    const cleaned = sanitizeApiKey(apiKeyInput);
                    setApiKeyInput(cleaned);
                    await onSaveApiKey(cleaned);
                  }}
                >
                  Save Key
                </button>
                {apiKey && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={async () => {
                      setKeyTestResult(null);
                      await onClearApiKey();
                    }}
                  >
                    Remove Key
                  </button>
                )}
              </div>
              {keyTestResult && (
                <div
                  className={`key-test-pill ${keyTestResult.ok ? "is-ok" : "is-err"}`}
                  role="status"
                  style={{ marginTop: 8 }}
                >
                  {keyTestResult.ok ? "✓ " : "✕ "}
                  {keyTestResult.message}
                </div>
              )}
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 8, fontSize: "0.76rem" }}>
                <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" className="link-quiet">
                  Get Free Gemini Key ↗
                </a>
                <a href="https://console.groq.com/keys" target="_blank" rel="noopener noreferrer" className="link-quiet">
                  Get Free Groq Key ↗
                </a>
                <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer" className="link-quiet">
                  Get OpenRouter Key ↗
                </a>
              </div>
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  marginTop: 10,
                  fontFamily: "var(--font-sans)",
                  fontSize: "0.78rem",
                }}
              >
                <input
                  type="checkbox"
                  checked={refineWithAi}
                  onChange={(e) => onToggleRefineWithAi(e.target.checked)}
                />
                Use Gemini to refine resume/bio auto-fill when key is present
              </label>
              <details className="privacy-details">
                <summary>Privacy &amp; billing notice</summary>
                <p style={{ margin: "6px 0" }}>{GEMINI_KEY_PRIVACY_NOTICE.freeTierWarning}</p>
                <p style={{ margin: "4px 0 0 0" }}>{GEMINI_KEY_PRIVACY_NOTICE.paygRecommendation}</p>
              </details>
            </section>

            {/* Share With Friends */}
            <section
              ref={shareCardRef}
              id="studio-share-card"
              className={`paper-box ${focusHighlight === "share" ? "card-highlight-pulse" : ""}`}
              style={{ gridColumn: "1 / -1" }}
            >
              <div className="section-header-bar" style={{ marginBottom: 8 }}>
                <div>
                  <p className="kicker">Zero Accounts · Instant Template Link</p>
                  <h2 className="headline" style={{ fontSize: "1.22rem", marginBottom: 2 }}>
                    Share This Newspaper Setup With Friends
                  </h2>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-dark"
                    disabled={!shareUrl}
                    onClick={() => copyToClipboard(shareUrl, "Shareable link")}
                  >
                    Copy Share Link
                  </button>
                  <button type="button" className="btn" onClick={downloadYaml}>
                    Download config.yaml
                  </button>
                </div>
              </div>
              <p className="muted-meta" style={{ marginTop: 0, marginBottom: 10 }}>
                Friends open your link to start from your exact topics, tone, and look — then tweak
                their own city &amp; sections. Your API key and history are never shared.
              </p>
              <div className="badge-row" style={{ marginBottom: 8 }}>
                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={shareOpts.anonymizeName}
                    onChange={(e) =>
                      setShareOpts((o) => ({ ...o, anonymizeName: e.target.checked }))
                    }
                  />
                  Hide my name (&ldquo;Reader&rdquo;)
                </label>
                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={shareOpts.includeWatchlist}
                    onChange={(e) =>
                      setShareOpts((o) => ({ ...o, includeWatchlist: e.target.checked }))
                    }
                  />
                  Include stock watchlist
                </label>
                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={shareOpts.includeCities}
                    onChange={(e) =>
                      setShareOpts((o) => ({ ...o, includeCities: e.target.checked }))
                    }
                  />
                  Include my cities
                </label>
              </div>
              <details className="privacy-details" style={{ marginTop: 6 }}>
                <summary>Inspect raw shareable preset link ({shareUrl.length} chars)</summary>
                <input
                  type="text"
                  readOnly
                  aria-label="Shareable preset URL"
                  className="input-text"
                  style={{ fontFamily: "monospace", fontSize: "0.76rem", marginTop: 6 }}
                  value={shareUrl || "Fix blueprint validation errors to generate a share link."}
                />
              </details>
              {copiedNotice && (
                <div className="inline-toast anim-slide-down" style={{ marginTop: 8 }}>
                  {copiedNotice}
                </div>
              )}
            </section>

            {/* Automatic Daily Kindle Delivery (All 3 Options) */}
            <section
              id="studio-kindle-card"
              className="paper-box"
              style={{ gridColumn: "1 / -1" }}
            >
              <div className="section-header-bar" style={{ marginBottom: 8 }}>
                <div>
                  <p className="kicker">E-Ink Broadsheet · Instant or Automatic Daily Delivery</p>
                  <h2 className="headline" style={{ fontSize: "1.22rem", marginBottom: 2 }}>
                    Automatic Daily Kindle Delivery
                  </h2>
                </div>
                <button
                  type="button"
                  className="btn btn-dark"
                  onClick={() => setKindleModalTab("relay")}
                >
                  Open Kindle Delivery Desk →
                </button>
              </div>
              <p className="muted-meta" style={{ marginTop: 0, marginBottom: 12 }}>
                Send your personalized newspaper to Kindle E-Ink right now or set up hands-free
                daily morning delivery — pick whichever path fits you best:
              </p>
              <div className="kindle-studio-grid">
                <div className="kindle-studio-tile">
                  <div className="kicker" style={{ marginBottom: 2 }}>
                    Option 1 · 10 sec
                  </div>
                  <strong>Instant Send (.epub)</strong>
                  <p className="muted-meta" style={{ margin: "4px 0 10px 0" }}>
                    Download today&apos;s strict EPUB 3 and drop it onto Amazon&apos;s official web
                    uploader. Zero whitelisting.
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setKindleModalTab("instant")}
                  >
                    Instant Send →
                  </button>
                </div>
                <div className="kindle-studio-tile">
                  <div className="kicker" style={{ marginBottom: 2 }}>
                    Option 2 · Path A (30 sec)
                  </div>
                  <strong>Daily Autopilot · Cloud Relay</strong>
                  <p className="muted-meta" style={{ margin: "4px 0 10px 0" }}>
                    Connect your local or Cloudflare Worker relay, whitelist once, and wake up to
                    a fresh Kindle edition daily.
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm btn-dark"
                    onClick={() => setKindleModalTab("relay")}
                  >
                    Configure Cloud Relay →
                  </button>
                </div>
                <div className="kindle-studio-tile">
                  <div className="kicker" style={{ marginBottom: 2 }}>
                    Option 3 · Path B ($0 Forever)
                  </div>
                  <strong>Own Gmail / Apps Script</strong>
                  <p className="muted-meta" style={{ margin: "4px 0 10px 0" }}>
                    Generate a personalized <code>Code.gs</code> script that emails your Kindle
                    directly from your own Google account.
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setKindleModalTab("apps_script")}
                  >
                    Generate Code.gs →
                  </button>
                </div>
              </div>
            </section>
          </div>

          {/* Collapsible Power-User Fine-Tune Drawer */}
          <AdvancedFineTuneDrawer
            draft={draft}
            catalog={catalog}
            tasteProfile={tasteProfile}
            autoLearnStats={autoLearnStats}
            domainEntries={domainEntries}
            allCatalogSources={allCatalogSources}
            onSetDraft={setDraft}
            onUpdateProfile={updateProfile}
            onUpdateEditorial={updateEditorial}
            onUpdateSection={updateSection}
            onToggleDomainInSection={toggleDomainInSection}
            onTogglePassiveTracking={onTogglePassiveTracking}
            onClearReadingHistory={onClearReadingHistory}
            onExportJson={onExportJson}
            onImportJson={onImportJson}
            onResetDefault={() => {
              const def = createDefaultBlueprint();
              setDraft(def);
              setActiveComboId(null);
              onThemePreview(def.presentation.theme);
              showToast("Loaded clean default template.");
            }}
            onResetAll={onResetAll}
          />
        </div>
      )}

      {/* Sleek Sticky Bottom Navigation Dock */}
      <div className="wizard-dock" role="region" aria-label="Step navigation">
        <div className="wizard-dock-inner">
          <div className="wizard-dock-status">
            {validation.valid ? (
              <span>
                <strong>{draft.sections.length}</strong> sections ·{" "}
                {summarizeCitiesShort(draft.profile.cities)}
                {hasLocalNews ? " · 📍 Local ON" : ""}
              </span>
            ) : (
              <span style={{ fontWeight: 700 }}>⚠ {validation.errors[0]}</span>
            )}
          </div>
          <div className="wizard-dock-btns">
            {step !== "start" && (
              <button
                type="button"
                className="btn"
                onClick={() => setStep(step === "finish" ? "topics" : "start")}
              >
                ← Back
              </button>
            )}
            {step === "start" && (
              <button
                type="button"
                className="btn btn-dark"
                onClick={() => {
                  setStep("topics");
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                Next: City &amp; Topics →
              </button>
            )}
            {step === "topics" && (
              <button
                type="button"
                className="btn btn-dark"
                onClick={() => {
                  setStep("finish");
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                Next: Style &amp; Share →
              </button>
            )}
            {step === "finish" ? (
              <button
                type="button"
                className="btn btn-dark"
                disabled={busy || !validation.valid}
                onClick={handleCompileClick}
              >
                {busy ? "Building…" : "Build My Newspaper →"}
              </button>
            ) : (
              <button
                type="button"
                className="btn"
                disabled={busy || !validation.valid}
                onClick={handleCompileClick}
              >
                {busy ? "Building…" : "Build Now"}
              </button>
            )}
          </div>
        </div>
      </div>

      <KindleDeliveryModal
        open={kindleModalTab !== null}
        onClose={() => setKindleModalTab(null)}
        blueprint={draft}
        edition={edition ?? null}
        initialTab={kindleModalTab ?? "instant"}
      />
    </div>
  );
};
