import React, { useEffect, useRef, useState } from "react";
import {
  type Blueprint,
  type CareerStage,
  type PoliticsBusinessBias,
  type SectionEmphasis,
  type SourcesCatalog,
} from "../schema/blueprint";
import { TOPIC_TILES, type DemoOption } from "../personalize/studioPresets";
import { testAiApiKey, type ApiKeyTestResult } from "../engine/geminiClient";
import { CAREER_STAGE_LABELS } from "./resumePdf";
import { fuseBlueprintsCumulatively } from "./dossierFusion";
import {
  AI_CONTEXT_PROMPT,
  buildResumeFollowUpAiPrompt,
  parseAiContextResponse,
} from "./aiContextPrompt";

type OnboardingStage = "intake" | "reveal" | "assess";

interface FirstRunLandingProps {
  catalog: SourcesCatalog | null;
  demos: DemoOption[];
  apiKey: string;
  busy: boolean;
  externalBlueprint?: Blueprint | null;
  externalNotice?: string | null;
  onParsePdf: (file: File) => Promise<Blueprint | null>;
  onParseAiContext: (rawText: string) => Promise<Blueprint | null>;
  onSaveApiKey: (key: string, verifiedModel?: string) => Promise<void>;
  onFinishAndBuild: (bp: Blueprint, keyOverride?: string, verifiedModel?: string) => Promise<void>;
  onOpenDemo: (demo: DemoOption) => void;
  onHardResetCache?: () => Promise<void>;
}

const BIAS_OPTIONS: Array<{
  id: PoliticsBusinessBias;
  label: string;
  desc: string;
}> = [
  {
    id: "politics_heavy",
    label: "Heavy on Politics",
    desc: "Prioritize geopolitics, elections, legislation, antitrust & global policy.",
  },
  {
    id: "balanced",
    label: "Balanced Desk",
    desc: "Equal blend of global politics, policy shifts & corporate/market coverage.",
  },
  {
    id: "business_heavy",
    label: "Heavy on Business",
    desc: "Prioritize earnings, M&A, capex, startups, markets & macro over political noise.",
  },
];

const RESEARCH_PRESETS = [
  {
    id: "applied",
    label: "Industry & Applied",
    depth: 35,
    edu: "bs" as const,
    hint: "Trade press, engineering blogs & breakthrough summaries",
  },
  {
    id: "technical",
    label: "Technical + Key Papers",
    depth: 65,
    edu: "ms" as const,
    hint: "Industry radar + selected Nature Comms, Science, IEEE & arXiv",
  },
  {
    id: "phd",
    label: "Deep Research / PhD",
    depth: 90,
    edu: "phd" as const,
    hint: "High-impact peer-reviewed journals (IEEE EDL/TED, Nature Comms/Electronics, Science, Cell, PRL) + preprints",
  },
];

