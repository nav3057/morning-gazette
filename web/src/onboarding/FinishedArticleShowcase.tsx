import React, { useCallback, useEffect, useRef, useState } from "react";
import type { DemoOption } from "../personalize/studioPresets";
import "../styles/finishedArticleShowcase.css";

export interface FinishedArticleShowcaseProps {
  demos: DemoOption[];
  busy: boolean;
  onOpenDemo: (demo: DemoOption) => void;
}

type ShowcaseVersionId =
  | "lead-brief"
  | "research-paper"
  | "podcast-pulse"
  | "anti-bubble-audio";

interface ShowcaseTabMeta {
  id: ShowcaseVersionId;
  num: string;
  tabLabel: string;
  fullTitle: string;
  demoId: string;
  fallbackPersona: string;
}

const SHOWCASE_VERSIONS: ShowcaseTabMeta[] = [
  {
    id: "lead-brief",
    num: "01",
    tabLabel: "Lead Brief",
    fullTitle: "01 · Lead Brief — Semiconductor & Systems Desk",
    demoId: "semiconductor-engineer",
    fallbackPersona: "Semiconductor Engineer",
  },
  {
    id: "research-paper",
    num: "02",
    tabLabel: "Journal",
    fullTitle: "02 · Research Paper — Biotech / PhD Depth",
    demoId: "biotech-researcher",
    fallbackPersona: "Biotech Researcher",
  },
  {
    id: "podcast-pulse",
    num: "03",
    tabLabel: "Podcast",
    fullTitle: "03 · Podcast Pulse — AI Founder / Frontier Tech",
    demoId: "ai-founder",
    fallbackPersona: "AI Founder",
  },
  {
    id: "anti-bubble-audio",
    num: "04",
    tabLabel: "Anti-Bubble",
    fullTitle: "04 · Anti-Bubble + Audio — Global Calm Discovery",
    demoId: "semiconductor-engineer",
    fallbackPersona: "Semiconductor Engineer",
  },
];

const CYCLE_MS = 7000;

const WAVEFORM_BARS = [
  { height: 0.42, delay: "0ms", duration: "1.9s" },
  { height: 0.78, delay: "160ms", duration: "2.2s" },
  { height: 0.56, delay: "320ms", duration: "1.8s" },
  { height: 0.96, delay: "90ms", duration: "2.4s" },
  { height: 0.64, delay: "260ms", duration: "2.0s" },
  { height: 0.88, delay: "410ms", duration: "2.3s" },
  { height: 0.48, delay: "190ms", duration: "1.85s" },
  { height: 0.74, delay: "350ms", duration: "2.15s" },
  { height: 0.38, delay: "120ms", duration: "2.05s" },
];

