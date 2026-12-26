"""Canonical dynamic 5-screen edition model for Kindle KF8 .mobi, EPUB, and Dashboard."""

from __future__ import annotations

import datetime as dt
import json
import re
from dataclasses import asdict, is_dataclass
from pathlib import Path
from typing import Any

from .article_reader import enrich_articles_for_kindle
from .config import GazetteConfig
from .editorial_pipeline import select_section_stories
from .llm_editor import run_batched_llm_editor
from .registry import get_topic_label, is_source_full_text_allowed
from .seen_articles import is_seen, load_seen_keys, record_edition_seen


def _to_dict(obj: Any) -> Any:
    if is_dataclass(obj) and not isinstance(obj, type):
        return asdict(obj)
    if isinstance(obj, list):
        return [_to_dict(x) for x in obj]
    if isinstance(obj, dict):
        return {k: _to_dict(v) for k, v in obj.items()}
    return obj


def _clip_words(text: str, max_words: int) -> str:
    words = (text or "").split()
    if len(words) <= max_words:
        return " ".join(words)
    return " ".join(words[:max_words]).rstrip(" ,;:-") + "…"


def _normalize_article(item: Any, section_slug: str, idx: int) -> dict[str, Any]:
    d = _to_dict(item) if not isinstance(item, dict) else dict(item)
    title = (d.get("title") or "").strip()
    rss_summary = (d.get("summary") or "").strip()
    source = (d.get("source") or "").strip()
    url = (d.get("url") or d.get("link") or "").strip()
    content_type = str(d.get("content_type") or "article").strip()
    tier = str(d.get("tier") or "tier_2_trade").strip()
    corrob = d.get("corroborating_sources") or []
    explicit_ft = d.get("full_text_allowed")
    primary_ft = is_source_full_text_allowed(source, explicit_ft if explicit_ft is not None else None)
    corrob_has_open = any(
        is_source_full_text_allowed(str(c.get("source") or "")) for c in corrob if isinstance(c, dict)
    )
    is_wire_only = (
        content_type == "article"
        and not primary_ft
        and not corrob_has_open
    )

    podcast_brief = d.get("podcast_brief")
    if content_type == "podcast_brief" and isinstance(podcast_brief, dict):
        box_head = _clip_words(podcast_brief.get("box_headline") or title, 11)
        hook = _clip_words(podcast_brief.get("short_hook") or rss_summary, 24)
        pb_paras = [
            f"Guest: {podcast_brief.get('guest', source)} — {podcast_brief.get('credibility', '')}".strip(" —"),
            *[str(t) for t in (podcast_brief.get("takeaways") or []) if str(t).strip()],
        ]
        if podcast_brief.get("verbatim_quote"):
            pb_paras.append(f'"{podcast_brief["verbatim_quote"]}"')
        summary_paras = pb_paras
    else:
        box_head = _clip_words(title, 11)
        hook = _clip_words(rss_summary, 24)
        summary_paras = [rss_summary] if rss_summary else []

    return {
        "index": idx,
        "uid": f"{section_slug}-{idx}",
        "title": title,
        "box_headline": box_head,
        "source": source,
        "category": d.get("category") or "",
        "url": url,
        "resolved_url": url,
        "rss_summary": rss_summary,
        "short_hook": hook,
        "summary_paragraphs": summary_paras,
        "reader_paragraphs": [],
        "word_count": sum(len(p.split()) for p in summary_paras),
        "corroborating_sources": corrob,
        "tier": tier,
        "full_text_allowed": primary_ft,
        "is_wire_only": is_wire_only,
        "content_type": content_type,
        "published_at": str(d.get("published_at") or ""),
        "podcast_brief": podcast_brief if isinstance(podcast_brief, dict) else None,
        "why_selected": str(d.get("why_selected") or "").strip(),
        "is_outside_bubble": bool(d.get("is_outside_bubble", False)),
    }


_STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "into", "over", "after",
    "amid", "says", "said", "will", "have", "has", "are", "was", "were", "its",
    "new", "more", "about", "what", "how", "why", "who", "when", "where", "your",
    "you", "our", "out", "off", "all", "not", "but", "can", "may", "than", "their",
    "news", "live", "update", "updates", "report", "reports", "today", "video",
}


def _title_tokens(title: str) -> set[str]:
    """Extract meaningful Unicode word tokens (works for English, Hindi, Marathi)."""
    words = re.findall(r"[^\W_]{3,}", (title or "").lower(), flags=re.UNICODE)
    return {w for w in words if w not in _STOPWORDS and not w.isdigit()}


