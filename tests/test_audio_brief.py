"""Black-box tests for Morning Audio compiler, mocked Gemini TTS -> MP3, :8091 routes, and audio config."""

from __future__ import annotations

import base64
import io
import json
import sys
import threading
import types
import urllib.error
import urllib.request
import wave
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from morning_gazette import audio_brief, dashboard
from morning_gazette.config import GazetteConfig, load_config


def _make_sample_edition(date_str: str = "2026-12-25", reader_id: str | None = None) -> dict[str, Any]:
    ed: dict[str, Any] = {
        "schema_version": 4,
        "date": date_str,
        "date_display": "Friday, December 25, 2026",
        "title": "THE MORNING GAZETTE",
        "reader_name": "Alex",
        "edition_label": "Morning Edition",
        "weather": {
            "location": "Austin, TX",
            "unit_symbol": "°C",
            "current_temp": 18,
            "condition": "Clear",
            "high": 22,
            "low": 10,
        },
        "secondary_weather": {
            "location": "Pune, IN",
            "unit_symbol": "°F",
            "current_temp": 75,
            "condition": "Sunny",
            "high": 82,
            "low": 61,
        },
        "stock_quotes": [
            {"symbol": "LRCX", "label": "Lam Research", "price": "$85.00", "change_pct": "+1.5%", "is_up": True},
            {"symbol": "^GSPC", "label": "^GSPC", "price": "5900", "change_pct": "-0.3%", "is_up": False},
        ],
        "editors_brief": {
            "headline": "TSMC EUV Expansion & $1.5B Grid Upgrade",
            "body": "Lead summary citing [[semiconductors:1]] and [[2]] with **bold** `code` and https://example.org/skip.",
            "paragraphs": [
                "### Overview\nTSMC expands EUV capacity at 18°C cleanrooms [[semiconductors:1]] with $1.5B YoY capex.",
                "See [full memo](https://example.org/memo) and https://example.org/raw-url for details [[2]].",
            ],
        },
        "sections": [
            {
                "slug": "semiconductors",
                "title": "Semiconductors & Chips",
                "kind": "news",
                "editorial_headline": "EUV and Metrology",
                "editorial_paragraphs": ["TSMC accelerates High-NA EUV adoption [[1]]."],
                "articles": [
                    {
                        "index": 1,
                        "title": "TSMC Orders Next-Gen EUV Scanners at 20°C / 68°F",
                        "source": "SemiEngineering",
                        "summary_paragraphs": ["Production climbs 12% YoY across 2nm lines [[1]]."],
                        "corroborating_sources": [{"source": "IEEE Spectrum"}],
                        "is_wire_only": False,
                        "is_outside_bubble": False,
                        "content_type": "article",
                    },
                    {
                        "index": 2,
                        "title": "Grid Transformers Face Multi-Year Wait",
                        "source": "Reuters",
                        "summary_paragraphs": ["Utility lead times stretch beyond 36 months."],
                        "corroborating_sources": [],
                        "is_wire_only": True,
                        "is_outside_bubble": True,
                        "why_selected": "Outside bubble: power bottleneck",
                        "content_type": "article",
                    },
                    {
                        "index": 3,
                        "title": "Asianometry on EUV Optics",
                        "source": "Asianometry",
                        "content_type": "podcast_brief",
                        "is_wire_only": False,
                        "is_outside_bubble": False,
                        "podcast_brief": {
                            "guest": "Host Solo",
                            "takeaways": ["Multilayer Bragg mirrors reflect 13.5nm light."],
                        },
                    },
                ],
            },
            {
                "slug": "leisure",
                "title": "Morning Leisure",
                "kind": "leisure",
                "articles": [],
                "leisure": {
                    "word": {"word": "pellucid", "definition": "translucently clear"},
                    "quote": {"text": "Simplicity is reliability.", "author": "Dijkstra"},
                    "story": {"title": "The Quiet Lab", "paragraphs": ["Morning light hit the bench."]},
                    "brainteaser": {"question": "What gets wetter as it dries?", "answer": "A towel."},
                },
            },
        ],
        "audio": None,
    }
    if reader_id:
        ed["reader_id"] = reader_id
        ed["reader_name"] = reader_id.title()
    return ed


def _make_wav_bytes(duration_sec: float = 0.15, sample_rate: int = 24000) -> bytes:
    n_samples = int(duration_sec * sample_rate)
    pcm = b"\x01\x00" * n_samples
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return buf.getvalue()


