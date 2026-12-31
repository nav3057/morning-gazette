"""
Step 2 Offline Retrieval Analysis & Prototype Evaluation ($0 spend, offline only).
1. Computes per-pole beat-coverage & relevant rate (`belong >= 2`) from holdout labels
   (worst poles first: local_news, roots, economics_macro, etc.).
2. Evaluates per-beat targeted retrieval + local-outlet matching + stale/exclusion pre-filter
   against the 18.5% holdout relevant-candidate baseline on the frozen pool snapshot.
"""
from __future__ import annotations

import json
import re
from collections import defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
CANDIDATES_PATH = ROOT / "logs/ranker/candidates_v1.jsonl"
LABELS_PATH = ROOT / "logs/ranker/labels_v1.jsonl"
OUT_PATH = ROOT / "logs/ranker/eval_retrieval_step2.json"

STOPWORDS = {
    "the", "and", "for", "with", "from", "into", "over", "under", "about", "after",
    "that", "this", "have", "has", "are", "was", "were", "its", "new", "more", "than",
    "work", "live", "follow", "focus", "focused", "based", "originally", "tracking",
    "local", "news", "global", "world", "policy", "general", "daily",
}

LOCAL_OUTLET_TERMS = {
    "pittsburgh": ["pittsburgh", "allegheny", "pennsylvania", "post-gazette", "wesa"],
    "nashville": ["nashville", "tennessee", "tennessean", "wpln"],
    "kansas city": ["kansas city", "missouri", "kcur"],
    "denver": ["denver", "colorado", "colorado sun"],
    "minneapolis": ["minneapolis", "minnesota", "twin cities", "star tribune"],
    "seattle": ["seattle", "puget sound", "washington", "geekwire"],
    "atlanta": ["atlanta", "georgia", "ajc"],
    "san jose": ["san jose", "silicon valley", "santa clara", "bay area", "california"],
    "new york": ["new york", "nyc", "manhattan", "brooklyn"],
    "boston": ["boston", "massachusetts", "cambridge"],
    "chicago": ["chicago", "illinois", "cook county"],
    "austin": ["austin", "texas", "travis county"],
    "london": ["london", "uk", "britain", "british", "westminster", "ftse"],
    "edinburgh": ["edinburgh", "scotland", "scottish", "uk"],
    "montreal": ["montreal", "montréal", "quebec", "canada", "canadian"],
    "sydney": ["sydney", "australia", "australian", "nsw"],
    "wellington": ["wellington", "new zealand", "nz"],
    "singapore": ["singapore", "mas"],
    "mumbai": ["mumbai", "india", "indian", "rbi", "maharashtra"],
    "bengaluru": ["bengaluru", "bangalore", "india", "karnataka"],
    "dubai": ["dubai", "uae", "emirates", "abu dhabi"],
    "zurich": ["zurich", "switzerland", "swiss", "snb"],
}


def norm_city(c: str) -> str:
    return (c or "").split(",")[0].strip().lower()


def toks(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]{3,}", (text or "").lower()) if w not in STOPWORDS}


def matches_per_beat_query(row: dict[str, Any]) -> bool:
    """Offline simulation of per-beat targeted retrieval filter + freshness gate + local-outlet match."""
    # Pre-filter stale >120h (same as live RSS freshness window)
    if float(row["features"].get("freshness_bucket", 0)) == 0:
        return False
    # Reject obvious evergreen fluff
    if float(row["features"].get("is_evergreen", 0)) > 0:
        return False

    hay = f"{row['title']} {row['snippet']} {row['source']}".lower()
    story_toks = toks(hay)

    # 1. Local city / metro / local-outlet match
    city_key = norm_city(row.get("persona_city", ""))
    if row["section_slug"] == "local_news":
        metro_terms = LOCAL_OUTLET_TERMS.get(city_key, [city_key] if len(city_key) >= 3 else [])
        return any(t in hay for t in metro_terms if len(t) >= 3)

    # 2. Direct entity / place / corridor match from features
    f = row["features"]
    if f.get("entity_match", 0) > 0 or f.get("place_live_match", 0) > 0 or f.get("place_roots_match", 0) > 0:
        return True

    # 3. Targeted per-beat query lexical overlap with profession + field_focus + interests
    focus_toks = toks(f"{row.get('persona_profession', '')} {row.get('persona_field_focus', '')}")
    interest_toks = toks(" ".join(row.get("persona_interests") or []))
    if len(story_toks & focus_toks) >= 1 or len(story_toks & interest_toks) >= 1:
        return True

    return False


