import React from "react";

interface EditorialBackdropProps {
  /** Subtle pointer offset (-1..1), applied via CSS custom properties */
  parallaxX: number;
  parallaxY: number;
  /** Aligns subtle newsprint column rules with the wider desktop split intake layout */
  wide?: boolean;
}

const WATERMARK_LINE_A =
  "LOCAL-FIRST BROADSHEET · ZERO SERVER UPLOADS · PRIMARY JOURNALS · PODCAST PULSE · ANTI-ECHO-CHAMBER · KINDLE EPUB · FIVE-SCREEN BRIEF · ";
const WATERMARK_LINE_B =
  "CALM DAILY EDITION · PARSED ON YOUR HARDWARE · IEEE · NATURE · SCIENCE · ARXIV · NO ALGORITHMIC FEED · NO TRACKING · ";

/**
 * Ultra-subtle newsprint architectural backdrop:
 * faint broadsheet column guides, corner registration marks, and slow typographic drifts.
 * Strictly decorative (aria-hidden), GPU-composited, auto-disabled in e-ink & reduced-motion.
 */
export const EditorialBackdrop: React.FC<EditorialBackdropProps> = ({
  parallaxX,
  parallaxY,
  wide = false,
}) => {
  const style = {
    "--px": `${(parallaxX * 9).toFixed(2)}px`,
    "--py": `${(parallaxY * 7).toFixed(2)}px`,
  } as React.CSSProperties;

  return (
    <div className="ed-backdrop" style={style} aria-hidden="true">
      {/* Subtle broadsheet column rules */}
      <div className={`ed-backdrop-grid ${wide ? "is-wide" : ""}`}>
        <span className="ed-col-rule" />
        <span className="ed-col-rule" />
        <span className="ed-col-rule" />
        <span className="ed-col-rule" />
      </div>

      {/* Printing-press registration crop marks */}
      <span className="ed-reg-mark ed-reg-tl" />
      <span className="ed-reg-mark ed-reg-tr" />
      <span className="ed-reg-mark ed-reg-bl" />
      <span className="ed-reg-mark ed-reg-br" />

      {/* Ultra-faint slow-drifting letterpress typographic ribbons */}
      <div className="ed-watermark-band ed-watermark-top">
        <div className="ed-watermark-track">
          <span>{WATERMARK_LINE_A}</span>
          <span>{WATERMARK_LINE_A}</span>
        </div>
      </div>
      <div className="ed-watermark-band ed-watermark-bottom">
        <div className="ed-watermark-track ed-watermark-reverse">
          <span>{WATERMARK_LINE_B}</span>
          <span>{WATERMARK_LINE_B}</span>
        </div>
      </div>
    </div>
  );
};

interface PrintingPressBannerProps {
  title?: string;
  subtitle?: string;
  compact?: boolean;
}

/**
 * Calm letterpress galley indicator shown while compiling/printing a full edition.
 */
export const PrintingPressBanner: React.FC<PrintingPressBannerProps> = ({
  title = "Typesetting Today's Broadsheet",
  subtitle = "Ranking primary journals · synthesizing consensus · locking outside-your-bubble slot",
  compact = false,
}) => {
  return (
    <div
      className={`press-banner ${compact ? "is-compact" : ""} fade-in-up`}
      role="status"
      aria-live="polite"
    >
      <div className="press-galley-icon" aria-hidden="true">
        <span className="press-galley-line press-gl-1" />
        <span className="press-galley-line press-gl-2" />
        <span className="press-galley-line press-gl-3" />
        <span className="press-galley-roller" />
      </div>
      <div className="press-banner-copy">
        <div className="press-banner-title">{title}</div>
        <div className="press-banner-sub">{subtitle}</div>
      </div>
      <div className="press-progress-track" aria-hidden="true">
        <div className="press-progress-ink" />
      </div>
    </div>
  );
};
