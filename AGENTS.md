# Morning Gazette — Workspace Router & Token Efficiency Rules

## Progressive Disclosure (Load ONLY the Layer You Need)
This repo has two cleanly separated layers sharing `registries/`:

| Working On | Read This Map First | Do NOT Load |
| :--- | :--- | :--- |
| **Layer 1** (Python CLI, Kindle `.epub`/`.mobi`, `:8091` dashboard, TTS audio, Gmail digest) | [`CONTEXT.md`](CONTEXT.md) | `web/`, `worker/`, `docs/LAYER2_MAP.md` |
| **Layer 2 & Worker** (Zero-backend Vite+React PWA `:4173`, Cloudflare Worker proxy, `daily_pool.json`, Chrome extension) | [`docs/LAYER2_MAP.md`](docs/LAYER2_MAP.md) | `src/morning_gazette/` (except `article_reader.py` / `registry.py` if touching pool builder) |
| **Active Next Update (Dec 30)** | [`docs/PLAN_DEC30.md`](docs/PLAN_DEC30.md) | — |
| **Product Strategy / Milestones** | [`docs/PUBLIC_PRODUCT_SPEC.md`](docs/PUBLIC_PRODUCT_SPEC.md) | — |

## Token Efficiency Rules (Strict)
1. **Never read generated/lock/data blobs in full:** `web/public/daily_pool.json` (~1.4 MB), `registries/sources.json` (~72 KB), `web/public/sources_catalog.json` (~54 KB), `web/public/demos/*.json`, `uv.lock`, `web/package-lock.json`, `kindle-relay/package-lock.json`, `seen_articles.json`, `editions/`, `web/dist/`, `worker/.wrangler/`. Query JSONs via `python3 -c` or `jq` slices.
2. **Use targeted line-range reads (`StartLine`/`EndLine`)** for files >800 lines — exact section line maps live in `CONTEXT.md` (Layer 1) and `docs/LAYER2_MAP.md` (Layer 2 & Worker).
3. **Never inspect or log secrets/PII:** `.env`, `config.yaml`, and `editions/` are private local runtime files (excluded via `.gitignore`, `.ignore`, `.geminiignore`).

## Non-Negotiable Invariants
- **Privacy Hygiene (`tests/test_privacy_hygiene.py`):** Zero real personal emails, local home paths, API keys, or local `config.yaml` values in tracked files (`src/`, `web/`, `worker/`, `registries/`, `scripts/`, `tests/`, `docs/`, `*.md`).
- **Local-First Storage & Honest Privacy (Layer 2):** User data, PDFs, browsing signals, taste profiles, and optional BYOK Gemini keys stay in browser `IndexedDB` (raw browsing URLs are never stored or transmitted). Profile text (with email/phone stripped via `stripPiiBeforeAiPrompt`) is sent to Gemini for editorial synthesis as disclosed in `web/public/privacy.html` & `web/public/terms.html`.
- **Schema Parity:** Keep `registries/schema/blueprint.schema.json` and `web/src/schema/blueprint.ts` strictly 1-to-1 synchronized.
- **Ecosystem Lens Matching:** Always use word-boundary matching (`keywordMatchesBounded` / `kwBoundedMatch`) AND domain scoping — never substring `.includes()` on short acronyms (`EMA`, `ALD`, `CVD`, `GAA`, `FDA`, `EPA`, `IRA`).
- **Anti-Echo-Chamber Lock:** Never remove or weaken `outside_bubble_locked` / `outside_bubble_slot` (1 locked slot per news section).
- **CSP + AJV:** Keep `'unsafe-eval'` in `web/index.html` `script-src` so AJV Draft 2020-12 schema compilation works.
- **LLM Budget:** `gemini-3.5-flash-lite` (with fallback chain), Build Budget reserves 1 Front Page call before Stage 4 (normal path = 5 calls: profile 1 + Stage 3 1 + Stage 4 2 + Front Page 1; `MAX_CALLS_PER_BUILD = 7`). Keep key-free deterministic fallback working cleanly.
- **Worker Deploy Hygiene:** Deploy the Cloudflare Worker only from `worker/` via `./worker/deploy.sh` (which runs tests, verifies `TEST_MODE="false"`, and checks `/v1/health`). Never overwrite the live Worker's `GEMINI_API_KEY` from local `.env`. Ensure Cloudflare Dashboard Git Auto-Deploy is disconnected so pushing `main` does not overwrite the Worker.

## Standard Verification & Preview Loop
```bash
# Run full TypeScript + Vite build + Worker tests + Python test suite
cd web && npm test && npm run build && cd .. && node --experimental-strip-types --test worker/test/*.test.ts && uv run pytest -q
```
- **Layer 1 local server:** `uv run morning-gazette serve --port 8091`
- **Layer 2 local preview:** `cd web && npm run preview -- --host 0.0.0.0 --port 4173` (restart after rebuilding `web/dist/`).
- **Worker deploy & health gate:** `cd worker && ./deploy.sh`
- **Chrome extension zip:** After editing `extension/*`, re-zip into `web/public/morning-gazette-chrome-extension.zip`.
- **Rebuild public pool:** `uv run python scripts/build_public_pool.py --output web/public/daily_pool.json` (must stay `< 500 KB` gzipped).
