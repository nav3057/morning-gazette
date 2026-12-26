"""V1 -> Layout Measurement -> V2 Auto-Reoptimization engine."""

from __future__ import annotations

import copy
import json
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .config import GazetteConfig


EIC_DROP_TITLE_PATTERNS = re.compile(
    r"("
    r"which .+ is greenest|"
    r"the editor who went to see|"
    r"live updates:|"
    r"who gets it and when|"
    r"christmas bonus|"
    r"christmas tree|"
    r"you won['’]?t believe|"
    r"here['’]?s (why|what|how|the catch)|"
    r"what (is|are|moved) .+ stock|"
    r"instagram"
    r")",
    re.IGNORECASE,
)

EIC_BOILERPLATE_SUMMARY = re.compile(
    r"(comments url:|points:\s*\d+|#\s*comments:|file image of|click here|read more|see post|watch video)",
    re.IGNORECASE,
)


def _clean_print_summary(summary: str) -> str:
    """Clean HN metadata, broken trailing fragments, and non-standalone stubs."""
    if not summary:
        return ""
    if EIC_BOILERPLATE_SUMMARY.search(summary):
        return ""
    s = re.sub(r"https?://\S+", "", summary).strip()
    s = re.sub(r"\s+", " ", s)
    # Remove awkward dangling fragments like "... and the…" or "... of…"
    s = re.sub(r"\s+(and|or|the|of|to|for|in|with|that|as|a|an)\s*…$", "…", s, flags=re.IGNORECASE)
    if len(s) < 28:
        return ""
    return s


def _topic_fingerprint(title: str) -> set[str]:
    """Extract significant content words to detect cross-section duplicate stories."""
    stop = {
        "the", "and", "for", "with", "from", "that", "this", "says", "said", "over",
        "into", "after", "amid", "will", "have", "has", "are", "was", "were", "new",
        "its", "their", "about", "more", "than", "could", "would", "what", "when",
        "how", "why", "who", "stock", "stocks", "news", "report", "india", "world",
    }
    words = re.findall(r"[a-zA-Z]{4,}", title.lower())
    return {w for w in words if w not in stop}


def _is_near_duplicate(title: str, seen_fps: list[set[str]]) -> bool:
    fp = _topic_fingerprint(title)
    if len(fp) < 2:
        return False
    for prev in seen_fps:
        overlap = len(fp & prev)
        if overlap >= 3 or (overlap >= 2 and overlap / min(len(fp), len(prev)) >= 0.6):
            return True
    return False