def _is_same_event(tokens_a: set[str], tokens_b: set[str]) -> bool:
    """Detect when two headlines from different sources describe the same news event."""
    if not tokens_a or not tokens_b:
        return False
    shared = tokens_a & tokens_b
    if len(shared) >= 3:
        return True
    union = tokens_a | tokens_b
    jaccard = len(shared) / max(1, len(union))
    return jaccard >= 0.36 and len(shared) >= 2


def _cluster_cross_source(
    pools: list[list[Any]],
    global_picked_tokens: list[tuple[set[str], dict[str, Any]]],
    limit: int = 6,
    preserve_order: bool = False,
) -> list[dict[str, Any]]:
    """Cluster duplicate/related coverage across different sources into richer multi-source stories.

    - Merges items covering the same event from different outlets into `corroborating_sources`.
    - Attaches cross-section duplicates to the already-picked story instead of repeating it.
    - Boosts multi-source stories (covered by 2+ outlets) unless `preserve_order` is True.
    """
    def _is_gnews(d: dict[str, Any]) -> bool:
        return "news.google.com/rss" in (d.get("url") or "")

    # Flatten pools (interleaved if not preserve_order, sequential if preserve_order)
    flat_items: list[dict[str, Any]] = []
    if preserve_order:
        for p in pools:
            for it in p:
                d = _to_dict(it)
                if d.get("title"):
                    flat_items.append(d)
    else:
        max_len = max((len(p) for p in pools), default=0)
        for idx in range(max_len):
            for p in pools:
                if idx < len(p):
                    d = _to_dict(p[idx])
                    if d.get("title"):
                        flat_items.append(d)

    # Prefer direct URLs before Google News redirects when choosing primary lead
    if not preserve_order:
        flat_items.sort(key=lambda d: 1 if _is_gnews(d) else 0)

    clusters: list[tuple[set[str], dict[str, Any]]] = []
    seen_norms: set[str] = set()

    for d in flat_items:
        title = (d.get("title") or "").strip()
        norm = re.sub(r"\W+", "", title.lower())[:45]
        if not norm or norm in seen_norms:
            continue
        seen_norms.add(norm)
        toks = _title_tokens(title)
        src = (d.get("source") or "").strip()

        # 1) Check if this event was ALREADY picked in an earlier section -> attach as corroboration!
        attached_global = False
        for g_toks, g_art in global_picked_tokens:
            if _is_same_event(toks, g_toks):
                existing_srcs = {g_art.get("source", "").lower()} | {
                    c.get("source", "").lower() for c in g_art.get("corroborating_sources") or []
                }
                if src and src.lower() not in existing_srcs:
                    g_art.setdefault("corroborating_sources", []).append(
                        {
                            "source": src,
                            "title": title,
                            "url": d.get("url") or "",
                            "summary": (d.get("summary") or d.get("rss_summary") or "")[:240],
                        }
                    )
                attached_global = True
                break
        if attached_global:
            continue

        # 2) Check if this event matches an existing cluster in this section
        merged = False
        for c_toks, c_item in clusters:
            if _is_same_event(toks, c_toks):
                existing_srcs = {c_item.get("source", "").lower()} | {
                    c.get("source", "").lower() for c in c_item.get("corroborating_sources") or []
                }
                if src and src.lower() not in existing_srcs:
                    c_item.setdefault("corroborating_sources", []).append(
                        {
                            "source": src,
                            "title": title,
                            "url": d.get("url") or "",
                            "summary": (d.get("summary") or d.get("rss_summary") or "")[:240],
                        }
                    )
                    c_toks.update(toks)
                merged = True
                break
        if not merged:
            d = dict(d)
            d.setdefault("corroborating_sources", [])
            clusters.append((set(toks), d))

    # Boost multi-source consensus stories to the front (when not preserving strict local tier order)
    if not preserve_order:
        clusters.sort(key=lambda pair: len(pair[1].get("corroborating_sources") or []), reverse=True)

    # Enforce max 2 stories per single primary outlet for source diversity (if enough candidates exist)
    picked: list[dict[str, Any]] = []
    overflow: list[dict[str, Any]] = []
    src_counts: dict[str, int] = {}
    for _, item in clusters:
        s_key = (item.get("source") or "").lower()
        if src_counts.get(s_key, 0) < 2:
            src_counts[s_key] = src_counts.get(s_key, 0) + 1
            picked.append(item)
        else:
            overflow.append(item)
        if len(picked) >= limit:
            break
    if len(picked) < limit:
        picked.extend(overflow[: limit - len(picked)])
    return picked[:limit]


