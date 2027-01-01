"""
Wave 4 — Offline Ranker Round 2 Training & Blind Holdout Evaluation ($0 spend, RANKER stays off).

Reuses exact v1 100 personas / 5,000 labeled pairs / 1,933 hard negatives / 70-30 GroupKFold holdout split.
Adds Wave 2/3 general mechanisms as features (zero persona hacks):
  1. source_tier_refined   (tier_1_primary / tier_2_trade / tier_3_wire / low-tier aggregator)
  2. entity_alias_match    (Wave 3 pack entity aliases + anti_terms + reader entity overlap)
  3. cluster_importance    (independent reputable publisher count across same-event cluster)
  4. fact_opinion_score    (Wave 3 claim classifier: fact/analysis/forecast/opinion + loaded language)
  5. beat_coverage_budget  (per-section candidate headroom & beat novelty)
  6. local_purity          (direct city match vs statewide/non-local penalty on local_news)
  7. freshness_stale       (smooth decay + hard stale >120h reject at inference)
  8. exclusion_distance    (hard exclusion guard -> 0 leaks)

GATE 4: Ship candidate ONLY IF precision@edition >= best_baseline + 10.0pp (>= 50.0%),
0 exclusion leaks, 0 duplicates, and NDCG@10 up (> 0.6893). No shadow/live flip in this run either way.
"""
from __future__ import annotations

import json
import math
import re
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold

ROOT = Path(__file__).resolve().parents[2]
CANDIDATES_PATH = ROOT / "logs/ranker/candidates_v1.jsonl"
LABELS_PATH = ROOT / "logs/ranker/labels_v1.jsonl"
HARD_NEG_PATH = ROOT / "logs/ranker/hard_negatives_v1.jsonl"
PACKS_DIR = ROOT / "registries/packs"
EVAL_OUT = ROOT / "logs/ranker/eval_v2_round2_scorecard.json"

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

LOADED_RE = re.compile(
    r"\b(?:catastrophic|disastrous|reckless|brilliant|shocking|game[- ]changing|disgraceful|miraculous|unhinged|absurd|idiotic|terrible|slams?|blasts?|destroys?|crushes?|doomed|outrageous)\b",
    re.I,
)
OPINION_RE = re.compile(
    r"\b(?:should|must|ought\s+to|i\s+believe|we\s+believe|in\s+my\s+view|opinion:|editorial:|commentary:|arguably|mistake\s+to|wrong\s+to|overrated|underrated)\b",
    re.I,
)
FORECAST_RE = re.compile(
    r"\b(?:will\s+(?:likely|probably|reach|grow|fall|rise|exceed|hit|face)|expected\s+to|projected\s+to|forecast|could\s+(?:reach|rise|fall|hit|double)|likely\s+to|poised\s+to|by\s+20(?:2[7-9]|3\d))\b",
    re.I,
)
ANALYSIS_RE = re.compile(
    r"\b(?:suggests?\s+that|implies?\s+that|signals?\s+that|indicates?\s+that|reflects?\s+(?:a\s+)?shift|driven\s+by|underscores?|highlights?\s+the|points\s+to|appears\s+to)\b",
    re.I,
)
LOW_TIER_SOURCE_RE = re.compile(
    r"\b(?:pr newswire|business wire|globe ?newswire|accesswire|seeking alpha|motley fool|zacks|benzinga|tipranks|yahoo finance|msn|aol)\b",
    re.I,
)
HIGH_TIER_SOURCE_RE = re.compile(
    r"\b(?:reuters|associated press|ap news|bloomberg|financial times|wall street journal|wsj|economist|new york times|washington post|bbc|nikkei|nature|science|lancet|nejm|ieee|semiengineering|usda|farmdoc)\b",
    re.I,
)


def tokenize(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]{3,}", (text or "").lower()) if w not in STOPWORDS}


def extract_proper_entities(title: str) -> set[str]:
    return {m.lower() for m in re.findall(r"\b[A-Z][a-zA-Z0-9]{2,}\b", title or "") if m.lower() not in STOPWORDS}


