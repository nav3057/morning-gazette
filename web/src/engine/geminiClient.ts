import { GoogleGenAI } from "@google/genai";
import { recordTelemetryApiCall, recordTelemetryWorkerRpc } from "./ranker/telemetry";

export const TEXT_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite-preview",
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
] as const;

export const GROQ_FALLBACK_MODELS = [
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-20b",
  "llama-3.3-70b-versatile",
] as const;

export const OPENROUTER_FALLBACK_MODELS = [
  "google/gemini-2.5-flash-lite:free",
  "google/gemini-2.5-flash:free",
  "meta-llama/llama-3.3-70b-instruct:free",
  "openrouter/free",
] as const;

export const LOCAL_STORAGE_API_KEY = "mg_byok_api_key";
export const LOCAL_STORAGE_VERIFIED_MODEL = "mg_byok_verified_model";
export const LOCAL_STORAGE_VERIFIED_PROVIDER = "mg_byok_verified_provider";

/** Strip all whitespace/newlines from pasted API keys. */
export function sanitizeApiKey(rawKey?: string | null): string {
  return (rawKey || "").replace(/\s+/g, "").trim();
}

export function readStoredApiKey(): string {
  try {
    if (typeof window === "undefined" || !window.localStorage) return "";
    return sanitizeApiKey(window.localStorage.getItem(LOCAL_STORAGE_API_KEY));
  } catch {
    return "";
  }
}

export function writeStoredApiKey(rawKey: string): string {
  const clean = sanitizeApiKey(rawKey);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      if (clean) {
        window.localStorage.setItem(LOCAL_STORAGE_API_KEY, clean);
      } else {
        window.localStorage.removeItem(LOCAL_STORAGE_API_KEY);
        window.localStorage.removeItem(LOCAL_STORAGE_VERIFIED_MODEL);
        window.localStorage.removeItem(LOCAL_STORAGE_VERIFIED_PROVIDER);
      }
    }
  } catch {
    // ignore storage quota/privacy restrictions
  }
  return clean;
}

export function clearStoredApiKey(): void {
  writeStoredApiKey("");
}

export function readStoredVerifiedMeta(): { model: string; provider: string } {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return { model: "", provider: "" };
    }
    return {
      model: (window.localStorage.getItem(LOCAL_STORAGE_VERIFIED_MODEL) || "").trim(),
      provider: (window.localStorage.getItem(LOCAL_STORAGE_VERIFIED_PROVIDER) || "").trim(),
    };
  } catch {
    return { model: "", provider: "" };
  }
}

export function writeStoredVerifiedMeta(model: string, provider = ""): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    if (model.trim()) {
      window.localStorage.setItem(LOCAL_STORAGE_VERIFIED_MODEL, model.trim());
    } else {
      window.localStorage.removeItem(LOCAL_STORAGE_VERIFIED_MODEL);
    }
    if (provider.trim()) {
      window.localStorage.setItem(LOCAL_STORAGE_VERIFIED_PROVIDER, provider.trim());
    } else {
      window.localStorage.removeItem(LOCAL_STORAGE_VERIFIED_PROVIDER);
    }
  } catch {
    // ignore
  }
}

export const TTS_FALLBACK_MODELS = [
  "gemini-3.1-flash-tts-preview",
  "gemini-2.5-flash-preview-tts",
  "gemini-3.8-flash-lite-tts",
] as const;

export type AiProviderId = "gemini" | "groq" | "openrouter" | "house_proxy";

export const HOUSE_PROXY_SENTINEL = "__HOUSE_TRIAL__";

export function normalizeHouseProxyUrl(rawValue?: string): string {
  const raw = (rawValue || "").trim();
  if (!raw) return "";
  // Defensively unwrap Markdown links like [https://...](https://...), quotes, or angle brackets
  const mdMatch = raw.match(/\((https?:\/\/[^\s)]+)\)/i);
  const directMatch = raw.match(/https?:\/\/[^\s\]\)"'<>]+/i);
  const extracted = mdMatch?.[1] || directMatch?.[0] || "";
  return extracted.replace(/\/+$/, "");
}

