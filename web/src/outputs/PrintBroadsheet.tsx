import React from "react";
import type { Edition } from "../schema/blueprint";
import { clipWords } from "../engine/pipeline";

interface PrintBroadsheetProps {
  edition: Edition;
}

export const PrintBroadsheet: React.FC<PrintBroadsheetProps> = ({ edition }) => {
  const newsSections = (edition.sections || []).filter((s) => s.kind === "news");
  const frontParagraphs = (edition.editors_brief.paragraphs || []).map((p) =>
    p
      .replace(/\s*\[\[[^\[\]]+\]\]/g, "")
      .replace(/\s+([.,;:!?])/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );

  return (
    <section className="print-only-broadsheet" aria-label="Printable 2-Page Broadsheet">
      {/* PRINT PAGE 1: MASTHEAD + FRONT PAGE EDITORIAL + HUB OVERVIEW */}
      <div className="print-sheet print-sheet-1">
        <header className="print-masthead">
          <div className="print-masthead-meta">
            <span>{edition.edition_label}</span>
            <span>{edition.date_display}</span>
            <span>{edition.motto}</span>
          </div>
          <h1>{edition.title.toUpperCase()}</h1>
        </header>

        <div className="print-strip">
          {edition.weather && (
            <span>
              <strong>{edition.weather.location}:</strong> {edition.weather.current_temp}
              {edition.weather.unit_symbol} ({edition.weather.condition}, H {edition.weather.high}° / L{" "}
              {edition.weather.low}°)
            </span>
          )}
          {edition.secondary_weather && (
            <span>
              <strong>{edition.secondary_weather.location}:</strong>{" "}
              {edition.secondary_weather.current_temp}
              {edition.secondary_weather.unit_symbol} ({edition.secondary_weather.condition})
            </span>
          )}
          {(edition.extra_weather || []).map((ew, i) => (
            <span key={`${ew.location}-${i}`}>
              <strong>{ew.location}:</strong> {ew.current_temp}
              {ew.unit_symbol} ({ew.condition})
            </span>
          ))}
          {edition.stock_quotes.length > 0 && (
            <span>
              <strong>Watchlist:</strong> {edition.stock_quotes.map((q) => q.symbol).join(" · ")}
            </span>
          )}
        </div>

        <div className="print-front-columns">
          <article className="print-front-lead">
            <p className="print-kicker">FRONT PAGE EDITORIAL MORNING SUMMARY</p>
            <h2>{edition.editors_brief.headline}</h2>
            {frontParagraphs.map((para, i) => (
              <p key={i}>{para}</p>
            ))}
          </article>

          <aside className="print-hub-sidebar">
            <p className="print-kicker">AT A GLANCE — SECTIONS HUB</p>
            {newsSections.map((sec) => (
              <div key={sec.slug} className="print-hub-box">
                <h3>{sec.title}</h3>
                <p>{clipWords(sec.hub_teaser, 24)}</p>
              </div>
            ))}
          </aside>
        </div>
      </div>

      {/* PRINT PAGE 2: SECTION DIGESTS + OUTSIDE-BUBBLE & PODCAST BRIEFS */}
      <div className="print-sheet print-sheet-2">
        <header className="print-page2-header">
          <span>{edition.title.toUpperCase()} — SECTION DISPATCHES</span>
          <span>{edition.date_display}</span>
        </header>

        <div className="print-sections-grid">
          {newsSections.map((sec) => (
            <section key={sec.slug} className="print-sec-col">
              <p className="print-kicker">{sec.title}</p>
              <h3>{sec.editorial_headline}</h3>
              {sec.articles.map((art) => (
                <article key={art.uid} className="print-story">
                  <div className="print-story-meta">
                    {art.is_outside_bubble && (
                      <span className="print-tag">OUTSIDE YOUR BUBBLE</span>
                    )}
                    {art.content_type === "podcast_brief" && (
                      <span className="print-tag">PODCAST BRIEF</span>
                    )}
                    {art.is_wire_only && <span className="print-tag">WIRE</span>}
                    <span>
                      {art.source}
                      {art.published_at ? ` · ${art.published_at.slice(0, 10)}` : ""}
                    </span>
                  </div>
                  <h4>
                    {art.index}. {art.box_headline}
                  </h4>
                  <p className="print-why">{art.why_selected}</p>
                  <p>{art.short_hook}</p>
                </article>
              ))}
            </section>
          ))}
        </div>
      </div>
    </section>
  );
};