export const FinishedArticleShowcase: React.FC<FinishedArticleShowcaseProps> = ({
  demos,
  busy,
  onOpenDemo,
}) => {
  const [activeIdx, setActiveIdx] = useState(0);
  const [cycleTick, setCycleTick] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [manualPaused, setManualPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const remainingMsRef = useRef<number>(CYCLE_MS);
  const startedAtRef = useRef<number>(Date.now());

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  const isPaused = hovered || focusWithin || manualPaused || reducedMotion;

  // Reset full slide duration whenever a new version becomes active
  useEffect(() => {
    remainingMsRef.current = CYCLE_MS;
    startedAtRef.current = Date.now();
  }, [activeIdx, cycleTick]);

  // Synchronized pause/resume auto-cycle matching the CSS hairline progress bar
  useEffect(() => {
    if (isPaused) {
      const elapsed = Date.now() - startedAtRef.current;
      remainingMsRef.current = Math.max(250, remainingMsRef.current - elapsed);
      return;
    }

    startedAtRef.current = Date.now();
    const timerId = window.setTimeout(() => {
      remainingMsRef.current = CYCLE_MS;
      setActiveIdx((prev) => (prev + 1) % SHOWCASE_VERSIONS.length);
      setCycleTick((c) => c + 1);
    }, remainingMsRef.current);

    return () => window.clearTimeout(timerId);
  }, [isPaused, activeIdx, cycleTick]);

  const selectVersion = useCallback((idx: number) => {
    remainingMsRef.current = CYCLE_MS;
    startedAtRef.current = Date.now();
    setActiveIdx(idx);
    setCycleTick((c) => c + 1);
  }, []);

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") {
      nextIdx = (idx + 1) % SHOWCASE_VERSIONS.length;
    } else if (e.key === "ArrowLeft") {
      nextIdx = (idx - 1 + SHOWCASE_VERSIONS.length) % SHOWCASE_VERSIONS.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = SHOWCASE_VERSIONS.length - 1;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      selectVersion(nextIdx);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  const activeVersion = SHOWCASE_VERSIONS[activeIdx];
  const matchedDemo =
    demos.find((d) => d.id === activeVersion.demoId) ?? demos[0] ?? null;
  const personaLabel = matchedDemo?.title || activeVersion.fallbackPersona;

  const handleFocus = (e: React.FocusEvent<HTMLElement>) => {
    try {
      if ((e.target as HTMLElement)?.matches?.(":focus-visible")) {
        setFocusWithin(true);
      }
    } catch {
      // Ignore environments without :focus-visible support
    }
  };

  return (
    <section
      className={`fas-root ${isPaused ? "is-paused" : ""}`}
      aria-label="Finished Morning Gazette article showcase"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={() => setFocusWithin(false)}
      onFocus={handleFocus}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setFocusWithin(false);
        }
      }}
    >
      {/* Top Control Bar + 4-Format Tab Switcher */}
      <div className="fas-header">
        <div className="fas-header-top">
          <div className="fas-header-label">
            <span className="fas-live-dot" aria-hidden="true" />
            <span className="fas-kicker">Inside a Finished Morning Edition</span>
          </div>

          <div className="fas-header-controls">
            <span className="fas-page-counter" aria-hidden="true">
              {activeVersion.num} / 04
            </span>
            <button
              type="button"
              className="fas-pause-btn"
              onClick={() => setManualPaused((v) => !v)}
              aria-pressed={manualPaused}
              aria-label={
                manualPaused
                  ? "Play automatic article preview rotation"
                  : "Pause automatic article preview rotation"
              }
            >
              <span className="fas-pause-icon" aria-hidden="true">
                {manualPaused ? (
                  <svg viewBox="0 0 12 12" width="10" height="10" fill="currentColor">
                    <path d="M3 2.2v7.6L9.8 6 3 2.2Z" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 12 12" width="10" height="10" fill="currentColor">
                    <rect x="2.5" y="2.2" width="2.4" height="7.6" rx="0.4" />
                    <rect x="7.1" y="2.2" width="2.4" height="7.6" rx="0.4" />
                  </svg>
                )}
              </span>
              <span>{manualPaused ? "Play" : "Pause"}</span>
            </button>
          </div>
        </div>

        <div
          className="fas-tablist"
          role="tablist"
          aria-label="Finished article formats"
        >
          {SHOWCASE_VERSIONS.map((ver, idx) => {
            const selected = idx === activeIdx;
            return (
              <button
                key={ver.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`fas-tab-${ver.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`fas-panel-${ver.id}`}
                tabIndex={selected ? 0 : -1}
                className={`fas-tab ${selected ? "is-active" : ""}`}
                title={ver.fullTitle}
                onClick={() => selectVersion(idx)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                <span className="fas-tab-num">{ver.num}</span>
                <span className="fas-tab-label">{ver.tabLabel}</span>
                {selected && (
                  <span
                    key={`progress-${activeIdx}-${cycleTick}`}
                    className="fas-tab-progress"
                    style={{ animationDuration: `${CYCLE_MS}ms` }}
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tactile Layered Newsprint Stack + Active Finished Sheet */}
      <div className="fas-stack-wrap">
        <div className="fas-stack-sheet fas-stack-sheet-back" aria-hidden="true" />
        <div className="fas-stack-sheet fas-stack-sheet-mid" aria-hidden="true" />

        <article
          id={`fas-panel-${activeVersion.id}`}
          role="tabpanel"
          aria-labelledby={`fas-tab-${activeVersion.id}`}
          aria-live="off"
          className="fas-sheet"
        >
          {/* Letterpress Galley Ink-Sweep */}
          <div
            key={`sweep-${activeVersion.id}-${cycleTick}`}
            className="fas-galley-sweep"
            aria-hidden="true"
          />

          <div
            key={`body-${activeVersion.id}-${cycleTick}`}
            className="fas-sheet-body"
          >
            {/* ==================== VERSION 1: LEAD BRIEF ==================== */}
            {activeVersion.id === "lead-brief" && (
              <>
                <header className="fas-folio-strip fas-stagger-1">
                  <span className="fas-folio-group">FREMONT · 61°F</span>
                  <span className="fas-folio-brand">THE MORNING GAZETTE</span>
                  <span className="fas-folio-group">FRONT PAGE · 4-MIN READ</span>
                </header>

                <div className="fas-corr-bar fas-stagger-1">
                  <span className="fas-corr-pill">CORROBORATED · 3 SOURCES</span>
                  <span className="fas-corr-sources">FT · SEMIANALYSIS · NIKKEI</span>
                </div>

                <h3 className="fas-headline fas-stagger-2">
                  High-NA EUV Arrives, Yet Advanced Packaging Still Sets the Ceiling on AI Silicon
                </h3>

                <p className="fas-lede fas-stagger-3">
                  As leading foundries qualify first-wave 2nm Gate-All-Around lines, tool delivery
                  schedules point to CoWoS interposer supply and HBM4 thermal-compression
                  bonding—not lithography—as the binding constraint through late 2026. Equipment
                  budgets are quietly tilting toward atomic-layer deposition and hybrid-bonding
                  chambers that lift die-to-wafer yields where transistor shrink slows.
                </p>

                <div className="fas-callout fas-stagger-4">
                  <div className="fas-callout-title">WHY IT MATTERS TO YOUR BEAT</div>
                  <ul className="fas-callout-list">
                    <li>
                      Etch and deposition steps per wafer rise ~18% on GAA plus backside power,
                      cushioning WFE demand even if trailing-node capex softens.
                    </li>
                    <li>
                      Watch Q3 substrate and test-handler lead times for the earliest read on
                      next-generation accelerator ramp schedules.
                    </li>
                  </ul>
                </div>

                <div className="fas-bottom-strip fas-stagger-4">
                  <span className="fas-strip-label">WATCHLIST</span>
                  <div className="fas-ticker-row" aria-label="Tracked watchlist symbols">
                    {["$LRCX", "$ASML", "$TSM", "$KLAC"].map((ticker) => (
                      <span key={ticker} className="fas-ticker-chip">
                        {ticker}
                      </span>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* ==================== VERSION 2: RESEARCH PAPER ==================== */}
            {activeVersion.id === "research-paper" && (
              <>
                <header className="fas-folio-strip fas-stagger-1">
                  <span className="fas-folio-group">CAMBRIDGE, MA</span>
                  <span className="fas-folio-group">DEEP RESEARCH DEPTH</span>
                  <span className="fas-folio-group">3-MIN READ</span>
                </header>

                <div className="fas-badge-line fas-stagger-1">
                  <span className="fas-journal-pill">NATURE COMMUNICATIONS · PEER REVIEWED</span>
                  <span className="fas-meta-tag">PRIMARY PAPER · OPEN ACCESS</span>
                </div>

                <div className="fas-stagger-2">
                  <h3 className="fas-headline fas-headline-paper">
                    De Novo Allosteric Binder Design Unlocks Previously Undruggable Kinase Pockets
                  </h3>
                  <p className="fas-paper-byline">
                    Chen, Al-Mansoor, Lindqvist et al. — Computational Protein Design Group · Vol. 17
                  </p>
                </div>

                <dl className="fas-research-grid fas-stagger-3">
                  <div className="fas-research-row">
                    <dt className="fas-research-label">METHOD</dt>
                    <dd className="fas-research-text">
                      Diffusion-guided backbone sampling paired with yeast-surface display screened
                      48,000 miniproteins against an inactive DFG-out allosteric pocket.
                    </dd>
                  </div>
                  <div className="fas-research-row">
                    <dt className="fas-research-label">KEY FINDING</dt>
                    <dd className="fas-research-text">
                      Top binders reached sub-nanomolar selectivity across a 370-kinase panel and
                      suppressed resistant oncogenic signaling in human organoid models.
                    </dd>
                  </div>
                  <div className="fas-research-row">
                    <dt className="fas-research-label">CAVEAT / LIMITS</dt>
                    <dd className="fas-research-text">
                      Pharmacokinetics remain unvalidated beyond murine plasma stability;
                      immunogenicity of synthetic scaffolds awaits primate testing.
                    </dd>
                  </div>
                </dl>

                <div className="fas-bottom-strip fas-stagger-4">
                  <div className="fas-tag-row">
                    <span className="fas-pill-tag">Primary PDF link</span>
                    <span className="fas-pill-tag">On-demand Deep Dive</span>
                    <span className="fas-pill-tag">Calibrated to PhD depth</span>
                  </div>
                </div>
              </>
            )}

            {/* ==================== VERSION 3: PODCAST PULSE ==================== */}
            {activeVersion.id === "podcast-pulse" && (
              <>
                <header className="fas-folio-strip fas-stagger-1">
                  <span className="fas-folio-group">PODCAST PULSE · ONE-PAGER</span>
                  <span className="fas-folio-group">33 CURATED SHOWS</span>
                </header>

                <figure className="fas-quote-block fas-stagger-2">
                  <span className="fas-quote-mark" aria-hidden="true">
                    “
                  </span>
                  <blockquote className="fas-quote-text">
                    Distribution and stateful workflow lock-in now outlast every ninety-day frontier
                    model lead—durable margin shifts to whoever owns verification loops.
                  </blockquote>
                  <figcaption className="fas-quote-attr">
                    <strong>Dwarkesh Podcast · Latent Space</strong> — Frontier Systems &amp; Inference Desk
                  </figcaption>
                </figure>

                <div className="fas-debates-wrap fas-stagger-3">
                  <div className="fas-debates-head">
                    <span className="fas-kicker">SHARPEST DEBATES &amp; TAKES</span>
                    <span className="fas-debates-sub">2-hour episodes → 90-second synthesis</span>
                  </div>

                  <div className="fas-debates-list">
                    <div className="fas-debate-card">
                      <span className="fas-debate-num" aria-hidden="true">
                        01
                      </span>
                      <div className="fas-debate-body">
                        <div className="fas-debate-meta">
                          <span className="fas-debate-show">Dwarkesh Podcast</span>
                          <span className="fas-debate-stance">Test-Time Scaling</span>
                        </div>
                        <p className="fas-debate-text">
                          Verifier-guided search scales faster than pre-training; small domain
                          models with reasoning budgets will compress monolithic API pricing.
                        </p>
                      </div>
                    </div>

                    <div className="fas-debate-card">
                      <span className="fas-debate-num" aria-hidden="true">
                        02
                      </span>
                      <div className="fas-debate-body">
                        <div className="fas-debate-meta">
                          <span className="fas-debate-show">Latent Space</span>
                          <span className="fas-debate-stance">Counter-Take: Infra Gravity</span>
                        </div>
                        <p className="fas-debate-text">
                          Enterprise deployments hit memory-bandwidth and latency ceilings first—KV-cache
                          routing and quantization still govern unit economics today.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="fas-bottom-strip fas-stagger-4">
                  <span className="fas-strip-label">TRACKED VOICES</span>
                  <div className="fas-tag-row">
                    <span className="fas-voice-chip">Inference Economics</span>
                    <span className="fas-voice-chip">Open Weights</span>
                    <span className="fas-voice-chip">Systems Infra</span>
                  </div>
                </div>
              </>
            )}

            {/* ==================== VERSION 4: ANTI-BUBBLE + AUDIO ==================== */}
            {activeVersion.id === "anti-bubble-audio" && (
              <>
                <header className="fas-folio-strip fas-stagger-1">
                  <span className="fas-folio-group">GLOBAL CALM DISCOVERY</span>
                  <span className="fas-folio-group">1 LOCKED SLOT PER SECTION</span>
                </header>

                <div className="fas-bubble-banner fas-stagger-1">
                  <span className="fas-bubble-pill">
                    <svg
                      viewBox="0 0 14 14"
                      width="11"
                      height="11"
                      fill="none"
                      aria-hidden="true"
                      className="fas-lock-svg"
                    >
                      <rect
                        x="3"
                        y="6.2"
                        width="8"
                        height="5.8"
                        rx="1"
                        stroke="currentColor"
                        strokeWidth="1.35"
                      />
                      <path
                        d="M4.8 6.2V4.7a2.2 2.2 0 0 1 4.4 0v1.5"
                        stroke="currentColor"
                        strokeWidth="1.35"
                      />
                    </svg>
                    OUTSIDE YOUR BUBBLE · LOCKED SLOT
                  </span>
                  <p className="fas-bubble-explain">
                    Every section guarantees one immutable cross-domain story—protecting
                    serendipity from algorithmic tunnel vision.
                  </p>
                </div>

                <div className="fas-stagger-2">
                  <div className="fas-feature-kicker">MARITIME INFRASTRUCTURE · YOKOHAMA &amp; KOBE</div>
                  <h3 className="fas-headline">
                    How Japan’s Regional Ports Automated Night-Shift Container Cranes Without New Berths
                  </h3>
                </div>

                <p className="fas-lede fas-stagger-3">
                  Facing acute coastal labor shortages, mid-sized Japanese harbors retrofitted
                  existing gantry cranes with millimeter-wave sway dampening and remote consoles
                  shared across three bays. Vessel turnaround fell 22% overnight while dockside
                  noise dropped enough to reopen adjacent waterfront walkways after dusk.
                </p>

                <div className="fas-delivery-strip fas-stagger-4">
                  <div className="fas-delivery-head">
                    <span className="fas-kicker">SAME EDITION, EVERY FORMAT</span>
                    <span className="fas-delivery-note">Finite · Zero infinite scroll</span>
                  </div>

                  <div className="fas-delivery-bar">
                    <div className="fas-audio-chip">
                      <span className="fas-waveform" aria-hidden="true">
                        {WAVEFORM_BARS.map((bar, i) => (
                          <span
                            key={i}
                            className="fas-wave-bar"
                            style={
                              {
                                "--fas-bar-h": bar.height,
                                animationDelay: bar.delay,
                                animationDuration: bar.duration,
                              } as React.CSSProperties
                            }
                          />
                        ))}
                      </span>
                      <span className="fas-audio-label">5-Min Morning Audio</span>
                      <span className="fas-audio-time">05:12</span>
                    </div>

                    <span className="fas-format-badge">
                      <svg
                        viewBox="0 0 14 14"
                        width="12"
                        height="12"
                        fill="none"
                        aria-hidden="true"
                      >
                        <rect
                          x="2.4"
                          y="1.6"
                          width="9.2"
                          height="10.8"
                          rx="1.1"
                          stroke="currentColor"
                          strokeWidth="1.25"
                        />
                        <path
                          d="M4.6 4.4h4.8M4.6 6.7h4.8M4.6 9h3.1"
                          stroke="currentColor"
                          strokeWidth="1.15"
                        />
                      </svg>
                      Kindle EPUB
                    </span>

                    <span className="fas-format-badge">
                      <svg
                        viewBox="0 0 14 14"
                        width="12"
                        height="12"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M3 1.8h5.5L11.2 4.5v7.7H3V1.8Z"
                          stroke="currentColor"
                          strokeWidth="1.25"
                        />
                        <path
                          d="M8.5 1.8v2.7h2.7M4.8 7h4.4M4.8 9.4h3.2"
                          stroke="currentColor"
                          strokeWidth="1.15"
                        />
                      </svg>
                      Print PDF
                    </span>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Compact Footer Bar */}
          <footer className="fas-footer">
            <span className="fas-privacy-note">
              <span className="fas-privacy-part">Built 100% locally in your browser</span>
              <span className="fas-privacy-sep" aria-hidden="true">·</span>
              <span className="fas-privacy-part">0 bytes uploaded</span>
            </span>
            {matchedDemo && (
              <button
                type="button"
                className="fas-demo-cta"
                disabled={busy}
                onClick={() => onOpenDemo(matchedDemo)}
              >
                {busy
                  ? "Opening sample edition…"
                  : `Open full ${personaLabel} sample edition →`}
              </button>
            )}
          </footer>
        </article>
      </div>
    </section>
  );
};
