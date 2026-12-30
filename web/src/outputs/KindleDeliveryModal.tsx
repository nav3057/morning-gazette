import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Blueprint, Edition, EditorialTone } from "../schema/blueprint";
import { downloadEditionEpub } from "./epubExport";
import {
  DEFAULT_PUBLIC_POOL_URL,
  generateKindleAppsScript,
  PLACEHOLDER_KINDLE_EMAIL,
  validateKindleEmail,
} from "./kindleAppsScript";
import {
  AMAZON_APPROVED_SENDERS_URL,
  AMAZON_SEND_TO_KINDLE_URL,
  COMMON_TIMEZONES,
  DEFAULT_KINDLE_RELAY_URL,
  detectLocalTimezone,
  fetchRelayHealth,
  fetchRelayMockOutbox,
  formatDeliveryHour,
  formatRelayProviderLabel,
  getRelayMockDownloadUrl,
  GOOGLE_APPS_SCRIPT_URL,
  isLocalhostRelayUrl,
  loadSavedKindlePrefs,
  loadSavedRelaySubscription,
  loadSavedRelayUrl,
  normalizeRelayUrl,
  saveKindlePrefs,
  saveRelaySubscription,
  saveRelayUrl,
  sendNowKindleRelay,
  subscribeKindleRelay,
  unsubscribeKindleRelay,
  updateBlueprintKindleRelay,
  validateOwnerEmail,
  verifyKindleRelay,
  type KindleRelaySubscription,
  type RelayHealthResponse,
  type RelayMockOutboxItem,
} from "./kindleRelayClient";

export {
  DEFAULT_KINDLE_RELAY_URL,
  fetchRelayHealth,
  fetchRelayMockOutbox,
  formatRelayProviderLabel,
  getRelayMockDownloadUrl,
  isLocalhostRelayUrl,
  normalizeRelayUrl,
  sendNowKindleRelay,
  subscribeKindleRelay,
  unsubscribeKindleRelay,
  updateBlueprintKindleRelay,
  validateKindleEmail,
  validateOwnerEmail,
  verifyKindleRelay,
};

export type KindleDeliveryTab = "instant" | "relay" | "apps_script";

export interface KindleDeliveryModalProps {
  open: boolean;
  onClose: () => void;
  blueprint: Blueprint;
  edition?: Edition | null;
  initialTab?: KindleDeliveryTab;
  onQuickPersonalizeForExport?: (nextBlueprint: Blueprint) => Promise<Edition>;
  onOpenFullStudio?: () => void;
}

const DELIVERY_HOURS = Array.from({ length: 24 }, (_, i) => i);

