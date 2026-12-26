"""Black-box tests for scripts/build_public_pool.py, size budget, schema validation, and PII guard."""

from __future__ import annotations

import gzip
import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from jsonschema import Draft202012Validator, FormatChecker

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BUILD_POOL_PATH = PROJECT_ROOT / "scripts" / "build_public_pool.py"
DAILY_POOL_SCHEMA_PATH = PROJECT_ROOT / "registries" / "schema" / "daily_pool.schema.json"


def _load_build_public_pool():
    spec = importlib.util.spec_from_file_location("build_public_pool", BUILD_POOL_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["build_public_pool"] = mod
    spec.loader.exec_module(mod)
    return mod


def test_scrub_text_and_pii_guard_rejects_and_allows_cities(tmp_path: Path) -> None:
    bpp = _load_build_public_pool()

    raw = (
        "<p>Contact <a href='mailto:alice@example.com'>alice@example.com</a> "
        "or check /Users/alice/private/key.txt and C:\\Users\\bob\\notes.txt</p>"
    )
    scrubbed = bpp.scrub_text(raw)
    assert "<p>" not in scrubbed
    assert "alice@example.com" not in scrubbed
    assert "/Users/alice" not in scrubbed
    assert "C:\\Users\\bob" not in scrubbed
    assert "[redacted]" in scrubbed
    assert "[redacted-path]" in scrubbed

    # Guard must NOT false-positive on public city names like San Jose or Sangli
    clean_payload = json.dumps({"city": "San Jose, CA", "secondary": "Sangli, IN", "title": "Tech News"})
    assert bpp.run_pii_and_secret_guard(clean_payload, project_root=tmp_path) == []

    # Guard MUST reject emails, local paths, and secret token patterns
    assert bpp.run_pii_and_secret_guard('{"email": "user@example.org"}', project_root=tmp_path)
    assert bpp.run_pii_and_secret_guard('{"path": "/Users/testuser/secrets"}', project_root=tmp_path)
    assert bpp.run_pii_and_secret_guard('{"key": "' + "AIza" + 'SyD1234567890abcdefghij"}', project_root=tmp_path)
    assert bpp.run_pii_and_secret_guard('{"key": "' + "sk-" + '1234567890abcdef1234"}', project_root=tmp_path)
    assert bpp.run_pii_and_secret_guard('{"key": "' + "ghp_" + '1234567890abcdefghij123456"}', project_root=tmp_path)

    # Guard MUST also reject sensitive reader emails configured in local config.yaml
    cfg_dir = tmp_path / "proj"
    cfg_dir.mkdir()
    (cfg_dir / "config.yaml").write_text(
        "readers:\n  - id: r1\n    gmail_address: private.reader@example.net\n    kindle_email: reader.kindle@example.com\n",
        encoding="utf-8",
    )
    assert bpp.run_pii_and_secret_guard('{"leak": "private.reader@example.net"}', project_root=cfg_dir)
    assert bpp.run_pii_and_secret_guard('{"city": "San Jose"}', project_root=cfg_dir) == []


def test_build_public_pool_offline_schema_scrubbing_and_size_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bpp = _load_build_public_pool()

    def fake_fetch_public_feed(feed: Any, topic_key: str, domain: str, timeout: float):
        item = {
            "title": f"{feed.name} covers {domain} update",
            "source": feed.name,
            "url": f"https://example.org/{feed.id}/story-1",
            "domain": domain,
            "topic_key": topic_key,
            "tier": feed.tier,
            "full_text_allowed": bool(feed.full_text_allowed),
            "content_type": "paper" if feed.kind in ("arxiv", "biorxiv", "pubmed") else "article",
            "lang": feed.lang,
            "published_at": "2026-12-24T10:00:00Z",
            "snippet": bpp.scrub_text(
                f"<p>Clean summary for {feed.name} mentioning San Jose and leak@example.com /Users/fake/path</p>"
            ),
        }
        return feed.id, True, [item], ""

    def fake_fetch_one_podcast(pod: Any, today: Any, seen_urls: set, seen_titles: set):
        return SimpleNamespace(
            podcast_id=pod.id,
            podcast_name=pod.name,
            title=f"{pod.name} Frontier Episode",
            url=f"https://example.org/podcasts/{pod.id}/ep1",
            domains=pod.domains,
            tier=pod.tier,
            published_at="2026-12-24T08:00:00Z",
            transcript_source="show_notes",
            transcript_text="Clean podcast summary with guest insights and no PII.",
            youtube_video_id="",
            audio_url="",
        )

    monkeypatch.setattr(bpp, "_fetch_public_feed", fake_fetch_public_feed)
    monkeypatch.setattr(bpp, "_fetch_one_podcast", fake_fetch_one_podcast)

    out_pool = tmp_path / "daily_pool.json"
    out_cat = tmp_path / "sources_catalog.json"
    summary = bpp.build_public_pool(output_path=out_pool, catalog_output_path=out_cat, max_workers=4, timeout=2.0)

    assert out_pool.exists()
    assert out_cat.exists()
    assert summary["gzip_bytes"] < 512_000

    pool_text = out_pool.read_text(encoding="utf-8")
    assert "leak@example.com" not in pool_text
    assert "/Users/fake/path" not in pool_text

    pool_data = json.loads(pool_text)
    schema = json.loads(DAILY_POOL_SCHEMA_PATH.read_text(encoding="utf-8"))
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(pool_data)

    catalog_data = json.loads(out_cat.read_text(encoding="utf-8"))
    assert len(catalog_data["allowed_domain_ids"]) >= 25
    assert len(catalog_data["allowed_source_ids"]) >= 50


def test_enforce_size_budget_shrinks_oversized_pool() -> None:
    bpp = _load_build_public_pool()

    # Build a synthetic pool with high-entropy snippets exceeding 500 KB gzipped
    import random

    rng = random.Random(42)

    def _rand_text(words: int) -> str:
        return " ".join(f"{rng.getrandbits(32):08x}" for _ in range(words))

    items = []
    for i in range(900):
        dom = f"dom_{i % 25}"
        items.append(
            {
                "id": f"id_{i:06d}",
                "title": f"Story {i} {_rand_text(8)}",
                "source": f"Source {i % 10}",
                "url": f"https://example.org/item/{i}",
                "domain": dom,
                "topic_key": dom,
                "tier": "tier_3_wire" if i % 2 == 0 else "tier_2_trade",
                "full_text_allowed": True,
                "content_type": "article",
                "lang": "en",
                "published_at": "2026-12-24T10:00:00Z",
                "snippet": _rand_text(160),
            }
        )

    pool = {
        "schema_version": "1.0",
        "generated_at": "2026-12-24T10:00:00Z",
        "date": "2026-12-24",
        "domains": {f"dom_{i}": {"label": f"Domain {i}", "topic_keys": [f"dom_{i}"]} for i in range(25)},
        "items": items,
        "podcasts": [],
        "stats": {
            "feed_count": 50,
            "ok_feeds": 50,
            "failed_feeds": 0,
            "item_count": len(items),
            "podcast_count": 0,
            "domain_count": 25,
        },
    }

    raw_before = json.dumps(pool, separators=(",", ":")).encode("utf-8")
    assert len(gzip.compress(raw_before, compresslevel=9)) > 480_000

    gz_after = bpp._enforce_size_budget(pool, max_gzip_bytes=480_000)
    assert gz_after <= 480_000
    assert pool["stats"]["item_count"] == len(pool["items"])


def test_committed_web_public_pool_and_catalog_on_disk() -> None:
    bpp = _load_build_public_pool()
    pool_path = PROJECT_ROOT / "web" / "public" / "daily_pool.json"
    cat_path = PROJECT_ROOT / "web" / "public" / "sources_catalog.json"

    assert pool_path.exists()
    assert cat_path.exists()

    pool_bytes = pool_path.read_bytes()
    gz_len = len(gzip.compress(pool_bytes, compresslevel=9))
    assert gz_len < 512_000

    pool_text = pool_bytes.decode("utf-8")
    pool_data = json.loads(pool_text)
    schema = json.loads(DAILY_POOL_SCHEMA_PATH.read_text(encoding="utf-8"))
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(pool_data)

    assert bpp.run_pii_and_secret_guard(pool_text, PROJECT_ROOT) == []

    cat_text = cat_path.read_text(encoding="utf-8")
    cat_data = json.loads(cat_text)
    assert len(cat_data.get("allowed_domain_ids") or []) >= 25
    assert bpp.run_pii_and_secret_guard(cat_text, PROJECT_ROOT) == []