def editor_in_chief_review(
    config: GazetteConfig,
    content: dict[str, Any],
) -> tuple[dict[str, Any], list[str]]:
    """Editor-in-Chief content audit between V1 and V2:
    1. Drops clickbait, fluff, and social/live-update stubs.
    2. Cleans boilerplate summaries (HN points/comments, broken stubs).
    3. Removes cross-section duplicate stories (e.g. same story in Tech & World).
    4. Optionally runs Gemini Editor-in-Chief polish if GEMINI_API_KEY is set.
    5. Refreshes the Morning Briefing so it stays coherent and free of cut items.
    """
    reviewed = copy.deepcopy(content)
    notes: list[str] = []
    seen_fps: list[set[str]] = []
    dropped_count = 0
    cleaned_summaries = 0
    deduped_count = 0

    def _audit_list(items: list[Any], min_keep: int = 2) -> list[Any]:
        nonlocal dropped_count, cleaned_summaries, deduped_count
        kept: list[Any] = []
        for it in items:
            title = getattr(it, "title", "")
            summary = getattr(it, "summary", "")
            source = getattr(it, "source", "")

            # Clean summary boilerplate first
            new_sum = _clean_print_summary(summary)
            if new_sum != summary:
                it.summary = new_sum
                cleaned_summaries += 1

            # Drop Instagram/fluff/clickbait if we still have enough items
            if (
                EIC_DROP_TITLE_PATTERNS.search(title)
                or source.strip().lower() == "instagram"
            ) and len(items) > min_keep:
                dropped_count += 1
                continue

            # Drop cross-section near-duplicates
            if _is_near_duplicate(title, seen_fps):
                deduped_count += 1
                continue

            fp = _topic_fingerprint(title)
            if fp:
                seen_fps.append(fp)
            kept.append(it)
        return kept

    # Audit Page 1 main topics
    for cat, items in list(reviewed.get("news", {}).items()):
        reviewed["news"][cat] = _audit_list(items, min_keep=3)

    # Audit Stocks, India, Quick Wires, Sangli, Marathi
    for key, min_k in (
        ("stocks_news", 3),
        ("india_news", 5),
        ("quick_wires", 2),
        ("sangli_news", 4),
        ("marathi_news", 4),
    ):
        if reviewed.get(key):
            reviewed[key] = _audit_list(reviewed[key], min_keep=min_k)

    # Optional Gemini Editor-in-Chief content polish pass (when API key is present)
    if config.ai_enabled and config.gemini_api_key:
        try:
            from google import genai

            slate = []
            for cat, items in reviewed.get("news", {}).items():
                for i, it in enumerate(items):
                    slate.append(f"{cat}[{i}]: {it.title}")
            for i, it in enumerate(reviewed.get("stocks_news", [])):
                slate.append(f"Stocks[{i}]: {it.title}")

            prompt = (
                f"You are the Editor-in-Chief reviewing the V1 proof of '{config.title}' for {config.reader_name}.\n"
                f"Review these headlines and return ONLY JSON:\n"
                f"{chr(10).join(slate[:28])}\n\n"
                f'{{"brief_headline": "Crisp 6-9 word front-page hook headline", '
                f'"brief_body": "Polished 4-5 sentence standalone morning story-briefing (85-105 words) '
                f'weaving together San Jose ({reviewed["weather"].current_temp}{reviewed["weather"].unit_symbol}) '
                f'and Sangli weather, Lam Research/semis, chip research, markets, world/science, and Page 2."}}'
            )
            client = genai.Client(api_key=config.gemini_api_key)
            resp = client.interactions.create(model=config.ai_model, input=prompt, store=False)
            m = re.search(r"\{.*\}", resp.output_text or "", re.DOTALL)
            if m:
                eic_json = json.loads(m.group(0))
                if eic_json.get("brief_headline") and eic_json.get("brief_body"):
                    reviewed["editors_brief"] = {
                        "headline": eic_json["brief_headline"].strip(),
                        "body": eic_json["brief_body"].strip(),
                    }
                    notes.append("Gemini Editor-in-Chief polished V2 Morning Briefing.")
        except Exception:
            pass
    else:
        # Refresh fallback Morning Briefing from the cleaned V2 slate so no cut stories remain
        from .ai_editor import _build_fallback_brief

        reviewed["editors_brief"] = _build_fallback_brief(
            config,
            reviewed["weather"],
            reviewed.get("secondary_weather"),
            reviewed["news"],
            reviewed.get("stocks_news", []),
            reviewed.get("stock_quotes", []),
            reviewed.get("india_news", []),
        )

    # Audit Leisure Section for repeated concepts/answers (e.g. "turmeric" or "sangli" repeating across Scramble & Trivia)
    leisure_swaps = 0
    scramble_concepts: set[str] = set()
    for ws in reviewed.get("word_scrambles", []):
        scramble_concepts |= _topic_fingerprint(f"{ws.answer} {ws.hint}")

    trivia_list = reviewed.get("trivia", [])
    fallback_pool = list(reviewed.get("fallback_trivia_pool", []))
    if trivia_list and scramble_concepts:
        used_trivia_q = {t.question for t in trivia_list}
        new_trivia = []
        seen_tr_concepts = set(scramble_concepts)
        for tr in trivia_list:
            tr_fp = _topic_fingerprint(f"{tr.question} {tr.answer}")
            if tr_fp & seen_tr_concepts:
                # Find a non-overlapping replacement from the fallback pool
                replacement = None
                for cand in fallback_pool:
                    if cand.question in used_trivia_q:
                        continue
                    c_fp = _topic_fingerprint(f"{cand.question} {cand.answer}")
                    if not (c_fp & seen_tr_concepts):
                        replacement = cand
                        used_trivia_q.add(cand.question)
                        seen_tr_concepts |= c_fp
                        leisure_swaps += 1
                        break
                new_trivia.append(replacement or tr)
            else:
                seen_tr_concepts |= tr_fp
                new_trivia.append(tr)
        reviewed["trivia"] = new_trivia

    notes.append(
        f"Editor-in-Chief audit: dropped {dropped_count} clickbait/fluff items, "
        f"removed {deduped_count} cross-section duplicates, cleaned {cleaned_summaries} summaries"
        + (f", swapped {leisure_swaps} repeated-concept leisure items." if leisure_swaps else ".")
    )
    return reviewed, notes


