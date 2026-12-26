"""Shared curated source & podcast registry loader and feed health checker."""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

import feedparser
import httpx
from jsonschema import Draft202012Validator, FormatChecker

from .config import PROJECT_ROOT

REGISTRIES_DIR = PROJECT_ROOT / "registries"
SCHEMA_DIR = REGISTRIES_DIR / "schema"
SOURCES_PATH = REGISTRIES_DIR / "sources.json"
PODCASTS_PATH = REGISTRIES_DIR / "podcasts.json"
SOURCES_SCHEMA_PATH = SCHEMA_DIR / "sources.schema.json"
PODCASTS_SCHEMA_PATH = SCHEMA_DIR / "podcasts.schema.json"

VALID_KINDS = {"rss", "arxiv", "biorxiv", "pubmed", "openalex"}
VALID_TIERS = {"tier_1_primary", "tier_2_trade", "tier_3_wire"}


@dataclass(frozen=True)
class SourceFeed:
    id: str
    name: str
    kind: str = "rss"
    url: str = ""
    query: str = ""
    tier: str = "tier_2_trade"
    full_text_allowed: bool = True
    lang: str = "en"
    max_results: int = 8
    sub_category: str = ""
    cap: int = 0
    content_type: str = ""


@dataclass(frozen=True)
class TopicPack:
    key: str
    label: str
    domains: tuple[str, ...] = ()
    feeds: tuple[SourceFeed, ...] = ()


@dataclass(frozen=True)
class PodcastSource:
    id: str
    name: str
    domains: tuple[str, ...]
    rss_url: str
    youtube_channel_id: str = ""
    tier: str = "tier_1_primary"
    max_age_days: int = 10


def _parse_feed(raw: dict[str, Any]) -> SourceFeed:
    kind = str(raw.get("kind") or "rss").strip().lower()
    if kind not in VALID_KINDS:
        raise ValueError(f"Unsupported feed kind '{kind}' in feed '{raw.get('id')}'")
    tier = str(raw.get("tier") or "tier_2_trade").strip().lower()
    if tier not in VALID_TIERS:
        raise ValueError(f"Unsupported feed tier '{tier}' in feed '{raw.get('id')}'")
    return SourceFeed(
        id=str(raw["id"]).strip(),
        name=str(raw["name"]).strip(),
        kind=kind,
        url=str(raw.get("url") or "").strip(),
        query=str(raw.get("query") or "").strip(),
        tier=tier,
        full_text_allowed=bool(raw.get("full_text_allowed", True)),
        lang=str(raw.get("lang") or "en").strip(),
        max_results=int(raw.get("max_results") or 8),
        sub_category=str(raw.get("sub_category") or "").strip(),
        cap=int(raw.get("cap") or 0),
        content_type=str(raw.get("content_type") or "").strip(),
    )


@lru_cache(maxsize=4)
def load_sources_registry(path: Path = SOURCES_PATH) -> tuple[dict[str, TopicPack], dict[str, tuple[SourceFeed, ...]]]:
    """Load and validate registries/sources.json into (topics_map, auxiliary_map)."""
    data = json.loads(path.read_text(encoding="utf-8"))
    topics: dict[str, TopicPack] = {}
    for key, spec in (data.get("topics") or {}).items():
        feeds = tuple(_parse_feed(f) for f in (spec.get("feeds") or []))
        topics[key] = TopicPack(
            key=key,
            label=str(spec.get("label") or key).strip(),
            domains=tuple(str(d).strip() for d in (spec.get("domains") or [])),
            feeds=feeds,
        )

    auxiliary: dict[str, tuple[SourceFeed, ...]] = {}
    for key, feed_list in (data.get("auxiliary") or {}).items():
        auxiliary[key] = tuple(_parse_feed(f) for f in (feed_list or []))

    return topics, auxiliary


@lru_cache(maxsize=4)
def load_podcasts_registry(path: Path = PODCASTS_PATH) -> tuple[PodcastSource, ...]:
    """Load and validate registries/podcasts.json."""
    if not path.exists():
        return ()
    data = json.loads(path.read_text(encoding="utf-8"))
    out: list[PodcastSource] = []
    for raw in data.get("podcasts") or []:
        tier = str(raw.get("tier") or "tier_1_primary").strip().lower()
        if tier not in VALID_TIERS:
            raise ValueError(f"Unsupported podcast tier '{tier}' in '{raw.get('id')}'")
        out.append(
            PodcastSource(
                id=str(raw["id"]).strip(),
                name=str(raw["name"]).strip(),
                domains=tuple(str(d).strip() for d in (raw.get("domains") or [])),
                rss_url=str(raw.get("rss_url") or "").strip(),
                youtube_channel_id=str(raw.get("youtube_channel_id") or "").strip(),
                tier=tier,
                max_age_days=int(raw.get("max_age_days") or 10),
            )
        )
    return tuple(out)


