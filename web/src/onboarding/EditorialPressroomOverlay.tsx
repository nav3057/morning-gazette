import React, { useEffect, useMemo, useState } from "react";
import type { Blueprint, BuildProgressEvent, Edition } from "../schema/blueprint";

export interface PressroomInputChannels {
  description: boolean;
  aiPrompt: boolean;
  resumePdf: boolean;
  quickBoosters: boolean;
}

export interface EditorialPressroomOverlayProps {
  readerName: string;
  blueprint?: Blueprint | null;
  inputChannels: PressroomInputChannels;
  events: BuildProgressEvent[];
  statusMessage: string;
  readyEdition: Edition | null;
  errorMessage: string | null;
  onEnterPaper: () => void;
  onCancel?: () => void;
}

function truncateText(text: string, maxLen = 88): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

export const EditorialPressroomOverlay: React.FC<EditorialPressroomOverlayProps> = ({
  readerName,
  blueprint,
  inputChannels,
  events,
  statusMessage,
  readyEdition,
  errorMessage,
  onEnterPaper,
  onCancel,
}) => {
  const [penDrawn, setPenDrawn] = useState(false);
  const [channelsLit, setChannelsLit] = useState(0);
  const [keywordsLit, setKeywordsLit] = useState(0);
  const [linksLit, setLinksLit] = useState(0);
  const [zoomingOut, setZoomingOut] = useState(false);
  const [typesetTick, setTypesetTick] = useState(0);

  const safeName = (readerName || blueprint?.profile.name || "You").trim() || "You";

  // Beat 1: Only channels the user actually provided (+ any explicit context event channels)
  const activeChannels = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (label: string) => {
      const clean = label.trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(clean);
    };
    if (inputChannels.description) add("Your Description");
    if (inputChannels.aiPrompt) add("AI Chat Context");
    if (inputChannels.resumePdf) add("Resume PDF · Local");
    if (inputChannels.quickBoosters) add("Quick Boosters");

    if (out.length === 0) {
      for (const ev of events) {
        if (ev.stage === "context" && Array.isArray(ev.channels)) {
          for (const ch of ev.channels) add(ch);
        }
      }
    }
    if (out.length === 0) {
      add("Your Description");
    }
    return out;
  }, [inputChannels, events]);

  // Beat 2A: Extracted keywords, cities & beats underlined in red pencil
  const capturedKeywords = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (kw?: string) => {
      const clean = (kw || "").trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(clean);
    };

    for (const ev of events) {
      if (ev.stage === "keywords" && Array.isArray(ev.keywords)) {
        for (const kw of ev.keywords) add(kw);
      }
    }

    if (blueprint) {
      for (const item of blueprint.profile.checklist_interests || []) add(item);
      for (const c of blueprint.profile.cities || []) {
        add(c.name.split(",")[0]?.trim() || c.name);
      }
      if (blueprint.profile.roots_country) add(blueprint.profile.roots_country);
      for (const b of blueprint.editorial.boost_entities || []) add(b);
      if (blueprint.profile.field && out.length < 4) add(blueprint.profile.field);
    }

    return out.slice(0, 10);
  }, [events, blueprint]);

  // Beat 2B: Locked exclusions (hard guardrails)
  const lockedExclusions = useMemo(() => {
    if (!blueprint?.editorial.mute_entities?.length) return [];
    return Array.from(new Set(blueprint.editorial.mute_entities.map((m) => m.trim()).filter(Boolean))).slice(
      0,
      6
    );
  }, [blueprint]);

  // Beat 2C: Hidden-dot connector lines (from live links events or derived from blueprint)
  const hiddenDotLinks = useMemo(() => {
    const out: Array<{ from: string; to: string; label: string }> = [];
    const seen = new Set<string>();
    const pushLink = (from: string, to: string, label: string) => {
      const f = from.trim();
      const t = to.trim();
      if (!f || !t || f.toLowerCase() === t.toLowerCase()) return;
      const key = `${f.toLowerCase()}::${t.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ from: f, to: t, label: label.trim() });
    };

    for (const ev of events) {
      if (ev.stage === "links" && Array.isArray(ev.links)) {
        for (const lk of ev.links) {
          pushLink(lk.from, lk.to, lk.label);
        }
      }
    }

    if (out.length === 0 && blueprint) {
      const primaryCity = blueprint.profile.cities?.[0]?.name.split(",")[0]?.trim() || "";
      const field = blueprint.profile.field || "";
      const roots = blueprint.profile.roots_country || "";
      const topInterest =
        blueprint.profile.checklist_interests?.[0] || blueprint.editorial.boost_entities?.[0] || "";
      const secondInterest =
        blueprint.profile.checklist_interests?.[1] || blueprint.editorial.boost_entities?.[1] || "";

      if (primaryCity && field) {
        pushLink(primaryCity, field, "Local × Core Beat");
      }
      if (field && roots) {
        pushLink(field, `${roots} Corridor`, "Home Ties");
      } else if (primaryCity && roots) {
        pushLink(primaryCity, `${roots} Corridor`, "Two Homes");
      }
      if (topInterest && secondInterest) {
        pushLink(topInterest, secondInterest, "Cross-Beat Signal");
      } else if (primaryCity && topInterest) {
        pushLink(primaryCity, topInterest, "Local Beat");
      }
    }

    return out.slice(0, 3);
  }, [events, blueprint]);

  // Beat 3A: Live incoming wire dispatches
  const wireItems = useMemo(() => {
    const items: Array<{ title: string; source: string; beat: string; location?: string }> = [];
    const seen = new Set<string>();
    for (const ev of events) {
      if (ev.stage === "wire_item" && ev.wireItem) {
        const key = `${ev.wireItem.source}::${ev.wireItem.title}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(ev.wireItem);
      }
    }
    if (items.length === 0 && readyEdition) {
      for (const sec of (readyEdition.sections || []).filter((s) => s.kind === "news")) {
        const lead = sec.articles?.[0];
        if (!lead) continue;
        items.push({
          title: lead.box_headline || lead.title,
          source: lead.source,
          beat: sec.title,
          location: sec.local_cities?.[0]?.split(",")[0]?.trim(),
        });
        if (items.length >= 4) break;
      }
    }
    return items.slice(-6);
  }, [events, readyEdition]);

  // Beat 3B: Live wire summary counters
  const wireStats = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev.stage === "wire_summary" && ev.stats) {
        return ev.stats;
      }
    }
    if (readyEdition?.coverage_receipt) {
      return {
        poolCount: readyEdition.coverage_receipt.pool_scanned_count,
        liveCount: readyEdition.coverage_receipt.live_fetched_count,
        filteredCount: readyEdition.coverage_receipt.excluded_filtered_count,
      };
    }
    return null;
  }, [events, readyEdition]);

  // Beat 4: Typesetting sections & Front Page headline
  const doneSectionSet = useMemo(() => {
    const set = new Set<string>();
    for (const ev of events) {
      if (ev.stage === "section_done" && ev.sectionTitle) {
        set.add(ev.sectionTitle.trim().toLowerCase());
      }
    }
    return set;
  }, [events]);

  const sectionStatuses = useMemo(() => {
    const list: Array<{ key: string; title: string; isOutsideBubble: boolean; isReady: boolean }> = [];
    const seen = new Set<string>();
    const pushSec = (key: string, title: string, isOutsideBubble: boolean, forceReady: boolean) => {
      const cleanTitle = title.trim();
      if (!cleanTitle) return;
      const norm = cleanTitle.toLowerCase();
      if (seen.has(norm)) return;
      seen.add(norm);
      const matchedDone =
        doneSectionSet.has(norm) ||
        Array.from(doneSectionSet).some(
          (d) => d.length >= 5 && (norm.startsWith(d) || d.startsWith(norm))
        );
      list.push({
        key,
        title: cleanTitle,
        isOutsideBubble,
        isReady: forceReady || Boolean(readyEdition) || matchedDone,
      });
    };

    if (readyEdition) {
      for (const sec of (readyEdition.sections || []).filter((s) => s.kind === "news")) {
        pushSec(
          sec.slug,
          sec.title,
          sec.slug === "outside_bubble" || Boolean(sec.is_outside_bubble_section),
          true
        );
      }
    } else {
      for (const sec of blueprint?.sections || []) {
        pushSec(
          sec.slug,
          sec.title,
          sec.slug === "outside_bubble" || Boolean(sec.is_outside_bubble_section),
          false
        );
      }
      for (const ev of events) {
        if (ev.stage === "section_done" && ev.sectionTitle) {
          pushSec(
            `ev-${ev.sectionTitle}`,
            ev.sectionTitle,
            ev.sectionTitle.toLowerCase().includes("outside your bubble"),
            true
          );
        }
      }
    }

    return list;
  }, [readyEdition, blueprint, events, doneSectionSet]);

  const frontHeadline = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].stage === "front_done" && events[i].frontHeadline) {
        return events[i].frontHeadline || "";
      }
    }
    return readyEdition?.editors_brief?.headline || "";
  }, [events, readyEdition]);

  const latestLiveMessage = useMemo(() => {
    if (errorMessage) return errorMessage;
    if (readyEdition) {
      const secs = (readyEdition.sections || []).filter((s) => s.kind === "news");
      const stories = secs.reduce((sum, s) => sum + (s.articles?.length || 0), 0);
      return `Press run complete — ${secs.length} curated sections · ${stories} stories ready for ${safeName}.`;
    }
    const lastEv = events[events.length - 1];
    return lastEv?.message || statusMessage || "Setting type and dialing your news wires…";
  }, [errorMessage, readyEdition, events, statusMessage, safeName]);

  // Progressive red-pencil entry cadence (respects prefers-reduced-motion)
  useEffect(() => {
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      setPenDrawn(true);
      setChannelsLit(activeChannels.length);
      setKeywordsLit(capturedKeywords.length);
      setLinksLit(hiddenDotLinks.length);
      return;
    }

    const timers: number[] = [];
    timers.push(window.setTimeout(() => setPenDrawn(true), 80));
    activeChannels.forEach((_, idx) => {
      timers.push(window.setTimeout(() => setChannelsLit((v) => Math.max(v, idx + 1)), 180 + idx * 120));
    });
    capturedKeywords.forEach((_, idx) => {
      timers.push(window.setTimeout(() => setKeywordsLit((v) => Math.max(v, idx + 1)), 420 + idx * 95));
    });
    hiddenDotLinks.forEach((_, idx) => {
      timers.push(window.setTimeout(() => setLinksLit((v) => Math.max(v, idx + 1)), 740 + idx * 160));
    });

    return () => {
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [activeChannels.length, capturedKeywords.length, hiddenDotLinks.length]);

  // Live animation ticker while Beat 4 (Typesetting Sections) is actively running
  useEffect(() => {
    if (readyEdition || errorMessage) return;
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) return;
    const iv = window.setInterval(() => {
      setTypesetTick((t) => t + 1);
    }, 1800);
    return () => window.clearInterval(iv);
  }, [readyEdition, errorMessage]);

  const activeTypesetMessages = useMemo(() => {
    const msgs: string[] = [];
    for (const item of wireItems) {
      msgs.push(`Picking up ${item.source}: "${truncateText(item.title, 62)}" → ${item.beat}`);
    }
    for (const sec of sectionStatuses.filter((s) => !s.isReady)) {
      msgs.push(`Synthesizing section editorial & inline citations for ${sec.title}…`);
    }
    if (capturedKeywords.length > 0) {
      msgs.push(`Cross-checking freshness (<72h) & facts for ${capturedKeywords.slice(0, 3).join(", ")}…`);
    }
    msgs.push("Preparing Page 1 Front Editorial & Section Hub hyperlinks…");
    return msgs;
  }, [wireItems, sectionStatuses, capturedKeywords]);

  const handleOpenEdition = () => {
    if (!readyEdition || zoomingOut) return;
    setZoomingOut(true);
    window.setTimeout(() => {
      onEnterPaper();
    }, 300);
  };

  // Auto-open the finished paper once Pressroom typesetting completes so every onboarding path drops 1 click
  useEffect(() => {
    if (!readyEdition || errorMessage) return;
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const delayMs = reducedMotion ? 120 : 650;
    const t = window.setTimeout(() => {
      setZoomingOut(true);
      window.setTimeout(() => {
        onEnterPaper();
      }, 280);
    }, delayMs);
    return () => window.clearTimeout(t);
  }, [readyEdition, errorMessage, onEnterPaper]);

  const readySectionCount = sectionStatuses.filter((s) => s.isReady).length;

  return (
    <div
      className={`mg-pen-overlay mg-pressroom-overlay ${zoomingOut ? "is-zooming" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Live Pressroom — Editing ${safeName}'s Morning Edition`}
    >
      {readyEdition ? (
        <button type="button" className="mg-pen-skip" onClick={handleOpenEdition}>
          Open Paper →
        </button>
      ) : onCancel ? (
        <button type="button" className="mg-pen-skip" onClick={onCancel}>
          ✕ Cancel
        </button>
      ) : null}

      <div className="mg-pen-sheet mg-pressroom-sheet">
        {/* Red-Pencil Broadsheet Masthead */}
        <div className="mg-pen-mast">
          <h1 className="mg-pen-title">THE MORNING GAZETTE</h1>
          <svg
            className="mg-pen-svg"
            viewBox="0 0 520 18"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path
              className={`mg-pen-stroke ${penDrawn ? "is-drawn" : ""}`}
              d="M 12 11 Q 140 5, 265 10 T 508 9"
            />
          </svg>
          <div className="mg-pen-circ">
            {errorMessage
              ? `CIRCULATION: 1 · PRESSROOM PAUSED FOR ${safeName.toUpperCase()}`
              : readyEdition
                ? `CIRCULATION: 1 · EDITION READY FOR ${safeName.toUpperCase()}`
                : `CIRCULATION: 1 · LIVE PRESSROOM FOR ${safeName.toUpperCase()}…`}
          </div>
          <p className="mg-pr-status-line" aria-live="polite">
            {!readyEdition && !errorMessage && <span className="mg-pr-pulse-dot" aria-hidden="true" />}
            <span>{latestLiveMessage}</span>
          </p>
        </div>

        {/* 4 Progressive Editorial Beats */}
        <div className="mg-pr-beats">
          {/* BEAT 1: Context Fused */}
          <section className="mg-pr-beat" aria-label="Beat 1: Context Fused">
            <div className="mg-pr-beat-head">
              <span className="mg-pr-beat-num">01</span>
              <strong className="mg-pr-beat-title">Context Fused</strong>
              <span className="mg-pr-beat-meta">
                {activeChannels.length} {activeChannels.length === 1 ? "source" : "sources"} · Local-first
              </span>
            </div>
            <div className="mg-pr-channels">
              {activeChannels.map((channel, idx) => (
                <span
                  key={channel}
                  className={`mg-pr-channel-pill ${channelsLit >= idx + 1 ? "is-lit" : ""}`}
                >
                  <span aria-hidden="true">✓</span> {channel}
                </span>
              ))}
            </div>
          </section>

          {/* BEAT 2: Keywords Captured & Hidden Dots Linked */}
          <section className="mg-pr-beat" aria-label="Beat 2: Keywords Captured and Hidden Dots Linked">
            <div className="mg-pr-beat-head">
              <span className="mg-pr-beat-num">02</span>
              <strong className="mg-pr-beat-title">Keywords Captured &amp; Hidden Dots Linked</strong>
            </div>

            {capturedKeywords.length > 0 && (
              <div className="mg-pr-keywords">
                {capturedKeywords.map((kw, idx) => (
                  <span
                    key={kw}
                    className={`mg-pen-mark mg-pr-kw ${keywordsLit >= idx + 1 ? "is-marked" : ""}`}
                  >
                    {kw}
                  </span>
                ))}
              </div>
            )}

            {lockedExclusions.length > 0 && (
              <div className="mg-pr-exclusions">
                <span className="mg-pr-excl-label">Locked Out:</span>
                {lockedExclusions.map((ex) => (
                  <span key={ex} className="mg-pr-excl-pill">
                    ✕ {ex}
                  </span>
                ))}
              </div>
            )}

            {hiddenDotLinks.length > 0 && (
              <div className="mg-pr-links">
                {hiddenDotLinks.map((lk, idx) => (
                  <div
                    key={`${lk.from}-${lk.to}`}
                    className={`mg-pr-link-pill ${linksLit >= idx + 1 ? "is-in" : ""}`}
                  >
                    <span className="mg-pr-link-node">{lk.from}</span>
                    <span className="mg-pr-link-arrow" aria-hidden="true">
                      ↔
                    </span>
                    <span className="mg-pr-link-node">{lk.to}</span>
                    {lk.label && <span className="mg-pr-link-tag">{lk.label}</span>}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* BEAT 3: Live Incoming Wire Stream */}
          <section className="mg-pr-beat" aria-label="Beat 3: Live Incoming Wire Stream">
            <div className="mg-pr-beat-head">
              <span className="mg-pr-beat-num">03</span>
              <strong className="mg-pr-beat-title">Live Incoming Wire Stream</strong>
              {wireItems.length > 0 && (
                <span className="mg-pr-beat-meta">{wireItems.length} matched dispatches</span>
              )}
            </div>

            <div className="mg-wire-stream" aria-live="polite">
              {wireItems.length > 0 ? (
                wireItems.map((item, idx) => (
                  <div key={`${item.source}-${idx}`} className="mg-wire-item">
                    <div className="mg-wire-item-meta">
                      <span className="mg-wire-badge">{item.source}</span>
                      <span className="mg-wire-tag">
                        {item.location ? `${item.location} · ${item.beat}` : item.beat}
                      </span>
                    </div>
                    <div className="mg-wire-headline">
                      &ldquo;{truncateText(item.title, 92)}&rdquo;{" "}
                      <span className="mg-wire-curated">→ Curated for {item.beat}</span>
                    </div>
                  </div>
                ))
              ) : (
                <div className="mg-wire-waiting">
                  <span className="mg-pr-pulse-dot" aria-hidden="true" />
                  <span>
                    Scanning local &amp; global RSS wires for {safeName}&apos;s beats…
                  </span>
                </div>
              )}
            </div>

            {wireStats && (
              <div className="mg-wire-counter">
                Reviewed <strong>{wireStats.poolCount.toLocaleString()}</strong> pool +{" "}
                <strong>{wireStats.liveCount.toLocaleString()}</strong> fresh wire dispatches
                {wireStats.filteredCount > 0 ? (
                  <>
                    {" "}
                    · Filtered <strong>{wireStats.filteredCount.toLocaleString()}</strong>{" "}
                    duplicates &amp; muted topics
                  </>
                ) : null}
              </div>
            )}
          </section>

          {/* BEAT 4: Typesetting Sections -> Ready */}
          <section className="mg-pr-beat" aria-label="Beat 4: Typesetting Sections">
            <div className="mg-pr-beat-head">
              <span className="mg-pr-beat-num">04</span>
              <strong className="mg-pr-beat-title">Typesetting Sections</strong>
              {sectionStatuses.length > 0 && (
                <span className="mg-pr-beat-meta">
                  {readySectionCount} / {sectionStatuses.length} ready
                </span>
              )}
            </div>

            {sectionStatuses.length > 0 && (
              <div className="mg-pr-sections">
                {sectionStatuses.map((sec, sIdx) => {
                  const pendingIndices = sectionStatuses
                    .map((x, idx) => (!x.isReady ? idx : -1))
                    .filter((idx) => idx >= 0);
                  const activePendingIdx =
                    pendingIndices.length > 0
                      ? pendingIndices[typesetTick % pendingIndices.length]
                      : -1;
                  const isActivelyTypesetting = !sec.isReady && !readyEdition && sIdx === activePendingIdx;
                  return (
                    <div
                      key={sec.key}
                      className={`mg-pr-sec-pill ${sec.isReady ? "is-ready" : "is-editing"} ${
                        sec.isOutsideBubble ? "is-outside-bubble" : ""
                      }`}
                      style={
                        isActivelyTypesetting
                          ? {
                              borderColor: "var(--accent, #b91c1c)",
                              boxShadow: "0 0 0 1px rgba(185, 28, 28, 0.25)",
                              transition: "all 0.35s ease",
                            }
                          : undefined
                      }
                    >
                      <span className="mg-pr-sec-title">{sec.title}</span>
                      <span className="mg-pr-sec-state">
                        {sec.isReady
                          ? "✓ Ready"
                          : isActivelyTypesetting
                            ? "● Typesetting…"
                            : "Queued…"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {!readyEdition && !errorMessage && activeTypesetMessages.length > 0 && (
              <div
                className="mg-wire-waiting"
                aria-live="polite"
                style={{ marginTop: 8, fontSize: "0.78rem" }}
              >
                <span className="mg-pr-pulse-dot" aria-hidden="true" />
                <span>{activeTypesetMessages[typesetTick % activeTypesetMessages.length]}</span>
              </div>
            )}

            {frontHeadline && (
              <div className="mg-pr-front-teaser">
                <span className="mg-pr-front-kicker">FRONT PAGE LEAD · TYPESET</span>
                <p className="mg-pr-front-headline">&ldquo;{frontHeadline}&rdquo;</p>
              </div>
            )}
          </section>
        </div>

        {/* Error Recovery OR Ready CTA */}
        {errorMessage ? (
          <div className="mg-pr-error-box" role="alert">
            <div className="mg-pr-error-text">
              <strong>Pressroom interrupted:</strong> {errorMessage}
            </div>
            <div className="mg-pr-error-actions">
              {onCancel && (
                <button type="button" className="btn btn-dark" onClick={onCancel}>
                  ← Back to Edit Profile
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className={`mg-pen-ready-wrap ${readyEdition ? "is-visible" : ""}`}>
            <button
              type="button"
              className="mg-pen-ready-btn"
              disabled={!readyEdition}
              onClick={handleOpenEdition}
            >
              Open Your Personal Morning Edition →
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