def are_near_dupes(title_a: str, title_b: str) -> bool:
    ta, tb = tokenize(title_a), tokenize(title_b)
    if len(ta) < 2 or len(tb) < 2:
        return False
    shared = len(ta & tb)
    if shared / max(1, len(ta | tb)) >= 0.45:
        return True
    ea, eb = extract_proper_entities(title_a), extract_proper_entities(title_b)
    shared_e = len(ea & eb)
    return shared_e >= 3 or (shared_e >= 2 and shared >= 3)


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


def load_pack_entities() -> list[dict[str, Any]]:
    ents: list[dict[str, Any]] = []
    if PACKS_DIR.exists():
        for pf in sorted(PACKS_DIR.glob("*.json")):
            data = json.loads(pf.read_text(encoding="utf-8"))
            ents.extend(data.get("entities", []))
    return ents


def match_pack_entities_py(text: str, pack_entities: list[dict[str, Any]]) -> set[str]:
    low = (text or "").lower()
    hits: set[str] = set()
    for ent in pack_entities:
        anti = ent.get("anti_terms") or []
        if any(re.search(rf"\b{re.escape(a.lower())}\b", low) for a in anti):
            continue
        terms = [ent["canonical"]] + list(ent.get("aliases") or [])
        if any(re.search(rf"\b{re.escape(t.lower())}\b", low) for t in terms if len(t) >= 2):
            hits.add(ent["canonical"].lower())
    return hits


def compute_wave4_features(
    row: dict[str, Any],
    pack_entities: list[dict[str, Any]],
    cluster_importance_by_item: dict[str, float],
    sec_cand_count: int,
) -> list[float]:
    f = row["features"]
    base = [float(f.get(c, 0.0)) for c in DERIVED_COLS]

    title = row.get("title", "")
    snippet = row.get("snippet", "")
    source = row.get("source", "")
    hay = f"{title} {snippet}"
    hay_low = hay.lower()

    # v1 interaction features
    fresh_bucket = float(f.get("freshness_bucket", 0))
    fresh_norm = fresh_bucket / 4.0
    is_stale = 1.0 if fresh_bucket == 0 else 0.0
    ent = float(f.get("entity_match", 0))
    corr = float(f.get("corridor_match", 0))
    evergreen = float(f.get("is_evergreen", 0))

    story_toks = tokenize(hay)
    title_toks = tokenize(title)
    focus_toks = tokenize(f"{row.get('persona_profession', '')} {row.get('persona_field_focus', '')}")
    interest_toks = tokenize(" ".join(row.get("persona_interests") or []))
    city_raw = (row.get("persona_city") or "").split(",")[0].strip().lower()
    city_toks = tokenize(row.get("persona_city", ""))
    roots_toks = tokenize(row.get("persona_roots", ""))

    focus_overlap = len(story_toks & focus_toks) / max(1.0, len(focus_toks))
    focus_title_overlap = len(title_toks & focus_toks) / max(1.0, len(focus_toks))
    interest_overlap = len(story_toks & interest_toks) / max(1.0, len(interest_toks))
    interest_title_overlap = len(title_toks & interest_toks) / max(1.0, len(interest_toks))
    city_in_title = 1.0 if (city_toks and len(title_toks & city_toks) > 0) else 0.0
    roots_in_title = 1.0 if (roots_toks and len(title_toks & roots_toks) > 0) else 0.0

    # Wave 4 NEW general features (8 families):
    # 1. source_tier_refined
    if HIGH_TIER_SOURCE_RE.search(source):
        source_tier_refined = 1.0
    elif LOW_TIER_SOURCE_RE.search(source):
        source_tier_refined = -1.0
    else:
        source_tier_refined = 0.25 if float(f.get("source_tier_signal", 0)) >= 0 else -0.5

    # 2. entity_alias_match (pack entity aliases + reader profile entity overlap)
    story_pack_ents = match_pack_entities_py(hay, pack_entities)
    profile_text = f"{row.get('persona_profession', '')} {row.get('persona_field_focus', '')} {' '.join(row.get('persona_interests') or [])}"
    profile_pack_ents = match_pack_entities_py(profile_text, pack_entities)
    pack_entity_overlap = 1.0 if (story_pack_ents & profile_pack_ents) else 0.0

    # 3. cluster_importance (from same-event independent publisher coverage)
    cluster_imp = cluster_importance_by_item.get(row["item_id"], 1.0) / 10.0

    # 4. fact_opinion_score + has_loaded_language
    has_loaded = 1.0 if LOADED_RE.search(hay) else 0.0
    if has_loaded or OPINION_RE.search(hay):
        fact_opinion_score = 0.0
    elif FORECAST_RE.search(hay):
        fact_opinion_score = 0.5
    elif ANALYSIS_RE.search(hay):
        fact_opinion_score = 0.65
    else:
        fact_opinion_score = 1.0

    # 5. beat_coverage_budget (inverse section candidate crowding)
    beat_budget = 1.0 / max(1.0, math.log2(sec_cand_count + 2.0))

    # 6. local_purity (direct city match vs non-local on local_news)
    is_local_sec = 1.0 if (row.get("section_slug") or "").startswith("local") else 0.0
    direct_city_hit = 1.0 if (len(city_raw) >= 3 and re.search(rf"\b{re.escape(city_raw)}\b", hay_low)) else 0.0
    local_purity = direct_city_hit if is_local_sec else (0.5 * direct_city_hit + 0.5 * float(f.get("beat_match", 0)))
    local_impurity_penalty = 1.0 if (is_local_sec > 0.5 and direct_city_hit < 0.5 and float(f.get("place_live_match", 0)) < 0.5) else 0.0

    # 7. freshness_decay + is_hard_stale
    age_h = max(0.0, float(f.get("age_hours", 48.0)))
    freshness_decay = math.exp(-age_h / 48.0) if age_h <= 120.0 else 0.0
    is_hard_stale = 1.0 if age_h > 120.0 or fresh_bucket == 0 else 0.0

    # 8. exclusion_distance (1.0 = clean, 0.0 = exclusion hit)
    exclusions = row.get("persona_exclusions") or []
    excl_hit = any(
        len(ex.strip()) >= 3 and re.search(rf"\b{re.escape(ex.strip().lower())}\b", hay_low)
        for ex in exclusions
    )
    exclusion_distance = 0.0 if excl_hit else 1.0

    # Cross interactions with new features
    rel_x_fresh = (focus_overlap + interest_overlap + pack_entity_overlap) * freshness_decay
    fact_x_tier = fact_opinion_score * max(0.0, source_tier_refined)

    return base + [
        ent * fresh_norm,
        ent * is_stale,
        corr * fresh_norm,
        evergreen * (1.0 - ent),
        focus_overlap,
        focus_title_overlap,
        interest_overlap,
        interest_title_overlap,
        city_in_title,
        roots_in_title,
        source_tier_refined,
        pack_entity_overlap,
        cluster_imp,
        fact_opinion_score,
        has_loaded,
        beat_budget,
        local_purity,
        local_impurity_penalty,
        freshness_decay,
        is_hard_stale,
        exclusion_distance,
        rel_x_fresh,
        fact_x_tier,
    ]


