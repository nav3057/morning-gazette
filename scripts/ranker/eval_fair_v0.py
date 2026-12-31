"""
Step 1 (Fair V0 Baseline — NO retraining):
Evaluates saved v1 weights (`logs/ranker/model_v1_weights.json`) vs Current Stage 2/3
vs Fair V0 (calibrated per-pole floor 38 + stale hard-reject `freshness_bucket == 0`
+ event-cluster dedupe + global cap 24) on the exact same 30 holdout personas (1,500 pairs).
"""
from __future__ import annotations

import json
import math
import re
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np

from train_and_eval import (
    are_near_dupes,
    build_interaction_features,
    count_dupes,
    ndcg_at_k,
    select_v1_for_persona,
)

ROOT = Path(__file__).resolve().parents[2]
CANDIDATES_PATH = ROOT / "logs/ranker/candidates_v1.jsonl"
LABELS_PATH = ROOT / "logs/ranker/labels_v1.jsonl"
WEIGHTS_PATH = ROOT / "logs/ranker/model_v1_weights.json"
OUT_PATH = ROOT / "logs/ranker/eval_fair_v0_scorecard.json"


def score_saved_v1(rows: list[dict[str, Any]], w: dict[str, Any]) -> np.ndarray:
    X_num = np.array([build_interaction_features(r) for r in rows], dtype=np.float64)
    mu = np.array(w["numeric_mean"], dtype=np.float64)
    sd = np.array(w["numeric_std"], dtype=np.float64)
    X_num_z = (X_num - mu) / sd

    vocab: dict[str, int] = w["tfidf_vocab"]
    idf = np.array(w["tfidf_idf"], dtype=np.float64)
    X_txt = np.zeros((len(rows), len(idf)), dtype=np.float64)
    tok_re = re.compile(r"(?u)\b\w\w+\b")

    for i, r in enumerate(rows):
        text = f"{r['title']} {r['snippet']}".lower()
        toks = tok_re.findall(text)
        # Unigrams + bigrams
        terms = list(toks) + [f"{toks[j]} {toks[j+1]}" for j in range(len(toks) - 1)]
        counts: dict[int, int] = {}
        for t in terms:
            idx = vocab.get(t)
            if idx is not None:
                counts[idx] = counts.get(idx, 0) + 1
        if counts:
            vec = np.zeros(len(idf), dtype=np.float64)
            for idx, c in counts.items():
                vec[idx] = float(c) * idf[idx]
            norm = float(np.linalg.norm(vec))
            if norm > 0:
                X_txt[i] = vec / norm

    X = np.hstack([X_num_z, X_txt])
    coef = np.array(w["logistic_coef"], dtype=np.float64)
    intercept = float(w["logistic_intercept"])
    logits = X @ coef + intercept
    return 1.0 / (1.0 + np.exp(-np.clip(logits, -30.0, 30.0)))


def select_fair_v0_for_persona(rows: list[dict[str, Any]], floor: int = 38, cap: int = 24) -> list[dict[str, Any]]:
    by_sec: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        # Hard stale reject: freshness_bucket == 0 -> score 0, never selected
        if float(r["features"].get("freshness_bucket", 0)) == 0:
            continue
        by_sec[r["section_slug"]].append(r)

    picked: list[dict[str, Any]] = []
    kept_titles: list[str] = []
    for sec_slug, sec_rows in by_sec.items():
        sec_rows_sorted = sorted(
            sec_rows,
            key=lambda x: (-x["v0_score"], x["features"].get("age_hours", 48), x["item_id"]),
        )
        sec_kept = 0
        for r in sec_rows_sorted:
            if sec_kept >= 6:
                break
            if r["v0_score"] < floor:
                break
            if any(are_near_dupes(t, r["title"]) for t in kept_titles):
                continue
            picked.append(r)
            kept_titles.append(r["title"])
            sec_kept += 1
    picked.sort(key=lambda x: -x["v0_score"])
    return picked[:cap]