def _pick_unique(pools: list[list[Any]], limit: int = 6) -> list[Any]:
    """Interleave pools round-robin while deduplicating headlines and preferring direct-URL articles."""
    def _is_gnews(it: Any) -> bool:
        u = it.url if hasattr(it, "url") else (it.get("url", "") if isinstance(it, dict) else "")
        return "news.google.com/rss" in (u or "")

    direct_pools: list[list[Any]] = []
    gnews_pools: list[list[Any]] = []
    for p in pools:
        if not p:
            continue
        dp = [x for x in p if not _is_gnews(x)]
        gp = [x for x in p if _is_gnews(x)]
        if dp:
            direct_pools.append(dp)
        if gp:
            gnews_pools.append(gp)

    picked: list[Any] = []
    seen: set[str] = set()

    for active_pools in (direct_pools, gnews_pools):
        idx = 0
        while len(picked) < limit and active_pools:
            progressed = False
            for pool in active_pools:
                if idx < len(pool):
                    progressed = True
                    item = pool[idx]
                    title = item.title if hasattr(item, "title") else (item.get("title", "") if isinstance(item, dict) else "")
                    norm = re.sub(r"\W+", "", title.lower())[:45]
                    if norm and norm not in seen:
                        seen.add(norm)
                        picked.append(item)
                        if len(picked) >= limit:
                            break
            if not progressed:
                break
            idx += 1
    return picked


def _default_sections_spec() -> list[dict[str, Any]]:
    return [
        {
            "slug": "semiconductors",
            "title": "Semiconductors & Chips",
            "subtitle": "Wafer fab equipment, foundries & chip research",
            "kind": "news",
            "stories": 6,
            "topics": ["semiconductor_work", "semiconductor_research"],
        },
        {
            "slug": "tech_ai",
            "title": "AI & Technology",
            "subtitle": "Artificial intelligence, software, hardware & tech wires",
            "kind": "news",
            "stories": 6,
            "topics": ["tech_ai"],
            "include_quick_wires": True,
        },
        {
            "slug": "world_markets",
            "title": "World & Markets",
            "subtitle": "Global headlines, semiconductor stocks & market movers",
            "kind": "news",
            "stories": 6,
            "topics": ["world_news"],
            "include_stocks_news": True,
        },
        {
            "slug": "science_chem",
            "title": "Science & ChemE",
            "subtitle": "Chemistry, materials science, physics, nature & space",
            "kind": "news",
            "stories": 6,
            "topics": ["science_space", "chem_eng"],
        },
        {
            "slug": "india_regional",
            "title": "India & Regional News",
            "subtitle": "National India news & regional updates",
            "kind": "news",
            "stories": 6,
            "include_india_news": True,
        },
        {
            "slug": "leisure",
            "title": "Morning Leisure",
            "subtitle": "Short story, Almanac, Word of the Day, Laughs & Brainteaser",
            "kind": "leisure",
        },
    ]


def _pools_for_section(sec_cfg: dict[str, Any], content: dict[str, Any]) -> list[list[Any]]:
    news_map: dict[str, list[Any]] = content.get("news") or {}
    reserve_map: dict[str, list[Any]] = content.get("reserve_news") or {}
    pools: list[list[Any]] = []

    for topic_key in sec_cfg.get("topics") or []:
        cat_label = get_topic_label(topic_key)
        for cat, items in news_map.items():
            if cat.lower() == cat_label.lower() or topic_key.lower() in cat.lower():
                combined = list(items) + list(reserve_map.get(cat, []))
                if combined:
                    pools.append(combined)

    if sec_cfg.get("include_quick_wires") and content.get("quick_wires"):
        pools.append(list(content["quick_wires"]))
    if sec_cfg.get("include_stocks_news") and content.get("stocks_news"):
        pools.append(list(content["stocks_news"]))
    if sec_cfg.get("include_india_business") and content.get("india_business_news"):
        pools.append(list(content["india_business_news"]))
    if sec_cfg.get("include_india_politics_max") and content.get("india_news"):
        cap = int(sec_cfg["include_india_politics_max"])
        pools.append(list(content["india_news"])[:cap])
    if sec_cfg.get("include_india_news") and content.get("india_news"):
        pools.append(list(content["india_news"]))
    if sec_cfg.get("include_sangli_news") and content.get("sangli_news"):
        pools.append(list(content["sangli_news"])[:3])
    if sec_cfg.get("include_marathi_news") and content.get("marathi_news"):
        pools.append(list(content["marathi_news"])[:4])
    if sec_cfg.get("include_gorakhpur_up") and content.get("gorakhpur_up_news"):
        pools.append(list(content["gorakhpur_up_news"]))
    if sec_cfg.get("include_bollywood") and content.get("bollywood_news"):
        pools.append(list(content["bollywood_news"]))
    return pools


