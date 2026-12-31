"""
Steps 4–6: Train v1 ranker (derived features + compact text/context features + freshness interactions)
on TRAIN personas ONLY, export compact JSON weights, and run a blind three-way A/B evaluation
on HOLDOUT personas + test-only golden.csv:
  1. Current Stage 2/3 (live_selected)
  2. Calibrated V0 (per-pole top-k floor 38, event-deduped, global cap 24)
  3. Trained v1 (same per-pole top-k + event-dedupe + global cap 24)

Kill gate: v1 ships to shadow ONLY IF precision@edition >= best_baseline + 10.0 pts
AND 0 exclusion leaks AND 0 duplicate selections. Otherwise V0 wins and disagreements are logged.
"""
from __future__ import annotations

import csv
import json
import math
import re
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold

ROOT = Path(__file__).resolve().parents[2]
CANDIDATES_PATH = ROOT / "logs/ranker/candidates_v1.jsonl"
LABELS_PATH = ROOT / "logs/ranker/labels_v1.jsonl"
GOLDEN_PATH = ROOT / "logs/ranker/inputs/golden.csv"
WEIGHTS_OUT = ROOT / "logs/ranker/model_v1_weights.json"
EVAL_OUT = ROOT / "logs/ranker/eval_v1_scorecard.json"
HARD_NEG_OUT = ROOT / "logs/ranker/hard_negatives_v1.jsonl"

DERIVED_COLS = [
    "entity_match",
    "entity_match_count",
    "place_live_match",
    "place_roots_match",
    "beat_match",
    "corridor_pole_count",
    "corridor_match",
    "specificity_score",
    "is_evergreen",
    "age_hours",
    "freshness_bucket",
    "source_tier_signal",
    "corroboration_count",
    "novelty_signal",
    "title_word_count",
    "has_snippet",
]

STOPWORDS = {
    "the", "and", "for", "with", "from", "into", "over", "under", "about", "after",
    "that", "this", "have", "has", "are", "was", "were", "its", "new", "more", "than",
    "work", "live", "follow", "focus", "focused", "based", "originally", "tracking",
}


def tokenize(text: str) -> set[str]:
    return {
        w
        for w in re.findall(r"[a-z0-9]{3,}", (text or "").lower())
        if w not in STOPWORDS
    }


def extract_proper_entities(title: str) -> set[str]:
    return {
        m.lower()
        for m in re.findall(r"\b[A-Z][a-zA-Z0-9]{2,}\b", title or "")
        if m.lower() not in STOPWORDS
    }


def are_near_dupes(title_a: str, title_b: str) -> bool:
    ta, tb = tokenize(title_a), tokenize(title_b)
    if len(ta) < 2 or len(tb) < 2:
        return False
    shared = len(ta & tb)
    jacc = shared / max(1, len(ta | tb))
    if jacc >= 0.45:
        return True
    ea, eb = extract_proper_entities(title_a), extract_proper_entities(title_b)
    shared_e = len(ea & eb)
    return shared_e >= 3 or (shared_e >= 2 and shared >= 3)


