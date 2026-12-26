"""Black-box tests for edition_model (v2/v3/v4), EPUB 3 builder, and dashboard HTML rendering."""

from __future__ import annotations

import datetime as dt
import json
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

from morning_gazette import dashboard, edition_model, epub_builder
from morning_gazette.config import GazetteConfig


def _sample_v4_edition(date_str: str = "2026-12-24") -> dict[str, Any]:
    return {
        "schema_version": 4,
        "date": date_str,
        "date_display": "Thursday, December 24, 2026",
        "title": "THE MORNING GAZETTE",
        "motto": "All the News, Wit & Wonder",
        "reader_name": "Alex",
        "edition_label": "Morning Edition",
        "weather": {
            "location": "Austin, TX",
            "unit_symbol": "°C",
            "current_temp": 18,
            "condition": "Clear",
            "high": 22,
            "low": 11,
        },
        "secondary_weather": None,
        "stock_quotes": [
            {"symbol": "LRCX", "label": "Lam Research", "price": "$85.20", "change_pct": "+1.4%", "is_up": True}
        ],
        "editors_brief": {
            "headline": "Lithography & Grid Innovation Lead Today",
            "body": "Lead summary citing [[semiconductors:1]].",
            "paragraphs": ["Lead summary citing [[semiconductors:1]]."],
        },
        "sections": [
            {
                "slug": "semiconductors",
                "title": "Semiconductors & Chips",
                "subtitle": "Wafer fab equipment & chip research",
                "hub_teaser": "EUV milestones and paywalled wire check",
                "editorial_headline": "Etch Precision Meets Grid Demand",
                "editorial_paragraphs": ["Synthesis referencing [[1]] and [[2]]."],
                "kind": "news",
                "stories_limit": 3,
                "articles": [
                    {
                        "index": 1,
                        "uid": "semiconductors-1",
                        "title": "High-NA EUV Etch Process Improves Wafer Yield",
                        "box_headline": "High-NA EUV Etch Yield Boost",
                        "source": "SemiEngineering",
                        "url": "https://example.org/semi/1",
                        "resolved_url": "https://example.org/semi/1",
                        "short_hook": "New selective etch chemistry lowers defectivity.",
                        "summary_paragraphs": [
                            "Paragraph one on selective etch chemistry.",
                            "Paragraph two on wafer throughput metrics.",
                        ],
                        "corroborating_sources": [{"source": "IEEE Spectrum", "url": "https://example.org/ieee/1"}],
                        "tier": "tier_2_trade",
                        "full_text_allowed": True,
                        "is_wire_only": False,
                        "content_type": "article",
                        "why_selected": "Direct watchlist & core beat match",
                        "is_outside_bubble": False,
                    },
                    {
                        "index": 2,
                        "uid": "semiconductors-2",
                        "title": "WSJ: Foundry Capex Shift Faces Power Constraints",
                        "box_headline": "Foundry Capex Faces Power Limits",
                        "source": "WSJ",
                        "url": "https://example.org/wsj/2",
                        "resolved_url": "https://example.org/wsj/2",
                        "short_hook": "Substation queue delays industrial expansion.",
                        "summary_paragraphs": ["Substation interconnect queues slow industrial fab construction."],
                        "corroborating_sources": [],
                        "tier": "tier_1_primary",
                        "full_text_allowed": False,
                        "is_wire_only": True,
                        "content_type": "article",
                        "why_selected": "Outside bubble: power grid bottleneck perspective",
                        "is_outside_bubble": True,
                    },
                    {
                        "index": 3,
                        "uid": "semiconductors-3",
                        "title": "Asianometry: Immersion Lithography History",
                        "box_headline": "Immersion Lithography Deep Dive",
                        "source": "Asianometry",
                        "url": "https://example.org/pod/3",
                        "resolved_url": "https://example.org/pod/3",
                        "short_hook": "How water refraction pushed 193nm optics.",
                        "summary_paragraphs": ["Optical physics behind immersion scanners."],
                        "corroborating_sources": [],
                        "tier": "tier_1_primary",
                        "full_text_allowed": True,
                        "is_wire_only": False,
                        "content_type": "podcast_brief",
                        "podcast_brief": {
                            "podcast_name": "Asianometry",
                            "transcript_source": "youtube_captions",
                            "guest": "Host Solo",
                            "credibility": "Semiconductor history researcher",
                            "takeaways": ["Refractive index jump", "Bubble defect control", "Multi-patterning bridge"],
                            "verbatim_quote": "Immersion extended 193nm by a decade.",
                            "jump_timestamp": "04:15",
                            "jump_topic": "Refractive index physics",
                            "jump_url": "https://example.org/pod/3?t=255",
                        },
                        "why_selected": "Frontier podcast synthesis with primary takeaways",
                        "is_outside_bubble": False,
                    },
                ],
            },
            {
                "slug": "leisure",
                "title": "Morning Leisure",
                "subtitle": "Story, Word, Quote",
                "hub_teaser": "Morning short read and brainteaser",
                "kind": "leisure",
                "articles": [],
                "leisure": {
                    "story": {"title": "The Glass Blower", "byline": "Staff", "paragraphs": ["Once upon a morning."]},
                    "quote": {"text": "Simplicity is prerequisite for reliability.", "author": "Edsger Dijkstra"},
                    "word": {"word": "lucid", "part_of_speech": "adj.", "definition": "expressed clearly"},
                    "history": [{"year": 1947, "text": "Transistor demonstrated."}],
                    "jokes": [{"setup": "Why did the wafer smile?", "punchline": "It passed inspection."}],
                    "brainteaser": {"question": "What has keys but no locks?", "answer": "A keyboard."},
                },
            },
        ],
        "audio": None,
        "llm_enhanced": False,
    }


