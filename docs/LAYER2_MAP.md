# Morning Gazette — Layer 2 Code Map (Public Local-First PWA & Extension)

> **Scope:** Zero-backend, local-first Vite + React + TypeScript PWA (`web/`), daily static pool builder (`scripts/build_public_pool.py`), shared registries (`registries/`), and Chrome extension (`extension/`). Live locally on `http://localhost:4173/`.

## Directory Layout & File Roles
- **`registries/` (Shared Source of Truth)**
  - `sources.json` (~47 KB, 27 domains, 121 feeds) & `podcasts.json` (7 KB) — Do NOT read in full; query with `python3`/`jq`.
  - `schema/`: Draft 2020-12 JSON Schemas (`blueprint.schema.json`, `daily_pool.schema.json`, `sources.schema.json`, `podcasts.schema.json`). **Keep `blueprint.schema.json` 1-to-1 synced with `web/src/schema/blueprint.ts`.**
- **`scripts/build_public_pool.py` (1,024L)** + **`.github/workflows/daily-pool.yml`**
  - Builds PII-scrubbed `web/public/daily_pool.json` (`< 500 KB` gzipped) & `web/public/sources_catalog.json`.
  - *Line map:* text/url helpers `L95-173`, feed fetchers `L174-381`, clustering & cross-domain corroboration `L382-472`, open-access excerpt enrichment (`full_text_allowed=True` only) `L473-549`, reputable Google News headline-angle lookup `L550-665`, gzip size budget & PII guard `L666-772`, `build_sources_catalog` & `build_public_pool` `L773-1024`.
