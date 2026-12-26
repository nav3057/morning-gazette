"""Configuration loading for The Morning Gazette."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml
from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG_PATH = PROJECT_ROOT / "config.yaml"
EDITIONS_DIR = PROJECT_ROOT / "editions"


@dataclass
class GazetteConfig:
    title: str = "THE MORNING GAZETTE"
    motto: str = "All the News, Wit & Wonder Fit to Sip With Coffee"
    reader_name: str = "Reader"
    edition_label: str = "Morning Edition"
    paper_size: str = "A4"

    city: str = "auto"
    latitude: float | None = None
    longitude: float | None = None
    secondary_city: str | None = None
    secondary_latitude: float | None = None
    secondary_longitude: float | None = None
    units: str = "celsius"

    topics: list[str] = field(
        default_factory=lambda: ["tech_ai", "science_space", "world_news", "sports"]
    )
    sections: list[dict[str, Any]] = field(default_factory=list)
    readers: list[dict[str, Any]] = field(default_factory=list)
    custom_feeds: list[dict[str, str]] = field(default_factory=list)
    bollywood_enabled: bool = False
    bollywood_reddit_gossip: bool = False
    stocks_enabled: bool = True
    stocks_watchlist: list[str] = field(
        default_factory=lambda: ["NVDA", "ASML", "TSM", "^GSPC", "^IXIC"]
    )
    india_news_enabled: bool = True
    marathi_news_enabled: bool = False
    marathi_local_city: str = ""
    podcasts_enabled: bool = True
    podcasts_max_per_section: int = 1

    story_tone: str = "warm, clever, and uplifting"
    humor_style: str = "clever wordplay, clean dad jokes, and light tech/life humor"
    interests: list[str] = field(default_factory=list)
    reader_bio: str = ""
    include_morning_notes_box: bool = True

    ai_enabled: bool = True
    ai_model: str = "gemini-3.1-flash-lite"
    gemini_api_key: str | None = None

    audio_enabled: bool = False
    audio_style: str = "executive_5m"
    audio_tts_model: str = "gemini-3.8-flash-lite-tts"
    audio_voice: str = "Kore"
    audio_cohost_voice: str = "Puck"

    dedupe_enabled: bool = True
    dedupe_retention_days: int = 14

    sudoku_difficulty: str = "medium"

    printer_name: str = ""
    duplex: bool = True
    grayscale: bool = True
    copies: int = 1

    schedule_hour: int = 7
    schedule_minute: int = 30
    auto_print: bool = True

    config_path: Path = DEFAULT_CONFIG_PATH


def _get(data: dict[str, Any], section: str, key: str, default: Any) -> Any:
    sec = data.get(section)
    if not isinstance(sec, dict):
        return default
    val = sec.get(key, default)
    return default if val is None else val


def load_config(config_path: Path | str | None = None) -> GazetteConfig:
    """Load config.yaml and .env from the project root."""
    path = Path(config_path) if config_path else DEFAULT_CONFIG_PATH
    env_path = path.parent / ".env"
    if env_path.exists():
        load_dotenv(env_path)
    else:
        load_dotenv()

    raw: dict[str, Any] = {}
    if path.exists():
        with path.open("r", encoding="utf-8") as fh:
            raw = yaml.safe_load(fh) or {}

    return GazetteConfig(
        title=_get(raw, "newspaper", "title", "THE MORNING GAZETTE"),
        motto=_get(raw, "newspaper", "motto", "All the News, Wit & Wonder Fit to Sip With Coffee"),
        reader_name=_get(raw, "newspaper", "reader_name", "Reader"),
        edition_label=_get(raw, "newspaper", "edition_label", "Morning Edition"),
        paper_size=_get(raw, "newspaper", "paper_size", "A4"),
        city=_get(raw, "weather", "city", "auto"),
        latitude=_get(raw, "weather", "latitude", None),
        longitude=_get(raw, "weather", "longitude", None),
        secondary_city=_get(raw, "weather", "secondary_city", None),
        secondary_latitude=_get(raw, "weather", "secondary_latitude", None),
        secondary_longitude=_get(raw, "weather", "secondary_longitude", None),
        units=_get(raw, "weather", "units", "celsius"),
        topics=raw.get("topics") or ["tech_ai", "science_space", "world_news", "sports"],
        sections=raw.get("sections") or [],
        readers=raw.get("readers") or [],
        custom_feeds=raw.get("custom_feeds") or [],
        bollywood_enabled=_get(raw, "bollywood", "enabled", False),
        bollywood_reddit_gossip=_get(raw, "bollywood", "include_reddit_gossip", False),
        stocks_enabled=_get(raw, "stocks", "enabled", True),
        stocks_watchlist=_get(
            raw,
            "stocks",
            "watchlist",
            ["NVDA", "ASML", "TSM", "^GSPC", "^IXIC"],
        ),
        india_news_enabled=_get(raw, "india_news", "enabled", True),
        marathi_news_enabled=_get(raw, "marathi_news", "enabled", False),
        marathi_local_city=_get(raw, "marathi_news", "local_city", ""),
        podcasts_enabled=_get(raw, "podcasts", "enabled", True),
        podcasts_max_per_section=int(_get(raw, "podcasts", "max_per_section", 1)),
        story_tone=_get(raw, "personalization", "story_tone", "warm, clever, and uplifting"),
        humor_style=_get(
            raw,
            "personalization",
            "humor_style",
            "clever wordplay, clean dad jokes, and light tech/life humor",
        ),
        interests=_get(raw, "personalization", "interests", []),
        reader_bio=str(_get(raw, "personalization", "bio", "")),
        include_morning_notes_box=_get(
            raw, "personalization", "include_morning_notes_box", True
        ),
        ai_enabled=_get(raw, "ai", "enabled", True),
        ai_model=_get(raw, "ai", "model", "gemini-3.1-flash-lite"),
        audio_enabled=bool(_get(raw, "audio", "enabled", False)),
        audio_style=str(_get(raw, "audio", "style", "executive_5m")),
        audio_tts_model=str(_get(raw, "audio", "tts_model", "gemini-3.8-flash-lite-tts")),
        audio_voice=str(_get(raw, "audio", "voice", "Kore")),
        audio_cohost_voice=str(_get(raw, "audio", "cohost_voice", "Puck")),
        dedupe_enabled=_get(raw, "deduplication", "enabled", True),
        dedupe_retention_days=int(_get(raw, "deduplication", "retention_days", 14)),
        gemini_api_key=os.getenv("GEMINI_API_KEY") or None,
        sudoku_difficulty=_get(raw, "puzzles", "sudoku_difficulty", "medium"),
        printer_name=_get(raw, "printer", "name", ""),
        duplex=_get(raw, "printer", "duplex", True),
        grayscale=_get(raw, "printer", "grayscale", True),
        copies=int(_get(raw, "printer", "copies", 1)),
        schedule_hour=int(_get(raw, "schedule", "hour", 7)),
        schedule_minute=int(_get(raw, "schedule", "minute", 30)),
        auto_print=bool(_get(raw, "schedule", "auto_print", True)),
        config_path=path,
    )
