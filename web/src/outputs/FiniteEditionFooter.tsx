import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Blueprint, Edition } from "../schema/blueprint";
import { encodeBlueprintPresetUrl } from "../personalize/sharePreset";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface FiniteEditionFooterProps {
  edition: Edition;
  blueprint?: Blueprint;
  isPersonalized: boolean;
  onOpenPersonalize: () => void;
  onOpenDesk: () => void;
}

function formatClockHHMM(iso?: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function getNextEditionSchedule(now: Date = new Date()): {
  currentWindow: "Morning" | "Evening";
  nextLabel: string;
} {
  const hour = now.getHours();
  if (hour < 17) {
    return {
      currentWindow: "Morning",
      nextLabel: "Next refresh: Evening Edition (refreshed twice daily).",
    };
  }
  return {
    currentWindow: "Evening",
    nextLabel: "Next refresh: Tomorrow's Morning Edition (refreshed twice daily).",
  };
}

function getSafeMastheadReaderName(edition: Edition): string {
  const cleaned =
    edition.reader_name && !/^reader$/i.test(edition.reader_name.trim())
      ? edition.reader_name.trim()
      : "";
  if (edition.is_demo) {
    return cleaned || "Personal Edition";
  }
  const raw = cleaned || "You";
  // Share card uses first name only so personal/company details never leak
  const firstToken = raw.split(/[\s(]/)[0]?.trim();
  return firstToken || "You";
}

function getTopHeadlines(edition: Edition): string[] {
  const out: string[] = [];
  if (edition.editors_brief?.headline) {
    out.push(edition.editors_brief.headline.trim());
  }
  for (const sec of edition.sections || []) {
    if (sec.kind !== "news") continue;
    const lead = sec.articles?.[0];
    const title = (lead?.box_headline || lead?.title || sec.editorial_headline || "").trim();
    if (title && !out.includes(title)) {
      out.push(title);
    }
    if (out.length >= 3) break;
  }
  return out.slice(0, 3);
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number
): number {
  const words = text.split(/\s+/);
  let line = "";
  let lineCount = 0;
  let currY = y;

  for (let i = 0; i < words.length; i++) {
    const test = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(test).width > maxWidth && line) {
      lineCount += 1;
      if (lineCount >= maxLines) {
        ctx.fillText(`${line.slice(0, Math.max(0, line.length - 1))}…`, x, currY);
        return currY + lineHeight;
      }
      ctx.fillText(line, x, currY);
      line = words[i];
      currY += lineHeight;
    } else {
      line = test;
    }
  }
  if (line) {
    ctx.fillText(line, x, currY);
    currY += lineHeight;
  }
  return currY;
}

function renderShareCardCanvas(edition: Edition, headlines: string[]): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  // Newsprint background
  ctx.fillStyle = "#f6f3eb";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Outer editorial frame
  ctx.strokeStyle = "#1a1917";
  ctx.lineWidth = 4;
  ctx.strokeRect(48, 48, canvas.width - 96, canvas.height - 96);

  // Top dateline
  ctx.fillStyle = "#5c574f";
  ctx.font = "600 24px Georgia, serif";
  ctx.textAlign = "center";
  const readerLabel = getSafeMastheadReaderName(edition);
  ctx.fillText(
    `CIRCULATION: 1  ·  EDITED FOR ${readerLabel.toUpperCase()}`,
    canvas.width / 2,
    118
  );

  // Masthead
  ctx.fillStyle = "#141413";
  ctx.font = "700 68px Georgia, serif";
  ctx.fillText("THE MORNING GAZETTE", canvas.width / 2, 200);

  // Date
  ctx.fillStyle = "#4a463f";
  ctx.font = "italic 28px Georgia, serif";
  ctx.fillText(edition.date_display || edition.date, canvas.width / 2, 248);

  // Double rule
  ctx.strokeStyle = "#141413";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(96, 282);
  ctx.lineTo(canvas.width - 96, 282);
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(96, 292);
  ctx.lineTo(canvas.width - 96, 292);
  ctx.stroke();

  // Top 3 front-page headlines
  ctx.textAlign = "left";
  let y = 368;
  headlines.forEach((headline, idx) => {
    ctx.fillStyle = "#7a5230";
    ctx.font = "700 22px system-ui, -apple-system, sans-serif";
    ctx.fillText(idx === 0 ? "LEAD STORY" : `FRONT PAGE · ${idx + 1}`, 104, y);
    y += 46;

    ctx.fillStyle = "#141413";
    ctx.font = idx === 0 ? "700 44px Georgia, serif" : "700 34px Georgia, serif";
    y = drawWrappedText(ctx, headline, 104, y, canvas.width - 208, idx === 0 ? 54 : 44, 3);
    y += 38;

    if (idx < headlines.length - 1) {
      ctx.strokeStyle = "#d5cfc2";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(104, y - 14);
      ctx.lineTo(canvas.width - 104, y - 14);
      ctx.stroke();
      y += 26;
    }
  });

  // Finite edition footer badge
  ctx.strokeStyle = "#141413";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(96, 1140);
  ctx.lineTo(canvas.width - 96, 1140);
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.fillStyle = "#141413";
  ctx.font = "700 32px Georgia, serif";
  ctx.fillText("Edition finished. Feed: ended.", canvas.width / 2, 1200);

  ctx.fillStyle = "#5c574f";
  ctx.font = "500 24px system-ui, -apple-system, sans-serif";
  ctx.fillText("A daily newspaper edited for one reader.", canvas.width / 2, 1246);

  return canvas;
}

