# Morning Gazette — Layer 2 & Worker Code Map

> **Scope:** Local-first Vite + React + TypeScript PWA (`web/`), Cloudflare Worker AI/news proxy (`worker/`), daily static pool builder (`scripts/build_public_pool.py`), shared registries (`registries/`), and Chrome extension (`extension/`). Local preview: `http://localhost:4173/`.
> **Status (Dec 31, 2026):** Deployed `d03d103` (Thu ranker wave, `RANKER=off`, city-never-defaults, WFP hard-drop, 14-day pool snapshots). Rollback tag `pre-jan4-launch` at `1e3466c`.

## Directory Layout & Exact Line Maps (Use `StartLine`/`EndLine`!)

### 1. Shared Registries, Pool Builder & Offline Ranker Scripts
- **`registries/`**: `sources.json` (~72 KB) & `podcasts.json` — excluded from indexing; query with `python3`/`jq`.
- **`registries/schema/blueprint.schema.json`**: Draft 2020-12 JSON Schema. **Must stay 1-to-1 synced with `web/src/schema/blueprint.ts`.**
- **`scripts/build_public_pool.py`** + **`.github/workflows/daily-pool.yml`**: Builds PII-scrubbed `web/public/daily_pool.json` (`< 500 KB` gzipped), uploads 14-day `daily_pool.json.gz` CI artifact, supports `--snapshot-dir logs/ranker/snapshots`.
- **`scripts/ranker/`**: Offline training/eval harness (`build_candidates.ts`, `label_batch.py`, `train_and_eval.py`); all datasets/labels/weights/snapshots live in gitignored `logs/ranker/`.

### 2. Core Engine (`web/src/engine/`)
- **`pipeline.ts` (5,039L)** — 4-stage curation, 2D Relevance Ladder, geo-tagged World's Front Page (hard-drop exclusions), Build Budget, ranker seam (`RANKER=off|v0|shadow|live`, default `off`), `BuildTelemetry`.
  - *Line map:*
    - `L502`: `detectMajorWorldEvents()` (`<=24h`, global + geo-regional, hard-drops excluded clusters)
    - `L881`: `buildExclusionGuard()`
    - `L990`: `stage1HygieneAndCluster()` (72h/120h clock-safe `nowMs`)
    - `L1197`: `stage2ScoreFinalists()`
    - `L1590`: `stage3ManagingEditor()` (OYB rotation, anti-padding)
    - `L2186`: `selectWithRelevanceLadder()` (`L0→L1→L2 × 72h→120h`)
    - `L2787-4779`: `compileEditionFromPool()` (ranker seam `L3650`, Stage 3 `L3705`, Stage 4, Front Page, `BuildTelemetry` `L4680`)
    - `L4780`: `computeBlueprintHash()`, `L4793`: `runFreshOnOpen()`, `L4920`: `resolveCitations()`
- **`ranker/`** — Zero-DOM shared Node/browser ranker: `types.ts` (`RANKER` flag, `BuildTelemetry` types), `features.ts` (derived features + metro/roots/field alias maps + genuine ≥2-pole corridor), `v0Ranker.ts` (`per_pole_topk` floor `38`, event-cluster dedupe, global cap `24`, legacy `threshold=45` A/B flag), `telemetry.ts`.
- **`geminiClient.ts` (1,095L)** — House AI proxy + BYOK Gemini client, build ID tracking, telemetry hooks, live news & quote fetches.
- **`deepDive.ts`** — On-demand Page 5 Deep Dive synthesis.

### 3. Schema & Storage (`web/src/schema/`, `web/src/storage/`)
- **`schema/blueprint.ts` (1,104L)** — TS interfaces + AJV Draft 2020-12 validator.
  - *Line map:* `BlueprintCity` (with optional `country_code`) L64, `Blueprint` L148, `MajorWorldEvent` L429, `Edition` L439, `validateBlueprint` L887, `createDefaultBlueprint` L930.
- **`storage/db.ts`** — `IndexedDB` persistence (blueprint, cached editions, `seen_articles`, `taste_profile`, BYOK key).

### 4. Onboarding & Intake (`web/src/onboarding/`)
- **`resumePdf.ts` (4,040L)** — Unified intake for Bio, Resume/LinkedIn PDF, and AI Prompt JSON; city-never-defaults hard gate; geocoding; live query generation.
  - *Line map:* `extractTextFromPdfBuffer` L481, `stripPiiBeforeAiPrompt` L1412, `extractMentionedCityPhrases` L1439, `inferBlueprintFromText` L2332, `buildBlueprintFromResumeOrBio` L3074, `finalizeBlueprint` L3320, `buildLiveQueriesForBlueprint` L3773.
