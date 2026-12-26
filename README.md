# The Morning Gazette

**A personal daily newspaper for Kindle, desktop/mobile browsers, spoken morning audio, and printable 2-page broadsheets — available both as a self-hosted Python/Kindle edition (Layer 1) and a zero-server, local-first public PWA (Layer 2).**

---

## Architecture Overview

1. **Layer 1 — Personal Daily Edition (`src/morning_gazette/`):**
   A local Python CLI & web dashboard (`:8091`) powered by a **4-stage editorial pipeline** (`<= 4` total Gemini text calls per edition), delivering tailored **5-screen** editions (`.json`, `.epub`, custom KF8 `.mobi`), **5m / 10m Morning Audio (`.mp3`)** with a local `/podcast/<reader>.xml` RSS feed, Send-to-Kindle delivery, and an optional 2-page printable B&W broadsheet PDF.
2. **Layer 2 — Local-First Public Web App (`web/`):**
   A zero-backend, offline-capable Vite + React + TypeScript PWA deployed via GitHub Pages (`.github/workflows/daily-pool.yml`) over a compact daily public pool (`scripts/build_public_pool.py` → `web/public/daily_pool.json`), featuring **3 zero-key instant demos**, **100% client-side `pdf.js` Resume PDF onboarding**, `IndexedDB` persistence + JSON Export/Import, **"Ask Your Editor"** natural-language customization, **Sunday Editor's Check-In**, and **4 outputs** (5-screen Web PWA, 2-page `@media print` PDF, `JSZip` Kindle `.epub`, and optional in-browser Morning Audio).

---

## Editorial Guarantees

- **4-Stage Selection Funnel:** Cross-day 14-day deduplication (`seen_articles.json` / `IndexedDB`), cross-source event clustering, strict **max 2 stories per publisher per section**, deterministic multi-factor finalist scoring (~18 finalists/section), and a 1-call Managing Editor pass (`<= 4` total Gemini text calls/edition).
- **Locked "Outside Your Bubble" Slot:** Every news section reserves **1 locked `is_outside_bubble` story** outside your core beat (cannot be removed by natural-language patches), plus a concise **`why_selected`** editorial rationale badge on every story.
- **Honest Journalism:** Paywalled outlets without an open-access corroborating source render strictly as **1-line `WIRE` pointers**—never scraped or extrapolated.
- **Curated Multi-Domain Registries (`registries/`):** 27+ educated domains across `registries/sources.json` and `registries/podcasts.json` (RSS, arXiv, bioRxiv, PubMed, and 3-tier Frontier Podcast Briefs), validated against JSON Schema Draft 2020-12 specs in `registries/schema/`.

---

## Layer 1: Self-Hosted Python & Kindle Setup

### 1. Configure

```bash
cp config.example.yaml config.yaml
cp .env.example .env
```

- Edit `config.yaml` (gitignored) to set your reader name, city/coordinates, stock watchlist, section layout, optional `readers:` profiles for Send-to-Kindle, and optional `audio:` preferences (`executive_5m`, `deep_dive_10m`, `cozy_5m`, or `none`).
- Optionally add `GEMINI_API_KEY` (and `KINDLE_SMTP_EMAIL` / `KINDLE_SMTP_APP_PASSWORD` if using SMTP instead of OAuth `gmail` CLI) to `.env` (gitignored). Without `GEMINI_API_KEY`, Layer 1 falls back cleanly to extractive summaries and deterministic selection.

### 2. Core CLI Commands

```bash
# Health-check all feeds in registries/sources.json and registries/podcasts.json
uv run morning-gazette check-feeds

# Generate today's 5-screen digital edition (.json, .epub, and KF8 .mobi if Calibre is installed)
uv run morning-gazette generate --digital-only

# Generate edition + 5-min or 10-min spoken Morning Audio (.mp3 in editions/)
uv run morning-gazette generate --digital-only --audio-style executive_5m
# Styles: executive_5m | deep_dive_10m | cozy_5m | none

# Synthesize Morning Audio (.mp3) standalone from an existing edition JSON
uv run morning-gazette audio --date YYYY-MM-DD --reader all --audio-style deep_dive_10m

# Launch the 5-screen multi-device web dashboard & podcast RSS server on :8091
uv run morning-gazette serve --port 8091
# Dashboard: http://localhost:8091 (Kindle-friendly view: /?kindle=1)
# Private LAN Podcast RSS: http://localhost:8091/podcast/<reader>.xml (or /podcast/master.xml)

# Preview or email tailored .epub editions to configured readers[].kindle_email
uv run morning-gazette send-kindle --reader all --dry-run
uv run morning-gazette send-kindle --reader all

# Optional 2-page classic printable PDF & macOS launchd print schedule
uv run morning-gazette generate --open
uv run morning-gazette print --dry-run
uv run morning-gazette schedule status
```

