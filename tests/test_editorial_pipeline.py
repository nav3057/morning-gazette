"""Black-box tests for the 4-stage editorial pipeline (Stages 1-4) and paywall rules."""

from __future__ import annotations

import datetime as dt
from typing import Any

import pytest

from morning_gazette import editorial_pipeline as ep
from morning_gazette import llm_editor
from morning_gazette.config import GazetteConfig


def _make_config(**overrides: Any) -> GazetteConfig:
    defaults = dict(
        title="THE MORNING GAZETTE",
        reader_name="Reader",
        ai_enabled=False,
        gemini_api_key=None,
        interests=["semiconductor", "euv", "lithography"],
        stocks_watchlist=["LRCX", "ASML", "NVDA"],
        podcasts_enabled=True,
        podcasts_max_per_section=1,
        dedupe_enabled=True,
        dedupe_retention_days=14,
    )
    defaults.update(overrides)
    return GazetteConfig(**defaults)


def _item(
    idx: int,
    title: str,
    source: str = "SemiEngineering",
    tier: str = "tier_2_trade",
    days_ago: int = 0,
    ref_date: dt.date = dt.date(2026, 12, 24),
    content_type: str = "article",
    full_text_allowed: bool = True,
    summary: str = "Technical update on wafer processing and tool throughput.",
    url: str | None = None,
    category: str = "Semiconductors",
) -> dict[str, Any]:
    pub_dt = dt.datetime.combine(ref_date - dt.timedelta(days=days_ago), dt.time(10, 0), tzinfo=dt.timezone.utc)
    return {
        "title": title,
        "source": source,
        "url": url or f"https://example.com/{source.lower().replace(' ', '_')}/{idx}",
        "summary": summary,
        "category": category,
        "published_at": pub_dt.isoformat().replace("+00:00", "Z"),
        "tier": tier,
        "full_text_allowed": full_text_allowed,
        "content_type": content_type,
    }


def test_stage1_dedup_freshness_clustering_and_publisher_cap() -> None:
    ref = dt.date(2026, 12, 24)
    seen_urls = {"example.com/seen/99"}
    seen_titles = {"alreadyseenchipstory"}

    pool = [
        # Seen by URL and seen by title -> dropped when fresh items exist
        _item(99, "Fresh Headline With Seen URL", url="https://example.com/seen/99", ref_date=ref),
        _item(98, "Already Seen Chip Story", ref_date=ref),
        # Stale (>7 days) article -> dropped; stale 10d paper -> retained
        _item(97, "Old Stale Article Ten Days", days_ago=10, ref_date=ref),
        _item(96, "Ten Day Old Primary Research Paper", source="arXiv", tier="tier_1_primary", days_ago=10, content_type="paper", ref_date=ref),
        # Duplicate event across two sources -> clustered with corroborating_sources
        _item(1, "ASML Ships High-NA EUV Lithography Scanner To TSMC Fab", source="Ars Technica", tier="tier_1_primary", ref_date=ref),
        _item(2, "TSMC Receives ASML High-NA EUV Lithography Scanner", source="Tom's Hardware", tier="tier_2_trade", ref_date=ref),
        # 4 stories from same publisher -> capped at 2 when enough unique publishers exist
        _item(3, "Alpha Fab Expands Etch Tool Fleet", source="RepeatPub", ref_date=ref),
        _item(4, "Beta Foundry Orders Deposition Systems", source="RepeatPub", ref_date=ref),
        _item(5, "Gamma Packaging Plant Opens Cleanroom", source="RepeatPub", ref_date=ref),
        _item(6, "Delta Metrology Upgrade Cuts Defects", source="RepeatPub", ref_date=ref),
        # Additional distinct publishers
        _item(7, "Unique Publisher Five Semiconductor Packaging", source="PubFive", ref_date=ref),
        _item(8, "Unique Publisher Six Photonic Interconnects", source="PubSix", ref_date=ref),
        _item(9, "Unique Publisher Seven Silicon Carbide Wafers", source="PubSeven", ref_date=ref),
    ]

    clusters = ep.stage1_hygiene_and_cluster(
        [pool],
        seen_urls=seen_urls,
        seen_titles=seen_titles,
        target_date=ref,
        target_count=6,
    )

    titles = [c["title"] for c in clusters]
    assert "Fresh Headline With Seen URL" not in titles
    assert "Already Seen Chip Story" not in titles
    assert "Old Stale Article Ten Days" not in titles
    assert "Ten Day Old Primary Research Paper" in titles

    # Clustered event must carry corroboration and only appear once
    euv_items = [c for c in clusters if "High-NA" in c["title"]]
    assert len(euv_items) == 1
    assert euv_items[0]["corrob_count"] == 2
    assert len(euv_items[0]["corroborating_sources"]) == 1

    # Publisher cap <= 2 per primary source
    repeat_count = sum(1 for c in clusters if c["source"] == "RepeatPub")
    assert repeat_count <= 2


