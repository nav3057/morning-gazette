"""Frontier Podcast Brief fetcher: 3-tier free transcript cascade + 4-part Gemini extraction.

Transcript cascade (100% free, zero paid transcription APIs):
  1. Podcasting 2.0 `<podcast:transcript>` tag (.vtt / .srt / .json / text)
  2. Embedded RSS `<content:encoded>` transcript (> 2,500 chars) or YouTube timestamped captions
  3. Episode show notes / chapter descriptions fallback
"""

from __future__ import annotations

import datetime as dt
import email.utils
import html
import json
import re
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any

import feedparser
import httpx

from .config import GazetteConfig
from .fetchers import NewsItem
from .registry import PodcastSource, load_podcasts_registry
from .seen_articles import is_seen

USER_AGENT = "MorningGazette/0.1 (+https://local.morning-gazette)"
BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
HTTP_TIMEOUT = 10.0

_YT_ID_RE = re.compile(
    r"(?:youtube\.com/watch\?v=|youtu\.be/|youtube\.com/embed/)([A-Za-z0-9_-]{11})"
)
_TS_RE = re.compile(r"\b(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\b")


@dataclass
class RawPodcastEpisode:
    podcast_id: str
    podcast_name: str
    domains: tuple[str, ...]
    tier: str
    title: str
    url: str
    published_at: str
    published_dt: dt.datetime | None
    transcript_text: str
    transcript_source: str  # "podcast_2_transcript" | "embedded_transcript" | "youtube_captions" | "show_notes"
    youtube_video_id: str = ""
    audio_url: str = ""
    show_notes: str = ""


def _strip_html(raw: str) -> str:
    if not raw:
        return ""
    text = re.sub(r"<(br|p|div|li|h[1-6])[^>]*>", "\n", raw, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    lines = [re.sub(r"\s+", " ", ln).strip() for ln in text.splitlines()]
    return "\n".join(ln for ln in lines if ln)


def _parse_entry_dt(entry: Any) -> dt.datetime | None:
    for key in ("published", "updated"):
        val = entry.get(key)
        if not val:
            continue
        try:
            parsed = email.utils.parsedate_to_datetime(str(val))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=dt.timezone.utc)
            return parsed.astimezone(dt.timezone.utc)
        except Exception:
            pass
        try:
            iso = str(val).replace("Z", "+00:00")
            parsed = dt.datetime.fromisoformat(iso)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=dt.timezone.utc)
            return parsed.astimezone(dt.timezone.utc)
        except Exception:
            pass
    return None


def _seconds_to_mmss(sec: float) -> str:
    total = max(0, int(sec))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def _timestamp_to_seconds(ts: str) -> int:
    m = _TS_RE.search(ts or "")
    if not m:
        return 0
    h = int(m.group(1) or 0)
    mi = int(m.group(2) or 0)
    s = int(m.group(3) or 0)
    return h * 3600 + mi * 60 + s


def _parse_vtt_or_srt(raw: str) -> str:
    """Convert WebVTT or SRT subtitles into compact timestamped transcript lines."""
    lines = raw.splitlines()
    out: list[str] = []
    cur_ts = ""
    buf: list[str] = []
    ts_line_re = re.compile(r"(\d{1,2}:)?(\d{2}:\d{2})[.,]\d+\s*-->")

    def _flush() -> None:
        nonlocal buf
        if buf:
            text = re.sub(r"<[^>]+>", "", " ".join(buf))
            text = re.sub(r"\s+", " ", html.unescape(text)).strip()
            if text:
                out.append(f"[{cur_ts}] {text}" if cur_ts else text)
            buf = []

    for ln in lines:
        s = ln.strip()
        if not s or s.upper() == "WEBVTT" or s.isdigit():
            if not s:
                _flush()
            continue
        m = ts_line_re.match(s)
        if m:
            _flush()
            cur_ts = (m.group(1) or "") + m.group(2)
            continue
        buf.append(s)
    _flush()
    return "\n".join(out)


