const HEADER_UNSAFE_RE = /[\r\n\x00-\x1f\x7f]+/g;

export function sanitizeHeaderValue(value: string): string {
  return String(value ?? "")
    .replace(HEADER_UNSAFE_RE, " ")
    .trim();
}

export function sanitizeFilename(name: string): string {
  const cleaned = sanitizeHeaderValue(name)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "morning-gazette.epub";
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let chunk = "";
    for (let j = 0; j < slice.length; j += 1) {
      chunk += String.fromCharCode(slice[j]);
    }
    binary += chunk;
  }
  return btoa(binary);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function wrapBase64Lines(base64: string, width = 76): string {
  const lines: string[] = [];
  for (let i = 0; i < base64.length; i += width) {
    lines.push(base64.slice(i, i + width));
  }
  return lines.join("\r\n");
}

const RFC5322_SPECIALS_RE = /[()<>@,;:\\".\[\]]/;

/**
 * RFC 2047 UTF-8 Base64 header encoding with strict <= 75 char encoded-words.
 * Splits strictly on Unicode code-point boundaries (<= 45 UTF-8 bytes per word ->
 * <= 60 base64 chars + 12 wrapper chars = 72 <= 75) and folds with CRLF + SPACE.
 */
export function encodeRfc2047IfNeeded(text: string): string {
  const clean = sanitizeHeaderValue(text);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;

  const encoder = new TextEncoder();
  const maxChunkBytes = 45;
  const words: string[] = [];
  let currentBytes: number[] = [];

  for (const ch of clean) {
    const chBytes = encoder.encode(ch);
    if (currentBytes.length > 0 && currentBytes.length + chBytes.length > maxChunkBytes) {
      words.push(`=?UTF-8?B?${uint8ArrayToBase64(new Uint8Array(currentBytes))}?=`);
      currentBytes = [];
    }
    for (let i = 0; i < chBytes.length; i += 1) {
      currentBytes.push(chBytes[i]);
    }
  }
  if (currentBytes.length > 0) {
    words.push(`=?UTF-8?B?${uint8ArrayToBase64(new Uint8Array(currentBytes))}?=`);
  }

  return words.join("\r\n ");
}

function formatDisplayName(name: string): string {
  const clean = sanitizeHeaderValue(name);
  if (!clean) return "";
  if (!/^[\x20-\x7e]*$/.test(clean)) {
    return encodeRfc2047IfNeeded(clean);
  }
  if (RFC5322_SPECIALS_RE.test(clean)) {
    return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return clean;
}

export interface MimeEmailInput {
  fromEmail: string;
  fromName?: string;
  toEmail: string;
  subject: string;
  textBody: string;
  attachmentFilename: string;
  attachmentBytes: Uint8Array;
  attachmentContentType?: string;
  unsubscribeUrl?: string;
  date?: Date;
  boundary?: string;
}

/**
 * Builds an RFC 5322 + RFC 2045 multipart/mixed raw MIME message suitable
 * for Amazon SES v2 `Content.Raw.Data` (base64-encoded).
 */
export function buildRawMimeMessage(input: MimeEmailInput): string {
  const fromEmail = sanitizeHeaderValue(input.fromEmail);
  const fromName = input.fromName ? sanitizeHeaderValue(input.fromName) : "";
  const fromHeader = fromName
    ? `${formatDisplayName(fromName)} <${fromEmail}>`
    : fromEmail;
  const toHeader = sanitizeHeaderValue(input.toEmail);
  const subjectHeader = encodeRfc2047IfNeeded(input.subject);
  const filename = sanitizeFilename(input.attachmentFilename);
  const contentType = sanitizeHeaderValue(
    input.attachmentContentType || "application/epub+zip"
  );
  const boundary =
    input.boundary ||
    `mg_boundary_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

  const date = input.date ?? new Date();
  const domainPart = fromEmail.includes("@") ? fromEmail.split("@")[1] : "example.com";
  const messageId = `<${crypto.randomUUID()}@${sanitizeHeaderValue(domainPart)}>`;

  const headers: string[] = [
    `From: ${fromHeader}`,
    `To: ${toHeader}`,
    `Subject: ${subjectHeader}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${messageId}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];

  if (input.unsubscribeUrl) {
    const cleanUnsub = sanitizeHeaderValue(input.unsubscribeUrl);
    if (cleanUnsub) {
      headers.push(`List-Unsubscribe: <${cleanUnsub}>`);
    }
  }

  const textBodyNormalized = String(input.textBody ?? "")
    .replace(/\r?\n/g, "\r\n")
    .trimEnd();
  const isPure7BitSafe =
    /^[\x09\x0a\x0d\x20-\x7e]*$/.test(textBodyNormalized) &&
    textBodyNormalized.split("\r\n").every((line) => line.length <= 900);
  const textEncoding = isPure7BitSafe ? "7bit" : "base64";
  const encodedTextBody = isPure7BitSafe
    ? textBodyNormalized
    : wrapBase64Lines(uint8ArrayToBase64(new TextEncoder().encode(textBodyNormalized)), 76);
  const attachmentB64 = wrapBase64Lines(uint8ArrayToBase64(input.attachmentBytes), 76);

  const parts = [
    headers.join("\r\n"),
    "",
    `--${boundary}`,
    `Content-Type: text/plain; charset="utf-8"`,
    `Content-Transfer-Encoding: ${textEncoding}`,
    "",
    encodedTextBody,
    "",
    `--${boundary}`,
    `Content-Type: ${contentType}; name="${filename}"`,
    `Content-Disposition: attachment; filename="${filename}"`,
    `Content-Transfer-Encoding: base64`,
    "",
    attachmentB64,
    "",
    `--${boundary}--`,
    "",
  ];

  return parts.join("\r\n");
}