### 5-Screen Layout (Kindle & `:8091` Dashboard)

1. **Page 1 — Front Page:** Masthead + high-density Editorial Morning Summary (+ HTML5 Morning Audio player & `/podcast/<reader>.xml` link on `:8091`).
2. **Page 2 — Hub:** Primary/secondary weather, markets watchlist, and bordered 2×3 Sections Hub.
3. **Page 3 — Section Editorial:** Synthesized overview with inline `[[index]]` citations.
4. **Page 4 — Stories Grid:** Bordered 2×3 story boxes with `OUTSIDE YOUR BUBBLE`, `WIRE`, `PODCAST BRIEF`, and `Why selected` badges.
5. **Page 5 — Story Brief:** 1-page editorial brief (or 1-line pointer for paywalled `WIRE` items), Clean Reader View, and Back/Next navigation.

---

## Layer 2: Local-First PWA (`web/`)

### Features

- **3 Zero-Key Instant Demos:** Try *Semiconductor Engineer*, *Biotech Researcher*, or *AI Founder* immediately with no API key required.
- **100% Client-Side Resume PDF Onboarding:** Drop a Resume or LinkedIn PDF and `pdfjs-dist` extracts text strictly inside a local browser Web Worker—**zero bytes of your PDF are ever uploaded to any server**. A 1-sentence bio fallback is also supported.
- **Local-First `IndexedDB` Storage + Backup:** Blueprints, edition cache, `seen_articles`, `taste_profile`, and patch snapshots live locally in `IndexedDB`, with **1-click JSON Export / Import** for backup or cross-device transfer.
- **4 Outputs in One App:**
  1. **5-Screen Web PWA** with *Broadsheet*, *Modern*, and *E-Ink B&W* themes + offline Service Worker caching (`NetworkFirst` for `daily_pool.json`).
  2. **2-Page `@media print` Broadsheet PDF** via `window.print()`.
  3. **1-Click Kindle `.epub` Export** assembled client-side via `JSZip`.
  4. **Optional In-Browser Morning Audio** (`audio/wav` via Gemini TTS when a user supplies a key).
- **"Ask Your Editor" & Sunday Editor's Check-In:**
  - Type natural-language adjustments (e.g., *"Add Tokyo weather until Jan 5"*, *"Make weekday briefs 200 words"*).
  - A deterministic safety gate validates patches against `registries/schema/blueprint.schema.json` and allowlisted domain IDs from `sources_catalog.json` (rejecting unknown URLs, malformed paths, or removal of the locked Outside Your Bubble slot), previews a **plain-English diff**, and supports **1-click Apply & Undo** via a snapshot stack in `IndexedDB`.
  - Per-story `More like this` / `Skip topic` / `Mute source` actions feed a propose-only weekly **Sunday Editor's Check-In** card.

### BYOK Gemini Privacy Notice

- Layer 2 works **key-free** using the built-in deterministic local engine and 3 instant demos.
- If you optionally enter a **Bring-Your-Own-Key (BYOK) Gemini API key**, it is stored **only in your browser's `IndexedDB`** and calls Gemini directly from your browser.
- **Free Tier vs. Pay-As-You-Go:** Under Google AI Studio's Free Tier, prompts sent to Gemini may be logged or reviewed by Google to improve models—avoid sending sensitive personal data on a free-tier key. Enabling Pay-As-You-Go billing (~$0.25/month at `<= 4` calls/day) places usage under Google Cloud / Gemini API terms that exclude prompts from model training.

### Public Pool Pipeline & Running `web/` Locally

```bash
# Build a fresh schema-validated, PII-scrubbed daily_pool.json (< 500 KB gzipped)
uv run python scripts/build_public_pool.py --output web/public/daily_pool.json

# Run the Layer 2 PWA locally
cd web
npm install
npm run dev
```

Automated daily builds run via [`.github/workflows/daily-pool.yml`](.github/workflows/daily-pool.yml) (`0 5 * * *` UTC cron + `workflow_dispatch`), publishing `web/dist` and fresh `daily_pool.json` to GitHub Pages.

---

## Development & Verification

```bash
# Python schema, pipeline, audio, pool & privacy test suite
uv run pytest -q

# Web TypeScript tests & production bundle check
cd web && npm test && npm run build
```

Privacy hygiene: `.env`, `.env.*` (except `.env.example`), `config.yaml`, `seen_articles.json`, `feedback.json`, `editions/`, and `logs/` are gitignored and excluded from all public build artifacts.