def get_topic_label(topic_key: str) -> str:
    topics, _ = load_sources_registry()
    pack = topics.get(topic_key)
    return pack.label if pack else topic_key


def get_auxiliary_feeds(pack_key: str) -> tuple[SourceFeed, ...]:
    _, auxiliary = load_sources_registry()
    return auxiliary.get(pack_key, ())


@lru_cache(maxsize=1)
def _paywalled_source_names() -> frozenset[str]:
    topics, auxiliary = load_sources_registry()
    names: set[str] = set()
    for pack in topics.values():
        for f in pack.feeds:
            if not f.full_text_allowed:
                names.add(f.name.lower())
    for flist in auxiliary.values():
        for f in flist:
            if not f.full_text_allowed:
                names.add(f.name.lower())
    # Also recognize common paywalled display names emitted by Google News RSS
    names.update({"wsj", "the wall street journal", "financial times", "nikkei asia", "reuters", "the economist"})
    return frozenset(names)


def is_source_full_text_allowed(source_name: str, explicit_flag: bool | None = None) -> bool:
    """Return False if the feed or publisher is known paywalled."""
    if explicit_flag is False:
        return False
    s = (source_name or "").strip().lower()
    if not s:
        return True
    paywalled = _paywalled_source_names()
    if s in paywalled:
        return False
    return not any(p in s for p in ("wall street journal", "financial times", "nikkei asia", "economist"))


@dataclass
class FeedHealth:
    kind: str
    group: str
    id: str
    name: str
    ok: bool
    count: int
    status: str
    detail: str = ""


def check_all_feeds(timeout: float = 10.0) -> list[FeedHealth]:
    """Check health of all feeds in sources.json and podcasts.json concurrently."""
    import threading
    import time

    topics, auxiliary = load_sources_registry()
    podcasts = load_podcasts_registry()
    ua = "MorningGazette/0.1 (+https://local.morning-gazette)"

    tasks: list[tuple[str, str, str, str, str]] = []
    seen_ids: set[str] = set()
    for t_key, pack in topics.items():
        for f in pack.feeds:
            if f.id in seen_ids:
                continue
            seen_ids.add(f.id)
            target = f.url if f.kind == "rss" else f.query
            tasks.append((f.kind, f"topic:{t_key}", f.id, f.name, target))
    for a_key, flist in auxiliary.items():
        for f in flist:
            if f.id in seen_ids:
                continue
            seen_ids.add(f.id)
            target = f.url if f.kind == "rss" else f.query
            tasks.append((f.kind, f"aux:{a_key}", f.id, f.name, target))
    for p in podcasts:
        tasks.append(("podcast", "podcasts", p.id, p.name, p.rss_url))

    arxiv_lock = threading.Lock()
    pubmed_lock = threading.Lock()
    biorxiv_lock = threading.Lock()
    biorxiv_cache: list[dict[str, Any]] | None = None

    def _probe(task: tuple[str, str, str, str, str]) -> FeedHealth:
        nonlocal biorxiv_cache
        kind, group, fid, name, target = task
        try:
            eff_timeout = max(timeout, 15.0) if kind in ("arxiv", "biorxiv") else timeout
            with httpx.Client(timeout=eff_timeout, follow_redirects=True, headers={"User-Agent": ua}) as client:
                if kind in ("rss", "podcast"):
                    resp = client.get(target)
                    parsed = feedparser.parse(resp.text)
                    cnt = len(parsed.entries)
                    ok = resp.status_code == 200 and cnt > 0
                    return FeedHealth(kind, group, fid, name, ok, cnt, f"HTTP {resp.status_code}", "" if ok else "0 entries")
                if kind == "arxiv":
                    with arxiv_lock:
                        time.sleep(0.6)
                        resp = client.get(
                            "https://export.arxiv.org/api/query",
                            params={"search_query": target, "sortBy": "submittedDate", "sortOrder": "descending", "max_results": 3},
                        )
                    parsed = feedparser.parse(resp.text)
                    cnt = len(parsed.entries)
                    ok = resp.status_code == 200 and cnt > 0
                    return FeedHealth(kind, group, fid, name, ok, cnt, f"HTTP {resp.status_code}")
                if kind == "biorxiv":
                    import datetime as dt

                    with biorxiv_lock:
                        if biorxiv_cache is None:
                            end = dt.date.today()
                            start = end - dt.timedelta(days=10)
                            resp = client.get(f"https://api.biorxiv.org/details/biorxiv/{start.isoformat()}/{end.isoformat()}/0")
                            col = (resp.json().get("collection") or []) if resp.status_code == 200 else []
                            if resp.status_code == 200:
                                biorxiv_cache = col
                            return FeedHealth(kind, group, fid, name, resp.status_code == 200 and len(col) > 0, len(col), f"HTTP {resp.status_code}")
                        return FeedHealth(kind, group, fid, name, len(biorxiv_cache) > 0, len(biorxiv_cache), "HTTP 200")
                if kind == "pubmed":
                    with pubmed_lock:
                        time.sleep(0.4)
                        resp = client.get(
                            "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi",
                            params={"db": "pubmed", "term": target, "retmode": "json", "retmax": 3, "sort": "pub_date"},
                        )
                    ids = (resp.json().get("esearchresult", {}).get("idlist") or []) if resp.status_code == 200 else []
                    ok = resp.status_code == 200 and len(ids) > 0
                    return FeedHealth(kind, group, fid, name, ok, len(ids), f"HTTP {resp.status_code}")
                if kind == "openalex":
                    resp = client.get(
                        "https://api.openalex.org/works",
                        params={"filter": target, "sort": "publication_date:desc", "per-page": 3, "select": "id,title"},
                    )
                    res = (resp.json().get("results") or []) if resp.status_code == 200 else []
                    ok = resp.status_code == 200 and len(res) > 0
                    return FeedHealth(kind, group, fid, name, ok, len(res), f"HTTP {resp.status_code}")
        except Exception as exc:
            return FeedHealth(kind, group, fid, name, False, 0, "ERR", str(exc)[:80])
        return FeedHealth(kind, group, fid, name, False, 0, "UNKNOWN")

    with ThreadPoolExecutor(max_workers=12) as pool:
        return list(pool.map(_probe, tasks))


