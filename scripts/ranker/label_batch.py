"""
Step 3: Free-tier ($0 hard spend cap) batch listwise teacher labeling via Gemini Flash-Lite.

- Loads GEMINI_API_KEY via python-dotenv in memory only (NEVER prints or logs keys).
- Labels holdout personas FIRST (30 calls) so blind 3-way A/B is always complete,
  then labels train personas (70 calls), ~50 candidates per listwise call.
- Respects free-tier rate limits with pacing + exponential backoff; stops cleanly on
  quota exhaustion and saves resumable versioned labels to logs/ranker/labels_v1.jsonl.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from google import genai
from google.genai import types

ROOT = Path(__file__).resolve().parents[2]
CANDIDATES_PATH = ROOT / "logs/ranker/candidates_v1.jsonl"
LABELS_PATH = ROOT / "logs/ranker/labels_v1.jsonl"
META_PATH = ROOT / "logs/ranker/labels_v1_meta.json"

FREE_TIER_MODELS = [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite-preview",
    "gemini-3.1-flash-lite",
]

ALLOWED_REASONS = {
    "ENTITY",
    "PLACE_LIVE",
    "PLACE_ROOTS",
    "BEAT",
    "CORRIDOR",
    "SPECIFIC",
    "FIELD_BORROWED",
    "REJECT_WRONG_ENTITY",
    "REJECT_FILLER",
    "REJECT_OTHER_CITY",
    "REJECT_EVERGREEN",
    "REJECT_EXCLUSION",
}

RUBRIC_SYSTEM = """You are an exacting newspaper managing editor labeling candidate stories for a reader persona.
Follow this rubric strictly:
- belong=3 (must include): exact entity, live/roots place, or core beat match; concrete specific event; fresh (<=72h).
- belong=2 (belongs): clear pole or beat match with genuine value for this reader.
- belong=1 (marginal): borrowed-field or tangential background only.
- belong=0 (reject): filler, wrong entity/team/city, degree-adjacent fluff, generic evergreen with no specifics, exclusion near-miss, stale (>120h) or future-dated, or duplicate angle.
Hard rules: NEVER label excluded topics or stale (>120h) stories as belong >= 2. Be strict: most candidates in a 50-item batch should be 0 or 1; only genuinely strong matches earn 2 or 3.

Allowed reason codes (pick 1):
ENTITY, PLACE_LIVE, PLACE_ROOTS, BEAT, CORRIDOR, SPECIFIC, FIELD_BORROWED,
REJECT_WRONG_ENTITY, REJECT_FILLER, REJECT_OTHER_CITY, REJECT_EVERGREEN, REJECT_EXCLUSION.

