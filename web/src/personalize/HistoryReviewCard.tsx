import React, { useEffect, useState } from "react";
import type { Blueprint, SourcesCatalog } from "../schema/blueprint";
import { fuseHistoryIntoBlueprint } from "../onboarding/dossierFusion";
import type { HistoryAnalysisResult } from "../onboarding/historyImport";
import { shortCityName } from "./studioPresets";

interface HistoryReviewCardProps {
  historyPreview: HistoryAnalysisResult;
  draft: Blueprint;
  catalog: SourcesCatalog | null;
  onApply: (next: Blueprint) => void;
  onDismiss?: () => void;
}

export const HistoryReviewCard: React.FC<HistoryReviewCardProps> = ({
  historyPreview,
  draft,
  catalog,
  onApply,
  onDismiss,
}) => {
  const [selectedHistDomains, setSelectedHistDomains] = useState<string[]>(() =>
    historyPreview.topDomains.slice(0, 5).map((d) => d.domain)
  );
  const [selectedHistEntities, setSelectedHistEntities] = useState<string[]>(() =>
    historyPreview.boostEntities.slice(0, 6)
  );
  const [selectedHistAlma, setSelectedHistAlma] = useState<string[]>(() =>
    historyPreview.almaMater.slice(0, 5)
  );
  const [selectedHistInsts, setSelectedHistInsts] = useState<string[]>(() =>
    historyPreview.pastInstitutions.slice(0, 6)
  );
  const [histIncludeLocal, setHistIncludeLocal] = useState<boolean>(
    () => historyPreview.suggestLocalNews
  );

  useEffect(() => {
    setSelectedHistDomains(historyPreview.topDomains.slice(0, 5).map((d) => d.domain));
    setSelectedHistEntities(historyPreview.boostEntities.slice(0, 6));
    setSelectedHistAlma(historyPreview.almaMater.slice(0, 5));
    setSelectedHistInsts(historyPreview.pastInstitutions.slice(0, 6));
    setHistIncludeLocal(historyPreview.suggestLocalNews);
  }, [historyPreview]);

  return (
    <section className="paper-box history-review-card anim-slide-down">
      <div className="section-header-bar" style={{ marginBottom: 8 }}>
        <div>
          <p className="kicker">
            100% Local Analysis · {historyPreview.sourceLabel} · Raw URLs Discarded
          </p>
          <h2 className="headline" style={{ fontSize: "1.26rem", marginBottom: 2 }}>
            What We Learned From Your Reading History
          </h2>
        </div>
        {onDismiss && (
          <button type="button" className="btn btn-sm" onClick={onDismiss}>
            Dismiss
          </button>
        )}
      </div>

      <div className="history-privacy-receipt">
        Scanned <strong>{historyPreview.totalScanned.toLocaleString()}</strong> entries ·
        Used <strong>{historyPreview.keptCount.toLocaleString()}</strong> public items ·
        Automatically stripped{" "}
        <strong>{historyPreview.filteredPrivateCount.toLocaleString()}</strong> private /
        auth / banking / shopping URLs.
      </div>

      <div style={{ marginTop: 12 }}>
        <label className="field-label">
          Detected Topics (tap to toggle before applying)
        </label>
        <div className="history-domain-grid">
          {historyPreview.topDomains.map((dom) => {
            const checked = selectedHistDomains.includes(dom.domain);
            return (
              <button
                key={dom.domain}
                type="button"
                aria-pressed={checked}
                className={`history-domain-pill ${checked ? "is-checked" : ""}`}
                onClick={() =>
                  setSelectedHistDomains((prev) =>
                    prev.includes(dom.domain)
                      ? prev.length > 1
                        ? prev.filter((d) => d !== dom.domain)
                        : prev
                      : [...prev, dom.domain]
                  )
                }
              >
                <div className="history-domain-head">
                  <span>
                    {checked ? "✓ " : "+ "}
                    <strong>{dom.label}</strong>
                  </span>
                  <span className="history-pct">{dom.sharePct}%</span>
                </div>
                <div className="history-bar-track" aria-hidden="true">
                  <div
                    className="history-bar-fill"
                    style={{ width: `${Math.min(100, Math.max(10, dom.sharePct))}%` }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {historyPreview.boostEntities.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <label className="field-label">Recurring Focus Topics to Boost</label>
          <div className="chip-list">
            {historyPreview.boostEntities.map((ent) => {
              const on = selectedHistEntities.includes(ent);
              return (
                <button
                  key={ent}
                  type="button"
                  className={`quick-city-chip ${on ? "is-active" : ""}`}
                  onClick={() =>
                    setSelectedHistEntities((prev) =>
                      prev.includes(ent) ? prev.filter((e) => e !== ent) : [...prev, ent]
                    )
                  }
                >
                  {on ? "✓ " : "+ "}
                  {ent}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {(historyPreview.almaMater.length > 0 || historyPreview.pastInstitutions.length > 0) && (
        <div className="field-row-2" style={{ marginTop: 12 }}>
          {historyPreview.almaMater.length > 0 && (
            <div>
              <label className="field-label">🎓 Detected Alma Mater</label>
              <div className="chip-list">
                {historyPreview.almaMater.map((uni) => {
                  const on = selectedHistAlma.includes(uni);
                  return (
                    <button
                      key={uni}
                      type="button"
                      className={`quick-city-chip ${on ? "is-active" : ""}`}
                      onClick={() =>
                        setSelectedHistAlma((prev) =>
                          prev.includes(uni) ? prev.filter((u) => u !== uni) : [...prev, uni]
                        )
                      }
                    >
                      {on ? "✓ " : "+ "}
                      {uni}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {historyPreview.pastInstitutions.length > 0 && (
            <div>
              <label className="field-label">🏢 Detected Institutions / Orgs</label>
              <div className="chip-list">
                {historyPreview.pastInstitutions.map((org) => {
                  const on = selectedHistInsts.includes(org);
                  return (
                    <button
                      key={org}
                      type="button"
                      className={`quick-city-chip ${on ? "is-active" : ""}`}
                      onClick={() =>
                        setSelectedHistInsts((prev) =>
                          prev.includes(org) ? prev.filter((o) => o !== org) : [...prev, org]
                        )
                      }
                    >
                      {on ? "✓ " : "+ "}
                      {org}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="history-review-footer">
        <div className="badge-row" style={{ marginBottom: 0 }}>
          {historyPreview.cities.length > 0 && (
            <label className="toggle-pill">
              <input
                type="checkbox"
                checked={histIncludeLocal}
                onChange={(e) => setHistIncludeLocal(e.target.checked)}
              />
              Add Local Pulse for{" "}
              {historyPreview.cities.map((c) => shortCityName(c.name)).join(" & ")}
            </label>
          )}
          {historyPreview.tickers.length > 0 && (
            <span className="badge">
              Watchlist: {historyPreview.tickers.slice(0, 5).join(", ")}
            </span>
          )}
          {historyPreview.opmlFeeds.length > 0 && (
            <span className="badge">
              +{historyPreview.opmlFeeds.length} OPML RSS feeds
            </span>
          )}
        </div>

        <button
          type="button"
          className="btn btn-dark"
          onClick={() => {
            const nextBp = fuseHistoryIntoBlueprint(
              draft,
              historyPreview,
              {
                domains:
                  selectedHistDomains.length > 0
                    ? selectedHistDomains
                    : historyPreview.topDomains.slice(0, 4).map((d) => d.domain),
                entities: selectedHistEntities,
                almaMater: selectedHistAlma,
                pastInstitutions: selectedHistInsts,
                includeLocal: histIncludeLocal,
              },
              catalog
            );
            onApply(nextBp);
          }}
        >
          Merge Into My Dossier →
        </button>
      </div>
    </section>
  );
};