export function getHouseProxyUrl(): string {
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const nodeEnv = (
    globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  const raw = viteEnv?.VITE_HOUSE_AI_PROXY_URL || nodeEnv?.VITE_HOUSE_AI_PROXY_URL || "";
  return normalizeHouseProxyUrl(raw);
}

export function hasEffectiveAiAccess(apiKey?: string): boolean {
  const k = (apiKey || "").trim();
  return Boolean(k) || Boolean(getHouseProxyUrl());
}

export function resolveEffectiveApiKey(apiKey?: string): string {
  const k = (apiKey || "").trim();
  if (k) return k;
  return getHouseProxyUrl() ? HOUSE_PROXY_SENTINEL : "";
}

function getOrCreateAnonymousClientId(): string {
  try {
    if (typeof window === "undefined" || !window.localStorage) return "anon";
    const key = "mg_anon_trial_id";
    let id = window.localStorage.getItem(key);
    if (!id) {
      id = `mg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return "anon";
  }
}

export function detectAiProvider(apiKey: string): AiProviderId {
  const k = sanitizeApiKey(apiKey);
  if (k === HOUSE_PROXY_SENTINEL) return "house_proxy";
  if (k.startsWith("gsk_")) return "groq";
  if (k.startsWith("sk-or-")) return "openrouter";
  // Both classic AIza... keys and newer AQ.... Google AI Studio / Vertex Express auth keys
  if (k.startsWith("AIza") || k.startsWith("AQ.")) return "gemini";
  return "gemini";
}

export function getProviderDisplayName(apiKey: string): string {
  const p = detectAiProvider(apiKey);
  if (p === "house_proxy") return "House AI Trial (Free)";
  if (p === "groq") return "Groq";
  if (p === "openrouter") return "OpenRouter";
  return "Google Gemini";
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  if (typeof AbortController === "undefined" || timeoutMs <= 0) {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) {
      const timeoutErr = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function generateOpenAiCompatJson<T = Record<string, unknown>>(
  apiKey: string,
  prompt: string,
  provider: "groq" | "openrouter",
  temperature = 0.4,
  timeoutMs = 45_000
): Promise<{ data: T; model: string }> {
  const endpoint =
    provider === "groq"
      ? "https://api.groq.com/openai/v1/chat/completions"
      : "https://openrouter.ai/api/v1/chat/completions";
  const models =
    provider === "groq" ? GROQ_FALLBACK_MODELS : OPENROUTER_FALLBACK_MODELS;
  const cleanKey = sanitizeApiKey(apiKey);

  let lastError: unknown = null;
  for (const model of models) {
    try {
      const resp = await fetchWithTimeout(
        endpoint,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cleanKey}`,
            ...(provider === "openrouter"
              ? {
                  "HTTP-Referer":
                    typeof window !== "undefined"
                      ? window.location.origin
                      : "https://nav3057.github.io/morning-gazette/",
                  "X-Title": "The Morning Gazette",
                }
              : {}),
          },
          body: JSON.stringify({
            model,
            temperature,
            response_format: { type: "json_object" },
            messages: [
              {
                role: "system",
                content:
                  "You are a senior newspaper editor. Return ONLY valid JSON matching the requested schema.",
              },
              { role: "user", content: prompt },
            ],
          }),
        },
        timeoutMs
      );
      if (!resp.ok) {
        const errBody = await resp.text().catch(() => "");
        const err = new Error(
          `${provider.toUpperCase()} HTTP ${resp.status} (${model}): ${errBody.slice(0, 160)}`
        ) as Error & { status?: number };
        err.status = resp.status;
        lastError = err;
        if (resp.status === 429 || resp.status === 404 || resp.status === 503 || resp.status === 400) {
          if (resp.status === 400 && !/model|response_format|not found|decommissioned/i.test(errBody)) {
            throw err;
          }
          continue;
        }
        throw err;
      }
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content || "";
      return { data: extractJsonObject<T>(content), model };
    } catch (err) {
      lastError = err;
      if (isRetryableModelError(err)) continue;
      throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

let activeHouseBuildId = "";
let activeHouseBuildStartedAt = 0;

export function beginHouseTrialBuild(): string {
  activeHouseBuildId = `bld_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  activeHouseBuildStartedAt = Date.now();
  return activeHouseBuildId;
}

/** Reuse an in-flight build ID (e.g., started during profile refinement) so 1 paper = 1 build. */
export function ensureHouseTrialBuild(): string {
  if (activeHouseBuildId && Date.now() - activeHouseBuildStartedAt < 180_000) {
    return activeHouseBuildId;
  }
  return beginHouseTrialBuild();
}

export function clearHouseTrialBuild(): void {
  activeHouseBuildId = "";
  activeHouseBuildStartedAt = 0;
}

export function formatFriendlyAiError(err: unknown, apiKey?: string): string {
  const raw = err instanceof Error ? err.message : String(err || "Unknown AI error");
  const providerId = detectAiProvider(apiKey || "");
  const provider = getProviderDisplayName(apiKey || "");
  if (/HOUSE_LIMIT_REACHED/i.test(raw)) {
    if (/global/i.test(raw)) {
      return "Today's complimentary AI editing pool has reached capacity. Add your own Gemini, Groq, or OpenRouter key in the Editor's Desk to continue.";
    }
    return "You have used your complimentary AI-edited editions. Add your own Gemini, Groq, or OpenRouter key in the Editor's Desk to continue.";
  }
  if (/ACCESS_TOKEN_TYPE_UNSUPPORTED/i.test(raw)) {
    return `${provider} could not authorize this key. Please confirm it is an active Google AI Studio or Vertex Express key with the Generative Language API enabled.`;
  }
  if (/API_KEY_INVALID|401|403|invalid api key|incorrect api key|UNAUTHENTICATED|PERMISSION_DENIED/i.test(raw)) {
    if (providerId === "house_proxy") {
      return "House AI Trial is temporarily unavailable due to an upstream service configuration issue. Please retry shortly or add your own free Gemini or Groq key in the Editor's Desk.";
    }
    return `${provider} could not verify this API key. Please check that the full key was copied cleanly and try again.`;
  }
  if (/429|RESOURCE_EXHAUSTED|rate limit|quota/i.test(raw)) {
    return `${provider} is temporarily rate-limited. Please wait a moment and retry, or switch providers in the Editor's Desk.`;
  }
  if (/404|NOT_FOUND/i.test(raw)) {
    return `The selected ${provider} model is currently unavailable for this key. Add or switch your API key in the Editor's Desk.`;
  }
  if (/timed out|TimeoutError|AbortError/i.test(raw)) {
    return `${provider} timed out while editing your paper. Please retry or switch providers in the Editor's Desk.`;
  }
  if (/HTTP 5\d\d|HTTP 4\d\d|House AI Proxy/i.test(raw)) {
    return `${provider} returned a service error (${raw.slice(0, 80)}). Please retry in a moment or add your own API key in the Editor's Desk.`;
  }
  if (/Failed to fetch|NetworkError|CORS|TypeError: Load failed/i.test(raw)) {
    return `Could not reach ${provider}. Check your connection or add a direct API key in the Editor's Desk.`;
  }
  return `Editorial AI could not complete this build. Add a free Gemini, Groq, or OpenRouter key in the Editor's Desk and retry.`;
}