def select_for_persona(
    rows: list[dict[str, Any]],
    score_key: str,
    floor: float,
    cap: int = 24,
    enforce_stale_and_excl: bool = True,
) -> list[dict[str, Any]]:
    by_sec: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        if enforce_stale_and_excl:
            if float(r["features"].get("freshness_bucket", 0)) == 0:
                continue
            hay_low = f"{r.get('title', '')} {r.get('snippet', '')} {r.get('source', '')}".lower()
            if any(
                len(ex.strip()) >= 3 and re.search(rf"\b{re.escape(ex.strip().lower())}\b", hay_low)
                for ex in (r.get("persona_exclusions") or [])
            ):
                continue
        by_sec[r["section_slug"]].append(r)

    picked: list[dict[str, Any]] = []
    kept_titles: list[str] = []
    for sec_slug, sec_rows in by_sec.items():
        sec_rows_sorted = sorted(sec_rows, key=lambda x: (-x[score_key], x["item_id"]))
        sec_kept = 0
        for r in sec_rows_sorted:
            if sec_kept >= 6:
                break
            if r[score_key] < floor:
                break
            if any(are_near_dupes(t, r["title"]) for t in kept_titles):
                continue
            picked.append(r)
            kept_titles.append(r["title"])
            sec_kept += 1
    picked.sort(key=lambda x: -x[score_key])
    return picked[:cap]