def main() -> int:
    labels: dict[tuple[str, str], dict[str, Any]] = {}
    with LABELS_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            if line.strip():
                rec = json.loads(line)
                labels[(rec["persona_id"], rec["item_id"])] = rec

    holdout_rows: list[dict[str, Any]] = []
    with CANDIDATES_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            r = json.loads(line)
            if r["split"] != "holdout":
                continue
            lab = labels.get((r["persona_id"], r["item_id"]))
            if not lab:
                continue
            r["belong"] = int(lab["belong"])
            r["teacher_reason"] = lab["reason"]
            holdout_rows.append(r)

    # 1. Per-pole beat-coverage analysis (worst poles first)
    by_pole: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in holdout_rows:
        by_pole[r["section_slug"]].append(r)

    pole_stats = []
    for slug, rows in by_pole.items():
        n = len(rows)
        rel = sum(1 for r in rows if r["belong"] >= 2)
        stale_n = sum(1 for r in rows if float(r["features"].get("freshness_bucket", 0)) == 0)
        pole_stats.append(
            {
                "pole": slug,
                "fetched": n,
                "relevant": rel,
                "relevant_rate_pct": round(rel / max(1, n) * 100.0, 1),
                "stale_pct": round(stale_n / max(1, n) * 100.0, 1),
            }
        )
    pole_stats.sort(key=lambda x: (x["relevant_rate_pct"], -x["fetched"]))

    # 2. Evaluate offline per-beat retrieval prototype filter vs 18.5% holdout baseline
    base_total = len(holdout_rows)
    base_rel = sum(1 for r in holdout_rows if r["belong"] >= 2)
    base_rate = round(base_rel / max(1, base_total) * 100.0, 1)

    proto_kept = [r for r in holdout_rows if matches_per_beat_query(r)]
    proto_total = len(proto_kept)
    proto_rel = sum(1 for r in proto_kept if r["belong"] >= 2)
    proto_rate = round(proto_rel / max(1, proto_total) * 100.0, 1)
    recall_retained = round(proto_rel / max(1, base_rel) * 100.0, 1)

    # Per-pole after prototype
    proto_by_pole: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in proto_kept:
        proto_by_pole[r["section_slug"]].append(r)
    proto_pole_stats = []
    for ps in pole_stats:
        slug = ps["pole"]
        pr = proto_by_pole.get(slug, [])
        pn = len(pr)
        prel = sum(1 for r in pr if r["belong"] >= 2)
        proto_pole_stats.append(
            {
                "pole": slug,
                "before_fetched": ps["fetched"],
                "before_rel_rate_pct": ps["relevant_rate_pct"],
                "after_kept": pn,
                "after_relevant": prel,
                "after_rel_rate_pct": round(prel / max(1, pn) * 100.0, 1) if pn > 0 else 0.0,
            }
        )

    out = {
        "holdout_baseline": {
            "total_candidates": base_total,
            "relevant_candidates": base_rel,
            "relevant_rate_pct": base_rate,
        },
        "retrieval_prototype_offline": {
            "kept_candidates": proto_total,
            "relevant_candidates": proto_rel,
            "relevant_rate_pct": proto_rate,
            "lift_pts": round(proto_rate - base_rate, 1),
            "relevant_recall_retained_pct": recall_retained,
        },
        "worst_poles_first": pole_stats[:10],
        "pole_before_after": proto_pole_stats[:10],
    }
    OUT_PATH.write_text(json.dumps(out, indent=2), encoding="utf-8")
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