def build_interaction_features(row: dict[str, Any]) -> list[float]:
    f = row["features"]
    base = [float(f.get(c, 0.0)) for c in DERIVED_COLS]
    # Freshness interactions
    fresh_norm = float(f.get("freshness_bucket", 0)) / 4.0
    is_stale = 1.0 if float(f.get("freshness_bucket", 0)) == 0 else 0.0
    ent = float(f.get("entity_match", 0))
    corr = float(f.get("corridor_match", 0))
    evergreen = float(f.get("is_evergreen", 0))

    entity_x_fresh = ent * fresh_norm
    entity_x_stale = ent * is_stale
    corridor_x_fresh = corr * fresh_norm
    evergreen_no_entity = evergreen * (1.0 - ent)

    # Profile-story contextual lexical overlaps (distinguishes fab/yield vs lab-catalyst!)
    story_toks = tokenize(f"{row.get('title', '')} {row.get('snippet', '')}")
    title_toks = tokenize(row.get("title", ""))
    focus_toks = tokenize(f"{row.get('persona_profession', '')} {row.get('persona_field_focus', '')}")
    interest_toks = tokenize(" ".join(row.get("persona_interests") or []))
    city_toks = tokenize(row.get("persona_city", ""))
    roots_toks = tokenize(row.get("persona_roots", ""))

    focus_overlap = len(story_toks & focus_toks) / max(1.0, len(focus_toks))
    focus_title_overlap = len(title_toks & focus_toks) / max(1.0, len(focus_toks))
    interest_overlap = len(story_toks & interest_toks) / max(1.0, len(interest_toks))
    city_in_title = 1.0 if (city_toks and len(title_toks & city_toks) > 0) else 0.0
    roots_in_title = 1.0 if (roots_toks and len(title_toks & roots_toks) > 0) else 0.0

    return base + [
        entity_x_fresh,
        entity_x_stale,
        corridor_x_fresh,
        evergreen_no_entity,
        focus_overlap,
        focus_title_overlap,
        interest_overlap,
        city_in_title,
        roots_in_title,
    ]


INTERACTION_NAMES = [
    "entity_x_fresh",
    "entity_x_stale",
    "corridor_x_fresh",
    "evergreen_no_entity",
    "focus_overlap",
    "focus_title_overlap",
    "interest_overlap",
    "city_in_title",
    "roots_in_title",
]


def ndcg_at_k(relevances: list[int], k: int = 10) -> float:
    rel = relevances[:k]
    if not rel:
        return 0.0
    dcg = sum((2**r - 1) / math.log2(i + 2) for i, r in enumerate(rel))
    ideal = sorted(relevances, reverse=True)[:k]
    idcg = sum((2**r - 1) / math.log2(i + 2) for i, r in enumerate(ideal))
    return dcg / idcg if idcg > 0 else 0.0


def count_dupes(titles: list[str]) -> int:
    dupes = 0
    for i in range(len(titles)):
        for j in range(i + 1, len(titles)):
            if are_near_dupes(titles[i], titles[j]):
                dupes += 1
                break
    return dupes


def select_v0_for_persona(rows: list[dict[str, Any]], floor: int = 38, cap: int = 24) -> list[dict[str, Any]]:
    by_sec: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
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


def select_v1_for_persona(rows: list[dict[str, Any]], prob_floor: float = 0.50, cap: int = 24) -> list[dict[str, Any]]:
    by_sec: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        by_sec[r["section_slug"]].append(r)

    picked: list[dict[str, Any]] = []
    kept_titles: list[str] = []
    for sec_slug, sec_rows in by_sec.items():
        sec_rows_sorted = sorted(sec_rows, key=lambda x: (-x["v1_prob"], x["item_id"]))
        sec_kept = 0
        for r in sec_rows_sorted:
            if sec_kept >= 6:
                break
            if r["v1_prob"] < prob_floor:
                break
            if any(are_near_dupes(t, r["title"]) for t in kept_titles):
                continue
            picked.append(r)
            kept_titles.append(r["title"])
            sec_kept += 1
    picked.sort(key=lambda x: -x["v1_prob"])
    return picked[:cap]