def test_compile_audio_script_styles_stripping_and_expansions() -> None:
    edition = _make_sample_edition()
    cfg = GazetteConfig(reader_name="Alex")

    # executive_5m
    exec_text, exec_turns = audio_brief.compile_audio_script(edition, "executive_5m", cfg)
    assert exec_text and exec_turns
    assert all(t["speaker"] == "Anchor" for t in exec_turns)
    assert "[[" not in exec_text
    assert "https://" not in exec_text
    assert "**" not in exec_text
    assert "`" not in exec_text
    assert "###" not in exec_text
    assert "T S M C" in exec_text
    assert "E U V" in exec_text
    assert "year over year" in exec_text
    assert "degrees Celsius" in exec_text
    assert "1.5 billion dollars" in exec_text
    assert "degrees Fahrenheit" in exec_text or "°F" not in exec_text

    # deep_dive_10m
    dd_text, dd_turns = audio_brief.compile_audio_script(edition, "deep_dive_10m", cfg)
    speakers = {t["speaker"] for t in dd_turns}
    assert speakers == {"Anchor", "Analyst"}
    assert "Anchor:" in dd_text and "Analyst:" in dd_text
    assert "[[" not in dd_text and "https://" not in dd_text

    # cozy_5m
    cozy_text, cozy_turns = audio_brief.compile_audio_script(edition, "cozy_5m", cfg)
    assert cozy_turns and all(t["speaker"] == "Host" for t in cozy_turns)
    assert "pellucid" in cozy_text
    assert "The Quiet Lab" in cozy_text
    assert "What gets wetter as it dries?" in cozy_text

    # none
    none_text, none_turns = audio_brief.compile_audio_script(edition, "none", cfg)
    assert none_text == ""
    assert none_turns == []