function extractJsonObject<T = Record<string, unknown>>(text: string): T {
  let cleaned = (text || "").trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenced) {
    cleaned = fenced[1].trim();
  }
  if (!cleaned.startsWith("{")) {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      cleaned = cleaned.slice(start, end + 1);
    }
  }
  cleaned = cleaned.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ");
  return JSON.parse(cleaned) as T;
}

function isRetryableModelError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  if (status === 404 || status === 429 || status === 503 || status === 500) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err || "");
  if (/API_KEY_INVALID|API key not valid|invalid api key|PERMISSION_DENIED/i.test(msg)) {
    return false;
  }
  return [
    "429",
    "503",
    "404",
    "RESOURCE_EXHAUSTED",
    "UNAVAILABLE",
    "NOT_FOUND",
    "not found for API version",
    "is not supported for generateContent",
    "overloaded",
    "timed out",
    "TimeoutError",
    "AbortError",
  ].some((code) => msg.toLowerCase().includes(code.toLowerCase()));
}

async function callGeminiEndpointOnce(
  endpointUrl: string,
  apiKey: string,
  model: string,
  prompt: string,
  temperature: number,
  maxOutputTokens: number,
  timeoutMs: number
): Promise<string> {
  const resp = await fetchWithTimeout(
    endpointUrl,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": sanitizeApiKey(apiKey),
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature,
          maxOutputTokens,
        },
      }),
    },
    timeoutMs
  );

  if (!resp.ok) {
    let errDetail = "";
    try {
      const errJson = (await resp.json()) as {
        error?: { message?: string; status?: string; details?: Array<{ reason?: string }> };
      };
      const reason = errJson?.error?.details?.find((d) => d.reason)?.reason;
      errDetail = [reason, errJson?.error?.message || errJson?.error?.status]
        .filter(Boolean)
        .join(": ");
    } catch {
      errDetail = await resp.text().catch(() => "");
    }
    const err = new Error(
      `Gemini HTTP ${resp.status} (${model}): ${errDetail.slice(0, 180) || resp.statusText}`
    ) as Error & { status?: number };
    err.status = resp.status;
    throw err;
  }

  const data = (await resp.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      finishReason?: string;
    }>;
  };
  const parts = data.candidates?.[0]?.content?.parts || [];
  // Ignore any thinking-only parts on 2.5/3 reasoning models and take the JSON answer part
  const textPart =
    parts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join("") ||
    parts.map((p) => p.text || "").join("");
  if (!textPart.trim()) {
    throw new Error(`Gemini (${model}) returned an empty response.`);
  }
  return textPart;
}

