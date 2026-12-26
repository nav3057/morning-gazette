"""Cross-edition article deduplication store so delivered stories are not repeated."""

from __future__ import annotations

import datetime as dt
import json
import re
from pathlib import Path
from typing import Any

from .config import PROJECT_ROOT

DEFAULT_SEEN_PATH = PROJECT_ROOT / "seen_articles.json"


def _norm_title(title: str) -> str:
    return re.sub(r"\W+", "", (title or "").lower())[:48]


def _norm_url(url: str) -> str:
    u = (url or "").strip().lower()
    u = re.sub(r"^https?://(www\.)?", "", u)
    return u.split("?", 1)[0].rstrip("/")


def load_seen_keys(
    path: Path = DEFAULT_SEEN_PATH,
    retention_days: int = 14,
    exclude_today: bool = True,
) -> tuple[set[str], set[str]]:
    """Return (seen_urls, seen_titles) from prior editions in the last `retention_days` days."""
    if not path.exists():
        return set(), set()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        entries = data.get("entries") if isinstance(data, dict) else []
    except Exception:
        return set(), set()

    today_iso = dt.date.today().isoformat()
    cutoff = (dt.date.today() - dt.timedelta(days=retention_days)).isoformat()
    urls: set[str] = set()
    titles: set[str] = set()
    for e in entries or []:
        ed_date = str(e.get("date") or "")
        if ed_date < cutoff:
            continue
        if exclude_today and ed_date == today_iso:
            continue
        if e.get("url"):
            urls.add(e["url"])
        if e.get("title"):
            titles.add(e["title"])
    return urls, titles


def is_seen(item: Any, seen_urls: set[str], seen_titles: set[str]) -> bool:
    title = item.title if hasattr(item, "title") else (item.get("title", "") if isinstance(item, dict) else "")
    url = item.url if hasattr(item, "url") else (item.get("url", "") or item.get("resolved_url", "") if isinstance(item, dict) else "")
    nt = _norm_title(title)
    nu = _norm_url(url)
    return (bool(nu) and nu in seen_urls) or (bool(nt) and nt in seen_titles)


def record_edition_seen(
    edition: dict[str, Any],
    path: Path = DEFAULT_SEEN_PATH,
    retention_days: int = 14,
) -> int:
    """Record all news articles from `edition` into seen_articles.json and prune old entries."""
    cutoff = (dt.date.today() - dt.timedelta(days=retention_days)).isoformat()
    existing: list[dict[str, str]] = []
    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            existing = [
                e for e in (raw.get("entries") or [])
                if isinstance(e, dict) and str(e.get("date") or "") >= cutoff
            ]
        except Exception:
            existing = []

    seen_t = {e.get("title", "") for e in existing}
    seen_u = {e.get("url", "") for e in existing if e.get("url")}
    ed_date = str(edition.get("date") or dt.date.today().isoformat())
    added = 0

    for sec in edition.get("sections") or []:
        if sec.get("kind") != "news" or sec.get("slug") == "personal_dashboard":
            continue
        for art in sec.get("articles") or []:
            nt = _norm_title(art.get("title", ""))
            nu = _norm_url(art.get("resolved_url") or art.get("url") or "")
            if (nt and nt in seen_t) or (nu and nu in seen_u):
                continue
            existing.append({"date": ed_date, "title": nt, "url": nu})
            if nt:
                seen_t.add(nt)
            if nu:
                seen_u.add(nu)
            added += 1

    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"entries": existing}, indent=2), encoding="utf-8")
    return added
