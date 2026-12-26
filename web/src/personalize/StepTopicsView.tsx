import React, { useMemo, useState } from "react";
import type { Blueprint, BlueprintCity } from "../schema/blueprint";
import {
  buildLocalSectionTitle,
  INDIA_ROOTS_CITIES,
  shortCityName,
  TOPIC_TILES,
  US_GLOBAL_CITIES,
  type TopicCategory,
  type TopicTile,
} from "./studioPresets";

interface StepTopicsViewProps {
  draft: Blueprint;
  hasLocalNews: boolean;
  selectedDomainSet: Set<string>;
  domainFeedCount: Record<string, number>;
  onToggleLocalNews: () => void;
  onToggleCityChip: (city: BlueprintCity) => void;
  onAddCity: (city: BlueprintCity) => void;
  onToggleTopicTile: (tile: TopicTile) => void;
  onCycleStoryCount: (idx: number) => void;
  onMoveSection: (idx: number, dir: -1 | 1) => void;
  onRemoveSection: (idx: number) => void;
  onShowToast: (msg: string) => void;
}

export const StepTopicsView: React.FC<StepTopicsViewProps> = ({
  draft,
  hasLocalNews,
  selectedDomainSet,
  domainFeedCount,
  onToggleLocalNews,
  onToggleCityChip,
  onAddCity,
  onToggleTopicTile,
  onCycleStoryCount,
  onMoveSection,
  onRemoveSection,
  onShowToast,
}) => {
  const [cityQuery, setCityQuery] = useState("");
  const [cityResults, setCityResults] = useState<BlueprintCity[]>([]);
  const [citySearching, setCitySearching] = useState(false);
  const [topicCategory, setTopicCategory] = useState<TopicCategory>("all");
  const [topicSearch, setTopicSearch] = useState("");

  const visibleTopicTiles = useMemo(() => {
    const q = topicSearch.trim().toLowerCase();
    return TOPIC_TILES.filter((tile) => {
      if (topicCategory !== "all" && tile.category !== topicCategory) return false;
      if (!q) return true;
      return (
        tile.title.toLowerCase().includes(q) ||
        tile.desc.toLowerCase().includes(q) ||
        tile.domain.toLowerCase().includes(q)
      );
    });
  }, [topicCategory, topicSearch]);

  const searchCity = async () => {
    const q = cityQuery.trim();
    if (!q) return;
    setCitySearching(true);
    try {
      const resp = await fetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
          q
        )}&count=5&language=en&format=json`
      );
      if (resp.ok) {
        const data = (await resp.json()) as {
          results?: Array<{
            name: string;
            admin1?: string;
            country_code?: string;
            latitude: number;
            longitude: number;
          }>;
        };
        const found: BlueprintCity[] = (data.results || []).map((r) => ({
          name: [r.name, r.admin1 || r.country_code].filter(Boolean).join(", ").slice(0, 80),
          lat: Number(r.latitude.toFixed(4)),
          lon: Number(r.longitude.toFixed(4)),
          expires_at: null,
        }));
        setCityResults(found);
        if (found.length === 0) onShowToast(`No matching cities found for "${q}".`);
      }
    } catch {
      setCityResults([]);
      onShowToast("City lookup unavailable offline — pick a quick city below.");
    } finally {
      setCitySearching(false);
    }
  };

  const handleAddSearchedCity = (city: BlueprintCity) => {
    if (draft.profile.cities.length >= 5) {
      onShowToast("Up to 5 cities supported — remove one first.");
      return;
    }
    onAddCity(city);
    setCityQuery("");
    setCityResults([]);
  };

  return (
    <div className="wizard-panel anim-step-enter" key="step-topics">
      {/* Dedicated Location & Local News Card */}
      <section className="paper-box local-news-card">
        <div className="local-news-header">
          <div>
            <p className="kicker">Step 2A · Location-Based Local News &amp; Weather</p>
            <h2 className="headline" style={{ fontSize: "1.3rem", marginBottom: 4 }}>
              📍 Where should we report from?
            </h2>
            <p className="muted-meta" style={{ margin: 0 }}>
              Pick your home city (and optional hometown/roots) for daily weather and
              location-matched local news.
            </p>
          </div>

          <div className="local-switch-wrap">
            <button
              type="button"
              role="switch"
              aria-checked={hasLocalNews}
              className={`switch-control ${hasLocalNews ? "switch-on" : ""}`}
              onClick={onToggleLocalNews}
            >
              <span className="switch-track">
                <span className="switch-thumb" />
              </span>
              <span className="switch-label">
                <strong>Include Local News</strong>
                <span>
                  {hasLocalNews
                    ? `ON · ${buildLocalSectionTitle(draft.profile.cities)}`
                    : "OFF · Weather only"}
                </span>
              </span>
            </button>
          </div>
        </div>

        {/* Active Cities */}
        <div className="active-cities-bar">
          {draft.profile.cities.map((c, idx) => (
            <span key={`${c.name}-${idx}`} className="city-pill anim-chip-pop">
              <span>
                📍 <strong>{c.name}</strong>
                {idx === 0 && <em className="city-home-tag">Home</em>}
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
          ))}
        </div>

        {/* City Search */}
        <div className="inline-add" style={{ marginTop: 10 }}>
          <input
            className="input-text"
            aria-label="Search for your city"
            placeholder="Search any city worldwide (e.g., Boston, Toronto, Nagpur, Zurich)…"
            value={cityQuery}
            onChange={(e) => setCityQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void searchCity();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-sm btn-dark"
            disabled={citySearching || !cityQuery.trim()}
            onClick={() => void searchCity()}
          >
            {citySearching ? "Finding…" : "Find City"}
          </button>
        </div>

        {cityResults.length > 0 && (
          <div className="chip-list anim-slide-down" style={{ marginTop: 8 }}>
            {cityResults.map((r) => (
              <button
                key={`${r.name}-${r.lat}`}
                type="button"
                className="btn btn-sm btn-dark"
                onClick={() => handleAddSearchedCity(r)}
              >
                + Add {r.name}
              </button>
            ))}
          </div>
        )}

        {/* Quick City Chips */}
        <div className="city-quick-groups">
          <div className="city-quick-row">
            <span className="city-group-label">US &amp; Global:</span>
            {US_GLOBAL_CITIES.map((city) => {
              const active = draft.profile.cities.some(
                (c) => c.name.toLowerCase() === city.name.toLowerCase()
              );
              return (
                <button
                  key={city.name}
                  type="button"
                  className={`quick-city-chip ${active ? "is-active" : ""}`}
                  onClick={() => onToggleCityChip(city)}
                >
                  {active ? "✓ " : "+ "}
                  {shortCityName(city.name)}
                </button>
              );
            })}
          </div>
          <div className="city-quick-row">
            <span className="city-group-label">India &amp; Roots:</span>
            {INDIA_ROOTS_CITIES.map((city) => {
              const active = draft.profile.cities.some(
                (c) => c.name.toLowerCase() === city.name.toLowerCase()
              );
              return (
                <button
                  key={city.name}
                  type="button"
                  className={`quick-city-chip ${active ? "is-active" : ""}`}
                  onClick={() => onToggleCityChip(city)}
                >
                  {active ? "✓ " : "+ "}
                  {shortCityName(city.name)}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 1-Tap Visual Topic Tiles */}
      <section className="paper-box">
        <div className="topics-header-bar">
          <div>
            <p className="kicker">
              Step 2B · Tap to Add or Remove Sections ({draft.sections.length}/12)
            </p>
            <h2 className="headline" style={{ fontSize: "1.3rem", marginBottom: 4 }}>
              Pick Your Newspaper Sections
            </h2>
          </div>
          <input
            className="input-text input-compact topic-search-input"
            placeholder="Filter topics (AI, space, cricket…)"
            value={topicSearch}
            onChange={(e) => setTopicSearch(e.target.value)}
          />
        </div>

        <div className="category-pills" role="tablist" aria-label="Topic categories">
          {(
            [
              ["all", "All Topics (27)"],
              ["tech", "Tech & Engineering"],
              ["science", "Science & Planet"],
              ["world", "Markets & World"],
              ["culture", "Cities, Culture & Sports"],
            ] as Array<[TopicCategory, string]>
          ).map(([cat, label]) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={topicCategory === cat}
              className={`cat-pill ${topicCategory === cat ? "cat-pill-active" : ""}`}
              onClick={() => setTopicCategory(cat)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="topic-tile-grid">
          {visibleTopicTiles.map((tile) => {
            const selected = selectedDomainSet.has(tile.domain);
            const feeds = domainFeedCount[tile.domain];
            return (
              <button
                key={tile.domain}
                type="button"
                aria-pressed={selected}
                className={`topic-tile ${selected ? "topic-tile-active" : ""}`}
                onClick={() => onToggleTopicTile(tile)}
              >
                <div className="topic-tile-top">
                  <span className="topic-tile-icon" aria-hidden="true">
                    {tile.icon}
                  </span>
                  <span className={`topic-check ${selected ? "topic-check-on" : ""}`}>
                    {selected ? "✓ In Paper" : "+ Add"}
                  </span>
                </div>
                <div className="topic-tile-title">{tile.title}</div>
                <div className="topic-tile-desc">{tile.desc}</div>
                {feeds ? <div className="topic-tile-meta">{feeds} vetted sources</div> : null}
              </button>
            );
          })}
        </div>

        {/* Compact Order & Density Strip */}
        <div className="order-strip">
          <div className="order-strip-head">
            <span className="field-label" style={{ margin: 0 }}>
              Your Section Order ({draft.sections.length}) · Reorder or tap story count
            </span>
            <span className="muted-meta">🔒 Every section keeps 1 Outside-Your-Bubble slot</span>
          </div>
          <div className="order-list">
            {draft.sections.map((sec, idx) => (
              <div key={`${sec.slug}-${idx}`} className="order-row anim-chip-pop">
                <span className="order-num">{idx + 1}</span>
                <span className="order-title">
                  {sec.slug === "local_news" ? "📍 " : ""}
                  <strong>{sec.title}</strong>
                </span>
                <div className="order-controls">
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Toggle stories per section (6 / 9 / 12)"
                    onClick={() => onCycleStoryCount(idx)}
                  >
                    {sec.stories} stories
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Move ${sec.title} up`}
                    disabled={idx === 0}
                    onClick={() => onMoveSection(idx, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Move ${sec.title} down`}
                    disabled={idx === draft.sections.length - 1}
                    onClick={() => onMoveSection(idx, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Remove ${sec.title}`}
                    disabled={draft.sections.length <= 1}
                    onClick={() => onRemoveSection(idx)}
                  >
                    ×
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
};
