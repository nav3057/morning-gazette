"""Morning Audio briefing compiler and Gemini TTS synthesizer for The Morning Gazette."""

from __future__ import annotations

import base64
import datetime as dt
import html
import io
import logging
import re
import shutil
import subprocess
import tempfile
import wave
from pathlib import Path
from typing import Any

from .config import EDITIONS_DIR, PROJECT_ROOT, GazetteConfig

logger = logging.getLogger(__name__)

AUDIO_STYLES: dict[str, dict[str, Any]] = {
    "executive_5m": {
        "label": "5-Min Executive Wire",
        "target_words": 750,
        "max_words": 830,
        "speakers": 1,
    },
    "deep_dive_10m": {
        "label": "10-Min Two-Host Deep Dive",
        "target_words": 1500,
        "max_words": 1650,
        "speakers": 2,
    },
    "cozy_5m": {
        "label": "5-Min Cozy Morning & Leisure",
        "target_words": 750,
        "max_words": 830,
        "speakers": 1,
    },
    "none": {
        "label": "Disabled",
        "target_words": 0,
        "max_words": 0,
        "speakers": 0,
    },
}

DEFAULT_TTS_MODELS = [
    "gemini-3.8-flash-lite-tts",
    "gemini-3.8-flash-tts",
]

MAX_TTS_CHUNK_CHARS = 3200

_ACRONYM_EXPANSIONS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bTSMC\b"), "T S M C"),
    (re.compile(r"\bASML\b"), "A S M L"),
    (re.compile(r"\bEUV\b"), "E U V"),
    (re.compile(r"\bDUV\b"), "D U V"),
    (re.compile(r"\bHBM\b"), "H B M"),
    (re.compile(r"\bGPUs\b"), "G P Us"),
    (re.compile(r"\bGPU\b"), "G P U"),
    (re.compile(r"\bCPUs\b"), "C P Us"),
    (re.compile(r"\bCPU\b"), "C P U"),
    (re.compile(r"\bLLMs\b"), "L L Ms"),
    (re.compile(r"\bLLM\b"), "L L M"),
    (re.compile(r"\bYoY\b", re.IGNORECASE), "year over year"),
    (re.compile(r"\bQoQ\b", re.IGNORECASE), "quarter over quarter"),
    (re.compile(r"\bMoM\b", re.IGNORECASE), "month over month"),
    (re.compile(r"\bR&D\b"), "research and development"),
]

_UNIT_SCALE = {
    "B": "billion",
    "M": "million",
    "K": "thousand",
    "T": "trillion",
}


