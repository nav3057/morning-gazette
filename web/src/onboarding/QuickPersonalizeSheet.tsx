import React, { useEffect, useId, useRef, useState } from "react";
import {
  type Blueprint,
  type EducationLevel,
  type SourcesCatalog,
} from "../schema/blueprint";
import { AI_CONTEXT_PROMPT } from "./aiContextPrompt";
import { buildBlueprintFromResumeOrBio } from "./resumePdf";

export type QuickPersonalizeTab = "ai_prompt" | "resume" | "describe";

interface QuickPersonalizeSheetProps {
  open: boolean;
  onClose: () => void;
  catalog: SourcesCatalog | null;
  currentBlueprint?: Blueprint | null;
  isPersonalized: boolean;
  busy: boolean;
  onParsePdf: (file: File) => Promise<Blueprint | null>;
  onParseAiContext: (rawText: string) => Promise<Blueprint | null>;
  onApplyBlueprint: (bp: Blueprint) => Promise<void>;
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
  { id: "resume", label: "2. Resume PDF", badge: "Local only" },
  { id: "describe", label: "3. Describe Yourself", badge: "20 sec" },
];

export const QuickPersonalizeSheet: React.FC<QuickPersonalizeSheetProps> = ({
  open,
  onClose,
  catalog,
  currentBlueprint,
  isPersonalized,
  busy,
  onParsePdf,
  onParseAiContext,
  onApplyBlueprint,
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
            {draftBp && (
              <div className="quick-sheet-actions" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn btn-dark"
                  disabled={busy}
                  onClick={() => void handleConfirmDraft()}
                >
                  {busy ? "Printing your edition…" : "Looks Good — Print My Paper →"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setDraftBp(null)}
                >
                  Clear
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </dialog>
  );
};