def test_stage2_scoring_ranks_higher_signal_and_outside_bubble() -> None:
    ref = dt.date(2026, 12, 24)
    cfg = _make_config()

    high_signal = _item(
        1,
        "LRCX and ASML EUV Etch Breakthrough Boosts Yield",
        source="IEEE Spectrum",
        tier="tier_1_primary",
        days_ago=0,
        ref_date=ref,
        summary="Semiconductor lithography and Lam Research etch system gains.",
    )
    high_signal["corrob_count"] = 3
    high_signal["corroborating_sources"] = [{"source": "A"}, {"source": "B"}]

    low_signal = _item(
        2,
        "Minor Regional Warehouse Logistics Update",
        source="WireNote",
        tier="tier_3_wire",
        days_ago=5,
        ref_date=ref,
        summary="Routine shipping lane adjustment in coastal port.",
    )
    low_signal["corrob_count"] = 1

    outside_paper = _item(
        3,
        "Deep-Sea Geothermal Mineral Catalysts Alter Ocean Chemistry",
        source="Nature",
        tier="tier_1_primary",
        days_ago=1,
        content_type="paper",
        ref_date=ref,
        summary="Foundational marine geochemistry observation beyond chip supply chains.",
    )

    finalists = ep.stage2_score_finalists(
        [low_signal, outside_paper, high_signal],
        cfg,
        {"slug": "semiconductors", "title": "Semiconductors", "subtitle": "Chipmaking"},
        target_date=ref,
        finalists_limit=18,
    )

    assert len(finalists) == 3
    assert finalists[0]["title"] == high_signal["title"]
    assert finalists[0]["editorial_score"] > finalists[-1]["editorial_score"]
    # Outside bubble score should reward low watchlist overlap + tier_1 paper
    by_title = {f["title"]: f for f in finalists}
    assert by_title[outside_paper["title"]]["outside_bubble_score"] > by_title[high_signal["title"]]["outside_bubble_score"]
    assert all(f["cand_id"].startswith("semiconductors_c") for f in finalists)


