# Morning Gazette — Layer 2 & Worker Code Map

> **Scope:** Local-first Vite + React + TypeScript PWA (`web/`), Cloudflare Worker AI/news proxy (`worker/`), daily static pool builder (`scripts/build_public_pool.py`), shared registries (`registries/`), and Chrome extension (`extension/`). Local preview: `http://localhost:4173/`.
> **Status (Dec 29, 2026):** Commits `C1`–`C8c` deployed (`11c5b44`), rollback tag `pre-jan4-launch` at `1e3466c`. Next update plan: [`docs/PLAN_DEC30.md`](PLAN_DEC30.md).

## Directory Layout & Exact Line Maps (Use `StartLine`/`EndLine`!)

### 1. Shared Registries & Pool Builder
- **`registries/`**: `sources.json` (~72 KB) & `podcasts.json` — **Do NOT read in full**; query with `python3`/`jq`.
- **`registries/schema/blueprint.schema.json`**: Draft 2020-12 JSON Schema. **Must stay 1-to-1 synced with `web/src/schema/blueprint.ts`.**
- **`scripts/build_public_pool.py`** + **`.github/workflows/daily-pool.yml`**: Builds PII-scrubbed `web/public/daily_pool.json` (`< 500 KB` gzipped) & `web/public/sources_catalog.json`. CI runs clock-safe tests first; demo refresh failures fall back gracefully.

### 2. Core Engine (`web/src/engine/`)
- **`pipeline.ts` (4,255L)** — 4-stage curation, 2D Relevance Ladder (`L0→L1→L2 × 72h→120h`), World's Front Page breaking strip, Build Budget (reserves 1 Front Page call), weather & citations.
  - *Line map:*
    - `L173-298`: helpers (`clipWords`, `cleanPaperTeX`, `keywordMatchesBounded`, `isSamePublisherFamily`, `stripStrayNonLatin` L271, `cleanBriefText` L276)
    - `L299-368`: `detectMajorWorldEvents()` (`<=24h`, `>=4` outlets, max 2 events, politics-exclusion flag)
    - `L369-687`: event dedup (`isSameEvent` L369), `ageHoursFromIso` L380, candidate mappers (`podcastToCandidate` L415, `poolItemToCandidate` L485), local regex filters L545-554, `buildExclusionGuard` L620
    - `L688-894`: `stage1HygieneAndCluster` L688 (72h/120h clock-safe `nowMs`), `enforcePublisherCap` L826
    - `L895-1264`: `stage2ScoreFinalists` L895, `buildDeterministicWhySelected` L1231
    - `L1265-1823`: `stage3ManagingEditor` L1265 (anti-padding), `candidateToEditionArticle` L1699
    - `L1824-1973`: `selectWithRelevanceLadder` L1824 (L0→L1→L2 × 72h→120h), `isUsCityForUnits` L1900 (`country_code === 'US'` for °F), `fetchWeatherForCity` L1908
    - `L2179-2392`: geo scoring (`buildCityGeoProfiles` L2179, `scoreItemForCityProfile` L2224), live prefetch (`startLiveSignalsFetch` L2277), `buildHiddenDotLinks` L2329, `matchesInterestText` L2372
    - `L2393-4006`: `compileEditionFromPool` (takes optional `nowMs`, Build Budget reserving Front Page, Stage 4 batches, `ai_stages`, `major_world_events`, `<2`-story section merge)
    - `L4007-4255`: `computeBlueprintHash` L4007, `runFreshOnOpen` L4017, `resolveCitations` L4144
- **`geminiClient.ts` (1,032L)** — House AI proxy + BYOK Gemini client, build ID tracking, live news & quote fetches.
  - *Line map:* `resolveEffectiveApiKey` L128, `beginHouseTrialBuild` L274, `formatFriendlyAiError` L293, `generateAiJsonWithMeta` L487, `fetchLivePersonaNews` L671, `fetchLiveQuotes` L716.
- **`deepDive.ts`** — On-demand Page 5 Deep Dive synthesis.

### 3. Schema & Storage (`web/src/schema/`, `web/src/storage/`)
- **`schema/blueprint.ts` (1,104L)** — TS interfaces + AJV Draft 2020-12 validator.
  - *Line map:* `BlueprintCity` (with optional `country_code`) L64, `Blueprint` L148, `MajorWorldEvent` L429, `Edition` L439, `validateBlueprint` L887, `createDefaultBlueprint` L930.
- **`storage/db.ts`** — `IndexedDB` persistence (blueprint, cached editions, `seen_articles`, `taste_profile`, BYOK key).

### 4. Onboarding & Intake (`web/src/onboarding/`)
- **`resumePdf.ts` (3,357L)** — Unified intake for Bio, Resume/LinkedIn PDF, and AI Prompt JSON; geocoding; live query generation.
  - *Line map:*
    - `L450-1327`: PDF extraction (`extractTextFromPdfBuffer` L450), LinkedIn header L508, `extractAlmaMaterAndInstitutions` L757, `inferCareerTimeline` L868, `inferEducationLevel` L1074
    - `L1328-1490`: `stripPiiBeforeAiPrompt` L1328, `summarizePdfTextForIntake` L1336, `extractMentionedCityPhrases` L1355 (rejects stock tickers), `geocodeCityViaOpenMeteo` L1422
    - `L2054-2487`: `inferBlueprintFromText` (deterministic fallback)
    - `L2488-2976`: `sanitizeAndMergeAiPatch` L2488 (clamps `alma_mater <= 5`, AI-first interest merge), `buildBlueprintFromResumeOrBio` L2732 (returns 2D ladder queries), `finalizeBlueprint` L2898 (single unified intake/geocoding path)
    - `L2977-3357`: `inferDomainForInterest` L2977, `buildSearchQueryForInterest` L3060, `buildLiveQueriesForBlueprint` L3175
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