def _parse_json_transcript(raw: str) -> str:
    """Parse Podcasting 2.0 JSON transcript format into timestamped lines."""
    try:
        data = json.loads(raw)
    except Exception:
        return ""
    segments = data.get("segments") if isinstance(data, dict) else (data if isinstance(data, list) else [])
    out: list[str] = []
    for seg in segments or []:
        if not isinstance(seg, dict):
            continue
        body = (seg.get("body") or seg.get("text") or "").strip()
        if not body:
            continue
        start = seg.get("startTime") or seg.get("start") or 0
        speaker = (seg.get("speaker") or "").strip()
        ts = _seconds_to_mmss(float(start))
        prefix = f"[{ts}] {speaker}: " if speaker else f"[{ts}] "
        out.append(prefix + body)
    return "\n".join(out)


def _extract_podcast_transcript_url(raw_xml: str, episode_title: str) -> tuple[str, str]:
    """Find `<podcast:transcript url="..." type="..."/>` for the matching RSS item."""
    if "transcript" not in raw_xml.lower():
        return "", ""
    try:
        root = ET.fromstring(raw_xml)
    except Exception:
        return "", ""

    norm_target = re.sub(r"\W+", "", episode_title.lower())[:40]
    for item in root.findall(".//item")[:8]:
        t = (item.findtext("title") or "").strip()
        if norm_target and re.sub(r"\W+", "", t.lower())[:40] != norm_target:
            continue
        candidates: list[tuple[int, str, str]] = []
        for el in item:
            if el.tag.lower().endswith("transcript"):
                u = (el.attrib.get("url") or "").strip()
                tp = (el.attrib.get("type") or "").lower()
                if not u:
                    continue
                prio = 0 if "vtt" in tp or u.endswith(".vtt") else (
                    1 if "srt" in tp or u.endswith(".srt") else (
                        2 if "json" in tp or u.endswith(".json") else 3
                    )
                )
                candidates.append((prio, u, tp))
        if candidates:
            candidates.sort(key=lambda x: x[0])
            return candidates[0][1], candidates[0][2]
    return "", ""


def _fetch_youtube_captions(video_id: str, client: httpx.Client) -> str:
    """Fetch free timestamped captions from a YouTube watch page (best-effort, zero extra deps)."""
    if not video_id:
        return ""
    try:
        resp = client.get(
            f"https://www.youtube.com/watch?v={video_id}",
            headers={"User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"},
        )
        if resp.status_code != 200:
            return ""
        m = re.search(r'"captionTracks"\s*:\s*(\[.*?\])', resp.text)
        if not m:
            return ""
        tracks = json.loads(m.group(1))
        if not tracks:
            return ""
        # Prefer English manual captions, then English auto-captions, then first track
        chosen = next(
            (t for t in tracks if str(t.get("languageCode", "")).startswith("en") and t.get("kind") != "asr"),
            None,
        ) or next(
            (t for t in tracks if str(t.get("languageCode", "")).startswith("en")),
            tracks[0],
        )
        base_url = chosen.get("baseUrl")
        if not base_url:
            return ""
        cap_resp = client.get(base_url, headers={"User-Agent": BROWSER_UA})
        if cap_resp.status_code != 200:
            return ""
        root = ET.fromstring(cap_resp.text)
        lines: list[str] = []
        for el in root.findall(".//text"):
            txt = re.sub(r"\s+", " ", html.unescape("".join(el.itertext()))).strip()
            if not txt:
                continue
            start = float(el.attrib.get("start") or 0)
            lines.append(f"[{_seconds_to_mmss(start)}] {txt}")
        return "\n".join(lines)
    except Exception:
        return ""


def _sample_transcript(text: str, max_words: int = 1600) -> str:
    """Sample beginning, core middle, and late discussion chunks so long transcripts fit cheaply."""
    words = text.split()
    if len(words) <= max_words:
        return text
    # Skip first ~3% (intro music/ads) when very long, take 3 representative slices
    n = len(words)
    chunk = max_words // 3
    s1_start = int(n * 0.03) if n > 4000 else 0
    s2_start = max(s1_start + chunk, int(n * 0.38))
    s3_start = max(s2_start + chunk, int(n * 0.72))
    parts = [
        " ".join(words[s1_start : s1_start + chunk]),
        " ... [MIDDLE SEGMENT] ... ",
        " ".join(words[s2_start : s2_start + chunk]),
        " ... [LATER SEGMENT] ... ",
        " ".join(words[s3_start : s3_start + chunk]),
    ]
    return "\n".join(parts)


