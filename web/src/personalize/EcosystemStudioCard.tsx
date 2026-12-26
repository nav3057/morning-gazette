import React, { useState } from "react";
import type {
  Blueprint,
  BlueprintCity,
  EcosystemLens,
  EducationLevel,
} from "../schema/blueprint";

interface EcosystemStudioCardProps {
  draft: Blueprint;
  activeLenses: EcosystemLens[];
  hasLocalNews: boolean;
  geoDetecting: boolean;
  lensExpanding: boolean;
  onDetectMyCity: () => void;
  onToggleCityChip: (city: BlueprintCity) => void;
  onToggleLocalNews: () => void;
  onSetEducationPreset: (edu: EducationLevel, depth: number) => void;
  onChangeResearchDepth: (depth: number) => void;
  onSetLensFocus: (lensId: string, focus: 1 | 2 | 3) => void;
  onRemoveLens: (lensId: string) => void;
  onToggleLensAspect: (lensId: string, aspectId: string) => void;
  onAddCustomLens: (anchor: string) => Promise<boolean>;
}

export const EcosystemStudioCard: React.FC<EcosystemStudioCardProps> = ({
  draft,
  activeLenses,
  hasLocalNews,
  geoDetecting,
  lensExpanding,
  onDetectMyCity,
  onToggleCityChip,
  onToggleLocalNews,
  onSetEducationPreset,
  onChangeResearchDepth,
  onSetLensFocus,
  onRemoveLens,
  onToggleLensAspect,
  onAddCustomLens,
}) => {
  const [lensInput, setLensInput] = useState("");

  const submitCustomLens = async () => {
    const val = lensInput.trim();
    if (!val) return;
    const ok = await onAddCustomLens(val);
    if (ok) setLensInput("");
  };

  return (
    <section className="paper-box ecosystem-studio-card">
      <div className="section-header-bar" style={{ marginBottom: 10 }}>
        <div>
          <p className="kicker">Smart Personalization · Broad → Specific Lenses</p>
          <h2 className="headline" style={{ fontSize: "1.26rem", marginBottom: 2 }}>
            Choose Your Depth, Supply Chain &amp; Places
          </h2>
          <p className="muted-meta" style={{ margin: 0 }}>
            Automatically inferred from your resume, institutions &amp; history — toggle any
            sub-angle or slide focus in 1 tap.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={geoDetecting}
          onClick={onDetectMyCity}
        >
          {geoDetecting ? "Detecting…" : "📍 Detect My Current City"}
        </button>
      </div>

      {/* Smart Places Role Strip (Current / Work / Home & Roots) */}
      <div className="smart-places-strip">
        <div className="smart-places-chips">
          {draft.profile.cities.map((c, idx) => {
            const roleTag =
              c.role === "roots"
                ? "🌏 Roots"
                : c.role === "work"
                  ? "💼 Work"
                  : c.role === "current" || idx === 0
                    ? "🏠 Current"
                    : "📍 City";
            return (
              <span key={`${c.name}-${idx}`} className="city-pill anim-chip-pop">
                <span>
                  <em className="city-home-tag" style={{ marginLeft: 0, marginRight: 6 }}>
                    {roleTag}
                  </em>
                  <strong>{c.name}</strong>
                </span>
                {draft.profile.cities.length > 1 && (
                  <button
                    type="button"
                    className="chip-x"
                    aria-label={`Remove ${c.name}`}
                    onClick={() => onToggleCityChip(c)}
                  >
                    ×
                  </button>
                )}
              </span>
            );
          })}
          {draft.profile.roots_country && (
            <span className="badge">🌏 Home / Roots: {draft.profile.roots_country}</span>
          )}
        </div>
        <label className="toggle-pill" style={{ whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={hasLocalNews} onChange={onToggleLocalNews} />
          Local Pulse News {hasLocalNews ? "ON" : "OFF"}
        </label>
      </div>

      {/* Education Tier & Cutting-Edge Research Paper Slider */}
      <div className="edu-depth-box">
        <div className="edu-depth-head">
          <div>
            <span className="field-label" style={{ margin: 0 }}>
              🎓 Background &amp; Cutting-Edge Research Depth
            </span>
            <div className="muted-meta">
              Higher depth surfaces primary arXiv, bioRxiv &amp; PubMed papers alongside top journalism.
            </div>
          </div>
          <strong style={{ fontFamily: "var(--font-sans)", fontSize: "0.86rem" }}>
            {draft.profile.research_depth ?? 40}% Research Papers
          </strong>
        </div>
        <div className="edu-preset-row">
          {(
            [
              ["phd", "🎓 PhD / Researcher", 85],
              ["ms", "🔬 MS / Engineer", 62],
              ["md", "🩺 MD / Clinical", 75],
              ["mba", "📈 MBA / Exec", 30],
              ["bs", "⚡ Builder / General", 42],
            ] as Array<[EducationLevel, string, number]>
          ).map(([lvl, label, depth]) => (
            <button
              key={lvl}
              type="button"
              className={`quick-city-chip ${
                draft.profile.education_level === lvl ? "is-active" : ""
              }`}
              onClick={() => onSetEducationPreset(lvl, depth)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          type="range"
          aria-label="Cutting-edge research paper depth"
          min={0}
          max={100}
          step={5}
          value={draft.profile.research_depth ?? 40}
          onChange={(e) => onChangeResearchDepth(Number(e.target.value))}
          style={{ width: "100%", marginTop: 6 }}
        />
        <div className="edu-slider-labels">
          <span>General News</span>
          <span>Balanced</span>
          <span>Heavy Primary Research (PhD)</span>
        </div>
      </div>

      {/* Interactive Broad -> Specific Ecosystem & Supply-Chain Lens Cards */}
      <div className="lens-cards-stack">
        {activeLenses.map((lens) => (
          <div key={lens.id} className="lens-card anim-card-rise">
            <div className="lens-card-head">
              <div>
                <span className="kicker" style={{ margin: 0 }}>
                  {lens.domain.replace(/_/g, " ")} · Anchor: {lens.anchor}
                </span>
                <h3 className="lens-title">{lens.title}</h3>
              </div>
              <div className="lens-head-controls">
                <div
                  className="focus-segmented"
                  role="group"
                  aria-label={`Focus level for ${lens.anchor}`}
                >
                  {(
                    [
                      [1, "Light"],
                      [2, "Core"],
                      [3, "Deep"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      className={`focus-seg-btn ${lens.focus === val ? "is-on" : ""}`}
                      onClick={() => onSetLensFocus(lens.id, val)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                {activeLenses.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Remove lens"
                    onClick={() => onRemoveLens(lens.id)}
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
            <div className="lens-aspects-grid">
              {lens.aspects.map((asp) => (
                <button
                  key={asp.id}
                  type="button"
                  aria-pressed={asp.enabled}
                  className={`lens-aspect-pill ${asp.enabled ? "is-enabled" : ""}`}
                  onClick={() => onToggleLensAspect(lens.id, asp.id)}
                >
                  <span className="lens-aspect-label">
                    {asp.enabled ? "✓ " : "+ "}
                    {asp.label}
                  </span>
                  <span className="lens-aspect-kws">
                    {asp.keywords.slice(0, 4).join(" · ")}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="inline-add" style={{ marginTop: 10 }}>
        <input
          className="input-text input-compact"
          style={{ flex: 1 }}
          aria-label="Add a company or ecosystem supply-chain lens"
          placeholder="Add a company or topic (e.g., Lam Research, TSMC, Moderna)…"
          value={lensInput}
          onChange={(e) => setLensInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && lensInput.trim()) {
              e.preventDefault();
              void submitCustomLens();
            }
          }}
        />
        <button
          type="button"
          className="btn btn-sm btn-dark"
          disabled={lensExpanding || !lensInput.trim()}
          onClick={() => void submitCustomLens()}
        >
          {lensExpanding ? "Expanding…" : "+ Expand Ecosystem"}
        </button>
      </div>
    </section>
  );
};