async function callGeminiRestOnce(
  apiKey: string,
  model: string,
  prompt: string,
  temperature: number,
  maxOutputTokens = 8192,
  timeoutMs = 45_000
): Promise<string> {
  const cleanKey = sanitizeApiKey(apiKey);
  const aiStudioUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;
  try {
    return await callGeminiEndpointOnce(
      aiStudioUrl,
      cleanKey,
      model,
      prompt,
      temperature,
      maxOutputTokens,
      timeoutMs
    );
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    // Newer AQ. keys issued via Vertex AI Express Mode authenticate on aiplatform.googleapis.com
    if (cleanKey.startsWith("AQ.") && (status === 401 || status === 403)) {
      const vertexExpressUrl = `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(
        model
      )}:generateContent`;
      return await callGeminiEndpointOnce(
        vertexExpressUrl,
        cleanKey,
        model,
        prompt,
        temperature,
        maxOutputTokens,
        timeoutMs
      );
    }
    throw err;
  }
}

export interface AiJsonResult<T = Record<string, unknown>> {
  data: T;
  provider: AiProviderId;
  providerLabel: string;
  model: string;
}

const sleepMs = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function generateAiJsonWithMeta<T = Record<string, unknown>>(
  apiKey: string,
  prompt: string,
  options?: {
    model?: string;
    temperature?: number;
    maxOutputTokens?: number;
    timeoutMs?: number;
    retryDelayMs?: number;
    stage?: string;
  }
): Promise<AiJsonResult<T>> {
  const trimmedKey = sanitizeApiKey(apiKey);
  if (!trimmedKey) {
    throw new Error("Missing API key.");
  }
  const provider = detectAiProvider(trimmedKey);
  const providerLabel = getProviderDisplayName(trimmedKey);
  const timeoutMs = options?.timeoutMs ?? 45_000;
  const stage = options?.stage || "unknown";
  const startedAt = Date.now();
  const retryDelay429 = () =>
    typeof options?.retryDelayMs === "number"
      ? options.retryDelayMs
      : 1900 + Math.floor(Math.random() * 350);

  if (provider === "house_proxy") {
    const proxyUrl = getHouseProxyUrl();
    if (!proxyUrl) {
      throw new Error("HOUSE_LIMIT_REACHED: House AI proxy is not configured.");
    }
    let lastProxyErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const resp = await fetchWithTimeout(
          `${proxyUrl}/v1/generate`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-MG-Client-Id": getOrCreateAnonymousClientId(),
              ...(activeHouseBuildId ? { "X-MG-Build-Id": activeHouseBuildId } : {}),
            },
            body: JSON.stringify({
              prompt,
              temperature: options?.temperature ?? 0.4,
              maxOutputTokens: options?.maxOutputTokens ?? 8192,
            }),
          },
          timeoutMs
        );
        if (!resp.ok) {
          const errBody = await resp.text().catch(() => "");
          // Only treat explicit HOUSE_LIMIT_REACHED quota exhaustion as terminal;
          // generic upstream HTTP 429 rate-limits retry once after ~2s backoff!
          if (/HOUSE_LIMIT_REACHED/i.test(errBody)) {
            throw new Error(`HOUSE_LIMIT_REACHED: ${errBody.slice(0, 160)}`);
          }
          const httpErr = new Error(
            `House AI Proxy HTTP ${resp.status}: ${errBody.slice(0, 160)}`
          ) as Error & { status?: number };
          httpErr.status = resp.status;
          throw httpErr;
        }
        const data = (await resp.json()) as { text?: string; json?: T; model?: string };
        const parsed =
          data.json && typeof data.json === "object"
            ? data.json
            : extractJsonObject<T>(data.text || "");
        const respChars = typeof data.text === "string" ? data.text.length : JSON.stringify(parsed).length;
        const resolvedModel = data.model || "house-proxy";
        recordTelemetryApiCall({
          stage,
          provider,
          model: resolvedModel,
          promptChars: prompt.length,
          responseChars: respChars,
          latencyMs: Date.now() - startedAt,
          ok: true,
        });
        return {
          data: parsed,
          provider,
          providerLabel,
          model: resolvedModel,
        };
      } catch (err) {
        lastProxyErr = err;
        const st = (err as { status?: number } | null)?.status;
        if (
          attempt === 0 &&
          (err instanceof SyntaxError || st === 429 || st === 500 || st === 502 || st === 503 || st === 504)
        ) {
          if (st === 429) {
            await sleepMs(retryDelay429());
          }
          continue;
        }
        recordTelemetryApiCall({
          stage,
          provider,
          model: "house-proxy",
          promptChars: prompt.length,
          responseChars: 0,
          latencyMs: Date.now() - startedAt,
          ok: false,
        });
        throw err;
      }
    }
    throw lastProxyErr instanceof Error ? lastProxyErr : new Error(String(lastProxyErr));
  }
  if (provider === "groq" || provider === "openrouter") {
    const res = await generateOpenAiCompatJson<T>(
      trimmedKey,
      prompt,
      provider,
      options?.temperature ?? 0.4,
      timeoutMs
    );
    recordTelemetryApiCall({
      stage,
      provider,
      model: res.model,
      promptChars: prompt.length,
      responseChars: JSON.stringify(res.data).length,
      latencyMs: Date.now() - startedAt,
      ok: true,
    });
    return {
      data: res.data,
      provider,
      providerLabel,
      model: res.model,
    };
  }
  const preferred = options?.model || TEXT_FALLBACK_MODELS[0];
  const models = [preferred, ...TEXT_FALLBACK_MODELS.filter((m) => m !== preferred)];

  let lastError: unknown = null;
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const rawText = await callGeminiRestOnce(
          trimmedKey,
          model,
          prompt,
          options?.temperature ?? 0.4,
          options?.maxOutputTokens ?? 8192,
          timeoutMs
        );
        recordTelemetryApiCall({
          stage,
          provider,
          model,
          promptChars: prompt.length,
          responseChars: rawText.length,
          latencyMs: Date.now() - startedAt,
          ok: true,
        });
        return {
          data: extractJsonObject<T>(rawText),
          provider,
          providerLabel,
          model,
        };
      } catch (err) {
        lastError = err;
        const st = (err as { status?: number } | null)?.status;
        if (err instanceof SyntaxError && attempt === 0) {
          continue;
        }
        if (st === 429 && attempt === 0) {
          await sleepMs(retryDelay429());
          continue;
        }
        if (isRetryableModelError(err)) {
          break;
        }
        throw err;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export interface LiveNewsQuerySpec {
  query: string;
  domain: string;
  label?: string;
  type?: "search" | "geo";
  city?: string;
  interest_tag?: string;
  max_age_hours?: number;
  ladder_level?: "L0" | "L1" | "L2";
}

export interface LiveFetchedItem {
  id: string;
  title: string;
  source: string;
  url: string;
  domain: string;
  topic_key: string;
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  full_text_allowed: boolean;
  content_type: "article";
  published_at: string;
  snippet: string;
  query_label?: string;
  geo_tag?: string;
  interest_tag?: string;
  snippet_quality?: "rich" | "headline_only";
  is_live_wire?: boolean;
  ladder_level?: "L0" | "L1" | "L2";
  freshness_window?: "72h" | "120h";
}

export interface LiveQuotesResult {
  quotes: Record<string, { price: string; change_pct: string; is_up: boolean }>;
  source: string;
  fetched_at: string;
}

/**
 * Fetch live persona-targeted news via our stateless Cloudflare Worker RSS proxy.
 * Sends up to 12 targeted geo + per-interest search queries and preserves geo_tag,
 * interest_tag, and snippet_quality metadata. Gracefully returns [] if offline.
 */
export async function fetchLivePersonaNews(
  queries: LiveNewsQuerySpec[],
  maxPerQuery = 8
): Promise<LiveFetchedItem[]> {
  const proxyUrl = getHouseProxyUrl();
  if (!proxyUrl || !Array.isArray(queries) || queries.length === 0) return [];
  const payloadQueries = queries.slice(0, 12).map((q) => ({
    query: q.query,
    domain: q.domain,
    ...(q.label ? { label: q.label } : {}),
    ...(q.type ? { type: q.type } : {}),
    ...(q.city ? { city: q.city } : {}),
    ...(q.interest_tag ? { interest_tag: q.interest_tag } : {}),
    ...(typeof q.max_age_hours === "number" ? { max_age_hours: q.max_age_hours } : {}),
    ...(q.ladder_level ? { ladder_level: q.ladder_level } : {}),
  }));
  try {
    recordTelemetryWorkerRpc(1);
    const resp = await fetchWithTimeout(
      `${proxyUrl}/v1/fetch-news`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ queries: payloadQueries, maxPerQuery }),
      },
      14_000
    );
    if (!resp.ok) return [];
    const data = (await resp.json()) as { items?: LiveFetchedItem[] };
    if (!Array.isArray(data.items)) return [];
    return data.items.map((item) => ({
      ...item,
      ...(item.geo_tag ? { geo_tag: String(item.geo_tag) } : {}),
      ...(item.interest_tag ? { interest_tag: String(item.interest_tag) } : {}),
      ...(item.snippet_quality === "rich" || item.snippet_quality === "headline_only"
        ? { snippet_quality: item.snippet_quality }
        : {}),
      ...(item.ladder_level === "L0" || item.ladder_level === "L1" || item.ladder_level === "L2"
        ? { ladder_level: item.ladder_level }
        : {}),
      ...(item.freshness_window === "72h" || item.freshness_window === "120h"
        ? { freshness_window: item.freshness_window }
        : {}),
      is_live_wire: true,
    }));
  } catch {
    return [];
  }
}

