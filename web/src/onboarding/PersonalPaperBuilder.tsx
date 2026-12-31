import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AudioStyle,
  Blueprint,
  EditorialTone,
  InferredSuggestion,
  SourcesCatalog,
  ThemeMode,
} from "../schema/blueprint";
import {
  buildBlueprintFromResumeOrBio,
  detectNonEnglishRequest,
  extractTextFromPdfFile,
  finalizeBlueprint,
  geocodeCityViaOpenMeteo,
  inferBlueprintFromText,
  instantLocalCitySuggestions,
  searchCitiesViaOpenMeteo,
  summarizePdfTextForIntake,
  type CityAutocompleteOption,
} from "./resumePdf";
import { AI_CONTEXT_PROMPT, parseAiContextResponse } from "./aiContextPrompt";
import { EditorialPressroomOverlay } from "./EditorialPressroomOverlay";
import { fuseBlueprintsCumulatively } from "./dossierFusion";
import { generateInferredSuggestions } from "./ecosystemGraph";
import { prefetchLiveSignalsForBlueprint } from "../engine/pipeline";
import type { PressroomInputChannels } from "./EditorialPressroomOverlay";
import {
  beginHouseTrialBuild,
  getProviderDisplayName,
  hasEffectiveAiAccess,
  resolveEffectiveApiKey,
  sanitizeApiKey,
  testAiApiKey,
  type ApiKeyTestResult,
} from "../engine/geminiClient";

interface PersonalPaperBuilderProps {
  catalog: SourcesCatalog | null;
  existingBlueprint: Blueprint | null;
  apiKey: string;
  theme: ThemeMode;
  busy: boolean;
  onBack: () => void;
  onThemeChange: (theme: ThemeMode) => void;
  onSaveApiKey: (key: string, verifiedModel?: string) => Promise<void>;
  onBuildAndSave: (blueprint: Blueprint, channels?: PressroomInputChannels) => Promise<void>;
}

type ProviderGuideId = "gemini" | "groq" | "openrouter";

const PROVIDER_GUIDES: Record<
  ProviderGuideId,
  {
    name: string;
    badge: string;
    quotaNote: string;
    url: string;
    urlLabel: string;
    keyPrefix: string;
    steps: string[];
  }
> = {
  gemini: {
    name: "Google Gemini",
    badge: "Free Tier · No Card",
    quotaNote: "Uses ~5–6 calls/day (~1% of Google AI Studio's free daily quota).",
    url: "https://aistudio.google.com/apikey",
    urlLabel: "Open Google AI Studio ↗",
    keyPrefix: "AIza… or AQ.…",
    steps: [
      "Sign in at Google AI Studio (aistudio.google.com/apikey).",
      "Click 'Create API key' and copy the key (starts with AIza… or AQ.…).",
      "Paste it in the Editor's Desk (or below) — stored only in this browser's localStorage.",
    ],
  },
  groq: {
    name: "Groq (Llama 3.3 70B)",
    badge: "Ultra-Fast · Free Tier",
    quotaNote: "Uses ~5–6 calls/day (~1% of Groq's generous free daily token quota).",
    url: "https://console.groq.com/keys",
    urlLabel: "Open Groq Console ↗",
    keyPrefix: "gsk_…",
    steps: [
      "Create a free account at console.groq.com/keys.",
      "Click 'Create API Key' and copy the key (starts with gsk_…).",
      "Paste it below — Morning Gazette auto-detects Groq and routes directly from your browser.",
    ],
  },
  openrouter: {
    name: "OpenRouter",
    badge: "Multi-Model · Free Routes",
    quotaNote: "Uses ~5–6 calls/day on free-tier routes (Gemini Flash / Llama 3.3).",
    url: "https://openrouter.ai/keys",
    urlLabel: "Open OpenRouter Keys ↗",
    keyPrefix: "sk-or-…",
    steps: [
      "Sign in at openrouter.ai/keys and click 'Create Key'.",
      "Copy your key (starts with sk-or-…).",
      "Paste it below — auto-detected and stored strictly in this browser.",
    ],
  },
};

interface KeyContextChecklist {
  filledCount: number;
  totalCount: number;
  items: Array<{
    id: "role" | "industry" | "city" | "home" | "interests";
    label: string;
    filled: boolean;
    valuePreview?: string;
    suggestionHint?: string;
  }>;
}

function computeKeyContextChecklist(inputs: {
  bioText: string;
  aiText: string;
  pdfName: string;
  roleQuick: string;
  industryQuick: string;
  homeCountryQuick: string;
  cityQuick: string;
  almaMaterQuick: string;
  interestsQuick: string;
}): KeyContextChecklist {
  const combined = [
    inputs.bioText,
    inputs.aiText,
    inputs.roleQuick,
    inputs.industryQuick,
    inputs.homeCountryQuick,
    inputs.cityQuick,
    inputs.almaMaterQuick,
    inputs.interestsQuick,
  ]
    .join(" ")
    .trim();

  const hasRole = Boolean(inputs.roleQuick.trim());
  const hasIndustry = Boolean(inputs.industryQuick.trim());
  const hasCity = Boolean(inputs.cityQuick.trim());
  const hasHome = Boolean(inputs.homeCountryQuick.trim());
  const hasInterests = Boolean(inputs.interestsQuick.trim()) || combined.split(/\s+/).length >= 25;

  const items: KeyContextChecklist["items"] = [
    {
      id: "role",
      label: "Role & Company",
      filled: hasRole,
      valuePreview: inputs.roleQuick.trim() || undefined,
      suggestionHint: "Add your job title or current focus",
    },
    {
      id: "industry",
      label: "Industry / Field",
      filled: hasIndustry,
      valuePreview: inputs.industryQuick.trim() || undefined,
      suggestionHint: "Add your core sector or sub-specialty",
    },
    {
      id: "city",
      label: "Current City",
      filled: hasCity,
      valuePreview: inputs.cityQuick.trim() || undefined,
      suggestionHint: "Unlocks local news, °F/°C weather & geo breaking wire",
    },
    {
      id: "home",
      label: "Home Country / Roots",
      filled: hasHome,
      valuePreview: inputs.homeCountryQuick.trim() || undefined,
      suggestionHint: "Optional second country or hometown corridor",
    },
    {
      id: "interests",
      label: "Key Beats & Watchlist",
      filled: hasInterests,
      valuePreview: inputs.interestsQuick.trim() || undefined,
      suggestionHint: "Named beats, hobbies, or stock tickers",
    },
  ];

  return {
    filledCount: items.filter((i) => i.filled).length,
    totalCount: items.length,
    items,
  };
}