def build_structured_edition(
    config: GazetteConfig,
    target_date: dt.date,
    content: dict[str, Any],
    fetch_full_pages: bool = True,
) -> dict[str, Any]:
    """Build dynamic N-section edition with 4-stage editorial pipeline + <=4 Gemini text calls."""
    sections_spec = config.sections if config.sections else _default_sections_spec()
    seen_urls, seen_titles = (
        load_seen_keys(retention_days=config.dedupe_retention_days)
        if config.dedupe_enabled
        else (set(), set())
    )
    podcasts_map: dict[str, list[Any]] = content.get("podcasts_by_domain") or {}

    # Prepare Stage 1-3 inputs for all news sections (excluding personal_dashboard)
    news_inputs: list[dict[str, Any]] = []
    for spec in sections_spec:
        slug = str(spec.get("slug") or "section").strip()
        kind = str(spec.get("kind") or "news").strip().lower()
        if kind != "news" or slug == "personal_dashboard":
            continue
        title = str(spec.get("title") or slug.title()).strip()
        subtitle = str(spec.get("subtitle") or "").strip()
        story_limit = int(spec.get("stories") or 6)
        preserve_local = bool(spec.get("include_gorakhpur_up") or spec.get("include_sangli_news"))
        include_podcasts = bool(spec.get("include_podcasts", True)) and not preserve_local
        news_inputs.append(
            {
                "slug": slug,
                "title": title,
                "subtitle": subtitle,
                "stories_limit": story_limit,
                "raw_pools": _pools_for_section(spec, content),
                "podcasts": list(podcasts_map.get(slug) or []) if (config.podcasts_enabled and include_podcasts) else [],
                "preserve_local": preserve_local,
                "include_podcasts": include_podcasts,
            }
        )

    selected_by_slug, stage3_ai_used = select_section_stories(
        news_inputs,
        config,
        target_date=target_date,
        seen_urls=seen_urls,
        seen_titles=seen_titles,
    )

    sections: list[dict[str, Any]] = []
    for spec in sections_spec:
        slug = str(spec.get("slug") or "section").strip()
        title = str(spec.get("title") or slug.title()).strip()
        subtitle = str(spec.get("subtitle") or "").strip()
        kind = str(spec.get("kind") or "news").strip().lower()

        if kind == "leisure":
            leisure_data = {
                "story": _to_dict(content.get("story")),
                "quote": _to_dict(content.get("quote")),
                "word": _to_dict(content.get("word")),
                "history": _to_dict(content.get("history") or []),
                "jokes": _to_dict(content.get("jokes") or []),
                "brainteaser": _to_dict(content.get("brainteaser")),
                "morning_prompt": content.get("morning_prompt") or "",
            }
            story_title = (leisure_data.get("story") or {}).get("title") or "Short Read"
            sections.append(
                {
                    "slug": slug,
                    "title": title,
                    "subtitle": subtitle,
                    "hub_teaser": f'"{story_title}", Word of the Day, On This Day, Morning Laughs & Brainteaser.',
                    "kind": "leisure",
                    "articles": [],
                    "leisure": leisure_data,
                }
            )
            continue

        story_limit = int(spec.get("stories") or 6)
        picked = selected_by_slug.get(slug, []) if slug != "personal_dashboard" else []
        articles = [_normalize_article(it, slug, i + 1) for i, it in enumerate(picked)]
        sections.append(
            {
                "slug": slug,
                "title": title,
                "subtitle": subtitle,
                "hub_teaser": subtitle,
                "editorial_headline": f"Today in {title}",
                "editorial_paragraphs": [],
                "kind": "news",
                "stories_limit": story_limit,
                "articles": articles,
            }
        )

    # Step 1: Concurrently scrape clean full article text (disable old per-article Gemini call; llm_editor handles it!)
    no_ai_cfg = GazetteConfig(**{**config.__dict__, "ai_enabled": False})
    enrich_articles_for_kindle(sections, no_ai_cfg, fetch_full_pages=fetch_full_pages)

    # Step 2: Populate clean extractive fallbacks before running LLM editor
    for sec in sections:
        if sec.get("kind") != "news":
            continue
        arts = sec.get("articles") or []
        if arts:
            sec["hub_teaser"] = _clip_words("; ".join(a["title"] for a in arts[:2]), 22)
            fallback_paras = [
                f"{a['title']} ({a.get('source', '')}) — {a.get('short_hook', '')}" for a in arts[:4]
            ]
            sec["editorial_paragraphs"] = fallback_paras
            sec["digest"] = " ".join(fallback_paras)
            sec["digest_bullets"] = [
                {
                    "index": a["index"],
                    "title": a["title"],
                    "source": a.get("source", ""),
                    "takeaway": a.get("short_hook", ""),
                }
                for a in arts
            ]

    raw_brief = content.get("editors_brief")
    if isinstance(raw_brief, dict):
        brief_headline = raw_brief.get("headline") or f"Good Morning, {config.reader_name}"
        brief_body = raw_brief.get("body") or ""
    elif isinstance(raw_brief, str):
        brief_headline = f"Good Morning, {config.reader_name}"
        brief_body = raw_brief
    else:
        brief_headline = f"Good Morning, {config.reader_name}"
        brief_body = ""

    edition: dict[str, Any] = {
        "schema_version": 4,
        "date": target_date.isoformat(),
        "date_display": target_date.strftime("%A, %B %-d, %Y"),
        "title": config.title,
        "motto": config.motto,
        "reader_name": config.reader_name,
        "edition_label": config.edition_label,
        "weather": _to_dict(content.get("weather")),
        "secondary_weather": _to_dict(content.get("secondary_weather")),
        "stock_quotes": _to_dict(content.get("stock_quotes") or []),
        "editors_brief": {
            "headline": brief_headline,
            "body": brief_body,
            "paragraphs": [brief_body] if brief_body else [],
        },
        "sections": sections,
        "audio": None,
        "llm_call_count": 1 if stage3_ai_used else 0,
        "llm_enhanced": False,
    }

    # Step 3: Run Stage 4 batched Gemini LLM editor (<= 3 calls) for Page 1..5 prose
    edition["llm_enhanced"] = run_batched_llm_editor(config, edition)

    if config.dedupe_enabled:
        record_edition_seen(edition, retention_days=config.dedupe_retention_days)

    return edition


