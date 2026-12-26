"""Red-team security regression tests for Layer 1 Python modules (SSRF, XSS, open redirect, path traversal)."""

from __future__ import annotations

from pathlib import Path

from morning_gazette.article_reader import _is_safe_public_url, fetch_clean_article
from morning_gazette.citations import _safe_http_url as cite_safe_url
from morning_gazette.citations import render_cited_paragraphs
from morning_gazette.dashboard import (
    _resolve_audio_file,
    _safe_http_url as dash_safe_url,
    _safe_local_redirect,
)
from morning_gazette.epub_builder import _safe_http_url as epub_safe_url


def test_ssrf_blocks_private_loopback_link_local_and_non_http_urls() -> None:
    blocked = [
        "http://127.0.0.1:8091/api/feedback",
        "http://localhost:8091/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/admin",
        "http://192.168.0.20:8091/",
        "http://[::1]:8091/",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "",
    ]
    for u in blocked:
        assert _is_safe_public_url(u) is False, f"SSRF guard failed to block {u!r}"
        paras, meta, final_url = fetch_clean_article(u)
        assert paras == [] and meta == "" and final_url == ""


def test_audio_file_resolver_blocks_path_traversal(tmp_path: Path) -> None:
    editions_dir = tmp_path / "editions"
    editions_dir.mkdir()
    secret_file = tmp_path / "secret.env"
    secret_file.write_text("GEMINI_API_KEY=secret", encoding="utf-8")

    malicious_editions = [
        {"date": "2026-12-25", "audio": {"file_path": str(secret_file)}},
        {"date": "2026-12-25", "audio": {"file_path": "../secret.env"}},
        {"date": "2026-12-25", "audio": {"file_path": "/etc/passwd"}},
    ]
    for ed in malicious_editions:
        assert _resolve_audio_file("2026-12-25", editions_dir=editions_dir, edition=ed) is None

    # Legitimate audio inside editions_dir resolves normally
    legit = editions_dir / "morning-gazette-2026-12-25-nav.mp3"
    legit.write_bytes(b"\xff\xfb\x90\x00" + b"\x00" * 100)
    resolved = _resolve_audio_file(
        "2026-12-25",
        reader_id="nav",
        editions_dir=editions_dir,
        edition={"date": "2026-12-25", "audio": {"file_path": str(legit), "mime_type": "audio/mpeg"}},
    )
    assert resolved is not None and resolved[0] == legit.resolve()


def test_dashboard_open_redirect_and_crlf_injection_blocked() -> None:
    assert _safe_local_redirect("/edition/2026-12-25?reader=nav") == "/edition/2026-12-25?reader=nav"
    for bad in (
        "https://evil.example/phish",
        "http://evil.example/",
        "//evil.example/phish",
        "/foo\r\nSet-Cookie: evil=1",
        "/foo\nLocation: https://evil.example",
        "javascript:alert(1)",
        "",
    ):
        assert _safe_local_redirect(bad) == "/feedback", f"Failed to neutralize redirect {bad!r}"


def test_url_sanitizers_strip_javascript_and_data_schemes_across_renderers() -> None:
    for fn in (dash_safe_url, cite_safe_url, epub_safe_url):
        assert fn("https://example.com/story") == "https://example.com/story"
        assert fn("http://example.com/story") == "http://example.com/story"
        assert fn("javascript:alert(1)") == ""
        assert fn("JAVASCRIPT:alert(1)") == ""
        assert fn("data:text/html,<script>alert(1)</script>") == ""
        assert fn("vbscript:msgbox(1)") == ""

    # Citation renderer must not emit javascript: hrefs
    edition = {
        "date": "2026-12-25",
        "sections": [
            {
                "slug": "tech_ai",
                "title": "AI",
                "kind": "news",
                "articles": [
                    {
                        "index": 1,
                        "title": "Test Story",
                        "box_headline": "Test Story",
                        "source": "EvilFeed",
                        "url": "javascript:alert(1)",
                        "corroborating_sources": [{"source": "Other", "url": "data:text/html,xss"}],
                    }
                ],
            }
        ],
    }
    _, sources_html = render_cited_paragraphs(["Lead claim [[1]]."], edition, mode="web", current_slug="tech_ai")
    assert "javascript:" not in sources_html.lower()
    assert "data:text/html" not in sources_html.lower()