export const FiniteEditionFooter: React.FC<FiniteEditionFooterProps> = ({
  edition,
  blueprint,
  isPersonalized,
  onOpenPersonalize,
  onOpenDesk,
}) => {
  const shareDialogRef = useRef<HTMLDialogElement | null>(null);
  const shareTitleId = useId();
  const [shareOpen, setShareOpen] = useState(false);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showInstallHint, setShowInstallHint] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [copiedDeskLink, setCopiedDeskLink] = useState(false);

  const schedule = useMemo(() => getNextEditionSchedule(), []);
  const headlines = useMemo(() => getTopHeadlines(edition), [edition]);
  const safeReader = useMemo(() => getSafeMastheadReaderName(edition), [edition]);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setInstalled(true);
      setInstallPrompt(null);
      setShowInstallHint(false);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  useEffect(() => {
    const dialog = shareDialogRef.current;
    if (!dialog) return;
    if (shareOpen) {
      if (!dialog.open) dialog.showModal();
      setShareStatus(null);
    } else if (dialog.open) {
      dialog.close();
    }
  }, [shareOpen]);

  useEffect(() => {
    const dialog = shareDialogRef.current;
    if (!dialog) return;
    const onClose = () => {
      dialog.returnValue = "";
      setShareOpen(false);
    };
    dialog.addEventListener("close", onClose);
    return () => dialog.removeEventListener("close", onClose);
  }, []);

  const handleInstallHomeScreen = async () => {
    if (installPrompt) {
      try {
        await installPrompt.prompt();
        const choice = await installPrompt.userChoice;
        if (choice.outcome === "accepted") {
          setInstalled(true);
        }
        setInstallPrompt(null);
        return;
      } catch {
        // Fallback to manual hint
      }
    }
    setShowInstallHint((v) => !v);
  };

  const handleShareImageOrDownload = async () => {
    const canvas = renderShareCardCanvas(edition, headlines);
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/png")
      );
      if (!blob) throw new Error("Canvas export failed");

      const file = new File([blob], `morning-gazette-${edition.date}.png`, {
        type: "image/png",
      });

      if (
        typeof navigator !== "undefined" &&
        typeof navigator.share === "function" &&
        typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [file] })
      ) {
        await navigator.share({
          title: "The Morning Gazette · Circulation: 1",
          text: `My front page today (${edition.date_display || edition.date}). Edition finished. Feed: ended.`,
          files: [file],
        });
        setShareStatus("✓ Shared your front page.");
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `morning-gazette-${edition.date}.png`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setShareStatus("✓ Downloaded front-page card (PNG) — ready for WhatsApp, Instagram, or X.");
    } catch {
      setShareStatus("Could not generate image automatically — you can copy the text card below.");
    }
  };

  const handleCopyTextCard = async () => {
    const text = [
      `THE MORNING GAZETTE · Circulation: 1`,
      `Edited for ${safeReader} · ${edition.date_display || edition.date}`,
      "",
      ...headlines.map((h, i) => `${i + 1}. ${h}`),
      "",
      "Edition finished. Feed: ended.",
      typeof window !== "undefined" ? `${window.location.origin}${window.location.pathname}` : "",
    ]
      .filter((line) => line !== undefined)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setShareStatus("✓ Copied front-page card to clipboard.");
    } catch {
      setShareStatus("Clipboard unavailable on this browser.");
    }
  };

  const handleCopyDeskLink = async () => {
    try {
      const url =
        isPersonalized && blueprint
          ? encodeBlueprintPresetUrl(blueprint, {
              anonymizeName: false,
              includeCities: true,
              includeWatchlist: true,
            })
          : `${window.location.origin}${window.location.pathname}`;
      await navigator.clipboard.writeText(url);
      setCopiedDeskLink(true);
      window.setTimeout(() => setCopiedDeskLink(false), 2600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <section className="finite-ending-card no-print" aria-label="End of today's edition">
      <div className="finite-ending-rule" aria-hidden="true">
        <span>■ FINIS ■</span>
      </div>

      <h2 className="finite-ending-title">You finished today&apos;s edition.</h2>
      <p className="finite-ending-schedule">
        <strong>{schedule.nextLabel}</strong> No pull-to-refresh. Your feed ends here.
      </p>

      {/* Two gentle offers, in order */}
      <div className="finite-offers-grid">
        <div className="finite-offer-box">
          <div className="kicker" style={{ marginBottom: 4 }}>
            1 · Word of Mouth
          </div>
          <p className="finite-offer-desc">
            Share today&apos;s front page card — masthead, Circulation: 1, and top 3 headlines. Never
            shares your profile or resume.
          </p>
          <button
            type="button"
            className="btn btn-dark"
            onClick={() => setShareOpen(true)}
          >
            Share Your Front Page →
          </button>
        </div>

        <div className="finite-offer-box">
          <div className="kicker" style={{ marginBottom: 4 }}>
            2 · Delivery, Not an App
          </div>
          <p className="finite-offer-desc">
            Keep it on your home screen — Morning &amp; Evening editions refreshed twice daily and
            readable offline. Stored locally in this browser (no cross-device cloud sync).
          </p>
          {(edition.compiled_at || edition.pool_generated_at) && (
            <p className="finite-install-hint" style={{ marginTop: 4, marginBottom: 8 }}>
              {[
                edition.compiled_at && formatClockHHMM(edition.compiled_at)
                  ? `Edition compiled ${formatClockHHMM(edition.compiled_at)}`
                  : "",
                edition.pool_generated_at && formatClockHHMM(edition.pool_generated_at)
                  ? `News wire updated ${formatClockHHMM(edition.pool_generated_at)}`
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          <button
            type="button"
            className="btn"
            disabled={installed}
            onClick={() => void handleInstallHomeScreen()}
          >
            {installed ? "✓ On Your Home Screen" : "Keep It on Your Home Screen"}
          </button>
          {showInstallHint && (
            <p className="finite-install-hint">
              On iPhone Safari: tap <strong>Share (↑)</strong> →{" "}
              <strong>Add to Home Screen</strong>. On Android Chrome: tap <strong>⋮</strong> →{" "}
              <strong>Add to Home screen</strong>.
            </p>
          )}
        </div>
      </div>

      {/* Later, on laptop: Editor's Desk handoff */}
      <div className="finite-desk-handoff">
        <span className="finite-desk-copy">
          <strong>Later, on your laptop:</strong> tune sections, resume, free API key &amp; Kindle
          at the Editor&apos;s Desk.
        </span>
        <div className="finite-desk-actions">
          {edition.is_demo && (
            <button type="button" className="btn btn-sm btn-dark" onClick={onOpenPersonalize}>
              Make It Yours (30s) →
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={() => void handleCopyDeskLink()}>
            {copiedDeskLink ? "✓ Desk Link Copied" : "Copy Link for Laptop"}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenDesk}>
            Open Editor&apos;s Desk →
          </button>
        </div>
      </div>
      <div
        style={{
          marginTop: 12,
          textAlign: "center",
          fontSize: "0.78rem",
          color: "var(--ink-soft)",
        }}
      >
        <a href="./privacy.html" target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>
          Privacy Policy
        </a>{" "}
        ·{" "}
        <a href="./terms.html" target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>
          Terms of Use
        </a>
      </div>

      {/* Native <dialog> Front-Page Share Card Preview */}
      <dialog
        ref={shareDialogRef}
        className="share-card-dialog"
        aria-labelledby={shareTitleId}
        {...({ closedby: "any" } as Record<string, string>)}
      >
        <div className="share-card-dialog-inner">
          <div className="quick-sheet-header">
            <h1 id={shareTitleId} className="quick-sheet-title">
              Your Front Page Card
            </h1>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Close share card"
              onClick={() => shareDialogRef.current?.close()}
            >
              ✕
            </button>
          </div>

          <div className="share-card-preview">
            <div className="share-card-kicker">
              CIRCULATION: 1 · EDITED FOR {safeReader.toUpperCase()}
            </div>
            <div className="share-card-masthead">THE MORNING GAZETTE</div>
            <div className="share-card-date">{edition.date_display || edition.date}</div>
            <ol className="share-card-headlines">
              {headlines.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ol>
            <div className="share-card-finis">Edition finished. Feed: ended.</div>
          </div>

          <p className="quick-sheet-micro" style={{ margin: "8px 0 12px" }}>
            Privacy check: shares only your masthead and top 3 headlines — never your profile,
            company, or resume.
          </p>

          {shareStatus && (
            <div className="status-banner" style={{ marginBottom: 10 }}>
              {shareStatus}
            </div>
          )}

          <div className="quick-sheet-actions">
            <button
              type="button"
              className="btn btn-dark"
              onClick={() => void handleShareImageOrDownload()}
            >
              Share / Save Card (PNG)
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleCopyTextCard()}
            >
              Copy Text Card
            </button>
          </div>
        </div>
      </dialog>
    </section>
  );
};
