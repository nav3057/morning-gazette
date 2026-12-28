"""Black-box validation tests for registries, JSON Schemas (Draft 2020-12), and CI workflow."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator, FormatChecker, ValidationError

from morning_gazette.registry import (
    PODCASTS_PATH,
    PODCASTS_SCHEMA_PATH,
    SCHEMA_DIR,
    SOURCES_PATH,
    SOURCES_SCHEMA_PATH,
    list_domains,
    load_podcasts_registry,
    load_sources_registry,
    validate_registries,
)

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def _load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _make_valid_blueprint() -> dict:
    return {
        "version": "1.0",
        "profile": {
            "name": "Alex Reader",
            "role": "Process Engineer",
            "field": "Semiconductors",
            "watchlist": ["LRCX", "ASML", "^GSPC"],
            "cities": [
                {"name": "Austin, TX", "lat": 30.2672, "lon": -97.7431},
                {"name": "Tokyo, JP", "lat": 35.6762, "lon": 139.6503, "expires_at": "2027-01-15"},
            ],
            "growth_goals": ["Track EUV lithography milestones"],
            "outside_bubble_locked": True,
        },
        "sections": [
            {
                "slug": "semiconductors",
                "title": "Semiconductors",
                "source_domains": ["semiconductors", "tech_ai"],
                "stories": 6,
                "include_podcasts": True,
                "outside_bubble_slot": True,
                "expires_at": None,
            }
        ],
        "editorial": {
            "tone": "economist_sharp",
            "weekday_brief_words": 180,
            "weekend_brief_words": 240,
            "news_vs_growth_ratio": 0.7,
            "boost_entities": ["EUV"],
            "mute_entities": [],
            "mute_sources": [],
        },
        "presentation": {
            "theme": "broadsheet",
            "audio_style": "executive_5m",
        },
    }


def test_all_four_schemas_are_valid_draft_2020_12() -> None:
    expected = {
        "sources.schema.json",
        "podcasts.schema.json",
        "daily_pool.schema.json",
        "blueprint.schema.json",
    }
    found = {p.name for p in SCHEMA_DIR.glob("*.json")}
    assert expected.issubset(found)
    for name in expected:
        schema = _load_json(SCHEMA_DIR / name)
        Draft202012Validator.check_schema(schema)


def test_sources_and_podcasts_registries_validate() -> None:
    summary = validate_registries(SOURCES_PATH, PODCASTS_PATH, SOURCES_SCHEMA_PATH, PODCASTS_SCHEMA_PATH)
    assert summary["valid"] is True
    assert summary["domains"] >= 25

    sources_data = _load_json(SOURCES_PATH)
    sources_schema = _load_json(SOURCES_SCHEMA_PATH)
    Draft202012Validator(sources_schema, format_checker=FormatChecker()).validate(sources_data)

    podcasts_data = _load_json(PODCASTS_PATH)
    podcasts_schema = _load_json(PODCASTS_SCHEMA_PATH)
    Draft202012Validator(podcasts_schema, format_checker=FormatChecker()).validate(podcasts_data)


def test_layer1_backward_compatibility_and_domain_count() -> None:
    topics, auxiliary = load_sources_registry(SOURCES_PATH)
    podcasts = load_podcasts_registry(PODCASTS_PATH)
    domains = list_domains(SOURCES_PATH)

    expected_topics = {
        "semiconductor_work",
        "semiconductor_research",
        "tech_ai",
        "science_space",
        "chem_eng",
        "world_news",
        "sports",
        "business",
        "culture",
        "quirky",
    }
    assert expected_topics.issubset(set(topics.keys()))

    expected_auxiliary = {
        "quick_wires",
        "stocks",
        "india_business",
        "india_news",
        "sangli_marathi",
        "marathi",
        "gorakhpur_up",
        "bollywood",
        "reddit_bbng",
    }
    assert expected_auxiliary.issubset(set(auxiliary.keys()))

    expected_podcasts = {
        "asianometry",
        "dwarkesh",
        "latent_space",
        "acquired",
        "odd_lots",
        "nature_podcast",
        "chemistry_world",
        "lex_fridman",
    }
    assert expected_podcasts.issubset({p.id for p in podcasts})
    assert len(domains) >= 25


def test_blueprint_schema_constraints() -> None:
    schema = _load_json(SCHEMA_DIR / "blueprint.schema.json")
    validator = Draft202012Validator(schema, format_checker=FormatChecker())

    valid = _make_valid_blueprint()
    validator.validate(valid)

    # Omitting optional outside_bubble_locked / outside_bubble_slot is valid
    omitted_locks = copy.deepcopy(valid)
    del omitted_locks["profile"]["outside_bubble_locked"]
    del omitted_locks["sections"][0]["outside_bubble_slot"]
    validator.validate(omitted_locks)

    # Setting outside_bubble_locked = False MUST fail
    bad_profile_lock = copy.deepcopy(valid)
    bad_profile_lock["profile"]["outside_bubble_locked"] = False
    with pytest.raises(ValidationError):
        validator.validate(bad_profile_lock)

    # Setting sections[0].outside_bubble_slot = False MUST fail
    bad_sec_lock = copy.deepcopy(valid)
    bad_sec_lock["sections"][0]["outside_bubble_slot"] = False
    with pytest.raises(ValidationError):
        validator.validate(bad_sec_lock)

    # Invalid cities[].expires_at format MUST fail
    bad_city_date = copy.deepcopy(valid)
    bad_city_date["profile"]["cities"][1]["expires_at"] = "Jan 15"
    with pytest.raises(ValidationError):
        validator.validate(bad_city_date)

    # Null expires_at is valid
    null_city_date = copy.deepcopy(valid)
    null_city_date["profile"]["cities"][1]["expires_at"] = None
    validator.validate(null_city_date)


def test_daily_pool_github_workflow_structure() -> None:
    wf_path = PROJECT_ROOT / ".github" / "workflows" / "daily-pool.yml"
    assert wf_path.exists()
    wf = yaml.safe_load(wf_path.read_text(encoding="utf-8"))

    # Note: PyYAML parses unquoted `on:` as boolean True unless quoted
    on_block = wf.get("on") if "on" in wf else wf.get(True)
    assert isinstance(on_block, dict)

    schedules = on_block.get("schedule") or []
    crons = {s.get("cron") for s in schedules if isinstance(s, dict)}
    assert "17 12 * * *" in crons and "17 0 * * *" in crons
    assert "workflow_dispatch" in on_block

    perms = wf.get("permissions") or {}
    assert perms.get("pages") == "write"
    assert perms.get("id-token") == "write"

    jobs = wf.get("jobs") or {}
    assert "build" in jobs and "deploy" in jobs

    build_steps = jobs["build"].get("steps") or []
    run_cmds = "\n".join(str(s.get("run") or "") for s in build_steps)
    uses_list = [str(s.get("uses") or "") for s in build_steps]
    assert "scripts/build_public_pool.py" in run_cmds
    assert "npm run build" in run_cmds
    assert any("upload-pages-artifact" in u for u in uses_list)

    deploy_steps = jobs["deploy"].get("steps") or []
    deploy_uses = [str(s.get("uses") or "") for s in deploy_steps]
    assert any("deploy-pages" in u for u in deploy_uses)
