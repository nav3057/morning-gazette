import React, { useState } from "react";
import type { Blueprint } from "../schema/blueprint";
import type { FusedSignalSummary } from "../onboarding/dossierFusion";
import { buildResumeFollowUpAiPrompt } from "../onboarding/aiContextPrompt";

interface DossierIntakeCardProps {
  draft: Blueprint;
  busy: boolean;
  signalSummary?: FusedSignalSummary;
  onUpdateProfile: (patch: Partial<Blueprint["profile"]>) => void;
  onImportPdf: (file: File, readerName?: string) => Promise<void>;
  onImportHistoryFile?: (file: File) => Promise<void>;
  onAnalyzePastedHistory?: (rawText: string) => void;
  onAutoFillStudioFromBio: (bio: string, readerName?: string) => Promise<void>;
  onBuildFromBio: (bio: string, readerName?: string) => Promise<void>;
  onAddAlmaMater: (raw: string) => void;
  onAddPastInstitution: (raw: string) => void;
  onCopyToClipboard: (text: string, label: string) => Promise<void>;
  onShowToast: (msg: string) => void;
}

export const DossierIntakeCard: React.FC<DossierIntakeCardProps> = ({
  draft,
  busy,
  signalSummary,
  onUpdateProfile,
  onImportPdf,
  onImportHistoryFile,
  onAnalyzePastedHistory,
  onAutoFillStudioFromBio,
  onBuildFromBio,
  onAddAlmaMater,
  onAddPastInstitution,
  onCopyToClipboard,
  onShowToast,
}) => {
  const [bioInput, setBioInput] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [histDragActive, setHistDragActive] = useState(false);
  const [historyGuideTab, setHistoryGuideTab] = useState<
    null | "extension" | "bookmarks" | "takeout"
  >(null);
  const [showLinkedInGuide, setShowLinkedInGuide] = useState(false);
  const [pastedHistoryInput, setPastedHistoryInput] = useState("");
  const [almaInput, setAlmaInput] = useState("");
  const [instInput, setInstInput] = useState("");

  const submitAlma = () => {
    if (!almaInput.trim()) return;
    onAddAlmaMater(almaInput);
    setAlmaInput("");
  };

  const submitInst = () => {
    if (!instInput.trim()) return;
    onAddPastInstitution(instInput);
    setInstInput("");
  };

  return (
    <section className="paper-box magic-autofill-box">
      <div className="step-intro" style={{ marginBottom: 12 }}>
        <div>
          <p className="kicker">Step 1 · Drop Everything You Have · 100% Private In-Browser</p>
          <h2 className="headline" style={{ marginBottom: 4 }}>
            Drop Your Resume, History, or 1-Sentence Bio
          </h2>
          <p className="muted-meta" style={{ margin: 0, fontSize: "0.9rem" }}>
            We <strong>combine</strong> Resume + Reading History + Education + Locations into one rich
            profile — nothing overwrites. Minimum clicks to your daily broadsheet.
          </p>
        </div>
        <div className="name-inline-box">
          <label className="field-label" htmlFor="quick-reader-name">
            Your First Name (Optional)
          </label>
          <input
            id="quick-reader-name"
            className="input-text"
            maxLength={60}
            placeholder="e.g., Alex"
            value={draft.profile.name === "Reader" ? "" : draft.profile.name}
            onChange={(e) => onUpdateProfile({ name: e.target.value || "Reader" })}
          />
        </div>
      </div>

      {/* Live Cumulative Signals Fused Bar */}
      <div className="fused-signals-bar" aria-label="Combined personalization signals">
        <span className={`signal-pill ${signalSummary?.hasResume ? "is-fused" : ""}`}>
          {signalSummary?.hasResume
            ? `✓ Resume PDF (${signalSummary.resumeLabel || "Loaded"})`
            : "○ Resume / LinkedIn PDF"}
        </span>
        <span className={`signal-pill ${signalSummary?.hasHistory ? "is-fused" : ""}`}>
          {signalSummary?.hasHistory
            ? `✓ History (${signalSummary.historyLabel || "Merged"})`
            : "○ Reading History"}
        </span>
        <span className={`signal-pill ${signalSummary?.hasBio ? "is-fused" : ""}`}>
          {signalSummary?.hasBio ? "✓ Bio Merged" : "○ 1-Sentence Bio"}
        </span>
        {draft.profile.education_level && draft.profile.education_level !== "other" && (
          <span className="signal-pill is-fused">
            🎓 {draft.profile.education_level.toUpperCase()} · {draft.profile.research_depth ?? 40}% Research
          </span>
        )}
        {draft.profile.roots_country && (
          <span className="signal-pill is-fused">
            🌏 Roots: {draft.profile.roots_country}
          </span>
        )}
      </div>

      <div className="magic-grid-3">
        <div
          className={`dropzone-compact ${dragActive ? "dropzone-hot" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const f = e.dataTransfer.files?.[0];
            if (f) onImportPdf(f, draft.profile.name);
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            📄 Drop Resume / LinkedIn PDF
          </div>
          <div className="muted-meta" style={{ marginBottom: 10 }}>
            Extracts degree level (PhD/MS/MBA), orgs, alma mater, roots &amp; supply chain locally.
          </div>
          <label className="btn btn-sm btn-dark" style={{ cursor: "pointer" }}>
            Choose PDF
            <input
              type="file"
              accept="application/pdf,.pdf"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onImportPdf(f, draft.profile.name);
                e.target.value = "";
              }}
              style={{ display: "none" }}
            />
          </label>
          <button
            type="button"
            className="guide-text-link"
            onClick={() => setShowLinkedInGuide((v) => !v)}
          >
            {showLinkedInGuide
              ? "▴ Hide LinkedIn PDF guide"
              : "▾ No resume? Save LinkedIn PDF in 2 clicks"}
          </button>
        </div>

        <div
          className={`dropzone-compact ${histDragActive ? "dropzone-hot" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setHistDragActive(true);
          }}
          onDragLeave={() => setHistDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setHistDragActive(false);
            const f = e.dataTransfer.files?.[0];
            if (f && onImportHistoryFile) onImportHistoryFile(f);
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            📚 Import History / Bookmarks
          </div>
          <div className="muted-meta" style={{ marginBottom: 10 }}>
            Extracts topics, locations, alma mater &amp; orgs locally. Raw URLs discarded.
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
            <label className="btn btn-sm btn-dark" style={{ cursor: "pointer" }}>
              Choose History File
              <input
                type="file"
                accept=".html,.htm,.json,.opml,.xml,.csv,.txt"
                disabled={busy || !onImportHistoryFile}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f && onImportHistoryFile) onImportHistoryFile(f);
                  e.target.value = "";
                }}
                style={{ display: "none" }}
              />
            </label>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                setHistoryGuideTab((cur) => (cur === "extension" ? null : "extension"))
              }
            >
              ⚡ Chrome Auto-Sync
            </button>
          </div>
          <button
            type="button"
            className="guide-text-link"
            onClick={() =>
              setHistoryGuideTab((cur) => (cur === "bookmarks" ? null : "bookmarks"))
            }
          >
            {historyGuideTab
              ? "▴ Hide step-by-step instructions"
              : "▾ How to export or paste links (15 sec)"}
          </button>
        </div>

        <div className="bio-compact">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
            <label
              htmlFor="wizard-bio-input"
              style={{ fontWeight: 700 }}
            >
              ✨ Layer Context from ChatGPT / Claude / Gemini (or 1-sentence bio)
            </label>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                onCopyToClipboard(
                  buildResumeFollowUpAiPrompt(draft),
                  "Resume-aware AI follow-up prompt"
                )
              }
            >
              Copy Tailored AI Prompt
            </button>
          </div>
          <textarea
            id="wizard-bio-input"
            rows={3}
            className="textarea-text"
            placeholder="Paste your ChatGPT/Claude/Gemini JSON reply (or write a quick bio) to merge on top of your resume…"
            value={bioInput}
            onChange={(e) => setBioInput(e.target.value)}
          />
          <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-sm btn-dark"
              disabled={busy || !bioInput.trim()}
              onClick={() => onAutoFillStudioFromBio(bioInput.trim(), draft.profile.name)}
            >
              {busy ? "Merging…" : "Merge Context into Paper →"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || !bioInput.trim()}
              onClick={() => onBuildFromBio(bioInput.trim(), draft.profile.name)}
            >
              Merge &amp; Rebuild
            </button>
          </div>
        </div>
      </div>

      {/* 2-Click LinkedIn PDF Mini-Guide */}
      {showLinkedInGuide && (
        <div className="history-guide-panel anim-slide-down">
          <div className="guide-steps-grid">
            <div className="guide-step-card">
              <span className="guide-step-num">1</span>
              <div>
                <strong>Open Your LinkedIn Profile</strong>
                <div className="muted-meta">
                  Go to{" "}
                  <a
                    href="https://www.linkedin.com/in/me/"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    linkedin.com/in/me ↗
                  </a>
                </div>
              </div>
            </div>
            <div className="guide-step-card">
              <span className="guide-step-num">2</span>
              <div>
                <strong>Click &ldquo;Resources&rdquo; (or &ldquo;More&rdquo;)</strong>
                <div className="muted-meta">
                  Right under your headline, choose <strong>Save to PDF</strong>.
                </div>
              </div>
            </div>
            <div className="guide-step-card">
              <span className="guide-step-num">3</span>
              <div>
                <strong>Drop That PDF Above</strong>
                <div className="muted-meta">
                  Parsed 100% locally in your browser — extracts degrees, employers, alma mater, roots &amp; ecosystem!
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Guided Zero-Friction History Import & Chrome Extension Drawer */}
      {historyGuideTab && (
        <div className="history-guide-panel anim-slide-down">
          <div className="history-guide-tabs" role="tablist" aria-label="History import methods">
            <button
              type="button"
              role="tab"
              aria-selected={historyGuideTab === "extension"}
              className={`cat-pill ${historyGuideTab === "extension" ? "cat-pill-active" : ""}`}
              onClick={() => setHistoryGuideTab("extension")}
            >
              ⚡ 1-Click Chrome Extension
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={historyGuideTab === "bookmarks"}
              className={`cat-pill ${historyGuideTab === "bookmarks" ? "cat-pill-active" : ""}`}
              onClick={() => setHistoryGuideTab("bookmarks")}
            >
              🔖 Bookmarks / Quick Paste (15 sec)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={historyGuideTab === "takeout"}
              className={`cat-pill ${historyGuideTab === "takeout" ? "cat-pill-active" : ""}`}
              onClick={() => setHistoryGuideTab("takeout")}
            >
              📺 YouTube &amp; Chrome Takeout / OPML
            </button>
          </div>

          {historyGuideTab === "extension" && (
            <div className="guide-body">
              <p className="muted-meta" style={{ margin: "0 0 10px 0" }}>
                <strong>Why a quick 1-time install?</strong> Browsers block websites from
                auto-enabling extensions for security. Install our tiny open-source companion
                once (20 sec) — then click the Morning Gazette icon anytime to locally scan
                your last 30 days, strip private sites, and sync directly into this tab.
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                <a
                  className="btn btn-sm btn-dark"
                  href="./morning-gazette-chrome-extension.zip"
                  download="morning-gazette-chrome-extension.zip"
                >
                  ⬇ Download Chrome Extension (.zip · 12 KB)
                </a>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    void onCopyToClipboard("chrome://extensions", "chrome://extensions");
                    onShowToast(
                      "Copied chrome://extensions — paste it into Chrome's address bar!"
                    );
                  }}
                >
                  Copy chrome://extensions
                </button>
              </div>
              <div className="guide-steps-grid">
                <div className="guide-step-card">
                  <span className="guide-step-num">1</span>
                  <div>
                    <strong>Download &amp; Unzip</strong>
                    <div className="muted-meta">
                      Double-click the downloaded <code>.zip</code> file to unzip the folder.
                    </div>
                  </div>
                </div>
                <div className="guide-step-card">
                  <span className="guide-step-num">2</span>
                  <div>
                    <strong>Open Extensions Page</strong>
                    <div className="muted-meta">
                      Paste <code>chrome://extensions</code> in Chrome, Brave, or Arc and turn{" "}
                      <strong>Developer mode ON</strong> (top right).
                    </div>
                  </div>
                </div>
                <div className="guide-step-card">
                  <span className="guide-step-num">3</span>
                  <div>
                    <strong>Click &ldquo;Load unpacked&rdquo;</strong>
                    <div className="muted-meta">
                      Pick the unzipped <code>morning-gazette-chrome-extension</code> folder.
                    </div>
                  </div>
                </div>
                <div className="guide-step-card">
                  <span className="guide-step-num">4</span>
                  <div>
                    <strong>1-Click Sync Anytime</strong>
                    <div className="muted-meta">
                      Click the Morning Gazette icon in your toolbar — it detects this tab and
                      fills topics, cities, alma mater &amp; orgs with zero raw URLs shared.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {historyGuideTab === "bookmarks" && (
            <div className="guide-body">
              <div className="field-row-2" style={{ marginBottom: 12 }}>
                <div className="guide-step-card">
                  <span className="guide-step-num">A</span>
                  <div>
                    <strong>Chrome / Brave / Arc (15 sec)</strong>
                    <div className="muted-meta">
                      Press <code>⌥⌘B</code> (Mac) or <code>Ctrl+Shift+O</code> (Windows) →
                      click <code>⋮</code> top-right → <strong>Export bookmarks</strong> →
                      drop <code>bookmarks.html</code> above.
                    </div>
                  </div>
                </div>
                <div className="guide-step-card">
                  <span className="guide-step-num">B</span>
                  <div>
                    <strong>Safari / Firefox (15 sec)</strong>
                    <div className="muted-meta">
                      Safari: <strong>File → Export → Bookmarks…</strong>. Firefox:{" "}
                      <code>⇧⌘O</code> → Import and Backup → Export Bookmarks to HTML.
                    </div>
                  </div>
                </div>
              </div>
              {onAnalyzePastedHistory && (
                <div className="quick-paste-box">
                  <label className="field-label" htmlFor="quick-paste-history">
                    Zero-Export Option: Paste 3–5 Favorite Sites, YouTube Channels, Schools or
                    Orgs
                  </label>
                  <div className="inline-add">
                    <input
                      id="quick-paste-history"
                      className="input-text"
                      placeholder="e.g. semiengineering.com, Dwarkesh Patel, mercurynews.com, Stanford, Lam Research"
                      value={pastedHistoryInput}
                      onChange={(e) => setPastedHistoryInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && pastedHistoryInput.trim()) {
                          e.preventDefault();
                          onAnalyzePastedHistory(pastedHistoryInput);
                          setPastedHistoryInput("");
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-dark"
                      disabled={!pastedHistoryInput.trim()}
                      onClick={() => {
                        onAnalyzePastedHistory(pastedHistoryInput);
                        setPastedHistoryInput("");
                      }}
                    >
                      Analyze Now →
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {historyGuideTab === "takeout" && (
            <div className="guide-body">
              <div className="guide-steps-grid">
                <div className="guide-step-card">
                  <span className="guide-step-num">1</span>
                  <div>
                    <strong>Open Google Takeout</strong>
                    <div className="muted-meta">
                      Visit{" "}
                      <a
                        href="https://takeout.google.com/"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        takeout.google.com ↗
                      </a>{" "}
                      and click <strong>Deselect all</strong>.
                    </div>
                  </div>
                </div>
                <div className="guide-step-card">
                  <span className="guide-step-num">2</span>
                  <div>
                    <strong>Pick YouTube or Chrome</strong>
                    <div className="muted-meta">
                      Check <strong>YouTube</strong> (switch format to <strong>JSON</strong>)
                      or <strong>Chrome</strong> (BrowserHistory.json).
                    </div>
                  </div>
                </div>
                <div className="guide-step-card">
                  <span className="guide-step-num">3</span>
                  <div>
                    <strong>Drop the JSON Above</strong>
                    <div className="muted-meta">
                      Drop <code>watch-history.json</code> or{" "}
                      <code>BrowserHistory.json</code> — also accepts Feedly / Inoreader{" "}
                      <code>.opml</code> and Pocket / Readwise <code>.csv</code>.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Optional Reader Context Strip: Alma Mater & Past Institutions */}
      <div className="personality-context-strip">
        <div className="personality-strip-head">
          <span className="field-label" style={{ margin: 0 }}>
            🎓 Optional Personality Context (Alma Mater &amp; Past Institutions)
          </span>
          <span className="muted-meta">
            Auto-filled from Resume/History — or add yours to give your editor richer context
          </span>
        </div>
        <div className="field-row-2">
          <div>
            <div
              className="chip-list"
              style={{ marginBottom: draft.profile.alma_mater?.length ? 6 : 0 }}
            >
              {(draft.profile.alma_mater || []).map((uni) => (
                <span key={uni} className="chip anim-chip-pop">
                  🎓 {uni}
                  <button
                    type="button"
                    className="chip-x"
                    aria-label={`Remove ${uni}`}
                    onClick={() =>
                      onUpdateProfile({
                        alma_mater: (draft.profile.alma_mater || []).filter((u) => u !== uni),
                      })
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            <div className="inline-add">
              <input
                className="input-text input-compact"
                style={{ flex: 1 }}
                aria-label="Add alma mater"
                placeholder="Alma mater (e.g., Stanford, IIT Bombay, COEP)…"
                value={almaInput}
                onChange={(e) => setAlmaInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitAlma();
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={!almaInput.trim()}
                onClick={submitAlma}
              >
                + Add
              </button>
            </div>
          </div>

          <div>
            <div
              className="chip-list"
              style={{ marginBottom: draft.profile.past_institutions?.length ? 6 : 0 }}
            >
              {(draft.profile.past_institutions || []).map((org) => (
                <span key={org} className="chip anim-chip-pop">
                  🏢 {org}
                  <button
                    type="button"
                    className="chip-x"
                    aria-label={`Remove ${org}`}
                    onClick={() =>
                      onUpdateProfile({
                        past_institutions: (draft.profile.past_institutions || []).filter(
                          (o) => o !== org
                        ),
                      })
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            <div className="inline-add">
              <input
                className="input-text input-compact"
                style={{ flex: 1 }}
                aria-label="Add past or current institution"
                placeholder="Past / current orgs (e.g., Lam Research, Google, NASA)…"
                value={instInput}
                onChange={(e) => setInstInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitInst();
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={!instInput.trim()}
                onClick={submitInst}
              >
                + Add
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
