import React, { useState } from "react";
import type { Blueprint, SourcesCatalog } from "../schema/blueprint";
import {
  requestBlueprintPatch,
  type BlueprintPatchProposal,
  type PatchValidationResult,
} from "./patchValidator";

interface AskEditorBarProps {
  blueprint: Blueprint;
  catalog: SourcesCatalog | null;
  apiKey?: string;
  snapshotCount: number;
  lastSnapshotSummary?: string;
  busy?: boolean;
  onApplyBlueprint: (nextBlueprint: Blueprint, summary: string) => Promise<void>;
  onUndoLastPatch: () => Promise<void>;
}

const SAMPLE_PROMPTS = [
  "Add Tokyo weather until Jan 5",
  "Make weekday briefs 200 words",
  "Add climate energy section",
  "Switch to E-Ink B&W theme",
];

export const AskEditorBar: React.FC<AskEditorBarProps> = ({
  blueprint,
  catalog,
  apiKey,
  snapshotCount,
  lastSnapshotSummary,
  busy = false,
  onApplyBlueprint,
  onUndoLastPatch,
}) => {
  const [instruction, setInstruction] = useState("");
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    proposal: BlueprintPatchProposal;
    validation: PatchValidationResult;
  } | null>(null);

  const runPreview = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    setLoading(true);
    setErrorMsg(null);
    setPending(null);
    try {
      const res = await requestBlueprintPatch(trimmed, blueprint, catalog, apiKey);
      if (!res.validation.valid || !res.validation.nextBlueprint) {
        setErrorMsg(
          `Safety Gate Rejected Patch: ${res.validation.errors.join(" | ")}`
        );
        return;
      }
      setPending(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runPreview(instruction);
  };

  const handleApply = async () => {
    if (!pending?.validation.nextBlueprint) return;
    setApplying(true);
    setErrorMsg(null);
    try {
      await onApplyBlueprint(
        pending.validation.nextBlueprint,
        pending.proposal.summary
      );
      setPending(null);
      setInstruction("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  const handleUndo = async () => {
    setApplying(true);
    setErrorMsg(null);
    setPending(null);
    try {
      await onUndoLastPatch();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  return (
    <section className="paper-box editor-bar" aria-label="Ask Your Editor">
      <div className="editor-bar-header">
        <div>
          <span className="kicker" style={{ marginRight: 8 }}>
            Ask Your Editor
          </span>
          <span className="editor-bar-meta">
            {apiKey?.trim()
              ? "Gemini JSON-Patch + Schema Safety Gate"
              : "Offline NL Parser + Schema Safety Gate (add Gemini key in Setup for open-ended edits)"}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={snapshotCount === 0 || applying || busy}
          title={
            lastSnapshotSummary
              ? `Undo: ${lastSnapshotSummary}`
              : "No blueprint edits to undo yet"
          }
          onClick={handleUndo}
        >
          ↺ Undo{snapshotCount > 0 ? ` (${snapshotCount})` : ""}
        </button>
      </div>

      <form className="editor-bar-form" onSubmit={handleSubmit}>
        <input
          type="text"
          aria-label="Editor instruction"
          className="input-text"
          style={{ flex: "1 1 280px" }}
          placeholder="e.g. Add Tokyo weather until Jan 5 · Make weekday briefs 200 words · Mute source WSJ Tech"
          value={instruction}
          disabled={loading || applying}
          onChange={(e) => setInstruction(e.target.value)}
        />
        <button
          type="submit"
          className="btn btn-dark"
          disabled={!instruction.trim() || loading || applying || busy}
        >
          {loading ? "Checking…" : "Ask Editor"}
        </button>
      </form>

      <div className="editor-chips">
        {SAMPLE_PROMPTS.map((sample) => (
          <button
            key={sample}
            type="button"
            className="btn btn-sm"
            disabled={loading || applying || busy}
            onClick={() => {
              setInstruction(sample);
              void runPreview(sample);
            }}
          >
            {sample}
          </button>
        ))}
      </div>

      {errorMsg && (
        <div className="editor-error" role="alert">
          {errorMsg}
        </div>
      )}

      {pending && pending.validation.valid && (
        <div className="editor-preview">
          <div className="editor-preview-head">
            <div>
              <span className="badge" style={{ marginRight: 6 }}>
                {pending.proposal.source === "gemini" ? "Gemini Patch" : "Verified Patch"}
              </span>
              <strong>{pending.proposal.summary}</strong>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm btn-dark"
                disabled={applying || busy}
                onClick={handleApply}
              >
                {applying ? "Applying…" : "1-Click Apply"}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={applying}
                onClick={() => setPending(null)}
              >
                Discard
              </button>
            </div>
          </div>
          <ul className="diff-list">
            {pending.validation.diffLines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};
