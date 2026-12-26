"""Unit tests for optional AI pre-enrichment in scripts/build_public_pool.py & daily_pool schema."""

from __future__ import annotations

import copy
import gzip
import importlib.util
import json
import random
import sys
import types
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator, FormatChecker, ValidationError

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BUILD_POOL_PATH = PROJECT_ROOT / "scripts" / "build_public_pool.py"
DAILY_POOL_SCHEMA_PATH = PROJECT_ROOT / "registries" / "schema" / "daily_pool.schema.json"
WORKFLOW_PATH = PROJECT_ROOT / ".github" / "workflows" / "daily-pool.yml"


def _load_build_public_pool():
    spec = importlib.util.spec_from_file_location("build_public_pool_ai_test", BUILD_POOL_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["build_public_pool_ai_test"] = mod
    spec.loader.exec_module(mod)
    return mod


def _sample_pool_base() -> dict[str, Any]:
    return {
        "schema_version": "1.0",
        "generated_at": "2026-12-26T05:00:00Z",
        "date": "2026-12-26",
        "domains": {
            "semiconductors": {"label": "Semiconductors", "topic_keys": ["semiconductor_work"]},
            "tech_ai": {"label": "Tech & AI", "topic_keys": ["tech_ai"]},
        },
        "items": [
            {
                "id": "oa_item_0001",
                "title": "Foundry ramps high-NA EUV tool output for 2nm nodes",
                "source": "SemiEngineering",
                "url": "https://example.org/semi/euv-ramp",
                "domain": "semiconductors",
                "topic_key": "semiconductor_work",
                "tier": "tier_1_primary",
                "full_text_allowed": True,
                "content_type": "article",
                "lang": "en",
                "published_at": "2026-12-26T04:00:00Z",
                "snippet": "Leading chipmakers expanded pilot runs using high-NA EUV scanners with improved overlay control.",
                "ai_brief": {
                    "headline": "High-NA EUV Enters Pilot Production for 2nm Chips",
                    "hook": "Leading foundries are moving high-NA lithography into pilot runs, cutting multi-patterning masks on next-generation logic wafers.",
                    "paragraphs": [
                        "Semiconductor toolmakers and leading-edge foundries accelerated installation of high-NA EUV lithography systems for 2nm test lots, targeting sharper feature resolution with fewer etch steps.",
                        "If uptime meets production targets over the next two quarters, chipmakers could lower wafer cycle times and ease cost pressure on next-generation AI accelerators.",
                    ],
                    "why_it_matters": "High-NA adoption determines which foundries hold cost and density leadership beyond 2nm.",
                },
            },
            {
                "id": "wire_item_0002",
                "title": "Subscription wire headline with zero corroboration",
                "source": "Paywalled Daily",
                "url": "https://example.org/wire/paywalled-1",
                "domain": "tech_ai",
                "topic_key": "tech_ai",
                "tier": "tier_3_wire",
                "full_text_allowed": False,
                "content_type": "article",
                "lang": "en",
                "published_at": "2026-12-26T03:00:00Z",
                "snippet": "Short teaser only.",
            },
        ],
        "podcasts": [
            {
                "id": "pod_0001",
                "podcast_id": "asianometry",
                "podcast_name": "Asianometry",
                "title": "Packaging Bottlenecks with Dr. Maya Chen",
                "url": "https://example.org/podcasts/asianometry/ep1",
                "domains": ["semiconductors"],
                "tier": "tier_1_primary",
                "published_at": "2026-12-26T02:00:00Z",
                "transcript_source": "show_notes",
                "transcript_excerpt": "Dr. Maya Chen discusses advanced packaging substrates, CoWoS capacity, and thermal limits.",
                "youtube_video_id": "",
                "audio_url": "",
                "guest": "Dr. Maya Chen",
                "topics": ["Semiconductors & Compute"],
                "ai_takeaways": {
                    "guest": "Dr. Maya Chen",
                    "credibility": "Semiconductor packaging researcher and former foundry integration lead",
                    "takeaways": [
                        "CoWoS interposer capacity remains the primary bottleneck for frontier AI accelerator supply.",
                        "Glass core substrates promise lower warpage for large multi-chip modules later this decade.",
                        "Thermal dissipation limits now dictate package geometry as much as transistor scaling.",
                    ],
                    "verbatim_quote": "Packaging has moved from a back-end commodity to the central limiter of compute scaling.",
                },
            }
        ],
        "stats": {
            "feed_count": 2,
            "ok_feeds": 2,
            "failed_feeds": 0,
            "item_count": 2,
            "podcast_count": 1,
            "domain_count": 2,
            "ai_enriched_items": 1,
            "ai_enriched_podcasts": 1,
        },
    }


def test_schema_validates_enriched_and_legacy_daily_pool() -> None:
    schema = json.loads(DAILY_POOL_SCHEMA_PATH.read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema, format_checker=FormatChecker())

    enriched = _sample_pool_base()
    validator.validate(enriched)

    # Backward compatibility: legacy pool without ai_brief, ai_takeaways, or ai_enriched_*
    legacy = copy.deepcopy(enriched)
    del legacy["items"][0]["ai_brief"]
    del legacy["podcasts"][0]["ai_takeaways"]
    del legacy["stats"]["ai_enriched_items"]
    del legacy["stats"]["ai_enriched_podcasts"]
    validator.validate(legacy)

    # Invalid ai_brief (empty paragraphs) must fail validation
    bad_brief = copy.deepcopy(enriched)
    bad_brief["items"][0]["ai_brief"]["paragraphs"] = []
    with pytest.raises(ValidationError):
        validator.validate(bad_brief)

    # Unknown extra field on ai_brief must fail validation
    extra_brief = copy.deepcopy(enriched)
    extra_brief["items"][0]["ai_brief"]["unexpected"] = "nope"
    with pytest.raises(ValidationError):
        validator.validate(extra_brief)

    # Invalid ai_takeaways (empty takeaways) must fail validation
    bad_pod = copy.deepcopy(enriched)
    bad_pod["podcasts"][0]["ai_takeaways"]["takeaways"] = []
    with pytest.raises(ValidationError):
        validator.validate(bad_pod)


def test_paywall_wire_rule_never_enriches_uncorroborated_paywalled_items(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bpp = _load_build_public_pool()

    paywalled_no_key = {
        "id": "paywalled_001",
        "title": "Exclusive paywalled scoop without corroboration",
        "source": "Wall Street Journal",
        "url": "https://example.org/wsj/1",
        "domain": "finance",
        "topic_key": "business",
        "tier": "tier_1_primary",
        "full_text_allowed": False,
        "content_type": "article",
        "published_at": "2026-12-26T04:30:00Z",
        "snippet": "Paywalled teaser.",
    }
    paywalled_empty_corrob = {
        "id": "paywalled_002",
        "title": "Another paywalled wire with empty corroboration list",
        "source": "Financial Times",
        "url": "https://example.org/ft/2",
        "domain": "finance",
        "topic_key": "business",
        "tier": "tier_1_primary",
        "full_text_allowed": False,
        "content_type": "article",
        "published_at": "2026-12-26T04:20:00Z",
        "snippet": "Short paywalled blurb.",
        "corroborating_sources": [],
    }
    paywalled_corroborated = {
        "id": "corrob_003",
        "title": "Central bank signals slower pace of rate cuts",
        "source": "Financial Times",
        "url": "https://example.org/ft/3",
        "domain": "finance",
        "topic_key": "business",
        "tier": "tier_1_primary",
        "full_text_allowed": False,
        "content_type": "article",
        "published_at": "2026-12-26T04:10:00Z",
        "snippet": "Policymakers cited sticky services inflation.",
        "corroborating_sources": [
            {
                "source": "Reuters",
                "title": "Central bank officials point to cautious rate path",
                "url": "https://example.org/reuters/3",
                "summary": "Minutes show broad support for waiting on fresh inflation prints.",
            }
        ],
    }
    open_access = {
        "id": "open_004",
        "title": "Open-weights reasoning model matches frontier coding benchmarks",
        "source": "Ars Technica",
        "url": "https://example.org/ars/4",
        "domain": "tech_ai",
        "topic_key": "tech_ai",
        "tier": "tier_2_trade",
        "full_text_allowed": True,
        "content_type": "article",
        "published_at": "2026-12-26T04:05:00Z",
        "snippet": "A newly released open-weights model posted competitive scores across software engineering benchmarks while running on a single workstation GPU.",
    }

    assert bpp._is_eligible_for_ai_brief(paywalled_no_key) is False
    assert bpp._is_eligible_for_ai_brief(paywalled_empty_corrob) is False
    assert bpp._is_eligible_for_ai_brief(paywalled_corroborated) is True
    assert bpp._is_eligible_for_ai_brief(open_access) is True

    captured_prompts: list[str] = []

    def fake_gemini_json(api_key: str, prompt: str, **kwargs: Any) -> dict[str, Any]:
        captured_prompts.append(prompt)
        # Intentionally return entries for ALL ids, including paywalled ones, to test defense-in-depth
        return {
            "items": [
                {
                    "id": "paywalled_001",
                    "headline": "Should never be attached",
                    "hook": "Should never be attached to uncorroborated paywalled item.",
                    "paragraphs": ["Fabricated paywalled paragraph."],
                    "why_it_matters": "Must be ignored.",
                },
                {
                    "id": "paywalled_002",
                    "headline": "Should also never be attached",
                    "hook": "Should never be attached to empty-corroboration paywalled item.",
                    "paragraphs": ["Fabricated paragraph."],
                },
                {
                    "id": "corrob_003",
                    "headline": "Central Bank Signals Slower Rate-Cut Trajectory",
                    "hook": "Policymakers across major briefings pointed to sticky services inflation as reason to pause.",
                    "paragraphs": [
                        "Reports from the Financial Times and Reuters indicate central bank officials favor a cautious path on rate reductions after stubborn services inflation.",
                        "Traders are recalibrating bond yields ahead of next month's CPI release and policy press conference.",
                    ],
                    "why_it_matters": "Higher-for-longer rates keep financing costs elevated for capital-intensive sectors.",
                },
                {
                    "id": "open_004",
                    "headline": "Open-Weights Model Closes Frontier Coding Gap",
                    "hook": "A workstation-sized open-weights release matched top proprietary coding benchmarks in independent testing.",
                    "paragraphs": [
                        "Developers published an open-weights reasoning model that achieved parity with frontier coding systems while running locally on a single workstation GPU.",
                        "Lower inference barriers accelerate local enterprise deployment and intensify margin pressure on closed API providers.",
                    ],
                    "why_it_matters": "Local parity shifts competitive advantage from raw model weights to tooling and workflow integration.",
                },
            ]
        }

    monkeypatch.setattr(bpp, "_call_gemini_json", fake_gemini_json)

    items = [paywalled_no_key, paywalled_empty_corrob, paywalled_corroborated, open_access]
    enriched_items, enriched_pods = bpp._enrich_pool_with_ai(
        items, [], api_key="dummy-gemini-key", max_ai_items=10
    )

    assert enriched_items == 2
    assert enriched_pods == 0
    assert "ai_brief" not in paywalled_no_key
    assert "ai_brief" not in paywalled_empty_corrob
    assert "ai_brief" in paywalled_corroborated
    assert "ai_brief" in open_access

    # Verify prompt NEVER even sent paywalled uncorroborated items and tagged grounding_mode properly
    assert len(captured_prompts) == 1
    assert "paywalled_001" not in captured_prompts[0]
    assert "paywalled_002" not in captured_prompts[0]
    assert '"grounding_mode": "corroborated_headlines_only"' in captured_prompts[0]
    assert '"grounding_mode": "open_access"' in captured_prompts[0]


def test_ai_enrichment_call_budget_domain_spread_and_pii_scrubbing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bpp = _load_build_public_pool()

    # 75 open-access items across 15 domains + 16 podcasts
    items = []
    for idx in range(75):
        dom = f"domain_{idx % 15:02d}"
        items.append(
            {
                "id": f"item_{idx:04d}",
                "title": f"Domain {dom} breakthrough story {idx}",
                "source": "Open Journal",
                "url": f"https://example.org/{dom}/{idx}",
                "domain": dom,
                "topic_key": dom,
                "tier": "tier_1_primary" if idx % 3 == 0 else "tier_2_trade",
                "full_text_allowed": True,
                "content_type": "article",
                "published_at": f"2026-12-26T{idx % 24:02d}:00:00Z",
                "snippet": "Concrete technical development with verified open-access details and measurable results.",
            }
        )

    podcasts = []
    for idx in range(16):
        podcasts.append(
            {
                "id": f"pod_{idx:04d}",
                "podcast_id": f"show_{idx}",
                "podcast_name": f"Show {idx}",
                "title": f"Episode {idx} with Guest {idx}",
                "url": f"https://example.org/pod/{idx}",
                "domains": [f"domain_{idx % 15:02d}"],
                "tier": "tier_1_primary" if idx < 8 else "tier_2_trade",
                "published_at": "2026-12-26T04:00:00Z",
                "transcript_source": "podcast_2_transcript" if idx < 6 else "show_notes",
                "transcript_excerpt": "Detailed technical conversation on industry shifts and manufacturing bottlenecks.",
                "guest": f"Guest {idx}",
            }
        )

    call_log: list[str] = []

    def fake_gemini_json(api_key: str, prompt: str, **kwargs: Any) -> dict[str, Any]:
        call_log.append(prompt)
        if '"podcasts": [' in prompt:
            out_pods = []
            for p in podcasts:
                if f'"{p["id"]}"' in prompt:
                    out_pods.append(
                        {
                            "id": p["id"],
                            "guest": p["guest"],
                            "credibility": "Industry analyst and infrastructure researcher",
                            "takeaways": [
                                "Takeaway 1 with concrete insight for readers.",
                                "Takeaway 2 scrubbed of alice@example.com cleanly.",
                                "Takeaway 3 highlighting long-term implications.",
                            ],
                            "verbatim_quote": "Supply chains now define product roadmaps.",
                        }
                    )
            return {"podcasts": out_pods}

        out_items = []
        for it in items:
            if f'"{it["id"]}"' in prompt:
                out_items.append(
                    {
                        "id": it["id"],
                        "headline": f"<b>Crisp Headline</b> for {it['id']}",
                        "hook": "Sharp summary without alice@example.com leakage.",
                        "paragraphs": [
                            "First grounded paragraph detailing facts, actors, and technical mechanism.",
                            "Second grounded paragraph covering strategic outlook and next milestones.",
                        ],
                        "why_it_matters": "Shifts competitive economics across the sector.",
                    }
                )
        return {"items": out_items}

    monkeypatch.setattr(bpp, "_call_gemini_json", fake_gemini_json)

    enriched_items, enriched_pods = bpp._enrich_pool_with_ai(
        items, podcasts, api_key="dummy-gemini-key", max_ai_items=60, max_ai_podcasts=12
    )

    assert len(call_log) <= 4
    assert len(call_log) == 4  # 3 item batches (20 each) + 1 podcast batch (12)
    assert enriched_items == 60
    assert enriched_pods == 12

    # Round-robin spread guarantees ALL 15 domains have enriched stories (4 each for 60/15)
    dom_counts: dict[str, int] = {}
    for it in items:
        if "ai_brief" in it:
            dom_counts[it["domain"]] = dom_counts.get(it["domain"], 0) + 1
            assert "<b>" not in it["ai_brief"]["headline"]
            assert "alice@example.com" not in it["ai_brief"]["hook"]
    assert len(dom_counts) == 15
    assert all(cnt == 4 for cnt in dom_counts.values())

    for p in podcasts:
        if "ai_takeaways" in p:
            assert all("alice@example.com" not in t for t in p["ai_takeaways"]["takeaways"])


def test_model_fallback_chain_order(monkeypatch: pytest.MonkeyPatch) -> None:
    bpp = _load_build_public_pool()
    assert bpp.AI_ENRICH_MODELS == (
        "gemini-3.1-flash-lite",
        "gemini-3.5-flash-lite",
        "gemini-3.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-2.5-flash",
    )

    tried_models: list[str] = []
    seen_configs: dict[str, dict[str, Any]] = {}

    class FakeModels:
        def generate_content(self, *, model: str, contents: Any, config: Any) -> Any:
            tried_models.append(model)
            seen_configs[model] = dict(config)
            if model == "gemini-3.1-flash-lite":
                raise RuntimeError("429 RESOURCE_EXHAUSTED")
            if model == "gemini-3.5-flash-lite":
                return SimpleNamespace(text="not valid json at all")
            return SimpleNamespace(text='{"items": [{"id": "ok"}]}')

    class FakeClient:
        def __init__(self, **kwargs: Any) -> None:
            self.models = FakeModels()

    fake_types = types.SimpleNamespace(
        HttpOptions=lambda **kw: kw,
        ThinkingConfig=lambda **kw: kw,
        GenerateContentConfig=lambda **kw: kw,
    )
    fake_genai = types.ModuleType("google.genai")
    fake_genai.Client = FakeClient  # type: ignore[attr-defined]
    fake_genai.types = fake_types  # type: ignore[attr-defined]

    fake_google = types.ModuleType("google")
    fake_google.genai = fake_genai  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "google", fake_google)
    monkeypatch.setitem(sys.modules, "google.genai", fake_genai)

    result = bpp._call_gemini_json("dummy-gemini-key", "test prompt")
    assert result == {"items": [{"id": "ok"}]}
    assert tried_models == [
        "gemini-3.1-flash-lite",
        "gemini-3.5-flash-lite",
        "gemini-3.5-flash",
    ]
    # Regression check: flash-lite models must NOT receive thinking_config (400 on 3.5-flash-lite),
    # while non-lite thinking models (3.5-flash) MUST get thinking_budget=0 to avoid JSON truncation.
    assert "thinking_config" not in seen_configs["gemini-3.1-flash-lite"]
    assert "thinking_config" not in seen_configs["gemini-3.5-flash-lite"]
    assert seen_configs["gemini-3.5-flash"]["thinking_config"] == {"thinking_budget": 0}


def test_idx_fallback_recovers_hex_id_typo_without_breaking_paywall_rule(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bpp = _load_build_public_pool()

    oa_item = {
        "id": "d61a5893148d",
        "title": "Court orders halt to smart glasses sales over privacy rules",
        "source": "The Verge",
        "url": "https://example.org/verge/glasses",
        "domain": "tech_ai",
        "topic_key": "tech_ai",
        "tier": "tier_1_primary",
        "full_text_allowed": True,
        "content_type": "article",
        "published_at": "2026-12-26T04:00:00Z",
        "snippet": "A court ordered a halt to smart glasses sales citing GDPR privacy safeguards.",
    }
    paywalled_item = {
        "id": "paywalled_999",
        "title": "Paywalled scoop with zero corroboration",
        "source": "Paywalled Wire",
        "url": "https://example.org/wire/999",
        "domain": "tech_ai",
        "topic_key": "tech_ai",
        "tier": "tier_1_primary",
        "full_text_allowed": False,
        "content_type": "article",
        "published_at": "2026-12-26T05:00:00Z",
        "snippet": "Paywalled blurb.",
    }
    pod = {
        "id": "abcdef123456",
        "podcast_id": "dwarkesh",
        "podcast_name": "Dwarkesh Podcast",
        "title": "Robotics Scaling",
        "url": "https://example.org/pod/1",
        "domains": ["tech_ai"],
        "tier": "tier_1_primary",
        "published_at": "2026-12-26T04:00:00Z",
        "transcript_source": "show_notes",
        "transcript_excerpt": "Detailed discussion on robotics training data.",
        "guest": "Guest Researcher",
    }

    def fake_typo_gemini(api_key: str, prompt: str, **kwargs: Any) -> dict[str, Any]:
        if '"podcasts": [' in prompt:
            return {
                "podcasts": [
                    {
                        "idx": 1,
                        "id": "abcdef999999",  # Typoed hex ID recovered via idx=1
                        "guest": "Guest Researcher",
                        "credibility": "Robotics and reinforcement learning specialist",
                        "takeaways": ["Real-world data drives embodied AI progress."],
                        "verbatim_quote": "Experience beats static datasets.",
                    }
                ]
            }
        return {
            "items": [
                {
                    "idx": 1,
                    "id": "d189f0295ca5",  # Exact real-world hex typo observed in live testing
                    "headline": "Dutch Court Halts Smart Glasses Sales\x07",
                    "hook": "Judges cited GDPR safeguards in blocking retail distribution across the Netherlands.",
                    "paragraphs": [
                        "A Dutch court ordered an immediate halt to smart glasses sales after finding privacy safeguards fell short of GDPR rules.",
                        "The ruling sets an enforcement precedent for camera-equipped wearables across European consumer markets.",
                    ],
                    "why_it_matters": "Wearable hardware makers face tighter EU privacy compliance gates before launch.",
                }
            ]
        }

    monkeypatch.setattr(bpp, "_call_gemini_json", fake_typo_gemini)

    n_items, n_pods = bpp._enrich_pool_with_ai(
        [paywalled_item, oa_item], [pod], api_key="dummy-gemini-key", max_ai_items=10
    )
    assert n_items == 1
    assert n_pods == 1
    assert "ai_brief" in oa_item
    assert "\x07" not in oa_item["ai_brief"]["headline"]
    assert "ai_brief" not in paywalled_item
    assert "ai_takeaways" in pod


def test_extract_json_object_repairs_trailing_commas_arrays_and_control_chars() -> None:
    bpp = _load_build_public_pool()

    # Trailing comma inside markdown code fence + illegal control char
    raw_fenced = '```json\n{"items": [{"id": "a", "headline": "Clean\x07",},],}\n```'
    parsed = bpp._extract_json_object(raw_fenced)
    assert parsed["items"][0]["id"] == "a"

    # Top-level JSON array normalized cleanly
    raw_array = '[{"idx": 1, "id": "x"}]'
    parsed_arr = bpp._extract_json_object(raw_array)
    assert parsed_arr["items"][0]["id"] == "x"
    assert parsed_arr["podcasts"][0]["id"] == "x"


def test_graceful_fallback_when_key_missing_disabled_or_api_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bpp = _load_build_public_pool()

    def fake_fetch_public_feed(feed: Any, topic_key: str, domain: str, timeout: float):
        item = {
            "title": f"{feed.name} reports {domain} milestone",
            "source": feed.name,
            "url": f"https://example.org/{feed.id}/story-1",
            "domain": domain,
            "topic_key": topic_key,
            "tier": feed.tier,
            "full_text_allowed": bool(feed.full_text_allowed),
            "content_type": "paper" if feed.kind in ("arxiv", "biorxiv", "pubmed") else "article",
            "lang": feed.lang,
            "published_at": "2026-12-26T04:00:00Z",
            "snippet": f"Verified summary for {feed.name} covering {domain} developments.",
        }
        return feed.id, True, [item], ""

    def fake_fetch_one_podcast(pod: Any, today: Any, seen_urls: set, seen_titles: set):
        return SimpleNamespace(
            podcast_id=pod.id,
            podcast_name=pod.name,
            title=f"{pod.name} Weekly Briefing",
            url=f"https://example.org/podcasts/{pod.id}/ep1",
            domains=pod.domains,
            tier=pod.tier,
            published_at="2026-12-26T03:00:00Z",
            transcript_source="show_notes",
            transcript_text="Guest insights covering frontier tech and global markets.",
            youtube_video_id="",
            audio_url="",
        )

    monkeypatch.setattr(bpp, "_fetch_public_feed", fake_fetch_public_feed)
    monkeypatch.setattr(bpp, "_fetch_one_podcast", fake_fetch_one_podcast)
    monkeypatch.setattr(bpp, "_fetch_market_quotes_batch", lambda max_workers=4: {})

    # 1. Missing GEMINI_API_KEY -> cleanly skips AI enrichment with 0 calls
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    gemini_calls = 0

    def fail_if_called(*args: Any, **kwargs: Any) -> dict[str, Any]:
        nonlocal gemini_calls
        gemini_calls += 1
        raise AssertionError("Gemini should not be called without API key or with --no-enrich-ai")

    monkeypatch.setattr(bpp, "_call_gemini_json", fail_if_called)

    out1 = tmp_path / "no_key_pool.json"
    s1 = bpp.build_public_pool(output_path=out1, catalog_output_path=tmp_path / "cat1.json", max_workers=4)
    assert gemini_calls == 0
    assert s1["stats"]["ai_enriched_items"] == 0
    assert s1["stats"]["ai_enriched_podcasts"] == 0

    # 2. GEMINI_API_KEY present, but enrich_ai=False (--no-enrich-ai) -> 0 calls
    monkeypatch.setenv("GEMINI_API_KEY", "dummy-gemini-key")
    out2 = tmp_path / "disabled_pool.json"
    s2 = bpp.build_public_pool(
        output_path=out2, catalog_output_path=tmp_path / "cat2.json", max_workers=4, enrich_ai=False
    )
    assert gemini_calls == 0
    assert s2["stats"]["ai_enriched_items"] == 0

    # 3. GEMINI_API_KEY present, API errors out -> graceful fallback, valid pool still written!
    def raise_api_error(*args: Any, **kwargs: Any) -> dict[str, Any]:
        raise RuntimeError("503 Service Unavailable")

    monkeypatch.setattr(bpp, "_call_gemini_json", raise_api_error)
    out3 = tmp_path / "error_pool.json"
    s3 = bpp.build_public_pool(
        output_path=out3, catalog_output_path=tmp_path / "cat3.json", max_workers=4, max_ai_items=10
    )
    assert out3.exists()
    assert s3["stats"]["ai_enriched_items"] == 0
    assert s3["stats"]["ai_enriched_podcasts"] == 0

    # 4. GEMINI_API_KEY present, mocked LLM succeeds -> schema-valid enriched pool + zero paywalled briefs
    def fake_success(api_key: str, prompt: str, **kwargs: Any) -> dict[str, Any]:
        # Parse embedded JSON array from prompt so we return valid briefs for every requested ID
        if '"podcasts": [' in prompt:
            marker = "Podcasts:\n"
            tail = prompt.split(marker, 1)[1].split("\n\nReturn ONLY", 1)[0]
            rows = json.loads(tail)
            return {
                "podcasts": [
                    {
                        "id": r["id"],
                        "guest": r.get("guest_hint") or "Host",
                        "credibility": "Veteran industry researcher and podcast contributor",
                        "takeaways": [
                            "Key structural shift underway across sector supply chains.",
                            "Capital intensity favors scaled operators with process discipline.",
                            "Watch upcoming quarterly capacity disclosures for confirmation.",
                        ],
                        "verbatim_quote": "Execution cadence beats hype over a five-year horizon.",
                    }
                    for r in rows
                ]
            }
        marker = "Stories:\n"
        tail = prompt.split(marker, 1)[1].split("\n\nReturn ONLY", 1)[0]
        rows = json.loads(tail)
        return {
            "items": [
                {
                    "id": r["id"],
                    "headline": f"Key Shift in {r['domain'].replace('_', ' ').title()}",
                    "hook": "Verified reporting points to concrete operational changes across the sector.",
                    "paragraphs": [
                        "Primary sources outlined concrete milestones and technical progress based on newly released public data.",
                        "Analysts are watching supply bottlenecks and regulatory timelines over the coming quarter.",
                    ],
                    "why_it_matters": "Sets the near-term benchmark for peers and downstream customers.",
                }
                for r in rows
            ]
        }

    monkeypatch.setattr(bpp, "_call_gemini_json", fake_success)
    out4 = tmp_path / "enriched_pool.json"
    s4 = bpp.build_public_pool(
        output_path=out4,
        catalog_output_path=tmp_path / "cat4.json",
        max_workers=4,
        max_ai_items=12,
        max_ai_podcasts=4,
    )
    assert s4["gzip_bytes"] < 512_000
    assert s4["stats"]["ai_enriched_items"] == 12
    assert s4["stats"]["ai_enriched_podcasts"] == 4

    pool_data = json.loads(out4.read_text(encoding="utf-8"))
    schema = json.loads(DAILY_POOL_SCHEMA_PATH.read_text(encoding="utf-8"))
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(pool_data)

    # Strict Paywall Wire Rule verified across the entire output file
    for it in pool_data["items"]:
        if not it["full_text_allowed"] and not it.get("corroborating_sources"):
            assert "ai_brief" not in it


def test_cli_flags_parse_enrich_ai_and_max_ai_items(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bpp = _load_build_public_pool()
    recorded: list[dict[str, Any]] = []

    def fake_build_public_pool(**kwargs: Any) -> dict[str, Any]:
        recorded.append(kwargs)
        return {
            "output": str(kwargs["output_path"]),
            "gzip_bytes": 1024,
            "raw_bytes": 4096,
            "stats": {
                "item_count": 10,
                "podcast_count": 2,
                "domain_count": 5,
                "ok_feeds": 5,
                "feed_count": 5,
                "ai_enriched_items": 0,
                "ai_enriched_podcasts": 0,
            },
        }

    monkeypatch.setattr(bpp, "build_public_pool", fake_build_public_pool)

    out = str(tmp_path / "pool.json")
    assert bpp.main(["--output", out]) == 0
    assert recorded[-1]["enrich_ai"] is None
    assert recorded[-1]["max_ai_items"] == 60
    assert recorded[-1]["max_ai_podcasts"] == 12

    assert bpp.main(["--output", out, "--no-enrich-ai", "--max-ai-items", "25"]) == 0
    assert recorded[-1]["enrich_ai"] is False
    assert recorded[-1]["max_ai_items"] == 25

    assert bpp.main(["--output", out, "--enrich-ai", "--max-ai-items", "45", "--max-ai-podcasts", "8"]) == 0
    assert recorded[-1]["enrich_ai"] is True
    assert recorded[-1]["max_ai_items"] == 45
    assert recorded[-1]["max_ai_podcasts"] == 8


def test_size_budget_guard_trims_ai_brief_before_core_items() -> None:
    bpp = _load_build_public_pool()
    rng = random.Random(7)

    def _rand_words(n: int) -> str:
        return " ".join(f"{rng.getrandbits(32):08x}" for _ in range(n))

    items = []
    for i in range(60):
        item: dict[str, Any] = {
            "id": f"core_{i:04d}",
            "title": f"Core story {i} about global industry shifts",
            "source": f"Source {i % 5}",
            "url": f"https://example.org/core/{i}",
            "domain": f"dom_{i % 10}",
            "topic_key": f"dom_{i % 10}",
            "tier": "tier_1_primary" if i < 20 else ("tier_2_trade" if i < 40 else "tier_3_wire"),
            "full_text_allowed": True,
            "content_type": "article",
            "lang": "en",
            "published_at": "2026-12-26T04:00:00Z",
            "snippet": f"Standard compact core snippet for story {i}.",
            "ai_brief": {
                "headline": f"Headline {i} {_rand_words(6)}",
                "hook": _rand_words(20),
                "paragraphs": [_rand_words(80), _rand_words(80)],
                "why_it_matters": _rand_words(16),
            },
        }
        items.append(item)

    podcasts = [
        {
            "id": f"pod_{i:03d}",
            "podcast_id": f"show_{i}",
            "podcast_name": f"Show {i}",
            "title": f"Episode {i}",
            "url": f"https://example.org/pod/{i}",
            "domains": ["dom_0"],
            "tier": "tier_1_primary",
            "published_at": "2026-12-26T03:00:00Z",
            "transcript_source": "show_notes",
            "transcript_excerpt": "Compact podcast notes.",
            "ai_takeaways": {
                "guest": f"Guest {i}",
                "credibility": _rand_words(10),
                "takeaways": [_rand_words(20), _rand_words(20), _rand_words(20)],
                "verbatim_quote": _rand_words(18),
            },
        }
        for i in range(6)
    ]

    pool = {
        "schema_version": "1.0",
        "generated_at": "2026-12-26T05:00:00Z",
        "date": "2026-12-26",
        "domains": {f"dom_{i}": {"label": f"Dom {i}", "topic_keys": [f"dom_{i}"]} for i in range(10)},
        "items": items,
        "podcasts": podcasts,
        "stats": {
            "feed_count": 10,
            "ok_feeds": 10,
            "failed_feeds": 0,
            "item_count": len(items),
            "podcast_count": len(podcasts),
            "domain_count": 10,
            "ai_enriched_items": len(items),
            "ai_enriched_podcasts": len(podcasts),
        },
    }

    # Measure pool size with all AI briefs vs without any AI briefs
    with_ai_gz = len(gzip.compress(json.dumps(pool, separators=(",", ":")).encode("utf-8"), compresslevel=9))
    base_only = copy.deepcopy(pool)
    for it in base_only["items"]:
        it.pop("ai_brief", None)
    for p in base_only["podcasts"]:
        p.pop("ai_takeaways", None)
    base_gz = len(gzip.compress(json.dumps(base_only, separators=(",", ":")).encode("utf-8"), compresslevel=9))

    # Set budget midway between base_gz and with_ai_gz so Pass 0 trims some ai_briefs while keeping ALL 60 core items
    mid_budget = base_gz + (with_ai_gz - base_gz) // 2
    assert with_ai_gz > mid_budget > base_gz

    final_gz = bpp._enforce_size_budget(pool, max_gzip_bytes=mid_budget)
    assert final_gz <= mid_budget
    assert len(pool["items"]) == 60  # ZERO core items dropped!
    assert pool["stats"]["item_count"] == 60
    remaining_ai = sum(1 for it in pool["items"] if "ai_brief" in it)
    assert 0 < remaining_ai < 60
    assert pool["stats"]["ai_enriched_items"] == remaining_ai
    # Highest-signal tier_1_primary items should survive longer than tier_3_wire items
    tier1_kept = sum(1 for it in pool["items"] if it["tier"] == "tier_1_primary" and "ai_brief" in it)
    tier3_kept = sum(1 for it in pool["items"] if it["tier"] == "tier_3_wire" and "ai_brief" in it)
    assert tier1_kept >= tier3_kept

    # Tighter budget just above base_gz trims ALL remaining ai_brief AND ai_takeaways before any core items
    tight_budget = base_gz + 150
    final_tight_gz = bpp._enforce_size_budget(pool, max_gzip_bytes=tight_budget)
    assert final_tight_gz <= tight_budget
    assert len(pool["items"]) == 60
    assert len(pool["podcasts"]) == 6
    assert pool["stats"]["ai_enriched_items"] == 0
    assert pool["stats"]["ai_enriched_podcasts"] == 0
    assert all("ai_brief" not in it for it in pool["items"])
    assert all("ai_takeaways" not in p for p in pool["podcasts"])


def test_daily_pool_workflow_passes_gemini_secret() -> None:
    wf = yaml.safe_load(WORKFLOW_PATH.read_text(encoding="utf-8"))
    steps = wf["jobs"]["build"]["steps"]
    pool_steps = [s for s in steps if "scripts/build_public_pool.py" in str(s.get("run") or "")]
    assert len(pool_steps) == 1
    env_block = pool_steps[0].get("env") or {}
    assert env_block.get("GEMINI_API_KEY") == "${{ secrets.GEMINI_API_KEY }}"