- **`web/src/` (Vite + React + TS PWA)**
  - `App.tsx` (963L) — Top-level state, `IndexedDB` boot, `#preset=` import, Extension bridge (`window.postMessage`), Fresh-on-Open orchestration, Studio/Broadsheet routing.
  - `schema/blueprint.ts` (729L) — TS interfaces, AJV Draft 2020-12 validator, `createDefaultBlueprint()`, `isSafePublicFeedUrl()`.
  - `storage/db.ts` (448L) — `IndexedDB` persistence (blueprint, cached editions, `seen_articles`, `taste_profile`, snapshots, BYOK API key, JSON backup export/import).
  - **`engine/` (Editorial Selection, Synthesis & Deep Dive)**
    - `pipeline.ts` (1,841L) — 4-stage local/hybrid pipeline, Auto-RL weights, PhD paper boost, word-boundary + domain-scoped Ecosystem Lens scoring, arXiv `cleanPaperTeX()`, same-publisher dedup, multi-source consensus synthesis, `resolveCitations()`.
      - *Line map:* text/TeX/word-boundary/publisher helpers `L78-182`, candidate mapping `L183-259`, Stage 1 hygiene & clustering `L260-383`, Stage 2 scoring `L384-569`, Stage 3 Managing Editor `L570-745`, weather & city geo scoring `L840-1078`, `compileEditionFromPool` `L1079-1671`, `runFreshOnOpen` & citations `L1672-1841`.
    - `deepDive.ts` (221L) — On-demand Page 5 **Deep Dive** (1-call Gemini analyst synthesis or key-free multi-angle + lens + research links).
    - `geminiClient.ts` (253L) — Direct browser `gemini-3.1-flash-lite` REST + TTS client.
  - **`onboarding/` (Zero-Friction Cumulative Dossier)**
    - `resumePdf.ts` (1,257L) — In-browser `pdf.js` extraction (preserving `hasEOL`), LinkedIn sidebar-aware header parser, education/research depth inference, geolocation/timezone & Smart Places (`current`/`work`/`roots` + `roots_country`).
      - *Line map:* domain rules `L31-408`, PDF text & LinkedIn header extraction `L409-522`, role/tone/domain filtering `L523-700`, alma mater/institutions `L701-750`, education level `L751-806`, timezone/roots/geolocation `L807-980`, `inferBlueprintFromText` & `buildBlueprintFromResumeOrBio` `L981-1257`.
    - `ecosystemGraph.ts` (628L) — Built-in Supply-Chain & Ecosystem Knowledge Graph (`lam_research_wfe`, `semis_compute_ai`, `frontier_ai_labs`, `biotech_life_sciences`, `cloud_software_systems`, `climate_energy_materials`, `finance_macro_markets`, `aerospace_robotics`) + optional 1-call Gemini custom lens expansion.
    - `dossierFusion.ts` (381L) — Additive `fuseBlueprintsCumulatively()` & `fuseHistoryIntoBlueprint()` (never overwrites prior signals; keeps `Local Pulse` title synced with merged cities).
    - `historyImport.ts` (1,022L) — Local parser for Chrome/Safari/Firefox bookmarks, Google Takeout JSON, OPML, CSV, and quick-paste lists (strips private/auth/banking URLs).
  - **`personalize/` (Modular 3-Step Personalization Studio)**
    - `PersonalizationStudio.tsx` (1,335L) — Wizard state coordinator, mini-preview strip, 3-step stepper, Starter Combos, Step 3 Voice/Theme/Audio/AI Key/Share cards, sticky dock.
    - `studioPresets.ts` (350L) — Static city/combo/topic/ticker/tone/theme/audio presets & pure helpers.
    - `DossierIntakeCard.tsx` (625L) — Step 1 unified Resume PDF + History + Bio intake, live Fused Signals bar, LinkedIn 2-click guide, Chrome Extension/Bookmarks/Takeout tabs, Alma Mater/Institutions strip.
    - `HistoryReviewCard.tsx` (247L) — Interactive local history review & cumulative merge card.
    - `EcosystemStudioCard.tsx` (266L) — Smart Places strip (`Current/Work/Roots` + Geolocation), Education & Research Depth slider, Broad→Specific Ecosystem Lens cards (`Light/Core/Deep` + aspect pills).
    - `StepTopicsView.tsx` (382L) — Step 2 Location-based Local News switch, Open-Meteo city search, 27 Visual Topic Tiles, section order/density strip.
    - `AdvancedFineTuneDrawer.tsx` (900L) — Step 3 collapsible power settings (goals, watchlist, cadence sliders, travel expiry, boost/mute, per-section RSS/podcasts, Auto-RL stats, backup/reset).
    - `sharePreset.ts` (359L) — Privacy-sanitized `#preset=` URL codec + `config.yaml` exporter.
  - **`editor/` (Natural-Language Editing & Auto-RL)**
    - `patchValidator.ts` (1,122L) — Deterministic safety gate for "Ask Your Editor" JSON patches (rejects unknown URLs / removing `outside_bubble_slot`).
    - `tasteProfile.ts` (666L) — Page 5 dwell-time RL (`<4s` bounce, `15-44s` read, `>=45s`/click strong positive + `paper_affinity`), 21-day exponential half-life, weekly proposal engine.
    - `AskEditorBar.tsx` (212L), `SundayCheckIn.tsx` (208L) — Editor prompt bar with diff/Apply/Undo + propose-only weekly check-in.
  - **`outputs/` (4 Outputs)**
    - `BroadsheetView.tsx` (1,175L) — 5-screen reader, Page 5 dwell-time RL hook, on-demand Deep Dive panel, optional Pre-PDF/Pre-EPUB Quick-Check Modal, Auto-Learning masthead indicator.
    - `PrintBroadsheet.tsx` (114L), `epubExport.ts` (471L), `audioPlayer.ts` (131L).
  - **`styles/`**: `main.css` (2,305L), `print.css` (204L).
- **`extension/` (Manifest V3 Local History Companion)**
  - `manifest.json`, `analyzer.js`, `popup.html`, `popup.js`, `popup.css` — Packaged into `web/public/morning-gazette-chrome-extension.zip`. *(Chrome Web Store publishing deferred until 100 users.)*

## Verification & Quota Notes
- **Tests (49 Vitest tests across 8 suites):** `cd web && npm test && npm run build`
- **Gemini Quota (`gemini-3.1-flash-lite`):** `<= 4` calls/edition (~27K tokens); AI Studio Free Tier (~500 RPD / 15 RPM / 250K TPM, resets midnight PT); Pay-As-You-Go ~\$0.55/mo (excludes prompts from training).
- **Deferred Milestones:** Step E Chrome Web Store at 100 users; monetization / newsletter forwarding email at 1,000 users.