def _fetch_one_podcast(
    pod: PodcastSource,
    target_date: dt.date,
    seen_urls: set[str],
    seen_titles: set[str],
) -> RawPodcastEpisode | None:
    """Fetch the freshest unseen episode from one podcast and run the 3-tier transcript cascade."""
    try:
        with httpx.Client(
            timeout=HTTP_TIMEOUT, follow_redirects=True, headers={"User-Agent": USER_AGENT}
        ) as client:
            resp = client.get(pod.rss_url)
            resp.raise_for_status()
            raw_xml = resp.text
            parsed = feedparser.parse(raw_xml)
            if not parsed.entries:
                return None

            cutoff = dt.datetime.combine(
                target_date - dt.timedelta(days=pod.max_age_days),
                dt.time.min,
                tzinfo=dt.timezone.utc,
            )

            chosen_entry = None
            chosen_dt = None
            for entry in parsed.entries[:6]:
                title = (entry.get("title") or "").strip()
                link = (entry.get("link") or "").strip()
                if not title:
                    continue
                pub_dt = _parse_entry_dt(entry)
                if pub_dt and pub_dt < cutoff:
                    continue
                if is_seen({"title": title, "url": link}, seen_urls, seen_titles):
                    continue
                chosen_entry = entry
                chosen_dt = pub_dt
                break

            if not chosen_entry:
                return None

            title = (chosen_entry.get("title") or "").strip()
            link = (chosen_entry.get("link") or "").strip()
            audio_url = ""
            for enc in chosen_entry.get("enclosures") or []:
                href = enc.get("href") or enc.get("url") or ""
                if href:
                    audio_url = href
                    break
            if not link:
                link = audio_url

            raw_content = ""
            if chosen_entry.get("content"):
                raw_content = chosen_entry["content"][0].get("value") or ""
            raw_summary = chosen_entry.get("summary") or chosen_entry.get("description") or ""
            notes_raw = raw_content if len(raw_content) >= len(raw_summary) else raw_summary
            show_notes = _strip_html(notes_raw)

            # Detect any YouTube link in episode link or show notes
            yt_match = _YT_ID_RE.search(link + "\n" + notes_raw)
            yt_id = yt_match.group(1) if yt_match else ""

            transcript_text = ""
            transcript_source = "show_notes"

            # Tier 1: Podcasting 2.0 <podcast:transcript>
            tr_url, tr_type = _extract_podcast_transcript_url(raw_xml, title)
            if tr_url:
                try:
                    tr_resp = client.get(tr_url, timeout=12.0)
                    if tr_resp.status_code == 200 and len(tr_resp.text) > 300:
                        if "json" in tr_type or tr_url.endswith(".json"):
                            transcript_text = _parse_json_transcript(tr_resp.text)
                        elif "vtt" in tr_type or "srt" in tr_type or tr_url.endswith((".vtt", ".srt")):
                            transcript_text = _parse_vtt_or_srt(tr_resp.text)
                        else:
                            transcript_text = _strip_html(tr_resp.text)
                        if len(transcript_text) > 400:
                            transcript_source = "podcast_2_transcript"
                except Exception:
                    pass

            # Tier 2a: Embedded full transcript in Substack / RSS <content:encoded>
            if not transcript_text and len(show_notes) >= 2600:
                transcript_text = show_notes
                transcript_source = "embedded_transcript"

            # Tier 2b: YouTube timestamped captions
            if not transcript_text and yt_id:
                yt_caps = _fetch_youtube_captions(yt_id, client)
                if len(yt_caps) > 400:
                    transcript_text = yt_caps
                    transcript_source = "youtube_captions"

            # Tier 3: Show notes fallback
            if not transcript_text:
                transcript_text = show_notes
                transcript_source = "show_notes"

            if len(transcript_text.strip()) < 100:
                return None

            return RawPodcastEpisode(
                podcast_id=pod.id,
                podcast_name=pod.name,
                domains=pod.domains,
                tier=pod.tier,
                title=title,
                url=link,
                published_at=chosen_dt.date().isoformat() if chosen_dt else "",
                published_dt=chosen_dt,
                transcript_text=_sample_transcript(transcript_text, max_words=1500),
                transcript_source=transcript_source,
                youtube_video_id=yt_id,
                audio_url=audio_url,
                show_notes=show_notes[:1200],
            )
    except Exception:
        return None