def test_synthesize_audio_single_and_multichunk_mp3_and_fallbacks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    recorded_clients: list[dict[str, Any]] = []
    recorded_calls: list[dict[str, Any]] = []

    wav_bytes = _make_wav_bytes(0.25, 24000)
    pcm_bytes = b"\x02\x00" * 4800

    class FakeClient:
        def __init__(self, api_key: str | None = None, http_options: dict[str, Any] | None = None):
            recorded_clients.append({"api_key": api_key, "http_options": http_options})
            self.interactions = self

        def create(self, **kwargs: Any) -> Any:
            recorded_calls.append(kwargs)
            mime = kwargs["response_format"]["mime_type"]
            raw = wav_bytes if mime == "audio/wav" else pcm_bytes
            block = types.SimpleNamespace(data=base64.b64encode(raw).decode("ascii"), mime_type=mime)
            return types.SimpleNamespace(output_audio=block)

    fake_genai = types.ModuleType("google.genai")
    fake_genai.Client = FakeClient  # type: ignore[attr-defined]
    fake_google = types.ModuleType("google")
    fake_google.genai = fake_genai  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "google", fake_google)
    monkeypatch.setitem(sys.modules, "google.genai", fake_genai)

    # 1) Missing API key -> graceful None
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    ed = _make_sample_edition("2026-12-25")
    no_key_cfg = GazetteConfig(audio_enabled=True, gemini_api_key=None)
    assert audio_brief.synthesize_audio_brief(ed, "executive_5m", no_key_cfg, output_dir=tmp_path) is None

    # 2) Single-chunk executive_5m -> v1beta + audio/wav -> lameenc MP3 file
    cfg = GazetteConfig(audio_enabled=True, gemini_api_key="dummy-tts-key", audio_voice="Kore", audio_cohost_voice="Puck")
    meta = audio_brief.synthesize_audio_brief(ed, "executive_5m", cfg, output_dir=tmp_path, reader_id="r1")
    assert meta is not None
    assert meta["style"] == "executive_5m"
    assert meta["mime_type"] == "audio/mpeg"
    assert meta["duration_sec"] >= 1
    out_mp3 = tmp_path / "morning-gazette-2026-12-25-r1.mp3"
    assert out_mp3.exists() and out_mp3.stat().st_size > 100
    assert recorded_clients[0]["http_options"] == {"api_version": "v1beta"}
    assert recorded_calls[0]["response_format"]["mime_type"] == "audio/wav"

    # 3) Multi-chunk deep_dive_10m (>3200 chars) -> audio/l16 24000Hz + 2-speaker speech_config -> MP3
    recorded_calls.clear()
    long_ed = _make_sample_edition("2026-12-25")
    for sec_i in range(1, 6):
        long_ed["sections"].insert(
            0,
            {
                "slug": f"sec_{sec_i}",
                "title": f"Frontier Sector {sec_i}",
                "kind": "news",
                "editorial_paragraphs": [
                    f"Detailed multi-sentence sector synthesis {sec_i} covering manufacturing capacity, capital spending, supply chain resilience, and foundational research across international laboratories. " * 3
                ],
                "articles": [
                    {
                        "index": 1,
                        "title": f"Major Technical Milestone {sec_i} Expands Throughput Across Fabrication Plants",
                        "source": "IEEE Spectrum",
                        "summary_paragraphs": [
                            f"Engineers reported steady operational improvements across pilot lines in quarter {sec_i}, reducing defect rates while lowering thermal dissipation."
                        ],
                        "corroborating_sources": [{"source": "Ars Technica"}],
                        "is_wire_only": False,
                        "is_outside_bubble": False,
                        "content_type": "article",
                    },
                    {
                        "index": 2,
                        "title": f"Policy Shift {sec_i} Redefines Long-Horizon Infrastructure Financing",
                        "source": "Quanta Magazine",
                        "summary_paragraphs": [
                            "Grid regulators and research consortia finalized multi-year interoperability standards."
                        ],
                        "corroborating_sources": [],
                        "is_wire_only": False,
                        "is_outside_bubble": True,
                        "why_selected": "Outside bubble: infrastructure policy",
                        "content_type": "article",
                    },
                ],
            },
        )
    dd_meta = audio_brief.synthesize_audio_brief(long_ed, "deep_dive_10m", cfg, output_dir=tmp_path)
    assert dd_meta is not None
    assert dd_meta["mime_type"] == "audio/mpeg"
    assert (tmp_path / "morning-gazette-2026-12-25.mp3").exists()
    assert len(recorded_calls) >= 2
    assert recorded_calls[0]["response_format"] == {"type": "audio", "mime_type": "audio/l16", "sample_rate": 24000}
    assert any(
        isinstance(c["generation_config"].get("speech_config"), dict)
        and "speakers" in c["generation_config"]["speech_config"]
        for c in recorded_calls
    )

    # 4) TTS 429 error across models -> graceful None (never raises)
    def failing_create(**kwargs: Any) -> Any:
        raise RuntimeError("429 RESOURCE_EXHAUSTED")

    monkeypatch.setattr(FakeClient, "create", staticmethod(failing_create))
    assert audio_brief.synthesize_audio_brief(ed, "executive_5m", cfg, output_dir=tmp_path, force=True) is None

    # 5) MP3 encoder failure -> graceful WAV fallback
    class OkWavClient(FakeClient):
        def create(self, **kwargs: Any) -> Any:
            block = types.SimpleNamespace(data=base64.b64encode(wav_bytes).decode("ascii"), mime_type="audio/wav")
            return types.SimpleNamespace(output_audio=block)

    fake_genai.Client = OkWavClient  # type: ignore[attr-defined]
    monkeypatch.setattr(audio_brief, "_encode_pcm_to_mp3", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no encoder")))
    wav_meta = audio_brief.synthesize_audio_brief(ed, "executive_5m", cfg, output_dir=tmp_path, reader_id="wavtest")
    assert wav_meta is not None
    assert wav_meta["mime_type"] == "audio/wav"
    assert (tmp_path / "morning-gazette-2026-12-25-wavtest.wav").exists()


def test_dashboard_audio_streaming_podcast_rss_and_reader_propagation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(dashboard, "EDITIONS_DIR", tmp_path)

    date_str = "2026-12-25"
    audio_bytes = b"ID3" + bytes(range(256)) + b"\xff\xfb\x90\x00" * 20
    (tmp_path / f"morning-gazette-{date_str}-r1.mp3").write_bytes(audio_bytes)
    (tmp_path / f"morning-gazette-{date_str}.mp3").write_bytes(audio_bytes)

    r1_ed = _make_sample_edition(date_str, reader_id="r1")
    r1_ed["audio"] = {
        "style": "executive_5m",
        "duration_sec": 305,
        "file_path": str(tmp_path / f"morning-gazette-{date_str}-r1.mp3"),
        "mime_type": "audio/mpeg",
        "script_words": 740,
        "script_summary": "Morning executive summary",
        "generated_at": "2026-12-25T07:02:00Z",
    }
    master_ed = _make_sample_edition(date_str)
    master_ed["audio"] = {
        "style": "executive_5m",
        "duration_sec": 310,
        "file_path": str(tmp_path / f"morning-gazette-{date_str}.mp3"),
        "mime_type": "audio/mpeg",
        "script_words": 750,
        "script_summary": "Master executive summary",
        "generated_at": "2026-12-25T07:00:00Z",
    }
    (tmp_path / f"morning-gazette-{date_str}-r1.json").write_text(json.dumps(r1_ed), encoding="utf-8")
    (tmp_path / f"morning-gazette-{date_str}.json").write_text(json.dumps(master_ed), encoding="utf-8")

    server = ThreadingHTTPServer(("127.0.0.1", 0), dashboard.GazetteHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        base = f"http://127.0.0.1:{port}"

        # Page 1 with ?reader=r1 renders audio player & propagates reader param
        with urllib.request.urlopen(f"{base}/?reader=r1") as resp:
            assert resp.status == 200
            html_body = resp.read().decode("utf-8")
        assert '<audio controls preload="none" src="/audio/r1/2026-12-25"' in html_body
        assert '/podcast/r1.xml' in html_body
        assert f'/edition/{date_str}/hub?reader=r1' in html_body
        assert 'reader=r1' in html_body

        # Kindle mode omits <audio> player
        with urllib.request.urlopen(f"{base}/?reader=r1&kindle=1") as resp:
            kindle_html = resp.read().decode("utf-8")
        assert "<audio" not in kindle_html

        # /audio/r1/<date> full 200
        with urllib.request.urlopen(f"{base}/audio/r1/{date_str}") as resp:
            assert resp.status == 200
            assert resp.headers.get("Accept-Ranges") == "bytes"
            assert resp.headers.get("Content-Type") == "audio/mpeg"
            assert resp.read() == audio_bytes

        # /audio/r1/<date> byte-range 206 Partial Content
        req_206 = urllib.request.Request(f"{base}/audio/r1/{date_str}", headers={"Range": "bytes=0-15"})
        with urllib.request.urlopen(req_206) as resp:
            assert resp.status == 206
            assert resp.headers.get("Content-Range") == f"bytes 0-15/{len(audio_bytes)}"
            assert resp.read() == audio_bytes[:16]

        # /audio/r1/<date> out-of-bounds range -> 416
        req_416 = urllib.request.Request(f"{base}/audio/r1/{date_str}", headers={"Range": "bytes=999999-"})
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(req_416)
        assert exc_info.value.code == 416
        assert exc_info.value.headers.get("Content-Range") == f"bytes */{len(audio_bytes)}"

        # /podcast/r1.xml & /podcast/master.xml valid RSS 2.0 XML honoring Host header
        for pod_path, expected_audio_seg in (
            ("/podcast/r1.xml", f"/audio/r1/{date_str}"),
            ("/podcast/master.xml", f"/audio/{date_str}"),
        ):
            req_rss = urllib.request.Request(f"{base}{pod_path}", headers={"Host": "gazette.lan:8091"})
            with urllib.request.urlopen(req_rss) as resp:
                assert resp.status == 200
                assert "application/rss+xml" in (resp.headers.get("Content-Type") or "")
                xml_text = resp.read().decode("utf-8")

            root = ET.fromstring(xml_text)
            assert root.tag == "rss"
            assert root.attrib.get("version") == "2.0"
            items = root.findall("./channel/item")
            assert len(items) == 1
            item = items[0]
            pub_date = item.findtext("pubDate")
            assert pub_date
            parsedate_to_datetime(pub_date)  # RFC-2822 check
            guid = item.find("guid")
            assert guid is not None and guid.attrib.get("isPermaLink") == "false"
            enc = item.find("enclosure")
            assert enc is not None
            assert enc.attrib["url"] == f"http://gazette.lan:8091{expected_audio_seg}"
            assert enc.attrib["type"] == "audio/mpeg"
            assert int(enc.attrib["length"]) == len(audio_bytes)
    finally:
        server.shutdown()
        server.server_close()


def test_config_audio_backward_compatibility(tmp_path: Path) -> None:
    legacy_cfg_path = tmp_path / "legacy_config.yaml"
    legacy_cfg_path.write_text(
        "newspaper:\n  title: TEST GAZETTE\nweather:\n  city: Austin, TX\n",
        encoding="utf-8",
    )
    legacy_cfg = load_config(legacy_cfg_path)
    assert legacy_cfg.audio_enabled is False
    assert legacy_cfg.audio_style == "executive_5m"
    assert legacy_cfg.audio_tts_model == "gemini-3.8-flash-lite-tts"
    assert legacy_cfg.audio_voice == "Kore"
    assert legacy_cfg.audio_cohost_voice == "Puck"

    audio_cfg_path = tmp_path / "audio_config.yaml"
    audio_cfg_path.write_text(
        (
            "newspaper:\n  title: TEST GAZETTE\n"
            "audio:\n  enabled: true\n  style: deep_dive_10m\n"
            "  tts_model: gemini-3.8-flash-tts\n  voice: Aoede\n  cohost_voice: Charon\n"
        ),
        encoding="utf-8",
    )
    audio_cfg = load_config(audio_cfg_path)
    assert audio_cfg.audio_enabled is True
    assert audio_cfg.audio_style == "deep_dive_10m"
    assert audio_cfg.audio_tts_model == "gemini-3.8-flash-tts"
    assert audio_cfg.audio_voice == "Aoede"
    assert audio_cfg.audio_cohost_voice == "Charon"
