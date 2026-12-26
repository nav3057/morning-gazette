"""Tests for Layer 1 private local history learner and CLI command."""

from __future__ import annotations

import datetime as dt
import json
import sqlite3
from pathlib import Path

from morning_gazette.cli import main as cli_main
from morning_gazette.history_learner import (
    is_sensitive_entry,
    learn_from_local_history,
    read_sqlite_history,
)


def test_sensitive_entry_filter() -> None:
    assert is_sensitive_entry("https://mail.google.com/mail/u/0/#inbox", "Inbox (5)")
    assert is_sensitive_entry("https://secure.chase.com/web/auth", "Chase")
    assert is_sensitive_entry("http://localhost:8091/", "Gazette")
    assert is_sensitive_entry("http://192.168.1.15:4173/", "Local")
    assert is_sensitive_entry("https://www.google.com/search?q=secret", "Google Search")
    assert not is_sensitive_entry("https://semiengineering.com/high-na-euv/", "High-NA EUV Scaling")


def test_read_chromium_sqlite_and_learn_report(tmp_path: Path) -> None:
    db = tmp_path / "History"
    conn = sqlite3.connect(db)
    conn.execute(
        "CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER)"
    )
    now_unix = dt.datetime.now(dt.timezone.utc).timestamp()
    webkit_now = int((now_unix + 11644473600) * 1_000_000)

    rows = [
        ("https://semiengineering.com/euv", "ASML High-NA EUV Roadmap for TSMC & NVIDIA", 5, webkit_now),
        ("https://www.statnews.com/crispr", "CRISPR Clinical Trial Breakthrough", 3, webkit_now),
        ("https://www.mercurynews.com/san-jose-transit", "San Jose Caltrain Expansion", 2, webkit_now),
        ("https://www.stanford.edu/alumni", "Stanford University Engineering Alumni", 2, webkit_now),
        ("https://www.lamresearch.com/news", "Lam Research Wafer Fab Tech", 2, webkit_now),
        ("https://mail.google.com/mail/u/0/", "Inbox (99)", 10, webkit_now),
        ("https://secure.chase.com/login", "Sign In", 4, webkit_now),
    ]
    conn.executemany(
        "INSERT INTO urls (url, title, visit_count, last_visit_time) VALUES (?, ?, ?, ?)",
        rows,
    )
    conn.commit()
    conn.close()

    entries = read_sqlite_history(db, kind="chromium", days=30)
    assert len(entries) == 7

    report = learn_from_local_history(file_path=db, days=30)
    assert report.total_scanned == 7
    assert report.filtered_private_count == 2
    assert report.kept_count == 5
    domains = [d["domain"] for d in report.top_domains]
    assert "semiconductors" in domains
    assert "biotech_medicine" in domains
    assert "ASML" in report.boost_entities
    assert "San Jose, CA" in report.detected_cities
    assert "Stanford University" in report.detected_alma_mater
    assert "Lam Research" in report.detected_institutions
    # Zero raw URLs leaked into YAML snippet
    assert "mail.google.com" not in report.yaml_snippet
    assert "chase.com" not in report.yaml_snippet


def test_cli_learn_history_json_on_bookmarks_file(tmp_path: Path, capsys) -> None:
    bm = tmp_path / "bookmarks.html"
    bm.write_text(
        """<!DOCTYPE NETSCAPE-Bookmark-file-1>
        <A HREF="https://canarymedia.com/grid-battery">Grid Scale Battery Storage Boom</A>
        <A HREF="https://espncricinfo.com/india-test">India Cricket Match Analysis</A>
        <A HREF="https://secure.chase.com/dashboard">Chase Bank Statement</A>
        """,
        encoding="utf-8",
    )
    rc = cli_main(["learn-history", "--file", str(bm), "--json"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["total_scanned"] == 3
    assert out["filtered_private_count"] == 1
    domains = [d["domain"] for d in out["top_domains"]]
    assert "climate_energy" in domains
    assert "sports" in domains