def _build_jump_url(ep: RawPodcastEpisode, ts_str: str) -> str:
    sec = _timestamp_to_seconds(ts_str)
    if ep.youtube_video_id:
        return f"https://youtu.be/{ep.youtube_video_id}?t={sec}" if sec > 0 else f"https://youtu.be/{ep.youtube_video_id}"
    if ep.url and sec > 0 and "#" not in ep.url:
        return f"{ep.url}#t={sec}"
    return ep.url


def _fallback_podcast_brief(ep: RawPodcastEpisode) -> dict[str, Any]:
    """Deterministic fallback brief when Gemini is unavailable."""
    sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", ep.show_notes.replace("\n", " ")) if len(s.strip()) > 25]
    takeaways = sents[:3] if len(sents) >= 3 else (sents + [f"New episode from {ep.podcast_name}: {ep.title}"])[:3]
    ts_match = _TS_RE.search(ep.transcript_text)
    ts_str = ts_match.group(0) if ts_match else "00:00"
    return {
        "podcast_name": ep.podcast_name,
        "guest": ep.podcast_name,
        "credibility": f"Frontier discussion on {ep.podcast_name}",
        "takeaways": takeaways,
        "verbatim_quote": sents[0] if sents else ep.title,
        "jump_timestamp": ts_str,
        "jump_topic": "Key discussion segment",
        "jump_url": _build_jump_url(ep, ts_str),
        "transcript_source": ep.transcript_source,
    }


def _summarize_episodes_with_gemini(
    config: GazetteConfig,
    episodes: list[RawPodcastEpisode],
) -> dict[str, dict[str, Any]]:
    """Extract the 4-part Frontier Podcast Brief for all fresh episodes in ONE batched Gemini call."""
    if not episodes or not config.ai_enabled or not config.gemini_api_key:
        return {}

    from .llm_editor import _call_gemini_json

    payload = [
        {
            "id": ep.podcast_id,
            "podcast": ep.podcast_name,
            "title": ep.title,
            "transcript_source": ep.transcript_source,
            "transcript_excerpt": ep.transcript_text,
        }
        for ep in episodes
    ]

    prompt = f"""You are the Frontier Podcasts editor for {config.title}.
Below are {len(payload)} newly released podcast episodes with transcript excerpts (or show notes when transcripts are unavailable).
Ignore intro banter, sponsor reads, and generic summaries. Extract the sharpest technical, strategic, or contrarian frontier insights strictly from the provided text.

Episodes:
{json.dumps(payload, ensure_ascii=False)}

Return ONLY valid JSON matching this exact schema:
{{
  "episodes": {{
    "<podcast_id>": {{
      "box_headline": "Tight 6-9 word headline for the 2x3 story card.",
      "short_hook": "16-22 word punchy teaser highlighting the guest and sharpest contrarian insight.",
      "guest": "Guest full name & title (or Host name if solo deep-dive).",
      "credibility": "8-14 words on why this speaker's vantage point matters.",
      "takeaways": [
        "Takeaway 1 (22-35 words): Concrete mechanism, number, or non-obvious claim.",
        "Takeaway 2 (22-35 words): Specific industry tension, bottleneck, or prediction.",
        "Takeaway 3 (22-35 words): Strategic implication or research frontier to watch."
      ],
      "verbatim_quote": "One memorable direct quote (15-35 words) faithfully drawn from the text.",
      "jump_timestamp": "MM:SS (or H:MM:SS) from the transcript where the strongest insight starts, or '00:00' if no timestamps appear.",
      "jump_topic": "4-8 words describing what happens at that timestamp."
    }}
  }}
}}
Include EVERY podcast_id listed above. Never fabricate facts or timestamps not present in the excerpt."""

    try:
        data = _call_gemini_json(config, prompt)
        return data.get("episodes") or {}
    except Exception as exc:
        print(f"  [podcast_fetcher] Gemini podcast brief batch skipped ({exc}); using extractive fallback.")
        return {}