/**
 * Fetch live market quotes for watchlist tickers via our stateless Worker,
 * returning quote map plus provenance source and timestamp.
 */
export async function fetchLiveQuotes(
  symbols: string[]
): Promise<LiveQuotesResult> {
  const proxyUrl = getHouseProxyUrl();
  if (!proxyUrl || !Array.isArray(symbols) || symbols.length === 0) {
    return { quotes: {}, source: "Yahoo Finance", fetched_at: "" };
  }
  try {
    recordTelemetryWorkerRpc(1);
    const resp = await fetchWithTimeout(
      `${proxyUrl}/v1/quotes`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbols: symbols.slice(0, 15) }),
      },
      6_000
    );
    if (!resp.ok) {
      return { quotes: {}, source: "Yahoo Finance", fetched_at: "" };
    }
    const data = (await resp.json()) as {
      quotes?: Record<string, { price: string; change_pct: string; is_up: boolean }>;
      source?: string;
      fetched_at?: string;
    };
    const quotes = data.quotes && typeof data.quotes === "object" ? data.quotes : {};
    const hasAny = Object.keys(quotes).length > 0;
    return {
      quotes,
      source: typeof data.source === "string" && data.source.trim() ? data.source.trim() : "Yahoo Finance",
      fetched_at:
        typeof data.fetched_at === "string" && data.fetched_at.trim()
          ? data.fetched_at.trim()
          : hasAny
            ? new Date().toISOString()
            : "",
    };
  } catch {
    return { quotes: {}, source: "Yahoo Finance", fetched_at: "" };
  }
}