def test_edition_model_load_v2_v3_v4_and_build_v4(tmp_path: Path) -> None:
    # v2 and v3 backward-compatibility loading
    for ver in (2, 3):
        legacy = _sample_v4_edition(f"2026-12-2{ver}")
        legacy["schema_version"] = ver
        legacy.pop("audio", None)
        for art in legacy["sections"][0]["articles"]:
            art.pop("why_selected", None)
            art.pop("is_outside_bubble", None)
        p = tmp_path / f"morning-gazette-2026-12-2{ver}.json"
        p.write_text(json.dumps(legacy), encoding="utf-8")

        loaded = edition_model.load_structured_edition(tmp_path, f"2026-12-2{ver}")
        assert loaded is not None
        assert loaded["schema_version"] == ver
        assert loaded["audio"] is None
        assert loaded["sections"][0]["articles"][0]["why_selected"] == ""
        assert loaded["sections"][0]["articles"][0]["is_outside_bubble"] is False

    # v4 round-trip save & load
    v4 = _sample_v4_edition("2026-12-24")
    edition_model.save_structured_edition(v4, tmp_path)
    loaded_v4 = edition_model.load_structured_edition(tmp_path, "2026-12-24")
    assert loaded_v4 is not None
    assert loaded_v4["schema_version"] == 4
    assert loaded_v4["sections"][0]["articles"][1]["is_outside_bubble"] is True
    assert "Outside bubble" in loaded_v4["sections"][0]["articles"][1]["why_selected"]

    # Build v4 via build_structured_edition offline (ai_enabled=False, fetch_full_pages=False)
    cfg = GazetteConfig(
        reader_name="Reader",
        ai_enabled=False,
        dedupe_enabled=False,
        podcasts_enabled=False,
        sections=[
            {
                "slug": "tech_ai",
                "title": "Tech & AI",
                "subtitle": "Software and models",
                "kind": "news",
                "stories": 3,
                "topics": ["tech_ai"],
            }
        ],
    )
    content = {
        "weather": {"location": "Austin", "current_temp": 18, "condition": "Clear", "high": 22, "low": 10},
        "secondary_weather": None,
        "stock_quotes": [],
        "editors_brief": {"headline": "Brief", "body": "Body"},
        "news": {
            "Tech & AI": [
                {
                    "title": "Open Compiler Speeds Up Inference",
                    "source": "Ars Technica",
                    "url": "https://example.org/ars/1",
                    "summary": "Compiler passes cut memory overhead.",
                    "tier": "tier_1_primary",
                    "full_text_allowed": True,
                },
                {
                    "title": "WSJ: Enterprise Software Budgets Tighten",
                    "source": "WSJ",
                    "url": "https://example.org/wsj/2",
                    "summary": "CIO survey points to slower seat growth.",
                    "tier": "tier_1_primary",
                    "full_text_allowed": False,
                },
                {
                    "title": "Ocean Cable Sensors Map Tectonic Plates",
                    "source": "Quanta Magazine",
                    "url": "https://example.org/quanta/3",
                    "summary": "Subsea fiber telemetry detects micro-quakes.",
                    "tier": "tier_1_primary",
                    "full_text_allowed": True,
                },
            ]
        },
        "reserve_news": {},
        "story": {"title": "Short", "paragraphs": ["Text"]},
        "quote": {"text": "Q", "author": "A"},
        "word": {"word": "test"},
        "history": [],
        "jokes": [],
        "brainteaser": {"question": "Q?", "answer": "A"},
    }
    built = edition_model.build_structured_edition(cfg, dt.date(2026, 12, 24), content, fetch_full_pages=False)
    assert built["schema_version"] == 4
    assert built["audio"] is None
    arts = built["sections"][0]["articles"]
    assert len(arts) == 3
    assert sum(1 for a in arts if a["is_outside_bubble"]) == 1
    assert all(a["why_selected"] for a in arts)
    assert any(a["is_wire_only"] for a in arts)


