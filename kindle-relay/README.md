# Morning Gazette — Kindle Delivery Relay (Path A)

A zero-bloat **Cloudflare Worker + Cloudflare D1** automatic daily Send-to-Kindle delivery service for Morning Gazette.

It fetches the daily static `daily_pool.json` once per hourly cron window, compiles a personalized 5-screen strict-XML **EPUB 3** broadsheet for each due subscriber (preserving the locked **Outside Your Bubble** slot, `<= 2` per-publisher cap, word-boundary Ecosystem Lenses, optional Open-Meteo weather, and pre-enriched `ai_brief` / `ai_takeaways` on open-access/corroborated items), and emails it directly to their `@kindle.com` / `@free.kindle.com` address via **Resend**, **Amazon SES v2** (pure Web Crypto AWS SigV4), or **Local Mock Mode**.

---

## 1. Zero-Account Local Testing (`npm run dev:local`)

Test the complete end-to-end flow locally in under 30 seconds with **zero Cloudflare, Resend, or AWS accounts**:

```bash
cd kindle-relay
npm install
npm run dev:local
```

This runs the exact Worker router on `http://localhost:8787` using:
- An in-memory Cloudflare D1 shim (`MemoryD1Database`)
- Local `../web/public/daily_pool.json` (with automatic remote fallback)
- `MAIL_PROVIDER=mock`, which captures every `.epub` in `/api/mock/outbox` and serves raw `.epub` files at `/api/mock/download?id=...`

Quick verification from a second terminal:

```bash
curl -s http://localhost:8787/api/health
```

Then open Morning Gazette (`http://localhost:4173`), click **Kindle Delivery → Daily Autopilot (Cloud Relay)**, verify the Relay URL is `http://localhost:8787`, subscribe with a test Kindle address (e.g., `reader1@kindle.com`), copy the mock 6-digit code, verify, and download the generated `.epub` directly from the Mock Outbox!

### Local Real-Kindle Testing via `gmail-cli` (Optional)

If you have the local `gmail` CLI connected and want to deliver real `.epub` editions directly to your physical Kindle from `localhost:8787` (without deploying to Cloudflare or configuring Resend/SES yet):

```bash
PROVIDER=gmail-cli GMAIL_ACCOUNT=you@example.com npm run dev:local
```

In `gmail-cli` mode:
- `GET /api/health` reports `provider: "gmail-cli"` and `mock_mode: false`.
- `POST /api/subscribe` sends the real verification `.epub` via `gmail mutate send-with-attachment`, omits `mock_verify_code` from the JSON response (so you read the 6-digit code straight off Page 1 on your Kindle), and saves a copy to the local outbox for inspection.
- `GMAIL_ACCOUNT` is passed to the `gmail` CLI as `AGY_ACCOUNT` (omit it to use your default connected Gmail account).
- Temp `.epub` files are always deleted immediately after delivery.

---

## 2. REST API Contract

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/health` | Service status, active `provider`, `sender_email`, `pool_url`, and `mock_mode` flag |
| `POST /api/subscribe` | Validates `@kindle.com` / `@free.kindle.com`, sanitizes blueprint (`<= 48 KB`), rate-limits (`5/hr` per email), stores unverified row, sends test `.epub` with Page 1 6-digit verification code |
| `POST /api/verify` | Verifies `{ subscriber_id, code }` and activates daily scheduled delivery |
| `POST /api/send-now` | Authenticated with `{ subscriber_id, manage_token }`; compiles & sends fresh `.epub` immediately |
| `POST /api/update-blueprint` | Authenticated update for `blueprint`, `delivery_hour` (`0..23`), and/or `timezone` (IANA) |
| `DELETE /api/subscribe` | Authenticated `{ subscriber_id, manage_token }` deletion |
| `GET /api/unsubscribe?token=...` | One-click unsubscribe confirmation HTML page |
| `GET /api/mock/outbox?subscriber_id=...` | *(Mock mode only)* Lists recent captured mock deliveries |
| `GET /api/mock/download?id=...` | *(Mock mode only)* Downloads raw `application/epub+zip` bytes |

---

## 3. 5-Minute Production Deploy (Cloudflare Workers + D1)

### Step 1: Authenticate Wrangler & Create D1 Database

```bash
cd kindle-relay
npm install
npx wrangler login
npx wrangler d1 create morning-gazette-kindle
```

Copy the returned `database_id` into `kindle-relay/wrangler.toml`, then apply the schema:

```bash
npm run db:migrate:remote
```

### Step 2: Configure Your Email Provider (Choose Resend OR Amazon SES)

#### Option A — Resend (Fastest, Free Tier: 3,000 emails/month, 100/day)

1. Sign up at [resend.com](https://resend.com), add and verify your sending domain (e.g., `example.com`), and create an API key.
2. In `wrangler.toml`, set:
   ```toml
   MAIL_PROVIDER = "resend"
   SENDER_EMAIL = "gazette@example.com"
   PUBLIC_BASE_URL = "https://morning-gazette-kindle-relay.<your-subdomain>.workers.dev"
   ```
3. Store the secret in Cloudflare Workers (never commit keys to git):
   ```bash
   npx wrangler secret put RESEND_API_KEY
   ```

#### Option B — Amazon SES v2 (Ultra-Low Cost: ~$0.10 per 1,000 emails)

1. In AWS SES Console (e.g., `us-east-1`), verify your sending domain and request Production Access (out of sandbox).
2. Create an IAM user with minimal policy `ses:SendRawEmail` / `ses:SendEmail` on your verified identity.
3. In `wrangler.toml`, set:
   ```toml
   MAIL_PROVIDER = "ses"
   SENDER_EMAIL = "gazette@example.com"
   AWS_REGION = "us-east-1"
   PUBLIC_BASE_URL = "https://morning-gazette-kindle-relay.<your-subdomain>.workers.dev"
   ```
4. Store AWS credentials as Worker secrets:
   ```bash
   npx wrangler secret put AWS_ACCESS_KEY_ID
   npx wrangler secret put AWS_SECRET_ACCESS_KEY
   ```

### Step 3: Required DNS Records (SPF, DKIM, DMARC)

Amazon Send-to-Kindle strictly inspects sender authentication. Add these DNS records for your sending domain (`example.com`):

1. **SPF (`TXT` on `@` or sending subdomain):**
   - Resend: `v=spf1 include:amazonses.com ~all` (or the exact SPF record shown in the Resend Domains dashboard)
   - Amazon SES: `v=spf1 include:amazonses.com ~all`
2. **DKIM (`CNAME` or `TXT` records):**
   - Add all 3 DKIM CNAME/TXT records generated by Resend or Amazon SES Easy DKIM.
3. **DMARC (`TXT` on `_dmarc.example.com`):**
   - `v=DMARC1; p=quarantine; rua=mailto:noreply@example.com; adkim=r; aspf=r`

### Step 4: Deploy & Point Morning Gazette PWA at Your Worker

```bash
npm run deploy
```

The Worker automatically registers its hourly cron trigger (`0 * * * *`) to deliver each verified reader's edition at their chosen local hour with strict per-day deduplication.

Finally:
- Each reader adds your `SENDER_EMAIL` (`gazette@example.com`) once to their **Amazon Approved Personal Document E-mail List** (`Manage Your Content and Devices → Preferences → Personal Document Settings`).
- In the Morning Gazette web app, either set `VITE_KINDLE_RELAY_URL` at build time or paste your `https://*.workers.dev` URL directly into **Kindle Delivery → Daily Autopilot (Cloud Relay)**.

---

## 4. Verification & Tests

```bash
cd kindle-relay
npm test
npx tsc --noEmit
```