- **`aiContextPrompt.ts`** — AI Prompt JSON parser (fed through unified `finalizeBlueprint`).
- **`PersonalPaperBuilder.tsx` (1,351L)** — Unified setup wizard, always-visible Context Meter, honest privacy ribbon + links to `privacy.html`/`terms.html`, Step 2 review & Edit.
- **`FirstRunLanding.tsx` (2,045L)** — Landing page, 10 sample editions showcase, Pressroom animation reveal.
- **`EditorialPressroomOverlay.tsx`** — Red-Pencil Pressroom loading animation used across all waits (samples, PDF ingest, review & build).
- **`ecosystemGraph.ts`**, **`dossierFusion.ts`**, **`historyImport.ts`**, **`QuickPersonalizeSheet.tsx`**, **`SampleLandingOverlay.tsx`**.

### 5. App Shell, Outputs & Public Legal Pages (`web/src/`, `web/public/`)
- **`App.tsx` (2,510L)** — Top-level state, boot, `compileWithBlueprint` L1091, non-rebuilding style/mood/note/mix handlers L1363-1460.
- **`outputs/BroadsheetView.tsx` (2,808L)** — 5-screen reader, proof chip, World's Front Page breaking strip (`L1082-1135`), Page 5 Deep Dive, Dwell-time RL.
- **`outputs/`**: `FiniteEditionFooter.tsx` (privacy/terms links), `PrintBroadsheet.tsx`, `epubExport.ts`, `audioPlayer.ts`, `KindleDeliveryModal.tsx`, `kindleAppsScript.ts`, `kindleRelayClient.ts`.
- **`web/public/privacy.html`** & **`web/public/terms.html`** — Static privacy policy & terms pages.
- **`personalize/`** & **`editor/`**: `PersonalizationStudio.tsx`, `patchValidator.ts`, `tasteProfile.ts`, `AskEditorBar.tsx`, `SundayCheckIn.tsx`.

### 6. Cloudflare Worker Proxy (`worker/`)
- **`worker/src/index.ts` (1,437L)** — House AI proxy (`/v1/generate`), live RSS news (`/v1/fetch-news`), quotes (`/v1/quotes`), health (`/v1/health`).
  - *Line map:*
    - `L311-482`: `LIVE_JUNK_RE` L311, `NON_ARTICLE_PAGE_RE` L333 (incl. currency converters), `isLikelyForeignLatinTitle` L346, `matchesSearchQueryStrictly` L438
    - `L483-604`: `parseRssItems` (strict multi-term/quoted matching, `full_text_allowed=false` for `headline_only`)
    - `L694-753`: `readIsolatedCache` / `writeIsolatedCache` (off `MG_QUOTA`), `callQuotaLedger` L733 (Durable Object RPC)
    - `L805-1060`: `fetchLiveGeoNews` L805, `fetchLiveSearchNews` L945, `fetchLiveQuote` L1021
    - `L1060-1437`: HTTP router (Origin `403`, `HOUSE_AI_ENABLED` kill switch, `X-MG-Owner-Bypass`, 25s `AbortController` upstream Gemini timeout with model fallthrough)
- **`worker/src/quotaLedger.ts` (269L)** — SQLite-backed Durable Object (`QuotaLedgerDO`) for atomic global + per-IP + per-user quota accounting.
- **`worker/src/localOutlets.ts` (694L)** — Local newspaper/metro mappings (US + 11 major non-US metros).
- **`worker/wrangler.toml`** — `TEST_MODE = "false"`, `MAX_CALLS_PER_BUILD = 7`, `HOUSE_AI_ENABLED = "true"`, DO migration `v1`.
- **`worker/deploy.sh`** & **`worker/test/worker.test.ts`** — Runs 7 Worker unit tests, refuses `TEST_MODE=true`, deploys from `worker/`, verifies `/v1/health`.

## Verification Suite
```bash
# Full check: 77 Vitest + tsc/Vite build + 7 Worker tests + 41 Pytest
cd web && npm test && npm run build && cd .. && node --experimental-strip-types --test worker/test/*.test.ts && uv run pytest -q
```
