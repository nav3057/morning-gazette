import React, { useState } from "react";
import {
  isSafePublicFeedUrl,
  type Blueprint,
  type BlueprintSection,
  type SourcesCatalog,
  type TasteProfile,
} from "../schema/blueprint";
import { ensureUniqueSlug, TICKER_PACKS, TOPIC_TILES } from "./studioPresets";

export interface DomainCatalogEntry {
  id: string;
  label: string;
  feedCount: number;
}

export interface AutoLearnStats {
  totalReads: number;
  deepReads: number;
  topDomains: string[];
}

interface AdvancedFineTuneDrawerProps {
  draft: Blueprint;
  catalog: SourcesCatalog | null;
  tasteProfile?: TasteProfile;
  autoLearnStats: AutoLearnStats | null;
  domainEntries: DomainCatalogEntry[];
  allCatalogSources: string[];
  onSetDraft: React.Dispatch<React.SetStateAction<Blueprint>>;
  onUpdateProfile: (patch: Partial<Blueprint["profile"]>) => void;
  onUpdateEditorial: (patch: Partial<Blueprint["editorial"]>) => void;
  onUpdateSection: (idx: number, patch: Partial<BlueprintSection>) => void;
  onToggleDomainInSection: (secIdx: number, domainId: string) => void;
  onTogglePassiveTracking?: (enabled: boolean) => Promise<void>;
  onClearReadingHistory?: () => Promise<void>;
  onExportJson: () => Promise<void>;
  onImportJson: (file: File) => Promise<void>;
  onResetDefault: () => void;
  onResetAll: () => Promise<void>;
}