def validate_against_schema(data: Any, schema_path: Path) -> None:
    """Validate an arbitrary JSON-compatible object against a Draft 2020-12 schema."""
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    validator.validate(data)


def list_domains(path: Path = SOURCES_PATH) -> dict[str, dict[str, Any]]:
    """Return all public domain slugs mapped to their human label and topic_keys."""
    data = json.loads(path.read_text(encoding="utf-8"))
    domain_meta = data.get("domains") or {}
    topics_raw = data.get("topics") or {}
    domain_topics: dict[str, list[str]] = {}
    fallback_labels: dict[str, str] = {}

    for topic_key, spec in topics_raw.items():
        topic_label = str(spec.get("label") or topic_key).strip()
        for dom in spec.get("domains") or []:
            slug = str(dom).strip()
            if not slug:
                continue
            domain_topics.setdefault(slug, []).append(topic_key)
            fallback_labels.setdefault(slug, topic_label)

    out: dict[str, dict[str, Any]] = {}
    for slug in sorted(domain_topics):
        meta = domain_meta.get(slug) if isinstance(domain_meta, dict) else None
        if isinstance(meta, dict) and meta.get("label"):
            label = str(meta["label"]).strip()
        else:
            label = fallback_labels.get(slug) or slug.replace("_", " ").title()
        out[slug] = {
            "label": label,
            "topic_keys": domain_topics[slug],
        }
    return out


def validate_registries(
    sources_path: Path = SOURCES_PATH,
    podcasts_path: Path = PODCASTS_PATH,
    sources_schema_path: Path = SOURCES_SCHEMA_PATH,
    podcasts_schema_path: Path = PODCASTS_SCHEMA_PATH,
) -> dict[str, Any]:
    """Validate sources.json and podcasts.json against Draft 2020-12 JSON Schemas."""
    sources_data = json.loads(sources_path.read_text(encoding="utf-8"))
    validate_against_schema(sources_data, sources_schema_path)

    seen_feed_ids: set[str] = set()
    for t_key, spec in (sources_data.get("topics") or {}).items():
        for feed in spec.get("feeds") or []:
            fid = str(feed.get("id") or "")
            if fid in seen_feed_ids:
                raise ValueError(f"Duplicate feed id '{fid}' in topic '{t_key}'")
            seen_feed_ids.add(fid)
    for a_key, flist in (sources_data.get("auxiliary") or {}).items():
        for feed in flist or []:
            fid = str(feed.get("id") or "")
            if fid in seen_feed_ids:
                raise ValueError(f"Duplicate feed id '{fid}' in auxiliary '{a_key}'")
            seen_feed_ids.add(fid)

    podcasts_data = json.loads(podcasts_path.read_text(encoding="utf-8"))
    validate_against_schema(podcasts_data, podcasts_schema_path)

    seen_pod_ids: set[str] = set()
    for pod in podcasts_data.get("podcasts") or []:
        pid = str(pod.get("id") or "")
        if pid in seen_pod_ids:
            raise ValueError(f"Duplicate podcast id '{pid}' in podcasts.json")
        seen_pod_ids.add(pid)

    domains = list_domains(sources_path)
    return {
        "valid": True,
        "topics": len(sources_data.get("topics") or {}),
        "auxiliary": len(sources_data.get("auxiliary") or {}),
        "domains": len(domains),
        "podcasts": len(podcasts_data.get("podcasts") or []),
    }
