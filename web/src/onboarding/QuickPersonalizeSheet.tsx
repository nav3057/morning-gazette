import React, { useEffect, useId, useRef, useState } from "react";
import {
  type Blueprint,
  type EducationLevel,
  type SourcesCatalog,
} from "../schema/blueprint";
import { AI_CONTEXT_PROMPT, evaluateContextGaps } from "./aiContextPrompt";
import { buildBlueprintFromResumeOrBio } from "./resumePdf";
import {
  hasEffectiveAiAccess,
  testAiApiKey,
  type ApiKeyTestResult,
} from "../engine/geminiClient";

const QUICK_ROOTS_CHIPS = ["India", "France", "Switzerland", "UK", "East Asia", "Canada"];
const QUICK_FAV_CHIPS = [
  "US–India Policy & Business",
  "Cricket",
  "Personal Finance & Macro",
  "Space & Science",
  "History & Essays",
  "Longevity & Health",
];

export type QuickPersonalizeTab = "ai_prompt" | "resume" | "describe";

interface QuickPersonalizeSheetProps {
  open: boolean;
  onClose: () => void;
  catalog: SourcesCatalog | null;
  currentBlueprint?: Blueprint | null;
  isPersonalized: boolean;
  apiKey?: string;
  busy: boolean;
  onParsePdf: (file: File) => Promise<Blueprint | null>;
  onParseAiContext: (rawText: string) => Promise<Blueprint | null>;
  onApplyBlueprint: (bp: Blueprint) => Promise<void>;
  onSaveApiKey?: (key: string, verifiedModel?: string) => Promise<void>;
  onForgetMe?: () => Promise<void>;
}

const EDUCATION_OPTIONS: Array<{ value: EducationLevel; label: string; depth: number }> = [
  { value: "phd", label: "PhD / Doctorate", depth: 85 },
  { value: "ms", label: "Master's (MS / MEng)", depth: 65 },
  { value: "mba", label: "MBA", depth: 50 },
  { value: "md", label: "MD / Clinical", depth: 75 },
  { value: "jd", label: "JD / Law", depth: 60 },
  { value: "bs", label: "Bachelor's (BS / BA)", depth: 40 },
  { value: "student", label: "Student", depth: 45 },
  { value: "other", label: "Self-taught / Other", depth: 35 },
];

const TAB_ITEMS: Array<{ id: QuickPersonalizeTab; label: string; badge: string }> = [
  { id: "ai_prompt", label: "1. AI Prompt", badge: "Fastest" },
  { id: "resume", label: "2. Resume PDF", badge: "Local" },
  { id: "describe", label: "3. Describe", badge: "20 sec" },
];