def _clean_for_speech(text: str) -> str:
    """Normalize editorial text into clean, natural spoken prose for TTS."""
    s = html.unescape(str(text or ""))
    # Remove HTML tags
    s = re.sub(r"<[^>]+>", " ", s)
    # Remove inline citations [[slug:idx]] or [[idx]]
    s = re.sub(r"\[\[\s*[a-zA-Z0-9_-]+:\d+\s*\]\]", "", s)
    s = re.sub(r"\[\[\s*\d+\s*\]\]", "", s)
    # Replace markdown links [label](url) -> label
    s = re.sub(r"\[([^\]]+)\]\(https?://[^)]+\)", r"\1", s)
    # Remove raw URLs
    s = re.sub(r"https?://\S+", "", s)
    s = re.sub(r"\bwww\.\S+", "", s)
    # Strip markdown formatting tokens
    s = re.sub(r"^\s{0,3}#{1,6}\s+", "", s, flags=re.MULTILINE)
    s = re.sub(r"^\s*[-*•]\s+", "", s, flags=re.MULTILINE)
    s = s.replace("**", "").replace("__", "").replace("`", "")
    s = re.sub(r"(?<!\w)\*|\*(?!\w)", "", s)
    # Currency scales like $1.5B -> 1.5 billion dollars
    s = re.sub(
        r"\$(\d+(?:\.\d+)?)\s*([BMKT])\b",
        lambda m: f"{m.group(1)} {_UNIT_SCALE[m.group(2)]} dollars",
        s,
    )
    # Temperatures & units
    s = re.sub(r"°\s*C\b", " degrees Celsius", s)
    s = re.sub(r"°\s*F\b", " degrees Fahrenheit", s)
    s = re.sub(r"(\d)\s*°", r"\1 degrees", s)
    s = re.sub(r"(\d)\s*%", r"\1 percent", s)
    s = s.replace("—", ", ").replace("–", " to ").replace("&", " and ")
    # Expand common semiconductor/tech/finance acronyms
    for pattern, repl in _ACRONYM_EXPANSIONS:
        s = pattern.sub(repl, s)
    # Tidy whitespace and punctuation spacing
    s = re.sub(r"\s+([,.;:!?])", r"\1", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _clip_sentences(text: str, max_words: int) -> str:
    words = text.split()
    if len(words) <= max_words:
        return text
    clipped = " ".join(words[:max_words])
    # Try to end cleanly at the last sentence boundary
    m = re.search(r"^(.+[.!?])\s+[^.!?]*$", clipped)
    if m and len(m.group(1).split()) >= max(15, int(max_words * 0.55)):
        return m.group(1)
    return clipped.rstrip(" ,;:-") + "."


def _format_weather_spoken(edition: dict[str, Any], include_secondary: bool = True) -> str:
    parts: list[str] = []
    for key in ("weather", "secondary_weather") if include_secondary else ("weather",):
        w = edition.get(key)
        if not isinstance(w, dict) or not w.get("location"):
            continue
        loc = _clean_for_speech(w["location"])
        unit = "degrees Celsius" if w.get("unit_symbol") == "°C" or str(w.get("units", "")).lower() == "celsius" else "degrees"
        temp = w.get("current_temp")
        cond = _clean_for_speech(w.get("condition") or "")
        high = w.get("high")
        low = w.get("low")
        line = f"In {loc}, it is {temp} {unit} and {cond}"
        if high is not None and low is not None:
            line += f", with a high of {high} and a low of {low}"
        parts.append(line.strip() + ".")
    return " ".join(parts)


def _format_markets_spoken(edition: dict[str, Any], limit: int = 4) -> str:
    quotes = edition.get("stock_quotes") or []
    if not quotes:
        return ""
    bits: list[str] = []
    for q in quotes[:limit]:
        if not isinstance(q, dict):
            continue
        label = str(q.get("label") or q.get("symbol") or "").replace("^GSPC", "the S and P 500").replace("^IXIC", "the Nasdaq")
        label = _clean_for_speech(label)
        price = q.get("price")
        chg = str(q.get("change_pct") or "")
        if not label or price is None:
            continue
        direction = "up" if q.get("is_up", True) and not chg.startswith("-") else "down"
        pct = chg.lstrip("+-")
        if pct:
            bits.append(f"{label} at {price}, {direction} {_clean_for_speech(pct)}")
        else:
            bits.append(f"{label} at {price}")
    if not bits:
        return ""
    return "On the markets: " + "; ".join(bits) + "."


def _article_spoken_summary(art: dict[str, Any], max_words: int = 48) -> str:
    title = _clean_for_speech(art.get("title") or "")
    source = _clean_for_speech(art.get("source") or "")
    ctype = art.get("content_type") or "article"
    pb = art.get("podcast_brief") if ctype == "podcast_brief" else None
    if isinstance(pb, dict):
        guest = _clean_for_speech(pb.get("guest") or "")
        takeaways = [_clean_for_speech(t) for t in (pb.get("takeaways") or []) if t]
        lead = f"From the {source} podcast" + (f" featuring {guest}" if guest else "")
        body = takeaways[0] if takeaways else _clean_for_speech(art.get("short_hook") or "")
        return _clip_sentences(f"{lead}: {title}. {body}", max_words)

    paras = art.get("summary_paragraphs") or []
    body = _clean_for_speech(paras[0] if paras else (art.get("short_hook") or art.get("rss_summary") or ""))
    if art.get("is_wire_only"):
        return _clip_sentences(f"From {source}: {title}. {body}", min(max_words, 36))
    prefix = f"According to {source}, " if source else ""
    text = f"{prefix}{title}. {body}" if body and body.lower() not in title.lower() else f"{prefix}{title}."
    return _clip_sentences(text, max_words)


def _trim_turns_to_word_budget(
    turns: list[dict[str, str]],
    max_words: int,
    preserve_last: int = 1,
) -> list[dict[str, str]]:
    total = sum(len(t["text"].split()) for t in turns)
    if total <= max_words:
        return turns
    kept = list(turns)
    while len(kept) > max(2, preserve_last + 1):
        cur_words = sum(len(t["text"].split()) for t in kept)
        if cur_words <= max_words:
            break
        # Drop the item just before the closing turn(s)
        kept.pop(len(kept) - 1 - preserve_last)
    return kept


def compile_audio_script(
    edition: dict[str, Any],
    style: str = "executive_5m",
    config: GazetteConfig | None = None,
) -> tuple[str, list[dict[str, str]]]:
    """Compile a deterministic, clean spoken-word script and speaker turns from an edition JSON."""
    style_key = (style or "executive_5m").strip().lower()
    if style_key not in AUDIO_STYLES:
        raise ValueError(f"Unsupported audio style: {style}")
    if style_key == "none":
        return "", []

    reader_name = _clean_for_speech(edition.get("reader_name") or (config.reader_name if config else "Friend"))
    title = _clean_for_speech(edition.get("title") or "The Morning Gazette")
    date_disp = _clean_for_speech(edition.get("date_display") or edition.get("date") or "today")
    news_sections = [
        s
        for s in (edition.get("sections") or [])
        if s.get("kind") == "news" and s.get("articles") and s.get("slug") != "personal_dashboard"
    ]
    leisure_sec = next((s for s in (edition.get("sections") or []) if s.get("kind") == "leisure"), None)
    brief = edition.get("editors_brief") or {}
    brief_paras = [
        _clean_for_speech(p)
        for p in (brief.get("paragraphs") or ([brief.get("body", "")] if brief.get("body") else []))
        if _clean_for_speech(p)
    ]

    turns: list[dict[str, str]] = []

    if style_key == "executive_5m":
        delivery = "crisp, authoritative BBC and NPR morning news anchor"
        intro = f"Good morning, {reader_name}. This is your {title} executive wire for {date_disp}."
        weather_line = _format_weather_spoken(edition, include_secondary=True)
        markets_line = _format_markets_spoken(edition, limit=4)
        open_text = " ".join(x for x in (intro, weather_line, markets_line) if x)
        turns.append({"speaker": "Anchor", "style": delivery, "text": open_text})

        if brief_paras:
            turns.append(
                {
                    "speaker": "Anchor",
                    "style": delivery,
                    "text": _clip_sentences(" ".join(brief_paras[:3]), 185),
                }
            )

        per_sec_words = max(68, min(115, 560 // max(1, len(news_sections))))
        for sec in news_sections:
            sec_title = _clean_for_speech(sec.get("title") or sec.get("slug") or "")
            arts = sec.get("articles") or []
            lead = arts[0]
            ob = next((a for a in arts[1:] if a.get("is_outside_bubble")), None)
            snippets = [_article_spoken_summary(lead, max_words=52)]
            if ob:
                snippets.append("Looking outside your usual beat, " + _article_spoken_summary(ob, max_words=45))
            elif len(arts) > 1:
                snippets.append(_article_spoken_summary(arts[1], max_words=42))
            sec_text = _clip_sentences(f"In {sec_title}. " + " ".join(snippets), per_sec_words)
            turns.append({"speaker": "Anchor", "style": delivery, "text": sec_text})

        turns.append(
            {
                "speaker": "Anchor",
                "style": delivery,
                "text": "That wraps your morning executive brief. Have a focused and productive day.",
            }
        )
        turns = _trim_turns_to_word_budget(turns, AUDIO_STYLES["executive_5m"]["max_words"], preserve_last=1)
        plain = "\n\n".join(t["text"] for t in turns)
        return plain, turns

    if style_key == "cozy_5m":
        delivery = "warm, unhurried, friendly morning radio companion"
        intro = f"Good morning, {reader_name}. Pour a cup of coffee and settle in for your {title} morning edition on {date_disp}."
        weather_line = _format_weather_spoken(edition, include_secondary=True)
        turns.append({"speaker": "Host", "style": delivery, "text": f"{intro} {weather_line}".strip()})

        if brief_paras:
            turns.append({"speaker": "Host", "style": delivery, "text": _clip_sentences(" ".join(brief_paras[:2]), 155)})

        for sec in news_sections[:6]:
            sec_title = _clean_for_speech(sec.get("title") or "")
            arts = sec.get("articles") or []
            if not arts:
                continue
            pick = next((a for a in arts if a.get("is_outside_bubble")), arts[0])
            turns.append(
                {
                    "speaker": "Host",
                    "style": delivery,
                    "text": f"From {sec_title}, " + _article_spoken_summary(pick, max_words=68),
                }
            )

        if leisure_sec and isinstance(leisure_sec.get("leisure"), dict):
            leis = leisure_sec["leisure"]
            leis_bits: list[str] = ["Now for a quiet moment from Morning Leisure."]
            word_obj = leis.get("word") or {}
            if word_obj.get("word"):
                w_txt = _clean_for_speech(word_obj["word"])
                w_def = _clean_for_speech(word_obj.get("definition") or "")
                leis_bits.append(f"Today's word of the day is {w_txt}, meaning {w_def}.")
            quote_obj = leis.get("quote") or {}
            if quote_obj.get("text"):
                q_txt = _clean_for_speech(quote_obj["text"])
                q_auth = _clean_for_speech(quote_obj.get("author") or "an unknown author")
                leis_bits.append(f"A thought from {q_auth}: {q_txt}.")
            story_obj = leis.get("story") or {}
            if story_obj.get("title"):
                s_paras = story_obj.get("paragraphs") or []
                s_intro = _clip_sentences(_clean_for_speech(" ".join(s_paras[:2]) if s_paras else ""), 95)
                leis_bits.append(f"And in today's short story, {_clean_for_speech(story_obj['title'])}: {s_intro}")
            bt = leis.get("brainteaser") or {}
            if bt.get("question"):
                leis_bits.append(f"Finally, a quick riddle to ponder over coffee: {_clean_for_speech(bt['question'])}")
            turns.append({"speaker": "Host", "style": delivery, "text": " ".join(leis_bits)})

        turns.append(
            {
                "speaker": "Host",
                "style": delivery,
                "text": "Wishing you a calm, curious, and wonderful morning ahead.",
            }
        )
        turns = _trim_turns_to_word_budget(turns, AUDIO_STYLES["cozy_5m"]["max_words"], preserve_last=1)
        plain = "\n\n".join(t["text"] for t in turns)
        return plain, turns

    # deep_dive_10m: Two-host conversation (Anchor + Analyst)
    anchor_style = "crisp, engaging morning broadcast host"
    analyst_style = "thoughtful, analytical domain specialist"
    weather_line = _format_weather_spoken(edition, include_secondary=True)
    markets_line = _format_markets_spoken(edition, limit=5)

    turns.append(
        {
            "speaker": "Anchor",
            "style": anchor_style,
            "text": (
                f"Good morning, {reader_name}, and welcome to the {title} deep dive for {date_disp}. "
                f"{weather_line} {markets_line}"
            ).strip(),
        }
    )
    if brief_paras:
        turns.append(
            {
                "speaker": "Analyst",
                "style": analyst_style,
                "text": "Good morning. Looking across the front page today, " + _clip_sentences(" ".join(brief_paras), 190),
            }
        )

    for sec in news_sections:
        sec_title = _clean_for_speech(sec.get("title") or "")
        arts = sec.get("articles") or []
        ed_paras = [_clean_for_speech(p) for p in (sec.get("editorial_paragraphs") or []) if _clean_for_speech(p)]
        sec_lead = _clip_sentences(ed_paras[0], 70) if ed_paras else _article_spoken_summary(arts[0], max_words=60)
        turns.append(
            {
                "speaker": "Anchor",
                "style": anchor_style,
                "text": f"Let us turn to {sec_title}. {sec_lead}",
            }
        )

        # Analyst unpacks top story, multi-source corroboration, podcast brief, and outside-bubble angle
        analyst_bits: list[str] = []
        for art in arts[:3]:
            analyst_bits.append(_article_spoken_summary(art, max_words=52))
            corrob = art.get("corroborating_sources") or []
            if corrob:
                c_names = ", ".join(_clean_for_speech(c.get("source") or "") for c in corrob[:2] if c.get("source"))
                if c_names:
                    analyst_bits.append(f"That development is also corroborated by {c_names}.")
        ob = next((a for a in arts if a.get("is_outside_bubble")), None)
        if ob and ob not in arts[:3]:
            why = _clean_for_speech(ob.get("why_selected") or "")
            ob_line = "For an outside your bubble perspective, " + _article_spoken_summary(ob, max_words=45)
            if why:
                ob_line += f" Editors flagged this for {why}."
            analyst_bits.append(ob_line)
        pb_art = next((a for a in arts if a.get("content_type") == "podcast_brief"), None)
        if pb_art and pb_art not in arts[:3]:
            analyst_bits.append(_article_spoken_summary(pb_art, max_words=50))

        turns.append(
            {
                "speaker": "Analyst",
                "style": analyst_style,
                "text": _clip_sentences(" ".join(analyst_bits), 170),
            }
        )

    turns.append(
        {
            "speaker": "Anchor",
            "style": anchor_style,
            "text": "That is our ten-minute deep dive across today's edition. Thank you for listening, and have a great day.",
        }
    )
    turns = _trim_turns_to_word_budget(turns, AUDIO_STYLES["deep_dive_10m"]["max_words"], preserve_last=1)
    plain = "\n\n".join(f"{t['speaker']}: {t['text']}" for t in turns)
    return plain, turns


def _chunk_turns(turns: list[dict[str, str]], max_chars: int = MAX_TTS_CHUNK_CHARS) -> list[list[dict[str, str]]]:
    """Split speaker turns into API-safe chunks under max_chars."""
    expanded: list[dict[str, str]] = []
    for t in turns:
        txt = t["text"].strip()
        if not txt:
            continue
        if len(txt) <= max_chars:
            expanded.append(t)
            continue
        # Split overly long turn by sentences
        sentences = re.split(r"(?<=[.!?])\s+", txt)
        buf = ""
        for sent in sentences:
            if buf and len(buf) + 1 + len(sent) > max_chars:
                expanded.append({**t, "text": buf.strip()})
                buf = sent
            else:
                buf = f"{buf} {sent}".strip() if buf else sent
        if buf:
            expanded.append({**t, "text": buf.strip()})

    chunks: list[list[dict[str, str]]] = []
    cur: list[dict[str, str]] = []
    cur_len = 0
    for t in expanded:
        t_len = len(t["text"])
        if cur and cur_len + t_len > max_chars:
            chunks.append(cur)
            cur = [t]
            cur_len = t_len
        else:
            cur.append(t)
            cur_len += t_len
    if cur:
        chunks.append(cur)
    return chunks


def _extract_audio_payload(interaction: Any) -> tuple[bytes, str]:
    """Extract raw audio bytes and mime_type from a Gemini Interactions response."""
    audio_block = getattr(interaction, "output_audio", None)
    if audio_block is None:
        for attr in ("outputs", "steps"):
            items = getattr(interaction, attr, None) or []
            for item in items:
                if getattr(item, "type", None) == "audio":
                    audio_block = item
                for sub in getattr(item, "content", None) or []:
                    if getattr(sub, "type", None) == "audio":
                        audio_block = sub
    if audio_block is None:
        raise ValueError("Gemini TTS response contained no audio block")

    raw_data = getattr(audio_block, "data", None)
    if raw_data is None:
        raise ValueError("Gemini TTS audio block had empty data")
    if isinstance(raw_data, (bytes, bytearray)):
        raw_bytes = bytes(raw_data)
        if raw_bytes.startswith(b"UklGR"):
            raw_bytes = base64.b64decode(raw_bytes)
    else:
        raw_bytes = base64.b64decode(str(raw_data))
    mime = str(getattr(audio_block, "mime_type", None) or "")
    return raw_bytes, mime


def _unpack_pcm(raw_bytes: bytes, default_sample_rate: int = 24000) -> tuple[bytes, int, int]:
    """Return (pcm_16bit_le_bytes, sample_rate, channels) from WAV or raw L16 bytes."""
    if raw_bytes.startswith(b"RIFF") and len(raw_bytes) >= 44:
        with wave.open(io.BytesIO(raw_bytes), "rb") as wf:
            return wf.readframes(wf.getnframes()), wf.getframerate(), wf.getnchannels()
    return raw_bytes, default_sample_rate, 1


def _pcm_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def _encode_pcm_to_mp3(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1) -> bytes:
    """Encode 16-bit signed LE PCM bytes to MP3 using lameenc (with ffmpeg/lame CLI fallback)."""
    try:
        import lameenc  # type: ignore[import-not-found]

        encoder = lameenc.Encoder()
        encoder.set_bit_rate(96)
        encoder.set_in_sample_rate(sample_rate)
        encoder.set_channels(channels)
        encoder.set_quality(2)
        return bytes(encoder.encode(pcm_bytes) + encoder.flush())
    except ImportError:
        pass

    wav_bytes = _pcm_to_wav_bytes(pcm_bytes, sample_rate=sample_rate, channels=channels)
    lame_bin = shutil.which("lame")
    ffmpeg_bin = shutil.which("ffmpeg")
    if lame_bin or ffmpeg_bin:
        with tempfile.TemporaryDirectory() as tmp:
            wav_path = Path(tmp) / "in.wav"
            mp3_path = Path(tmp) / "out.mp3"
            wav_path.write_bytes(wav_bytes)
            cmd = (
                [lame_bin, "-b", "96", "--quiet", str(wav_path), str(mp3_path)]
                if lame_bin
                else [ffmpeg_bin, "-y", "-i", str(wav_path), "-codec:a", "libmp3lame", "-b:a", "96k", str(mp3_path)]
            )
            res = subprocess.run(cmd, capture_output=True, check=False)
            if res.returncode == 0 and mp3_path.exists():
                return mp3_path.read_bytes()
    raise RuntimeError("No MP3 encoder (lameenc, lame, or ffmpeg) available")


def _build_speech_request(
    chunk_turns: list[dict[str, str]],
    style_key: str,
    voice: str,
    cohost_voice: str,
    mime_type: str,
) -> tuple[list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
    is_multi = style_key == "deep_dive_10m" and any(t["speaker"] == "Analyst" for t in chunk_turns)
    content_items: list[dict[str, Any]] = []
    for t in chunk_turns:
        ann: dict[str, Any] = {"type": "speech_metadata", "style": t["style"]}
        if is_multi:
            ann["speaker"] = t["speaker"]
        content_items.append({"type": "text", "text": t["text"], "annotations": [ann]})

    input_payload = [{"type": "user_input", "content": content_items}]
    resp_fmt: dict[str, Any] = {"type": "audio", "mime_type": mime_type}
    if mime_type == "audio/l16":
        resp_fmt["sample_rate"] = 24000

    if is_multi:
        gen_cfg: dict[str, Any] = {
            "speech_config": {
                "speakers": [
                    {"speaker": "Anchor", "voice": voice},
                    {"speaker": "Analyst", "voice": cohost_voice},
                ]
            }
        }
    else:
        gen_cfg = {"speech_config": [{"voice": voice}]}
    return input_payload, resp_fmt, gen_cfg


def synthesize_audio_brief(
    edition: dict[str, Any],
    style: str | None = None,
    config: GazetteConfig | None = None,
    output_dir: Path = EDITIONS_DIR,
    reader_id: str | None = None,
    *,
    force: bool = False,
) -> dict[str, Any] | None:
    """Synthesize Morning Audio (.mp3, or .wav fallback) for an edition and return audio metadata."""
    resolved_style = (style or (config.audio_style if config else "executive_5m") or "executive_5m").strip().lower()
    if resolved_style not in AUDIO_STYLES:
        logger.warning("Unknown audio style '%s'; skipping audio synthesis.", resolved_style)
        return None
    if resolved_style == "none":
        return None
    if config and not force and not config.audio_enabled and style is None:
        return None

    api_key = config.gemini_api_key if config else None
    if not api_key:
        import os

        api_key = os.getenv("GEMINI_API_KEY") or None
    if not api_key:
        logger.warning("GEMINI_API_KEY missing; skipping morning audio synthesis.")
        return None

    plain_script, turns = compile_audio_script(edition, resolved_style, config=config)
    if not turns:
        return None

    chunks = _chunk_turns(turns)
    if not chunks:
        return None

    primary_model = (config.audio_tts_model if config else "gemini-3.8-flash-lite-tts") or "gemini-3.8-flash-lite-tts"
    voice = (config.audio_voice if config else "Kore") or "Kore"
    cohost_voice = (config.audio_cohost_voice if config else "Puck") or "Puck"
    model_candidates = [primary_model] + [m for m in DEFAULT_TTS_MODELS if m != primary_model]

    # Single-chunk requests WAV; multi-chunk requests L16 24kHz PCM for seamless concatenation.
    # Never request "audio/mp3" (unsupported by Gemini 3.8 TTS).
    requested_mime = "audio/wav" if len(chunks) == 1 else "audio/l16"

    try:
        from google import genai

        client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
    except Exception as exc:
        logger.warning("Failed to initialize Gemini TTS client (%s); skipping audio.", exc)
        return None

    pcm_parts: list[bytes] = []
    sample_rate = 24000
    channels = 1

    for idx, chunk_turns in enumerate(chunks):
        input_payload, resp_fmt, gen_cfg = _build_speech_request(
            chunk_turns,
            style_key=resolved_style,
            voice=voice,
            cohost_voice=cohost_voice,
            mime_type=requested_mime,
        )
        chunk_ok = False
        last_err: Exception | None = None
        for model_name in model_candidates:
            try:
                interaction = client.interactions.create(
                    model=model_name,
                    input=input_payload,
                    response_format=resp_fmt,
                    generation_config=gen_cfg,
                )
                raw_bytes, _ = _extract_audio_payload(interaction)
                pcm, sr, ch = _unpack_pcm(raw_bytes, default_sample_rate=24000)
                pcm_parts.append(pcm)
                sample_rate = sr
                channels = ch
                chunk_ok = True
                break
            except Exception as exc:
                last_err = exc
                logger.warning("Gemini TTS chunk %d failed on %s (%s)", idx + 1, model_name, exc)
                continue
        if not chunk_ok:
            logger.warning("Morning audio synthesis aborted after TTS failure (%s).", last_err)
            return None

    full_pcm = b"".join(pcm_parts)
    if not full_pcm:
        return None

    output_dir.mkdir(parents=True, exist_ok=True)
    date_str = str(edition.get("date") or dt.date.today().isoformat())
    clean_reader = (reader_id or "").strip().lower()
    suffix = f"-{clean_reader}" if clean_reader else ""

    try:
        mp3_bytes = _encode_pcm_to_mp3(full_pcm, sample_rate=sample_rate, channels=channels)
        out_path = output_dir / f"morning-gazette-{date_str}{suffix}.mp3"
        out_path.write_bytes(mp3_bytes)
        out_mime = "audio/mpeg"
    except Exception as exc:
        logger.warning("MP3 encoding failed (%s); falling back to WAV.", exc)
        wav_bytes = _pcm_to_wav_bytes(full_pcm, sample_rate=sample_rate, channels=channels)
        out_path = output_dir / f"morning-gazette-{date_str}{suffix}.wav"
        out_path.write_bytes(wav_bytes)
        out_mime = "audio/wav"

    try:
        rel_file_path = str(out_path.resolve().relative_to(PROJECT_ROOT.resolve()))
    except ValueError:
        rel_file_path = str(out_path)

    duration_sec = max(1, round(len(full_pcm) / max(1, sample_rate * channels * 2)))
    script_words = len(plain_script.split())
    summary_source = _clean_for_speech(
        (edition.get("editors_brief") or {}).get("headline") or f"{edition.get('title', 'Morning Gazette')} {resolved_style}"
    )

    return {
        "style": resolved_style,
        "duration_sec": duration_sec,
        "file_path": rel_file_path,
        "mime_type": out_mime,
        "script_words": script_words,
        "script_summary": _clip_sentences(summary_source, 20),
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
