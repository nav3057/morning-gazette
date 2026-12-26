import type { Blueprint } from "../schema/blueprint";
import { getSetting, setSetting } from "../storage/db";
import { sanitizeBlueprintForKindle, validateKindleEmail } from "./kindleAppsScript";

export const KINDLE_RELAY_URL_SETTING_KEY = "kindle_relay_url";
export const KINDLE_RELAY_SUB_SETTING_KEY = "kindle_relay_subscription";
export const KINDLE_DELIVERY_PREFS_SETTING_KEY = "kindle_delivery_prefs";

export interface KindleDeliveryPrefs {
  kindle_email?: string;
  owner_email?: string;
  delivery_hour?: number;
  timezone?: string;
}

export const DEFAULT_KINDLE_RELAY_URL =
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_KINDLE_RELAY_URL || "")
    .trim() || "http://localhost:8787";

export const AMAZON_SEND_TO_KINDLE_URL = "https://www.amazon.com/sendtokindle";
export const AMAZON_APPROVED_SENDERS_URL = [
  "https://www.amazon.com/hz/mycd/myx#",
  "home",
  "settings",
  "pdoc",
].join("/");
export const GOOGLE_APPS_SCRIPT_URL = "https://script.google.com";

export interface RelayHealthResponse {
  ok: boolean;
  provider?: string;
  sender_email?: string;
  pool_url?: string;
  mock_mode?: boolean;
  error?: string;
}

export interface RelaySubscribeRequest {
  kindle_email: string;
  owner_email?: string;
  timezone: string;
  delivery_hour: number;
  blueprint: Blueprint;
}

export interface RelaySubscribeResponse {
  ok: boolean;
  subscriber_id: string;
  manage_token: string;
  sender_email: string;
  status: string;
  test_sent?: boolean;
  mock_verify_code?: string;
  delivery_note?: string;
  error?: string;
}

export interface RelayVerifyResponse {
  ok: boolean;
  status: string;
  next_delivery_note?: string;
  error?: string;
}

export interface RelaySendNowResponse {
  ok: boolean;
  sent_at?: string;
  edition_date?: string;
  article_count?: number;
  epub_bytes?: number;
  provider?: string;
  error?: string;
}

export interface RelayUpdateBlueprintRequest {
  subscriber_id: string;
  manage_token: string;
  blueprint: Blueprint;
  delivery_hour: number;
  timezone: string;
}

export interface RelayMockOutboxItem {
  id: string;
  to: string;
  subject: string;
  sent_at: string;
  filename?: string;
  epub_bytes?: number;
  verify_code?: string;
  edition_date?: string;
  article_count?: number;
  has_epub?: boolean;
}

export interface KindleRelaySubscription {
  relay_url: string;
  subscriber_id: string;
  manage_token: string;
  kindle_email: string;
  owner_email?: string;
  sender_email: string;
  timezone: string;
  delivery_hour: number;
  status: string;
  mock_mode?: boolean;
  mock_verify_code?: string;
  delivery_note?: string;
  next_delivery_note?: string;
  last_sent_at?: string;
  updated_at: string;
}

export const COMMON_TIMEZONES: string[] = [
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "America/Toronto",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Zurich",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Taipei",
  "Australia/Sydney",
  "UTC",
];

export function detectLocalTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && typeof tz === "string") return tz;
  } catch {
    // ignore Intl restrictions
  }
  return "America/Los_Angeles";
}