def test_stage3_enforces_outside_bubble_why_selected_publisher_cap_and_exclusions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ref = dt.date(2026, 12, 24)
    cfg = _make_config(ai_enabled=True, gemini_api_key="test-dummy-key")

    call_log: list[str] = []

    def fake_call_gemini(_cfg: GazetteConfig, prompt: str) -> dict[str, Any]:
        call_log.append(prompt)
        # Deliberately misbehave: try to pick 3 from SamePub, omit is_outside_bubble, and omit why_selected on one item
        return {
            "sections": {
                "semiconductors": {
                    "selected": [
                        {"cand_id": "semiconductors_c1", "is_outside_bubble": False, "why_selected": "Core etch supply milestone"},
                        {"cand_id": "semiconductors_c2", "is_outside_bubble": False, "why_selected": ""},
                        {"cand_id": "semiconductors_c3", "is_outside_bubble": False, "why_selected": "Third SamePub attempt"},
                        {"cand_id": "semiconductors_c4", "is_outside_bubble": False, "why_selected": "Watchlist match"},
                        {"cand_id": "semiconductors_c5", "is_outside_bubble": False, "why_selected": "Fab capacity signal"},
                        {"cand_id": "semiconductors_c6", "is_outside_bubble": False, "why_selected": "Packaging trend"},
                    ]
                }
            }
        }

    monkeypatch.setattr(llm_editor, "_call_gemini_json", fake_call_gemini)

    semis_pool = [
        _item(1, "SamePub Chip Etch Breakthrough One", source="SamePub", tier="tier_1_primary", ref_date=ref),
        _item(2, "SamePub Foundry Metrology Two", source="SamePub", tier="tier_1_primary", ref_date=ref),
        _item(3, "SamePub Wafer Yield Three", source="SamePub", tier="tier_1_primary", ref_date=ref),
        _item(4, "PubA EUV Lithography Optics Advance", source="PubA", tier="tier_1_primary", ref_date=ref),
        _item(5, "PubB Advanced Packaging Substrate Shift", source="PubB", tier="tier_2_trade", ref_date=ref),
        _item(6, "PubC Silicon Photonics Data Center Link", source="PubC", tier="tier_2_trade", ref_date=ref),
        _item(7, "PubD Grid Scale Copper Recycling Policy", source="PubD", tier="tier_1_primary", ref_date=ref, summary="Macro industrial materials circularity shift."),
        _item(8, "PubE Thermal Interface Polymers", source="PubE", tier="tier_2_trade", ref_date=ref),
    ]
    local_pool = [
        _item(10, "Local Hyperlocal Ward Water Project", source="KhaddaLocal", category="Khadda", ref_date=ref),
        _item(11, "District Highway Expansion Approved", source="GorakhpurWire", category="Gorakhpur", ref_date=ref),
        _item(12, "State Industrial Corridor Policy Update", source="UPDaily", category="UP", ref_date=ref),
    ]
    local_podcasts = [
        _item(99, "Global AI Podcast Episode", source="TechPod", content_type="podcast_brief", ref_date=ref)
    ]

    selected_map, ai_used = ep.select_section_stories(
        [
            {
                "slug": "personal_dashboard",
                "title": "Personal Dashboard",
                "stories_limit": 4,
                "raw_pools": [[_item(50, "Private Package Delivery Notice", source="Mail", ref_date=ref)]],
            },
            {
                "slug": "semiconductors",
                "title": "Semiconductors",
                "stories_limit": 6,
                "raw_pools": [semis_pool],
            },
            {
                "slug": "gorakhpur_up",
                "title": "Gorakhpur & UP",
                "stories_limit": 3,
                "preserve_local": True,
                "raw_pools": [local_pool],
                "podcasts": local_podcasts,
            },
        ],
        cfg,
        target_date=ref,
    )

    assert ai_used is True
    assert len(call_log) == 1  # Strictly 1 Managing Editor call across all news sections
    assert "personal_dashboard" not in selected_map

    semis_selected = selected_map["semiconductors"]
    assert len(semis_selected) == 6
    assert sum(1 for a in semis_selected if a["is_outside_bubble"]) == 1
    assert all(a["why_selected"].strip() for a in semis_selected)
    assert sum(1 for a in semis_selected if a["source"] == "SamePub") <= 2

    # preserve_local preserves local tier ordering, skips podcast injection, still sets why_selected + 1 outside bubble
    local_selected = selected_map["gorakhpur_up"]
    assert len(local_selected) == 3
    assert local_selected[0]["source"] == "KhaddaLocal"
    assert all(a.get("content_type") != "podcast_brief" for a in local_selected)
    assert sum(1 for a in local_selected if a["is_outside_bubble"]) == 1
    assert all(a["why_selected"].strip() for a in local_selected)


