import type { D1RelayStore } from "./db.js";
import {
  buildRawMimeMessage,
  sanitizeFilename,
  sanitizeHeaderValue,
  uint8ArrayToBase64,
} from "./mime.js";
import type { MailProvider, RelayEnv } from "./types.js";

export interface SendKindleEpubInput {
  subscriberId: string;
  toEmail: string;
  subject: string;
  textBody: string;
  filename: string;
  epubBytes: Uint8Array;
  verifyCode?: string | null;
  unsubscribeUrl?: string;
  now?: Date;
}

export interface SendKindleResult {
  ok: boolean;
  provider: MailProvider;
  messageId?: string;
  error?: string;
}

export function resolveMailProvider(env: RelayEnv): MailProvider {
  const explicit = String(env.MAIL_PROVIDER || "").trim().toLowerCase();
  if (
    explicit === "resend" ||
    explicit === "ses" ||
    explicit === "mock" ||
    explicit === "gmail-cli"
  ) {
    return explicit;
  }
  if (env.RESEND_API_KEY) return "resend";
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) return "ses";
  return "mock";
}

export function resolveSenderEmail(env: RelayEnv): string {
  const raw = sanitizeHeaderValue(env.SENDER_EMAIL || "");
  return raw || "gazette@example.com";
}

export function resolveSenderName(env: RelayEnv): string {
  const raw = sanitizeHeaderValue(env.SENDER_NAME || "");
  return raw || "Morning Gazette";
}

// =============================================================================
// Resend REST API Payload Builder & Sender
// =============================================================================

export interface ResendEmailPayload {
  from: string;
  to: string[];
  subject: string;
  text: string;
  attachments: Array<{
    filename: string;
    content: string;
    content_type: string;
  }>;
  headers?: Record<string, string>;
}

export function buildResendPayload(
  env: RelayEnv,
  input: SendKindleEpubInput
): ResendEmailPayload {
  const fromEmail = resolveSenderEmail(env);
  const fromName = resolveSenderName(env);
  const payload: ResendEmailPayload = {
    from: `${fromName} <${fromEmail}>`,
    to: [sanitizeHeaderValue(input.toEmail)],
    subject: sanitizeHeaderValue(input.subject),
    text: input.textBody,
    attachments: [
      {
        filename: sanitizeFilename(input.filename),
        content: uint8ArrayToBase64(input.epubBytes),
        content_type: "application/epub+zip",
      },
    ],
  };
  if (input.unsubscribeUrl) {
    payload.headers = {
      "List-Unsubscribe": `<${sanitizeHeaderValue(input.unsubscribeUrl)}>`,
    };
  }
  return payload;
}

// =============================================================================
// Pure Web Crypto AWS Signature Version 4 (SES v2 Raw MIME)
// =============================================================================

function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return bytesToHex(digest);
}

async function hmacSha256(
  keyBytes: ArrayBuffer | Uint8Array,
  message: string
): Promise<Uint8Array> {
  const keyBuf =
    keyBytes instanceof Uint8Array ? toArrayBuffer(keyBytes) : keyBytes;
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBuf,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    toArrayBuffer(new TextEncoder().encode(message))
  );
  return new Uint8Array(sig);
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso, // YYYYMMDDTHHMMSSZ
    dateStamp: iso.slice(0, 8), // YYYYMMDD
  };
}

export interface AwsSigV4Params {
  method: string;
  url: string;
  body: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  contentType?: string;
  date?: Date;
}

