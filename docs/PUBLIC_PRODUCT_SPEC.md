# Morning Gazette — Layer 2: Public Product Spec ("For Everyone")

> **Scope:** Product strategy & design rationale for "Morning Gazette for Everyone." For the live Layer 2 codebase map, read [`docs/LAYER2_MAP.md`](LAYER2_MAP.md). For Layer 1 daily personal delivery, read [`CONTEXT.md`](../CONTEXT.md).
>
> **Shipped Status (Dec 2026):** Core v1 PWA (`web/`), daily pool pipeline (`scripts/build_public_pool.py` + `.github/workflows/daily-pool.yml`), richer content engine (open-access excerpts, cross-domain corroboration, reputable multi-angle headlines, arXiv TeX cleanup, PhD paper boost, on-demand Page 5 Deep Dive, Pre-PDF/EPUB quick-check modal), zero-friction cumulative dossier (Resume/LinkedIn PDF + History/Chrome Extension + Bio + Smart Places/Roots + Broad→Specific Ecosystem & Supply-Chain Lenses), and automatic silent 21-day dwell-time RL are **built and verified**. **Deferred:** Chrome Web Store publishing (until 100 users), monetization & newsletter forwarding/Gmail connectors (until 1,000 users).

---

## 1. Core Positioning & Target Audience
- **One-liner:** A **100% free, local-first personal daily newspaper** for ambitious, highly educated, growth-oriented people—drop your resume and wake up to a calm, finite daily briefing (industry radar, primary research, frontier podcasts, career growth, weather, markets) that lives entirely in your browser and can be reshaped by talking to an AI editor.
- **Target Audience:** Engineers, researchers, PhDs, doctors, founders, grad students, and lifelong learners who are tired of infinite-scroll doomscrolling.
- **Signature Hook ("Built for Growth"):** **Drop your Resume PDF** (or LinkedIn's built-in `More → Save to PDF`)—parsed **100% locally in the browser (`pdf.js`)** so it never leaves the user's device. A resume immediately reveals exact sub-specialty, employer/competitor orbit, stock watchlist, academic/research domains, career growth frontier, and current city + hometown/diaspora roots.
- **Format:** Retains the calm, finite **5-screen Morning Gazette UX** (Editorial Morning Summary → Hub → Section Editorials → 2×3 Story Grid → 1-page briefs).

---

## 2. Local-First, \$0-Cost Architecture (v1)
Designed for **\$0 hosting, zero user database, zero accounts, zero CORS errors, and zero Google CASA audit**:

```text
[1. Free Daily GitHub Action (5 AM UTC)]
  • Fetches vetted public feeds (sources.json + podcasts.json)
  • Publishes ONE static file: daily_pool.json on Cloudflare/GitHub Pages
  • Cost: $0/month
        │
        ▼ (Browser fetches 1 static file from same origin — zero CORS)
[2. User's Browser (100% Local-First Static Web App / PWA)]
  • Storage (IndexedDB): Resume profile, blueprint.json, seen_articles.json,
    taste_profile.json, cached editions (with 1-click JSON Export/Import)
  • Resume PDF parsing: pdf.js in-browser (never uploaded)
  • Filtering, deduplication, and scoring run locally
  • Calls user's own Gemini API key directly from the browser
  • "Fresh on Open": compiles today's edition in ~10-15s on first morning open
  • Outputs generated in-browser:
      1) Interactive 5-Screen Web Dashboard (offline PWA)
      2) 2-Page Printable Broadsheet PDF (@page print CSS)
      3) Downloadable Kindle .epub (pure JS / JSZip)
```

### Optional v2 ("Power Mode" / Connectors)
- **Personal Google Drive (`drive.file` scope — non-restricted, no CASA audit):** Cross-device sync of `blueprint.json` and editions.
- **Personal Google Apps Script (runs inside user's own Google account):** Unlocks automatic 6:30 AM cron, native Gmail / Calendar / Tasks / USPS Informed Delivery digest, and automatic Send-to-Kindle email—without our app ever touching user emails or triggering Google's \$15k+ CASA audit.
- **Optional Chrome Extension (Safe Uses Only):** New Tab = Morning Gazette dashboard + **"Clip to Tomorrow's Gazette"** button for saving long articles/papers during the workday. *(Never scrape LinkedIn DOM—violates LinkedIn TOS and risks user accounts/Web Store rejection.)*
- **Optional 1-Click YouTube Subscriptions (`youtube.readonly`):** Non-restricted scope for instant interest discovery alongside Resume PDF.

---

## 3. Trusted Source Registry & 4-Stage Editorial Pipeline
Never let an LLM invent random blog URLs. Maintain an open-source, community-curated `sources.json` + `podcasts.json` registry:

### Source Trust Tiers
1. **Tier 1 — Primary Research & Official Sources (Free APIs, Zero Slop):** `arXiv` (by exact category), `PubMed`, `bioRxiv`/`medRxiv`, `OpenAlex`, official engineering blogs (DeepMind, Stripe, Meta AI, Cloudflare), SEC filings/central banks.
2. **Tier 2 — Vetted Domain Packs (~30–50 fields):** e.g., Semiconductors (`SemiEngineering`, `IEEE Spectrum`, `EE Times`, `SemiWiki`), ChemE (`ACS C&EN`, `Chemical Engineering`), Science (`Quanta`, `Aeon`, `Ars Science`), World/Biz (`BBC`, `NPR`, `Hacker News`).
3. **Tier 3 — Guardrailed Dynamic Search (Companies & Hometowns):** Google News RSS (`when:3d`) with allowlist/blocklist to exclude PR spam and content farms.
4. **Tier 4 — User's Own Sources:** Custom RSS/Substack feeds added by the user.
- **Paywall Rule:** Never fabricate 250w summaries from 15-word paywalled RSS teasers (FT, WSJ, Economist, NYT); render paywalled headlines honestly as 1-line "Wire" pointers with source links.

### 4-Stage Selection & Ranking Pipeline (150 Candidates → Top 6/Section)
1. **Stage 1 — Deterministic Hygiene (Free, no LLM):** 14-day deduplication (`seen_articles.json`), freshness cutoff, cross-source duplicate clustering (multiple outlets covering the same story = importance boost), max 2 stories/publisher/section.
2. **Stage 2 — Fast Math Scoring → Top ~18 Finalists/Section:** `Source Trust Tier + Freshness Decay + Resume Keyword/Entity Match + Multi-Source Heat + User Taste Profile`.
3. **Stage 3 — LLM "Managing Editor" Pass (1 cheap call) → Winning 6:** Skims only the 18 headlines + 1-line snippets + user's `blueprint.json`. Rubric: high signal over hot takes, direct career/growth relevance, 6 distinct developments, plus **1 locked "Growth / Outside Your Bubble" wildcard slot**.
4. **Stage 4 — Deep Synthesis (Winning 6 only):** Writes Page 1 Morning Summary, Section Editorials, and concise story briefs, displaying a transparent **"Why this story"** trust badge on every card.

---

## 4. Frontier Podcast Briefs
High-signal research and industry discussions surface on podcasts weeks before mainstream press.
- **Transcript Sources (Free, fetched in daily GitHub Action):**
  1. Podcasting 2.0 RSS `<podcast:transcript>` tags (`.vtt`/`.srt`/`.json`).
  2. YouTube mirrors (~85% of major tech/science podcasts) via timestamped captions.
  3. Fallback to show notes/chapters (or audio transcription in future Pro tier).
- **4-Part Brief Format (strips intro banter/ads):**
  1. **Guest & Credibility** (who is speaking and why they matter)
  2. **3 Frontier Takeaways** (concrete numbers, contrarian claims, insider debate)
  3. **1 Verbatim Killer Quote**
  4. **Clickable Timestamp Jump-Link** (e.g., `42:15 – 50:30` direct YouTube/episode link)
- **Placement:** Woven into matching domain sections (`🎙 PODCAST BRIEF` tag) and/or a dedicated "Deep Conversations" card (great for Weekend Editions).

---

## 5. Complete LLM Optimizability (`blueprint.json`)
Never let the LLM rewrite raw HTML/JS. The entire dashboard is **declarative**, driven by one schema-validated `blueprint.json` in `IndexedDB`:
1. **Content & Sources:** Add/remove/reorder sections, swap vetted source packs, add auto-expiring temporary cards (e.g., *"Tokyo travel weather & news until Jan 5"*).
2. **Ranking & Filtering:** Adjust Managing Editor rubric, boost/mute entities, tune News vs. Deep Growth ratio (e.g., 70/30).
3. **Voice, Depth & Cadence:** Tone (*The Economist*, blunt bullets, cozy), word count, language/translation rules, **Weekday (5-min scan) vs. Weekend (20-min deep reader)** modes.
4. **Layout & Channels:** Theme (broadsheet, modern, B&W e-ink), density, Web vs. Print vs. Kindle mapping.

### Two Optimization Loops
- **On-Demand ("Ask Your Editor"):** Plain-English bar → LLM outputs a validated JSON patch + plain-English diff preview → user clicks **Apply** or **Undo**.
- **Autonomous ("Sunday Editor's Check-In"):** Weekly review of local engagement signals (expanded stories, skipped sections, thumbs up/down) → proposes 2–3 concrete upgrades (never silently mutates; preserves locked Serendipity slot).

---

## 6. Red-Team Findings & Guardrails
| Risk | Severity | Mitigation |
| :--- | :--- | :--- |
| **Setup Cliff** (API key + Apps Script + Kindle whitelist causes 95% drop-off) | Critical | Ship v1 as zero-account local web app with instant sample/static-pool preview; keep BYOK minimal; offer Hands-Free Pro later. |
| **Free Gemini Privacy Contradiction** (AI Studio free tier may log/train on prompts) | Critical | Never encourage sending private Gmail/resumes through free-tier keys without clear disclosure; recommend pay-as-you-go API key (~\$0.25/mo, zero training) or zero-retention Pro tier. |
| **Paywall / Thin-Snippet Hallucination** | High | Curate open-access Tier 1/2 sources; keep paywalled feeds as honest 1-line wire links. |
| **Day-5 "Gym Membership" Retention Drop** | High | Pair aspirational growth/research with non-optional daily utility (weather, watchlist, Kindle ritual, and optional v2 mail/packages/calendar). |
| **CORS & Apps Script 6-Min Limit** | Medium | Solve CORS with daily GitHub Action `daily_pool.json`; if using Apps Script in v2, use parallel `UrlFetchApp.fetchAll()` and pure-JS `.epub`. |
| **Trust Paradox & Echo-Chamber Drift** | Medium | Open-source auditable frontend; zero-login demo first; locked "Outside Your Bubble" slot; propose-only weekly tuning. |

---

## 7. Guiding Philosophy & Sustainability (Decision Locked)
- **100% Free Forever (No Consumer Subscriptions):** Consumers won't pay $9/mo for what overlaps with free AI scheduled tasks—so we don't try to charge them.
- **Dogfood First (Build for Real Daily Readers, Share with Everyone):** Every feature (trusted sources, frontier podcast briefs, 5-min/10-min morning audio, LLM-optimizable `blueprint.json`) is built primarily to make daily morning reading calm, finite, and genuinely high-signal.
- **$0/mo Overhead:** Static local-first web app + free daily GitHub Action (`daily_pool.json`) costs nothing to keep running indefinitely.
- **Organic Upside Only:** No marketing grind, no paywalls, no billing maintenance. If it grows organically to a meaningful readership, optional monetization later is strictly non-intrusive (e.g., 1 dignified B2B text-only sponsor box like *TLDR / Morning Brew*, or inbound B2B team inquiries).