export const FirstRunLanding: React.FC<FirstRunLandingProps> = ({
  catalog,
  demos,
  apiKey,
  busy,
  externalBlueprint,
  externalNotice,
  onParsePdf,
  onParseAiContext,
  onSaveApiKey,
  onFinishAndBuild,
  onOpenDemo,
  onHardResetCache,
}) => {
  const [stage, setStage] = useState<OnboardingStage>("intake");
  const [parsedBp, setParsedBp] = useState<Blueprint | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string>("");
  const [dragActive, setDragActive] = useState(false);
  const [parseBusy, setParseBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // LinkedIn walkthrough step animation (0..3 looping)
  const [animStep, setAnimStep] = useState<number>(0);

  // Copy-paste AI Context Prompt state
  const [showAiPromptBox, setShowAiPromptBox] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  const [aiPasteText, setAiPasteText] = useState("");

  // Optional Chrome Extension & Sample drawers (kept low-friction)
  const [showExtOption, setShowExtOption] = useState(false);
  const [showSamples, setShowSamples] = useState(false);

  // Reveal staggered count & optional Resume + AI Agent layering
  const [revealStep, setRevealStep] = useState(0);
  const [showFollowUpAi, setShowFollowUpAi] = useState(false);
  const [followUpCopied, setFollowUpCopied] = useState(false);
  const [followUpPaste, setFollowUpPaste] = useState("");
  const [layeredAiApplied, setLayeredAiApplied] = useState(false);

  // Quick Assessment controls
  const [keyDraft, setKeyDraft] = useState(apiKey);
  const [keyTesting, setKeyTesting] = useState(false);
  const [keyTestRes, setKeyTestRes] = useState<ApiKeyTestResult | null>(null);
  const [newVoiceInput, setNewVoiceInput] = useState("");
  const [newPodInput, setNewPodInput] = useState("");
  const [addTopicDomain, setAddTopicDomain] = useState("");
  const lastAutoTestedKeyRef = useRef<string>("");

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Animate the LinkedIn "Save to PDF" mini walkthrough while on intake
  useEffect(() => {
    if (stage !== "intake") return;
    const id = window.setInterval(() => {
      setAnimStep((s) => (s + 1) % 4);
    }, 2100);
    return () => window.clearInterval(id);
  }, [stage]);

  // If Chrome Extension or shared preset injected a blueprint externally, jump straight to Reveal!
  useEffect(() => {
    if (externalBlueprint && stage === "intake") {
      setParsedBp(structuredClone(externalBlueprint));
      setSourceLabel("Imported Profile");
      setStage("reveal");
    }
  }, [externalBlueprint, stage]);

  // Staggered reveal cadence when entering stage === "reveal"
  useEffect(() => {
    if (stage !== "reveal") return;
    setRevealStep(0);
    const timers = [180, 520, 880, 1240].map((delay, idx) =>
      window.setTimeout(() => setRevealStep(idx + 1), delay)
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [stage]);

  useEffect(() => {
    setKeyDraft(apiKey);
  }, [apiKey]);

  const handleFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    setLocalError(null);
    setParseBusy(true);
    try {
      const bp = await onParsePdf(file);
      if (bp) {
        setParsedBp(structuredClone(bp));
        setSourceLabel(file.name);
        setStage("reveal");
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not read that PDF locally.");
    } finally {
      setParseBusy(false);
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(AI_CONTEXT_PROMPT);
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 2600);
    } catch {
      setLocalError("Copy blocked by browser — select the prompt text manually.");
    }
  };

  const handleAnalyzeAiPaste = async () => {
    if (!aiPasteText.trim()) return;
    setLocalError(null);
    setParseBusy(true);
    try {
      const bp = await onParseAiContext(aiPasteText);
      if (bp) {
        setParsedBp(structuredClone(bp));
        setSourceLabel("AI Context Summary");
        setStage("reveal");
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not parse pasted context.");
    } finally {
      setParseBusy(false);
    }
  };

  const updateDraft = (updater: (prev: Blueprint) => Blueprint) => {
    setParsedBp((prev) => (prev ? updater(structuredClone(prev)) : prev));
  };

  const runLiveKeyCheck = async (rawKey: string): Promise<ApiKeyTestResult | null> => {
    const trimmed = rawKey.trim();
    if (!trimmed) return null;
    lastAutoTestedKeyRef.current = trimmed;
    setKeyTesting(true);
    try {
      const res = await testAiApiKey(trimmed);
      setKeyTestRes(res);
      return res;
    } finally {
      setKeyTesting(false);
    }
  };

  // Auto-confirm API key automatically ~600ms after a user pastes a full key in Stage 3
  useEffect(() => {
    if (stage !== "assess") return;
    const trimmed = keyDraft.trim();
    if (trimmed.length < 24 || trimmed === lastAutoTestedKeyRef.current) return;
    const t = window.setTimeout(() => {
      void runLiveKeyCheck(trimmed);
    }, 550);
    return () => window.clearTimeout(t);
  }, [keyDraft, stage]);

  const handleCopyFollowUpPrompt = async () => {
    if (!parsedBp) return;
    try {
      await navigator.clipboard.writeText(buildResumeFollowUpAiPrompt(parsedBp));
      setFollowUpCopied(true);
      setShowFollowUpAi(true);
      window.setTimeout(() => setFollowUpCopied(false), 2600);
    } catch {
      setLocalError("Copy blocked by browser — expand and copy the prompt manually.");
    }
  };

  const handleMergeFollowUpAi = () => {
    if (!parsedBp || !followUpPaste.trim()) return;
    const { blueprint: aiBp } = parseAiContextResponse(followUpPaste, {
      catalog,
      readerName: parsedBp.profile.name,
    });
    const merged = fuseBlueprintsCumulatively(parsedBp, aiBp, {
      preferIncomingIdentity: false,
      rawTextHint: followUpPaste.slice(0, 1200),
    });
    setParsedBp(merged);
    setLayeredAiApplied(true);
    setShowFollowUpAi(false);
    setFollowUpPaste("");
    setSourceLabel((prev) => (prev.includes("AI Agent") ? prev : `${prev} + AI Agent Context`));
  };

  const handlePrintEdition = async (useKey: boolean) => {
    if (!parsedBp) return;
    const finalKey = useKey ? keyDraft.trim() : "";
    let verifiedModel = keyTestRes?.ok ? keyTestRes.model : undefined;
    if (useKey && finalKey) {
      if (!verifiedModel) {
        const res = await runLiveKeyCheck(finalKey);
        if (res?.ok) verifiedModel = res.model;
      }
      await onSaveApiKey(finalKey, verifiedModel);
    }
    await onFinishAndBuild(parsedBp, finalKey, verifiedModel);
  };

  const matchedPodCount = catalog?.podcasts?.length ?? 33;
  const hasPodcastPulse = Boolean(parsedBp?.sections.some((s) => s.slug === "podcast_pulse"));

  const setSectionEmphasis = (slug: string, emphasis: SectionEmphasis) => {
    updateDraft((bp) => {
      bp.sections = bp.sections.map((s) => {
        if (s.slug !== slug) return s;
        return {
          ...s,
          emphasis,
          stories: emphasis === "more" ? 9 : emphasis === "less" ? 3 : 6,
        };
      });
      return bp;
    });
  };

  const resetAllTopicsToAuto = () => {
    updateDraft((bp) => {
      bp.sections = bp.sections.map((s) => ({
        ...s,
        emphasis: "auto",
        stories: 6,
      }));
      return bp;
    });
  };

  const removeTopicSection = (slug: string) => {
    updateDraft((bp) => {
      if (bp.sections.length <= 2) return bp;
      bp.sections = bp.sections.filter((s) => s.slug !== slug);
      return bp;
    });
  };

  const addQuickTopicSection = (domainId: string) => {
    const clean = domainId.trim();
    if (!clean) return;
    const tile = TOPIC_TILES.find((t) => t.domain === clean);
    const label =
      tile?.title ||
      catalog?.domains?.[clean]?.label ||
      clean.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    updateDraft((bp) => {
      if (bp.sections.some((s) => s.slug === clean || s.source_domains.includes(clean))) return bp;
      if (bp.sections.length >= 8) return bp;
      bp.sections.push({
        slug: clean,
        title: label.slice(0, 60),
        source_domains: [clean],
        stories: 6,
        emphasis: "auto",
        include_podcasts: true,
        outside_bubble_slot: true,
        expires_at: null,
      });
      return bp;
    });
    setAddTopicDomain("");
  };

  const allTopicsAuto = Boolean(
    parsedBp?.sections.every((s) => !s.emphasis || s.emphasis === "auto")
  );

  const togglePodcastPulse = (enabled: boolean) => {
    updateDraft((bp) => {
      if (enabled && !bp.sections.some((s) => s.slug === "podcast_pulse")) {
        const coreDomains = Array.from(
          new Set(bp.sections.flatMap((s) => s.source_domains).slice(0, 5))
        );
        bp.sections.push({
          slug: "podcast_pulse",
          title: "Podcast Pulse",
          source_domains: coreDomains.length > 0 ? coreDomains : ["tech_ai", "world_markets"],
          stories: 6,
          include_podcasts: true,
          outside_bubble_slot: true,
          expires_at: null,
        });
      } else if (!enabled) {
        bp.sections = bp.sections.filter((s) => s.slug !== "podcast_pulse");
      }
      return bp;
    });
  };

  const addTrackedVoice = () => {
    const v = newVoiceInput.trim().slice(0, 80);
    if (!v) return;
    updateDraft((bp) => {
      const cur = bp.editorial.tracked_voices || [];
      if (!cur.includes(v)) bp.editorial.tracked_voices = [...cur, v].slice(0, 20);
      return bp;
    });
    setNewVoiceInput("");
  };

  const addFavoritePodcast = () => {
    const p = newPodInput.trim().slice(0, 80);
    if (!p) return;
    updateDraft((bp) => {
      const cur = bp.editorial.favorite_podcasts || [];
      if (!cur.includes(p)) bp.editorial.favorite_podcasts = [...cur, p].slice(0, 15);
      return bp;
    });
    setNewPodInput("");
  };

  return (
    <div className="landing-wrap">
      {/* Editorial Masthead */}
      <header className="landing-masthead">
        <div className="landing-edition-tag">
          100% LOCAL-FIRST · ZERO ACCOUNTS · ZERO SERVER UPLOADS
        </div>
        <h1 className="landing-title">THE MORNING GAZETTE</h1>
        <p className="landing-subtitle">
          A calm, finite personal newspaper built strictly in your browser — primary research
          journals, frontier podcasts, and signal-rich journalism tailored to your craft.
        </p>
      </header>

      {externalNotice && (
        <div className="landing-notice">{externalNotice}</div>
      )}
      {localError && (
        <div className="landing-notice landing-notice-err">{localError}</div>
      )}

      {/* ==================== STAGE 1: CLEAN INTAKE ==================== */}
      {stage === "intake" && (
        <section className="landing-stage fade-in-up">
          <div className="landing-hero-grid">
            {/* Primary Dropzone */}
            <div
              className={`landing-dropzone ${dragActive ? "is-dragging" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                void handleFileSelected(e.dataTransfer.files?.[0]);
              }}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                style={{ display: "none" }}
                onChange={(e) => {
                  void handleFileSelected(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <span className="landing-drop-kicker">Step 1 · Instant Private Setup</span>
              <h2 className="landing-drop-heading">
                {parseBusy ? "Reading your PDF locally…" : "Drop your Resume or LinkedIn PDF"}
              </h2>
              <p className="landing-drop-desc">
                Parsed 100% inside your browser via <code>pdf.js</code>. Zero bytes leave your
                device — reveals your specialty, research depth, ecosystem, and cities in 2 seconds.
              </p>
              <span className="btn btn-dark landing-drop-cta">
                {parseBusy ? "Analyzing…" : "Choose Resume / LinkedIn PDF"}
              </span>
            </div>

            {/* Looping Inline LinkedIn Export Animation */}
            <div className="li-anim-card" aria-label="How to download your LinkedIn PDF in 3 clicks">
              <div className="kicker" style={{ marginBottom: 8 }}>
                How to grab your LinkedIn PDF (10 seconds)
              </div>
              <div className="li-mock-window">
                <div className="li-mock-bar">
                  <span className="li-dot" />
                  <span className="li-dot" />
                  <span className="li-dot" />
                  <span className="li-mock-url">linkedin.com/in/your-profile</span>
                </div>
                <div className="li-mock-body">
                  <div className="li-mock-header">
                    <div className="li-avatar" />
                    <div style={{ flex: 1 }}>
                      <div className="li-line li-line-name" />
                      <div className="li-line li-line-role" />
                    </div>
                  </div>
                  <div className="li-mock-actions">
                    <span className="li-pill li-pill-primary">Open to</span>
                    <span className={`li-pill ${animStep === 1 ? "li-pill-pulse" : ""}`}>
                      More ▾
                    </span>
                  </div>
                  <div className={`li-dropdown ${animStep >= 1 && animStep <= 2 ? "is-open" : ""}`}>
                    <div className="li-menu-item">Send profile in a message</div>
                    <div className={`li-menu-item ${animStep === 2 ? "is-active" : ""}`}>
                      <strong>Save to PDF</strong>
                      {animStep === 2 && <span className="li-click-ring" />}
                    </div>
                  </div>
                  <div className={`li-pdf-toast ${animStep === 3 ? "is-visible" : ""}`}>
                    <span>📄 Profile.pdf saved — drop it on the left!</span>
                  </div>
                </div>
              </div>
              <ol className="li-steps-list">
                <li className={animStep === 0 ? "is-current" : ""}>
                  Open your <strong>LinkedIn Profile</strong>
                </li>
                <li className={animStep === 1 ? "is-current" : ""}>
                  Click the <strong>More</strong> button under your headline
                </li>
                <li className={animStep === 2 ? "is-current" : ""}>
                  Select <strong>Save to PDF</strong>
                </li>
                <li className={animStep === 3 ? "is-current" : ""}>
                  Drag <code>Profile.pdf</code> straight onto this page
                </li>
              </ol>
            </div>
          </div>

          {/* Copy-Paste Tailored Prompt for ChatGPT / Claude / Gemini */}
          <div className="ai-prompt-card">
            <div className="ai-prompt-head">
              <div>
                <div className="kicker" style={{ marginBottom: 4 }}>
                  No resume handy? Use what your AI already knows about you
                </div>
                <h3 style={{ margin: 0, fontSize: "1.08rem" }}>
                  Copy-Paste Prompt for ChatGPT, Claude, or Gemini
                </h3>
                <p className="landing-muted" style={{ margin: "4px 0 0 0" }}>
                  Paste this prompt into your preferred AI app, then paste its reply right here for
                  an instant, deeply calibrated personal brief.
                </p>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-dark"
                  onClick={() => {
                    void handleCopyPrompt();
                    setShowAiPromptBox(true);
                  }}
                >
                  {promptCopied ? "✓ Prompt Copied!" : "Copy Tailored Prompt"}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowAiPromptBox((v) => !v)}
                >
                  {showAiPromptBox ? "Hide" : "Paste Reply"}
                </button>
              </div>
            </div>

            {showAiPromptBox && (
              <div className="ai-prompt-body fade-in-up">
                <details className="ai-prompt-preview">
                  <summary>View prompt copied to clipboard</summary>
                  <pre>{AI_CONTEXT_PROMPT}</pre>
                </details>
                <label className="kicker" htmlFor="ai-context-paste" style={{ display: "block", marginTop: 10 }}>
                  Paste your AI app&apos;s reply here:
                </label>
                <textarea
                  id="ai-context-paste"
                  className="text-input ai-paste-area"
                  rows={5}
                  placeholder='Paste the JSON or profile summary from ChatGPT, Claude, or Gemini here…'
                  value={aiPasteText}
                  onChange={(e) => setAiPasteText(e.target.value)}
                />
                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-dark"
                    disabled={parseBusy || !aiPasteText.trim()}
                    onClick={() => void handleAnalyzeAiPaste()}
                  >
                    {parseBusy ? "Analyzing…" : "Analyze My AI Context →"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Quiet Secondary Paths: Chrome Extension (Optional) & Instant Samples */}
          <div className="landing-secondary-bar">
            <button
              type="button"
              className="link-quiet"
              onClick={() => {
                setShowExtOption((v) => !v);
                setShowSamples(false);
              }}
            >
              Optional: Import via Chrome History Extension (advanced)
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              className="link-quiet"
              onClick={() => {
                setShowSamples((v) => !v);
                setShowExtOption(false);
              }}
            >
              Or preview a sample edition first
            </button>
            {onHardResetCache && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  className="link-quiet"
                  onClick={() => void onHardResetCache()}
                >
                  ↻ Clear Local Cache &amp; Reload
                </button>
              </>
            )}
          </div>

          {showExtOption && (
            <div className="secondary-drawer fade-in-up">
              <div className="kicker">Optional · Private Chrome History Sync</div>
              <p className="landing-muted" style={{ margin: "4px 0 10px 0" }}>
                Slightly more setup than a PDF: install our unpacked local Chrome Extension, which
                scans your last 30 days locally, strips private/banking URLs, and hands only
                anonymized topics back to this tab.
              </p>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <a
                  href="./morning-gazette-chrome-extension.zip"
                  download="morning-gazette-chrome-extension.zip"
                  className="btn btn-sm btn-dark"
                >
                  Download Extension (.zip)
                </a>
                <span className="landing-muted" style={{ fontSize: "0.8rem" }}>
                  Unzip → open <code>chrome://extensions</code> → Developer Mode → Load unpacked →
                  click the extension icon.
                </span>
              </div>
            </div>
          )}

          {showSamples && (
            <div className="secondary-drawer fade-in-up">
              <div className="kicker" style={{ marginBottom: 8 }}>
                Instant Zero-Setup Sample Editions
              </div>
              <div className="sample-row">
                {demos.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className="sample-chip-card"
                    disabled={busy}
                    onClick={() => onOpenDemo(d)}
                  >
                    <strong>{d.title}</strong>
                    <span>{d.subtitle}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* ==================== STAGE 2: ANIMATED DISCOVERY REVEAL ==================== */}
      {stage === "reveal" && parsedBp && (
        <section className="landing-stage fade-in-up">
          <div className="reveal-header">
            <span className="kicker">Parsed 100% Locally from {sourceLabel || "Your Context"}</span>
            <h2 className="reveal-title">Here is what your editorial desk discovered</h2>
            <p className="landing-muted">
              Nothing was uploaded. Review the signals below before we calibrate your first paper.
            </p>
          </div>

          <div className="reveal-grid">
            <article className={`reveal-card ${revealStep >= 1 ? "is-shown" : ""}`}>
              <div className="kicker">01 · Career Timeline &amp; Research Depth</div>
              <h3>{parsedBp.profile.role}</h3>
              <p className="reveal-detail">{parsedBp.profile.field}</p>
              <div className="chip-row">
                {parsedBp.profile.career_stage && (
                  <span className="tag-pill tag-pill-dark">
                    {CAREER_STAGE_LABELS[parsedBp.profile.career_stage]}
                  </span>
                )}
                {parsedBp.profile.graduation_year && (
                  <span className="tag-pill">Graduated &rsquo;{String(parsedBp.profile.graduation_year).slice(-2)}</span>
                )}
                {parsedBp.profile.education_level && (
                  <span className="tag-pill">{parsedBp.profile.education_level.toUpperCase()}</span>
                )}
                <span className="tag-pill">
                  Research depth: {parsedBp.profile.research_depth ?? 40}/100
                </span>
                {(parsedBp.profile.research_depth ?? 40) >= 65 && (
                  <span className="tag-pill">
                    High-Impact Journals (EDL, Nature Comms, Science, PRL)
                  </span>
                )}
              </div>
            </article>

            <article className={`reveal-card ${revealStep >= 2 ? "is-shown" : ""}`}>
              <div className="kicker">02 · Current Workplace Focus &amp; Watchlist</div>
              <h3>
                {parsedBp.profile.current_employer
                  ? `${parsedBp.profile.current_employer}${
                      parsedBp.profile.current_tenure_years
                        ? ` · ${parsedBp.profile.current_tenure_years} yrs (Primary Focus)`
                        : " (Current)"
                    }`
                  : parsedBp.editorial.ecosystem_lenses?.length
                    ? parsedBp.editorial.ecosystem_lenses.map((l) => l.anchor).join(" · ")
                    : parsedBp.profile.field}
              </h3>
              <div className="chip-row">
                {(parsedBp.profile.past_institutions || [])
                  .filter(
                    (inst) =>
                      !parsedBp.profile.current_employer ||
                      inst.toLowerCase() !== parsedBp.profile.current_employer.toLowerCase()
                  )
                  .slice(0, 3)
                  .map((inst) => (
                    <span key={inst} className="tag-pill">
                      Prior: {inst}
                    </span>
                  ))}
                {parsedBp.profile.watchlist.slice(0, 5).map((t) => (
                  <span key={t} className="tag-pill">
                    ${t}
                  </span>
                ))}
              </div>
            </article>

            <article className={`reveal-card ${revealStep >= 3 ? "is-shown" : ""}`}>
              <div className="kicker">03 · Places &amp; Newspaper Sections</div>
              <h3>
                {parsedBp.profile.cities.map((c) => c.name.split(",")[0]).join(" · ") ||
                  "Global Desk"}
              </h3>
              <div className="chip-row">
                {parsedBp.sections.map((s) => (
                  <span
                    key={s.slug}
                    className={`tag-pill ${s.slug === "podcast_pulse" ? "tag-pill-dark" : ""}`}
                  >
                    {s.title}
                  </span>
                ))}
              </div>
            </article>

            <article className={`reveal-card ${revealStep >= 4 ? "is-shown" : ""}`}>
              <div className="kicker">04 · Podcast Pulse Radar ({matchedPodCount} Curated Shows)</div>
              <h3>Key Voices &amp; Debates Matched to Your Beat</h3>
              <div className="chip-row">
                {(parsedBp.editorial.favorite_podcasts || []).slice(0, 4).map((p) => (
                  <span key={p} className="tag-pill">
                    🎙 {p}
                  </span>
                ))}
                {(parsedBp.editorial.tracked_voices || []).slice(0, 3).map((v) => (
                  <span key={v} className="tag-pill">
                    {v}
                  </span>
                ))}
              </div>
            </article>
          </div>

          {/* Optional Cumulative Layering: Add Personal AI Agent Context ON TOP of Resume */}
          <div className="ai-prompt-card" style={{ marginTop: 18 }}>
            <div className="ai-prompt-head">
              <div>
                <div className="kicker" style={{ marginBottom: 4 }}>
                  {layeredAiApplied
                    ? "✓ Layered Resume + Personal AI Agent Context"
                    : "Optional (+10 sec) · Make Edition #1 Uncannily Personal"}
                </div>
                <h3 style={{ margin: 0, fontSize: "1.04rem" }}>
                  Add non-resume interests from ChatGPT, Claude, or Gemini
                </h3>
                <p className="landing-muted" style={{ margin: "4px 0 0 0" }}>
                  Your resume shows your career—layer on what your AI already knows about your
                  hobbies, podcasts, contrarian curiosities, and reading mood.
                </p>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-sm btn-dark"
                  onClick={() => void handleCopyFollowUpPrompt()}
                >
                  {followUpCopied ? "✓ Follow-Up Prompt Copied!" : "Copy Follow-Up Prompt"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setShowFollowUpAi((v) => !v)}
                >
                  {showFollowUpAi ? "Hide" : "Paste AI Reply"}
                </button>
              </div>
            </div>

            {showFollowUpAi && (
              <div className="ai-prompt-body fade-in-up">
                <details className="ai-prompt-preview">
                  <summary>Preview resume-aware follow-up prompt</summary>
                  <pre>{buildResumeFollowUpAiPrompt(parsedBp)}</pre>
                </details>
                <textarea
                  className="text-input ai-paste-area"
                  style={{ marginTop: 10 }}
                  rows={4}
                  placeholder="Paste the JSON reply from ChatGPT, Claude, or Gemini to merge on top of your resume…"
                  value={followUpPaste}
                  onChange={(e) => setFollowUpPaste(e.target.value)}
                />
                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-dark"
                    disabled={!followUpPaste.trim()}
                    onClick={handleMergeFollowUpAi}
                  >
                    Merge AI Context onto My Resume ✓
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="reveal-footer">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setStage("intake");
                setParsedBp(null);
              }}
            >
              ← Start Over
            </button>
            <button
              type="button"
              className="btn btn-dark btn-lg"
              onClick={() => setStage("assess")}
            >
              Quick Assessment &amp; Print Paper →
            </button>
          </div>
        </section>
      )}

      {/* ==================== STAGE 3: QUICK ASSESSMENT & API QUALITY ==================== */}
      {stage === "assess" && parsedBp && (
        <section className="landing-stage fade-in-up">
          <div className="reveal-header">
            <span className="kicker">Step 2 of 2 · 30-Second Calibration</span>
            <h2 className="reveal-title">Quick check on your personal context</h2>
            <p className="landing-muted">
              Confirm the essentials below. Once printed, your newspaper stays calm and distraction-free
              while Auto-Learning quietly refines it as you read.
            </p>
          </div>

          <div className="assess-stack">
            {/* 1. Identity & Research Depth */}
            <div className="assess-card">
              <div className="kicker">1 · Beat &amp; Research Rigor</div>
              <div className="assess-two-col">
                <label className="field-lbl">
                  <span>Your Name</span>
                  <input
                    className="text-input"
                    value={parsedBp.profile.name}
                    onChange={(e) =>
                      updateDraft((bp) => {
                        bp.profile.name = e.target.value.slice(0, 60) || "Reader";
                        return bp;
                      })
                    }
                  />
                </label>
                <label className="field-lbl">
                  <span>Role &amp; Focus</span>
                  <input
                    className="text-input"
                    value={parsedBp.profile.field}
                    onChange={(e) =>
                      updateDraft((bp) => {
                        bp.profile.field = e.target.value.slice(0, 100) || "Technology & Science";
                        return bp;
                      })
                    }
                  />
                </label>
                <label className="field-lbl">
                  <span>
                    Current Company / Org
                    {parsedBp.profile.current_tenure_years
                      ? ` (${parsedBp.profile.current_tenure_years} yrs — higher weight)`
                      : ""}
                  </span>
                  <input
                    className="text-input"
                    placeholder="e.g. Lam Research, Stripe, Stanford Lab…"
                    value={parsedBp.profile.current_employer || ""}
                    onChange={(e) =>
                      updateDraft((bp) => {
                        const v = e.target.value.slice(0, 80);
                        if (v.trim()) bp.profile.current_employer = v;
                        else delete bp.profile.current_employer;
                        return bp;
                      })
                    }
                  />
                </label>
                <label className="field-lbl">
                  <span>
                    Career Stage
                    {parsedBp.profile.graduation_year
                      ? ` (Graduated ${parsedBp.profile.graduation_year})`
                      : ""}
                  </span>
                  <select
                    className="text-input"
                    value={parsedBp.profile.career_stage || "mid_career_specialist"}
                    onChange={(e) =>
                      updateDraft((bp) => {
                        bp.profile.career_stage = e.target.value as CareerStage;
                        return bp;
                      })
                    }
                  >
                    {Object.entries(CAREER_STAGE_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div style={{ marginTop: 14 }}>
                <div className="kicker" style={{ marginBottom: 6 }}>
                  Research Paper Depth (High-Impact Journals: IEEE EDL/TED, Nature Comms, Science, Cell, PRL)
                </div>
                <div className="segmented-3">
                  {RESEARCH_PRESETS.map((rp) => {
                    const depth = parsedBp.profile.research_depth ?? 40;
                    const active =
                      (rp.id === "applied" && depth < 50) ||
                      (rp.id === "technical" && depth >= 50 && depth < 80) ||
                      (rp.id === "phd" && depth >= 80);
                    return (
                      <button
                        key={rp.id}
                        type="button"
                        className={`seg-btn ${active ? "is-selected" : ""}`}
                        onClick={() =>
                          updateDraft((bp) => {
                            bp.profile.research_depth = rp.depth;
                            bp.profile.education_level = rp.edu;
                            if (rp.id === "phd") {
                              bp.editorial.tone = "academic_rigorous";
                              bp.editorial.news_vs_growth_ratio = 0.5;
                            }
                            return bp;
                          })
                        }
                      >
                        <strong>{rp.label}</strong>
                        <span>{rp.hint}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 2. Topic Weighting: Auto Decide or Quick More / Less per Beat */}
            <div className="assess-card">
              <div className="assess-row-between" style={{ marginBottom: 10 }}>
                <div>
                  <div className="kicker" style={{ marginBottom: 2 }}>
                    2 · Topic Mix — Auto Decide or Dial More / Less
                  </div>
                  <p className="landing-muted" style={{ margin: 0 }}>
                    Leave on <strong>Auto</strong> to let your editor balance stories from your
                    career &amp; reading signals, or tap <strong>More</strong> /{" "}
                    <strong>Less</strong> on any beat.
                  </p>
                </div>
                <button
                  type="button"
                  className={`btn btn-sm ${allTopicsAuto ? "btn-dark" : ""}`}
                  onClick={resetAllTopicsToAuto}
                >
                  {allTopicsAuto ? "✨ Auto Decide Active" : "✨ Reset All to Auto"}
                </button>
              </div>

              <div className="topic-mix-list">
                {parsedBp.sections.map((sec) => {
                  const cur: SectionEmphasis = sec.emphasis || "auto";
                  return (
                    <div key={sec.slug} className="topic-mix-row">
                      <div className="topic-mix-info">
                        <strong>{sec.title}</strong>
                        <span>
                          {cur === "more"
                            ? "More depth · leads Page 1 (9 stories)"
                            : cur === "less"
                              ? "Light scan · compact slot (3 stories)"
                              : "Auto balanced (6 stories)"}
                        </span>
                      </div>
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
                            onClick={() => setSectionEmphasis(sec.slug, val)}
                          >
                            {val === "auto" ? "✨ Auto" : lbl}
                          </button>
                        ))}
                        {parsedBp.sections.length > 2 && sec.slug !== "podcast_pulse" && (
                          <button
                            type="button"
                            className="mix-remove-btn"
                            title={`Remove ${sec.title}`}
                            onClick={() => removeTopicSection(sec.slug)}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {parsedBp.sections.length < 8 && (
                <div className="inline-add-row" style={{ marginTop: 10 }}>
                  <select
                    aria-label="Add another topic section"
                    className="text-input"
                    value={addTopicDomain}
                    onChange={(e) => setAddTopicDomain(e.target.value)}
                  >
                    <option value="">+ Add another beat to your newspaper…</option>
                    {TOPIC_TILES.filter(
                      (t) =>
                        !parsedBp.sections.some(
                          (s) => s.slug === t.domain || s.source_domains.includes(t.domain)
                        )
                    ).map((t) => (
                      <option key={t.domain} value={t.domain}>
                        {t.icon} {t.title} — {t.desc}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!addTopicDomain}
                    onClick={() => addQuickTopicSection(addTopicDomain)}
                  >
                    Add Beat
                  </button>
                </div>
              )}
            </div>

            {/* 3. Politics vs Business Toggle */}
            <div className="assess-card">
              <div className="kicker">3 · World Desk Balance: Politics vs. Business</div>
              <div className="segmented-3">
                {BIAS_OPTIONS.map((opt) => {
                  const active = (parsedBp.editorial.politics_vs_business || "balanced") === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`seg-btn ${active ? "is-selected" : ""}`}
                      onClick={() =>
                        updateDraft((bp) => {
                          bp.editorial.politics_vs_business = opt.id;
                          return bp;
                        })
                      }
                    >
                      <strong>{opt.label}</strong>
                      <span>{opt.desc}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. Podcast Pulse Setup */}
            <div className="assess-card">
              <div className="assess-row-between">
                <div>
                  <div className="kicker" style={{ marginBottom: 2 }}>
                    4 · Podcast Pulse One-Pager (Default Section)
                  </div>
                  <p className="landing-muted" style={{ margin: 0 }}>
                    A crisp one-pager of the sharpest podcast controversies, contrarian takes, and
                    notable voices in your sectors.
                  </p>
                </div>
                <label className="toggle-pill">
                  <input
                    type="checkbox"
                    checked={hasPodcastPulse}
                    onChange={(e) => togglePodcastPulse(e.target.checked)}
                  />
                  <span>{hasPodcastPulse ? "Included" : "Off"}</span>
                </label>
              </div>

              {hasPodcastPulse && (
                <div className="assess-pod-body">
                  <div className="assess-two-col">
                    <div>
                      <div className="kicker" style={{ marginBottom: 6 }}>
                        Favorite Shows (Click to remove)
                      </div>
                      <div className="chip-row">
                        {(parsedBp.editorial.favorite_podcasts || []).map((p) => (
                          <button
                            key={p}
                            type="button"
                            className="tag-pill tag-pill-removable"
                            onClick={() =>
                              updateDraft((bp) => {
                                bp.editorial.favorite_podcasts = (
                                  bp.editorial.favorite_podcasts || []
                                ).filter((x) => x !== p);
                                return bp;
                              })
                            }
                          >
                            🎙 {p} ×
                          </button>
                        ))}
                      </div>
                      <div className="inline-add-row">
                        <input
                          className="text-input"
                          placeholder="Add a show (e.g. Acquired, BG2Pod)…"
                          value={newPodInput}
                          onChange={(e) => setNewPodInput(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addFavoritePodcast())}
                        />
                        <button type="button" className="btn btn-sm" onClick={addFavoritePodcast}>
                          Add
                        </button>
                      </div>
                    </div>

                    <div>
                      <div className="kicker" style={{ marginBottom: 6 }}>
                        Key Industry People to Catch on Mic
                      </div>
                      <div className="chip-row">
                        {(parsedBp.editorial.tracked_voices || []).map((v) => (
                          <button
                            key={v}
                            type="button"
                            className="tag-pill tag-pill-removable"
                            onClick={() =>
                              updateDraft((bp) => {
                                bp.editorial.tracked_voices = (
                                  bp.editorial.tracked_voices || []
                                ).filter((x) => x !== v);
                                return bp;
                              })
                            }
                          >
                            {v} ×
                          </button>
                        ))}
                      </div>
                      <div className="inline-add-row">
                        <input
                          className="text-input"
                          placeholder="Add a voice (e.g. Jensen Huang, Dario Amodei)…"
                          value={newVoiceInput}
                          onChange={(e) => setNewVoiceInput(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addTrackedVoice())}
                        />
                        <button type="button" className="btn btn-sm" onClick={addTrackedVoice}>
                          Track
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 4. Free AI Key Spotlight (Gemini / Groq / OpenRouter) */}
            <div className="assess-card assess-card-highlight">
              <div className="assess-row-between">
                <div>
                  <div className="kicker" style={{ marginBottom: 2 }}>
                    5 · Free Editorial AI Engine — Strongly Recommended
                  </div>
                  <h3 style={{ margin: "2px 0 4px 0", fontSize: "1.08rem" }}>
                    A free API key turns raw feeds into an Economist-grade personal editor
                  </h3>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm"
                  >
                    Free Gemini Key ↗
                  </a>
                  <a
                    href="https://console.groq.com/keys"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm"
                  >
                    Free Groq Key ↗
                  </a>
                </div>
              </div>

              <div className="api-compare-grid">
                <div className="api-compare-col">
                  <div className="kicker">Without API Key</div>
                  <ul>
                    <li>Raw RSS excerpts &amp; rule-based ranking</li>
                    <li>Basic podcast show-note snippets</li>
                    <li>Free local device voice audio still works</li>
                  </ul>
                </div>
                <div className="api-compare-col is-pro">
                  <div className="kicker">With Free Gemini or Groq Key (≤ 4 calls/day · $0)</div>
                  <ul>
                    <li>Full mood-aware Managing Editor synthesis &amp; consensus</li>
                    <li>Distilled Podcast Pulse controversies, takes &amp; quotes</li>
                    <li>Peer-reviewed journal explanations calibrated to your level</li>
                  </ul>
                </div>
              </div>

              <div className="inline-add-row" style={{ marginTop: 12 }}>
                <input
                  type="password"
                  className="text-input"
                  placeholder="Paste any free key: Gemini (AIza…), Groq (gsk_…), or OpenRouter (sk-or-…) — auto-detected"
                  value={keyDraft}
                  onChange={(e) => {
                    setKeyDraft(e.target.value);
                    setKeyTestRes(null);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={keyTesting || !keyDraft.trim()}
                  onClick={() => void runLiveKeyCheck(keyDraft)}
                >
                  {keyTesting ? "Testing…" : "Test Key"}
                </button>
              </div>
              {keyTestRes && (
                <div
                  className={`key-test-pill ${keyTestRes.ok ? "is-ok" : "is-err"}`}
                  role="status"
                >
                  {keyTestRes.ok ? "✓ " : "✕ "}
                  {keyTestRes.message}
                </div>
              )}
              <p className="landing-muted" style={{ margin: "6px 0 0 0", fontSize: "0.78rem" }}>
                Runs directly from your browser and stays in local IndexedDB — zero servers in
                between. Both Google AI Studio and Groq offer generous free tiers with no credit card.
              </p>
            </div>
          </div>

          {/* Action Dock */}
          {/* Optional Cumulative Layering: Add Personal AI Agent Context ON TOP of Resume */}
          <div className="ai-prompt-card" style={{ marginTop: 18 }}>
            <div className="ai-prompt-head">
              <div>
                <div className="kicker" style={{ marginBottom: 4 }}>
                  {layeredAiApplied
                    ? "✓ Layered Resume + Personal AI Agent Context"
                    : "Optional (+10 sec) · Make Edition #1 Uncannily Personal"}
                </div>
                <h3 style={{ margin: 0, fontSize: "1.04rem" }}>
                  Add non-resume interests from ChatGPT, Claude, or Gemini
                </h3>
                <p className="landing-muted" style={{ margin: "4px 0 0 0" }}>
                  Your resume shows your career—layer on what your AI already knows about your
                  hobbies, podcasts, contrarian curiosities, and reading mood.
                </p>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-sm btn-dark"
                  onClick={() => void handleCopyFollowUpPrompt()}
                >
                  {followUpCopied ? "✓ Follow-Up Prompt Copied!" : "Copy Follow-Up Prompt"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setShowFollowUpAi((v) => !v)}
                >
                  {showFollowUpAi ? "Hide" : "Paste AI Reply"}
                </button>
              </div>
            </div>

            {showFollowUpAi && (
              <div className="ai-prompt-body fade-in-up">
                <details className="ai-prompt-preview">
                  <summary>Preview resume-aware follow-up prompt</summary>
                  <pre>{buildResumeFollowUpAiPrompt(parsedBp)}</pre>
                </details>
                <textarea
                  className="text-input ai-paste-area"
                  style={{ marginTop: 10 }}
                  rows={4}
                  placeholder="Paste the JSON reply from ChatGPT, Claude, or Gemini to merge on top of your resume…"
                  value={followUpPaste}
                  onChange={(e) => setFollowUpPaste(e.target.value)}
                />
                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-dark"
                    disabled={!followUpPaste.trim()}
                    onClick={handleMergeFollowUpAi}
                  >
                    Merge AI Context onto My Resume ✓
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="reveal-footer">
            <button type="button" className="btn" onClick={() => setStage("reveal")}>
              ← Back
            </button>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              {!keyDraft.trim() && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handlePrintEdition(false)}
                >
                  {busy ? "Printing…" : "Print Basic Edition (No API Key)"}
                </button>
              )}
              <button
                type="button"
                className="btn btn-dark btn-lg"
                disabled={busy}
                onClick={() => void handlePrintEdition(Boolean(keyDraft.trim()))}
              >
                {busy
                  ? "Typesetting Today's Edition…"
                  : keyDraft.trim()
                    ? "Print My AI-Edited Edition →"
                    : "Print My First Edition →"}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