def editor_fill_empty_space(
    content: dict[str, Any], metrics: dict[str, float]
) -> tuple[dict[str, Any], list[str]]:
    """If Page 1 still has significant empty space in Column 3, pull clean reserve articles."""
    p1_empty = float(metrics.get("p1_col3_empty_px", 0))
    p1_overflow = float(metrics.get("p1_overflow_x", 0))
    notes: list[str] = []

    if p1_overflow > 2 or p1_empty < 48:
        return content, notes

    reserves: dict[str, list[Any]] = content.get("reserve_news") or {}
    if not reserves:
        return content, notes

    # Roughly ~58px per article card; add 1 to 3 clean reserve items to fill Column 3
    needed = min(3, max(1, int(p1_empty // 58)))
    seen_fps = [
        _topic_fingerprint(it.title)
        for items in content.get("news", {}).values()
        for it in items
    ]

    # Prefer adding to Chem Eng, Semiconductor Research, and Science first
    preferred_order = sorted(
        reserves.keys(),
        key=lambda c: (
            0 if "Chem" in c else (1 if "Research" in c else (2 if "Science" in c else 3))
        ),
    )

    added = 0
    for cat in preferred_order:
        if added >= needed:
            break
        for cand in reserves.get(cat, []):
            if added >= needed:
                break
            if EIC_DROP_TITLE_PATTERNS.search(cand.title):
                continue
            cand.summary = _clean_print_summary(cand.summary)
            if _is_near_duplicate(cand.title, seen_fps):
                continue
            content["news"].setdefault(cat, []).append(cand)
            seen_fps.append(_topic_fingerprint(cand.title))
            added += 1

    if added:
        notes.append(
            f"Editor-in-Chief filled ~{p1_empty:.0f}px bottom-right space on Page 1 by adding "
            f"{added} reserve article(s) from Chem Eng / Research / Science."
        )
    return content, notes


@dataclass
class LayoutParams:
    brief_headline_pt: float = 13.5
    brief_body_pt: float = 8.4
    brief_line_height: float = 1.32
    p1_title_pt: float = 7.5
    p1_summary_pt: float = 6.75
    p1_article_gap: float = 3.2
    p2_news_title_pt: float = 7.45
    p2_news_summary_pt: float = 6.7
    p2_marathi_pt: float = 7.2
    leisure_font_pt: float = 7.45
    sudoku_cell_px: int = 22


def measure_html_layout(chrome_bin: str, html_path: Path) -> dict[str, float]:
    """Run Headless Chrome --dump-dom to read exact rendered pixel metrics from V1."""
    cmd = [
        chrome_bin,
        "--headless=new",
        "--disable-gpu",
        "--virtual-time-budget=2000",
        "--dump-dom",
        html_path.as_uri(),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    dom = res.stdout or ""
    match = re.search(r'data-layout-metrics="([^"]+)"', dom)
    if not match:
        return {}
    raw = match.group(1).replace("&quot;", '"')
    try:
        return json.loads(raw)
    except Exception:
        return {}


def compute_v2_layout(v1_params: LayoutParams, metrics: dict[str, float]) -> tuple[LayoutParams, list[str]]:
    """Re-optimize V2 typography & summary font size based on V1's measured fill & overflow."""
    p = LayoutParams(**v1_params.__dict__)
    notes: list[str] = []

    if not metrics:
        return p, ["No DOM metrics returned; keeping V1 layout parameters."]

    # 1) Page 1 horizontal/column overflow or empty space
    p1_overflow_x = float(metrics.get("p1_overflow_x", 0))
    p1_col3_empty_px = float(metrics.get("p1_col3_empty_px", 0))

    if p1_overflow_x > 4:
        # Content spilled past 3rd column -> tighten slightly so nothing clips
        p.p1_title_pt = round(max(6.9, p.p1_title_pt - 0.35), 2)
        p.p1_summary_pt = round(max(6.2, p.p1_summary_pt - 0.35), 2)
        p.p1_article_gap = round(max(2.0, p.p1_article_gap - 0.7), 2)
        notes.append(f"Page 1 overflowed by {p1_overflow_x:.0f}px -> tightened P1 font/gap for zero clipping.")
    elif p1_col3_empty_px > 26:
        # Empty space at bottom of Page 1 -> enlarge Morning Briefing summary font first!
        boost = min(1.4, p1_col3_empty_px / 110.0)
        p.brief_body_pt = round(min(10.0, p.brief_body_pt + boost), 2)
        p.brief_headline_pt = round(min(15.2, p.brief_headline_pt + boost * 0.9), 2)
        p.brief_line_height = round(min(1.42, p.brief_line_height + 0.04), 2)
        p.p1_title_pt = round(min(8.0, p.p1_title_pt + 0.2), 2)
        p.p1_summary_pt = round(min(7.2, p.p1_summary_pt + 0.2), 2)
        p.p1_article_gap = round(min(4.2, p.p1_article_gap + 0.4), 2)
        notes.append(
            f"Page 1 had ~{p1_col3_empty_px:.0f}px free space -> increased Morning Briefing summary "
            f"to {p.brief_body_pt}pt and scaled P1 typography to fill cleanly."
        )
    else:
        notes.append(f"Page 1 fill already balanced (col3 gap ~{p1_col3_empty_px:.0f}px).")

    # 2) Page 2 Top 50% (India + Marathi + Sangli + Quick Wires + WotD + History)
    p2_overflow_x = float(metrics.get("p2_news_overflow_x", 0))
    p2_col3_empty_px = float(metrics.get("p2_news_col3_empty_px", 0))

    if p2_overflow_x > 4:
        p.p2_news_title_pt = round(max(6.8, p.p2_news_title_pt - 0.35), 2)
        p.p2_news_summary_pt = round(max(6.15, p.p2_news_summary_pt - 0.35), 2)
        p.p2_marathi_pt = round(max(6.7, p.p2_marathi_pt - 0.3), 2)
        notes.append(f"Page 2 news overflowed by {p2_overflow_x:.0f}px -> tightened P2 news typography.")
    elif p2_col3_empty_px > 24:
        p.p2_news_title_pt = round(min(8.1, p.p2_news_title_pt + 0.3), 2)
        p.p2_news_summary_pt = round(min(7.25, p.p2_news_summary_pt + 0.25), 2)
        p.p2_marathi_pt = round(min(7.7, p.p2_marathi_pt + 0.25), 2)
        notes.append(
            f"Page 2 news had ~{p2_col3_empty_px:.0f}px free space -> scaled P2 news & Marathi fonts up."
        )
    else:
        notes.append(f"Page 2 news fill balanced (col3 gap ~{p2_col3_empty_px:.0f}px).")

    # 3) Page 2 Bottom 50% (Rotating Leisure Desk)
    p2_leisure_empty_px = float(metrics.get("p2_leisure_empty_px", 0))
    if p2_leisure_empty_px > 22:
        p.leisure_font_pt = round(min(8.3, p.leisure_font_pt + 0.35), 2)
        p.sudoku_cell_px = min(25, p.sudoku_cell_px + 2)
        notes.append(
            f"Page 2 leisure had ~{p2_leisure_empty_px:.0f}px free space -> bumped Sudoku to {p.sudoku_cell_px}px & leisure text to {p.leisure_font_pt}pt."
        )

    return p, notes
