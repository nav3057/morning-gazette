# Morning Gazette — Layer 1 Context Map (Python CLI, Kindle & `:8091`)

> **Scope:** Layer 1 (self-hosted daily personal delivery). For Layer 2 (public local-first PWA, Chrome extension, `daily_pool.json`), read [`docs/LAYER2_MAP.md`](docs/LAYER2_MAP.md). For strategy, read [`docs/PUBLIC_PRODUCT_SPEC.md`](docs/PUBLIC_PRODUCT_SPEC.md).

## Core CLI Commands (`uv run morning-gazette ...`)
- `generate --digital-only [--audio-style executive_5m|deep_dive_10m|cozy_5m|none]` — Fetch feeds, 14-day dedupe (`seen_articles.json`), run 4-stage pipeline (`<= 4` Gemini text calls on `gemini-3.1-flash-lite`), write master + per-reader `.json/.epub/.mobi` + optional `.mp3`.
- `audio [--date YYYY-MM-DD] [--reader all|master|<id>] [--audio-style ...]` — Synthesize `.mp3` brief via Gemini TTS (`lameenc`) from existing edition JSON.
- `send-kindle [--reader <id>|all] [--dry-run]` — Email `.epub` via OAuth `gmail` CLI (`AGY_ACCOUNT`) to configured reader Kindle addresses (auto-falls back to Gmail drafts in `AGY_UNATTENDED`, or SMTP via `.env`).
- `serve --port 8091` — 5-screen web dashboard (`/`, `/hub`, `/section/<slug>`, `/section/<slug>/stories`, `/article/<slug>/<idx>`, `/mobi/<reader>/latest`, `/audio/<reader>/<date>`, `/podcast/<reader>.xml`).
- `epub [--date YYYY-MM-DD]` — Rebuild `.epub` + custom KF8 `.mobi` from JSON.
- `check-feeds` — Health-check all feeds in `registries/sources.json` & `registries/podcasts.json`.
- `learn-history` — Local macOS browser history / bookmarks interest learner (`history_learner.py`).

## 5-Screen Layout (Kindle `.mobi`/`.epub` & `:8091` Dashboard)
1. **Page 1:** Masthead + Editorial Morning Summary with inline clickable `[1]` citations (+ Morning Audio player & `/podcast/<reader>.xml` on `:8091`)
2. **Page 2:** Weather & Markets + bordered 2×3 Sections Hub (auto-paginates 6/page)
3. **Page 3:** Section Editorial with inline citations & "Sources Cited"
4. **Page 4:** Bordered 2×3 Stories Grid (`why_selected`, `OUTSIDE YOUR BUBBLE`, `WIRE`, `PODCAST BRIEF`)
5. **Page 5:** 1-Page Story Brief (~220–260w; 1-line honest pointer for paywalled `WIRE`) + "Also Covered By" + Clean Reader View + Back/Next

## Active Modules (`src/morning_gazette/`)
- `cli.py` (572L), `config.py` (169L), `registry.py` (350L) — CLI commands, `config.yaml`/`.env` loader, `registries/` schema validator.
- `fetchers.py` (1,241L) — Concurrent RSS + arXiv/bioRxiv/PubMed + weather/markets/regional feeds.
  - *Line map:* dataclasses `L53-135`, weather `L287-429`, RSS/arXiv/bioRxiv/PubMed `L430-728`, India/regional/markets `L729-1038`, leisure & `fetch_all_content` `L1039-1241`.
- `podcast_fetcher.py` (559L), `article_reader.py` (394L) — 3-tier Frontier Podcast Briefs + SSRF-hardened `_is_safe_public_url()` & `extract_article_paragraphs()` (shared with `scripts/build_public_pool.py`).
- `editorial_pipeline.py` (798L), `llm_editor.py` (363L), `citations.py` (212L) — 4-stage funnel (max 2/publisher/section, 18 finalists, 1-call Managing Editor with 1 locked `is_outside_bubble` slot, `<= 3` synthesis calls) + inline citation parser/renderer.
- `edition_model.py` (598L), `epub_builder.py` (898L) — Dynamic v4 JSON (backward-compatible v2/v3/v4), cross-source clustering, EPUB 3 + custom KF8 `.mobi`.
- `audio_brief.py` (705L) — Spoken script compiler + Gemini TTS + `lameenc` MP3 encoder.
- `personal_digest.py` (480L), `history_learner.py` (551L), `seen_articles.py` (105L), `feedback.py` (45L) — Per-reader Gmail/USPS Informed Delivery digest, local history learner, 14-day deduplication.
- `kindle_sender.py` (130L), `dashboard.py` (1,494L) — Send-to-Kindle + HTTP dashboard.
  - *`dashboard.py` line map:* helpers/audio/podcast RSS `L39-382`, HTML shell `L383-548`, Pages 1–5 `L549-1016`, reader/leisure/archive/feedback `L1017-1187`, `GazetteHandler` & `run_dashboard` `L1188-1494`.
- **Paused legacy print modules** (keep untouched unless working on print): `renderer.py`, `optimizer.py`, `printer.py`, `scheduler.py`, `ai_editor.py`, `puzzles.py`, `templates/broadsheet.html`.

## Tests (`tests/` — 31 tests)
`uv run pytest -q` covers schemas/registries, editorial pipeline, rendering, audio briefs, history learner, public pool & red-team security, and strict privacy hygiene.
