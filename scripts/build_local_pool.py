"""
Pool-side true RSS fetcher for top city tiers and thin niche beats.
Writes lazy-loaded `local_pool.json` (< 150 KB gzipped) + optional dated snapshot,
keeping `daily_pool.json` strictly < 500 KB gzipped, +0 ms client latency, +0 API calls, $0 spend.

Licensing & safety:
- Official public RSS/Atom feeds only (public broadcasters, nonprofit civic outlets, open niche feeds).
- Headline + short RSS snippet + canonical link-out only (full_text_allowed=false).
- Strict freshness gate (rejects undated, future-dated >1h, and stale >120h).
- Strict PII/email scrubber before writing.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import email.utils
import gzip
import hashlib
import html
import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import httpx

PROJECT_ROOT = Path(__file__).resolve().parents[1]
REGISTRY_PATH = PROJECT_ROOT / "registries/local_and_niche_feeds.json"

EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")
MAX_GZIP_BYTES = 148_000  # strictly < 150 KB gzipped


def scrub(text: str, max_chars: int = 240) -> str:
    if not text:
        return ""
    s = html.unescape(TAG_RE.sub(" ", text))
    s = EMAIL_RE.sub("[redacted]", s)
    s = WS_RE.sub(" ", s).strip()
    return s[:max_chars]


def parse_pub_date(raw: str) -> dt.datetime | None:
    if not raw or not raw.strip():
        return None
    s = raw.strip()
    try:
        parsed = email.utils.parsedate_to_datetime(s)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except Exception:
        pass
    try:
        iso = s.replace("Z", "+00:00")
        parsed = dt.datetime.fromisoformat(iso)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except Exception:
        return None


def _child_text(elem: ET.Element, *names: str) -> str:
    for child in elem:
        tag = child.tag.split("}")[-1].lower()
        if tag in names and child.text:
            return child.text.strip()
    return ""


def _child_link(elem: ET.Element) -> str:
    for child in elem:
        tag = child.tag.split("}")[-1].lower()
        if tag == "link":
            if child.text and child.text.strip().startswith("http"):
                return child.text.strip()
            href = child.attrib.get("href", "").strip()
            if href.startswith("http"):
                return href
    return ""


def fetch_single_feed(
    feed: dict[str, Any],
    now_utc: dt.datetime,
    timeout: float = 10.0,
    max_items_per_feed: int = 12,
) -> tuple[str, bool, list[dict[str, Any]], str]:
    key = feed["key"]
    url = feed["url"]
    try:
        with httpx.Client(
            timeout=timeout,
            follow_redirects=True,
            headers={"User-Agent": "MorningGazettePoolBuilder/1.0 (+public-rss-reader)"},
        ) as client:
            resp = client.get(url)
            resp.raise_for_status()
            root = ET.fromstring(resp.content)
    except Exception as exc:
        return (key, False, [], f"{type(exc).__name__}: {str(exc)[:100]}")

    entries = [el for el in root.iter() if el.tag.split("}")[-1].lower() in ("item", "entry")]
    items: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    for el in entries:
        title = scrub(_child_text(el, "title"), 180)
        link = _child_link(el)
        if not title or not link or EMAIL_RE.search(link) or link in seen_urls:
            continue
        pub_raw = _child_text(el, "pubdate", "published", "updated", "date")
        pub_dt = parse_pub_date(pub_raw)
        # Strict undated & future-dated (>1h) & stale (>120h) rejection
        if pub_dt is None:
            continue
        age_h = (now_utc - pub_dt).total_seconds() / 3600.0
        if age_h < -1.0 or age_h > 120.0:
            continue

        snippet = scrub(_child_text(el, "description", "summary", "content"), 220)
        item_id = "loc_" + hashlib.sha256(f"{key}|{link}".encode("utf-8")).hexdigest()[:12]
        seen_urls.add(link)
        items.append(
            {
                "id": item_id,
                "title": title,
                "source": feed["source"],
                "url": link,
                "domain": feed["domain"],
                "topic_key": key,
                "tier": feed.get("tier", "tier_1_primary"),
                "full_text_allowed": False,
                "content_type": "article",
                "published_at": pub_dt.isoformat().replace("+00:00", "Z"),
                "snippet": snippet,
                **({"geo_tag": feed["geo_tag"]} if feed.get("geo_tag") else {}),
                **({"metro_key": feed["metro_key"]} if feed.get("metro_key") else {}),
            }
        )
        if len(items) >= max_items_per_feed:
            break

    return (key, True, items, "")


def build_local_pool(
    output_path: Path,
    snapshot_dir: Path | None = None,
    max_workers: int = 12,
    timeout: float = 10.0,
) -> dict[str, Any]:
    reg = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
    feeds = reg.get("feeds", [])
    now_utc = dt.datetime.now(dt.timezone.utc)

    all_items: list[dict[str, Any]] = []
    ok_feeds = 0
    failed: list[str] = []
    by_metro: dict[str, int] = {}
    by_domain: dict[str, int] = {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as ex:
        futs = [ex.submit(fetch_single_feed, f, now_utc, timeout) for f in feeds]
        for fut in concurrent.futures.as_completed(futs):
            key, ok, items, err = fut.result()
            if ok and items:
                ok_feeds += 1
                all_items.extend(items)
                for it in items:
                    d = it["domain"]
                    by_domain[d] = by_domain.get(d, 0) + 1
                    mk = it.get("metro_key") or ""
                    if mk:
                        by_metro[mk] = by_metro.get(mk, 0) + 1
            else:
                failed.append(f"{key}: {err or '0_fresh_items'}")

    all_items.sort(key=lambda x: x["published_at"], reverse=True)
    payload: dict[str, Any] = {
        "schema_version": "1.0",
        "date": now_utc.date().isoformat(),
        "generated_at": now_utc.isoformat().replace("+00:00", "Z"),
        "items": all_items,
        "stats": {
            "feed_count": len(feeds),
            "ok_feeds": ok_feeds,
            "failed_feeds": len(failed),
            "item_count": len(all_items),
            "by_domain": by_domain,
            "by_metro": by_metro,
        },
    }

    # Enforce < 150 KB gzipped budget
    serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    gz_bytes = len(gzip.compress(serialized.encode("utf-8"), compresslevel=9))
    while gz_bytes > MAX_GZIP_BYTES and len(payload["items"]) > 50:
        payload["items"] = payload["items"][:-20]
        payload["stats"]["item_count"] = len(payload["items"])
        serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        gz_bytes = len(gzip.compress(serialized.encode("utf-8"), compresslevel=9))

    if EMAIL_RE.search(serialized):
        raise RuntimeError("PII/email guard failed on local_pool.json")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(serialized, encoding="utf-8")

    snap_out: str | None = None
    if snapshot_dir is not None:
        snapshot_dir.mkdir(parents=True, exist_ok=True)
        snap_path = snapshot_dir / f"local_pool-{now_utc.date().isoformat()}.json.gz"
        snap_path.write_bytes(gzip.compress(serialized.encode("utf-8"), compresslevel=9))
        snap_out = str(snap_path)

    return {
        "output": str(output_path),
        "snapshot_output": snap_out,
        "raw_bytes": len(serialized.encode("utf-8")),
        "gzip_bytes": gz_bytes,
        "stats": payload["stats"],
        "failed_sample": failed[:6],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build lazy-loaded local_pool.json (<150KB gz).")
    parser.add_argument("--output", default="web/public/local_pool.json")
    parser.add_argument("--snapshot-dir", default="logs/ranker/snapshots")
    args = parser.parse_args(argv)
    out_p = Path(args.output)
    if not out_p.is_absolute():
        out_p = PROJECT_ROOT / out_p
    snap_p = Path(args.snapshot_dir) if args.snapshot_dir else None
    if snap_p and not snap_p.is_absolute():
        snap_p = PROJECT_ROOT / snap_p
    summary = build_local_pool(out_p, snap_p)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