export function formatDeliveryHour(hour: number): string {
  const h = Math.max(0, Math.min(23, Math.floor(hour)));
  const period = h >= 12 ? "PM" : "AM";
  const hr12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(hr12).padStart(2, "0")}:00 ${period}`;
}

export function isLocalhostRelayUrl(raw: string): boolean {
  try {
    const parsed = new URL(String(raw || "").trim());
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

export function formatRelayProviderLabel(
  provider?: string,
  mockMode?: boolean
): string {
  const p = String(provider || "").trim().toLowerCase();
  if (p === "gmail-cli") return "Local Gmail CLI (Live Kindle Delivery)";
  if (mockMode || p === "mock") return `${provider || "relay"} (Local Mock Mode)`;
  if (p === "resend") return "Resend (Live Mail)";
  if (p === "ses") return "Amazon SES (Live Mail)";
  return provider || "relay";
}

export function normalizeRelayUrl(raw: string): {
  valid: boolean;
  url: string;
  error?: string;
} {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) {
    return { valid: false, url: "", error: "Enter a Cloud Relay URL (e.g. http://localhost:8787)." };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { valid: false, url: "", error: "Relay URL must start with https:// or http://." };
    }
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === "localhost" || host === "127.0.0.1";
    if (parsed.protocol === "http:" && !isLocal) {
      return {
        valid: false,
        url: "",
        error: "Remote relay URLs must use https:// (http:// is allowed only for localhost testing).",
      };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return { valid: true, url: `${parsed.origin}${cleanPath}` };
  } catch {
    return { valid: false, url: "", error: "Invalid Relay URL format." };
  }
}

const OWNER_EMAIL_RE = /^[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9.-]+\.[a-z]{2,}$/i;

export function validateOwnerEmail(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = String(raw || "").trim().toLowerCase();
  if (!normalized) return { valid: true, normalized: "" };
  if (/[\r\n\s<>]/.test(normalized) || normalized.length > 120 || !OWNER_EMAIL_RE.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "Owner email must be a valid email address (for example, reader@example.com) or left blank.",
    };
  }
  return { valid: true, normalized };
}

async function parseRelayJson<T extends { ok?: boolean; error?: string }>(
  resp: Response
): Promise<T> {
  let body: unknown = null;
  try {
    body = await resp.json();
  } catch {
    const text = await resp.text().catch(() => "");
    if (!resp.ok) {
      throw new Error(text || `Relay responded with HTTP ${resp.status}`);
    }
    throw new Error("Relay returned an unreadable response.");
  }
  const obj = (body && typeof body === "object" ? body : {}) as T;
  if (!resp.ok || obj.ok === false) {
    throw new Error(obj.error || `Relay request failed (HTTP ${resp.status}).`);
  }
  return obj;
}

export async function fetchRelayHealth(
  relayUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<RelayHealthResponse> {
  const check = normalizeRelayUrl(relayUrl);
  if (!check.valid) throw new Error(check.error);
  const resp = await fetchImpl(`${check.url}/api/health`, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  return parseRelayJson<RelayHealthResponse>(resp);
}

export async function subscribeKindleRelay(
  relayUrl: string,
  payload: RelaySubscribeRequest,
  fetchImpl: typeof fetch = fetch
): Promise<RelaySubscribeResponse> {
  const urlCheck = normalizeRelayUrl(relayUrl);
  if (!urlCheck.valid) throw new Error(urlCheck.error);
  const emailCheck = validateKindleEmail(payload.kindle_email);
  if (!emailCheck.valid) throw new Error(emailCheck.error);
  const ownerCheck = validateOwnerEmail(payload.owner_email || "");
  if (!ownerCheck.valid) throw new Error(ownerCheck.error);

  const reqBody: RelaySubscribeRequest = {
    kindle_email: emailCheck.normalized,
    ...(ownerCheck.normalized ? { owner_email: ownerCheck.normalized } : {}),
    timezone: payload.timezone || detectLocalTimezone(),
    delivery_hour: Math.max(0, Math.min(23, Math.floor(payload.delivery_hour))),
    blueprint: sanitizeBlueprintForKindle(payload.blueprint),
  };

  const resp = await fetchImpl(`${urlCheck.url}/api/subscribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(reqBody),
  });
  return parseRelayJson<RelaySubscribeResponse>(resp);
}