export const QuickPersonalizeSheet: React.FC<QuickPersonalizeSheetProps> = ({
  open,
  onClose,
  catalog,
  currentBlueprint,
  isPersonalized,
  apiKey,
  busy,
  onParsePdf,
  onParseAiContext,
  onApplyBlueprint,
  onSaveApiKey,
  onForgetMe,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [activeTab, setActiveTab] = useState<QuickPersonalizeTab>("ai_prompt");
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [aiReplyText, setAiReplyText] = useState("");
  const [parseBusy, setParseBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);
  const [draftBp, setDraftBp] = useState<Blueprint | null>(null);
  const [showKeyBox, setShowKeyBox] = useState(false);
  const [keyDraft, setKeyDraft] = useState(apiKey || "");
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyRes, setKeyRes] = useState<ApiKeyTestResult | null>(null);
  const [customFav, setCustomFav] = useState("");

  useEffect(() => {
    setKeyDraft(apiKey || "");
  }, [apiKey]);

  const handleSaveSheetKey = async () => {
    if (!onSaveApiKey || !keyDraft.trim()) return;
    setKeyBusy(true);
    setKeyRes(null);
    try {
      const res = await testAiApiKey(keyDraft.trim());
      setKeyRes(res);
      await onSaveApiKey(keyDraft.trim(), res.ok ? res.model : undefined);
      if (res.ok) setShowKeyBox(false);
    } finally {
      setKeyBusy(false);
    }
  };

  const toggleDraftFavorite = (fav: string) => {
    const clean = fav.trim().slice(0, 60);
    if (!clean) return;
    setDraftBp((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      const cur = next.profile.personal_favorites || [];
      const exists = cur.some((x) => x.toLowerCase() === clean.toLowerCase());
      next.profile.personal_favorites = exists
        ? cur.filter((x) => x.toLowerCase() !== clean.toLowerCase())
        : [...cur, clean].slice(0, 10);
      return next;
    });
  };

  // Tab 3: Describe Yourself structured fields
  const [descName, setDescName] = useState("");
  const [descTitle, setDescTitle] = useState("");
  const [descCompany, setDescCompany] = useState("");
  const [descEducation, setDescEducation] = useState<EducationLevel>("ms");
  const [descCities, setDescCities] = useState("");
  const [descExtras, setDescExtras] = useState("");

  // Sync native <dialog> modal open/close state
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      setLocalError(null);
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Safari fallback for light-dismiss (`closedby="any"`)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = "";
      onClose();
    };
    dialog.addEventListener("close", handleClose);

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
      };
      dialog.addEventListener("pointerdown", onPointerDown);
      dialog.addEventListener("pointerup", onPointerUp);
      return () => {
        dialog.removeEventListener("close", handleClose);
        dialog.removeEventListener("pointerdown", onPointerDown);
        dialog.removeEventListener("pointerup", onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
    };
  }, [onClose]);

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(AI_CONTEXT_PROMPT);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 2600);
    } catch {
      setLocalError("Could not access clipboard automatically — select and copy the prompt below.");
    }
  };

  const handleParseAiReply = async () => {
    if (!aiReplyText.trim()) {
      setLocalError("Paste the reply from ChatGPT, Claude, or Gemini first.");
      return;
    }
    setParseBusy(true);
    setLocalError(null);
    setPdfNotice(null);
    try {
      const built = await onParseAiContext(aiReplyText);
      if (!built) {
        setLocalError("Could not read that reply. Paste the JSON or text summary from your AI.");
        return;
      }
      setDraftBp(built);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not parse AI reply.");
    } finally {
      setParseBusy(false);
    }
  };

  const handlePdfChange = async (file: File | null) => {
    if (!file) return;
    setParseBusy(true);
    setLocalError(null);
    setPdfNotice(null);
    try {
      const built = await onParsePdf(file);
      if (!built) {
        setLocalError("Could not extract text from that PDF. Try Tab 1 (AI Prompt) or Tab 3.");
        return;
      }
      setDraftBp(built);
      setPdfNotice(
        `"${file.name}" was parsed locally in your browser and immediately discarded — only the editable chips below are kept.`
      );
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not read PDF file.");
    } finally {
      setParseBusy(false);
    }
  };

  const handleBuildFromDescribe = async (e: React.FormEvent) => {
    e.preventDefault();
    const role = descTitle.trim();
    const company = descCompany.trim();
    const citiesRaw = descCities.trim();
    const extras = descExtras.trim();

    if (!role && !company && !citiesRaw && !extras) {
      setLocalError("Add at least your job title, company/project, or a city to personalize your paper.");
      return;
    }

    setParseBusy(true);
    setLocalError(null);
    try {
      const eduMeta =
        EDUCATION_OPTIONS.find((opt) => opt.value === descEducation) || EDUCATION_OPTIONS[1];
      const syntheticBio = [
        descName.trim() ? `Name: ${descName.trim()}.` : "",
        role ? `Role: ${role}.` : "",
        company ? `Currently working at / on: ${company}.` : "",
        `Highest level of study: ${eduMeta.label}.`,
        citiesRaw ? `Cities to focus on: ${citiesRaw}.` : "",
        extras ? `Interests & feeds: ${extras}.` : "",
      ]
        .filter(Boolean)
        .join(" ");

      const { blueprint: built } = await buildBlueprintFromResumeOrBio(syntheticBio, {
        catalog,
        readerName: descName.trim() || undefined,
      });

      const parsedCities = citiesRaw
        .split(/[;\n,]+(?![^(]*\))/)
        .map((c) => c.trim())
        .filter((c) => c.length >= 2)
        .slice(0, 3);

      const nextBp: Blueprint = {
        ...built,
        profile: {
          ...built.profile,
          name: descName.trim() || built.profile.name || "You",
          role: role || built.profile.role,
          current_employer: company || built.profile.current_employer,
          education_level: descEducation,
          research_depth: eduMeta.depth,
          cities:
            parsedCities.length > 0
              ? parsedCities.map((name, idx) => {
                  const existing = built.profile.cities.find(
                    (c) => c.name.toLowerCase() === name.toLowerCase()
                  );
                  return {
                    name,
                    lat: existing?.lat ?? 37.7749,
                    lon: existing?.lon ?? -122.4194,
                    expires_at: null,
                    role: idx === 0 ? "current" : "roots",
                  };
                })
              : built.profile.cities,
        },
      };

      await onApplyBlueprint(nextBp);
      setDraftBp(null);
      onClose();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not build your edition.");
    } finally {
      setParseBusy(false);
    }
  };

  const handleConfirmDraft = async () => {
    if (!draftBp) return;
    await onApplyBlueprint(draftBp);
    setDraftBp(null);
    onClose();
  };

  const handleRemoveTopicChip = (topic: string) => {
    if (!draftBp) return;
    setDraftBp({
      ...draftBp,
      editorial: {
        ...draftBp.editorial,
        boost_entities: draftBp.editorial.boost_entities.filter((t) => t !== topic),
      },
    });
  };

  const handleRemoveCityChip = (cityName: string) => {
    if (!draftBp) return;
    setDraftBp({
      ...draftBp,
      profile: {
        ...draftBp.profile,
        cities: draftBp.profile.cities.filter((c) => c.name !== cityName),
      },
    });
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      setActiveTab(TAB_ITEMS[(idx + 1) % TAB_ITEMS.length].id);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      setActiveTab(TAB_ITEMS[(idx - 1 + TAB_ITEMS.length) % TAB_ITEMS.length].id);
    }
  };

  const activeReceiptBp = draftBp || (isPersonalized ? currentBlueprint || null : null);

  return (
    <dialog
      ref={dialogRef}
      className="quick-sheet-dialog"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="quick-sheet-inner">
        <header className="quick-sheet-header">
          <div>
            <div className="kicker" style={{ marginBottom: 2 }}>
              Tell Your Editor · 30 Seconds
            </div>
            <h1 id={titleId} className="quick-sheet-title">
              Make Today&apos;s Paper Yours
            </h1>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Close personalization sheet"
            onClick={() => dialogRef.current?.close()}
          >
            ✕
          </button>
        </header>

        <p className="quick-sheet-sub">
          No account, no email, no API key required. Lend a signal, watch the front page reshuffle,
          and erase it in one tap anytime.
        </p>

        {/* Accessible 3-Tab Switcher (AI Prompt -> Resume -> Describe Yourself) */}
        <div
          className="quick-sheet-tablist"
          role="tablist"
          aria-label="Ways to personalize your newspaper"
        >
          {TAB_ITEMS.map((tab, idx) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`qtab-${tab.id}`}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className="quick-sheet-tab"
                onClick={() => {
                  setActiveTab(tab.id);
                  setLocalError(null);
                }}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                <span>{tab.label}</span>
                <span className="quick-sheet-tab-badge">{tab.badge}</span>
              </button>
            );
          })}
        </div>

        {localError && (
          <div className="status-banner" style={{ margin: "10px 0 0 0" }}>
            {localError}
          </div>
        )}

        {/* TAB 1: COPY-PASTE AI PROMPT (FIRST PREFERENCE) */}
        <div
          role="tabpanel"
          aria-labelledby="qtab-ai_prompt"
          hidden={activeTab !== "ai_prompt"}
        >
          <div className="quick-sheet-panel">
            <p className="quick-sheet-hint">
              Your AI chatbot already knows what you follow. Copy this privacy-safe prompt into{" "}
              <strong>ChatGPT, Claude, or Gemini</strong>, review what it writes, and paste it back:
            </p>
            <div className="quick-sheet-copy-row">
              <button
                type="button"
                className="btn btn-dark"
                onClick={handleCopyPrompt}
              >
                {copiedPrompt ? "✓ Prompt Copied!" : "📋 Copy Privacy-Safe Prompt"}
              </button>
              <span className="quick-sheet-micro">
                Excludes email, phone, address &amp; confidential work
              </span>
            </div>

            <label className="quick-sheet-label" htmlFor="qsheet-ai-reply">
              Paste your AI&apos;s reply here:
            </label>
            <textarea
              id="qsheet-ai-reply"
              className="text-input quick-sheet-textarea"
              rows={5}
              placeholder='Paste the JSON or summary your AI returned (e.g. { "name": "...", "role": "...", "cities": [...] })'
              value={aiReplyText}
              onChange={(e) => setAiReplyText(e.target.value)}
            />
            <div className="quick-sheet-actions">
              <button
                type="button"
                className="btn btn-dark"
                disabled={parseBusy || busy || !aiReplyText.trim()}
                onClick={handleParseAiReply}
              >
                {parseBusy ? "Reading reply…" : "Review My Chips →"}
              </button>
            </div>
          </div>
        </div>

        {onSaveApiKey && (
          <div
            style={{
              margin: "0 0 12px 0",
              padding: "8px 10px",
              border: "1px solid var(--border-subtle, #d6d3cb)",
              borderRadius: 6,
              background: apiKey ? "rgba(22, 163, 74, 0.06)" : "rgba(0,0,0,0.02)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontSize: "0.8rem", fontWeight: 600 }}>
                {apiKey
                  ? "🔑 AI Editor Key Active (Live AI weaving enabled)"
                  : "🔑 Paste free Gemini / Groq API Key for live AI weaving"}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowKeyBox((v) => !v)}
              >
                {showKeyBox ? "Hide" : apiKey ? "Change Key" : "Paste Key"}
              </button>
            </div>
            {showKeyBox && (
              <div style={{ marginTop: 8 }}>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <input
                    type="password"
                    className="text-input"
                    style={{ flex: 1, minWidth: 180 }}
                    placeholder="Gemini (AIza…), Groq (gsk_…), or OpenRouter (sk-or-…)"
                    value={keyDraft}
                    onChange={(e) => {
                      setKeyDraft(e.target.value);
                      setKeyRes(null);
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-dark"
                    disabled={keyBusy || !keyDraft.trim()}
                    onClick={() => void handleSaveSheetKey()}
                  >
                    {keyBusy ? "Testing…" : "Save Key"}
                  </button>
                </div>
                {keyRes && (
                  <div
                    className={`key-test-pill ${keyRes.ok ? "is-ok" : "is-err"}`}
                    style={{ marginTop: 6 }}
                  >
                    {keyRes.ok ? "✓ " : "✕ "}
                    {keyRes.message}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: RESUME / LINKEDIN PDF (SECOND PREFERENCE) */}
        <div
          role="tabpanel"
          aria-labelledby="qtab-resume"
          hidden={activeTab !== "resume"}
        >
          <div className="quick-sheet-panel">
            <p className="quick-sheet-hint">
              Drop a Resume or LinkedIn Profile PDF. It is parsed{" "}
              <strong>100% locally in your browser</strong> into editable interest chips and the
              file is immediately discarded.
            </p>
            <label className="quick-sheet-dropzone">
              <input
                type="file"
                accept=".pdf,application/pdf"
                disabled={parseBusy || busy}
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  void handlePdfChange(file);
                  e.target.value = "";
                }}
              />
              <span className="quick-sheet-drop-title">
                {parseBusy ? "Extracting career & topic signals locally…" : "📄 Tap to choose Resume or LinkedIn PDF"}
              </span>
              <span className="quick-sheet-micro">
                Stays on this device · File never leaves your browser
              </span>
            </label>
            {pdfNotice && <div className="quick-sheet-receipt-note">{pdfNotice}</div>}
          </div>
        </div>

        {/* TAB 3: DESCRIBE YOURSELF (THIRD PREFERENCE) */}
        <div
          role="tabpanel"
          aria-labelledby="qtab-describe"
          hidden={activeTab !== "describe"}
        >
          <form className="quick-sheet-panel" onSubmit={handleBuildFromDescribe}>
            <div className="quick-sheet-grid">
              <div>
                <label className="quick-sheet-label" htmlFor="qsheet-title">
                  Job title / role
                </label>
                <input
                  id="qsheet-title"
                  type="text"
                  className="text-input"
                  placeholder="e.g., Process Engineer, Fintech PM"
                  value={descTitle}
                  onChange={(e) => setDescTitle(e.target.value)}
                />
              </div>
              <div>
                <label className="quick-sheet-label" htmlFor="qsheet-company">
                  Company or what you&apos;re working on
                </label>
                <input
                  id="qsheet-company"
                  type="text"
                  className="text-input"
                  placeholder="e.g., Etch R&D, climate storage startup"
                  value={descCompany}
                  onChange={(e) => setDescCompany(e.target.value)}
                />
              </div>
              <div>
                <label className="quick-sheet-label" htmlFor="qsheet-edu">
                  Highest level of study
                </label>
                <select
                  id="qsheet-edu"
                  className="select-input"
                  value={descEducation}
                  onChange={(e) => setDescEducation(e.target.value as EducationLevel)}
                >
                  {EDUCATION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="quick-sheet-label" htmlFor="qsheet-cities">
                  Cities to focus on
                </label>
                <input
                  id="qsheet-cities"
                  type="text"
                  className="text-input"
                  placeholder="e.g., San Jose, CA; Bengaluru"
                  value={descCities}
                  onChange={(e) => setDescCities(e.target.value)}
                />
              </div>
            </div>

            <div className="quick-sheet-grid" style={{ marginTop: 10 }}>
              <div>
                <label className="quick-sheet-label" htmlFor="qsheet-name">
                  First name (for your masthead, optional)
                </label>
                <input
                  id="qsheet-name"
                  type="text"
                  className="text-input"
                  placeholder="e.g., Alex (or leave blank)"
                  value={descName}
                  onChange={(e) => setDescName(e.target.value)}
                />
              </div>
              <div>
                <label className="quick-sheet-label" htmlFor="qsheet-extras">
                  Topics, YouTube/Reddit, or one sentence (optional)
                </label>
                <input
                  id="qsheet-extras"
                  type="text"
                  className="text-input"
                  placeholder="e.g., chips, cricket, housing, Dwarkesh"
                  value={descExtras}
                  onChange={(e) => setDescExtras(e.target.value)}
                />
              </div>
            </div>

            <div className="quick-sheet-actions">
              <button
                type="submit"
                className="btn btn-dark"
                disabled={parseBusy || busy}
              >
                {parseBusy || busy ? "Editing your paper…" : "Print My Personal Edition →"}
              </button>
            </div>
          </form>
        </div>

        {/* DRAFT REVIEW / "WHAT WE KEPT" RECEIPT */}
        {activeReceiptBp && (
          <section className="quick-sheet-receipt" aria-label="What we kept locally">
            <div className="quick-sheet-receipt-head">
              <span className="kicker" style={{ margin: 0 }}>
                {draftBp ? "Preview · What We Extracted (Tap any chip to remove)" : "What We Kept Locally"}
              </span>
              {!draftBp && onForgetMe && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    await onForgetMe();
                    onClose();
                  }}
                >
                  Forget me
                </button>
              )}
            </div>
            <div className="quick-sheet-chips">
              {activeReceiptBp.profile.name && (
                <span className="badge">Reader: {activeReceiptBp.profile.name}</span>
              )}
              {activeReceiptBp.profile.role && (
                <span className="badge">{activeReceiptBp.profile.role}</span>
              )}
              {activeReceiptBp.profile.current_employer && (
                <span className="badge">{activeReceiptBp.profile.current_employer}</span>
              )}
              {activeReceiptBp.profile.education_level && (
                <span className="badge">Study: {activeReceiptBp.profile.education_level.toUpperCase()}</span>
              )}
              {activeReceiptBp.profile.undergrad_field && (
                <span className="badge">🎓 {activeReceiptBp.profile.undergrad_field}</span>
              )}
              {activeReceiptBp.profile.roots_country && (
                <span className="badge">🌏 {activeReceiptBp.profile.roots_country}</span>
              )}
              {(activeReceiptBp.profile.personal_favorites || []).slice(0, 4).map((fav) => (
                <span key={fav} className="badge">
                  ★ {fav}
                </span>
              ))}
              {activeReceiptBp.profile.cities.map((c) => (
                <span key={c.name} className="badge">
                  📍 {c.name}
                  {draftBp && (
                    <button
                      type="button"
                      className="chip-remove-btn"
                      aria-label={`Remove city ${c.name}`}
                      onClick={() => handleRemoveCityChip(c.name)}
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
              {activeReceiptBp.editorial.boost_entities.slice(0, 8).map((t) => (
                <span key={t} className="badge">
                  {t}
                  {draftBp && (
                    <button
                      type="button"
                      className="chip-remove-btn"
                      aria-label={`Remove topic ${t}`}
                      onClick={() => handleRemoveTopicChip(t)}
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
            {draftBp && (() => {
              const gaps = evaluateContextGaps(draftBp);
              const pct = Math.round((gaps.score / gaps.total) * 100);
              const tierInfo =
                gaps.score >= 5
                  ? {
                      level: "Level 3 · Personal Broadsheet ✨",
                      hint: "All threads woven — Edition #1 will read like a 24-hour story from your exact perspective.",
                      barColor: "#15803d",
                    }
                  : gaps.score >= 3
                    ? {
                        level: "Level 2 · Sharp Desk Brief",
                        hint: "Unlock the missing threads below (+17% each) so Page 1 connects your whole world.",
                        barColor: "#b45309",
                      }
                    : {
                        level: "Level 1 · Generic Trade Wire",
                        hint: "Sparse context — tap 2–3 quick unlocks below so your first edition hooks you!",
                        barColor: "#b91c1c",
                      };

              const threadBadges: Array<{ label: string; unlocked: boolean }> = [
                { label: "Craft", unlocked: !gaps.missingEmployer },
                { label: "Undergrad Bridge", unlocked: !gaps.missingUndergrad },
                { label: "Research Depth", unlocked: !gaps.missingResearchCalibration },
                { label: "Two-World Geo", unlocked: !gaps.missingDualGeo },
                { label: "Policy/Biz Lens", unlocked: !gaps.missingMacroLean },
                { label: "Favorites", unlocked: !gaps.missingPersonalFavorites },
              ];

              const needsFollowUp =
                gaps.missingUndergrad || gaps.missingDualGeo || gaps.missingPersonalFavorites;
              return (
                <>
                  <div
                    style={{
                      marginTop: 12,
                      padding: "12px 14px",
                      border: `1.5px solid ${gaps.score >= 5 ? "#15803d" : "var(--border-subtle, #bdb8ae)"}`,
                      borderRadius: 8,
                      background:
                        gaps.score >= 5 ? "rgba(21, 128, 61, 0.05)" : "rgba(0, 0, 0, 0.015)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "baseline",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <span className="kicker" style={{ margin: 0 }}>
                        {tierInfo.level}
                      </span>
                      <strong style={{ fontSize: "0.86rem", color: tierInfo.barColor }}>
                        {pct}% Richness ({gaps.score}/{gaps.total} threads)
                      </strong>
                    </div>

                    {/* Animated Richness Progress Bar */}
                    <div
                      aria-label={`Edition richness ${pct}%`}
                      style={{
                        height: 8,
                        width: "100%",
                        background: "rgba(0,0,0,0.08)",
                        borderRadius: 999,
                        overflow: "hidden",
                        margin: "8px 0 8px 0",
                      }}
                    >
                      <div
                        style={{
                          height: "100%",
                          width: `${Math.max(10, pct)}%`,
                          background: tierInfo.barColor,
                          borderRadius: 999,
                          transition: "width 280ms ease, background 280ms ease",
                        }}
                      />
                    </div>

                    <p style={{ margin: "0 0 8px 0", fontSize: "0.79rem", opacity: 0.85 }}>
                      {tierInfo.hint}
                    </p>

                    {/* 6 Unlockable Thread Badges */}
                    <div className="quick-sheet-chips" style={{ marginBottom: needsFollowUp ? 10 : 0 }}>
                      {threadBadges.map((tb) => (
                        <span
                          key={tb.label}
                          className="badge"
                          style={{
                            opacity: tb.unlocked ? 1 : 0.58,
                            borderStyle: tb.unlocked ? "solid" : "dashed",
                            fontWeight: tb.unlocked ? 700 : 500,
                          }}
                        >
                          {tb.unlocked ? "★ " : "○ "}
                          {tb.label}
                        </span>
                      ))}
                    </div>

                    {needsFollowUp && (
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 10,
                          paddingTop: 8,
                          borderTop: "1px dashed var(--border-subtle, #ccc7bd)",
                        }}
                      >
                        {gaps.missingUndergrad && (
                          <div>
                            <label className="quick-sheet-label">
                              🎯 Unlock +17% · What was your undergrad / foundational field?
                            </label>
                            <div className="quick-sheet-chips" style={{ margin: "4px 0 6px 0" }}>
                              {[
                                "Chemical Engineering",
                                "Computer Science",
                                "Physics",
                                "Electrical Eng",
                                "Economics",
                                "Bioengineering",
                              ].map((deg) => (
                                <button
                                  key={deg}
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() =>
                                    setDraftBp((prev) => {
                                      if (!prev) return prev;
                                      const next = structuredClone(prev);
                                      next.profile.undergrad_field = deg;
                                      return next;
                                    })
                                  }
                                >
                                  + {deg}
                                </button>
                              ))}
                            </div>
                            <input
                              type="text"
                              className="text-input"
                              placeholder="Or type your undergrad major…"
                              value={draftBp.profile.undergrad_field || ""}
                              onChange={(e) =>
                                setDraftBp((prev) => {
                                  if (!prev) return prev;
                                  const next = structuredClone(prev);
                                  const v = e.target.value.slice(0, 80);
                                  if (v.trim()) next.profile.undergrad_field = v;
                                  else delete next.profile.undergrad_field;
                                  return next;
                                })
                              }
                            />
                          </div>
                        )}
                        {gaps.missingDualGeo && (
                          <div>
                            <label className="quick-sheet-label">
                              🎯 Unlock +17% · Second country/region whose politics &amp; business you follow?
                            </label>
                            <div className="quick-sheet-chips" style={{ marginTop: 4 }}>
                              {QUICK_ROOTS_CHIPS.map((reg) => {
                                const active =
                                  (draftBp.profile.roots_country || "").toLowerCase() ===
                                  reg.toLowerCase();
                                return (
                                  <button
                                    key={reg}
                                    type="button"
                                    className={`btn btn-sm ${active ? "btn-dark" : ""}`}
                                    onClick={() =>
                                      setDraftBp((prev) => {
                                        if (!prev) return prev;
                                        const next = structuredClone(prev);
                                        next.profile.roots_country = active ? undefined : reg;
                                        return next;
                                      })
                                    }
                                  >
                                    🌏 {reg}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                        {gaps.missingPersonalFavorites && (
                          <div>
                            <label className="quick-sheet-label">
                              🎯 Unlock +17% · Pick 2–3 personal favorites outside work
                            </label>
                            <div className="quick-sheet-chips" style={{ marginTop: 4 }}>
                              {QUICK_FAV_CHIPS.map((fav) => {
                                const active = (draftBp.profile.personal_favorites || []).some(
                                  (x) => x.toLowerCase() === fav.toLowerCase()
                                );
                                return (
                                  <button
                                    key={fav}
                                    type="button"
                                    className={`btn btn-sm ${active ? "btn-dark" : ""}`}
                                    onClick={() => toggleDraftFavorite(fav)}
                                  >
                                    {active ? "★ " : "+ "}
                                    {fav}
                                  </button>
                                );
                              })}
                            </div>
                            <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                              <input
                                type="text"
                                className="text-input"
                                placeholder="Or type any favorite (e.g., Marathi news, F1, coffee)…"
                                value={customFav}
                                onChange={(e) => setCustomFav(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    toggleDraftFavorite(customFav);
                                    setCustomFav("");
                                  }
                                }}
                              />
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  toggleDraftFavorite(customFav);
                                  setCustomFav("");
                                }}
                              >
                                Unlock
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="quick-sheet-actions" style={{ marginTop: 12 }}>
                    <button
                      type="button"
                      className="btn btn-dark"
                      disabled={busy}
                      onClick={() => {
                        if (!hasEffectiveAiAccess(apiKey)) {
                          setShowKeyBox(true);
                          setLocalError(
                            "Paste a free Gemini (AIza…) or Groq (gsk_…) API key above (30 sec, no credit card) — we only print AI-edited broadsheets, never raw RSS."
                          );
                          return;
                        }
                        void handleConfirmDraft();
                      }}
                    >
                      {busy
                        ? "Typesetting your AI edition…"
                        : hasEffectiveAiAccess(apiKey)
                          ? `Print My ${pct}% AI-Edited Paper →`
                          : "🔑 Paste Free AI Key Above to Print →"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setDraftBp(null)}
                    >
                      Clear
                    </button>
                  </div>
                </>
              );
            })()}
          </section>
        )}
      </div>
    </dialog>
  );
};
