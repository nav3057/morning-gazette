# The Morning Gazette — Dec 30 Update Plan (Consolidated)

> **Status:** Plan updated with Review 1 (PDF Audit), Review 2 (LinkedIn Audience Audit), and Dec 29 UX/Design upgrades — **do NOT code yet** until the user approves execution.
> **Target Launch:** Monday, Jan 4, 2027 (Code Freeze: Sunday, Jan 3, 2027, 12:00 PT).
> **Baseline:** Commits `C1`–`C8c` deployed (`11c5b44`, rollback tag `pre-jan4-launch` at `1e3466c`). Verified `10/10` AI front pages, `0` raw `[[` in 138 briefs, 19–40s builds, 100% `<72h` freshness.
> **Guardrails:**
> - Must not slow down or destabilize **10/10 AI Front Pages** (`MAX_CALLS_PER_BUILD = 7`, 0 extra AI calls for World's Front Page).
> - Keep `registries/schema/blueprint.schema.json` and `web/src/schema/blueprint.ts` strictly 1-to-1 synchronized.
> - **English-only** for Jan 4 launch (remove/scope down multi-language claims in onboarding & Verify).
> - **Anti-Echo-Chamber Lock preserved**, while filtering Outside Your Bubble candidates against explicit hard exclusions (and respecting `"only <city>"` / collapse toggle).

---

## Part 1 — Core Engine, Intake & Editorial Fixes (From Both 10-Persona Reviews)

### 1. [P0] Intake Fidelity & AI-Prompt Parity
- **Problem:** AI-prompt intake (`finalizeBlueprint`) accepts `apiKey` & `refineWithGemini` but never calls them — causing 0 interest ladders, raw interest queries, lost name/role (`"Builder"`), interests collapsed to `<city> local`, invented primary city (`San Jose` for Dubai), invented watchlist tickers, and 16/20 L2 / 11/11 podcast padding. Separately, regex/graph intake inverts `"Zero trust"` into 5 exclusions, maps `"Medicare reimbursement"` → `"retirement & pensions"`, drops explicit tickers (`LNG`), and hallucinates ungrounded suggestion reasons (`"emergency care"`, `"energy/grid systems"`, `"India clean energy"`).
- **Fixes:**
  - Run `refineWithGemini` (and build `interest_ladder`) for **AI-prompt intake** inside `finalizeBlueprint` (`web/src/onboarding/resumePdf.ts`, called from `PersonalPaperBuilder.tsx`).
  - Preserve reader name, role, all stated interests, primary city, roots, and explicit tickers (`Watchlist: LNG, SHEL`) across **all 3 intakes**; never invent a primary city or unrequested tickers.
  - Fix `extractHardExclusions` so compound domain terms like `"Zero trust"` never trigger exclusion parsing.
  - Fix `extractChecklistInterests` / `CANONICAL_INTEREST_PATTERNS` so `"Medicare reimbursement"` never maps to `"retirement & pensions"`.
  - Ground `generateInferredSuggestions` (`web/src/onboarding/ecosystemGraph.ts`) strictly in parsed user facts — suppress any suggestion whose reason cannot cite a parsed term.
  - Remove/scope down non-English language claims so onboarding clearly sets **English-only** wire expectations.
- **Acceptance Tests:**
  - AI-prompt JSON for Kadant produces `interest_ladder` entries (e.g., L1 `"pulp and paper equipment industry"`), preserves name/role/interests, and does not pad with unrelated domains.
  - Résumé with `"Zero trust, Ransomware defense"` produces 0 exclusions; `"Medicare reimbursement for retina procedures"` does not add `"retirement & pensions"`; suggestion reasons only cite stated facts.
  - `"Watchlist: LNG, SHEL"` retains `LNG`; Dubai AI-prompt never invents `San Jose`.

### 2. [P0] Relevance Ladder Climbing, Query Hygiene & Worker Filtering
- **Problem:** `l2_query` is never sent; `L1` only uses leftover slots; printed `L1` stories get mislabeled `L0`; levels are inferred from score thresholds instead of query level; Worker `120h` fallback is never passed and `developing_this_week` badge is never rendered. Bare tickers (`KKR` → cricket, `REGN` → Danish rain), quote/forecast pages (`Stock Price History`, `Stock Forecast`, `Grade & Metrics`), and foreign-language articles (Danish, Vietnamese duplicates) leak through.
- **Fixes:**
  - Make `buildLiveQueriesForBlueprint` + `selectWithRelevanceLadder` actually climb `L0 → L1 → L2` when an `L0` query returns 0/thin results; stamp each story with the actual ladder level (`L0`/`L1`/`L2`) that fetched it.
  - Pass Worker `120h` fallback when `<72h` is empty for a beat, and render a subtle `"Developing this week"` badge in `BroadsheetView.tsx` for 72h–120h stories.
  - Never query bare tickers — always pair tickers with company name in `buildLiveQueriesForBlueprint`.
  - Tighten `NON_ARTICLE_PAGE_RE` and `isLikelyForeignLatinTitle` in `worker/src/index.ts` to reject `Stock Price History`, `Stock Forecast`, `Grade & Metrics`, Danish weather, and Vietnamese/non-English duplicates.
- **Acceptance Tests:**
  - When `L0` returns 0, next fetch sends `L1` then `L2`; printed stories carry the level of the query that found them; a 96h story shows `"Developing this week"`.
  - Fixtures for `KKR` cricket, `REGN` Danish rain, Vietnamese LNG, `Stock Price History`, and `Grade & Metrics` are all rejected.

### 3. [P0] Section Routing, Local News Usage & Anti-Filler Integrity
- **Problem:** 74 fetched local stories went unused across 9 papers that lacked a Local section (then falsely claimed local was `"quiet"`). `orphanedLiveBySectionSlug` and `<2-story` merges dumped hobbies into technical/finance sections (Rowing → Supply Chain, F1 → Macro, Trail running → Cybersecurity) and silently dropped planned sections (Law, Detroit/Lions). Empty beats padded with off-topic filler (`Cities` = consciousness/clocks, `Education` = US schools for Sydney) and duplicate stories/editorials.
- **Fixes:**
  - **Use or skip local fetches:** If geo/local queries are sent and return local stories, auto-create/populate a Local section (`Local Pulse: <City>`) so fetched local news is never thrown away and never mislabeled `"quiet"`.
  - **Hobby & orphan isolation:** Route hobby/sports beats only to a fitting Lifestyle/Sports section — never merge them into Finance, Macro, Supply Chain, or Technical sections (drop or mark quiet if no fitting section).
  - **Kill filler & deduplicate:** Never pad an empty beat with unrelated pool stories (e.g., consciousness/clocks in Cities) — show an honest quiet beat instead. Enforce strict title/URL deduplication before Stage 4 so duplicate stories/editorials cannot appear.
  - **Pressroom ↔ Hub section integrity:** Keep planned sections visible (or transparently show quiet beats) rather than silently vanishing between Pressroom and Hub.
- **Acceptance Tests:**
  - Either a Local section is created whenever local stories are fetched, or no geo query is sent.
  - A hobby beat never appears in a finance/technical section.
  - Empty beats degrade honestly to quiet notices (zero consciousness/clock filler in Cities).

### 4. [P1] Editorial Quality, Citations, Diversity & Honest Receipts
- **Problem:** Stage 4 forced every section's 3rd paragraph to cite Outside Your Bubble with `[[index]]`, causing EUDR to resolve to unrelated `#1` stories (London fire, J&J). Malformed `[[1], [2]]` and `[[2], [3]]` slipped past `cleanBriefText` / `resolveCitations`. 10/10 Review-1 papers got the exact same EUDR story; `'capital allocation'` appeared 29× and `'rigorous'` 31×; Front Page echoed section leads verbatim on thin papers; `coveredInterests` searched `why_selected` instead of title + snippet.
- **Fixes:**
  - Remove the forced OYB citation instruction from Stage 4 section prompts — core sections cite **only their own stories**.
  - Normalize `[[1], [2]]` / `[[2], [3]]` (and edge-case `[[` tokens seen on `H4`) in `resolveCitations` and `cleanBriefText`.
  - **Diversify Outside Your Bubble & filter against hard exclusions:** Rotate/select OYB from multiple domain-distant candidates so no single story dominates >3 of 10 personas, and strictly filter OYB (and all wire curation) against hard exclusions (e.g., no celebrity if excluded; respect `"only <city>"`).
  - **Tighten editorial voice & reduce Front Page ↔ Section echo:** Ban repetitive clichés (`"capital allocation"`, `"rigorous"`, `"structural shifts"`) in prompt guardrails; instruct Page 1 to synthesize *cross-section implications* rather than re-summarizing the same 3 bullets in the same order; preserve entity subject/object accuracy (who placed vs. secured an order).
  - **Honest coverage receipt:** Evaluate `coveredInterests` against story `title + snippet` only (never `why_selected`).
- **Acceptance Tests:**
  - Core section editorials cite only their own stories; `[[1], [2]]` renders as two valid citations; `0` raw `[[` tokens.
  - Across 10 personas, no single OYB story appears in >3 papers; `'capital allocation'` appears at most once per paper.
  - Coverage receipt marks `SNB rates` / `ECB policy` covered only if matched in `title + snippet`.

### 5. [P1] Geo-Tagged "World's Front Page" & Entity-Based Event Clustering
- **Problem:** World's Front Page missed 18 Cuba-strike stories in `<24h` across BBC/WSJ/FT/NPR/DW/CNBC because `isSameEvent` required 3 shared headline words, while near-identical Gemini breach headlines merged. Additionally, the strip only showed 1 global item without geo-relevance to the reader's country/region.
- **Fixes (0 extra AI calls, 0 front-page latency):**
  - Upgrade `isSameEvent` / `detectMajorWorldEvents` (`web/src/engine/pipeline.ts`) to cluster by **shared proper nouns / entities + token overlap** so differently worded breaking headlines (like Cuba strikes) merge reliably.
  - Expand **World's Front Page · Cannot-Miss** strip to **2–3 breaking items** (two-tier mix):
    - **1–2 Global Breaking Events** (`<= 24h`, `>= 4` independent reputable outlets).
    - **1–2 Regional / National Breaking Events** geo-tagged to reader's `country_code` (and optionally `roots_country`), `>= 3` independent outlets within `24h`.
  - Add optional `geo_scope?: string` on `MajorWorldEvent` in `web/src/schema/blueprint.ts` & `registries/schema/blueprint.schema.json`.
  - Render subtle geo badge (`GLOBAL`, `US`, `UK`, `INDIA`, `EU`, etc.) + outlet count in `BroadsheetView.tsx`, capped at 3 compact cards, preserving the politics-exclusion collapse toggle.
- **Acceptance Tests:**
  - On Dec 29 pool fixture, Cuba strikes rank #1 in `major_world_events`.
  - US, UK, and India readers each receive their regional breaking story + global breaking story without cross-region noise.

### 6. [P1/P2] Market Quotes Currency, Stability & Mobile Polish
- **Fixes:**
  - **Native quote currencies** (`worker/src/index.ts` `fetchLiveQuote`): Format non-US quotes in their real currency (`LT.NS` → `₹`, `PGHN.SW` → `CHF`, `HSBA.L` → `p`/pence, EU tickers → `€`) instead of prefixing `$` on everything.
  - **Reader name in masthead** across all 3 intakes (when provided); keep **Editor's Note body visible above the fold** on mobile without requiring extra scroll.
  - **IndexedDB reload resilience:** Guard profile persistence so résumé intake never loses profile state on reload.

---

## Part 2 — Onboarding, Pressroom & Landing UX Design Upgrades

### 7. [P1] Reordered "Teach Your Personal Editor" Flow & Smart Auto-Fill Context
- **Start with the 3 Input Options first:** Land directly on **Option 1 (2-sentence bio)**, **Option 2 (AI context prompt)**, and **Option 3 (Résumé / LinkedIn PDF)** at the top, and move the **Personal Editor Context** panel **below** them.
- **Explicit action button per option:** Add a clear submit/analyze button inside each of Option 1, Option 2, and Option 3 so once a user types, pastes, or uploads, it immediately extracts and updates the context panel below.
- **Remove the `%` column & `"60% min"` contradiction:** Drop the percentage score and `"60% minimum"` gate entirely. Replace it with a clean, structured **Key Context Checklist** showing filled vs. unfilled persona dimensions (`Role`, `Current City`, `Home Country / Roots`, `Industry`, `Core Beats / Keywords`).
- **Auto-fill Quick Context Boosters from all 3 options:** Every time a user provides input via Option 1, Option 2, or Option 3, automatically populate the Quick Context fields (`Role`, `Current City`, `Home Country`, `Industry`, extracted keywords) from the parsed input.
- **Grounded inline suggestions for unfilled fields:** For any unfilled fields (especially location / roots / beats), surface **smart one-tap suggestions grounded strictly in what was already parsed** (right inside the context panel or the next step) so the reader can tighten their persona & location effortlessly.

### 8. [P1] Clean "Reset Local Data" Flow (Including Trial Counter)
- Ensure **Reset Local Data** clears **all** local state — **including the complimentary trial counter** (`"3 complimentary editions exhausted"`) — and routes the user cleanly back to the landing page showing the default front-page paper (no stuck exhausted-trial wall on demos or shared devices).

### 9. [P1] Live Progress Animation Inside Pressroom "Typesetting Sections"
- During personal paper creation, step **`04 TYPESETTING SECTIONS`** currently sits static (`0/5 ready`, `EDITING...`) while Stage 4 runs.
- Add **live activity animation** showing what the pressroom is actively picking up and typesetting (e.g., animated wire-ticker / active section pulse, cycling picked-up story headlines & beats as they enter each section) so the build wait feels responsive and transparent.

### 10. [P2] Upgraded "Build Your Own Personal Paper" CTA on Sample Editions (Hidden on Personal Paper)
- **When viewing a pre-built sample persona's paper:** Replace the static verbose `"Build and save your own newspaper — describe craft..."` CTA block with a crisp **"Build Your Own Personal Paper"** card featuring the **same sleek live-feed block animation** as the pressroom.
- **Once the user's own personalized paper is created:** **Remove/hide** the `"Build and save your own newspaper"` CTA from the page section completely so the reader's finished personal broadsheet stays clean and uncluttered.

### 11. [P1] True Multi-Page Broadsheet Layout (`Page 1` Front → `Page 2` Section Hub → `Page 3+` Section Editorials + "Explore Stories")
- **Structure (rearranging existing edition components into a classic ~5-article morning read):**
  - **Page 1 — Front Page Editorial:** Masthead, weather/quotes bar, World's Front Page breaking strip, and the main Front Page Editorial with clickable citations (jumping straight to the referenced section page).
  - **Page 2 — Section Hub (Broadsheet Index):** Clean newspaper directory with hyperlinks to every section (`Page 3 · Economics & Macro`, `Page 4 · Finance & Commodities`, `Page 5 · Energy & Climate`, `Page 6 · Outside Your Bubble`, etc.), headline previews, and story counts.
  - **Page 3 — Section 1 Editorial + Bottom "Explore Stories":** Full section editorial with clickable citations; at the bottom of the page, an **"Explore Stories (N)"** button/toggle opens the 6–7 curated source stories picked for that section.
  - **Page 4, Page 5, … — Remaining Section Editorials:** One dedicated numbered page per section, each with its section editorial + bottom **"Explore Stories"** drawer/view.
- **Navigation & Future Personalization Signal:** Top/bottom newspaper page strip (`Page 1` · `Page 2` · `Page 3` · `Page 4` · …) + Previous/Next controls. Keeping the default read focused on ~5 editorials with opt-in "Explore Stories" lays the foundation for future engagement-based tuning (tracking which sections readers open/spend time on).

### 12. [P1] Pre-AI Section Tailoring & Priority Step (Before Build)
- **Goal:** Right after the persona is parsed (before sending to AI to compile the edition), give the reader a quick **Tailor Your Paper** step to choose and prioritize their preferred sections (e.g., star/reorder top beats like *Current Role & Industry*, *Watchlist / Stocks*, *Local City*, or toggle off lower-priority sections from the 5–6 planned sections).
- **Behavior:** Feed the reader's section priority order directly into the blueprint/Stage 3–4 pipeline so their highest-priority beats lead the front page and receive the strongest story allocation.

---

## Part 3 — Execution Strategy & Commit Wave Plan (`D1` → `D6`)

### Key Problems → Root Causes → Resolution Summary

| Key Problem (Groq & Muse Audits) | Root Cause | Resolution |
| :--- | :--- | :--- |
| **AI-prompt papers fail (36–56/100)** | `finalizeBlueprint` ignores `refineWithGemini`; drops name/role/interests, invents city/tickers, builds 0 ladders | Wire `refineWithGemini` + `interest_ladder` into AI-prompt path; preserve parsed identity/interests/tickers verbatim |
| **57/138 off-topic stories** | `l2_query` never sent; `L1` only uses leftovers; bare tickers (`KKR`, `REGN`); quote/foreign pages pass Worker | Climb `L0 → L1 → L2` + `120h` fallback; pair tickers with company name; tighten Worker `NON_ARTICLE_PAGE_RE` & foreign filter |
| **Invented/inverted interests** | `"Zero trust"` triggers exclusion regex; `"Medicare"` hits pension pattern; `ecosystemGraph` guesses ungrounded jobs | Fix exclusion/interest regexes; require every suggestion reason to cite a parsed term or suppress |
| **74 local stories wasted + filler sections** | Geo queries run without creating a Local section; `<2`-story merges dump hobbies into core sections; empty beats padded | Auto-create `Local Pulse: <City>` when local stories exist; isolate hobbies; kill filler padding in favor of honest quiet beats |
| **Corrupted citations, EUDR monotony & dishonesy receipt** | Stage 4 forces OYB `[[index]]` in core sections; `[[1], [2]]` missed; 10/10 get EUDR; `coveredInterests` checks `why_selected` | Remove forced OYB cite in Stage 4; normalize `[[1], [2]]`; rotate OYB + filter by hard exclusions; check `title + snippet` only |
| **World's Front Page missed Cuba strikes + no geo relevance** | `isSameEvent` requires 3 shared headline words; only 1 global slot | Entity/proper-noun + token clustering; 2–3 breaking items (`GLOBAL` + reader `country_code` / `roots_country`, 0 AI calls) |
| **Foreign quotes in `$` + Reset fails trial** | `fetchLiveQuote` hardcodes `$`; `Reset Local Data` leaves trial counter intact | Format native currencies (`₹`, `CHF`, `p`, `€`); clear trial counter & return to landing paper on Reset |
| **Flat layout + cluttered onboarding/waits** | Context `%` contradicts `"60% min"`; Pressroom `04` static; flat page layout; CTA shown on personal paper | Options 1–3 first + auto-fill checklist below + Pre-AI Tailor step; live `04` typesetting animation; true `Page 1 → Page 2 Hub → Page 3+` broadsheet + bottom `Explore Stories`; animated CTA on samples only |

---

### Implementation Sequence (6 Clean, Testable Waves)

1. **Wave `D1` — Schema Parity + Worker Filters & Native Currencies**
   - `registries/schema/blueprint.schema.json` & `web/src/schema/blueprint.ts`: add optional `geo_scope?: string` on `MajorWorldEvent` and optional `section_priority?: string[]` on `Blueprint`.
   - `worker/src/index.ts`: reject `Stock Price History`, `Stock Forecast`, `Grade & Metrics`, Danish weather, and Vietnamese duplicates; format native quote currencies (`₹`, `CHF`, `p`, `€`).
   - Add Worker unit tests in `worker/test/worker.test.ts`.
2. **Wave `D2` — Intake Fidelity, AI-Prompt Parity & Grounded Suggestions**
   - `web/src/onboarding/resumePdf.ts` & `aiContextPrompt.ts`: run `refineWithGemini` + ladder generation inside `finalizeBlueprint` for AI-prompt intake; preserve name, role, city, roots, interests, and explicit tickers (`LNG`); fix `"Zero trust"` exclusion bug and `"Medicare reimbursement"` mapping; remove non-English language claims.
   - `web/src/onboarding/ecosystemGraph.ts`: suppress any suggestion not grounded in parsed user text.
   - Add Vitest regression tests for Kadant, Dubai Omar, `"Zero trust"`, `"Medicare"`, and `Watchlist: LNG, SHEL`.
3. **Wave `D3` — 2D Relevance Ladder, Local Section Creation & Anti-Filler Routing**
   - `web/src/onboarding/resumePdf.ts`: pair ticker queries with company names in `buildLiveQueriesForBlueprint`; emit full `L0`/`L1`/`L2` queries.
   - `web/src/engine/pipeline.ts`: climb `L0 → L1 → L2` + Worker `120h` fallback in `startLiveSignalsFetch` / `selectWithRelevanceLadder`; stamp actual query level; auto-create `Local Pulse: <City>` whenever local stories are fetched; isolate hobby/orphan beats from finance/technical sections; eliminate filler padding & duplicate stories.
4. **Wave `D4` — Editorial Quality, Citations, OYB Diversity & Geo-Tagged World's Front Page**
   - `web/src/engine/pipeline.ts`: entity-based `isSameEvent` + 2–3 item geo-tagged `detectMajorWorldEvents`; remove forced OYB citation from Stage 4; normalize `[[1], [2]]` & `H4` edge tokens in `resolveCitations` / `cleanBriefText`; rotate OYB across candidates & filter against hard exclusions; curb clichés (`"capital allocation"`, `"rigorous"`) & Front Page ↔ Section echo; honest `coveredInterests` (`title + snippet` only).
5. **Wave `D5` — Onboarding UX, Pre-AI Tailor Step, Pressroom Animation & Reset Fix**
   - `web/src/onboarding/PersonalPaperBuilder.tsx`: Options 1/2/3 first + per-option submit buttons → Key Context Checklist below (no `%` / `"60% min"`); auto-fill Quick Context Boosters (`Role`, `Current City`, `Home Country`, `Industry`, keywords) from all 3 options + grounded inline suggestions; add **Pre-AI Tailor & Prioritize Sections** step.
   - `web/src/onboarding/EditorialPressroomOverlay.tsx`: animate `04 TYPESETTING SECTIONS` with live picked-up stories/beats.
   - `web/src/storage/db.ts` & `web/src/App.tsx`: harden IndexedDB persistence; make `Reset Local Data` clear trial counter and route cleanly back to the landing paper.
6. **Wave `D6` — True Multi-Page Broadsheet Layout & Sample CTA**
   - `web/src/outputs/BroadsheetView.tsx`: rearrange into **Page 1** (Front Page Editorial + Geo-Tagged World's Front Page + clickable citations) → **Page 2** (Section Hub directory) → **Pages 3+** (1 dedicated page per Section Editorial + bottom **"Explore Stories (N)"** drawer with citation jump-and-highlight); render `"Developing this week"` badge for 72h–120h; show reader name in masthead across all intakes; keep mobile Editor's Note above the fold; show animated `"Build Your Own Personal Paper"` live-feed CTA on sample editions only (completely hidden on user's own personal paper).

---

### End-to-End Rollout & Verification Protocol (Before Groq & Muse Re-Review)

#### Phase A — Local Code Pass (`D1` → `D6`) & Automated Suite
- Implement Waves `D1`–`D6` locally.
- Run full automated gate:
  ```bash
  cd web && npm test && npm run build && cd .. && node --experimental-strip-types --test worker/test/*.test.ts && uv run pytest -q
  ```
- Verify clock-shifted 2027 Vitest run (`Jan 4, 2027` & `Jun 1, 2027`).

#### Phase B — Local Server Verification (`localhost:4173`) · 5 AI-Edited Personas + Release Metrics
Start local preview (`cd web && npm run preview -- --host 0.0.0.0 --port 4173`) and build **5 AI-edited personas** (using live House AI proxy or BYOK key) scored against our **7 Release Gate Metrics**:

| # | Release Gate Metric | Pass Bar |
| :--- | :--- | :--- |
| **M1** | **AI Front Page Rate** | `5/5` (100% AI-generated, 0 deterministic fallbacks, `<= 7` calls/build) |
| **M2** | **Intake & Identity Fidelity** | `5/5` name, role, primary city, °F/°C, explicit tickers preserved; `0` invented cities/tickers; `0` inverted exclusions (`"Zero trust"`) |
| **M3** | **Relevance & Ladder Climbing** | `< 10%` off-topic stories; `L0 → L1 → L2` climbs on quiet niches; `0` bare-ticker junk, `0` quote pages, `0` foreign duplicates; native quote currencies (`₹`, `CHF`, `p`, `$`) |
| **M4** | **Local Usage & Anti-Filler** | `100%` of fetched local stories appear in `Local Pulse: <City>` (never wasted + marked `"quiet"`); `0` hobby-in-tech misfiles; `0` filler sections |
| **M5** | **Editorial & Citation Hygiene** | `0` raw `[[` or malformed `[[1], [2]]`; `0` broken cross-section OYB `[[1]]` pointers; OYB respects hard exclusions & rotates (`<= 2/5` same story); `coveredInterests` checked on `title + snippet` only; `"capital allocation"` `<= 1/paper` |
| **M6** | **World's Front Page (Geo + Clustering)** | `2–3` breaking items (`GLOBAL` + reader `country_code`), catches entity-clustered top breaking story, `0` extra AI calls |
| **M7** | **UX & Broadsheet Layout** | Options 1/2/3 first → Key Context Checklist below (no `%`/`60% min`), auto-fill Quick Context, Pre-AI Tailor step, live `04 TYPESETTING SECTIONS` animation, `Page 1 → Page 2 Hub → Page 3+` + bottom `Explore Stories`, sample CTA hidden on personal paper, `Reset Local Data` clears trial counter & returns to landing paper |

**5 Local Verification Personas (covering all 3 intakes + hardest regressions):**
1. **Kadant IR Director (Boston · AI prompt)** — quiet-niche ladder climb (`L0 → L1`), AI-prompt `refineWithGemini`, zero rowing/biotech/robotics.
2. **Omar Haddad, Consultant (Dubai · AI prompt)** — stress test: preserves Dubai + name + beats, zero invented `San Jose`, zero consciousness filler.
3. **Cybersecurity CTO (Seattle · Résumé PDF)** — `"Zero trust"` → 0 exclusions, zero trail-running in Cybersecurity, résumé auto-fill boosters.
4. **Ophthalmic Surgeon (Phoenix · 2-sentence bio)** — `"Medicare reimbursement"` ≠ pensions, zero `"emergency care"`, hard exclusions respected in OYB.
5. **LNG Trading Head (Singapore · Résumé PDF)** — keeps `LNG` ticker, native currencies (`₹`, `CHF`, `p`), geo-tagged `GLOBAL` + `SG/APAC` World's Front Page, full `Page 1 → Page 2 Hub → Page 3+` check + `Reset Local Data` check.

#### Phase C — Owner Cloudflare Action → Worker Deploy → Git Push → 15-Min Wait
1. **Owner Action (REQUIRED before pushing `main`):** In **Cloudflare Dashboard → Workers & Pages → `morning-gazette-ai-proxy` → Settings → Build**, **disconnect Git Auto-Deploy** so pushing `main` never overwrites the live Worker or wipes `GEMINI_API_KEY`.
2. Deploy Worker cleanly via `cd worker && ./deploy.sh` (verifies `TEST_MODE="false"` + `/v1/health`).
3. Push `main` to GitHub and wait **15 minutes** for GitHub Pages build & CDN propagation.

#### Phase D — Live Site Verification (`https://nav3057.github.io/morning-gazette/`) · 5 NEW Held-Out Personas
Run **5 brand-new personas** (distinct from Phase B, spanning all 3 intakes + global cities) on the live site against the exact same **M1–M7 Release Gate Metrics**:
1. **Fintech Payments PM (London · Résumé PDF)** — UK `£`/`p` quotes, `GLOBAL` + `UK` World's Front Page, zero false `"energy/grid"` suggestion.
2. **Infrastructure Investment Banker (Mumbai · Résumé PDF)** — `₹` quotes (`LT.NS`), `GLOBAL` + `INDIA` World's Front Page, local Mumbai usage.
3. **Private Credit Portfolio Manager (Zurich · AI prompt)** — `CHF` quotes (`PGHN.SW`), honest `SNB`/`ECB` coverage receipt, AI-prompt ladder.
4. **MBA Student (Madrid · 2-sentence bio)** — fetched Madrid local stories used (not wasted + `"quiet"`), English-only copy, clean thin-beat handling.
5. **Nuclear Power Developer (Houston · 2-sentence bio)** — `0` malformed `[[1], [2]]` citations, US `°F` + `GLOBAL`/`US` World's Front Page, crisp multi-page broadsheet.

#### Phase E — Final Gate Before Groq & Muse Re-Review
- Target bar: **80+ / 100** across all 3 intakes, **10/10 AI Front Pages**, **0 broken/raw citations**, **<10% off-topic stories**.
- Rebuild the **10 pre-built sample editions** (`scripts/refresh_demo_editions.py`) once live verification passes.

---

## Part 4 — Owner-Deferred Launch Tasks (Outside Code Pass)
- **Disconnect Cloudflare Workers Git Auto-Deploy** in Cloudflare Dashboard (`Workers & Pages → morning-gazette-ai-proxy → Settings → Build`) **before pushing `main`**.
- Rebuild the **10 pre-built sample editions** (`scripts/refresh_demo_editions.py`) once code is finalized before Jan 3 freeze.