export async function verifyKindleRelay(
  relayUrl: string,
  subscriberId: string,
  code: string,
  fetchImpl: typeof fetch = fetch
): Promise<RelayVerifyResponse> {
  const urlCheck = normalizeRelayUrl(relayUrl);
  if (!urlCheck.valid) throw new Error(urlCheck.error);
  const cleanCode = String(code || "").trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new Error("Enter the 6-digit verification code.");
  }
  const resp = await fetchImpl(`${urlCheck.url}/api/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ subscriber_id: subscriberId, code: cleanCode }),
  });
  return parseRelayJson<RelayVerifyResponse>(resp);
}

export async function sendNowKindleRelay(
  relayUrl: string,
  subscriberId: string,
  manageToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<RelaySendNowResponse> {
  const urlCheck = normalizeRelayUrl(relayUrl);
  if (!urlCheck.valid) throw new Error(urlCheck.error);
  const resp = await fetchImpl(`${urlCheck.url}/api/send-now`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ subscriber_id: subscriberId, manage_token: manageToken }),
  });
  return parseRelayJson<RelaySendNowResponse>(resp);
}

export async function updateBlueprintKindleRelay(
  relayUrl: string,
  payload: RelayUpdateBlueprintRequest,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean }> {
  const urlCheck = normalizeRelayUrl(relayUrl);
  if (!urlCheck.valid) throw new Error(urlCheck.error);
  const resp = await fetchImpl(`${urlCheck.url}/api/update-blueprint`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      subscriber_id: payload.subscriber_id,
      manage_token: payload.manage_token,
      blueprint: sanitizeBlueprintForKindle(payload.blueprint),
      delivery_hour: Math.max(0, Math.min(23, Math.floor(payload.delivery_hour))),
      timezone: payload.timezone || detectLocalTimezone(),
    }),
  });
  return parseRelayJson<{ ok: boolean }>(resp);
}

export async function unsubscribeKindleRelay(
  relayUrl: string,
  subscriberId: string,
  manageToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean }> {
  const urlCheck = normalizeRelayUrl(relayUrl);
  if (!urlCheck.valid) throw new Error(urlCheck.error);
  const resp = await fetchImpl(`${urlCheck.url}/api/subscribe`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ subscriber_id: subscriberId, manage_token: manageToken }),
  });
  return parseRelayJson<{ ok: boolean }>(resp);
}

export function getRelayMockDownloadUrl(relayUrl: string, itemId: string): string {
  const check = normalizeRelayUrl(relayUrl);
  if (!check.valid) return "";
  return `${check.url}/api/mock/download?id=${encodeURIComponent(itemId)}`;
}

export async function fetchRelayMockOutbox(
  relayUrl: string,
  subscriberId: string,
  fetchImpl: typeof fetch = fetch
): Promise<RelayMockOutboxItem[]> {
  const urlCheck = normalizeRelayUrl(relayUrl);
  if (!urlCheck.valid) throw new Error(urlCheck.error);
  const qs = subscriberId ? `?subscriber_id=${encodeURIComponent(subscriberId)}` : "";
  const resp = await fetchImpl(`${urlCheck.url}/api/mock/outbox${qs}`, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!resp.ok) {
    throw new Error(`Could not load mock outbox (HTTP ${resp.status}).`);
  }
  const data = (await resp.json()) as
    | RelayMockOutboxItem[]
    | {
        ok?: boolean;
        deliveries?: Array<Record<string, unknown>>;
        items?: Array<Record<string, unknown>>;
        messages?: Array<Record<string, unknown>>;
        outbox?: Array<Record<string, unknown>>;
      };

  const rawList: Array<Record<string, unknown>> = Array.isArray(data)
    ? (data as unknown as Array<Record<string, unknown>>)
    : data.deliveries || data.items || data.messages || data.outbox || [];

  return rawList.map((entry, idx) => ({
    id: String(entry.id ?? idx),
    to: String(entry.to ?? entry.kindle_email ?? ""),
    subject: String(entry.subject ?? "The Morning Gazette"),
    sent_at: String(entry.sent_at ?? entry.created_at ?? ""),
    filename: entry.filename ? String(entry.filename) : undefined,
    epub_bytes:
      typeof entry.epub_bytes === "number"
        ? entry.epub_bytes
        : typeof entry.size_bytes === "number"
          ? entry.size_bytes
          : undefined,
    verify_code: entry.verify_code ? String(entry.verify_code) : undefined,
    edition_date: entry.edition_date ? String(entry.edition_date) : undefined,
    article_count: typeof entry.article_count === "number" ? entry.article_count : undefined,
    has_epub:
      typeof entry.has_epub === "boolean"
        ? entry.has_epub
        : typeof entry.has_attachment === "boolean"
          ? entry.has_attachment
          : Boolean(entry.filename || entry.epub_bytes || entry.size_bytes),
  }));
}

export async function loadSavedRelayUrl(): Promise<string> {
  const saved = await getSetting<string>(KINDLE_RELAY_URL_SETTING_KEY);
  return saved && saved.trim() ? saved.trim() : DEFAULT_KINDLE_RELAY_URL;
}

export async function saveRelayUrl(url: string): Promise<void> {
  const trimmed = String(url || "").trim().replace(/\/+$/, "");
  await setSetting(KINDLE_RELAY_URL_SETTING_KEY, trimmed);
}

export async function loadSavedRelaySubscription(): Promise<KindleRelaySubscription | null> {
  const saved = await getSetting<KindleRelaySubscription>(KINDLE_RELAY_SUB_SETTING_KEY);
  if (!saved || typeof saved !== "object" || !saved.subscriber_id) return null;
  return saved;
}

export async function saveRelaySubscription(
  sub: KindleRelaySubscription | null
): Promise<void> {
  if (!sub) {
    await setSetting(KINDLE_RELAY_SUB_SETTING_KEY, "");
    return;
  }
  await setSetting(KINDLE_RELAY_SUB_SETTING_KEY, sub);
}

export async function loadSavedKindlePrefs(): Promise<KindleDeliveryPrefs | null> {
  const saved = await getSetting<KindleDeliveryPrefs>(KINDLE_DELIVERY_PREFS_SETTING_KEY);
  if (!saved || typeof saved !== "object") return null;
  return saved;
}

export async function saveKindlePrefs(prefs: KindleDeliveryPrefs): Promise<void> {
  await setSetting(KINDLE_DELIVERY_PREFS_SETTING_KEY, prefs);
}