export const AdvancedFineTuneDrawer: React.FC<AdvancedFineTuneDrawerProps> = ({
  draft,
  catalog,
  tasteProfile,
  autoLearnStats,
  domainEntries,
  allCatalogSources,
  onSetDraft,
  onUpdateProfile,
  onUpdateEditorial,
  onUpdateSection,
  onToggleDomainInSection,
  onTogglePassiveTracking,
  onClearReadingHistory,
  onExportJson,
  onImportJson,
  onResetDefault,
  onResetAll,
}) => {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [goalInput, setGoalInput] = useState("");
  const [tickerInput, setTickerInput] = useState("");
  const [boostInput, setBoostInput] = useState("");
  const [muteEntityInput, setMuteEntityInput] = useState("");
  const [muteSourceInput, setMuteSourceInput] = useState("");
  const [expandedSecIdx, setExpandedSecIdx] = useState<number>(-1);
  const [customFeedDrafts, setCustomFeedDrafts] = useState<
    Record<string, { name: string; url: string }>
  >({});

  const addTicker = (raw: string) => {
    const sym = raw.trim().toUpperCase();
    if (!sym || !/^[A-Z0-9^.=_-]{1,12}$/.test(sym)) return;
    if (draft.profile.watchlist.length >= 15) return;
    if (draft.profile.watchlist.includes(sym)) return;
    onUpdateProfile({ watchlist: [...draft.profile.watchlist, sym] });
  };

  return (
    <section className="paper-box advanced-drawer">
      <button
        type="button"
        className="advanced-toggle-btn"
        aria-expanded={showAdvanced}
        onClick={() => setShowAdvanced((v) => !v)}
      >
        <div>
          <strong>
            {showAdvanced ? "▾" : "▸"} Fine-Tune Everything (Optional Power Settings)
          </strong>
          <div className="muted-meta">
            Stock watchlist ({draft.profile.watchlist.length}), boost/mute topics &amp; outlets,
            reading depth sliders, custom RSS feeds &amp; JSON backup
          </div>
        </div>
        <span className="badge">{showAdvanced ? "Hide" : "Customize More"}</span>
      </button>

      {showAdvanced && (
        <div className="advanced-body anim-step-enter">
          <div className="studio-grid-2">
            {/* Profile details & Growth Goals */}
            <div className="adv-block">
              <h3 className="adv-heading">Reader Profile &amp; Goals</h3>
              <div className="field-stack">
                <div className="field-row-2">
                  <div>
                    <label className="field-label" htmlFor="adv-name">
                      Display Name
                    </label>
                    <input
                      id="adv-name"
                      className="input-text"
                      maxLength={60}
                      value={draft.profile.name}
                      onChange={(e) => onUpdateProfile({ name: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="adv-role">
                      Role / Title
                    </label>
                    <input
                      id="adv-role"
                      className="input-text"
                      maxLength={100}
                      value={draft.profile.role}
                      onChange={(e) => onUpdateProfile({ role: e.target.value })}
                    />
                  </div>
                </div>
                <div>
                  <label className="field-label" htmlFor="adv-field">
                    Primary Field
                  </label>
                  <input
                    id="adv-field"
                    className="input-text"
                    maxLength={100}
                    value={draft.profile.field}
                    onChange={(e) => onUpdateProfile({ field: e.target.value })}
                  />
                </div>
                <div>
                  <label className="field-label">Growth Goals (up to 10)</label>
                  <div className="chip-list">
                    {draft.profile.growth_goals.map((g, i) => (
                      <span key={`${g}-${i}`} className="chip">
                        {g}
                        <button
                          type="button"
                          className="chip-x"
                          onClick={() =>
                            onUpdateProfile({
                              growth_goals: draft.profile.growth_goals.filter(
                                (_, idx) => idx !== i
                              ),
                            })
                          }
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="inline-add" style={{ marginTop: 6 }}>
                    <input
                      className="input-text"
                      placeholder="Add learning goal…"
                      value={goalInput}
                      onChange={(e) => setGoalInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const v = goalInput.trim();
                          if (v && draft.profile.growth_goals.length < 10) {
                            onUpdateProfile({
                              growth_goals: [...draft.profile.growth_goals, v],
                            });
                            setGoalInput("");
                          }
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const v = goalInput.trim();
                        if (v && draft.profile.growth_goals.length < 10) {
                          onUpdateProfile({
                            growth_goals: [...draft.profile.growth_goals, v],
                          });
                          setGoalInput("");
                        }
                      }}
                    >
                      Add
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Stock Watchlist */}
            <div className="adv-block">
              <h3 className="adv-heading">Stock &amp; Index Watchlist (up to 15)</h3>
              <div className="chip-list">
                {draft.profile.watchlist.map((sym) => (
                  <span key={sym} className="chip chip-bold">
                    {sym}
                    <button
                      type="button"
                      className="chip-x"
                      onClick={() =>
                        onUpdateProfile({
                          watchlist: draft.profile.watchlist.filter((s) => s !== sym),
                        })
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
                {draft.profile.watchlist.length === 0 && (
                  <span className="muted-meta">No tickers selected.</span>
                )}
              </div>
              <div className="inline-add" style={{ marginTop: 8 }}>
                <input
                  className="input-text"
                  placeholder="Add ticker (NVDA, LRCX, ^GSPC)…"
                  value={tickerInput}
                  onChange={(e) => setTickerInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addTicker(tickerInput);
                      setTickerInput("");
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    addTicker(tickerInput);
                    setTickerInput("");
                  }}
                >
                  Add
                </button>
              </div>
              <div className="chip-list" style={{ marginTop: 8 }}>
                <span className="muted-meta" style={{ alignSelf: "center" }}>
                  Packs:
                </span>
                {TICKER_PACKS.map((pack) => (
                  <button
                    key={pack.label}
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const merged = Array.from(
                        new Set([...draft.profile.watchlist, ...pack.tickers])
                      ).slice(0, 15);
                      onUpdateProfile({ watchlist: merged });
                    }}
                  >
                    + {pack.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Reading Cadence Sliders */}
            <div className="adv-block">
              <h3 className="adv-heading">Brief Length &amp; News-vs-Growth Mix</h3>
              <div className="field-stack">
                <div>
                  <div className="slider-head">
                    <label className="field-label" htmlFor="wkday-slider">
                      Weekday Brief Length
                    </label>
                    <span className="badge">{draft.editorial.weekday_brief_words}w</span>
                  </div>
                  <input
                    id="wkday-slider"
                    type="range"
                    min={80}
                    max={300}
                    step={10}
                    value={draft.editorial.weekday_brief_words}
                    onChange={(e) =>
                      onUpdateEditorial({ weekday_brief_words: Number(e.target.value) })
                    }
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <div className="slider-head">
                    <label className="field-label" htmlFor="wkend-slider">
                      Weekend Deep-Read Length
                    </label>
                    <span className="badge">{draft.editorial.weekend_brief_words}w</span>
                  </div>
                  <input
                    id="wkend-slider"
                    type="range"
                    min={120}
                    max={400}
                    step={10}
                    value={draft.editorial.weekend_brief_words}
                    onChange={(e) =>
                      onUpdateEditorial({ weekend_brief_words: Number(e.target.value) })
                    }
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <div className="slider-head">
                    <label className="field-label" htmlFor="ratio-slider">
                      News vs. Deep Growth Ratio
                    </label>
                    <span className="badge">
                      {Math.round(draft.editorial.news_vs_growth_ratio * 100)}% News /{" "}
                      {Math.round((1 - draft.editorial.news_vs_growth_ratio) * 100)}% Growth
                    </span>
                  </div>
                  <input
                    id="ratio-slider"
                    type="range"
                    min={30}
                    max={90}
                    step={5}
                    value={Math.round(draft.editorial.news_vs_growth_ratio * 100)}
                    onChange={(e) =>
                      onUpdateEditorial({
                        news_vs_growth_ratio: Number(e.target.value) / 100,
                      })
                    }
                    style={{ width: "100%" }}
                  />
                </div>
              </div>
            </div>

            {/* Travel City Expiry Dates */}
            <div className="adv-block">
              <h3 className="adv-heading">Temporary Travel City Expiry</h3>
              <div className="city-list">
                {draft.profile.cities.map((c, idx) => (
                  <div key={`${c.name}-${idx}`} className="city-row">
                    <strong>{c.name}</strong>
                    <label
                      className="muted-meta"
                      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                    >
                      Auto-remove:
                      <input
                        type="date"
                        className="input-text input-compact"
                        value={c.expires_at || ""}
                        onChange={(e) =>
                          onUpdateProfile({
                            cities: draft.profile.cities.map((item, i) =>
                              i === idx
                                ? { ...item, expires_at: e.target.value || null }
                                : item
                            ),
                          })
                        }
                      />
                    </label>
                  </div>
                ))}
              </div>
            </div>

            {/* Boost / Mute Entities & Outlets */}
            <div className="adv-block" style={{ gridColumn: "1 / -1" }}>
              <h3 className="adv-heading">Boost Topics, Mute Keywords &amp; Mute Outlets</h3>
              <div className="field-row-3">
                <div>
                  <label className="field-label">Boost Topics / Companies</label>
                  <div className="chip-list">
                    {draft.editorial.boost_entities.map((e, i) => (
                      <span key={`${e}-${i}`} className="chip">
                        + {e}
                        <button
                          type="button"
                          className="chip-x"
                          onClick={() =>
                            onUpdateEditorial({
                              boost_entities: draft.editorial.boost_entities.filter(
                                (_, idx) => idx !== i
                              ),
                            })
                          }
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="inline-add" style={{ marginTop: 6 }}>
                    <input
                      className="input-text"
                      placeholder="e.g., High-NA EUV"
                      value={boostInput}
                      onChange={(e) => setBoostInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const v = boostInput.trim();
                          if (v && draft.editorial.boost_entities.length < 25) {
                            onUpdateEditorial({
                              boost_entities: [...draft.editorial.boost_entities, v],
                            });
                            setBoostInput("");
                          }
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const v = boostInput.trim();
                        if (v && draft.editorial.boost_entities.length < 25) {
                          onUpdateEditorial({
                            boost_entities: [...draft.editorial.boost_entities, v],
                          });
                          setBoostInput("");
                        }
                      }}
                    >
                      Add
                    </button>
                  </div>
                </div>

                <div>
                  <label className="field-label">Mute Keywords</label>
                  <div className="chip-list">
                    {draft.editorial.mute_entities.map((e, i) => (
                      <span key={`${e}-${i}`} className="chip">
                        ✕ {e}
                        <button
                          type="button"
                          className="chip-x"
                          onClick={() =>
                            onUpdateEditorial({
                              mute_entities: draft.editorial.mute_entities.filter(
                                (_, idx) => idx !== i
                              ),
                            })
                          }
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="inline-add" style={{ marginTop: 6 }}>
                    <input
                      className="input-text"
                      placeholder="e.g., crypto, meme stocks"
                      value={muteEntityInput}
                      onChange={(e) => setMuteEntityInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const v = muteEntityInput.trim();
                          if (v && draft.editorial.mute_entities.length < 25) {
                            onUpdateEditorial({
                              mute_entities: [...draft.editorial.mute_entities, v],
                            });
                            setMuteEntityInput("");
                          }
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const v = muteEntityInput.trim();
                        if (v && draft.editorial.mute_entities.length < 25) {
                          onUpdateEditorial({
                            mute_entities: [...draft.editorial.mute_entities, v],
                          });
                          setMuteEntityInput("");
                        }
                      }}
                    >
                      Add
                    </button>
                  </div>
                </div>

                <div>
                  <label className="field-label">Mute Outlets</label>
                  <div className="chip-list">
                    {draft.editorial.mute_sources.map((s, i) => (
                      <span key={`${s}-${i}`} className="chip">
                        ⊘ {s}
                        <button
                          type="button"
                          className="chip-x"
                          onClick={() =>
                            onUpdateEditorial({
                              mute_sources: draft.editorial.mute_sources.filter(
                                (_, idx) => idx !== i
                              ),
                            })
                          }
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="inline-add" style={{ marginTop: 6 }}>
                    <input
                      className="input-text"
                      list="catalog-sources-list"
                      placeholder="Publisher name…"
                      value={muteSourceInput}
                      onChange={(e) => setMuteSourceInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const v = muteSourceInput.trim();
                          if (v && draft.editorial.mute_sources.length < 25) {
                            onUpdateEditorial({
                              mute_sources: [...draft.editorial.mute_sources, v],
                            });
                            setMuteSourceInput("");
                          }
                        }
                      }}
                    />
                    <datalist id="catalog-sources-list">
                      {allCatalogSources.map((srcName) => (
                        <option key={srcName} value={srcName} />
                      ))}
                    </datalist>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const v = muteSourceInput.trim();
                        if (v && draft.editorial.mute_sources.length < 25) {
                          onUpdateEditorial({
                            mute_sources: [...draft.editorial.mute_sources, v],
                          });
                          setMuteSourceInput("");
                        }
                      }}
                    >
                      Add
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Per-Section Advanced Settings (Custom Titles, Multi-Domain, Podcasts, Custom RSS) */}
            <div className="adv-block" style={{ gridColumn: "1 / -1" }}>
              <h3 className="adv-heading">
                Per-Section Custom Titles, Podcasts, Expiry &amp; Custom RSS Feeds
              </h3>
              <div className="sections-accordion">
                {draft.sections.map((sec, idx) => {
                  const isOpen = expandedSecIdx === idx;
                  const cfDraft = customFeedDrafts[sec.slug] || { name: "", url: "" };
                  return (
                    <div key={`${sec.slug}-${idx}`} className="sec-editor-card">
                      <div className="sec-editor-head">
                        <button
                          type="button"
                          className="sec-toggle-btn"
                          onClick={() => setExpandedSecIdx(isOpen ? -1 : idx)}
                        >
                          <strong>
                            {isOpen ? "▾" : "▸"} {idx + 1}. {sec.title}
                          </strong>
                          <span className="muted-meta">
                            {" "}
                            · {sec.stories} stories · {sec.source_domains.length} domain(s)
                            {sec.include_podcasts ? " · Podcasts ON" : ""}
                          </span>
                        </button>
                      </div>
                      {isOpen && (
                        <div className="sec-editor-body">
                          <div className="field-row-3">
                            <div>
                              <label className="field-label">Custom Title</label>
                              <input
                                className="input-text"
                                maxLength={60}
                                value={sec.title}
                                onChange={(e) => {
                                  const nextTitle = e.target.value;
                                  onSetDraft((prev) => ({
                                    ...prev,
                                    sections: prev.sections.map((s, i) =>
                                      i === idx
                                        ? {
                                            ...s,
                                            title: nextTitle,
                                            slug:
                                              s.slug === "local_news"
                                                ? "local_news"
                                                : ensureUniqueSlug(
                                                    nextTitle,
                                                    idx,
                                                    prev.sections
                                                  ),
                                            outside_bubble_slot: true,
                                          }
                                        : s
                                    ),
                                  }));
                                }}
                              />
                            </div>
                            <div>
                              <label className="field-label">Stories ({sec.stories})</label>
                              <input
                                type="range"
                                min={3}
                                max={18}
                                value={sec.stories}
                                onChange={(e) =>
                                  onUpdateSection(idx, { stories: Number(e.target.value) })
                                }
                                style={{ width: "100%" }}
                              />
                            </div>
                            <div>
                              <label className="field-label">Auto-Expire</label>
                              <input
                                type="date"
                                className="input-text"
                                value={sec.expires_at || ""}
                                onChange={(e) =>
                                  onUpdateSection(idx, {
                                    expires_at: e.target.value || null,
                                  })
                                }
                              />
                            </div>
                          </div>

                          <div className="badge-row" style={{ marginTop: 10 }}>
                            <label className="toggle-pill">
                              <input
                                type="checkbox"
                                checked={sec.include_podcasts}
                                onChange={(e) =>
                                  onUpdateSection(idx, {
                                    include_podcasts: e.target.checked,
                                  })
                                }
                              />
                              Include Frontier Podcast Briefs
                            </label>
                          </div>

                          <div style={{ marginTop: 10 }}>
                            <label className="field-label">
                              Combine Source Domains ({sec.source_domains.length}/10)
                            </label>
                            <div className="domain-picker-grid">
                              {domainEntries.map((dom) => {
                                const selected = sec.source_domains.includes(dom.id);
                                return (
                                  <button
                                    key={dom.id}
                                    type="button"
                                    className={`domain-pill ${
                                      selected ? "domain-pill-selected" : ""
                                    }`}
                                    onClick={() => onToggleDomainInSection(idx, dom.id)}
                                  >
                                    <span>
                                      {selected ? "✓ " : ""}
                                      {dom.label}
                                    </span>
                                    <span className="domain-count">{dom.feedCount}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div
                            style={{
                              marginTop: 12,
                              paddingTop: 10,
                              borderTop: "1px solid var(--border)",
                            }}
                          >
                            <label className="field-label">
                              Custom RSS Feeds (exported to config.yaml)
                            </label>
                            {(sec.custom_feeds || []).map((cf, cIdx) => (
                              <div
                                key={`${cf.url}-${cIdx}`}
                                className="city-row"
                                style={{ marginBottom: 6 }}
                              >
                                <span>
                                  <strong>{cf.name}</strong> ·{" "}
                                  <span className="muted-meta">{cf.url}</span>
                                </span>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() =>
                                    onUpdateSection(idx, {
                                      custom_feeds: (sec.custom_feeds || []).filter(
                                        (_, i) => i !== cIdx
                                      ),
                                    })
                                  }
                                >
                                  Remove
                                </button>
                              </div>
                            ))}
                            <div className="field-row-3" style={{ marginTop: 6 }}>
                              <input
                                className="input-text"
                                placeholder="Feed name"
                                value={cfDraft.name}
                                onChange={(e) =>
                                  setCustomFeedDrafts((prev) => ({
                                    ...prev,
                                    [sec.slug]: { ...cfDraft, name: e.target.value },
                                  }))
                                }
                              />
                              <input
                                className="input-text"
                                placeholder="https://example.com/feed.xml"
                                value={cfDraft.url}
                                onChange={(e) =>
                                  setCustomFeedDrafts((prev) => ({
                                    ...prev,
                                    [sec.slug]: { ...cfDraft, url: e.target.value },
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={
                                  (sec.custom_feeds || []).length >= 5 ||
                                  !cfDraft.name.trim() ||
                                  !isSafePublicFeedUrl(cfDraft.url.trim())
                                }
                                onClick={() => {
                                  onUpdateSection(idx, {
                                    custom_feeds: [
                                      ...(sec.custom_feeds || []),
                                      {
                                        name: cfDraft.name.trim(),
                                        url: cfDraft.url.trim(),
                                      },
                                    ],
                                  });
                                  setCustomFeedDrafts((prev) => ({
                                    ...prev,
                                    [sec.slug]: { name: "", url: "" },
                                  }));
                                }}
                              >
                                + Add Feed
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Automatic Silent Reinforcement Learning (Local IndexedDB Only) */}
            {tasteProfile && autoLearnStats && (
              <div className="adv-block" style={{ gridColumn: "1 / -1" }}>
                <div className="section-header-bar" style={{ marginBottom: 8 }}>
                  <div>
                    <h3 className="adv-heading" style={{ marginBottom: 2 }}>
                      🧠 Automatic Silent Reinforcement Learning (Local IndexedDB Only)
                    </h3>
                    <span className="muted-meta">
                      Auto-adapts every morning from{" "}
                      <strong>{autoLearnStats.totalReads}</strong> read brief(s) (
                      <strong>{autoLearnStats.deepReads}</strong> deep read / outbound click)
                      with 21-day recency decay &amp; locked Outside-Your-Bubble diversity.
                      {autoLearnStats.topDomains.length > 0
                        ? ` Top learned beats: ${autoLearnStats.topDomains.join(", ")}.`
                        : ""}
                    </span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      gap: 8,
                      flexWrap: "wrap",
                      alignItems: "center",
                    }}
                  >
                    {onTogglePassiveTracking && (
                      <label className="toggle-pill">
                        <input
                          type="checkbox"
                          checked={tasteProfile.passive_tracking_enabled !== false}
                          onChange={(e) => onTogglePassiveTracking(e.target.checked)}
                        />
                        Automatic learning ON
                      </label>
                    )}
                    {onClearReadingHistory && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={onClearReadingHistory}
                      >
                        Clear Reading History
                      </button>
                    )}
                  </div>
                </div>
                {Object.keys(tasteProfile.liked_domains || {}).length > 0 && (
                  <div className="chip-list">
                    <span className="muted-meta" style={{ alignSelf: "center" }}>
                      Top learned topics:
                    </span>
                    {Object.entries(tasteProfile.liked_domains)
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 6)
                      .map(([dom, weight]) => {
                        const label =
                          catalog?.domains?.[dom]?.label ||
                          TOPIC_TILES.find((t) => t.domain === dom)?.title ||
                          dom.replace(/_/g, " ");
                        return (
                          <span key={dom} className="chip">
                            {label} ({weight.toFixed(1)})
                          </span>
                        );
                      })}
                  </div>
                )}
              </div>
            )}

            {/* Backup, Import & Reset */}
            <div className="adv-block" style={{ gridColumn: "1 / -1" }}>
              <h3 className="adv-heading">Local Backup &amp; Reset</h3>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <button type="button" className="btn btn-sm" onClick={onExportJson}>
                  Export Full Backup JSON
                </button>
                <label className="btn btn-sm" style={{ cursor: "pointer" }}>
                  Import Backup JSON
                  <input
                    type="file"
                    accept="application/json,.json"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) onImportJson(f);
                      e.target.value = "";
                    }}
                    style={{ display: "none" }}
                  />
                </label>
                <button type="button" className="btn btn-sm" onClick={onResetDefault}>
                  Load Clean Default
                </button>
                <button type="button" className="btn btn-sm" onClick={onResetAll}>
                  Reset All Local Data
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
