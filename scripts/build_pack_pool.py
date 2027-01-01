"""
Wave 2 Offline Pack Pool Fetcher ($0, public/official/free RSS/Atom/GDELT only).

Reads `registries/packs/*.json`, fetches headline + short snippet + source + date + link
(full_text_allowed=false, never republish full text, respects timeouts/rate limits, zero PII),
and writes a frozen gzipped snapshot to `logs/ranker/snapshots/pack_pool_wave2.json.gz`
plus fetch/latency/tier stats.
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
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import httpx

PROJECT_ROOT = Path(__file__).resolve().parents[1]
PACKS_DIR = PROJECT_ROOT / "registries/packs"
DEFAULT_OUT = PROJECT_ROOT / "logs/ranker/snapshots/pack_pool_wave2.json.gz"

EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")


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
    # GDELT seendate format: 20261231T143000Z
    if re.fullmatch(r"\d{8}T\d{6}Z", s):
        try:
            return dt.datetime.strptime(s, "%Y%m%dT%H%M%SZ").replace(tzinfo=dt.timezone.utc)
        except Exception:
            pass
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
            href = child.attrib.get("href")
            if href and href.startswith("http"):
                return href.strip()
            if child.text and child.text.strip().startswith("http"):
                return child.text.strip()
    return ""


def fetch_source(pack_id: str, src: dict[str, Any], now_utc: dt.datetime, timeout_s: float = 8.0) -> dict[str, Any]:
    t0 = time.monotonic()
    items: list[dict[str, Any]] = []
    status = "ok"
    err_msg = ""
    try:
        headers = {
            "User-Agent": "MorningGazettePackBuilder/1.0 (+https://github.com/nav3057/morning-gazette; RSS headlines only)",
            "Accept": "application/rss+xml, application/atom+xml, application/xml, application/json, text/xml",
        }
        with httpx.Client(timeout=timeout_s, follow_redirects=True) as client:
            resp = client.get(src["url"], headers=headers)
            resp.raise_for_status()
            body = resp.text

        if src.get("tier_bucket") == "tier_4_search_fallback" and "gdeltproject.org" in src["url"]:
            data = json.loads(body)
            for art in (data.get("articles") or [])[:10]:
                title = scrub(art.get("title", ""), 180)
                url = (art.get("url") or "").strip()
                pub = parse_pub_date(art.get("seendate", ""))
                if not title or not url.startswith("http") or pub is None:
                    continue
                age_h = (now_utc - pub).total_seconds() / 3600.0
                if age_h < -1.0 or age_h > 120.0:
                    continue
                item_id = hashlib.sha256(f"{src['key']}|{url}".encode()).hexdigest()[:12]
                items.append({
                    "id": f"pk-{item_id}",
                    "title": title,
                    "url": url,
                    "source": scrub(art.get("domain") or src["source"], 60),
                    "domain": src["domain"],
                    "topic_key": src["domain"],
                    "tier": src["tier"],
                    "full_text_allowed": False,
                    "published_at": pub.isoformat().replace("+00:00", "Z"),
                    "snippet": title,
                    "content_type": "article",
                    "geo_tag": src.get("geo_tag") or "",
                    "corroborating_sources": [],
                    "source_key": src["key"],
                    "tier_bucket": src["tier_bucket"],
                    "pack_id": pack_id,
                })
        else:
            root = ET.fromstring(body)
            entries = root.findall(".//item") or root.findall(".//{http://www.w3.org/2005/Atom}entry")
            for entry in entries[:14]:
                title = scrub(_child_text(entry, "title"), 180)
                url = _child_link(entry)
                snippet = scrub(_child_text(entry, "description", "summary", "content"), 240)
                pub_raw = _child_text(entry, "pubdate", "published", "updated", "date")
                pub = parse_pub_date(pub_raw)
                if not title or not url.startswith("http") or pub is None:
                    continue
                age_h = (now_utc - pub).total_seconds() / 3600.0
                # Accept up to 14 days in pack snapshot so weekly newsletters aren't empty,
                # while pipeline freshness gate still enforces <=72h/120h relative to snapshot nowMs!
                if age_h < -2.0 or age_h > 336.0:
                    continue
                item_id = hashlib.sha256(f"{src['key']}|{url}".encode()).hexdigest()[:12]
                items.append({
                    "id": f"pk-{item_id}",
                    "title": title,
                    "url": url,
                    "source": src["source"],
                    "domain": src["domain"],
                    "topic_key": src["domain"],
                    "tier": src["tier"],
                    "full_text_allowed": False,
                    "published_at": pub.isoformat().replace("+00:00", "Z"),
                    "snippet": snippet or title,
                    "content_type": "article",
                    "geo_tag": src.get("geo_tag") or "",
                    "corroborating_sources": [],
                    "source_key": src["key"],
                    "tier_bucket": src["tier_bucket"],
                    "pack_id": pack_id,
                })
    except Exception as exc:
        status = "error"
        err_msg = type(exc).__name__
    latency_ms = round((time.monotonic() - t0) * 1000)
    return {
        "pack_id": pack_id,
        "source_key": src["key"],
        "source": src["source"],
        "tier_bucket": src["tier_bucket"],
        "status": status,
        "error": err_msg,
        "latency_ms": latency_ms,
        "item_count": len(items),
        "items": items,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    now_utc = dt.datetime.now(dt.timezone.utc)
    pack_files = sorted(PACKS_DIR.glob("*.json"))
    jobs: list[tuple[str, dict[str, Any]]] = []
    for pf in pack_files:
        pack = json.loads(pf.read_text(encoding="utf-8"))
        for src in pack.get("sources", []):
            jobs.append((pack["pack_id"], src))

    results: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(fetch_source, pid, src, now_utc) for pid, src in jobs]
        for fut in concurrent.futures.as_completed(futs):
            results.append(fut.result())

    all_items: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    tier_counts: dict[str, int] = {}
    pack_counts: dict[str, int] = {}
    ok_feeds = 0
    total_latency_ms = 0

    for res in results:
        total_latency_ms += res["latency_ms"]
        if res["status"] == "ok" and res["item_count"] > 0:
            ok_feeds += 1
        for it in res["items"]:
            u = it["url"].lower()
            if u in seen_urls:
                continue
            seen_urls.add(u)
            all_items.append(it)
            tb = it["tier_bucket"]
            tier_counts[tb] = tier_counts.get(tb, 0) + 1
            pid = it["pack_id"]
            pack_counts[pid] = pack_counts.get(pid, 0) + 1

    payload = {
        "schema_version": "1.0",
        "generated_at": now_utc.isoformat().replace("+00:00", "Z"),
        "date": now_utc.date().isoformat(),
        "stats": {
            "feed_count": len(jobs),
            "ok_feeds": ok_feeds,
            "failed_feeds": len(jobs) - ok_feeds,
            "item_count": len(all_items),
            "total_fetch_latency_ms": total_latency_ms,
            "tier_counts": tier_counts,
            "pack_counts": pack_counts,
        },
        "feed_reports": [{k: v for k, v in r.items() if k != "items"} for r in results],
        "items": all_items,
    }

    args.output.parent.mkdir(parents=True, exist_ok=True)
    raw_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    with gzip.open(args.output, "wb") as f:
        f.write(raw_bytes)
    sha = hashlib.sha256(args.output.read_bytes()).hexdigest()
    print(json.dumps({
        "output": str(args.output),
        "sha256": sha[:16],
        "gzip_bytes": args.output.stat().st_size,
        "stats": payload["stats"],
    }, indent=2))


if __name__ == "__main__":
    main()