export async function signAwsV4Request(
  params: AwsSigV4Params
): Promise<Record<string, string>> {
  const parsedUrl = new URL(params.url);
  const host = parsedUrl.host;
  const canonicalUri = parsedUrl.pathname || "/";
  const canonicalQuery = "";
  const { amzDate, dateStamp } = formatAmzDate(params.date ?? new Date());
  const payloadHash = await sha256Hex(params.body);

  const headerPairs: Array<[string, string]> = [
    ["content-type", params.contentType || "application/json"],
    ["host", host],
    ["x-amz-content-sha256", payloadHash],
    ["x-amz-date", amzDate],
  ];
  if (params.sessionToken) {
    headerPairs.push(["x-amz-security-token", params.sessionToken]);
  }
  headerPairs.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = headerPairs.map(([k, v]) => `${k}:${v.trim()}\n`).join("");
  const signedHeaders = headerPairs.map(([k]) => k).join(";");

  const canonicalRequest = [
    params.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${params.region}/${params.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmacSha256(
    new TextEncoder().encode(`AWS4${params.secretAccessKey}`),
    dateStamp
  );
  const kRegion = await hmacSha256(kDate, params.region);
  const kService = await hmacSha256(kRegion, params.service);
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = bytesToHex(await hmacSha256(kSigning, stringToSign));

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const out: Record<string, string> = {
    "Content-Type": params.contentType || "application/json",
    "X-Amz-Date": amzDate,
    "X-Amz-Content-Sha256": payloadHash,
    Authorization: authorization,
  };
  if (params.sessionToken) {
    out["X-Amz-Security-Token"] = params.sessionToken;
  }
  return out;
}

export function buildSesRawEmailPayload(
  env: RelayEnv,
  input: SendKindleEpubInput
): {
  endpoint: string;
  region: string;
  rawMime: string;
  bodyJson: string;
} {
  const region = sanitizeHeaderValue(env.AWS_REGION || "us-east-1") || "us-east-1";
  const fromEmail = resolveSenderEmail(env);
  const fromName = resolveSenderName(env);
  const rawMime = buildRawMimeMessage({
    fromEmail,
    fromName,
    toEmail: input.toEmail,
    subject: input.subject,
    textBody: input.textBody,
    attachmentFilename: input.filename,
    attachmentBytes: input.epubBytes,
    attachmentContentType: "application/epub+zip",
    unsubscribeUrl: input.unsubscribeUrl,
    date: input.now,
  });

  const rawBytes = new TextEncoder().encode(rawMime);
  const payload = {
    FromEmailAddress: `${fromName} <${fromEmail}>`,
    Destination: {
      ToAddresses: [sanitizeHeaderValue(input.toEmail)],
    },
    Content: {
      Raw: {
        Data: uint8ArrayToBase64(rawBytes),
      },
    },
  };

  return {
    endpoint: `https://email.${region}.amazonaws.com/v2/email/outbound-emails`,
    region,
    rawMime,
    bodyJson: JSON.stringify(payload),
  };
}

// =============================================================================
// Unified Provider Dispatcher
// =============================================================================

export async function sendKindleEpub(
  env: RelayEnv,
  store: D1RelayStore,
  input: SendKindleEpubInput
): Promise<SendKindleResult> {
  const provider = resolveMailProvider(env);
  const fetchImpl = env.FETCH_IMPL || fetch;
  const now = input.now ?? new Date();

  if (provider === "mock") {
    const id = crypto.randomUUID();
    await store.saveMockDelivery({
      id,
      subscriber_id: input.subscriberId,
      to: sanitizeHeaderValue(input.toEmail),
      subject: sanitizeHeaderValue(input.subject),
      filename: sanitizeFilename(input.filename),
      epub_bytes: input.epubBytes.byteLength,
      epub_base64: uint8ArrayToBase64(input.epubBytes),
      verify_code: input.verifyCode ?? null,
      sent_at: now.toISOString(),
    });
    return { ok: true, provider: "mock", messageId: id };
  }

  if (provider === "gmail-cli") {
    if (!env.CUSTOM_MAILER) {
      return {
        ok: false,
        provider: "gmail-cli",
        error: "gmail-cli provider is only available via local-server.ts (npm run dev:local)",
      };
    }
    const sent = await env.CUSTOM_MAILER(input);
    if (!sent.ok) {
      return {
        ok: false,
        provider: "gmail-cli",
        error: sent.error || "gmail-cli delivery failed",
      };
    }
    // Also store in local outbox so the user/tester can inspect the exact delivered .epub
    // (verify_code is kept null so the code is read from the physical Kindle / EPUB Page 1, never leaked via JSON)
    const id = sent.messageId || crypto.randomUUID();
    await store.saveMockDelivery({
      id,
      subscriber_id: input.subscriberId,
      to: sanitizeHeaderValue(input.toEmail),
      subject: sanitizeHeaderValue(input.subject),
      filename: sanitizeFilename(input.filename),
      epub_bytes: input.epubBytes.byteLength,
      epub_base64: uint8ArrayToBase64(input.epubBytes),
      verify_code: null,
      sent_at: now.toISOString(),
    });
    return { ok: true, provider: "gmail-cli", messageId: id };
  }

  if (provider === "resend") {
    const apiKey = String(env.RESEND_API_KEY || "").trim();
    if (!apiKey) {
      return { ok: false, provider: "resend", error: "RESEND_API_KEY is not configured" };
    }
    const payload = buildResendPayload(env, input);
    const resp = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      return {
        ok: false,
        provider: "resend",
        error: `Resend HTTP ${resp.status}: ${errBody.slice(0, 240)}`,
      };
    }
    const data = (await resp.json().catch(() => ({}))) as { id?: string };
    return { ok: true, provider: "resend", messageId: data.id };
  }

  // Amazon SES v2
  const accessKeyId = String(env.AWS_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = String(env.AWS_SECRET_ACCESS_KEY || "").trim();
  if (!accessKeyId || !secretAccessKey) {
    return {
      ok: false,
      provider: "ses",
      error: "AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY are not configured",
    };
  }
  const { endpoint, region, bodyJson } = buildSesRawEmailPayload(env, input);
  const signedHeaders = await signAwsV4Request({
    method: "POST",
    url: endpoint,
    body: bodyJson,
    region,
    service: "ses",
    accessKeyId,
    secretAccessKey,
    sessionToken: env.AWS_SESSION_TOKEN,
    contentType: "application/json",
    date: now,
  });

  const resp = await fetchImpl(endpoint, {
    method: "POST",
    headers: signedHeaders,
    body: bodyJson,
  });
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "");
    return {
      ok: false,
      provider: "ses",
      error: `Amazon SES HTTP ${resp.status}: ${errBody.slice(0, 240)}`,
    };
  }
  const data = (await resp.json().catch(() => ({}))) as { MessageId?: string };
  return { ok: true, provider: "ses", messageId: data.MessageId };
}