def fetch_podcast_briefs_by_domain(
    config: GazetteConfig,
    target_date: dt.date,
    seen_urls: set[str] | None = None,
    seen_titles: set[str] | None = None,
    max_total: int = 5,
) -> dict[str, list[NewsItem]]:
    """Fetch fresh podcast episodes, extract 4-part briefs, and map them by section domain slug."""
    if not config.podcasts_enabled:
        return {}

    podcasts = load_podcasts_registry()
    if not podcasts:
        return {}

    s_urls = seen_urls or set()
    s_titles = seen_titles or set()

    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(_fetch_one_podcast, pod, target_date, s_urls, s_titles) for pod in podcasts]
        episodes = [ep for ep in (f.result() for f in futs) if ep is not None]

    if not episodes:
        return {}

    # Prefer episodes with real transcripts over show_notes, then most recent
    src_rank = {"podcast_2_transcript": 0, "embedded_transcript": 1, "youtube_captions": 2, "show_notes": 3}
    episodes.sort(
        key=lambda e: (
            src_rank.get(e.transcript_source, 9),
            -(e.published_dt.timestamp() if e.published_dt else 0.0),
        )
    )
    episodes = episodes[:max_total]

    print(
        f"  [podcast_fetcher] Summarizing {len(episodes)} fresh podcast episode(s): "
        + ", ".join(f"{e.podcast_name} ({e.transcript_source})" for e in episodes)
    )
    ai_briefs = _summarize_episodes_with_gemini(config, episodes)

    by_domain: dict[str, list[NewsItem]] = {}
    used_podcast_ids: set[str] = set()

    for ep in episodes:
        raw_b = ai_briefs.get(ep.podcast_id)
        if isinstance(raw_b, dict) and raw_b.get("takeaways"):
            ts_str = str(raw_b.get("jump_timestamp") or "00:00").strip()
            takeaways = [str(t).strip() for t in (raw_b.get("takeaways") or []) if str(t).strip()][:3]
            brief = {
                "podcast_name": ep.podcast_name,
                "guest": str(raw_b.get("guest") or ep.podcast_name).strip(),
                "credibility": str(raw_b.get("credibility") or "").strip(),
                "takeaways": takeaways,
                "verbatim_quote": str(raw_b.get("verbatim_quote") or "").strip(),
                "jump_timestamp": ts_str,
                "jump_topic": str(raw_b.get("jump_topic") or "Key segment").strip(),
                "jump_url": _build_jump_url(ep, ts_str),
                "transcript_source": ep.transcript_source,
            }
            box_head = str(raw_b.get("box_headline") or ep.title).strip()
            hook = str(raw_b.get("short_hook") or (takeaways[0] if takeaways else ep.title)).strip()
        else:
            brief = _fallback_podcast_brief(ep)
            box_head = ep.title
            hook = brief["takeaways"][0] if brief["takeaways"] else ep.title

        summary_text = f"{brief['guest']} ({brief['credibility']}). " + " ".join(brief["takeaways"])
        item = NewsItem(
            title=ep.title,
            summary=summary_text,
            source=f"🎙 {ep.podcast_name}",
            category="Podcast Brief",
            url=ep.url,
            tier=ep.tier,
            full_text_allowed=True,
            content_type="podcast_brief",
            published_at=ep.published_at,
            podcast_brief={**brief, "box_headline": box_head, "short_hook": hook},
        )

        # Assign to primary matching domain (avoid duplicating the same podcast across two sections)
        for dom in ep.domains:
            if ep.podcast_id not in used_podcast_ids:
                by_domain.setdefault(dom, []).append(item)
                used_podcast_ids.add(ep.podcast_id)
                break

    return by_domain