export const PersonalPaperBuilder: React.FC<PersonalPaperBuilderProps> = ({
  catalog,
  existingBlueprint,
  apiKey,
  theme,
  busy,
  onBack,
  onThemeChange,
  onSaveApiKey,
  onBuildAndSave,
}) => {
  // 3 cumulative intake channels (prefill bioText from localStorage when reopening builder!)
  const [bioText, setBioText] = useState(() => {
    if (!existingBlueprint) return "";
    try {
      return window.localStorage.getItem("mg_last_bio_text") || "";
    } catch {
      return "";
    }
  });
  const [aiText, setAiText] = useState("");
  const [pdfText, setPdfText] = useState("");
  const [pdfName, setPdfName] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);

  // Quick gamified context boosters (prefilled from existingBlueprint when reopening builder!)
  const [roleQuick, setRoleQuick] = useState(() => {
    if (!existingBlueprint) return "";
    const parts = [
      existingBlueprint.profile.role,
      existingBlueprint.profile.current_employer,
    ].filter((x) => x && x !== "Builder & Lifelong Learner");
    return parts.join(", ");
  });
  const [industryQuick, setIndustryQuick] = useState(
    () => existingBlueprint?.profile.field || ""
  );
  const [cityQuick, setCityQuick] = useState(() => {
    const cur = existingBlueprint?.profile.cities?.find((c) => c.role === "current") || existingBlueprint?.profile.cities?.[0];
    return cur?.name || "";
  });
  const [homeCountryQuick, setHomeCountryQuick] = useState(
    () => existingBlueprint?.profile.roots_country || ""
  );
  const [almaMaterQuick, setAlmaMaterQuick] = useState(
    () => (existingBlueprint?.profile.alma_mater || []).join(", ")
  );
  const [interestsQuick, setInterestsQuick] = useState(() => {
    const beats = existingBlueprint?.profile.checklist_interests || [];
    const favs = existingBlueprint?.profile.personal_favorites || [];
    const tickers = existingBlueprint?.profile.watchlist || [];
    return Array.from(new Set([...beats, ...favs, ...tickers])).join(", ");
  });
  const [userEditedQuickBoosters, setUserEditedQuickBoosters] = useState(false);
  const [autoFillNotice, setAutoFillNotice] = useState<string | null>(null);
  const [parsedLocationHints, setParsedLocationHints] = useState<string[]>([]);
  const contextPanelRef = useRef<HTMLElement | null>(null);

  // Save Your Style controls
  const [tone, setTone] = useState<EditorialTone>(
    existingBlueprint?.editorial.tone || "economist_sharp"
  );
  const [selectedTheme, setSelectedTheme] = useState<ThemeMode>(theme);
  const [audioStyle, setAudioStyle] = useState<AudioStyle>(
    existingBlueprint?.presentation.audio_style || "executive_5m"
  );

  // BYOK Provider Guide
  const [guideTab, setGuideTab] = useState<ProviderGuideId>("gemini");
  const [keyInput, setKeyInput] = useState(apiKey);
  const [keyTesting, setKeyTesting] = useState(false);
  const [keyTestRes, setKeyTestRes] = useState<ApiKeyTestResult | null>(null);

  const [buildError, setBuildError] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  // Step 2 verification checkpoint ("Confirm What Your Editor Heard")
  const [pendingBlueprint, setPendingBlueprint] = useState<Blueprint | null>(null);
  const [nonEnglishNote, setNonEnglishNote] = useState<string | null>(null);
  const [cityQuickOptions, setCityQuickOptions] = useState<CityAutocompleteOption[]>([]);
  const [showCityQuickDropdown, setShowCityQuickDropdown] = useState(false);
  const [cityAddInput, setCityAddInput] = useState("");
  const [cityAddOptions, setCityAddOptions] = useState<CityAutocompleteOption[]>([]);
  const [showCityAddDropdown, setShowCityAddDropdown] = useState(false);
  const [cityAddBusy, setCityAddBusy] = useState(false);
  const [interestAddInput, setInterestAddInput] = useState("");
  const [exclusionAddInput, setExclusionAddInput] = useState("");
  const [acceptedVerifySuggestions, setAcceptedVerifySuggestions] = useState<string[]>([]);
  const [suggestionOffset, setSuggestionOffset] = useState(0);
  const prefetchedInitRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Instant city autocomplete for Quick Context city input
  useEffect(() => {
    const q = cityQuick.trim();
    if (!showCityQuickDropdown || q.length < 2) {
      setCityQuickOptions([]);
      return;
    }
    const localHits = instantLocalCitySuggestions(q, 6, "current");
    if (localHits.length > 0) setCityQuickOptions(localHits);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchCitiesViaOpenMeteo(q, 6, "current").then((opts) => {
        if (cancelled) return;
        const merged = [...localHits];
        for (const o of opts) {
          if (!merged.some((m) => m.city.name.toLowerCase() === o.city.name.toLowerCase())) {
            merged.push(o);
          }
        }
        setCityQuickOptions(merged.slice(0, 6));
      });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cityQuick, showCityQuickDropdown]);

  // Instant city autocomplete for Step 2 Verify city input
  useEffect(() => {
    const q = cityAddInput.trim();
    if (!showCityAddDropdown || q.length < 2) {
      setCityAddOptions([]);
      return;
    }
    const localHits = instantLocalCitySuggestions(q, 6, "current");
    if (localHits.length > 0) setCityAddOptions(localHits);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchCitiesViaOpenMeteo(q, 6, "current").then((opts) => {
        if (cancelled) return;
        const merged = [...localHits];
        for (const o of opts) {
          if (!merged.some((m) => m.city.name.toLowerCase() === o.city.name.toLowerCase())) {
            merged.push(o);
          }
        }
        setCityAddOptions(merged.slice(0, 6));
      });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cityAddInput, showCityAddDropdown]);

  // Pre-warm live news, weather & market quotes as soon as Step 2 Verify mounts
  useEffect(() => {
    if (!pendingBlueprint) {
      prefetchedInitRef.current = false;
      setSuggestionOffset(0);
      return;
    }
    if (!prefetchedInitRef.current) {
      prefetchedInitRef.current = true;
      prefetchLiveSignalsForBlueprint(pendingBlueprint);
      return;
    }
    const timer = window.setTimeout(() => {
      prefetchLiveSignalsForBlueprint(pendingBlueprint);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [pendingBlueprint]);

  const allVerifySuggestions = useMemo<InferredSuggestion[]>(() => {
    if (!pendingBlueprint) return [];
    return generateInferredSuggestions(pendingBlueprint);
  }, [pendingBlueprint]);

  const verifySuggestions = useMemo<InferredSuggestion[]>(() => {
    if (allVerifySuggestions.length <= 3) return allVerifySuggestions;
    const out: InferredSuggestion[] = [];
    for (let i = 0; i < 3; i += 1) {
      out.push(allVerifySuggestions[(suggestionOffset + i) % allVerifySuggestions.length]);
    }
    return out;
  }, [allVerifySuggestions, suggestionOffset]);

  const verifyInterests = useMemo<string[]>(() => {
    if (!pendingBlueprint) return [];
    if (pendingBlueprint.profile.checklist_interests && pendingBlueprint.profile.checklist_interests.length > 0) {
      return pendingBlueprint.profile.checklist_interests;
    }
    return (pendingBlueprint.editorial.boost_entities || []).slice(0, 10);
  }, [pendingBlueprint]);

  const keyChecklist = useMemo(
    () =>
      computeKeyContextChecklist({
        bioText,
        aiText,
        pdfName,
        roleQuick,
        industryQuick,
        homeCountryQuick,
        cityQuick,
        almaMaterQuick,
        interestsQuick,
      }),
    [bioText, aiText, pdfName, roleQuick, industryQuick, homeCountryQuick, cityQuick, almaMaterQuick, interestsQuick]
  );

  // Instant local extraction from Option 1 (Bio), Option 2 (AI prompt), or Option 3 (Resume PDF)
  // Auto-fills Role, Industry, Current City, Home Country, Alma Mater & Key Beats/Tickers into the Context Panel below!
  const applyQuickContextFromSource = (
    sourceKind: "bio" | "ai" | "pdf",
    rawSourceText: string,
    scrollIntoView = true
  ) => {
    const clean = rawSourceText.trim();
    if (!clean) {
      setBuildError(
        sourceKind === "bio"
          ? "Write 2+ sentences in Option 1 first."
          : sourceKind === "ai"
            ? "Paste your ChatGPT/Claude/Gemini reply in Option 2 first."
            : "Upload a Resume or LinkedIn PDF in Option 3 first."
      );
      return;
    }
    setBuildError(null);
    let parsedBp: Blueprint;
    let rawCityHints: string[] = [];
    if (sourceKind === "ai") {
      const res = parseAiContextResponse(clean, { catalog });
      parsedBp = res.blueprint;
      rawCityHints = res.rawCities || [];
    } else {
      const res = inferBlueprintFromText(
        sourceKind === "pdf" ? summarizePdfTextForIntake(clean) : clean,
        { catalog }
      );
      parsedBp = res.blueprint;
    }

    const roleStr = [
      parsedBp.profile.role && parsedBp.profile.role !== "Builder & Lifelong Learner"
        ? parsedBp.profile.role
        : "",
      parsedBp.profile.current_employer || "",
    ]
      .filter(Boolean)
      .join(", ");
    if (roleStr) setRoleQuick(roleStr);
    if (parsedBp.profile.field && parsedBp.profile.field !== "Technology, Science & Macro") {
      setIndustryQuick(parsedBp.profile.field);
    }

    const primaryCity =
      rawCityHints[0] ||
      parsedBp.profile.cities.find((c) => c.role === "current")?.name ||
      parsedBp.profile.cities[0]?.name ||
      "";
    if (primaryCity) setCityQuick(primaryCity);

    const roots =
      parsedBp.profile.roots_country ||
      rawCityHints[1] ||
      parsedBp.profile.cities.find((c) => c.role === "roots")?.name ||
      "";
    if (roots) setHomeCountryQuick(roots);

    if (parsedBp.profile.alma_mater && parsedBp.profile.alma_mater.length > 0) {
      setAlmaMaterQuick(parsedBp.profile.alma_mater.join(", "));
    }

    const extractedBeats = Array.from(
      new Set([
        ...(parsedBp.profile.checklist_interests || []),
        ...(parsedBp.profile.personal_favorites || []),
        ...(parsedBp.profile.watchlist || []),
      ])
    )
      .filter((x) => x.length >= 2)
      .slice(0, 12);
    if (extractedBeats.length > 0) {
      setInterestsQuick(extractedBeats.join(", "));
    }
    setUserEditedQuickBoosters(false);

    // Collect grounded secondary city/roots hints parsed from the user's own text
    const locHints = Array.from(
      new Set([
        ...rawCityHints.slice(1),
        ...parsedBp.profile.cities.map((c) => c.name),
        ...(parsedBp.profile.roots_country ? [parsedBp.profile.roots_country] : []),
      ])
    ).filter((loc) => loc && loc.toLowerCase() !== primaryCity.toLowerCase());
    setParsedLocationHints(locHints.slice(0, 4));

    const labelMap = {
      bio: "Option 1 (2-sentence bio)",
      ai: "Option 2 (AI context prompt)",
      pdf: "Option 3 (Resume PDF)",
    };
    setAutoFillNotice(`Auto-filled your key editor context from ${labelMap[sourceKind]} — review or tighten any blank field below.`);
    if (scrollIntoView) {
      window.setTimeout(() => {
        contextPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 60);
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(AI_CONTEXT_PROMPT);
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 2600);
    } catch {
      setBuildError("Could not copy automatically — please copy the prompt manually.");
    }
  };

  const handlePdfUpload = async (file?: File) => {
    if (!file) return;
    setPdfBusy(true);
    setBuildError(null);
    try {
      const text = await extractTextFromPdfFile(file);
      if (!text || text.length < 20) {
        setBuildError("Could not read text from this PDF. Try a text-based Resume or LinkedIn PDF.");
      } else {
        setPdfText(text);
        setPdfName(file.name);
        // Immediately auto-fill Quick Context Boosters from the locally parsed PDF
        applyQuickContextFromSource("pdf", text, true);
      }
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : "Unable to read PDF locally.");
    } finally {
      setPdfBusy(false);
    }
  };

  const handleSubmitBuild = async () => {
    setBuildError(null);
    const structuredQuickBits = [
      roleQuick.trim() ? `Role & company: ${roleQuick.trim()}.` : "",
      industryQuick.trim() ? `Industry & field: ${industryQuick.trim()}.` : "",
      cityQuick.trim() ? `Currently based in ${cityQuick.trim()}.` : "",
      homeCountryQuick.trim() ? `Originally from / home country ties: ${homeCountryQuick.trim()}.` : "",
      almaMaterQuick.trim() ? `Alma mater & academic roots: ${almaMaterQuick.trim()}.` : "",
      interestsQuick.trim() ? `Personal interests & watchlist: ${interestsQuick.trim()}.` : "",
    ]
      .filter(Boolean)
      .join(" ");

    const combinedBio = [bioText.trim(), structuredQuickBits].filter(Boolean).join("\n");
    if (!combinedBio && !aiText.trim() && !pdfText.trim()) {
      setBuildError(
        "Add at least two sentences about yourself, paste an AI chat summary, or drop a Resume/LinkedIn PDF."
      );
      return;
    }

    const effectiveAiKey = resolveEffectiveApiKey(apiKey);
    const canRefine = hasEffectiveAiAccess(apiKey);
    if (!canRefine || !effectiveAiKey) {
      setBuildError(
        "AI API key required to build a personal edition. Paste a free Google Gemini, Groq, or OpenRouter key below (takes 30 seconds, <1% of free daily quota)."
      );
      return;
    }

    const detectedLang = detectNonEnglishRequest([combinedBio, aiText].join(" "));
    setNonEnglishNote(
      detectedLang
        ? `Morning Gazette is English-only for V1 — your edition will cover your ${detectedLang}-region beats and cities in English.`
        : null
    );

    setBuilding(true);
    try {
      if (bioText.trim()) {
        try {
          window.localStorage.setItem("mg_last_bio_text", bioText.trim());
        } catch {
          // ignore storage quota errors
        }
      }
      // Start a single House AI build ID BEFORE profile refinement so profile + edition = 1 build (not 2)
      beginHouseTrialBuild();
      let fused: Blueprint | null = null;

      if (pdfText.trim()) {
        const trimmedPdf = summarizePdfTextForIntake(pdfText);
        const { blueprint: pdfBp } = await buildBlueprintFromResumeOrBio(trimmedPdf, {
          catalog,
          apiKey: effectiveAiKey || undefined,
          refineWithGemini: canRefine && !aiText.trim() && !combinedBio,
        });
        fused = pdfBp;
      }

      let rawAiCities: string[] = [];
      if (aiText.trim()) {
        const aiParsed = parseAiContextResponse(aiText, { catalog });
        rawAiCities = aiParsed.rawCities || [];
        const aiBp = await finalizeBlueprint(aiParsed.blueprint, {
          rawText: aiText,
          rawCityStrings: rawAiCities,
          catalog,
          apiKey: effectiveAiKey || undefined,
          refineWithGemini: canRefine && !combinedBio,
        });
        fused = fused ? fuseBlueprintsCumulatively(fused, aiBp) : aiBp;
      }

      if (combinedBio) {
        const { blueprint: bioBp } = await buildBlueprintFromResumeOrBio(combinedBio, {
          catalog,
          apiKey: effectiveAiKey || undefined,
          refineWithGemini: canRefine,
        });
        fused = fused ? fuseBlueprintsCumulatively(fused, bioBp) : bioBp;
      }

      if (!fused) {
        throw new Error("Could not construct a reader blueprint from the provided context.");
      }

      // Apply explicit quick-boosters and chosen style
      if (industryQuick.trim() && fused.profile.field === "Technology, Science & Macro") {
        fused.profile.field = industryQuick.trim().slice(0, 100);
      }
      if (homeCountryQuick.trim() && !fused.profile.roots_country) {
        fused.profile.roots_country = homeCountryQuick.trim();
      }
      if (almaMaterQuick.trim()) {
        const schools = almaMaterQuick
          .split(/[,;·]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        fused.profile.alma_mater = Array.from(
          new Set([...(fused.profile.alma_mater || []), ...schools])
        ).slice(0, 5);
      }
      if (interestsQuick.trim()) {
        const favs = interestsQuick
          .split(/[,;·]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        fused.profile.personal_favorites = Array.from(
          new Set([...(fused.profile.personal_favorites || []), ...favs])
        ).slice(0, 8);
      }

      fused.editorial.tone = tone;
      fused.presentation.theme = selectedTheme;
      fused.presentation.audio_style = audioStyle;
      // Record initial section priority order for Step 2 Pre-AI Tailor controls
      fused.editorial.section_priority = fused.sections
        .filter((s) => s.slug !== "outside_bubble" && !s.is_outside_bubble_section)
        .map((s) => s.slug);
      fused = await finalizeBlueprint(fused, {
        rawCityStrings: rawAiCities,
        catalog,
      });

      // English-only V1: never promise non-English edition delivery in Verify
      if (detectedLang) {
        setNonEnglishNote(
          `Morning Gazette is English-only for V1 — your edition will cover your beats & region in English.`
        );
      }

      // Show Verification Checkpoint so reader confirms exact cities, beats & exclusions before compiling!
      setAcceptedVerifySuggestions([]);
      setPendingBlueprint(fused);
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : "Unable to analyze your profile right now.");
    } finally {
      setBuilding(false);
    }
  };

  const handleConfirmPendingBuild = async () => {
    if (!pendingBlueprint) return;
    setBuilding(true);
    setBuildError(null);
    const channels: PressroomInputChannels = {
      description: bioText.trim().length > 0,
      aiPrompt: aiText.trim().length > 0,
      resumePdf: Boolean(pdfName || pdfText.trim()),
      quickBoosters: userEditedQuickBoosters,
    };
    try {
      onThemeChange(selectedTheme);
      await onBuildAndSave(pendingBlueprint, channels);
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : "Unable to build your edition right now.");
    } finally {
      setBuilding(false);
    }
  };

  const handleAddVerifiedInterest = () => {
    if (!pendingBlueprint) return;
    const raw = interestAddInput.trim();
    if (!raw) return;
    const next = structuredClone(pendingBlueprint);
    const curList =
      next.profile.checklist_interests && next.profile.checklist_interests.length > 0
        ? [...next.profile.checklist_interests]
        : [...(next.editorial.boost_entities || []).slice(0, 10)];
    if (!curList.some((x) => x.toLowerCase() === raw.toLowerCase())) {
      curList.push(raw.slice(0, 60));
    }
    next.profile.checklist_interests = curList.slice(0, 12);
    if (!next.editorial.boost_entities.some((x) => x.toLowerCase() === raw.toLowerCase())) {
      next.editorial.boost_entities = [...next.editorial.boost_entities, raw.slice(0, 60)].slice(0, 25);
    }
    setPendingBlueprint(next);
    setInterestAddInput("");
  };

  const handleRemoveVerifiedInterest = (label: string) => {
    if (!pendingBlueprint) return;
    const lower = label.toLowerCase();
    const next = structuredClone(pendingBlueprint);
    const baseList =
      next.profile.checklist_interests && next.profile.checklist_interests.length > 0
        ? next.profile.checklist_interests
        : (next.editorial.boost_entities || []).slice(0, 10);
    next.profile.checklist_interests = baseList.filter((x) => x.toLowerCase() !== lower);
    next.editorial.boost_entities = next.editorial.boost_entities.filter(
      (x) => x.toLowerCase() !== lower
    );
    setPendingBlueprint(next);
  };

  const handleAddVerifiedExclusion = () => {
    if (!pendingBlueprint) return;
    const raw = exclusionAddInput.trim();
    if (!raw) return;
    const next = structuredClone(pendingBlueprint);
    const lower = raw.toLowerCase();
    if (!next.editorial.mute_entities.some((x) => x.toLowerCase() === lower)) {
      next.editorial.mute_entities = [...next.editorial.mute_entities, raw.slice(0, 60)].slice(0, 25);
    }
    if (next.profile.checklist_interests) {
      next.profile.checklist_interests = next.profile.checklist_interests.filter(
        (x) => x.toLowerCase() !== lower
      );
    }
    next.editorial.boost_entities = next.editorial.boost_entities.filter(
      (x) => x.toLowerCase() !== lower
    );
    setPendingBlueprint(next);
    setExclusionAddInput("");
  };

  const handleRemoveVerifiedExclusion = (label: string) => {
    if (!pendingBlueprint) return;
    const lower = label.toLowerCase();
    const next = structuredClone(pendingBlueprint);
    next.editorial.mute_entities = next.editorial.mute_entities.filter(
      (x) => x.toLowerCase() !== lower
    );
    setPendingBlueprint(next);
  };

  const handleAcceptVerifySuggestion = (suggestion: InferredSuggestion) => {
    if (!pendingBlueprint) return;
    const next = structuredClone(pendingBlueprint);
    const tag = suggestion.interest_tag.trim().slice(0, 60);
    if (tag) {
      const curList = [...(next.profile.checklist_interests || [])];
      if (!curList.some((x) => x.toLowerCase() === tag.toLowerCase())) {
        curList.push(tag);
      }
      next.profile.checklist_interests = curList.slice(0, 12);
      if (!next.editorial.boost_entities.some((x) => x.toLowerCase() === tag.toLowerCase())) {
        next.editorial.boost_entities = [...next.editorial.boost_entities, tag].slice(0, 25);
      }
    }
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
    setAcceptedVerifySuggestions((prev) =>
      prev.includes(suggestion.id) ? prev : [...prev, suggestion.id]
    );
    setPendingBlueprint(next);
  };

  const handleDismissVerifySuggestion = (id: string) => {
    if (!pendingBlueprint) return;
    const next = structuredClone(pendingBlueprint);
    const cur = next.editorial.rejected_suggestions || [];
    if (!cur.includes(id)) {
      next.editorial.rejected_suggestions = [...cur, id].slice(-30);
    }
    setPendingBlueprint(next);
  };

  const handleSelectVerifiedCityOption = (opt: CityAutocompleteOption) => {
    if (!pendingBlueprint) return;
    const next = structuredClone(pendingBlueprint);
    const baseKey = opt.city.name.split(",")[0].trim().toLowerCase();
    next.profile.cities = [
      opt.city,
      ...next.profile.cities.filter(
        (c) => c.name.split(",")[0].trim().toLowerCase() !== baseKey
      ),
    ].slice(0, 4);
    setPendingBlueprint(next);
    setCityAddInput("");
    setCityAddOptions([]);
    setShowCityAddDropdown(false);
    setBuildError(null);
  };

  const handleAddVerifiedCity = async () => {
    if (!pendingBlueprint || !cityAddInput.trim()) return;
    // Instant path: if autocomplete already has a top disambiguated match, apply it immediately (0ms, zero wrong-country lag)
    if (cityAddOptions.length > 0) {
      handleSelectVerifiedCityOption(cityAddOptions[0]);
      return;
    }
    const localFirst = instantLocalCitySuggestions(cityAddInput.trim(), 1, "current")[0];
    if (localFirst) {
      handleSelectVerifiedCityOption(localFirst);
      return;
    }
    setCityAddBusy(true);
    try {
      const geo = await geocodeCityViaOpenMeteo(cityAddInput.trim(), "current");
      if (!geo) {
        setBuildError(`Could not find "${cityAddInput.trim()}". Try "City, State" or "City, Country".`);
        return;
      }
      const next = structuredClone(pendingBlueprint);
      next.profile.cities = [
        geo,
        ...next.profile.cities.filter(
          (c) => c.name.split(",")[0].trim().toLowerCase() !== geo.name.split(",")[0].trim().toLowerCase()
        ),
      ].slice(0, 4);
      setPendingBlueprint(next);
      setCityAddInput("");
      setCityAddOptions([]);
      setShowCityAddDropdown(false);
      setBuildError(null);
    } finally {
      setCityAddBusy(false);
    }
  };

  const activeGuide = PROVIDER_GUIDES[guideTab];

  return (
    <main className="mg-builder-page" aria-label="Personal Edition Studio">
      {(pdfBusy || (building && !pendingBlueprint)) && (
        <EditorialPressroomOverlay
          readerName={roleQuick.split(",")[0].trim() || "Your Edition"}
          blueprint={existingBlueprint}
          inputChannels={{
            description: Boolean(bioText.trim()),
            aiPrompt: Boolean(aiText.trim()),
            resumePdf: Boolean(pdfName || pdfBusy),
            quickBoosters: userEditedQuickBoosters,
          }}
          events={[
            {
              stage: "context",
              message: pdfBusy
                ? "Reading your Resume / LinkedIn PDF locally in this browser…"
                : "Analyzing your career, cities, and interest ladder…",
            },
            ...(cityQuick.trim() || roleQuick.trim()
              ? [
                  {
                    stage: "keywords" as const,
                    message: "Capturing key signals & locations…",
                    keywords: [roleQuick.trim(), cityQuick.trim(), homeCountryQuick.trim(), ...interestsQuick.split(",")].filter(Boolean).slice(0, 8),
                  },
                ]
              : []),
          ]}
          statusMessage={
            pdfBusy
              ? "Parsing your PDF locally on this device (zero raw PDF uploads)…"
              : "Extracting your beats, geocoding cities & building your L0–L2 interest ladder…"
          }
          readyEdition={null}
          errorMessage={buildError}
          onEnterPaper={() => {}}
        />
      )}
      <div className="mg-builder-inner">
        {/* Top Bar */}
        <div className="mg-builder-topbar">
          <button type="button" className="btn btn-sm" onClick={onBack}>
            ← Back to Paper
          </button>
          <span className="kicker" style={{ margin: 0 }}>
            Personal Edition Studio · Local-First
          </span>
        </div>

        {/* Masthead */}
        {!pendingBlueprint && (
        <>
        <header className="mg-sl-masthead" style={{ marginBottom: 16 }}>
          <div className="mg-sl-kicker">Build &amp; Save Your Personal Morning Gazette</div>
          <h1 className="mg-sl-title" style={{ fontSize: "clamp(1.6rem, 4vw, 2.3rem)" }}>
            TEACH YOUR PERSONAL EDITOR
          </h1>
          <p className="mg-sl-sub">
            Use any single option below — or combine all three — so your editor can connect hidden
            dots across today&apos;s news, your industry, and your home country.
          </p>
        </header>

        {/* One-Tap Starter Templates for First-Time Users */}
        <section className="paper-box" style={{ marginBottom: 12, padding: "10px 14px" }} aria-label="One-tap starter templates">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <span className="kicker" style={{ margin: 0 }}>Quick Start · One-Tap Templates:</span>
            {[
              {
                label: "Founders & Markets",
                bio: "I am a startup founder and operator in San Francisco, CA following venture capital, AI infrastructure, SaaS economics, and US macro markets.",
                role: "Startup Founder",
                industry: "Venture & Tech",
                city: "San Francisco, CA",
                interests: "Venture capital, AI infrastructure, SaaS, US macro, NVDA, MSFT",
              },
              {
                label: "Semiconductors & AI",
                bio: "I am a semiconductor process engineer in San Jose, CA following ASML, TSMC, advanced packaging, AI chips, and US-Asia supply chains.",
                role: "Semiconductor Engineer",
                industry: "Semiconductors",
                city: "San Jose, CA",
                interests: "ASML, TSMC, advanced packaging, AI chips, NVDA, supply chain",
              },
              {
                label: "Global Macro & Geopolitics",
                bio: "I am a macro strategist in New York, NY following central banks, sovereign bonds, energy geopolitics, trade policy, and global elections.",
                role: "Macro Strategist",
                industry: "Global Markets",
                city: "New York, NY",
                interests: "Federal Reserve, geopolitics, trade policy, oil & energy, sovereign bonds",
              },
              {
                label: "Biotech & Medicine",
                bio: "I am a biotech scientist in Boston, MA following FDA approvals, clinical trials, oncology therapeutics, genomics, and healthcare policy.",
                role: "Biotech Scientist",
                industry: "Biotech & Healthcare",
                city: "Boston, MA",
                interests: "FDA approvals, clinical trials, oncology, genomics, healthcare policy",
              },
            ].map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setBioText(tpl.bio);
                  setRoleQuick(tpl.role);
                  setIndustryQuick(tpl.industry);
                  setCityQuick(tpl.city);
                  setInterestsQuick(tpl.interests);
                  setBuildError(null);
                }}
              >
                + {tpl.label}
              </button>
            ))}
          </div>
        </section>

        {/* Honest Local-First & AI Data Flow Disclosure Strip */}
        <section className="mg-privacy-ribbon" aria-label="Privacy and data flow disclosure">
          <strong>🔒 Local-First Storage &amp; Honest AI Disclosure:</strong>{" "}
          Your PDF is parsed on-device (never uploaded raw) and your profile/history are stored
          strictly in this browser (<code>IndexedDB</code>, zero accounts). To edit your paper,
          trimmed profile text (with emails &amp; phone numbers stripped) is sent to your AI
          provider, and cities/interests are queried against news &amp; weather services.{" "}
          <a href="./privacy.html" target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600 }}>
            Privacy Policy
          </a>{" "}
          ·{" "}
          <a href="./terms.html" target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600 }}>
            Terms
          </a>
        </section>

        {/* 3 Combinable Input Cards — START HERE */}
        <div className="mg-builder-3grid">
          {/* Channel 1: Describe Yourself */}
          <section className="paper-box" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 8 }}>
            <div>
              <span className="kicker">Option 1 · Describe Yourself</span>
              <h3 style={{ margin: "2px 0 6px", fontSize: "1.05rem" }}>2+ Sentences About You</h3>
              <p className="muted-meta" style={{ margin: "0 0 8px", fontSize: "0.8rem" }}>
                Write naturally about your role, industry, current city, home country, and beats (English edition).
              </p>
              <textarea
                className="text-input"
                aria-label="Describe yourself in two or more sentences"
                rows={5}
                style={{ width: "100%", resize: "vertical" }}
                placeholder="e.g., I'm a process engineer in San Jose with 7 years in semiconductor equipment, originally from Delhi (IIT Roorkee & Stanford). I track CHIPS Act rules, HBM4 memory, Bay Area energy, and US–India tech ties."
                value={bioText}
                onChange={(e) => setBioText(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-sm btn-dark"
              disabled={!bioText.trim()}
              onClick={() => applyQuickContextFromSource("bio", bioText, true)}
            >
              Extract &amp; Fill Key Context ↓
            </button>
          </section>

          {/* Channel 2: Paste from Existing AI LLM */}
          <section className="paper-box" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 8 }}>
            <div>
              <span className="kicker">Option 2 · Use Your Existing AI</span>
              <h3 style={{ margin: "2px 0 6px", fontSize: "1.05rem" }}>
                ChatGPT / Claude / Gemini Context
              </h3>
              <p className="muted-meta" style={{ margin: "0 0 8px", fontSize: "0.8rem" }}>
                Copy our 1-click prompt into your favorite AI chat, then paste the summary here.
              </p>
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginBottom: 8 }}
                onClick={() => void handleCopyPrompt()}
              >
                {promptCopied ? "✓ Prompt Copied!" : "📋 Copy AI Context Prompt"}
              </button>
              <textarea
                className="text-input"
                aria-label="Paste summary from ChatGPT, Claude, or Gemini"
                rows={4}
                style={{ width: "100%", resize: "vertical" }}
                placeholder="Paste the reply from ChatGPT, Claude, or Gemini here…"
                value={aiText}
                onChange={(e) => setAiText(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-sm btn-dark"
              disabled={!aiText.trim()}
              onClick={() => applyQuickContextFromSource("ai", aiText, true)}
            >
              Extract &amp; Fill Key Context ↓
            </button>
          </section>

          {/* Channel 3: Resume / LinkedIn PDF */}
          <section className="paper-box" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 8 }}>
            <div>
              <span className="kicker">Option 3 · Local PDF Parsing</span>
              <h3 style={{ margin: "2px 0 6px", fontSize: "1.05rem" }}>
                Resume or LinkedIn PDF
              </h3>
              <p className="muted-meta" style={{ margin: "0 0 10px", fontSize: "0.8rem" }}>
                Read 100% locally in your browser via <code>pdf.js</code>. Zero bytes leave your device.
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                style={{ display: "none" }}
                onChange={(e) => {
                  void handlePdfUpload(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="btn btn-sm btn-dark"
                disabled={pdfBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                {pdfBusy ? "Reading PDF locally…" : pdfName ? "Replace PDF" : "Choose Resume / LinkedIn PDF"}
              </button>
              {pdfName && (
                <div
                  style={{
                    marginTop: 10,
                    padding: "8px 10px",
                    background: "rgba(22, 163, 74, 0.08)",
                    borderRadius: 4,
                    fontSize: "0.8rem",
                  }}
                >
                  ✓ Loaded locally: <strong>{pdfName}</strong> ({pdfText.split(/\s+/).length} words extracted in browser)
                </div>
              )}
            </div>
            {pdfText && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => applyQuickContextFromSource("pdf", pdfText, true)}
              >
                Re-fill Key Context from PDF ↓
              </button>
            )}
          </section>
        </div>

        {/* Personal Editor Key Context Checklist & Auto-Filled Quick Context Boosters (BELOW Options 1-3) */}
        <section ref={contextPanelRef} className="paper-box mg-richness-card" style={{ marginTop: 14 }}>
          <div className="mg-richness-head">
            <div>
              <span className="kicker" style={{ margin: 0 }}>
                Personal Editor Context · Auto-Filled From Options 1–3
              </span>
              <h2 style={{ margin: "2px 0 0", fontSize: "1.08rem" }}>
                {keyChecklist.filledCount} of {keyChecklist.totalCount} Key Persona Signals Captured
              </h2>
            </div>
            <span
              className={`badge ${keyChecklist.filledCount >= 3 ? "badge-journal" : ""}`}
              style={{ fontSize: "0.75rem" }}
            >
              {keyChecklist.filledCount >= 3 ? "✓ Ready for Personalized Edition" : "Fill or extract above to sharpen"}
            </span>
          </div>

          {autoFillNotice && (
            <div
              role="status"
              style={{
                marginTop: 8,
                padding: "6px 10px",
                borderRadius: 4,
                background: "rgba(22, 163, 74, 0.08)",
                fontSize: "0.8rem",
              }}
            >
              ✓ {autoFillNotice}
            </div>
          )}

          {/* Clean Structured Signal Pills (no confusing % bar or 60% minimum gate) */}
          <div className="mg-verify-chip-row" style={{ marginTop: 10, marginBottom: 8 }}>
            {keyChecklist.items.map((item) => (
              <span
                key={item.id}
                className="mg-verify-chip"
                style={{
                  opacity: item.filled ? 1 : 0.72,
                  borderStyle: item.filled ? "solid" : "dashed",
                }}
                title={item.valuePreview || item.suggestionHint}
              >
                {item.filled ? "✓" : "○"} {item.label}
                {item.valuePreview ? `: ${item.valuePreview.slice(0, 26)}${item.valuePreview.length > 26 ? "…" : ""}` : ""}
              </span>
            ))}
          </div>

          <div className="mg-gamify-grid">
            <div className="kicker" style={{ gridColumn: "1 / -1", margin: "4px 0 0" }}>
              Quick Context Fields — Auto-Populated From Above (Edit or Fill Any Missing Spot):
            </div>
            <input
              type="text"
              className="input-text input-compact"
              aria-label="Role and company"
              placeholder="Role & company (e.g. LNG Trading Head, Nurse Practitioner)"
              value={roleQuick}
              onChange={(e) => {
                setRoleQuick(e.target.value);
                setUserEditedQuickBoosters(true);
              }}
            />
            <input
              type="text"
              className="input-text input-compact"
              aria-label="Industry or core field"
              placeholder="Industry / field (e.g. Semiconductors, Fintech, Healthcare)"
              value={industryQuick}
              onChange={(e) => {
                setIndustryQuick(e.target.value);
                setUserEditedQuickBoosters(true);
              }}
            />
            <div style={{ position: "relative" }}>
              <input
                type="text"
                className="input-text input-compact"
                aria-label="Current city"
                placeholder="Current city (e.g. San Jose, CA, London, Singapore)"
                value={cityQuick}
                onFocus={() => setShowCityQuickDropdown(true)}
                onBlur={() => window.setTimeout(() => setShowCityQuickDropdown(false), 180)}
                onChange={(e) => {
                  setCityQuick(e.target.value);
                  setUserEditedQuickBoosters(true);
                  setShowCityQuickDropdown(true);
                }}
              />
              {showCityQuickDropdown && cityQuickOptions.length > 0 && (
                <div
                  role="listbox"
                  aria-label="City suggestions"
                  style={{
                    position: "absolute",
                    top: "100%",
                    left: 0,
                    right: 0,
                    zIndex: 40,
                    background: "var(--paper-bg, #fbf8f1)",
                    border: "1px solid var(--ink-muted, #555)",
                    boxShadow: "0 6px 18px rgba(0,0,0,0.14)",
                    maxHeight: 220,
                    overflowY: "auto",
                  }}
                >
                  {cityQuickOptions.map((opt) => (
                    <button
                      key={`${opt.label}-${opt.city.lat}`}
                      type="button"
                      role="option"
                      aria-selected={false}
                      style={{
                        display: "block",
                        width: "100%",
                        textAlign: "left",
                        padding: "7px 10px",
                        border: "none",
                        borderBottom: "1px solid rgba(0,0,0,0.08)",
                        background: "transparent",
                        cursor: "pointer",
                        fontSize: "0.82rem",
                      }}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setCityQuick(opt.city.name);
                        setUserEditedQuickBoosters(true);
                        setShowCityQuickDropdown(false);
                        setCityQuickOptions([]);
                      }}
                    >
                      <strong>{opt.city.name}</strong>{" "}
                      <span className="muted-meta" style={{ fontSize: "0.75rem" }}>
                        ({opt.label})
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <input
              type="text"
              className="input-text input-compact"
              aria-label="Home country or roots city"
              placeholder="Home country / roots (optional, e.g. India, UK, Lebanon)"
              value={homeCountryQuick}
              onChange={(e) => {
                setHomeCountryQuick(e.target.value);
                setUserEditedQuickBoosters(true);
              }}
            />
            <input
              type="text"
              className="input-text input-compact"
              aria-label="Alma mater or academic roots"
              placeholder="Alma mater (optional, e.g. Stanford, IIT)"
              value={almaMaterQuick}
              onChange={(e) => {
                setAlmaMaterQuick(e.target.value);
                setUserEditedQuickBoosters(true);
              }}
            />
            <input
              type="text"
              className="input-text input-compact"
              aria-label="Key beats, interests and stock tickers"
              placeholder="Key beats & tickers (e.g. LNG, SHEL, EU sanctions)"
              value={interestsQuick}
              onChange={(e) => {
                setInterestsQuick(e.target.value);
                setUserEditedQuickBoosters(true);
              }}
            />
          </div>

          {/* Grounded Inline Suggestions for Unfilled Location/Roots strictly from parsed text */}
          {(!cityQuick.trim() || !homeCountryQuick.trim()) && parsedLocationHints.length > 0 && (
            <div style={{ marginTop: 10, fontSize: "0.8rem" }}>
              <span className="muted-meta">Detected in your profile — tap to fill: </span>
              {parsedLocationHints.map((loc) => (
                <button
                  key={loc}
                  type="button"
                  className="btn btn-sm"
                  style={{ marginLeft: 6, marginTop: 4 }}
                  onClick={() => {
                    if (!cityQuick.trim()) setCityQuick(loc);
                    else if (!homeCountryQuick.trim()) setHomeCountryQuick(loc);
                  }}
                >
                  + {loc}
                </button>
              ))}
            </div>
          )}
        </section>

        </>
        )}

        {/* Save Your Style + Build CTA */}
        <section className="paper-box" style={{ marginTop: 14 }}>
          {!pendingBlueprint && (
          <div className="mg-builder-style-row">
            <label>
              <strong>Voice:</strong>
              <select
                className="select-input"
                value={tone}
                onChange={(e) => setTone(e.target.value as EditorialTone)}
              >
                <option value="economist_sharp">Economist Sharp</option>
                <option value="blunt_bullets">Blunt Bullets</option>
                <option value="cozy_warm">Cozy Warm</option>
                <option value="academic_rigorous">Academic Rigorous</option>
              </select>
            </label>
            <label>
              <strong>Look:</strong>
              <select
                className="select-input"
                value={selectedTheme}
                onChange={(e) => {
                  const next = e.target.value as ThemeMode;
                  setSelectedTheme(next);
                  onThemeChange(next);
                }}
              >
                <option value="broadsheet">Broadsheet</option>
                <option value="modern">Modern</option>
                <option value="eink_bw">E-Ink B&amp;W</option>
              </select>
            </label>
            <label>
              <strong>Audio:</strong>
              <select
                className="select-input"
                value={audioStyle}
                onChange={(e) => setAudioStyle(e.target.value as AudioStyle)}
              >
                <option value="executive_5m">Executive</option>
                <option value="deep_dive_10m">Deep Dive</option>
                <option value="cozy_5m">Cozy</option>
              </select>
            </label>
          </div>
          )}

          {nonEnglishNote && (
            <div className="api-upgrade-banner" role="status" style={{ marginTop: 10 }}>
              {nonEnglishNote}
            </div>
          )}

          {buildError && (
            <div className="api-upgrade-banner api-error-banner" role="alert" style={{ marginTop: 10 }}>
              {buildError}
            </div>
          )}

          {pendingBlueprint ? (
            <div
              className="paper-box"
              style={{ marginTop: 12, border: "2px solid var(--ink)", padding: 14 }}
              aria-label="Confirm your editor profile"
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <div className="kicker" style={{ margin: 0 }}>
                  Step 2 · Verify What Your Editor Understood
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setPendingBlueprint(null)}
                >
                  ← Edit Inputs
                </button>
              </div>
              <h3 style={{ margin: "0 0 8px 0", fontSize: "1.05rem" }}>
                {pendingBlueprint.profile.role} · {pendingBlueprint.profile.field}
              </h3>

              <div style={{ marginBottom: 12 }}>
                <strong style={{ fontSize: "0.84rem" }}>
                  Verified Locations (Weather &amp; Local News):
                </strong>
                <div className="mg-verify-chip-row">
                  {pendingBlueprint.profile.cities.map((c, idx) => (
                    <span key={`${c.name}-${idx}`} className="mg-verify-chip">
                      {c.role === "roots" ? "Roots: " : idx === 0 ? "Primary: " : ""}
                      {c.name}
                      <button
                        type="button"
                        className="mg-verify-chip-x"
                        aria-label={`Remove ${c.name}`}
                        onClick={() => {
                          const next = structuredClone(pendingBlueprint);
                          next.profile.cities = next.profile.cities.filter((_, i) => i !== idx);
                          setPendingBlueprint(next);
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  {pendingBlueprint.profile.cities.length === 0 && (
                    <span className="muted-meta" style={{ fontSize: "0.78rem" }}>
                      No city detected yet — add your city below for live local news &amp; weather.
                    </span>
                  )}
                </div>
                <div className="inline-add-row" style={{ marginTop: 8, position: "relative" }}>
                  <input
                    type="text"
                    className="input-text input-compact"
                    aria-label="Add or replace primary city"
                    placeholder="Add exact city (e.g. San Jose, CA or Oslo, Norway)"
                    value={cityAddInput}
                    onFocus={() => setShowCityAddDropdown(true)}
                    onBlur={() => window.setTimeout(() => setShowCityAddDropdown(false), 180)}
                    onChange={(e) => {
                      setCityAddInput(e.target.value);
                      setShowCityAddDropdown(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleAddVerifiedCity();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={cityAddBusy || !cityAddInput.trim()}
                    onClick={() => void handleAddVerifiedCity()}
                  >
                    {cityAddBusy ? "Looking up…" : "+ Set Primary City"}
                  </button>
                  {showCityAddDropdown && cityAddOptions.length > 0 && (
                    <div
                      role="listbox"
                      aria-label="Primary city suggestions"
                      style={{
                        position: "absolute",
                        top: "100%",
                        left: 0,
                        right: 0,
                        zIndex: 40,
                        background: "var(--paper-bg, #fbf8f1)",
                        border: "1px solid var(--ink-muted, #555)",
                        boxShadow: "0 6px 18px rgba(0,0,0,0.14)",
                        maxHeight: 220,
                        overflowY: "auto",
                      }}
                    >
                      {cityAddOptions.map((opt) => (
                        <button
                          key={`${opt.label}-${opt.city.lat}`}
                          type="button"
                          role="option"
                          aria-selected={false}
                          style={{
                            display: "block",
                            width: "100%",
                            textAlign: "left",
                            padding: "7px 10px",
                            border: "none",
                            borderBottom: "1px solid rgba(0,0,0,0.08)",
                            background: "transparent",
                            cursor: "pointer",
                            fontSize: "0.82rem",
                          }}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleSelectVerifiedCityOption(opt);
                          }}
                        >
                          <strong>{opt.city.name}</strong>{" "}
                          <span className="muted-meta" style={{ fontSize: "0.75rem" }}>
                            ({opt.label})
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div style={{ marginBottom: 12 }}>
                <strong style={{ fontSize: "0.84rem" }}>
                  Interests &amp; Beats ({verifyInterests.length}):
                </strong>
                <div className="mg-verify-chip-row">
                  {verifyInterests.map((item) => (
                    <span key={item} className="mg-verify-chip">
                      {item}
                      <button
                        type="button"
                        className="mg-verify-chip-x"
                        aria-label={`Remove interest ${item}`}
                        onClick={() => handleRemoveVerifiedInterest(item)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  {verifyInterests.length === 0 && (
                    <span className="muted-meta" style={{ fontSize: "0.78rem" }}>
                      Add specific topics, teams, or beats you want dedicated live coverage for.
                    </span>
                  )}
                </div>
                <div className="inline-add-row" style={{ marginTop: 8 }}>
                  <input
                    type="text"
                    className="input-text input-compact"
                    aria-label="Add an interest or beat"
                    placeholder="Add interest or beat (e.g. High-NA EUV, Knicks, no-till farming)"
                    value={interestAddInput}
                    onChange={(e) => setInterestAddInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddVerifiedInterest();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!interestAddInput.trim()}
                    onClick={handleAddVerifiedInterest}
                  >
                    + Add Beat
                  </button>
                </div>
              </div>

              <div style={{ marginBottom: 12 }}>
                <strong style={{ fontSize: "0.84rem" }}>
                  Exclusions (Hard Filter):
                </strong>
                <div className="mg-verify-chip-row">
                  {pendingBlueprint.editorial.mute_entities.map((excl) => (
                    <span key={excl} className="mg-verify-chip mg-verify-chip-excl">
                      ✕ {excl}
                      <button
                        type="button"
                        className="mg-verify-chip-x"
                        aria-label={`Remove exclusion ${excl}`}
                        onClick={() => handleRemoveVerifiedExclusion(excl)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  {pendingBlueprint.editorial.mute_entities.length === 0 && (
                    <span className="muted-meta" style={{ fontSize: "0.78rem" }}>
                      None — add any topic you strictly never want in your paper.
                    </span>
                  )}
                </div>
                <div className="inline-add-row" style={{ marginTop: 8 }}>
                  <input
                    type="text"
                    className="input-text input-compact"
                    aria-label="Add a topic exclusion"
                    placeholder="Exclude topic (e.g. crypto, politics, sports)"
                    value={exclusionAddInput}
                    onChange={(e) => setExclusionAddInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddVerifiedExclusion();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!exclusionAddInput.trim()}
                    onClick={handleAddVerifiedExclusion}
                  >
                    + Exclude
                  </button>
                </div>
              </div>

              {/* Pre-AI Section Tailoring & Priority Controls (Item #12) */}
              <div style={{ marginBottom: 14 }}>
                {(() => {
                  const hasOybPlanned = pendingBlueprint.sections.some(
                    (s) => s.slug === "outside_bubble" || Boolean(s.is_outside_bubble_section)
                  );
                  const corePlanned = pendingBlueprint.sections.length - (hasOybPlanned ? 1 : 0);
                  return (
                    <strong style={{ fontSize: "0.84rem" }}>
                      Tailor &amp; Prioritize Your Sections ({corePlanned} {corePlanned === 1 ? "beat" : "beats"}
                      {hasOybPlanned ? " + Outside" : ""}):
                    </strong>
                  );
                })()}
                <p className="muted-meta" style={{ margin: "2px 0 8px", fontSize: "0.78rem" }}>
                  Move your highest-priority beats (current role, industry, stocks, local city) to the top, or remove sections you don&apos;t want today.
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {pendingBlueprint.sections.map((sec, idx) => {
                    const isLockedOyb = sec.slug === "outside_bubble" || Boolean(sec.is_outside_bubble_section);
                    const coreCount = pendingBlueprint.sections.filter(
                      (s) => s.slug !== "outside_bubble" && !s.is_outside_bubble_section
                    ).length;
                    const moveSection = (delta: number) => {
                      const targetIdx = idx + delta;
                      if (targetIdx < 0 || targetIdx >= pendingBlueprint.sections.length) return;
                      const targetSec = pendingBlueprint.sections[targetIdx];
                      if (targetSec.slug === "outside_bubble" || targetSec.is_outside_bubble_section) return;
                      const next = structuredClone(pendingBlueprint);
                      const [moved] = next.sections.splice(idx, 1);
                      next.sections.splice(targetIdx, 0, moved);
                      next.editorial.section_priority = next.sections
                        .filter((s) => s.slug !== "outside_bubble" && !s.is_outside_bubble_section)
                        .map((s) => s.slug);
                      setPendingBlueprint(next);
                    };
                    const removeSection = () => {
                      if (isLockedOyb || coreCount <= 1) return;
                      const next = structuredClone(pendingBlueprint);
                      next.sections = next.sections.filter((_, i) => i !== idx);
                      next.editorial.section_priority = next.sections
                        .filter((s) => s.slug !== "outside_bubble" && !s.is_outside_bubble_section)
                        .map((s) => s.slug);
                      setPendingBlueprint(next);
                    };
                    return (
                      <div
                        key={sec.slug}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "7px 10px",
                          borderRadius: 6,
                          border: "1px solid var(--rule-light, rgba(0,0,0,0.14))",
                          fontSize: "0.84rem",
                        }}
                      >
                        <span>
                          <strong>{isLockedOyb ? "Locked" : `#${idx + 1}`}</strong> · {sec.title}
                          {idx === 0 && !isLockedOyb ? (
                            <span className="muted-meta" style={{ marginLeft: 6, fontSize: "0.75rem" }}>
                              (Leads Page 1)
                            </span>
                          ) : null}
                        </span>
                        {!isLockedOyb && (
                          <span style={{ display: "inline-flex", gap: 4 }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={idx === 0}
                              aria-label={`Move ${sec.title} up`}
                              onClick={() => moveSection(-1)}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={
                                idx >= pendingBlueprint.sections.length - 1 ||
                                pendingBlueprint.sections[idx + 1]?.slug === "outside_bubble" ||
                                Boolean(pendingBlueprint.sections[idx + 1]?.is_outside_bubble_section)
                              }
                              aria-label={`Move ${sec.title} down`}
                              onClick={() => moveSection(1)}
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={coreCount <= 1}
                              aria-label={`Remove ${sec.title}`}
                              onClick={removeSection}
                            >
                              ✕
                            </button>
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
                {pendingBlueprint.profile.roots_country && (
                  <div style={{ marginTop: 8, fontSize: "0.82rem" }}>
                    <strong>Home / Ties:</strong> {pendingBlueprint.profile.roots_country}
                  </div>
                )}
              </div>

              {verifySuggestions.length > 0 && (
                <div className="mg-suggestions-rail" style={{ marginTop: 10, marginBottom: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <div className="kicker" style={{ margin: 0 }}>
                      Editor&apos;s Suggestions · Optional Adjacent Angles (Up to 3)
                    </div>
                    {allVerifySuggestions.length > 3 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-label="Refresh editor suggestions"
                        onClick={() =>
                          setSuggestionOffset((prev) => (prev + 3) % allVerifySuggestions.length)
                        }
                      >
                        ↻ Refresh
                      </button>
                    )}
                  </div>
                  <div className="mg-suggestions-grid">
                    {verifySuggestions.map((s) => {
                      const accepted = acceptedVerifySuggestions.includes(s.id);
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
                              className="btn btn-sm btn-dark"
                              disabled={accepted}
                              onClick={() => handleAcceptVerifySuggestion(s)}
                            >
                              {accepted ? "✓ Added" : "✓ Add"}
                            </button>
                            {!accepted && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => handleDismissVerifySuggestion(s.id)}
                              >
                                ✗ Dismiss
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <button
                  type="button"
                  className="btn btn-dark mg-sl-primary-btn"
                  disabled={building || busy}
                  onClick={() => void handleConfirmPendingBuild()}
                >
                  {building || busy
                    ? "Fetching Live News & Editing Your Paper…"
                    : "Looks Good — Build My Paper →"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={building || busy}
                  onClick={() => setPendingBlueprint(null)}
                >
                  ← Edit Bio
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginTop: 14 }}>
              <button
                type="button"
                className="btn btn-dark mg-sl-primary-btn"
                disabled={building || busy}
                onClick={() => void handleSubmitBuild()}
              >
                {building || busy
                  ? "Analyzing Your Profile & Locations…"
                  : "Review & Build My Personal Paper →"}
              </button>
              <span className="muted-meta" style={{ fontSize: "0.8rem" }}>
                Includes <strong>3 complimentary AI-edited editions on the house</strong> — AI key required after trial.
              </span>
            </div>
          )}
        </section>

        {/* Transparent 3-On-The-House + Free BYOK Provider Guide */}
        <section className="paper-box" style={{ marginTop: 14 }}>
          <span className="kicker">How Free AI Editing Works</span>
          <h3 style={{ margin: "2px 0 6px", fontSize: "1.1rem" }}>
            3 Editions On the House — Then Bring Your Own Free Key (&lt;1% Daily Quota)
          </h3>
          <p className="muted-meta" style={{ margin: "0 0 12px", fontSize: "0.84rem", lineHeight: 1.55 }}>
            Your first <strong>3 AI-edited personal editions</strong> are complimentary so you can
            experience full hidden-dot synthesis immediately. After that, paste a free personal API
            key from Google Gemini, Groq, or OpenRouter — each daily paper uses only{" "}
            <strong>5–6 calls (~1% of free daily quotas)</strong> and calls your chosen provider
            directly from your browser.
          </p>

          <div className="mg-provider-tabs" role="tablist" aria-label="Free AI provider setup guides">
            {(["gemini", "groq", "openrouter"] as ProviderGuideId[]).map((pid) => (
              <button
                key={pid}
                type="button"
                role="tab"
                aria-selected={guideTab === pid}
                className={`btn btn-sm ${guideTab === pid ? "btn-dark" : ""}`}
                onClick={() => setGuideTab(pid)}
              >
                {PROVIDER_GUIDES[pid].name}
              </button>
            ))}
          </div>

          <div className="mg-provider-guide-box">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
              <strong>
                {activeGuide.name} · <span style={{ fontWeight: 400 }}>{activeGuide.badge}</span>
              </strong>
              <a
                href={activeGuide.url}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm"
              >
                {activeGuide.urlLabel}
              </a>
            </div>
            <p className="muted-meta" style={{ margin: "0 0 8px", fontSize: "0.8rem" }}>
              {activeGuide.quotaNote} Key format: <code>{activeGuide.keyPrefix}</code>
            </p>
            <ol style={{ margin: "0 0 12px", paddingLeft: 18, fontSize: "0.84rem", lineHeight: 1.55 }}>
              {activeGuide.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>

            <div className="inline-add-row">
              <input
                type="password"
                className="text-input"
                aria-label="Optional BYOK API Key"
                placeholder={`Optional: paste ${activeGuide.name} key (${activeGuide.keyPrefix}) now or later`}
                value={keyInput}
                onChange={(e) => {
                  setKeyInput(e.target.value);
                  setKeyTestRes(null);
                }}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={keyTesting || !sanitizeApiKey(keyInput)}
                onClick={async () => {
                  setKeyTesting(true);
                  try {
                    setKeyTestRes(await testAiApiKey(keyInput));
                  } finally {
                    setKeyTesting(false);
                  }
                }}
              >
                {keyTesting ? "Testing…" : "Test Key"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-dark"
                disabled={!sanitizeApiKey(keyInput)}
                onClick={async () => {
                  const clean = sanitizeApiKey(keyInput);
                  setKeyInput(clean);
                  await onSaveApiKey(clean, keyTestRes?.ok ? keyTestRes.model : undefined);
                }}
              >
                Save Key ({apiKey ? `Active: ${getProviderDisplayName(apiKey)}` : "Local Only"})
              </button>
            </div>
            {keyTestRes && (
              <div
                className={`key-test-pill ${keyTestRes.ok ? "is-ok" : "is-err"}`}
                role="status"
                style={{ marginTop: 8 }}
              >
                {keyTestRes.ok ? "✓ " : "✕ "}
                {keyTestRes.message}
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  );
};