Return ONLY a valid JSON array with one object per candidate id:
[{"id":"...","belong":0,"beat":"...","reason":"..."}]"""


def extract_json_array(text: str) -> list[dict[str, Any]]:
    raw = (text or "").strip()
    raw = re.sub(r"^```(?:json)?\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)
    start = raw.find("[")
    end = raw.rfind("]")
    if start == -1 or end == -1 or end <= start:
        raise ValueError("No JSON array found in model response")
    return json.loads(raw[start : end + 1])


def load_existing_labels() -> dict[str, set[str]]:
    by_persona: dict[str, set[str]] = defaultdict(set)
    if not LABELS_PATH.exists():
        return by_persona
    with LABELS_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
                by_persona[rec["persona_id"]].add(rec["item_id"])
            except Exception:
                continue
    return by_persona


def build_prompt(rows: list[dict[str, Any]]) -> str:
    p = rows[0]
    profile_block = (
        f"Persona {p['persona_id']} ({p['split']}):\n"
        f"- City: {p['persona_city'] or 'none'} | Roots: {p['persona_roots'] or 'none'}\n"
        f"- Profession: {p['persona_profession']} | Focus: {p['persona_field_focus']}\n"
        f"- Interests: {', '.join(p.get('persona_interests') or []) or 'none'}\n"
        f"- Hard Exclusions: {', '.join(p.get('persona_exclusions') or []) or 'none'}\n"
        f"- Bio: {p['persona_bio']}\n\n"
        f"Candidates ({len(rows)} items — label EVERY id):"
    )
    lines = [profile_block]
    for r in rows:
        age_h = r.get("features", {}).get("age_hours", 0)
        snip = (r.get("snippet") or "").replace("\n", " ")[:140]
        lines.append(
            f"- id={r['item_id']} | sec={r['section_slug']} | dom={r['domain']} | age_h={age_h} | src={r['source']} | title={r['title']} | snip={snip}"
        )
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=0, help="Max personas to label in this run (0=all)")
    parser.add_argument("--pace", type=float, default=4.2, help="Seconds between calls")
    args = parser.parse_args()

    load_dotenv(ROOT / ".env")
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        print("ERROR: GEMINI_API_KEY not found in environment or .env", file=sys.stderr)
        return 2

    if not CANDIDATES_PATH.exists():
        print("ERROR: candidates_v1.jsonl missing", file=sys.stderr)
        return 2

    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    with CANDIDATES_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            r = json.loads(line)
            grouped[r["persona_id"]].append(r)

    # Label holdout personas FIRST (30) so blind A/B eval is guaranteed complete, then train (70)
    holdout_ids = sorted([pid for pid, rows in grouped.items() if rows[0]["split"] == "holdout"])
    train_ids = sorted([pid for pid, rows in grouped.items() if rows[0]["split"] == "train"])
    ordered_ids = holdout_ids + train_ids

    existing = load_existing_labels()
    client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=35_000))

    active_model = FREE_TIER_MODELS[0]
    calls_attempted = 0
    calls_succeeded = 0
    rate_limit_events = 0
    quota_exhausted = False
    stop_reason = "completed"
    started = time.time()

    LABELS_PATH.parent.mkdir(parents=True, exist_ok=True)
    with LABELS_PATH.open("a", encoding="utf-8") as out_f:
        for pid in ordered_ids:
            if args.limit > 0 and calls_attempted >= args.limit:
                stop_reason = f"limit_reached_{args.limit}"
                break
            rows = grouped[pid]
            already = existing.get(pid, set())
            remaining = [r for r in rows if r["item_id"] not in already]
            if len(remaining) == 0:
                continue

            prompt = build_prompt(remaining)
            calls_attempted += 1
            t0 = time.time()
            parsed: list[dict[str, Any]] | None = None

            for attempt in range(4):
                try:
                    resp = client.models.generate_content(
                        model=active_model,
                        contents=prompt,
                        config=types.GenerateContentConfig(
                            system_instruction=RUBRIC_SYSTEM,
                            temperature=0.1,
                            max_output_tokens=4096,
                            response_mime_type="application/json",
                        ),
                    )
                    parsed = extract_json_array(resp.text or "")
                    break
                except Exception as exc:
                    msg = str(exc).lower()
                    print(f"[{pid}] attempt={attempt+1} model={active_model} err={type(exc).__name__}: {str(exc)[:140]}", flush=True)
                    if "not found" in msg or "404" in msg:
                        idx = FREE_TIER_MODELS.index(active_model) if active_model in FREE_TIER_MODELS else -1
                        if idx >= 0 and idx + 1 < len(FREE_TIER_MODELS):
                            active_model = FREE_TIER_MODELS[idx + 1]
                            continue
                    if "429" in msg or "resource_exhausted" in msg or "quota" in msg or "rate" in msg:
                        rate_limit_events += 1
                        if "per day" in msg or "daily" in msg or attempt == 3:
                            quota_exhausted = True
                            stop_reason = f"quota_exhausted_after_{calls_succeeded}_calls"
                            break
                        backoff = [8, 20, 40][min(attempt, 2)]
                        time.sleep(backoff)
                        continue
                    if attempt < 2:
                        time.sleep(3)
                        continue
                    stop_reason = f"error_on_{pid}: {type(exc).__name__}"
                    break

            if quota_exhausted:
                break
            if not parsed:
                continue

            by_id = {str(x.get("id", "")).strip(): x for x in parsed if isinstance(x, dict)}
            written_here = 0
            for r in remaining:
                lab = by_id.get(r["item_id"])
                if not lab:
                    continue
                try:
                    belong = int(lab.get("belong", 0))
                except Exception:
                    belong = 0
                belong = max(0, min(3, belong))
                if r.get("features", {}).get("freshness_bucket", 1) == 0 and belong >= 2:
                    belong = 0
                reason = str(lab.get("reason", "REJECT_FILLER")).strip().upper()
                if reason not in ALLOWED_REASONS:
                    reason = "BEAT" if belong >= 2 else "REJECT_FILLER"
                beat = str(lab.get("beat", r["section_slug"])).strip()[:48]
                rec = {
                    "persona_id": pid,
                    "split": r["split"],
                    "item_id": r["item_id"],
                    "belong": belong,
                    "beat": beat,
                    "reason": reason,
                    "model": active_model,
                }
                out_f.write(json.dumps(rec) + "\n")
                written_here += 1
            out_f.flush()
            if written_here > 0:
                calls_succeeded += 1
            print(f"[{pid}] labeled={written_here}/{len(remaining)} total_calls={calls_succeeded} elapsed={time.time()-t0:.1f}s", flush=True)

            if args.pace > 0:
                time.sleep(args.pace)

    # Aggregate final counts
    final_labels = load_existing_labels()
    train_labeled = sum(len(final_labels[pid]) for pid in train_ids)
    holdout_labeled = sum(len(final_labels[pid]) for pid in holdout_ids)
    meta = {
        "version": "v1",
        "model": active_model,
        "hard_spend_cap_usd": 0.0,
        "actual_cost_usd": 0.0,
        "free_tier_only": True,
        "calls_attempted": calls_attempted,
        "calls_succeeded": calls_succeeded,
        "rate_limit_events": rate_limit_events,
        "quota_exhausted": quota_exhausted,
        "stop_reason": stop_reason,
        "holdout_personas_labeled": sum(1 for pid in holdout_ids if len(final_labels[pid]) > 0),
        "train_personas_labeled": sum(1 for pid in train_ids if len(final_labels[pid]) > 0),
        "holdout_pairs_labeled": holdout_labeled,
        "train_pairs_labeled": train_labeled,
        "total_pairs_labeled": train_labeled + holdout_labeled,
        "elapsed_sec": round(time.time() - started, 1),
    }
    META_PATH.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(json.dumps(meta, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
