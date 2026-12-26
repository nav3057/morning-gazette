import { GoogleGenAI } from "@google/genai";

export const TEXT_FALLBACK_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-4-helium",
] as const;

export const TTS_FALLBACK_MODELS = [
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
] as const;

export type AiProviderId = "gemini" | "groq" | "openrouter";

export function detectAiProvider(apiKey: string): AiProviderId {
  const k = (apiKey || "").trim();
  if (k.startsWith("gsk_")) return "groq";
  if (k.startsWith("sk-or-")) return "openrouter";
  return "gemini";
}

export function getProviderDisplayName(apiKey: string): string {
  const p = detectAiProvider(apiKey);
  if (p === "groq") return "Groq Free (Llama 3.3 70B)";
  if (p === "openrouter") return "OpenRouter Free";
  return "Google Gemini";
}

async function generateOpenAiCompatJson<T = Record<string, unknown>>(
  apiKey: string,
  prompt: string,
  provider: "groq" | "openrouter",
  temperature = 0.4
): Promise<T> {
  const endpoint =
    provider === "groq"
      ? "https://api.groq.com/openai/v1/chat/completions"
      : "https://openrouter.ai/api/v1/chat/completions";
  const models =
    provider === "groq"
      ? ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"]
      : ["google/gemini-2.5-flash:free", "meta-llama/llama-3.3-70b-instruct:free"];

  let lastError: unknown = null;
  for (const model of models) {
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey.trim()}`,
          ...(provider === "openrouter"
            ? { "HTTP-Referer": typeof window !== "undefined" ? window.location.origin : "https://nav3057.github.io/morning-gazette/" }
            : {}),
        },
        body: JSON.stringify({
          model,
          temperature,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: "You are a senior newspaper editor. Return ONLY valid JSON matching the requested schema.",
            },
            { role: "user", content: prompt },
          ],
        }),
      });
      if (!resp.ok) {
        const errBody = await resp.text().catch(() => "");
        const err = new Error(`${provider.toUpperCase()} HTTP ${resp.status}: ${errBody.slice(0, 140)}`);
        lastError = err;
        if (resp.status === 429 || resp.status === 404 || resp.status === 503) {
          continue;
        }
        throw err;
      }
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content || "";
      return extractJsonObject<T>(content);
    } catch (err) {
      lastError = err;
      if (isRetryableModelError(err)) continue;
      throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export function formatFriendlyAiError(err: unknown, apiKey?: string): string {
  const raw = err instanceof Error ? err.message : String(err || "Unknown AI error");
  const provider = getProviderDisplayName(apiKey || "");
  if (/API_KEY_INVALID|401|403|invalid api key|incorrect api key/i.test(raw)) {
    return `${provider} rejected this API key — double-check you copied the full key cleanly.`;
  }
  if (/429|RESOURCE_EXHAUSTED|rate limit|quota/i.test(raw)) {
    return `${provider} free quota hit (429). Wait a minute, try a free Groq key (gsk_…), or read in key-free mode.`;
  }
  if (/404|NOT_FOUND/i.test(raw)) {
    return `${provider} model unavailable for this key (404) — fell back cleanly to local edition.`;
  }
  if (/Failed to fetch|NetworkError|CORS/i.test(raw)) {
    return `Could not reach ${provider} (network/offline) — compiled local edition instead.`;
  }
  return `${provider} error (${raw.slice(0, 110)}) — fell back to local edition.`;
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
  const msg = String(err || "");
  return ["429", "503", "404", "RESOURCE_EXHAUSTED", "UNAVAILABLE", "NOT_FOUND"].some(
    (code) => msg.includes(code)
  );
}

export async function generateGeminiJson<T = Record<string, unknown>>(
  apiKey: string,
  prompt: string,
  options?: {
    model?: string;
    temperature?: number;
  }
): Promise<T> {
  if (!apiKey.trim()) {
    throw new Error("Missing API key.");
  }
  const provider = detectAiProvider(apiKey);
  if (provider === "groq" || provider === "openrouter") {
    return generateOpenAiCompatJson<T>(apiKey, prompt, provider, options?.temperature ?? 0.4);
  }
  const ai = new GoogleGenAI({ apiKey: apiKey.trim() });
  const preferred = options?.model || TEXT_FALLBACK_MODELS[0];
  const models = [preferred, ...TEXT_FALLBACK_MODELS.filter((m) => m !== preferred)];

  let lastError: unknown = null;
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            temperature: options?.temperature ?? 0.4,
            maxOutputTokens: 16384,
          },
        });
        return extractJsonObject<T>(response.text || "");
      } catch (err) {
        lastError = err;
        if (err instanceof SyntaxError && attempt === 0) {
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
