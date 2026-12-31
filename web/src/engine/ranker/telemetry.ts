/**
 * Client-only BuildTelemetry recorder (zero Worker/KV edits).
 * Tracks API calls, prompt/response chars + char-based token estimates (~4 chars/token),
 * estimated Durable Object RPC count, beat coverage, and ranker shadow diagnostics.
 */
import type { BuildTelemetry, TelemetryApiCall } from "./types";

interface ActiveTelemetrySession {
  buildId: string;
  apiCalls: TelemetryApiCall[];
  doRpcCount: number;
}

let activeSession: ActiveTelemetrySession | null = null;
let lastCompletedTelemetry: BuildTelemetry | null = null;

export function estimateTokensFromChars(chars: number): number {
  return Math.max(0, Math.ceil(chars / 4));
}

export function beginBuildTelemetrySession(buildId?: string): string {
  const id = buildId || `mg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  activeSession = {
    buildId: id,
    apiCalls: [],
    doRpcCount: 0,
  };
  return id;
}

export function recordTelemetryApiCall(entry: {
  stage?: string;
  provider: string;
  model: string;
  promptChars: number;
  responseChars: number;
  latencyMs: number;
  ok: boolean;
}): void {
  if (!activeSession) return;
  const estPrompt = estimateTokensFromChars(entry.promptChars);
  const estResp = estimateTokensFromChars(entry.responseChars);
  activeSession.apiCalls.push({
    stage: entry.stage || "unknown",
    provider: entry.provider,
    model: entry.model,
    prompt_chars: entry.promptChars,
    response_chars: entry.responseChars,
    est_prompt_tokens: estPrompt,
    est_response_tokens: estResp,
    latency_ms: Math.round(entry.latencyMs),
    ok: entry.ok,
  });
  // House proxy /v1/generate performs 2 DO RPCs (reserve + record)
  if (entry.provider === "house_proxy") {
    activeSession.doRpcCount += 2;
  }
}

export function recordTelemetryWorkerRpc(count = 1): void {
  if (!activeSession) return;
  activeSession.doRpcCount += Math.max(0, count);
}

export function snapshotActiveTelemetrySession(): {
  buildId: string;
  apiCalls: TelemetryApiCall[];
  doRpcCount: number;
} {
  if (!activeSession) {
    return { buildId: `mg-${Date.now().toString(36)}`, apiCalls: [], doRpcCount: 0 };
  }
  return {
    buildId: activeSession.buildId,
    apiCalls: [...activeSession.apiCalls],
    doRpcCount: activeSession.doRpcCount,
  };
}

export function finishBuildTelemetry(telemetry: BuildTelemetry): void {
  lastCompletedTelemetry = telemetry;
  activeSession = null;
  (globalThis as { __MG_LAST_BUILD_TELEMETRY__?: BuildTelemetry }).__MG_LAST_BUILD_TELEMETRY__ =
    telemetry;
}

export function getLastBuildTelemetry(): BuildTelemetry | null {
  return lastCompletedTelemetry;
}