def test_stage4_budget_and_paywall_wire_only_rule(monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _make_config(ai_enabled=True, gemini_api_key="test-dummy-key")
    gemini_calls = {"count": 0}

    def fake_gemini(_cfg: GazetteConfig, prompt: str) -> dict[str, Any]:
        gemini_calls["count"] += 1
        if "PAGE 1" in prompt:
            return {
                "front_headline": "Chips, Markets & Frontier Science",
                "front_paragraphs": ["Paragraph one [[sec_0:1]].", "Paragraph two [[sec_1:1]]."],
            }
        # Simulate batched section response returning 3 paragraphs even for is_wire_only
        out_secs: dict[str, Any] = {}
        for i in range(7):
            slug = f"sec_{i}"
            if slug in prompt:
                out_secs[slug] = {
                    "hub_teaser": "Teaser for section",
                    "editorial_headline": "Section Headline",
                    "editorial_paragraphs": ["Editorial para 1 [[1]].", "Editorial para 2 [[2]]."],
                    "articles": [
                        {
                            "index": 1,
                            "box_headline": "Paywalled Story Headline",
                            "box_hook": "Concise wire pointer hook.",
                            "one_pager_paragraphs": [
                                "Verified single sentence wire summary from teaser only.",
                                "Extra paragraph that MUST NOT survive for wire_only.",
                                "Third paragraph that MUST NOT survive for wire_only.",
                            ],
                        },
                        {
                            "index": 2,
                            "box_headline": "Open Access Story",
                            "box_hook": "Open access hook.",
                            "one_pager_paragraphs": [
                                "Open paragraph one.",
                                "Open paragraph two.",
                                "Open paragraph three.",
                            ],
                        },
                    ],
                }
        return {"sections": out_secs}

    monkeypatch.setattr(llm_editor, "_call_gemini_json", fake_gemini)

    sections = []
    for i in range(7):
        sections.append(
            {
                "slug": f"sec_{i}",
                "title": f"Section {i}",
                "kind": "news",
                "editorial_headline": "",
                "editorial_paragraphs": [],
                "articles": [
                    {
                        "index": 1,
                        "title": "WSJ Exclusive Paywall Wire Item",
                        "source": "WSJ",
                        "is_wire_only": True,
                        "is_outside_bubble": True,
                        "why_selected": "Outside bubble: macro market context",
                        "content_type": "article",
                        "rss_summary": "Short verified teaser.",
                        "summary_paragraphs": ["Short verified teaser."],
                        "reader_paragraphs": [],
                    },
                    {
                        "index": 2,
                        "title": "Ars Technica Open Article",
                        "source": "Ars Technica",
                        "is_wire_only": False,
                        "is_outside_bubble": False,
                        "why_selected": "Primary technical coverage",
                        "content_type": "article",
                        "rss_summary": "Detailed open text.",
                        "summary_paragraphs": ["Detailed open text."],
                        "reader_paragraphs": ["Full open paragraph text."],
                    },
                ],
            }
        )

    edition = {
        "date": "2026-12-24",
        "date_display": "Thursday, December 24, 2026",
        "weather": {"location": "San Jose", "current_temp": 14, "condition": "Clear"},
        "secondary_weather": {"location": "Sangli", "current_temp": 24, "condition": "Sunny"},
        "stock_quotes": [],
        "editors_brief": {"headline": "", "body": "", "paragraphs": []},
        "sections": sections,
        "llm_call_count": 1,  # Simulate 1 Stage 3 Managing Editor call already executed
    }

    ok = llm_editor.run_batched_llm_editor(cfg, edition, max_calls=3)
    assert ok is True
    assert gemini_calls["count"] <= 3
    assert edition["llm_call_count"] <= 4

    # Check Stage 4 preserved Stage 3 metadata and enforced 1-line paywall wire rule
    art_wire = edition["sections"][0]["articles"][0]
    assert art_wire["is_outside_bubble"] is True
    assert art_wire["why_selected"] == "Outside bubble: macro market context"
    assert len(art_wire["summary_paragraphs"]) == 1
    assert art_wire["word_count"] <= 42

    art_open = edition["sections"][0]["articles"][1]
    assert len(art_open["summary_paragraphs"]) == 3
