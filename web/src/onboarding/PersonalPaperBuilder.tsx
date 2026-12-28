import React, { useMemo, useRef, useState } from "react";
import type {
  AudioStyle,
  Blueprint,
  EditorialTone,
  SourcesCatalog,
  ThemeMode,
} from "../schema/blueprint";
import {
  buildBlueprintFromResumeOrBio,
  detectNonEnglishRequest,
  extractTextFromPdfFile,
  geocodeCityViaOpenMeteo,
} from "./resumePdf";
import { AI_CONTEXT_PROMPT, parseAiContextResponse } from "./aiContextPrompt";
import { fuseBlueprintsCumulatively } from "./dossierFusion";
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
  onBuildAndSave: (blueprint: Blueprint) => Promise<void>;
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
    quotaNote: "Uses ~4 calls/day (<1% of Google AI Studio's free daily quota).",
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
    quotaNote: "Uses ~4 calls/day (<1% of Groq's generous free daily token quota).",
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
    quotaNote: "Uses ~4 calls/day on free-tier routes (Gemini Flash / Llama 3.3).",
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

function computeContextRichness(inputs: {
  bioText: string;
  aiText: string;
  pdfName: string;
  roleQuick: string;
  homeCountryQuick: string;
  cityQuick: string;
  almaMaterQuick: string;
  interestsQuick: string;
}): {
  score: number;
  minTarget: number;
  meetsMin: boolean;
  label: string;
  missingPrompts: Array<{ id: string; gain: string; prompt: string }>;
} {
  const combined = [
    inputs.bioText,
    inputs.aiText,
    inputs.roleQuick,
    inputs.homeCountryQuick,
    inputs.cityQuick,
    inputs.almaMaterQuick,
    inputs.interestsQuick,
  ]
    .join(" ")
    .trim();
  const words = combined ? combined.split(/\s+/).length : 0;

  let score = 0;
  if (inputs.bioText.trim().length >= 25) score += 28;
  else if (inputs.bioText.trim().length >= 10) score += 14;
  if (inputs.aiText.trim().length >= 40) score += 35;
  if (inputs.pdfName) score += 45;

  const hasRole =
    Boolean(inputs.roleQuick.trim()) ||
    /\b(engineer|manager|pm|founder|scientist|doctor|analyst|student|teacher|director|lead|developer|designer|researcher|vp|ceo|cto)\b/i.test(
      combined
    );
  const hasCity =
    Boolean(inputs.cityQuick.trim()) ||
    /\b(san jose|fremont|san francisco|new york|nyc|boston|seattle|austin|chicago|london|munich|tokyo|toronto|dublin|bengaluru|mumbai|delhi|paris|sydney|singapore)\b/i.test(
      combined
    );
  const hasHome =
    Boolean(inputs.homeCountryQuick.trim()) ||
    /\b(originally from|roots in|ties to|from india|from france|from germany|from japan|from china|from uk|from brazil|from mexico|from canada|from nigeria|from australia|from switzerland|delhi|mumbai|hyderabad|lyon|basel|osaka|lagos)\b/i.test(
      combined
    );
  const hasAlma =
    Boolean(inputs.almaMaterQuick.trim()) ||
    /\b(stanford|mit|harvard|berkeley|iit|eth|oxford|cambridge|columbia|waterloo|cmu|caltech|university|college|phd|mba|msc)\b/i.test(
      combined
    );
  const hasInterests =
    Boolean(inputs.interestsQuick.trim()) || words >= 24;

  if (hasRole) score += 18;
  if (hasCity) score += 14;
  if (hasHome) score += 16;
  if (hasAlma) score += 10;
  if (hasInterests) score += 12;

  // Open-ended cap above 100% (up to 140% for multi-source fusion)
  const capped = Math.min(140, score);
  const minTarget = 60;
  const meetsMin = capped >= minTarget;
  const label =
    capped >= 100
      ? "Deep Personal Editor (100%+)"
      : capped >= minTarget
        ? "Ready for Hidden-Dot Synthesis"
        : "Add a few signals to unlock hidden-dot links";

  const missingPrompts: Array<{ id: string; gain: string; prompt: string }> = [];
  if (!hasRole) {
    missingPrompts.push({
      id: "role",
      gain: "+18%",
      prompt: "Role, company & years of experience",
    });
  }
  if (!hasCity) {
    missingPrompts.push({
      id: "city",
      gain: "+14%",
      prompt: "Current city (for local policy & weather)",
    });
  }
  if (!hasHome) {
    missingPrompts.push({
      id: "home",
      gain: "+16%",
      prompt: "Home country / roots city (unlocks bilateral hidden dots)",
    });
  }
  if (!hasAlma) {
    missingPrompts.push({
      id: "alma",
      gain: "+10%",
      prompt: "Alma mater / academic roots (e.g., Stanford, IIT)",
    });
  }
  if (!hasInterests) {
    missingPrompts.push({
      id: "interests",
      gain: "+12%",
      prompt: "Interests & stocks outside work",
    });
  }

  return { score: capped, minTarget, meetsMin, label, missingPrompts };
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
    const favs = existingBlueprint?.profile.personal_favorites || [];
    const tickers = existingBlueprint?.profile.watchlist || [];
    return [...favs, ...tickers].join(", ");
  });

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
  const [cityAddInput, setCityAddInput] = useState("");
  const [cityAddBusy, setCityAddBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const richness = useMemo(
    () =>
      computeContextRichness({
        bioText,
        aiText,
        pdfName,
        roleQuick,
        homeCountryQuick,
        cityQuick,
        almaMaterQuick,
        interestsQuick,
      }),
    [bioText, aiText, pdfName, roleQuick, homeCountryQuick, cityQuick, almaMaterQuick, interestsQuick]
  );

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
        ? `Morning Gazette is currently English-only (${detectedLang} output is not yet supported). Your paper will be edited in English.`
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
        const { blueprint: pdfBp } = await buildBlueprintFromResumeOrBio(pdfText, {
          catalog,
          apiKey: effectiveAiKey || undefined,
          refineWithGemini: canRefine && !aiText.trim() && !combinedBio,
        });
        fused = pdfBp;
      }

      if (aiText.trim()) {
        const aiParsed = parseAiContextResponse(aiText, { catalog });
        const aiBp =
          aiParsed.blueprint ||
          (
            await buildBlueprintFromResumeOrBio(aiText, {
              catalog,
              apiKey: effectiveAiKey || undefined,
              refineWithGemini: canRefine && !combinedBio,
            })
          ).blueprint;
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
        ).slice(0, 6);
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

      // Show Verification Checkpoint so reader confirms exact cities, beats & exclusions before compiling!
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
    try {
      onThemeChange(selectedTheme);
      await onBuildAndSave(pendingBlueprint);
      setPendingBlueprint(null);
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : "Unable to build your edition right now.");
    } finally {
      setBuilding(false);
    }
  };

  const handleAddVerifiedCity = async () => {
    if (!pendingBlueprint || !cityAddInput.trim()) return;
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
      setBuildError(null);
    } finally {
      setCityAddBusy(false);
    }
  };

  const activeGuide = PROVIDER_GUIDES[guideTab];

  return (
    <main className="mg-builder-page" aria-label="Personal Edition Studio">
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

        {/* Start-to-End Privacy & Local-First Guarantee Strip */}
        <section className="mg-privacy-ribbon" aria-label="Browser privacy guarantee">
          <strong>🔒 Your Data Stays in This Browser (Start to Finish):</strong>{" "}
          Your profile, reading history, and Resume/LinkedIn PDF are parsed and stored strictly on
          your device (<code>IndexedDB</code>). Zero accounts, zero server database, and zero raw
          PDF uploads. Optional AI keys stay only in browser <code>localStorage</code>.
        </section>

        {/* Gamified Context Richness Meter (Min 60% · Open-Ended 100%+) */}
        <section className="paper-box mg-richness-card">
          <div className="mg-richness-head">
            <div>
              <span className="kicker" style={{ margin: 0 }}>
                Personal Editor Context Meter (Min {richness.minTarget}% · No Upper Cap)
              </span>
              <h2 style={{ margin: "2px 0 0", fontSize: "1.1rem" }}>
                {richness.score}% — {richness.label}
              </h2>
            </div>
            <span
              className={`badge ${richness.meetsMin ? "badge-journal" : ""}`}
              style={{ fontSize: "0.75rem" }}
            >
              {richness.meetsMin ? "✓ Ready to Connect Hidden Dots" : `Need ${Math.max(0, richness.minTarget - richness.score)}% more`}
            </span>
          </div>

          <div className="mg-richness-track" role="progressbar" aria-valuenow={richness.score} aria-valuemin={0} aria-valuemax={140}>
            <div
              className="mg-richness-fill"
              style={{ width: `${Math.min(100, Math.round((richness.score / 120) * 100))}%` }}
            />
            <span className="mg-richness-min-mark" style={{ left: "50%" }} title="60% minimum recommended context">
              60% min
            </span>
          </div>

          {richness.missingPrompts.length > 0 && (
            <div className="mg-gamify-grid">
              <div className="kicker" style={{ gridColumn: "1 / -1", margin: "4px 0 0" }}>
                Quick Context Boosters — Fill Any to Sharpen Hidden-Dot Connections:
              </div>
              <input
                type="text"
                className="input-text input-compact"
                aria-label="Role, company and years of experience"
                placeholder="+18% Role (e.g. Owner, Nurse, Analyst)"
                value={roleQuick}
                onChange={(e) => setRoleQuick(e.target.value)}
              />
              <input
                type="text"
                className="input-text input-compact"
                aria-label="Current city"
                placeholder="+14% Current city (e.g. Columbus, OH)"
                value={cityQuick}
                onChange={(e) => setCityQuick(e.target.value)}
              />
              <input
                type="text"
                className="input-text input-compact"
                aria-label="Home country or roots city"
                placeholder="+16% Home country (e.g. Mexico, India)"
                value={homeCountryQuick}
                onChange={(e) => setHomeCountryQuick(e.target.value)}
              />
              <input
                type="text"
                className="input-text input-compact"
                aria-label="Alma mater or academic roots"
                placeholder="+10% Alma mater (e.g. Stanford, IIT)"
                value={almaMaterQuick}
                onChange={(e) => setAlmaMaterQuick(e.target.value)}
              />
              <input
                type="text"
                className="input-text input-compact"
                aria-label="Interests outside work and watchlist tickers"
                style={{ gridColumn: "1 / -1" }}
                placeholder="+12% Interests & tickers (e.g. cricket, NVDA)"
                value={interestsQuick}
                onChange={(e) => setInterestsQuick(e.target.value)}
              />
            </div>
          )}
        </section>

        {/* 3 Combinable Input Cards */}
        <div className="mg-builder-3grid">
          {/* Channel 1: Describe Yourself */}
          <section className="paper-box">
            <span className="kicker">Option 1 · Describe Yourself</span>
            <h3 style={{ margin: "2px 0 6px", fontSize: "1.05rem" }}>2+ Sentences About You</h3>
            <p className="muted-meta" style={{ margin: "0 0 8px", fontSize: "0.8rem" }}>
              Write naturally about your job, industry, cities, home country, and what matters to you.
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
          </section>

          {/* Channel 2: Paste from Existing AI LLM */}
          <section className="paper-box">
            <span className="kicker">Option 2 · Use Your Existing AI</span>
            <h3 style={{ margin: "2px 0 6px", fontSize: "1.05rem" }}>
              ChatGPT / Claude / Gemini Context
            </h3>
            <p className="muted-meta" style={{ margin: "0 0 8px", fontSize: "0.8rem" }}>
              Copy our 1-click prompt into your favorite AI chat, then paste the summary here.
            </p>
            <button
              type="button"
              className="btn btn-sm btn-dark"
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
          </section>

          {/* Channel 3: Resume / LinkedIn PDF */}
          <section className="paper-box">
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
          </section>
        </div>

        {/* Save Your Style + Build CTA */}
        <section className="paper-box" style={{ marginTop: 14 }}>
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
              <div className="kicker" style={{ margin: "0 0 4px 0" }}>
                Step 2 · Verify What Your Editor Understood
              </div>
              <h3 style={{ margin: "0 0 8px 0", fontSize: "1.05rem" }}>
                {pendingBlueprint.profile.role} · {pendingBlueprint.profile.field}
              </h3>

              <div style={{ marginBottom: 10 }}>
                <strong style={{ fontSize: "0.84rem" }}>Verified Locations (Weather &amp; Local News):</strong>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                  {pendingBlueprint.profile.cities.map((c, idx) => (
                    <span key={`${c.name}-${idx}`} className="badge" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      {c.role === "roots" ? "Roots: " : idx === 0 ? "Primary: " : ""}
                      {c.name}
                      <button
                        type="button"
                        aria-label={`Remove ${c.name}`}
                        style={{ border: "none", background: "transparent", cursor: "pointer", padding: "0 2px", fontWeight: 700 }}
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
                </div>
                <div className="inline-add-row" style={{ marginTop: 8 }}>
                  <input
                    type="text"
                    className="input-text input-compact"
                    aria-label="Add or replace primary city"
                    placeholder="Add exact city (e.g. Columbus, OH or Oslo, Norway)"
                    value={cityAddInput}
                    onChange={(e) => setCityAddInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={cityAddBusy || !cityAddInput.trim()}
                    onClick={() => void handleAddVerifiedCity()}
                  >
                    {cityAddBusy ? "Looking up…" : "+ Set Primary City"}
                  </button>
                </div>
              </div>

              <div style={{ marginBottom: 10, fontSize: "0.84rem" }}>
                <strong>Sections:</strong>{" "}
                {pendingBlueprint.sections.map((s) => s.title).join(" · ")}
                {pendingBlueprint.profile.roots_country && (
                  <>
                    {" "}· <strong>Home/Ties:</strong> {pendingBlueprint.profile.roots_country}
                  </>
                )}
                {pendingBlueprint.editorial.mute_entities.length > 0 && (
                  <div style={{ marginTop: 4 }}>
                    <strong>Exclusions (Hard Filter):</strong>{" "}
                    {pendingBlueprint.editorial.mute_entities.join(", ")}
                  </div>
                )}
              </div>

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
            <strong>≤4 calls (&lt;1% of free daily quotas)</strong> and calls your chosen provider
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
