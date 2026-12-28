# The Morning Gazette

[![Build Daily Pool & Deploy Pages](https://github.com/nav3057/morning-gazette/actions/workflows/daily-pool.yml/badge.svg)](https://github.com/nav3057/morning-gazette/actions/workflows/daily-pool.yml)

**Live App:** https://nav3057.github.io/morning-gazette/

**A personal daily newspaper for Kindle, desktop/mobile browsers, spoken morning audio, and printable 2-page broadsheets — available both as a self-hosted Python/Kindle edition (Layer 1) and a local-first public PWA (Layer 2).**

---

## Architecture Overview

1. **Layer 1 — Personal Daily Edition (`src/morning_gazette/`):**
   A local Python CLI & web dashboard (`:8091`) powered by a **4-stage editorial pipeline** (`<= 4` total Gemini text calls per edition), delivering tailored **5-screen** editions (`.json`, `.epub`, custom KF8 `.mobi`), **5m / 10m Morning Audio (`.mp3`)** with a local `/podcast/<reader>.xml` RSS feed, Send-to-Kindle delivery, and an optional 2-page printable B&W broadsheet PDF.
2. **Layer 2 — Local-First Public Web App (`web/`):**
   An offline-capable Vite + React + TypeScript PWA deployed via GitHub Pages (`.github/workflows/daily-pool.yml`) over a compact public pool refreshed **2× daily (Morning & Evening editions)** (`scripts/build_public_pool.py` → `web/public/daily_pool.json`), featuring **10 worldwide sample editions**, **2-sentence instant personalization** (plus optional client-side `pdf.js` Resume/LinkedIn PDF onboarding), **BYOK AI editing** (Google Gemini `AIza…`/`AQ.…`, Groq `gsk_…`, or OpenRouter `sk-or-…`) with clean key-free local fallback, `IndexedDB` + `localStorage` persistence (local to each browser, no cross-device cloud sync), **"Ask Your Editor"** natural-language customization, **Sunday Editor's Check-In**, and **4 outputs** (5-screen Web PWA, printable Broadsheet PDF, `JSZip` Kindle `.epub`, and optional in-browser Morning Audio). Feeds are curated English-language sources with regional/global coverage.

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

- **10 Worldwide Sample Editions:** Read full 4-section × 6-story (24-story) sample editions immediately with zero setup, or personalize your own in 2 sentences.
- **2-Sentence Setup + Optional Client-Side Resume PDF:** Describe your craft, interests, and city in 2 sentences, or optionally drop a Resume/LinkedIn PDF parsed locally in your browser via `pdfjs-dist` (your PDF is never uploaded).
- **Local-First Storage + Backup:** Blueprints, edition cache, `seen_articles`, `taste_profile`, and patch snapshots live locally in `IndexedDB` (with 1-click JSON Export/Import); optional BYOK API keys live strictly in browser `localStorage` and are excluded from backups and share links.
- **4 Outputs in One App:**
  1. **5-Screen Web PWA** with *Broadsheet*, *Modern*, and *E-Ink B&W* themes + offline Service Worker caching (`NetworkFirst` for `daily_pool.json`).
  2. **2-Page `@media print` Broadsheet PDF** via `window.print()`.
  3. **1-Click Kindle `.epub` Export** assembled client-side via `JSZip` (plus optional self-hosted Kindle Cloud Relay or Google Apps Script automation).
  4. **In-Browser Morning Audio** (free Web Speech API device voice, or optional Gemini Studio TTS when a Gemini key is provided).
- **"Ask Your Editor" & Sunday Editor's Check-In:**
  - Type natural-language adjustments (e.g., *"Add Tokyo weather until Jan 5"*, *"Make weekday briefs 200 words"*).
  - A deterministic safety gate validates patches against `registries/schema/blueprint.schema.json` and allowlisted domain IDs from `sources_catalog.json` (rejecting unknown URLs, malformed paths, or removal of the locked Outside Your Bubble slot), previews a **plain-English diff**, and supports **1-click Apply & Undo** via a snapshot stack in `IndexedDB`.
  - Per-story `More like this` / `Skip topic` / `Mute source` actions feed a propose-only weekly **Sunday Editor's Check-In** card.

### Data Flow & BYOK AI Privacy Note

- **Stays in your browser:** Your profile, reading history, taste weights, and uploaded PDFs (parsed locally via `pdf.js`) stay in browser storage (`IndexedDB`). Your optional BYOK API key is stored only in `localStorage` and is never included in share links or JSON backups.
- **Goes to your chosen AI provider (optional):** Layer 2 works cleanly in **key-free local mode**. If you paste your own **Google Gemini (`AIza…` or `AQ.…`)**, **Groq (`gsk_…`)**, or **OpenRouter (`sk-or-…`)** key, prompts are sent directly from your browser to that provider's API. Under Google AI Studio's Free Tier, prompts may be used by Google to improve models; Pay-As-You-Go billing excludes prompts from model training.
- **Optional external features:** Weather lookups call Open-Meteo with your selected city coordinates; share links encode only non-sensitive blueprint preferences in the URL hash (never API keys); optional self-hosted Kindle Cloud Relay endpoints receive only the delivery request you submit.

### Public Pool Pipeline & Running `web/` Locally

```bash
# Build a fresh schema-validated, PII-scrubbed daily_pool.json (< 500 KB gzipped)
uv run python scripts/build_public_pool.py --output web/public/daily_pool.json

# Refresh the 10 sample persona editions
uv run python scripts/refresh_demo_editions.py --pool web/public/daily_pool.json --out-dir web/public/demos

# Run the Layer 2 PWA locally
cd web
npm install
npm run dev
```

Automated builds run **2× daily** via [`.github/workflows/daily-pool.yml`](.github/workflows/daily-pool.yml) (`0 12 * * *` and `0 0 * * *` UTC — buffered ahead of Morning & Evening editions — plus `workflow_dispatch`), publishing `web/dist`, fresh `daily_pool.json`, and 10 refreshed sample editions to GitHub Pages. Each edition stamps its exact `Edition built` timestamp in the masthead and footer.

---

## Development & Verification

```bash
# Python schema, pipeline, audio, pool & privacy test suite
uv run pytest -q

# Web TypeScript tests & production bundle check
cd web && npm test && npm run build
```

Privacy hygiene: `.env`, `.env.*` (except `.env.example`), `config.yaml`, `seen_articles.json`, `feedback.json`, `editions/`, and `logs/` are gitignored and excluded from all public build artifacts.