export const KindleDeliveryModal: React.FC<KindleDeliveryModalProps> = ({
  open,
  onClose,
  blueprint,
  edition,
  initialTab = "instant",
  onQuickPersonalizeForExport,
  onOpenFullStudio,
}) => {
  const [activeTab, setActiveTab] = useState<KindleDeliveryTab>(initialTab);
  const [notice, setNotice] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(
    null
  );

  // Tab 1: Instant Send + Optional Pre-EPUB Quick-Check
  const [epubBusy, setEpubBusy] = useState(false);
  const [showQuickCheck, setShowQuickCheck] = useState(false);
  const [expName, setExpName] = useState(blueprint.profile.name || "Reader");
  const [expResearchDepth, setExpResearchDepth] = useState(blueprint.profile.research_depth ?? 40);
  const [expTone, setExpTone] = useState<EditorialTone>(blueprint.editorial.tone || "economist_sharp");
  const [expIncludeLocal, setExpIncludeLocal] = useState(
    blueprint.sections.some((s) => s.slug === "local_news")
  );
  const [expLensFocus, setExpLensFocus] = useState<1 | 2 | 3>(
    blueprint.editorial.ecosystem_lenses?.[0]?.focus ?? 2
  );

  // Shared Kindle schedule inputs (kept in sync across Tab 2 & Tab 3)
  const detectedTz = useMemo(() => detectLocalTimezone(), []);
  const timezoneOptions = useMemo(() => {
    const list = COMMON_TIMEZONES.includes(detectedTz)
      ? COMMON_TIMEZONES
      : [detectedTz, ...COMMON_TIMEZONES];
    return list;
  }, [detectedTz]);

  const [kindleEmail, setKindleEmail] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [deliveryHour, setDeliveryHour] = useState<number>(6);
  const [timezone, setTimezone] = useState<string>(detectedTz);
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  // Tab 2: Cloud Relay (Path A)
  const [relayUrl, setRelayUrl] = useState<string>(DEFAULT_KINDLE_RELAY_URL);
  const [healthBusy, setHealthBusy] = useState(false);
  const [health, setHealth] = useState<RelayHealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [healthOfflineLocal, setHealthOfflineLocal] = useState(false);
  const [cmdCopied, setCmdCopied] = useState(false);
  const [subscription, setSubscription] = useState<KindleRelaySubscription | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [relayBusy, setRelayBusy] = useState<string | null>(null);
  const [senderCopied, setSenderCopied] = useState(false);
  const [mockOutbox, setMockOutbox] = useState<RelayMockOutboxItem[]>([]);
  const [outboxBusy, setOutboxBusy] = useState(false);

  // Tab 3: Apps Script (Path B)
  const [poolUrl, setPoolUrl] = useState<string>(DEFAULT_PUBLIC_POOL_URL);
  const [scriptCopied, setScriptCopied] = useState(false);

  // Sync initial tab & quick-check defaults whenever modal opens
  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setNotice(null);
    setExpName(blueprint.profile.name || edition?.reader_name || "Reader");
    setExpResearchDepth(blueprint.profile.research_depth ?? 40);
    setExpTone(blueprint.editorial.tone || "economist_sharp");
    setExpIncludeLocal(blueprint.sections.some((s) => s.slug === "local_news"));
    setExpLensFocus(blueprint.editorial.ecosystem_lenses?.[0]?.focus ?? 2);
  }, [open, initialTab, blueprint, edition?.reader_name]);

  // Load persisted relay URL, shared Kindle prefs, and subscription from IndexedDB on open
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const [savedUrl, savedSub, savedPrefs] = await Promise.all([
        loadSavedRelayUrl(),
        loadSavedRelaySubscription(),
        loadSavedKindlePrefs(),
      ]);
      if (cancelled) return;
      setRelayUrl(savedUrl);
      if (savedSub) {
        setSubscription(savedSub);
      }
      const nextKindle = savedPrefs?.kindle_email || savedSub?.kindle_email || "";
      const nextOwner = savedPrefs?.owner_email ?? savedSub?.owner_email ?? "";
      const nextHour =
        typeof savedPrefs?.delivery_hour === "number"
          ? savedPrefs.delivery_hour
          : typeof savedSub?.delivery_hour === "number"
            ? savedSub.delivery_hour
            : 6;
      const nextTz = savedPrefs?.timezone || savedSub?.timezone || detectedTz;
      if (nextKindle) setKindleEmail(nextKindle);
      if (nextOwner) setOwnerEmail(nextOwner);
      setDeliveryHour(nextHour);
      setTimezone(nextTz);
      setPrefsLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, detectedTz]);

  // Persist shared @kindle.com, hour, and timezone so Tab 2 & Tab 3 never require re-typing
  useEffect(() => {
    if (!open || !prefsLoaded) return;
    void saveKindlePrefs({
      kindle_email: kindleEmail.trim(),
      owner_email: ownerEmail.trim(),
      delivery_hour: deliveryHour,
      timezone,
    });
  }, [open, prefsLoaded, kindleEmail, ownerEmail, deliveryHour, timezone]);

  // Close on Escape key
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !epubBusy && !relayBusy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, epubBusy, relayBusy, onClose]);

  const refreshMockOutbox = useCallback(
    async (targetRelayUrl: string, subscriberId: string) => {
      if (!subscriberId) return;
      setOutboxBusy(true);
      try {
        const items = await fetchRelayMockOutbox(targetRelayUrl, subscriberId);
        setMockOutbox(items);
      } catch {
        // Keep UI calm if outbox endpoint isn't enabled on a live relay
      } finally {
        setOutboxBusy(false);
      }
    },
    []
  );

  const runHealthCheck = useCallback(
    async (targetUrl: string, persistUrl = true) => {
      const check = normalizeRelayUrl(targetUrl);
      if (!check.valid) {
        setHealth(null);
        setHealthOfflineLocal(false);
        setHealthError(check.error || "Invalid relay URL.");
        return null;
      }
      setHealthBusy(true);
      setHealthError(null);
      setHealthOfflineLocal(false);
      try {
        if (persistUrl) {
          await saveRelayUrl(check.url);
        }
        const res = await fetchRelayHealth(check.url);
        setHealth(res);
        setHealthError(null);
        setHealthOfflineLocal(false);
        return res;
      } catch (err) {
        setHealth(null);
        if (isLocalhostRelayUrl(check.url)) {
          setHealthOfflineLocal(true);
          setHealthError(
            `Local relay isn't running on ${check.url}. Start it in a terminal or paste your deployed *.workers.dev URL.`
          );
        } else {
          setHealthOfflineLocal(false);
          const msg = err instanceof Error ? err.message : String(err);
          setHealthError(
            `Could not reach ${check.url}/api/health (${msg}). Verify the worker URL is deployed and allows CORS.`
          );
        }
        return null;
      } finally {
        setHealthBusy(false);
      }
    },
    []
  );

  // Auto-check relay health only when user already has a saved relay URL & active subscription (never show an error before user input)
  useEffect(() => {
    if (!open || activeTab !== "relay") return;
    if (!relayUrl.trim() || !subscription?.subscriber_id) return;
    void runHealthCheck(relayUrl, false).then((res) => {
      if ((res?.mock_mode || res?.provider === "gmail-cli") && subscription?.subscriber_id) {
        void refreshMockOutbox(relayUrl, subscription.subscriber_id);
      }
    });
  }, [open, activeTab, subscription?.subscriber_id]);

  // Live personalized Code.gs for Tab 3
  const generatedAppsScript = useMemo(() => {
    return generateKindleAppsScript(blueprint, {
      kindleEmail: kindleEmail.trim() || PLACEHOLDER_KINDLE_EMAIL,
      deliveryHour,
      timezone,
      poolUrl,
    });
  }, [blueprint, kindleEmail, deliveryHour, timezone, poolUrl]);

  const appsScriptLineCount = useMemo(
    () => generatedAppsScript.split("\n").length,
    [generatedAppsScript]
  );

  if (!open) return null;

  const isBusy = epubBusy || Boolean(relayBusy);
  const kindleValidation = kindleEmail.trim() ? validateKindleEmail(kindleEmail) : null;
  const ownerValidation = ownerEmail.trim() ? validateOwnerEmail(ownerEmail) : null;
  const effectiveSenderEmail = health?.sender_email || subscription?.sender_email || "";
  const isGmailCli = health?.provider === "gmail-cli";
  const isMockMode =
    health !== null ? Boolean(health.mock_mode) : Boolean(subscription?.mock_mode);
  const showLocalOutbox = Boolean(isMockMode || isGmailCli);
  const isVerifiedSub =
    subscription?.status === "verified" || subscription?.status === "active";

  // --- Tab 1 Handlers ---
  const handleDownloadCurrentEpub = async () => {
    if (!edition) return;
    setEpubBusy(true);
    setNotice(null);
    try {
      await downloadEditionEpub(edition);
      setNotice({
        kind: "ok",
        text: `Downloaded morning-gazette-${edition.date}.epub — drag it onto amazon.com/sendtokindle to send in 10 seconds.`,
      });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to generate EPUB.",
      });
    } finally {
      setEpubBusy(false);
    }
  };

  const handleApplyQuickCheckAndDownload = async () => {
    if (!onQuickPersonalizeForExport) {
      await handleDownloadCurrentEpub();
      return;
    }
    setEpubBusy(true);
    setNotice(null);
    try {
      const nextBp = structuredClone(blueprint);
      nextBp.profile.name = expName.trim() || "Reader";
      nextBp.profile.research_depth = expResearchDepth;
      nextBp.editorial.tone = expTone;
      if (nextBp.editorial.ecosystem_lenses?.length) {
        nextBp.editorial.ecosystem_lenses = nextBp.editorial.ecosystem_lenses.map((l) => ({
          ...l,
          focus: expLensFocus,
        }));
      }
      const hasLocal = nextBp.sections.some((s) => s.slug === "local_news");
      if (expIncludeLocal && !hasLocal && nextBp.sections.length < 12) {
        const cityLabel = nextBp.profile.cities
          .map((c) => c.name.split(",")[0].trim())
          .filter(Boolean)
          .slice(0, 2)
          .join(" & ");
        nextBp.sections = [
          {
            slug: "local_news",
            title: cityLabel ? `Local Pulse: ${cityLabel}` : "Local Pulse",
            source_domains: ["world_markets", "urbanism_transit", "economics_macro"],
            stories: 6,
            include_podcasts: false,
            outside_bubble_slot: true,
            expires_at: null,
          },
          ...nextBp.sections,
        ];
      } else if (!expIncludeLocal && hasLocal && nextBp.sections.length > 1) {
        nextBp.sections = nextBp.sections.filter((s) => s.slug !== "local_news");
      }
      const updatedEdition = await onQuickPersonalizeForExport(nextBp);
      await downloadEditionEpub(updatedEdition);
      setNotice({
        kind: "ok",
        text: `Personalized and downloaded morning-gazette-${updatedEdition.date}.epub!`,
      });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Could not personalize & export EPUB.",
      });
    } finally {
      setEpubBusy(false);
    }
  };

  // --- Tab 2 Handlers ---
  const handleCopySenderAndOpenAmazon = async () => {
    if (effectiveSenderEmail) {
      try {
        await navigator.clipboard.writeText(effectiveSenderEmail);
        setSenderCopied(true);
        window.setTimeout(() => setSenderCopied(false), 3200);
      } catch {
        // Ignore clipboard errors in restricted contexts
      }
    }
    window.open(AMAZON_APPROVED_SENDERS_URL, "_blank", "noopener,noreferrer");
  };

  const handleSubscribeRelay = async () => {
    const emailCheck = validateKindleEmail(kindleEmail);
    if (!emailCheck.valid) {
      setNotice({ kind: "err", text: emailCheck.error || "Invalid @kindle.com email." });
      return;
    }
    const ownerCheck = validateOwnerEmail(ownerEmail);
    if (!ownerCheck.valid) {
      setNotice({ kind: "err", text: ownerCheck.error || "Invalid owner email." });
      return;
    }
    const urlCheck = normalizeRelayUrl(relayUrl);
    if (!urlCheck.valid) {
      setNotice({ kind: "err", text: urlCheck.error || "Invalid relay URL." });
      return;
    }

    setRelayBusy("subscribe");
    setNotice(null);
    try {
      await saveRelayUrl(urlCheck.url);
      const res = await subscribeKindleRelay(urlCheck.url, {
        kindle_email: emailCheck.normalized,
        owner_email: ownerCheck.normalized || undefined,
        timezone,
        delivery_hour: deliveryHour,
        blueprint,
      });

      const nextSub: KindleRelaySubscription = {
        relay_url: urlCheck.url,
        subscriber_id: res.subscriber_id,
        manage_token: res.manage_token,
        kindle_email: emailCheck.normalized,
        owner_email: ownerCheck.normalized || undefined,
        sender_email: res.sender_email || health?.sender_email || "",
        timezone,
        delivery_hour: deliveryHour,
        status: res.status || "pending_verification",
        mock_mode: Boolean(health?.mock_mode || res.mock_verify_code),
        mock_verify_code: res.mock_verify_code,
        delivery_note: res.delivery_note,
        updated_at: new Date().toISOString(),
      };
      await saveRelaySubscription(nextSub);
      setSubscription(nextSub);
      if (res.mock_verify_code) {
        setVerifyCode(res.mock_verify_code);
      }
      setNotice({
        kind: "ok",
        text:
          res.delivery_note ||
          (res.test_sent
            ? "Subscribed & test edition dispatched! Enter your 6-digit verification code below to activate daily autopilot."
            : "Subscription created! Enter your 6-digit verification code below."),
      });
      if (nextSub.mock_mode || isGmailCli) {
        await refreshMockOutbox(urlCheck.url, nextSub.subscriber_id);
      }
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Subscription failed.",
      });
    } finally {
      setRelayBusy(null);
    }
  };

  const handleVerifyRelay = async () => {
    if (!subscription) return;
    setRelayBusy("verify");
    setNotice(null);
    try {
      const targetUrl = subscription.relay_url || relayUrl;
      const res = await verifyKindleRelay(targetUrl, subscription.subscriber_id, verifyCode);
      const updated: KindleRelaySubscription = {
        ...subscription,
        status: res.status || "verified",
        next_delivery_note: res.next_delivery_note,
        updated_at: new Date().toISOString(),
      };
      await saveRelaySubscription(updated);
      setSubscription(updated);
      setVerifyCode("");
      setNotice({
        kind: "ok",
        text:
          res.next_delivery_note ||
          "Verified! Your daily Morning Gazette will now arrive automatically on your Kindle.",
      });
      if (showLocalOutbox) {
        await refreshMockOutbox(targetUrl, updated.subscriber_id);
      }
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Verification failed.",
      });
    } finally {
      setRelayBusy(null);
    }
  };

  const handleSendNowRelay = async () => {
    if (!subscription) return;
    setRelayBusy("send_now");
    setNotice(null);
    try {
      const targetUrl = subscription.relay_url || relayUrl;
      const res = await sendNowKindleRelay(
        targetUrl,
        subscription.subscriber_id,
        subscription.manage_token
      );
      const updated: KindleRelaySubscription = {
        ...subscription,
        last_sent_at: res.sent_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      await saveRelaySubscription(updated);
      setSubscription(updated);
      const kb = res.epub_bytes ? `${Math.max(1, Math.round(res.epub_bytes / 1024))} KB` : "EPUB";
      setNotice({
        kind: "ok",
        text: `Edition dispatched (${res.edition_date || "today"} · ${
          res.article_count ?? "?"
        } stories · ${kb}${res.provider ? ` via ${formatRelayProviderLabel(res.provider, isMockMode)}` : ""})!`,
      });
      if (showLocalOutbox) {
        await refreshMockOutbox(targetUrl, updated.subscriber_id);
      }
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Send now failed.",
      });
    } finally {
      setRelayBusy(null);
    }
  };

  const handleSyncBlueprintRelay = async () => {
    if (!subscription) return;
    setRelayBusy("sync");
    setNotice(null);
    try {
      const targetUrl = subscription.relay_url || relayUrl;
      await updateBlueprintKindleRelay(targetUrl, {
        subscriber_id: subscription.subscriber_id,
        manage_token: subscription.manage_token,
        blueprint,
        delivery_hour: deliveryHour,
        timezone,
      });
      const updated: KindleRelaySubscription = {
        ...subscription,
        delivery_hour: deliveryHour,
        timezone,
        updated_at: new Date().toISOString(),
      };
      await saveRelaySubscription(updated);
      setSubscription(updated);
      setNotice({
        kind: "ok",
        text: `Synced updated blueprint & schedule (${formatDeliveryHour(deliveryHour)} ${timezone}) to Cloud Relay.`,
      });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Blueprint sync failed.",
      });
    } finally {
      setRelayBusy(null);
    }
  };

  const handleUnsubscribeRelay = async () => {
    if (!subscription) return;
    setRelayBusy("unsubscribe");
    setNotice(null);
    try {
      const targetUrl = subscription.relay_url || relayUrl;
      await unsubscribeKindleRelay(
        targetUrl,
        subscription.subscriber_id,
        subscription.manage_token
      );
      await saveRelaySubscription(null);
      setSubscription(null);
      setMockOutbox([]);
      setNotice({ kind: "info", text: "Unsubscribed from Cloud Relay daily Kindle delivery." });
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Could not unsubscribe on relay.",
      });
    } finally {
      setRelayBusy(null);
    }
  };

  // --- Tab 3 Handlers ---
  const handleCopyAppsScript = async () => {
    try {
      await navigator.clipboard.writeText(generatedAppsScript);
      setScriptCopied(true);
      setNotice({
        kind: "ok",
        text: "Copied personalized Code.gs! Paste it into script.google.com -> Run sendTodaysGazetteNow -> Run setupDailyTrigger.",
      });
      window.setTimeout(() => setScriptCopied(false), 3000);
    } catch {
      setNotice({
        kind: "err",
        text: "Clipboard access blocked — use Download Code.gs instead.",
      });
    }
  };

  const handleDownloadAppsScript = () => {
    const blob = new Blob([generatedAppsScript], { type: "text/javascript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "Code.gs";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setNotice({ kind: "ok", text: "Downloaded Code.gs ready for Google Apps Script." });
  };

  return (
    <div
      className="modal-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label="Send to Kindle Delivery"
      onClick={() => !isBusy && onClose()}
    >
      <div
        className="paper-box kindle-modal anim-slide-down"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="kindle-modal-head">
          <div>
            <p className="kicker" style={{ margin: 0 }}>
              Kindle E-Ink Delivery Desk · 3 Ways to Read
            </p>
            <h2 className="headline" style={{ fontSize: "1.34rem", margin: "2px 0 0 0" }}>
              Send The Morning Gazette to Your Kindle
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            disabled={isBusy}
            aria-label="Close Kindle Delivery modal"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        {/* 3 Delivery Version Tabs */}
        <div className="kindle-tabs" role="tablist" aria-label="Kindle delivery methods">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "instant"}
            className={`kindle-tab-btn ${activeTab === "instant" ? "is-active" : ""}`}
            onClick={() => {
              setActiveTab("instant");
              setNotice(null);
            }}
          >
            <strong>1. Instant Send</strong>
            <span>Works now · 10 sec</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "relay"}
            className={`kindle-tab-btn ${activeTab === "relay" ? "is-active" : ""}`}
            onClick={() => {
              setActiveTab("relay");
              setNotice(null);
            }}
          >
            <strong>2. Daily Autopilot · Cloud Relay</strong>
            <span>Path A · 30 sec</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "apps_script"}
            className={`kindle-tab-btn ${activeTab === "apps_script" ? "is-active" : ""}`}
            onClick={() => {
              setActiveTab("apps_script");
              setNotice(null);
            }}
          >
            <strong>3. Daily Autopilot · Own Gmail</strong>
            <span>Path B · $0 forever</span>
          </button>
        </div>

        {notice && (
          <div
            role="status"
            className={`kindle-status-pill ${
              notice.kind === "ok"
                ? "is-ok"
                : notice.kind === "err"
                  ? "is-err"
                  : "is-info"
            }`}
          >
            {notice.kind === "ok" ? "✓ " : notice.kind === "err" ? "⚠ " : "ℹ "}
            {notice.text}
          </div>
        )}

        {/* ==================== TAB 1: INSTANT SEND ==================== */}
        {activeTab === "instant" && (
          <div className="kindle-panel" role="tabpanel">
            <div className="kindle-callout">
              <strong>Zero email whitelisting needed.</strong> Download today&apos;s strict EPUB 3
              edition formatted for Kindle Bookerly &amp; E-Ink, then drag it into Amazon&apos;s
              official Send to Kindle uploader.
            </div>

            <div className="kindle-action-row">
              <button
                type="button"
                className="btn btn-dark"
                disabled={epubBusy || !edition}
                onClick={() => void handleDownloadCurrentEpub()}
              >
                {epubBusy
                  ? "Building EPUB 3…"
                  : edition
                    ? `⬇ Download Kindle .epub (${edition.date})`
                    : "Compile an Edition First to Download"}
              </button>
              <a
                href={AMAZON_SEND_TO_KINDLE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn"
              >
                Open Amazon Send to Kindle Web Uploader ↗
              </a>
            </div>

            <div className="kindle-callout" style={{ marginTop: 12 }}>
              <strong>🤖 Automate with Your AI Agent (Muse, Groq, or Browser + Gmail Agents):</strong>{" "}
              Already using an AI agent with browser &amp; Gmail access? Copy this daily routine prompt
              so your agent opens your Morning Gazette, downloads today&apos;s Kindle <code>.epub</code>,
              and emails it to your Kindle automatically every morning.
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    const agentPrompt = `Every morning at 7:00 AM, open https://nav3057.github.io/morning-gazette/ in the browser, wait for today's personal Morning Gazette edition to finish compiling, open Kindle Delivery, download today's Kindle .epub file, and email it as an attachment via my connected Gmail to my Send-to-Kindle address (${PLACEHOLDER_KINDLE_EMAIL}) with subject "Morning Gazette Daily Edition".`;
                    void navigator.clipboard?.writeText(agentPrompt);
                    setNotice({
                      kind: "ok",
                      text: "Copied AI Agent Daily Kindle Routine prompt! Paste it into Muse, Groq, or your scheduled browser agent.",
                    });
                  }}
                >
                  📋 Copy AI Agent Daily Kindle Prompt
                </button>
              </div>
            </div>

            <ol className="kindle-steps-list">
              <li>
                Click <strong>Download Kindle .epub</strong> above (includes Front Editorial,
                Weather/Watchlist Hub, every section, and your locked <em>Outside Your Bubble</em>{" "}
                picks).
              </li>
              <li>
                Open{" "}
                <a
                  href={AMAZON_SEND_TO_KINDLE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  amazon.com/sendtokindle
                </a>{" "}
                signed in to your Amazon account.
              </li>
              <li>
                Drag &amp; drop the downloaded <code>.epub</code> file — it syncs to your Kindle
                Paperwhite, Scribe, and Kindle app in ~1 minute.
              </li>
            </ol>

            {onQuickPersonalizeForExport && edition && (
              <details
                className="kindle-quickcheck-details"
                open={showQuickCheck}
                onToggle={(e) => setShowQuickCheck(e.currentTarget.open)}
              >
                <summary className="kicker" style={{ cursor: "pointer", margin: 0 }}>
                  Optional Pre-EPUB Quick-Check (Tweak Masthead Name, Voice, Research Depth or Local Pulse)
                </summary>
                <div className="export-modal-grid" style={{ marginTop: 10 }}>
                  <div>
                    <label className="field-label" htmlFor="kd-masthead-name">
                      Name on Masthead
                    </label>
                    <input
                      id="kd-masthead-name"
                      className="input-text input-compact"
                      maxLength={60}
                      value={expName}
                      onChange={(e) => setExpName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="kd-voice-select">
                      Editorial Voice
                    </label>
                    <select
                      id="kd-voice-select"
                      className="select-input"
                      value={expTone}
                      onChange={(e) => setExpTone(e.target.value as EditorialTone)}
                    >
                      <option value="economist_sharp">Economist Sharp</option>
                      <option value="academic_rigorous">Research Rigor (PhD / Papers)</option>
                      <option value="blunt_bullets">Executive Bullets</option>
                      <option value="cozy_warm">Cozy &amp; Narrative</option>
                    </select>
                  </div>
                  <div>
                    <label className="field-label" htmlFor="kd-research-slider">
                      Cutting-Edge Research Paper Boost: <strong>{expResearchDepth}%</strong>
                    </label>
                    <input
                      id="kd-research-slider"
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      style={{ width: "100%" }}
                      value={expResearchDepth}
                      onChange={(e) => setExpResearchDepth(Number(e.target.value))}
                    />
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      justifyContent: "center",
                    }}
                  >
                    <label className="toggle-pill">
                      <input
                        type="checkbox"
                        checked={expIncludeLocal}
                        onChange={(e) => setExpIncludeLocal(e.target.checked)}
                      />
                      Include Local Pulse (
                      {blueprint.profile.cities
                        .map((c) => c.name.split(",")[0])
                        .slice(0, 2)
                        .join(" & ")}
                      )
                    </label>
                    {blueprint.editorial.ecosystem_lenses?.length ? (
                      <div className="focus-pill-row">
                        <span className="muted-meta" style={{ fontWeight: 700 }}>
                          Ecosystem Focus:
                        </span>
                        {([1, 2, 3] as const).map((lvl) => (
                          <button
                            key={lvl}
                            type="button"
                            className={`btn btn-sm ${expLensFocus === lvl ? "btn-dark" : ""}`}
                            onClick={() => setExpLensFocus(lvl)}
                          >
                            {lvl === 1 ? "Light" : lvl === 2 ? "Core" : "Deep"}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="export-modal-actions">
                  {onOpenFullStudio && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={epubBusy}
                      onClick={() => {
                        onClose();
                        onOpenFullStudio();
                      }}
                    >
                      Full Studio…
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-dark"
                    disabled={epubBusy}
                    onClick={() => void handleApplyQuickCheckAndDownload()}
                  >
                    {epubBusy
                      ? "Personalizing & Building…"
                      : "Apply Tweaks & Download .epub →"}
                  </button>
                </div>
              </details>
            )}
          </div>
        )}

        {/* ==================== TAB 2: CLOUD RELAY (PATH A) ==================== */}
        {activeTab === "relay" && (
          <div className="kindle-panel" role="tabpanel">
            {/* Relay Endpoint Bar */}
            <div className="kindle-step-card">
              <div className="kindle-step-head">
                <span className="kicker" style={{ margin: 0 }}>
                  Relay Server Endpoint (Saved Locally in IndexedDB)
                </span>
                {health && (
                  <span className="kindle-health-badge is-ok">
                    ✓ Connected · {formatRelayProviderLabel(health.provider, health.mock_mode)}
                  </span>
                )}
              </div>
              <div className="inline-add-row" style={{ marginTop: 6 }}>
                <input
                  type="url"
                  aria-label="Kindle Relay URL"
                  className="input-text input-compact"
                  placeholder="https://your-relay.workers.dev"
                  value={relayUrl}
                  onChange={(e) => {
                    setRelayUrl(e.target.value);
                    if (healthError) setHealthError(null);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={healthBusy}
                  onClick={() => void runHealthCheck(relayUrl, true)}
                >
                  {healthBusy ? "Testing…" : "Test Connection"}
                </button>
              </div>
              {!relayUrl.trim() && !healthError && (
                <p className="muted-meta" style={{ margin: "6px 0 0 0", fontSize: "0.78rem" }}>
                  Optional: enter your self-hosted Cloudflare Worker relay URL for automatic daily
                  Kindle delivery, or use <strong>Instant EPUB</strong> (Tab 1) with zero server
                  setup.
                </p>
              )}
              {healthError && (
                <div className="kindle-inline-err">{healthError}</div>
              )}
              {healthOfflineLocal && (
                <div className="kindle-cmd-hint">
                  <code>cd kindle-relay &amp;&amp; npm run dev:local</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText("cd kindle-relay && npm run dev:local");
                        setCmdCopied(true);
                        window.setTimeout(() => setCmdCopied(false), 2400);
                      } catch {
                        // ignore clipboard errors
                      }
                    }}
                  >
                    {cmdCopied ? "✓ Copied" : "Copy cmd"}
                  </button>
                </div>
              )}
            </div>

            {/* Step 1: Approved Sender Whitelist */}
            <div className="kindle-step-card">
              <div className="kicker" style={{ marginBottom: 4 }}>
                Step 1 · Whitelist Relay Sender in Amazon (One-Time)
              </div>
              {isGmailCli && (
                <p className="muted-meta" style={{ margin: "2px 0 6px 0" }}>
                  Local Gmail CLI mode is active — editions are emailed live from your own Gmail
                  account directly to your Kindle.
                </p>
              )}
              <div className="kindle-sender-row">
                <div className="kindle-sender-pill">
                  <span>Sender:</span>{" "}
                  <code>{effectiveSenderEmail || "Connect relay above to fetch sender email"}</code>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-dark"
                  onClick={() => void handleCopySenderAndOpenAmazon()}
                >
                  {senderCopied
                    ? "✓ Copied! Opening Amazon…"
                    : "Copy Sender Email & Open Amazon Approved Senders ↗"}
                </button>
              </div>
            </div>

            {/* Step 2: Schedule & Subscribe */}
            <div className="kindle-step-card">
              <div className="kicker" style={{ marginBottom: 8 }}>
                Step 2 · Your Kindle Address &amp; Morning Delivery Schedule
              </div>
              <div className="kindle-form-grid">
                <div>
                  <label className="field-label" htmlFor="relay-kindle-email">
                    Send-to-Kindle Email (@kindle.com)
                  </label>
                  <input
                    id="relay-kindle-email"
                    type="email"
                    className="input-text input-compact"
                    placeholder={PLACEHOLDER_KINDLE_EMAIL}
                    value={kindleEmail}
                    onChange={(e) => setKindleEmail(e.target.value)}
                  />
                  {kindleValidation && !kindleValidation.valid && (
                    <div className="kindle-inline-err">{kindleValidation.error}</div>
                  )}
                </div>
                <div>
                  <label className="field-label" htmlFor="relay-owner-email">
                    Owner Email (Optional — for verification receipts)
                  </label>
                  <input
                    id="relay-owner-email"
                    type="email"
                    className="input-text input-compact"
                    placeholder="reader@example.com"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                  />
                  {ownerValidation && !ownerValidation.valid && (
                    <div className="kindle-inline-err">{ownerValidation.error}</div>
                  )}
                </div>
                <div>
                  <label className="field-label" htmlFor="relay-delivery-hour">
                    Daily Delivery Time
                  </label>
                  <select
                    id="relay-delivery-hour"
                    className="select-input"
                    value={deliveryHour}
                    onChange={(e) => setDeliveryHour(Number(e.target.value))}
                  >
                    {DELIVERY_HOURS.map((h) => (
                      <option key={h} value={h}>
                        {formatDeliveryHour(h)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="field-label" htmlFor="relay-timezone">
                    Timezone (Auto-Detected)
                  </label>
                  <select
                    id="relay-timezone"
                    className="select-input"
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                  >
                    {timezoneOptions.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="kindle-action-row" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="btn btn-dark"
                  disabled={Boolean(relayBusy) || !kindleEmail.trim()}
                  onClick={() => void handleSubscribeRelay()}
                >
                  {relayBusy === "subscribe"
                    ? "Subscribing & Sending Test…"
                    : subscription
                      ? "Re-Subscribe & Send Fresh Test Edition"
                      : "Subscribe & Send Test Edition"}
                </button>
              </div>
            </div>

            {/* Step 3: Active Subscription + Verification + Controls */}
            {subscription && (
              <div className="kindle-step-card kindle-sub-active">
                <div className="kindle-step-head">
                  <div>
                    <span className="kicker" style={{ margin: 0 }}>
                      Saved Subscription · {subscription.kindle_email}
                    </span>
                    <div className="muted-meta">
                      Daily at {formatDeliveryHour(subscription.delivery_hour)} ({subscription.timezone})
                      {subscription.last_sent_at
                        ? ` · Last sent ${subscription.last_sent_at.slice(0, 16).replace("T", " ")}`
                        : ""}
                    </div>
                  </div>
                  <span
                    className={`kindle-health-badge ${isVerifiedSub ? "is-ok" : "is-warn"}`}
                  >
                    {isVerifiedSub ? "✓ Verified & Active" : "⏳ Pending Verification"}
                  </span>
                </div>

                {(subscription.next_delivery_note || subscription.delivery_note) && (
                  <p className="muted-meta" style={{ margin: "6px 0 8px 0" }}>
                    {subscription.next_delivery_note || subscription.delivery_note}
                  </p>
                )}

                {!isVerifiedSub && (
                  <div className="kindle-verify-box">
                    <label className="field-label" htmlFor="relay-verify-code">
                      Enter 6-Digit Verification Code
                    </label>
                    {isMockMode && subscription.mock_verify_code && (
                      <div className="kindle-mock-hint">
                        <span>
                          <strong>Local Mock Mode:</strong> Test verification code is{" "}
                          <code>{subscription.mock_verify_code}</code>
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setVerifyCode(subscription.mock_verify_code || "")}
                        >
                          Fill Code
                        </button>
                      </div>
                    )}
                    {isGmailCli && !isMockMode && (
                      <div className="kindle-mock-hint">
                        <span>
                          <strong>Live Gmail CLI Mode:</strong> Open the test edition delivered to
                          your Kindle to read your 6-digit verification code on Page 1.
                        </span>
                      </div>
                    )}
                    <div className="inline-add-row" style={{ marginTop: 6 }}>
                      <input
                        id="relay-verify-code"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        className="input-text input-compact"
                        placeholder="6-digit code"
                        value={verifyCode}
                        onChange={(e) =>
                          setVerifyCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-dark"
                        disabled={Boolean(relayBusy) || verifyCode.length !== 6}
                        onClick={() => void handleVerifyRelay()}
                      >
                        {relayBusy === "verify" ? "Verifying…" : "Verify Code"}
                      </button>
                    </div>
                  </div>
                )}

                <div className="kindle-action-row" style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-dark"
                    disabled={Boolean(relayBusy)}
                    onClick={() => void handleSendNowRelay()}
                  >
                    {relayBusy === "send_now" ? "Sending…" : "Send Edition Now"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={Boolean(relayBusy)}
                    onClick={() => void handleSyncBlueprintRelay()}
                  >
                    {relayBusy === "sync" ? "Syncing…" : "Sync Updated Blueprint"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-subtle"
                    disabled={Boolean(relayBusy)}
                    onClick={() => void handleUnsubscribeRelay()}
                  >
                    {relayBusy === "unsubscribe" ? "Removing…" : "Unsubscribe"}
                  </button>
                </div>
              </div>
            )}

            {/* Local Outbox (Mock Mode or Local Gmail CLI Inspection) */}
            {showLocalOutbox && subscription && (
              <div className="kindle-step-card">
                <div className="kindle-step-head">
                  <span className="kicker" style={{ margin: 0 }}>
                    {isGmailCli
                      ? `Recent Local Gmail Deliveries (${mockOutbox.length}) — Inspect Sent .epub`
                      : `Local Mock Outbox (${mockOutbox.length}) — Inspect Generated .epub`}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={outboxBusy}
                    onClick={() =>
                      void refreshMockOutbox(
                        subscription.relay_url || relayUrl,
                        subscription.subscriber_id
                      )
                    }
                  >
                    {outboxBusy ? "Loading…" : "↻ Refresh Outbox"}
                  </button>
                </div>
                {mockOutbox.length === 0 ? (
                  <p className="muted-meta" style={{ margin: "6px 0 0 0" }}>
                    No captured outbox messages yet. Click &ldquo;Send Edition Now&rdquo; above to
                    generate a local EPUB 3 edition.
                  </p>
                ) : (
                  <div className="kindle-outbox-list">
                    {mockOutbox.map((item) => {
                      const dlUrl = getRelayMockDownloadUrl(
                        subscription.relay_url || relayUrl,
                        item.id
                      );
                      const kb = item.epub_bytes
                        ? `${Math.max(1, Math.round(item.epub_bytes / 1024))} KB`
                        : "";
                      return (
                        <div key={item.id} className="kindle-outbox-item">
                          <div>
                            <strong style={{ fontSize: "0.86rem" }}>{item.subject}</strong>
                            <div className="muted-meta" style={{ fontSize: "0.75rem" }}>
                              To: {item.to || subscription.kindle_email}
                              {item.sent_at ? ` · ${item.sent_at.slice(0, 19).replace("T", " ")}` : ""}
                              {item.article_count ? ` · ${item.article_count} stories` : ""}
                              {kb ? ` · ${kb}` : ""}
                              {item.verify_code ? ` · Verify code: ${item.verify_code}` : ""}
                            </div>
                          </div>
                          {dlUrl && (
                            <a
                              href={dlUrl}
                              download={item.filename || "morning-gazette.epub"}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-sm btn-dark"
                            >
                              ⬇ Download .epub
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ==================== TAB 3: OWN GMAIL / APPS SCRIPT (PATH B) ==================== */}
        {activeTab === "apps_script" && (
          <div className="kindle-panel" role="tabpanel">
            <div className="kindle-callout">
              <strong>$0 Forever · Zero External Servers · Your Own Gmail.</strong> Generates a
              self-contained Google Apps Script (<code>Code.gs</code>) with your blueprint baked in
              and a pure-JS uncompressed <code>mimetype</code> EPUB 3 builder.
            </div>

            <div className="kindle-form-grid">
              <div>
                <label className="field-label" htmlFor="gas-kindle-email">
                  Send-to-Kindle Email (@kindle.com)
                </label>
                <input
                  id="gas-kindle-email"
                  type="email"
                  className="input-text input-compact"
                  placeholder={PLACEHOLDER_KINDLE_EMAIL}
                  value={kindleEmail}
                  onChange={(e) => setKindleEmail(e.target.value)}
                />
                {kindleValidation && !kindleValidation.valid && (
                  <div className="kindle-inline-err">{kindleValidation.error}</div>
                )}
              </div>
              <div>
                <label className="field-label" htmlFor="gas-delivery-hour">
                  Daily Delivery Hour
                </label>
                <select
                  id="gas-delivery-hour"
                  className="select-input"
                  value={deliveryHour}
                  onChange={(e) => setDeliveryHour(Number(e.target.value))}
                >
                  {DELIVERY_HOURS.map((h) => (
                    <option key={h} value={h}>
                      {formatDeliveryHour(h)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="field-label" htmlFor="gas-timezone">
                  Timezone
                </label>
                <select
                  id="gas-timezone"
                  className="select-input"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                >
                  {timezoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="field-label" htmlFor="gas-pool-url">
                  Public Daily Pool URL
                </label>
                <input
                  id="gas-pool-url"
                  type="url"
                  className="input-text input-compact"
                  value={poolUrl}
                  onChange={(e) => setPoolUrl(e.target.value)}
                />
              </div>
            </div>

            <ol className="kindle-steps-list" style={{ marginTop: 10 }}>
              <li>
                Open{" "}
                <a href={GOOGLE_APPS_SCRIPT_URL} target="_blank" rel="noopener noreferrer">
                  script.google.com
                </a>{" "}
                → <strong>New project</strong> → replace <code>Code.gs</code> with your personalized
                script below and press Save.
              </li>
              <li>
                Select <code>sendTodaysGazetteNow</code> in the top toolbar and click{" "}
                <strong>Run</strong> (approve Gmail + external URL permission) to receive your
                first test edition. Make sure your Gmail is in{" "}
                <a
                  href={AMAZON_APPROVED_SENDERS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Amazon Approved Senders ↗
                </a>
                .
              </li>
              <li>
                Select <code>setupDailyTrigger</code> and click <strong>Run</strong> once — your
                Kindle now gets a fresh edition every morning at {formatDeliveryHour(deliveryHour)}.
              </li>
            </ol>

            <div className="kindle-action-row">
              <button
                type="button"
                className="btn btn-dark"
                onClick={() => void handleCopyAppsScript()}
              >
                {scriptCopied ? "✓ Copied Code.gs!" : "📋 Copy Script"}
              </button>
              <button type="button" className="btn" onClick={handleDownloadAppsScript}>
                ⬇ Download Code.gs
              </button>
              <a
                href={GOOGLE_APPS_SCRIPT_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn"
              >
                Open script.google.com ↗
              </a>
            </div>

            <div className="kindle-code-wrap">
              <div className="kindle-code-bar">
                <span>Code.gs · Live Personalized Preview</span>
                <span>
                  {appsScriptLineCount} lines · {Math.round(generatedAppsScript.length / 1024)} KB
                </span>
              </div>
              <pre className="kindle-code-preview">
                <code>{generatedAppsScript}</code>
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
