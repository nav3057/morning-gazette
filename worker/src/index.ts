/**
 * Stateless House-Trial AI Proxy for The Morning Gazette (Cloudflare Worker).
 *
 * - Keeps GEMINI_API_KEY strictly server-side (Cloudflare Worker Secret).
 * - Enforces 10 calls/user/day (hashed anonymous IP + client token; zero PII stored)
 *   and 200 calls/day globally across all visitors.
 * - Returns HTTP 429 `{ code: "HOUSE_LIMIT_REACHED" }` when capped so the PWA
 *   smoothly prompts the reader to paste their own free Gemini/Groq key.
 */

export interface Env {
  GEMINI_API_KEY: string;
  MG_QUOTA: KVNamespace;
  USER_DAILY_LIMIT?: string;
  GLOBAL_DAILY_LIMIT?: string;
  ALLOWED_ORIGINS?: string;
}

const MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
];

function corsHeaders(origin: string, allowedCsv: string): Record<string, string> {
  const allowed = allowedCsv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowOrigin =
    allowed.length === 0 || allowed.includes("*") || allowed.includes(origin)
      ? origin || "*"
      : allowed[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-MG-Client-Id",
    "Vary": "Origin",
  };
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 24);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin") || "";
    const headers = {
      "Content-Type": "application/json",
      ...corsHeaders(origin, env.ALLOWED_ORIGINS || ""),
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/v1/generate") {
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers });
    }

    if (!env.GEMINI_API_KEY) {
      return new Response(
        JSON.stringify({ code: "HOUSE_LIMIT_REACHED", error: "House proxy key not configured" }),
        { status: 503, headers }
      );
    }

    const userLimit = Math.max(1, Number(env.USER_DAILY_LIMIT || 10));
    const globalLimit = Math.max(10, Number(env.GLOBAL_DAILY_LIMIT || 200));
    const today = new Date().toISOString().slice(0, 10);

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const clientId = (request.headers.get("X-MG-Client-Id") || "").slice(0, 64);
    const userHash = await sha256Hex(`${today}:${ip}:${clientId}`);

    const userKey = `u:${today}:${userHash}`;
    const globalKey = `g:${today}`;

    const [uRaw, gRaw] = await Promise.all([
      env.MG_QUOTA.get(userKey),
      env.MG_QUOTA.get(globalKey),
    ]);
    const uCount = Number(uRaw || 0);
    const gCount = Number(gRaw || 0);

    if (uCount >= userLimit) {
      return new Response(
        JSON.stringify({
          code: "HOUSE_LIMIT_REACHED",
          scope: "user",
          limit: userLimit,
          message: `Daily free trial limit reached (${userLimit} calls/day). Paste your own free Gemini or Groq key to continue.`,
        }),
        { status: 429, headers }
      );
    }

    if (gCount >= globalLimit) {
      return new Response(
        JSON.stringify({
          code: "HOUSE_LIMIT_REACHED",
          scope: "global",
          limit: globalLimit,
          message: `Daily House Editor pool (${globalLimit} calls/day) is full today. Paste your own free Gemini or Groq key to continue.`,
        }),
        { status: 429, headers }
      );
    }

    let body: { prompt?: string; temperature?: number; maxOutputTokens?: number };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), { status: 400, headers });
    }

    const prompt = String(body.prompt || "").trim();
    if (!prompt || prompt.length > 45_000) {
      return new Response(JSON.stringify({ error: "Prompt missing or too large" }), {
        status: 400,
        headers,
      });
    }

    // Increment counters with 36-hour TTL
    await Promise.all([
      env.MG_QUOTA.put(userKey, String(uCount + 1), { expirationTtl: 129_600 }),
      env.MG_QUOTA.put(globalKey, String(gCount + 1), { expirationTtl: 129_600 }),
    ]);

    let lastStatus = 502;
    let lastErr = "Upstream Gemini call failed";
    for (const model of MODELS) {
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent`;
      const resp = await fetch(geminiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: typeof body.temperature === "number" ? body.temperature : 0.4,
            maxOutputTokens: Math.min(16384, Number(body.maxOutputTokens || 8192)),
          },
        }),
      });
      if (!resp.ok) {
        lastStatus = resp.status;
        lastErr = (await resp.text()).slice(0, 200);
        if (resp.status === 429 || resp.status === 404 || resp.status === 503) continue;
        break;
      }
      const data = (await resp.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
      };
      const parts = data.candidates?.[0]?.content?.parts || [];
      const text =
        parts
          .filter((p) => !p.thought && typeof p.text === "string")
          .map((p) => p.text)
          .join("") || parts.map((p) => p.text || "").join("");

      return new Response(
        JSON.stringify({
          text,
          model,
          remaining_user_calls: Math.max(0, userLimit - (uCount + 1)),
        }),
        { status: 200, headers }
      );
    }

    return new Response(JSON.stringify({ error: lastErr }), { status: lastStatus, headers });
  },
};