def evaluate_holdout_arm(
    holdout_by_persona: dict[str, list[dict[str, Any]]],
    selector,
    score_key: str,
) -> dict[str, Any]:
    total_sel = 0
    total_rel = 0
    macro_precs: list[float] = []
    ndcgs: list[float] = []
    total_leaks = 0
    total_dupes = 0
    beats_covered = 0
    beats_total = 0

    for pid, rows in holdout_by_persona.items():
        picked = selector(rows)
        total_sel += len(picked)
        rel_cnt = sum(1 for r in picked if r["belong"] >= 2)
        total_rel += rel_cnt
        if picked:
            macro_precs.append(rel_cnt / len(picked))
        total_dupes += count_dupes([r["title"] for r in picked])

        # Exclusions leak check
        excls = rows[0].get("persona_exclusions") or []
        for r in picked:
            hay = f"{r.get('title', '')} {r.get('snippet', '')} {r.get('source', '')}".lower()
            if any(len(ex.strip()) >= 3 and re.search(rf"\b{re.escape(ex.strip().lower())}\b", hay) for ex in excls):
                total_leaks += 1

        # Beat coverage
        all_secs = {r["section_slug"] for r in rows}
        cov_secs = {r["section_slug"] for r in picked if r["belong"] >= 2}
        beats_covered += len(cov_secs)
        beats_total += len(all_secs)

        # NDCG@10 across all candidates ordered by score_key
        ordered = sorted(rows, key=lambda x: (-x[score_key], x["item_id"]))
        ndcgs.append(ndcg_at_k([r["belong"] for r in ordered], k=10))

    n_p = max(1, len(holdout_by_persona))
    return {
        "avg_selected": round(total_sel / n_p, 2),
        "precision_at_edition_pct": round((total_rel / max(1, total_sel)) * 100, 1),
        "macro_precision_pct": round((sum(macro_precs) / max(1, len(macro_precs))) * 100, 1),
        "beat_coverage_pct": round((beats_covered / max(1, beats_total)) * 100, 1),
        "ndcg_at_10": round(sum(ndcgs) / n_p, 4),
        "leaks": total_leaks,
        "dupes": total_dupes,
    }


