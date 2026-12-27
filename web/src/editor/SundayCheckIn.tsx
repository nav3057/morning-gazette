import React, { useMemo, useState } from "react";
import type { Blueprint, SourcesCatalog, TasteProfile } from "../schema/blueprint";
import { applyBlueprintPatch, resolveAllowedDomains } from "./patchValidator";
import { generateSundayProposals, type SundayProposal } from "./tasteProfile";

interface SundayCheckInProps {
  blueprint: Blueprint;
  tasteProfile: TasteProfile;
  catalog: SourcesCatalog | null;
  now?: Date;
  busy?: boolean;
  onApplyBlueprint: (nextBlueprint: Blueprint, summary: string) => Promise<void>;
  onMarkCheckedIn?: (dateIso: string) => Promise<void>;
}

const FALLBACK_CATALOG_DOMAINS = [
  "architecture_design",
  "aviation_aerospace",
  "biotech_medicine",
  "books_essays",
  "clean_materials",
  "climate_earth",
  "climate_energy",
  "culture",
  "cybersecurity",
  "data_ml_research",
  "economics_macro",
  "education_learning",
  "finance_investing",
  "geopolitics",
  "history_philosophy",
  "law_policy",
  "longevity_neuro",
  "physics_space",
  "robotics_hardware",
  "science_chem",
  "semiconductors",
  "software_systems",
  "sports",
  "supply_chain_mfg",
  "tech_ai",
  "urbanism_transit",
  "world_markets",
];

export const SundayCheckIn: React.FC<SundayCheckInProps> = ({
  blueprint,
  tasteProfile,
  catalog,
  now = new Date(),
  busy = false,
  onApplyBlueprint,
  onMarkCheckedIn,
}) => {
  const isSunday = now.getDay() === 0;
  const todayIso = now.toISOString().slice(0, 10);
  const alreadyDismissedToday = tasteProfile.last_checkin_date === todayIso;

  const [previewOpen, setPreviewOpen] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const allowedSet = useMemo(() => {
    const resolved = resolveAllowedDomains(catalog);
    return resolved.size > 0 ? resolved : new Set(FALLBACK_CATALOG_DOMAINS);
  }, [catalog]);

  const proposals = useMemo(
    () =>
      generateSundayProposals(blueprint, tasteProfile, allowedSet, now).filter(
        (p) => !dismissedIds.includes(p.id)
      ),
    [blueprint, tasteProfile, allowedSet, now, dismissedIds]
  );

  const showCard = (isSunday && !alreadyDismissedToday) || previewOpen;

  const handleApplyProposal = async (proposal: SundayProposal) => {
    setApplyingId(proposal.id);
    setErrorMsg(null);
    try {
      const { blueprint: nextBp } = applyBlueprintPatch(
        blueprint,
        proposal.patch,
        allowedSet
      );
      await onApplyBlueprint(nextBp, `Sunday Check-In: ${proposal.patch.summary}`);
      setDismissedIds((prev) => [...prev, proposal.id]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setApplyingId(null);
    }
  };

  const handleDismissProposal = (id: string) => {
    setDismissedIds((prev) => [...prev, id]);
  };

  const handleDismissAll = async () => {
    setPreviewOpen(false);
    if (onMarkCheckedIn) {
      await onMarkCheckedIn(todayIso);
    }
  };

  if (!showCard) {
    return (
      <div className="paper-box sunday-collapsed">
        <div>
          <span className="kicker" style={{ marginRight: 8 }}>
            Weekly Editorial Reflection
          </span>
          <span style={{ fontFamily: "var(--font-sans)", fontSize: "0.84rem" }}>
            Sunday Editor&apos;s Check-In auto-surfaces every Sunday with propose-only blueprint
            tuning from your reading signals.
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setPreviewOpen(true)}
        >
          Preview Sunday Check-In
        </button>
      </div>
    );
  }

  return (
    <section className="paper-box sunday-card" aria-label="Sunday Editor's Check-In">
      <div className="editor-bar-header">
        <div>
          <span className="badge" style={{ marginRight: 8 }}>
            PROPOSE-ONLY
          </span>
          <span className="kicker" style={{ margin: 0 }}>
            Sunday Editor&apos;s Check-In · Weekly Blueprint Proposals
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={handleDismissAll}
        >
          {isSunday ? "Dismiss for Today" : "Hide Preview"}
        </button>
      </div>

      <p className="body-p" style={{ fontSize: "0.92rem", marginTop: 8 }}>
        {(() => {
          const readCount = (tasteProfile.read_history || []).length;
          const domainCount = Object.keys(tasteProfile.liked_domains).length;
          const mutedCount = tasteProfile.muted_sources.length;
          return `Based on your recent reading signals (${readCount} ${readCount === 1 ? "story" : "stories"} read, ${domainCount} active ${domainCount === 1 ? "domain" : "domains"}, ${mutedCount} muted ${mutedCount === 1 ? "source" : "sources"}), your editor suggests these optional blueprint refinements. Nothing changes unless you click Apply.`;
        })()}
      </p>

      {errorMsg && (
        <div className="editor-error" role="alert">
          {errorMsg}
        </div>
      )}

      {proposals.length === 0 ? (
        <p style={{ fontFamily: "var(--font-sans)", fontSize: "0.84rem", margin: 0 }}>
          All Sunday Check-In proposals have been reviewed for now.
        </p>
      ) : (
        <div className="sunday-grid">
          {proposals.map((prop) => (
            <div key={prop.id} className="grid-card">
              <div>
                <div className="kicker">Suggested Patch</div>
                <h3 style={{ margin: "0 0 6px 0", fontSize: "1.02rem" }}>{prop.title}</h3>
                <p style={{ margin: "0 0 8px 0", fontSize: "0.86rem", color: "var(--ink-soft)" }}>
                  {prop.rationale}
                </p>
                <ul className="diff-list">
                  {prop.diffLines.map((line, idx) => (
                    <li key={idx}>{line}</li>
                  ))}
                </ul>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-sm btn-dark"
                  disabled={busy || applyingId !== null}
                  onClick={() => handleApplyProposal(prop)}
                >
                  {applyingId === prop.id ? "Applying…" : "Apply Proposal"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={applyingId !== null}
                  onClick={() => handleDismissProposal(prop.id)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