def save_structured_edition(edition: dict[str, Any], editions_dir: Path, reader_id: str | None = None) -> Path:
    editions_dir.mkdir(parents=True, exist_ok=True)
    suffix = f"-{reader_id}" if reader_id else ""
    out_path = editions_dir / f"morning-gazette-{edition['date']}{suffix}.json"
    out_path.write_text(json.dumps(edition, indent=2, ensure_ascii=False), encoding="utf-8")
    return out_path


def load_structured_edition(editions_dir: Path, date_str: str, reader_id: str | None = None) -> dict[str, Any] | None:
    suffix = f"-{reader_id}" if reader_id else ""
    path = editions_dir / f"morning-gazette-{date_str}{suffix}.json"
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and data.get("schema_version") in (2, 3, 4):
            data.setdefault("audio", None)
            for sec in data.get("sections") or []:
                for art in sec.get("articles") or []:
                    if isinstance(art, dict):
                        art.setdefault("why_selected", "")
                        art.setdefault("is_outside_bubble", False)
            return data
    except Exception:
        pass
    return None


def build_reader_edition(
    base_edition: dict[str, Any],
    reader_cfg: dict[str, Any],
    config: GazetteConfig,
) -> dict[str, Any]:
    """Slice a tailored edition for a specific reader from the shared master edition + their Personal Dashboard."""
    import copy
    from .personal_digest import build_personal_dashboard_section

    reader_id = str(reader_cfg.get("id") or "reader").strip().lower()
    reader_name = str(reader_cfg.get("name") or reader_id.title()).strip()
    wanted_slugs = [str(s).strip() for s in (reader_cfg.get("sections") or [])]

    by_slug = {s["slug"]: s for s in (base_edition.get("sections") or [])}
    reader_sections: list[dict[str, Any]] = []

    for slug in wanted_slugs:
        if slug == "personal_dashboard":
            personal_sec = build_personal_dashboard_section(
                config, reader_cfg, base_edition.get("date_display", base_edition["date"])
            )
            if personal_sec:
                reader_sections.append(personal_sec)
        elif slug in by_slug:
            reader_sections.append(copy.deepcopy(by_slug[slug]))

    if not reader_sections:
        reader_sections = copy.deepcopy(base_edition.get("sections") or [])

    ed = copy.deepcopy(base_edition)
    ed["reader_id"] = reader_id
    ed["reader_name"] = reader_name
    ed["kindle_email"] = reader_cfg.get("kindle_email") or ""
    ed["edition_label"] = f"{reader_name}'s Morning Edition"
    ed["sections"] = reader_sections
    return ed