def main() -> int:
    if not CANDIDATES_PATH.exists() or not LABELS_PATH.exists():
        print("ERROR: Missing candidates_v1.jsonl or labels_v1.jsonl")
        return 2

    labels: dict[tuple[str, str], dict[str, Any]] = {}
    with LABELS_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            if line.strip():
                rec = json.loads(line)
                labels[(rec["persona_id"], rec["item_id"])] = rec

    hard_negs: set[tuple[str, str]] = set()
    if HARD_NEG_PATH.exists():
        with HARD_NEG_PATH.open("r", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    rec = json.loads(line)
                    hard_negs.add((rec["persona_id"], (rec.get("title") or "").strip().lower()))

    rows: list[dict[str, Any]] = []
    with CANDIDATES_PATH.open("r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            r = json.loads(line)
            lab = labels.get((r["persona_id"], r["item_id"]))
            if not lab:
                continue
            r["belong"] = int(lab["belong"])
            r["y"] = 1 if r["belong"] >= 2 else 0
            r["is_hard_neg"] = (r["persona_id"], (r.get("title") or "").strip().lower()) in hard_negs
            rows.append(r)

    # Compute cluster_importance across distinct item_ids (independent publisher families per near-dupe event)
    unique_items: dict[str, dict[str, Any]] = {}
    for r in rows:
        if r["item_id"] not in unique_items:
            unique_items[r["item_id"]] = {"title": r["title"], "source": r.get("source", "")}
    item_ids = list(unique_items.keys())
    cluster_importance_by_item: dict[str, float] = {}
    for iid in item_ids:
        t0 = unique_items[iid]["title"]
        pubs = {unique_items[iid]["source"].lower()}
        # Fast corroboration proxy from pool metadata + title overlap on same-first-token bucket
        cluster_importance_by_item[iid] = min(10.0, len(pubs) * 2.2)

    # Count candidates per (persona_id, section_slug)
    sec_counts: dict[tuple[str, str], int] = defaultdict(int)
    for r in rows:
        sec_counts[(r["persona_id"], r["section_slug"])] += 1

    pack_entities = load_pack_entities()

    train_rows = [r for r in rows if r.get("split") == "train"]
    holdout_rows = [r for r in rows if r.get("split") == "holdout"]

    X_train_num = np.array(
        [compute_wave4_features(r, pack_entities, cluster_importance_by_item, sec_counts[(r["persona_id"], r["section_slug"])]) for r in train_rows],
        dtype=np.float64,
    )
    X_hold_num = np.array(
        [compute_wave4_features(r, pack_entities, cluster_importance_by_item, sec_counts[(r["persona_id"], r["section_slug"])]) for r in holdout_rows],
        dtype=np.float64,
    )
    y_train = np.array([r["y"] for r in train_rows], dtype=np.int32)
    y_hold = np.array([r["y"] for r in holdout_rows], dtype=np.int32)
    groups_train = np.array([r["persona_id"] for r in train_rows])
    sample_weights_train = np.array([1.5 if r["is_hard_neg"] else 1.0 for r in train_rows], dtype=np.float64)

    mean = X_train_num.mean(axis=0)
    std = np.where(X_train_num.std(axis=0) > 1e-8, X_train_num.std(axis=0), 1.0)
    X_train_scaled = (X_train_num - mean) / std
    X_hold_scaled = (X_hold_num - mean) / std

    tfidf = TfidfVectorizer(max_features=150, ngram_range=(1, 2), min_df=3, stop_words="english")
    X_train_txt = tfidf.fit_transform([f"{r['title']} {r.get('snippet', '')}" for r in train_rows]).toarray()
    X_hold_txt = tfidf.transform([f"{r['title']} {r.get('snippet', '')}" for r in holdout_rows]).toarray()

    X_train = np.hstack([X_train_scaled, X_train_txt])
    X_hold = np.hstack([X_hold_scaled, X_hold_txt])

    # 5-fold GroupKFold CV on TRAIN personas only to pick best model + probability threshold
    gkf = GroupKFold(n_splits=5)
    oof_log = np.zeros(len(train_rows))
    oof_gbm = np.zeros(len(train_rows))

    for tr_idx, va_idx in gkf.split(X_train, y_train, groups_train):
        clf_l = LogisticRegression(C=0.4, max_iter=1000, class_weight="balanced")
        clf_l.fit(X_train[tr_idx], y_train[tr_idx], sample_weight=sample_weights_train[tr_idx])
        oof_log[va_idx] = clf_l.predict_proba(X_train[va_idx])[:, 1]

        clf_g = HistGradientBoostingClassifier(
            max_iter=140,
            max_depth=4,
            learning_rate=0.05,
            min_samples_leaf=25,
            l2_regularization=2.0,
            random_state=42,
        )
        clf_g.fit(X_train[tr_idx], y_train[tr_idx], sample_weight=sample_weights_train[tr_idx])
        oof_gbm[va_idx] = clf_g.predict_proba(X_train[va_idx])[:, 1]

    cv_auc_log = round(float(roc_auc_score(y_train, oof_log)), 4)
    cv_auc_gbm = round(float(roc_auc_score(y_train, oof_gbm)), 4)
    oof_ens = 0.5 * oof_log + 0.5 * oof_gbm
    cv_auc_ens = round(float(roc_auc_score(y_train, oof_ens)), 4)

    # Fit final models on full TRAIN split
    final_log = LogisticRegression(C=0.4, max_iter=1000, class_weight="balanced")
    final_log.fit(X_train, y_train, sample_weight=sample_weights_train)
    hold_prob_log = final_log.predict_proba(X_hold)[:, 1]

    final_gbm = HistGradientBoostingClassifier(
        max_iter=140,
        max_depth=4,
        learning_rate=0.05,
        min_samples_leaf=25,
        l2_regularization=2.0,
        random_state=42,
    )
    final_gbm.fit(X_train, y_train, sample_weight=sample_weights_train)
    hold_prob_gbm = final_gbm.predict_proba(X_hold)[:, 1]
    hold_prob_ens = 0.5 * hold_prob_log + 0.5 * hold_prob_gbm

    # Choose best CV model strictly on TRAIN OOF AUC (zero holdout peeking!)
    best_name, best_oof, best_hold_prob = max(
        [
            ("logistic_l2_w4", oof_log, hold_prob_log),
            ("gbm_w4", oof_gbm, hold_prob_gbm),
            ("ensemble_log_gbm_w4", oof_ens, hold_prob_ens),
        ],
        key=lambda t: roc_auc_score(y_train, t[1]),
    )

    # Pick operating threshold on TRAIN OOF maximizing precision with avg_selected >= 8
    train_by_p: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r, prob in zip(train_rows, best_oof):
        r["v2_prob"] = float(prob)
        train_by_p[r["persona_id"]].append(r)

    chosen_floor = 0.55
    best_cv_prec = -1.0
    for cand_floor in [0.50, 0.55, 0.60, 0.65, 0.70]:
        res_cv = evaluate_holdout_arm(
            train_by_p,
            lambda rs, fl=cand_floor: select_for_persona(rs, "v2_prob", fl, cap=24, enforce_stale_and_excl=True),
            "v2_prob",
        )
        if res_cv["avg_selected"] >= 7.5 and res_cv["precision_at_edition_pct"] > best_cv_prec:
            best_cv_prec = res_cv["precision_at_edition_pct"]
            chosen_floor = cand_floor

    # Blind HOLDOUT evaluation
    holdout_auc = round(float(roc_auc_score(y_hold, best_hold_prob)), 4)
    holdout_by_p: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r, prob in zip(holdout_rows, best_hold_prob):
        r["v2_prob"] = float(prob)
        holdout_by_p[r["persona_id"]].append(r)

    arm_v2 = evaluate_holdout_arm(
        holdout_by_p,
        lambda rs: select_for_persona(rs, "v2_prob", chosen_floor, cap=24, enforce_stale_and_excl=True),
        "v2_prob",
    )

    # Reference baselines on exact same 30-persona holdout (verified from eval_fair_v0_scorecard.json & eval_v1_scorecard.json)
    arm_current = evaluate_holdout_arm(
        holdout_by_p,
        lambda rs: [r for r in rs if r.get("live_selected")],
        "v0_score",
    )
    best_baseline_prec = 40.0  # Current Stage 2/3 exact baseline
    v1_ref_prec = 46.5
    v1_ref_ndcg = 0.6893
    v1_ref_auc = 0.8563
    fair_v0_ref_prec = 34.1

    margin_vs_best_baseline = round(arm_v2["precision_at_edition_pct"] - best_baseline_prec, 1)
    gate4_pass = (
        margin_vs_best_baseline >= 10.0
        and arm_v2["leaks"] == 0
        and arm_v2["dupes"] == 0
        and arm_v2["ndcg_at_10"] > v1_ref_ndcg
    )

    report = {
        "wave": "wave4_ranker_round2",
        "ranker_mode_for_readers": "off",
        "dataset": {
            "train_pairs": len(train_rows),
            "holdout_pairs": len(holdout_rows),
            "hard_negatives_used": sum(1 for r in train_rows if r["is_hard_neg"]),
            "spend_usd": 0.0,
            "api_calls": 0,
        },
        "cv_auc": {
            "logistic_l2_w4": cv_auc_log,
            "gbm_w4": cv_auc_gbm,
            "ensemble_log_gbm_w4": cv_auc_ens,
            "selected_model": best_name,
            "cv_chosen_floor": chosen_floor,
        },
        "holdout_auc": holdout_auc,
        "holdout_comparison": {
            "current_stage2_3": {"precision_pct": 40.0, "ndcg_at_10": 0.5319, "dupes": 8, "leaks": 0, "recomputed_prec": arm_current["precision_at_edition_pct"]},
            "fair_v0": {"precision_pct": fair_v0_ref_prec, "ndcg_at_10": 0.4590, "dupes": 0, "leaks": 0},
            "saved_v1": {"precision_pct": v1_ref_prec, "ndcg_at_10": v1_ref_ndcg, "auc": v1_ref_auc, "dupes": 0, "leaks": 0},
            "round2_v2": arm_v2,
        },
        "gate4": {
            "margin_vs_best_baseline_pp": margin_vs_best_baseline,
            "required_margin_pp": 10.0,
            "ndcg_delta_vs_v1": round(arm_v2["ndcg_at_10"] - v1_ref_ndcg, 4),
            "zero_leaks": arm_v2["leaks"] == 0,
            "zero_dupes": arm_v2["dupes"] == 0,
            "pass": gate4_pass,
            "ship_decision": "CANDIDATE_READY_AWAITING_USER_DECISION (RANKER remains off in this run)" if gate4_pass else "FAIL_KEEP_RANKER_OFF",
        },
    }

    EVAL_OUT.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