export async function generateGeminiJson<T = Record<string, unknown>>(
  apiKey: string,
  prompt: string,
  options?: {
    model?: string;
    temperature?: number;
    maxOutputTokens?: number;
  }
): Promise<T> {
  const res = await generateAiJsonWithMeta<T>(apiKey, prompt, options);
  return res.data;
}

export interface ApiKeyTestResult {
  ok: boolean;
  provider: string;
  providerId?: AiProviderId;
  model?: string;
  latencyMs: number;
  message: string;
}

/**
 * 10-token live connectivity test for Gemini (AIza… / AQ.…), Groq (gsk_…), or OpenRouter (sk-or-…) keys.
 * Reports exact provider + model on success, or clear human-readable reason on failure.
 */
export async function testAiApiKey(apiKey: string): Promise<ApiKeyTestResult> {
  const trimmed = sanitizeApiKey(apiKey);
  const provider = detectAiProvider(trimmed);
  const providerLabel = getProviderDisplayName(trimmed);
  const start = Date.now();
  if (!trimmed) {
    return {
      ok: false,
      provider: providerLabel,
      providerId: provider,
      latencyMs: 0,
      message: "Paste an API key first (Gemini AIza… or AQ.…, Groq gsk_…, or OpenRouter sk-or-…).",
    };
  }

  if (provider === "groq" || provider === "openrouter") {
    try {
      const res = await generateOpenAiCompatJson(
        trimmed,
        'Return ONLY JSON: {"ok": true}',
        provider,
        0,
        12_000
      );
      const ms = Date.now() - start;
      return {
        ok: true,
        provider: providerLabel,
        providerId: provider,
        model: res.model,
        latencyMs: ms,
        message: `Connected to ${providerLabel} (${res.model}) in ${ms}ms.`,
      };
    } catch (err) {
      return {
        ok: false,
        provider: providerLabel,
        providerId: provider,
        latencyMs: Date.now() - start,
        message: formatFriendlyAiError(err, trimmed),
      };
    }
  }

  // Try each Gemini model in order so we can report the EXACT working model or failure
  let lastErr: unknown = null;
  for (const model of TEXT_FALLBACK_MODELS) {
    try {
      const txt = await callGeminiRestOnce(trimmed, model, 'Return ONLY JSON: {"ok": true}', 0, 64, 12_000);
      extractJsonObject(txt);
      const ms = Date.now() - start;
      return {
        ok: true,
        provider: providerLabel,
        providerId: provider,
        model,
        latencyMs: ms,
        message: `Connected to ${providerLabel} (${model}) in ${ms}ms.`,
      };
    } catch (err) {
      lastErr = err;
      if (isRetryableModelError(err)) {
        continue;
      }
      break;
    }
  }

  return {
    ok: false,
    provider: providerLabel,
    providerId: provider,
    latencyMs: Date.now() - start,
    message: formatFriendlyAiError(lastErr, trimmed),
  };
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^;]+;base64,/, "").trim();
  if (typeof atob === "function") {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  // Node / Vitest fallback
  return new Uint8Array(Buffer.from(clean, "base64"));
}

