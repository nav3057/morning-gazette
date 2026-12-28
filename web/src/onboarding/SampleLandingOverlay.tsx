import React, { useEffect, useState } from "react";
import type { DemoOption } from "../personalize/studioPresets";
import type { Edition } from "../schema/blueprint";

export const MAX_SAMPLE_SHUFFLES = 3;

interface SampleLandingOverlayProps {
  mode: "select" | "reveal";
  demo: DemoOption;
  edition?: Edition | null;
  totalDemos: number;
  shufflesLeft: number;
  fast?: boolean;
  onRandomize: () => void;
  onStartReveal: () => void;
  onEnterPaper: () => void;
  onSkipToPersonalSetup?: () => void;
}

export const SampleLandingOverlay: React.FC<SampleLandingOverlayProps> = ({
  mode,
  demo,
  edition,
  totalDemos,
  shufflesLeft,
  fast = false,
  onRandomize,
  onStartReveal,
  onEnterPaper,
  onSkipToPersonalSetup,
}) => {
  const [penDrawn, setPenDrawn] = useState(false);
  const [marksLit, setMarksLit] = useState(0);
  const [notesLit, setNotesLit] = useState(0);
  const [readyVisible, setReadyVisible] = useState(false);
  const [zoomingOut, setZoomingOut] = useState(false);

  const readerName = demo.readerName || demo.title;
  const primaryCity = demo.cities?.[0] || edition?.weather?.location || "";
  const tieCity = demo.cities?.[1] || edition?.secondary_weather?.location || "";
  const tiesLabel = [
    ...(demo.alma_mater || []),
    tieCity,
    demo.roots_country && !tieCity.includes(demo.roots_country) ? demo.roots_country : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const roleLine = [
    demo.role || demo.title,
    demo.employer ? `${demo.employer}${demo.tenure ? ` (${demo.tenure})` : ""}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const sectionNotes = (() => {
    const secs = (edition?.sections || []).filter((s) => s.kind === "news");
    if (secs.length >= 3) {
      return [
        {
          k: `→ ${secs[0].title}`,
          t: secs[0].articles?.[0]?.box_headline || secs[0].editorial_headline,
        },
        {
          k: `→ ${secs[1].title}`,
          t: secs[1].articles?.[0]?.box_headline || secs[1].editorial_headline,
        },
        {
          k: `→ ${secs[2].title}${demo.roots_country ? ` · ${demo.roots_country}` : ""}`,
          t: secs[2].articles?.[0]?.box_headline || secs[2].editorial_headline,
        },
        {
          k: "→ Editorial Synthesis",
          t: `Connected 24-hour pool stories to ${readerName}'s sector, home country & regional stakes.`,
        },
      ];
    }
    return [
      {
        k: "→ Core Sector & Policy",
        t: demo.field || demo.subtitle,
      },
      {
        k: "→ Regional & Home Country",
        t: [primaryCity, tiesLabel].filter(Boolean).join(" · ") || demo.locationTag || "Global corridor",
      },
      {
        k: "→ Stakes & Watchlist",
        t: demo.watchlist?.length ? `Tracking ${demo.watchlist.slice(0, 5).join(", ")}` : demo.subtitle,
      },
      {
        k: "→ Editorial Synthesis",
        t: `Filtered today's 24-hour news pool into one cohesive edition for ${readerName}.`,
      },
    ];
  })();

  useEffect(() => {
    if (mode !== "reveal") return;
    setPenDrawn(false);
    setMarksLit(0);
    setNotesLit(0);
    setReadyVisible(false);
    setZoomingOut(false);

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      setPenDrawn(true);
      setMarksLit(4);
      setNotesLit(4);
      setReadyVisible(true);
      return;
    }

    const m = fast ? 0.5 : 1.0;
    const timers: number[] = [];
    timers.push(window.setTimeout(() => setPenDrawn(true), Math.round(100 * m)));
    for (let i = 1; i <= 4; i += 1) {
      timers.push(
        window.setTimeout(() => setMarksLit(i), Math.round((300 + (i - 1) * 140) * m))
      );
    }
    for (let i = 1; i <= 4; i += 1) {
      timers.push(
        window.setTimeout(() => setNotesLit(i), Math.round((950 + (i - 1) * 140) * m))
      );
    }
    timers.push(window.setTimeout(() => setReadyVisible(true), Math.round(1750 * m)));

    return () => {
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [mode, demo.id, fast]);

  const handleOpenPaper = () => {
    setZoomingOut(true);
    window.setTimeout(() => {
      onEnterPaper();
    }, 340);
  };

  if (mode === "select") {
    return (
      <div className="mg-sample-landing">
        <div className="mg-sample-landing-inner">
          <header className="mg-sl-masthead">
            <div className="mg-sl-kicker">
              Refreshed Every 12 Hours · {totalDemos} Pre-Built Reader Profiles
            </div>
            <h1 className="mg-sl-title">THE MORNING GAZETTE</h1>
            <p className="mg-sl-sub">
              One daily news pool, edited individually for each reader&apos;s career, cities, and
              home-country perspective.
            </p>
          </header>

          <section className="mg-sl-card">
            <div className="mg-sl-card-kicker">
              Featured Sample Profile · 100% Reader Context
            </div>
            <h2 className="mg-sl-name">{readerName}</h2>
            <p className="mg-sl-meta">
              {roleLine}
              {primaryCity ? ` · ${primaryCity}` : ""}
              {tiesLabel ? ` · Ties: ${tiesLabel}` : ""}
            </p>
            {demo.summary && <p className="mg-sl-bio">{demo.summary}</p>}

            <div className="mg-sl-chips">
              {demo.employer && (
                <span className="mg-sl-chip">
                  {demo.employer}
                  {demo.tenure ? ` · ${demo.tenure}` : ""}
                </span>
              )}
              {primaryCity && <span className="mg-sl-chip">{primaryCity}</span>}
              {demo.roots_country && (
                <span className="mg-sl-chip">Home Country: {demo.roots_country}</span>
              )}
              {demo.alma_mater && demo.alma_mater.length > 0 && (
                <span className="mg-sl-chip">{demo.alma_mater.join(" · ")}</span>
              )}
              {demo.watchlist && demo.watchlist.length > 0 && (
                <span className="mg-sl-chip">
                  Watchlist: {demo.watchlist.slice(0, 5).join(", ")}
                </span>
              )}
            </div>

            <div className="mg-sl-actions">
              <button type="button" className="btn btn-dark mg-sl-primary-btn" onClick={onStartReveal}>
                Read {readerName}&apos;s Edition →
              </button>
              <button
                type="button"
                className="mg-sl-rand-btn"
                disabled={shufflesLeft <= 0}
                onClick={onRandomize}
              >
                <span>🎲 Randomize Profile</span>
                <span className="mg-sl-count-pill">{shufflesLeft} left</span>
              </button>
            </div>

            <p className="mg-sl-limit-note">
              {shufflesLeft <= 0
                ? `All ${MAX_SAMPLE_SHUFFLES} sample shuffles used. Open ${readerName}'s edition above to read today's paper.`
                : `Want to see a different profession? Randomize up to ${shufflesLeft} more ${
                    shufflesLeft === 1 ? "time" : "times"
                  }.`}
            </p>

            {onSkipToPersonalSetup && (
              <div className="mg-sl-alt-row">
                <button
                  type="button"
                  className="link-quiet"
                  onClick={onSkipToPersonalSetup}
                >
                  Or skip samples and build your own paper in 2 sentences →
                </button>
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  // Option B: Copy-Editor's Red-Pencil Pass Reveal (holds on final screen with Ready CTA)
  return (
    <div
      className={`mg-pen-overlay ${zoomingOut ? "is-zooming" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Tailoring ${readerName}'s Morning Edition`}
    >
      <button type="button" className="mg-pen-skip" onClick={handleOpenPaper}>
        Skip →
      </button>

      <div className="mg-pen-sheet">
        <div className="mg-pen-mast">
          <h1 className="mg-pen-title">THE MORNING GAZETTE</h1>
          <svg className="mg-pen-svg" viewBox="0 0 520 18" preserveAspectRatio="none" aria-hidden="true">
            <path
              className={`mg-pen-stroke ${penDrawn ? "is-drawn" : ""}`}
              d="M 12 11 Q 140 5, 265 10 T 508 9"
            />
          </svg>
          <div className="mg-pen-circ">
            {readyVisible
              ? `CIRCULATION: 1 · READY FOR ${readerName.toUpperCase()}`
              : `CIRCULATION: 1 · EDITING FOR ${readerName.toUpperCase()}…`}
          </div>
        </div>

        <p className="mg-pen-bio">
          Connecting today&apos;s 24-hour news pool for{" "}
          <span className={`mg-pen-mark ${marksLit >= 1 ? "is-marked" : ""}`}>{readerName}</span> —{" "}
          <span className={`mg-pen-mark ${marksLit >= 2 ? "is-marked" : ""}`}>
            {roleLine || demo.title}
          </span>
          {primaryCity ? (
            <>
              {" "}
              in{" "}
              <span className={`mg-pen-mark ${marksLit >= 3 ? "is-marked" : ""}`}>
                {primaryCity}
              </span>
            </>
          ) : null}
          {tiesLabel ? (
            <>
              , with ties to{" "}
              <span className={`mg-pen-mark ${marksLit >= 4 ? "is-marked" : ""}`}>
                {tiesLabel}
              </span>
            </>
          ) : null}
          .
        </p>

        <div className="mg-pen-notes">
          {sectionNotes.map((note, idx) => (
            <div
              key={note.k}
              className={`mg-pen-note ${notesLit >= idx + 1 ? "is-in" : ""}`}
            >
              <strong>{note.k}</strong>
              <span>{note.t}</span>
            </div>
          ))}
        </div>

        <div className={`mg-pen-ready-wrap ${readyVisible ? "is-visible" : ""}`}>
          <button type="button" className="mg-pen-ready-btn" onClick={handleOpenPaper}>
            {readerName}&apos;s Personal Morning Edition Is Ready →
          </button>
        </div>
      </div>
    </div>
  );
};