def test_epub_builder_creates_valid_epub3_with_badges_and_why_selected(tmp_path: Path) -> None:
    edition = _sample_v4_edition("2026-12-24")
    epub_path = tmp_path / "test-edition.epub"
    out = epub_builder.build_epub_from_edition(edition, epub_path)
    assert out.exists()

    with zipfile.ZipFile(out, "r") as zf:
        names = zf.namelist()
        assert names[0] == "mimetype"
        mimetype_info = zf.getinfo("mimetype")
        assert mimetype_info.compress_type == zipfile.ZIP_STORED
        assert zf.read("mimetype") == b"application/epub+zip"

        for required in (
            "META-INF/container.xml",
            "OEBPS/content.opf",
            "OEBPS/nav.xhtml",
            "OEBPS/toc.ncx",
            "OEBPS/p1_front.xhtml",
            "OEBPS/p2_hub.xhtml",
            "OEBPS/sec_semiconductors.xhtml",
            "OEBPS/sec_leisure.xhtml",
        ):
            assert required in names

        sec_html = zf.read("OEBPS/sec_semiconductors.xhtml").decode("utf-8")
        assert "OUTSIDE YOUR BUBBLE" in sec_html
        assert "Why Selected:" in sec_html
        assert "Outside bubble: power grid bottleneck perspective" in sec_html
        assert "WIRE" in sec_html
        assert "3 Frontier Takeaways" in sec_html

        # Strict XML well-formedness check required by Amazon Send-to-Kindle EPUB 3 parser
        for name in names:
            if name.endswith((".xhtml", ".xml", ".opf", ".ncx")):
                raw = zf.read(name)
                ET.fromstring(raw)
                text = raw.decode("utf-8")
                assert "cellspacing=" not in text
                assert "cellpadding=" not in text


def test_epub_builder_distinct_reader_identifiers_and_html_entities(tmp_path: Path) -> None:
    ed_a = _sample_v4_edition("2026-12-24")
    ed_a["reader_id"] = "alex"
    ed_a["reader_name"] = "Alex"

    ed_b = _sample_v4_edition("2026-12-24")
    ed_b["reader_id"] = "morgan"
    ed_b["reader_name"] = "Morgan"

    p_a = epub_builder.build_epub_from_edition(ed_a, tmp_path / "alex.epub")
    p_b = epub_builder.build_epub_from_edition(ed_b, tmp_path / "morgan.epub")

    with zipfile.ZipFile(p_a) as zf_a, zipfile.ZipFile(p_b) as zf_b:
        opf_a = ET.fromstring(zf_a.read("OEBPS/content.opf"))
        opf_b = ET.fromstring(zf_b.read("OEBPS/content.opf"))
        ns = {"dc": "http://purl.org/dc/elements/1.1/"}
        id_a = opf_a.findtext(".//dc:identifier", namespaces=ns)
        id_b = opf_b.findtext(".//dc:identifier", namespaces=ns)
        title_a = opf_a.findtext(".//dc:title", namespaces=ns)
        title_b = opf_b.findtext(".//dc:title", namespaces=ns)
        assert id_a and id_b and id_a != id_b
        assert title_a and "Alex" in title_a
        assert title_b and "Morgan" in title_b

    # HTML-to-EPUB path must also convert HTML4 named entities into strict-XML numeric refs
    sample_html = tmp_path / "morning-gazette-2026-12-24.html"
    sample_html.write_text(
        "<html><body><p>Hello&nbsp;world &mdash; A &middot; B &amp; C</p></body></html>",
        encoding="utf-8",
    )
    html_epub = epub_builder.build_epub_from_html(sample_html, tmp_path / "from-html.epub")
    with zipfile.ZipFile(html_epub) as zf:
        for name in zf.namelist():
            if name.endswith((".xhtml", ".xml", ".opf", ".ncx")):
                ET.fromstring(zf.read(name))


def test_dashboard_page4_and_page5_html_rendering() -> None:
    edition = _sample_v4_edition("2026-12-24")

    p4_html = dashboard._render_page4_stories_grid(edition, "semiconductors", page_num=1, kindle=False)
    assert "OUTSIDE YOUR BUBBLE" in p4_html
    assert "Why selected:" in p4_html
    assert "Outside bubble: power grid bottleneck perspective" in p4_html
    assert "WIRE" in p4_html
    assert "PODCAST BRIEF" in p4_html

    # Page 5 on outside-bubble + wire-only story (#2)
    p5_wire = dashboard._render_page5_article(edition, "semiconductors", 2, kindle=False)
    assert "OUTSIDE YOUR BUBBLE" in p5_wire
    assert "Why selected:" in p5_wire
    assert "Outside bubble: power grid bottleneck perspective" in p5_wire
    assert "Paywalled Outlet" in p5_wire
    assert "Clean Reader View" not in p5_wire

    # Page 5 on open-access story (#1)
    p5_open = dashboard._render_page5_article(edition, "semiconductors", 1, kindle=False)
    assert "Clean Reader View" in p5_open
    assert "Also Covered By:" in p5_open

    # Page 5 on podcast brief (#3)
    p5_pod = dashboard._render_page5_article(edition, "semiconductors", 3, kindle=False)
    assert "3 Frontier Takeaways" in p5_pod
    assert "04:15" in p5_pod