export interface SpeechTurnInput {
  speaker: string;
  style?: string;
  text: string;
}

export async function generateGeminiAudio(
  apiKey: string,
  turns: SpeechTurnInput[],
  options?: {
    model?: string;
    voice?: string;
    cohostVoice?: string;
    multiSpeaker?: boolean;
  }
): Promise<{ audioBytes: Uint8Array; mimeType: string; modelUsed: string }> {
  if (!apiKey.trim()) {
    throw new Error("Missing Gemini API key for Morning Audio.");
  }

  const ai = new GoogleGenAI({
    apiKey: apiKey.trim(),
    apiVersion: "v1beta",
  });

  const preferred = options?.model || TTS_FALLBACK_MODELS[0];
  const models = [preferred, ...TTS_FALLBACK_MODELS.filter((m) => m !== preferred)];
  const voiceA = options?.voice || "Kore";
  const voiceB = options?.cohostVoice || "Puck";
  const isMulti = Boolean(options?.multiSpeaker && turns.some((t) => t.speaker !== turns[0]?.speaker));

  // Keep total spoken characters within safe single-request budget while preserving turn annotations
  const boundedTurns: SpeechTurnInput[] = [];
  let charBudget = 4800;
  for (const turn of turns) {
    const cleanText = (turn.text || "").trim();
    if (!cleanText || charBudget <= 0) continue;
    const clipped = cleanText.length <= charBudget ? cleanText : cleanText.slice(0, charBudget).trim();
    boundedTurns.push({ ...turn, text: clipped });
    charBudget -= clipped.length;
  }
  if (boundedTurns.length === 0) {
    throw new Error("No spoken script content to synthesize.");
  }

  const contentItems = boundedTurns.map((t) => ({
    type: "text",
    text: t.text,
    annotations: [
      {
        type: "speech_metadata",
        style: t.style || (isMulti ? "conversational studio analyst" : "clear, calm morning news anchor"),
        ...(isMulti ? { speaker: t.speaker } : {}),
      },
    ],
  }));

  const inputPayload = [{ type: "user_input", content: contentItems }];
  const responseFormat = { type: "audio", mime_type: "audio/wav" };
  const speechConfig = isMulti
    ? {
        speakers: [
          { speaker: "Anchor", voice: voiceA },
          { speaker: "Analyst", voice: voiceB },
        ],
      }
    : [{ voice: voiceA }];

  let lastError: unknown = null;
  for (const model of models) {
    try {
      const interaction = await ai.interactions.create({
        model,
        input: inputPayload,
        response_format: responseFormat,
        generation_config: {
          speech_config: speechConfig,
        },
      } as unknown as Parameters<typeof ai.interactions.create>[0]);

      const chunks: Uint8Array[] = [];
      let mimeType = "audio/wav";

      const pushAudioData = (rawData: unknown, rawMime?: unknown) => {
        if (typeof rawData === "string" && rawData.length > 0) {
          chunks.push(decodeBase64ToBytes(rawData));
        } else if (rawData instanceof Uint8Array && rawData.byteLength > 0) {
          chunks.push(rawData);
        }
        if (typeof rawMime === "string" && rawMime) {
          mimeType = rawMime;
        }
      };

      const collectContent = (items: Array<Record<string, unknown>> | undefined) => {
        if (!Array.isArray(items)) return;
        for (const item of items) {
          if (!item || typeof item !== "object") continue;
          if (item.type === "audio" && item.data !== undefined) {
            pushAudioData(item.data, item.mime_type);
          }
          if (Array.isArray(item.content)) {
            collectContent(item.content as Array<Record<string, unknown>>);
          }
        }
      };

      const rawInteraction = interaction as unknown as {
        output_audio?: string | { data?: unknown; mime_type?: unknown };
        outputs?: Array<Record<string, unknown>>;
        steps?: Array<Record<string, unknown>>;
      };

      if (rawInteraction.output_audio !== undefined && rawInteraction.output_audio !== null) {
        if (typeof rawInteraction.output_audio === "string") {
          pushAudioData(rawInteraction.output_audio);
        } else if (typeof rawInteraction.output_audio === "object") {
          pushAudioData(rawInteraction.output_audio.data, rawInteraction.output_audio.mime_type);
        }
      }

      collectContent(rawInteraction.outputs);

      if (chunks.length === 0 && Array.isArray(rawInteraction.steps)) {
        for (const step of rawInteraction.steps) {
          if (!step || typeof step !== "object") continue;
          if (step.type === "audio" && step.data !== undefined) {
            pushAudioData(step.data, step.mime_type);
          }
          if (Array.isArray(step.content)) {
            collectContent(step.content as Array<Record<string, unknown>>);
          }
        }
      }

      if (chunks.length === 0) {
        throw new Error(`No audio bytes returned by ${model}.`);
      }

      const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
      const merged = new Uint8Array(totalLen);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }

      return { audioBytes: merged, mimeType, modelUsed: model };
    } catch (err) {
      lastError = err;
      if (isRetryableModelError(err)) {
        continue;
      }
      throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