def main() -> int:
    weights = json.loads(WEIGHTS_PATH.read_text(encoding="utf-8"))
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
            r["fair_v0_score"] = 0 if float(r["features"].get("freshness_bucket", 0)) == 0 else r["v0_score"]
            holdout_rows.append(r)

    v1_probs = score_saved_v1(holdout_rows, weights)
    for r, p in zip(holdout_rows, v1_probs):
        r["v1_prob"] = float(p)

    by_ho: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in holdout_rows:
        by_ho[r["persona_id"]].append(r)

    def eval_arm(arm: str) -> dict[str, Any]:
        prec_list, ndcg_list, cov_list = [], [], []
        total_sel, total_rel, total_leaks, total_dupes = 0, 0, 0, 0
        for pid, rows in by_ho.items():
            if arm == "stage23":
                selected = [r for r in rows if r["in_live_stage23"]]
                ranked = sorted(rows, key=lambda x: (-int(x["in_live_stage23"]), -x["fair_v0_score"]))
            elif arm == "fair_v0":
                selected = select_fair_v0_for_persona(rows, floor=38, cap=24)
                ranked = sorted(rows, key=lambda x: -x["fair_v0_score"])
            else:
                selected = select_v1_for_persona(rows, prob_floor=0.50, cap=24)
                ranked = sorted(rows, key=lambda x: -x["v1_prob"])

            sel_n = len(selected)
            rel_n = sum(1 for r in selected if r["belong"] >= 2)
            total_sel += sel_n
            total_rel += rel_n
            if sel_n > 0:
                prec_list.append(rel_n / sel_n)
            all_secs = {r["section_slug"] for r in rows}
            cov_secs = {r["section_slug"] for r in selected if r["belong"] >= 2}
            cov_list.append(len(cov_secs) / max(1, len(all_secs)))

            excl = [e.strip().lower() for e in (rows[0].get("persona_exclusions") or []) if len(e.strip()) >= 3]
            for r in selected:
                hay = f"{r['title']} {r['snippet']} {r['source']}".lower()
                if any(e in hay for e in excl):
                    total_leaks += 1
            total_dupes += count_dupes([r["title"] for r in selected])
            ndcg_list.append(ndcg_at_k([r["belong"] for r in ranked], k=10))

        micro_prec = (total_rel / total_sel * 100.0) if total_sel > 0 else 0.0
        macro_prec = (float(np.mean(prec_list)) * 100.0) if prec_list else 0.0
        return {
            "total_selected": total_sel,
            "avg_selected_per_persona": round(total_sel / max(1, len(by_ho)), 1),
            "precision_at_edition_pct": round(micro_prec, 1),
            "macro_precision_pct": round(macro_prec, 1),
            "beat_coverage_pct": round(float(np.mean(cov_list)) * 100.0, 1),
            "ndcg_at_10": round(float(np.mean(ndcg_list)), 4),
            "exclusion_leaks": total_leaks,
            "duplicate_selections": total_dupes,
        }

    scorecard = {
        "stage23_current": eval_arm("stage23"),
        "fair_v0_stale_rejected": eval_arm("fair_v0"),
        "v1_saved_no_retrain": eval_arm("v1"),
    }
    best_base_name = (
        "fair_v0_stale_rejected"
        if scorecard["fair_v0_stale_rejected"]["precision_at_edition_pct"]
        >= scorecard["stage23_current"]["precision_at_edition_pct"]
        else "stage23_current"
    )
    best_base_prec = scorecard[best_base_name]["precision_at_edition_pct"]
    v1_prec = scorecard["v1_saved_no_retrain"]["precision_at_edition_pct"]
    out = {
        "holdout_rows": len(holdout_rows),
        "retrained": False,
        "scorecard": scorecard,
        "v1_vs_best_baseline": {
            "best_baseline": best_base_name,
            "best_baseline_precision_pct": best_base_prec,
            "v1_precision_pct": v1_prec,
            "delta_pts": round(v1_prec - best_base_prec, 1),
            "v1_vs_fair_v0_delta_pts": round(
                v1_prec - scorecard["fair_v0_stale_rejected"]["precision_at_edition_pct"], 1
            ),
            "kill_gate_pass": (v1_prec - best_base_prec) >= 10.0,
        },
    }
    OUT_PATH.write_text(json.dumps(out, indent=2), encoding="utf-8")
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
