import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MemoryD1Database } from "./db.js";
import worker, { DEFAULT_DAILY_POOL_URL } from "./index.js";
import { sanitizeFilename } from "./mime.js";
import type {
  CustomMailerInput,
  CustomMailerResult,
  DailyPool,
  RelayEnv,
} from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_POOL_FILE = path.resolve(__dirname, "../../web/public/daily_pool.json");

export type ExecFileRunner = (
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeout?: number }
) => Promise<{ stdout: string; stderr: string }>;

function defaultExecFileRunner(
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeout?: number }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || stdout || error.message || "").trim();
        reject(new Error(detail || `Command "${file}" failed`));
        return;
      }
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

export interface GmailCliMailerOptions {
  gmailAccount?: string;
  execFileImpl?: ExecFileRunner;
  timeoutMs?: number;
}

/**
 * Local-dev-only mailer adapter for `PROVIDER=gmail-cli` (NEVER imported by src/index.ts).
 * Writes the EPUB to a private OS temp directory, invokes:
 *   gmail mutate send-with-attachment --to <kindle_email> --subject <subject> --body <body> --file <tmp.epub>
 * passing optional GMAIL_ACCOUNT as AGY_ACCOUNT, and always removes the temp file in `finally`.
 */
export function createGmailCliMailer(
  options: GmailCliMailerOptions = {}
): (input: CustomMailerInput) => Promise<CustomMailerResult> {
  const runner = options.execFileImpl || defaultExecFileRunner;
  const timeout = options.timeoutMs ?? 45_000;
  const account = String(options.gmailAccount || "").trim();

  return async (input: CustomMailerInput): Promise<CustomMailerResult> => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mg-kindle-"));
    const safeName = sanitizeFilename(input.filename);
    const finalName = safeName.toLowerCase().endsWith(".epub")
      ? safeName
      : `${safeName}.epub`;
    const tmpPath = path.join(tmpDir, finalName);

    try {
      await writeFile(tmpPath, input.epubBytes);

      const childEnv: NodeJS.ProcessEnv = { ...process.env };
      if (account) {
        childEnv.AGY_ACCOUNT = account;
      }

      const args = [
        "mutate",
        "send-with-attachment",
        "--to",
        input.toEmail,
        "--subject",
        input.subject,
        "--body",
        input.textBody,
        "--file",
        tmpPath,
      ];

      const { stdout } = await runner("gmail", args, {
        env: childEnv,
        timeout,
      });

      let messageId: string | undefined;
      const idMatch = stdout.match(/"id"\s*:\s*"([^"]+)"/) || stdout.match(/\bid[:=]\s*([A-Za-z0-9_-]+)/i);
      if (idMatch) {
        messageId = idMatch[1];
      }
      return { ok: true, messageId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `gmail-cli send failed: ${msg.slice(0, 260)}` };
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

async function loadLocalOrRemotePool(poolUrl: string): Promise<DailyPool> {
  // Prefer the local repo's web/public/daily_pool.json unless DAILY_POOL_URL was explicitly set
  if (!process.env.DAILY_POOL_URL) {
    try {
      const raw = await readFile(LOCAL_POOL_FILE, "utf8");
      return JSON.parse(raw) as DailyPool;
    } catch {
      // Fall back to remote URL cleanly if local file is absent
    }
  }
  const resp = await fetch(poolUrl, { headers: { Accept: "application/json" } });
  if (!resp.ok) {
    throw new Error(`Failed to fetch daily pool from ${poolUrl} (HTTP ${resp.status})`);
  }
  return (await resp.json()) as DailyPool;
}

function readNodeRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function startLocalServer(): http.Server {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || "127.0.0.1";
  const provider = (
    process.env.PROVIDER ||
    process.env.MAIL_PROVIDER ||
    "mock"
  )
    .trim()
    .toLowerCase();
  const gmailAccount = String(process.env.GMAIL_ACCOUNT || "").trim();
  const senderEmail = (
    process.env.SENDER_EMAIL ||
    (provider === "gmail-cli"
      ? gmailAccount || "your-local-gmail"
      : "gazette@example.com")
  ).trim();
  const senderName = (process.env.SENDER_NAME || "Morning Gazette").trim();
  const allowedOrigin = (process.env.ALLOWED_ORIGIN || "*").trim();
  const publicBaseUrl = (
    process.env.PUBLIC_BASE_URL || `http://localhost:${port}`
  ).trim();
  const remotePoolUrl = (
    process.env.DAILY_POOL_URL || DEFAULT_DAILY_POOL_URL
  ).trim();

  const memoryDb = new MemoryD1Database();
  const env: RelayEnv = {
    DB: memoryDb,
    MAIL_PROVIDER: provider,
    SENDER_EMAIL: senderEmail,
    SENDER_NAME: senderName,
    DAILY_POOL_URL: remotePoolUrl,
    ALLOWED_ORIGIN: allowedOrigin,
    PUBLIC_BASE_URL: publicBaseUrl,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
    AWS_SESSION_TOKEN: process.env.AWS_SESSION_TOKEN,
    AWS_REGION: process.env.AWS_REGION || "us-east-1",
    ENABLE_WEATHER: process.env.ENABLE_WEATHER || "true",
    POOL_FETCHER: loadLocalOrRemotePool,
    ...(provider === "gmail-cli"
      ? { CUSTOM_MAILER: createGmailCliMailer({ gmailAccount }) }
      : {}),
  };

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "GET").toUpperCase();
      const originHost = req.headers.host || `localhost:${port}`;
      const fullUrl = `http://${originHost}${req.url || "/"}`;

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item);
        } else if (v !== undefined) {
          headers.set(k, v);
        }
      }

      const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
      const bodyBuf = hasBody ? await readNodeRequestBody(req) : undefined;

      const webRequest = new Request(fullUrl, {
        method,
        headers,
        body:
          hasBody && bodyBuf && bodyBuf.length > 0
            ? new Uint8Array(bodyBuf)
            : undefined,
      });

      const webResponse = await worker.fetch(webRequest, env);
      res.statusCode = webResponse.status;
      webResponse.headers.forEach((val, key) => {
        res.setHeader(key, val);
      });

      const outBytes = new Uint8Array(await webResponse.arrayBuffer());
      res.end(outBytes);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.end(JSON.stringify({ ok: false, error: message }));
    }
  });

  server.listen(port, host, () => {
    console.log("");
    console.log("Morning Gazette Kindle Relay (Local Dev Server)");
    console.log(`  URL:          http://localhost:${port}`);
    console.log(`  Provider:     ${provider} (in-memory D1 shim)`);
    console.log(
      `  Sender:       ${provider === "gmail-cli" ? (gmailAccount ? "<configured gmail account>" : "your-local-gmail") : senderEmail}`
    );
    console.log(
      `  Pool Source:  ${process.env.DAILY_POOL_URL ? remotePoolUrl : "../web/public/daily_pool.json (fallback: remote)"}`
    );
    console.log("  Endpoints:    GET /api/health, POST /api/subscribe, POST /api/verify,");
    console.log("                POST /api/send-now, POST /api/update-blueprint, DELETE /api/subscribe,");
    console.log("                GET /api/unsubscribe, GET /api/mock/outbox, GET /api/mock/download");
    console.log("");
  });

  return server;
}

const isMainEntry =
  typeof process !== "undefined" &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  startLocalServer();
}