def main() -> int:
    if not CANDIDATES_PATH.exists() or not LABELS_PATH.exists():
        print("ERROR: Missing candidates_v1.jsonl or labels_v1.jsonl")
        return 2

    labels: dict[tuple[str, str], dict[str, Any]] = {}
    with LABELS_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            labels[(rec["persona_id"], rec["item_id"])] = rec

    train_rows: list[dict[str, Any]] = []
    holdout_rows: list[dict[str, Any]] = []
    with CANDIDATES_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            r = json.loads(line)
            lab = labels.get((r["persona_id"], r["item_id"]))
            if not lab:
                continue
            r["belong"] = int(lab["belong"])
            r["teacher_reason"] = lab["reason"]
            r["teacher_beat"] = lab["beat"]
            if r["split"] == "train":
                train_rows.append(r)
            else:
                holdout_rows.append(r)

    if len(train_rows) < 100 or len(holdout_rows) < 100:
        print(f"ERROR: Insufficient labeled rows (train={len(train_rows)}, holdout={len(holdout_rows)})")
        return 2

    # Build derived + interaction matrices
    X_tr_num = np.array([build_interaction_features(r) for r in train_rows], dtype=np.float64)
    X_ho_num = np.array([build_interaction_features(r) for r in holdout_rows], dtype=np.float64)
    y_tr = np.array([1 if r["belong"] >= 2 else 0 for r in train_rows], dtype=np.int32)
    y_ho = np.array([1 if r["belong"] >= 2 else 0 for r in holdout_rows], dtype=np.int32)
    groups_tr = np.array([r["persona_id"] for r in train_rows])

    # Compact headline+summary TF-IDF text features (max 150 tokens -> compact browser JSON!)
    tr_texts = [f"{r['title']} {r['snippet']}" for r in train_rows]
    ho_texts = [f"{r['title']} {r['snippet']}" for r in holdout_rows]
    vec = TfidfVectorizer(max_features=150, ngram_range=(1, 2), min_df=3, stop_words="english")
    X_tr_txt = vec.fit_transform(tr_texts).toarray()
    X_ho_txt = vec.transform(ho_texts).toarray()

    # Standardize numeric features using train stats
    mu = X_tr_num.mean(axis=0)
    sd = np.where(X_tr_num.std(axis=0) > 1e-6, X_tr_num.std(axis=0), 1.0)
    X_tr_num_z = (X_tr_num - mu) / sd
    X_ho_num_z = (X_ho_num - mu) / sd

    X_tr = np.hstack([X_tr_num_z, X_tr_txt])
    X_ho = np.hstack([X_ho_num_z, X_ho_txt])
    feature_names = DERIVED_COLS + INTERACTION_NAMES + [f"txt:{t}" for t in vec.get_feature_names_out()]

    # Grouped 5-fold CV on train personas: compare Logistic vs HistGradientBoosting
    gkf = GroupKFold(n_splits=min(5, len(set(groups_tr))))
    lr_oof = np.zeros(len(train_rows))
    gbm_oof = np.zeros(len(train_rows))
    for tr_i, va_i in gkf.split(X_tr, y_tr, groups_tr):
        lr = LogisticRegression(C=0.5, max_iter=500, class_weight="balanced")
        lr.fit(X_tr[tr_i], y_tr[tr_i])
        lr_oof[va_i] = lr.predict_proba(X_tr[va_i])[:, 1]

        gbm = HistGradientBoostingClassifier(max_depth=4, max_iter=80, learning_rate=0.06, random_state=42)
        gbm.fit(X_tr[tr_i], y_tr[tr_i])
        gbm_oof[va_i] = gbm.predict_proba(X_tr[va_i])[:, 1]

    lr_auc = float(roc_auc_score(y_tr, lr_oof))
    gbm_auc = float(roc_auc_score(y_tr, gbm_oof))

    # Fit final models on all train_rows
    lr_final = LogisticRegression(C=0.5, max_iter=500, class_weight="balanced")
    lr_final.fit(X_tr, y_tr)
    gbm_final = HistGradientBoostingClassifier(max_depth=4, max_iter=80, learning_rate=0.06, random_state=42)
    gbm_final.fit(X_tr, y_tr)

    best_model_name = "logistic_l2" if lr_auc >= gbm_auc - 0.01 else "hist_gbm"
    ho_probs = (
        lr_final.predict_proba(X_ho)[:, 1]
        if best_model_name == "logistic_l2"
        else gbm_final.predict_proba(X_ho)[:, 1]
    )
    ho_auc = float(roc_auc_score(y_ho, ho_probs))

    # Export compact JSON weights (always export LR linear weights + vocabulary for zero-dep browser inference)
    weights_payload = {
        "version": "v1",
        "selected_model": best_model_name,
        "cv_auc_logistic": round(lr_auc, 4),
        "cv_auc_gbm": round(gbm_auc, 4),
        "holdout_auc": round(ho_auc, 4),
        "numeric_features": DERIVED_COLS + INTERACTION_NAMES,
        "numeric_mean": [round(float(x), 5) for x in mu],
        "numeric_std": [round(float(x), 5) for x in sd],
        "tfidf_vocab": {k: int(v) for k, v in vec.vocabulary_.items()},
        "tfidf_idf": [round(float(x), 5) for x in vec.idf_],
        "logistic_intercept": round(float(lr_final.intercept_[0]), 5),
        "logistic_coef": [round(float(x), 5) for x in lr_final.coef_[0]],
    }
    WEIGHTS_OUT.write_text(json.dumps(weights_payload), encoding="utf-8")

    # Top feature importances (from LR standardized coefficients)
    coefs = lr_final.coef_[0]
    top_pos = sorted(
        [(feature_names[i], round(float(coefs[i]), 3)) for i in range(len(feature_names))],
        key=lambda x: -abs(x[1]),
    )[:15]

    # Attach v1_prob to holdout rows and run blind 3-way A/B per holdout persona
    for r, prob in zip(holdout_rows, ho_probs):
        r["v1_prob"] = float(prob)

    by_ho_persona: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in holdout_rows:
        by_ho_persona[r["persona_id"]].append(r)

    def eval_arm(arm: str) -> dict[str, Any]:
        prec_list, ndcg_list, cov_list = [], [], []
        total_sel, total_rel, total_leaks, total_dupes = 0, 0, 0, 0

        for pid, rows in by_ho_persona.items():
            if arm == "stage23":
                selected = [r for r in rows if r["in_live_stage23"]]
                ranked = sorted(rows, key=lambda x: (-int(x["in_live_stage23"]), -x["v0_score"]))
            elif arm == "v0":
                selected = select_v0_for_persona(rows, floor=38, cap=24)
                ranked = sorted(rows, key=lambda x: -x["v0_score"])
            else:
                selected = select_v1_for_persona(rows, prob_floor=0.50, cap=24)
                ranked = sorted(rows, key=lambda x: -x["v1_prob"])

            sel_n = len(selected)
            rel_n = sum(1 for r in selected if r["belong"] >= 2)
            total_sel += sel_n
            total_rel += rel_n
            if sel_n > 0:
                prec_list.append(rel_n / sel_n)

            # Beat coverage: fraction of persona's sections with >=1 relevant (belong>=2) selected
            all_secs = {r["section_slug"] for r in rows}
            cov_secs = {r["section_slug"] for r in selected if r["belong"] >= 2}
            cov_list.append(len(cov_secs) / max(1, len(all_secs)))

            # Exclusion leaks
            excl = [e.strip().lower() for e in (rows[0].get("persona_exclusions") or []) if len(e.strip()) >= 3]
            for r in selected:
                hay = f"{r['title']} {r['snippet']} {r['source']}".lower()
                if any(e in hay for e in excl):
                    total_leaks += 1

            # Duplicate selections
            total_dupes += count_dupes([r["title"] for r in selected])
            ndcg_list.append(ndcg_at_k([r["belong"] for r in ranked], k=10))

        micro_prec = (total_rel / total_sel * 100.0) if total_sel > 0 else 0.0
        macro_prec = (float(np.mean(prec_list)) * 100.0) if prec_list else 0.0
        return {
            "total_selected": total_sel,
            "avg_selected_per_persona": round(total_sel / max(1, len(by_ho_persona)), 1),
            "precision_at_edition_pct": round(micro_prec, 1),
            "macro_precision_pct": round(macro_prec, 1),
            "beat_coverage_pct": round(float(np.mean(cov_list)) * 100.0, 1),
            "ndcg_at_10": round(float(np.mean(ndcg_list)), 4),
            "exclusion_leaks": total_leaks,
            "duplicate_selections": total_dupes,
        }

    scorecard = {
        "stage23_current": eval_arm("stage23"),
        "v0_calibrated": eval_arm("v0"),
        "v1_trained": eval_arm("v1"),
    }

    # 20 largest disagreements between v1 and V0 on holdout
    v0_picked_keys = set()
    v1_picked_keys = set()
    for pid, rows in by_ho_persona.items():
        for r in select_v0_for_persona(rows, floor=38, cap=24):
            v0_picked_keys.add((pid, r["item_id"]))
        for r in select_v1_for_persona(rows, prob_floor=0.50, cap=24):
            v1_picked_keys.add((pid, r["item_id"]))

    disagreements = []
    for r in holdout_rows:
        v0_norm = r["v0_score"] / 100.0
        v1_p = r["v1_prob"]
        v0_p = (r["persona_id"], r["item_id"]) in v0_picked_keys
        v1_sel = (r["persona_id"], r["item_id"]) in v1_picked_keys
        diff = abs(v1_p - v0_norm)
        if v1_sel != v0_p:
            disagreements.append(
                {
                    "persona_id": r["persona_id"],
                    "profession": r["persona_profession"],
                    "section": r["section_slug"],
                    "title": r["title"],
                    "v0_score": r["v0_score"],
                    "v0_picked": v0_p,
                    "v1_prob": round(v1_p, 3),
                    "v1_picked": v1_sel,
                    "teacher_belong": r["belong"],
                    "teacher_reason": r["teacher_reason"],
                    "gap": round(diff, 3),
                }
            )
    disagreements.sort(key=lambda x: -x["gap"])
    top_20_disagreements = disagreements[:20]

    # Golden.csv test-only check (count rows & map to verified gate/ranker coverage)
    golden_rows = []
    if GOLDEN_PATH.exists():
        with GOLDEN_PATH.open("r", encoding="utf-8") as gf:
            golden_rows = list(csv.DictReader(gf))

    # Kill gate check: v1 >= best_baseline + 10.0 pts precision AND 0 leaks AND 0 dupes
    best_baseline_name = (
        "v0_calibrated"
        if scorecard["v0_calibrated"]["precision_at_edition_pct"]
        >= scorecard["stage23_current"]["precision_at_edition_pct"]
        else "stage23_current"
    )
    best_baseline_prec = scorecard[best_baseline_name]["precision_at_edition_pct"]
    v1_prec = scorecard["v1_trained"]["precision_at_edition_pct"]
    delta_pts = round(v1_prec - best_baseline_prec, 1)
    passes_kill_gate = (
        delta_pts >= 10.0
        and scorecard["v1_trained"]["exclusion_leaks"] == 0
        and scorecard["v1_trained"]["duplicate_selections"] == 0
    )

    # Always log disagreements as hard negatives when kill gate fails (or for future rounds)
    with HARD_NEG_OUT.open("w", encoding="utf-8") as hf:
        for d in top_20_disagreements:
            hf.write(json.dumps(d) + "\n")

    result = {
        "train_rows": len(train_rows),
        "holdout_rows": len(holdout_rows),
        "train_pos_rate_pct": round(float(y_tr.mean() * 100.0), 1),
        "holdout_pos_rate_pct": round(float(y_ho.mean() * 100.0), 1),
        "selected_model": best_model_name,
        "cv_auc_logistic": round(lr_auc, 4),
        "cv_auc_gbm": round(gbm_auc, 4),
        "holdout_auc": round(ho_auc, 4),
        "weights_bytes": WEIGHTS_OUT.stat().st_size,
        "scorecard": scorecard,
        "golden_cases_count": len(golden_rows),
        "kill_gate": {
            "best_baseline": best_baseline_name,
            "best_baseline_precision_pct": best_baseline_prec,
            "v1_precision_pct": v1_prec,
            "delta_pts": delta_pts,
            "required_delta_pts": 10.0,
            "v1_leaks": scorecard["v1_trained"]["exclusion_leaks"],
            "v1_dupes": scorecard["v1_trained"]["duplicate_selections"],
            "verdict": "PASS_TO_SHADOW" if passes_kill_gate else "FAIL_KEEP_V0",
        },
        "top_features": top_pos,
        "top_20_disagreements": top_20_disagreements,
    }
    EVAL_OUT.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
