"""Simple JSON-backed feedback store for The Morning Gazette dashboard."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from typing import Any

from .config import PROJECT_ROOT

DEFAULT_FEEDBACK_PATH = PROJECT_ROOT / "feedback.json"


def load_feedback(path: Path = DEFAULT_FEEDBACK_PATH) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def add_feedback(
    edition_date: str,
    rating: str = "",
    topic: str = "",
    note: str = "",
    article_title: str = "",
    path: Path = DEFAULT_FEEDBACK_PATH,
) -> dict[str, Any]:
    entries = load_feedback(path)
    entry = {
        "timestamp": dt.datetime.now().isoformat(timespec="seconds"),
        "edition_date": edition_date.strip(),
        "rating": rating.strip().lower(),
        "topic": topic.strip(),
        "article_title": article_title.strip(),
        "note": note.strip(),
    }
    entries.insert(0, entry)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(entries, indent=2, ensure_ascii=False), encoding="utf-8")
    return entry
