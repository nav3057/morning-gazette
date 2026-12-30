# The Morning Gazette — Dec 30 PM Update Plan

> **Baseline:** `5aefbda` (`D1–D6` + `D2b` already shipped and pushed to `origin/main`).
> **Purpose:** New fixes & polish items dictated during live review to prepare for the next push.

---

## 1. [P0] House AI Trial & BYOK Reliability + 7-Day Open Launch Policy
- **Problem Observed:**
  - Live Worker `/v1/health` shows `user_free_builds: 3`, `global_daily_limit: 250` (`178` used today), and **`67` `err_5xx` out of `178` calls (~38% error rate)** — causing House AI Trial (Free) to fail or drop back to `"AI key required"`.
  - BYOK is also failing during testing and needs diagnosis.
- **Updates:**
  - Diagnose and fix the `5xx` spike on `morning-gazette-ai-proxy` and whatever is breaking BYOK.
  - Open House AI for **launch week (~7 days)** before enforcing BYOK: raise per-IP/user limit to **50 builds per IP** (~7–8 builds/day for 7 days) and raise `GLOBAL_DAILY_LIMIT` in `worker/wrangler.toml` to a safe daily spend circuit-breaker.
  - *(Owner check)* Verify Google Cloud Console → Billing → Credits for the \$10 credit, and decide whether to stay Pay-As-You-Go or switch back to a Free Tier project.

## 2. [P0] City Autocomplete Dropdown (Fix Geocoding Mismatches)
- **Problem Observed:** Typing `"San Jose, CA"` resolved to `"San Jose, Nicaragua"` instead of `"San Jose, California, United States"`.
- **Update:** Add an **instant city autocomplete dropdown** as the user types in the city input, showing disambiguated matches (`City, State/Region, Country` from Open-Meteo Geocoding) so the user can click the exact city and lock in `lat`, `lon`, and `country_code`.

## 3. [P1] Refresh Button on Editor's Suggestions
- **Problem Observed:** Editor's Suggestions shows 3 fixed items with no way to request more.
- **Update:** Add a **Refresh / More Suggestions** button to cycle through fresh grounded suggestions on demand.

## 4. [P1] Live Incoming Wire News Ranking — Prioritize Current Job
- **Problem Observed:** Incoming live wire news needs tighter ranking against captured profile keywords.
- **Update:** Weight the reader's **current job / role** highest when scoring and ranking incoming live wire news against profile keywords and interests.

## 5. [P1] Typesetting Sections — Live Progress Animation Polish
- **Problem Observed:** During `TYPESETTING SECTIONS` / `typesetting ready`, the wait still needs a clearer live animation showing what is actively happening.
- **Update:** Polish/enhance the live typesetting animation so the build wait feels active and transparent.

---

## Additional Dictated Items (Pending)
*(Ready for any more items you want to add before we start executing.)*
