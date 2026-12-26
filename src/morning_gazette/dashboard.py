"""Kindle-first 5-screen multi-device web dashboard matching our exact KF8 .mobi loop.

Screens:
  Page 1  /                                   -> LLM Overall Editorial Morning Summary ONLY
  Page 2  /edition/<d>/hub                    -> Weather + Markets + Rectangular 2x3 Sections Grid (6/page)
  Page 3  /edition/<d>/section/<slug>         -> LLM Section Editorial Page
  Page 4  /edition/<d>/section/<slug>/stories -> Rectangular 2x3 Stories Grid (6/page; scales to 6, 12, 18...)
  Page 5  /edition/<d>/article/<slug>/<idx>   -> 1-Page LLM Story Brief + Clean Reader + Original + Feedback
"""

from __future__ import annotations

import datetime as dt
import email.utils
import html
import json
import re
import socket
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .article_reader import fetch_clean_article
from .citations import render_cited_paragraphs
from .config import EDITIONS_DIR, PROJECT_ROOT
from .edition_model import load_structured_edition
from .epub_builder import (
    build_epub_from_edition,
    build_epub_from_html,
    build_mobi_from_epub,
    extract_body_html,
)
from .feedback import add_feedback, load_feedback

DATE_RE = re.compile(r"^morning-gazette-(\d{4}-\d{2}-\d{2})\.(?:json|html)$")


def list_editions(editions_dir: Path | None = None) -> list[str]:
    target_dir = editions_dir or EDITIONS_DIR
    if not target_dir.exists():
        return []
    dates: set[str] = set()
    for p in target_dir.iterdir():
        m = DATE_RE.match(p.name)
        if m:
            dates.add(m.group(1))
    return sorted(dates, reverse=True)


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


def _esc(val: Any) -> str:
    return html.escape(str(val or ""), quote=True)


def _safe_http_url(raw: Any) -> str:
    u = str(raw or "").strip()
    if not u:
        return ""
    parsed = urllib.parse.urlparse(u)
    if parsed.scheme in ("http", "https") and parsed.netloc:
        return u
    return ""


def _safe_local_redirect(raw: str | None, default: str = "/feedback") -> str:
    target = (raw or "").strip()
    if not target or not target.startswith("/") or target.startswith("//"):
        return default
    if "\r" in target or "\n" in target:
        return default
    return target


def _build_qs(
    kindle: bool = False,
    reader_id: str | None = None,
    page: int | None = None,
) -> str:
    params: list[tuple[str, str]] = []
    if reader_id:
        params.append(("reader", reader_id))
    if page is not None:
        params.append(("page", str(page)))
    if kindle:
        params.append(("kindle", "1"))
    if not params:
        return ""
    return "?" + urllib.parse.urlencode(params)


def _inject_reader_on_cite_links(html_fragment: str, reader_id: str | None) -> str:
    if not reader_id or not html_fragment:
        return html_fragment
    enc_reader = urllib.parse.quote(reader_id, safe="")

    def _add_reader(m: re.Match[str]) -> str:
        url = m.group(1)
        if "reader=" in url:
            return m.group(0)
        sep = "&amp;" if "?" in url else "?"
        return f'href="{url}{sep}reader={enc_reader}"'

    return re.sub(r'href="(/edition/[^"]+)"', _add_reader, html_fragment)


def _resolve_audio_file(
    date_str: str,
    reader_id: str | None = None,
    editions_dir: Path | None = None,
    edition: dict[str, Any] | None = None,
) -> tuple[Path, str] | None:
    target_dir = (editions_dir or EDITIONS_DIR).resolve()
    if edition and isinstance(edition.get("audio"), dict):
        fp = str(edition["audio"].get("file_path") or "").strip()
        if fp:
            cand = Path(fp)
            if not cand.is_absolute():
                cand_root = PROJECT_ROOT / cand
                cand_ed = target_dir.parent / cand
                cand = cand_root if cand_root.exists() else cand_ed
            try:
                resolved_cand = cand.resolve()
                if resolved_cand.is_relative_to(target_dir) and resolved_cand.exists() and resolved_cand.is_file():
                    mime = str(edition["audio"].get("mime_type") or ("audio/wav" if resolved_cand.suffix == ".wav" else "audio/mpeg"))
                    return resolved_cand, mime
            except Exception:
                pass

    suffix = f"-{reader_id}" if reader_id else ""
    for ext, mime in ((".mp3", "audio/mpeg"), (".wav", "audio/wav")):
        p = target_dir / f"morning-gazette-{date_str}{suffix}{ext}"
        if p.exists() and p.is_file():
            return p, mime
    return None


def _discover_reader_audio(date_str: str, editions_dir: Path | None = None) -> list[dict[str, Any]]:
    target_dir = editions_dir or EDITIONS_DIR
    if not target_dir.exists():
        return []
    pat = re.compile(rf"^morning-gazette-{re.escape(date_str)}-([a-z0-9_-]+)\.(mp3|wav)$")
    by_reader: dict[str, dict[str, Any]] = {}
    for p in sorted(target_dir.iterdir()):
        m = pat.match(p.name)
        if not m or not p.is_file():
            continue
        r_id, ext = m.group(1), m.group(2)
        if r_id in by_reader and ext == "wav":
            continue
        r_ed = load_structured_edition(target_dir, date_str, reader_id=r_id)
        r_name = (r_ed or {}).get("reader_name") or r_id.title()
        audio_meta = (r_ed or {}).get("audio") or {}
        by_reader[r_id] = {
            "reader_id": r_id,
            "reader_name": r_name,
            "path": p,
            "mime_type": "audio/wav" if ext == "wav" else "audio/mpeg",
            "style": audio_meta.get("style") or "executive_5m",
            "duration_sec": audio_meta.get("duration_sec"),
        }
    return list(by_reader.values())


def _fmt_duration(sec: Any) -> str:
    try:
        total = int(sec)
    except (TypeError, ValueError):
        return ""
    if total <= 0:
        return ""
    mins, rem = divmod(total, 60)
    return f"{mins}m {rem:02d}s" if mins else f"{rem}s"


def _render_audio_panel(
    edition: dict[str, Any],
    kindle: bool = False,
    reader_id: str | None = None,
    editions_dir: Path | None = None,
) -> str:
    if kindle:
        return ""
    target_dir = editions_dir or EDITIONS_DIR
    d = str(edition.get("date") or "")
    if not d:
        return ""
    eff_reader = (reader_id or edition.get("reader_id") or "").strip().lower() or None
    resolved = _resolve_audio_file(d, eff_reader, editions_dir=target_dir, edition=edition)

    if resolved:
        audio_path, _ = resolved
        audio_meta = edition.get("audio") if isinstance(edition.get("audio"), dict) else {}
        style_lbl = str(audio_meta.get("style") or "morning_brief").replace("_", " ")
        dur_str = _fmt_duration(audio_meta.get("duration_sec"))
        meta_bits = [style_lbl] + ([dur_str] if dur_str else [])
        src_url = f"/audio/{urllib.parse.quote(eff_reader)}/{d}" if eff_reader else f"/audio/{d}"
        rss_url = f"/podcast/{urllib.parse.quote(eff_reader)}.xml" if eff_reader else "/podcast/master.xml"
        return (
            '<div class="info-strip" style="margin:10px 0 6px 0; padding:8px 10px;">'
            '<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">'
            f'<span><strong>Morning Audio</strong> &middot; {_esc(" · ".join(meta_bits))}</span>'
            f'<a class="cite-orig" href="{_esc(rss_url)}">Podcast RSS (.xml)</a>'
            "</div>"
            f'<audio controls preload="none" src="{_esc(src_url)}" style="width:100%; margin-top:6px;"></audio>'
            "</div>"
        )

    if not eff_reader:
        reader_audios = _discover_reader_audio(d, editions_dir=target_dir)
        if reader_audios:
            items: list[str] = []
            for ra in reader_audios:
                r_id = ra["reader_id"]
                r_name = ra["reader_name"]
                dur_str = _fmt_duration(ra.get("duration_sec"))
                label = f"{r_name}" + (f" ({dur_str})" if dur_str else "")
                src_url = f"/audio/{urllib.parse.quote(r_id)}/{d}"
                r_href = f"/edition/{d}?reader={urllib.parse.quote(r_id)}"
                rss_url = f"/podcast/{urllib.parse.quote(r_id)}.xml"
                items.append(
                    '<div style="border-top:1px solid #ccc; padding-top:6px; margin-top:6px;">'
                    '<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">'
                    f'<span><strong>{_esc(label)}</strong> &middot; '
                    f'<a class="cite-orig" href="{_esc(r_href)}">Open {_esc(r_name)}\'s Edition</a></span>'
                    f'<a class="cite-orig" href="{_esc(rss_url)}">RSS</a>'
                    "</div>"
                    f'<audio controls preload="none" src="{_esc(src_url)}" style="width:100%; margin-top:4px;"></audio>'
                    "</div>"
                )
            return (
                '<div class="info-strip" style="margin:10px 0 6px 0; padding:8px 10px;">'
                '<p style="margin:0 0 2px 0;"><strong>Reader Morning Audio Briefings</strong></p>'
                + "".join(items)
                + "</div>"
            )
    return ""


def _parse_byte_range(range_header: str, file_size: int) -> tuple[int, int] | None:
    """Parse HTTP Range header ('bytes=start-end'). Returns inclusive (start, end) or None if invalid."""
    if file_size <= 0:
        return None
    m = re.match(r"^\s*bytes=(\d*)-(\d*)\s*$", range_header or "")
    if not m:
        return None
    s_raw, e_raw = m.group(1), m.group(2)
    if not s_raw and not e_raw:
        return None
    if not s_raw:
        # Suffix range: bytes=-N
        suffix_len = int(e_raw)
        if suffix_len <= 0:
            return None
        start = max(0, file_size - suffix_len)
        end = file_size - 1
        return start, end
    start = int(s_raw)
    end = int(e_raw) if e_raw else (file_size - 1)
    if start >= file_size or end < start:
        return None
    return start, min(end, file_size - 1)


def build_podcast_rss_xml(
    reader_id: str | None,
    host: str,
    editions_dir: Path | None = None,
) -> str:
    """Generate a valid RSS 2.0 podcast feed for master or a specific reader."""
    target_dir = editions_dir or EDITIONS_DIR
    clean_reader = (reader_id or "").strip().lower()
    if clean_reader in ("", "master", "latest"):
        mode_reader: str | None = None
    else:
        mode_reader = clean_reader

    episodes: list[tuple[str, str | None, Path, str]] = []
    if target_dir.exists():
        if mode_reader:
            pat = re.compile(rf"^morning-gazette-(\d{{4}}-\d{{2}}-\d{{2}})-{re.escape(mode_reader)}\.(mp3|wav)$")
        else:
            pat = re.compile(r"^morning-gazette-(\d{4}-\d{2}-\d{2})\.(mp3|wav)$")
        seen_ep: set[tuple[str, str | None]] = set()
        for p in sorted(target_dir.iterdir(), reverse=True):
            m = pat.match(p.name)
            if not m or not p.is_file():
                continue
            d_str, ext = m.group(1), m.group(2)
            if (d_str, mode_reader) in seen_ep:
                continue
            seen_ep.add((d_str, mode_reader))
            episodes.append((d_str, mode_reader, p, "audio/wav" if ext == "wav" else "audio/mpeg"))

        # For /podcast/latest.xml, fall back to reader audio files if no master audio exists
        if not episodes and clean_reader == "latest":
            r_pat = re.compile(r"^morning-gazette-(\d{4}-\d{2}-\d{2})-([a-z0-9_-]+)\.(mp3|wav)$")
            for p in sorted(target_dir.iterdir(), reverse=True):
                m = r_pat.match(p.name)
                if not m or not p.is_file():
                    continue
                d_str, r_id, ext = m.group(1), m.group(2), m.group(3)
                if (d_str, r_id) in seen_ep:
                    continue
                seen_ep.add((d_str, r_id))
                episodes.append((d_str, r_id, p, "audio/wav" if ext == "wav" else "audio/mpeg"))

    feed_label = f"{mode_reader.title()} Briefing" if mode_reader else "Morning Briefing"
    channel_title = f"The Morning Gazette — {feed_label}"
    feed_slug = mode_reader if mode_reader else ("latest" if clean_reader == "latest" else "master")
    channel_link = f"http://{host}/" + (f"?reader={urllib.parse.quote(mode_reader)}" if mode_reader else "")
    self_link = f"http://{host}/podcast/{urllib.parse.quote(feed_slug)}.xml"

    item_xml: list[str] = []
    for d_str, ep_reader, audio_path, mime_type in episodes:
        ed = load_structured_edition(target_dir, d_str, reader_id=ep_reader)
        audio_meta = (ed or {}).get("audio") or {}
        brief_hl = ((ed or {}).get("editors_brief") or {}).get("headline") or f"Edition for {d_str}"
        style = audio_meta.get("style") or "morning_brief"
        desc = audio_meta.get("script_summary") or brief_hl
        dur_sec = audio_meta.get("duration_sec")

        gen_at = str(audio_meta.get("generated_at") or "")
        pub_dt: dt.datetime | None = None
        if gen_at:
            try:
                pub_dt = dt.datetime.fromisoformat(gen_at.replace("Z", "+00:00"))
            except ValueError:
                pub_dt = None
        if pub_dt is None:
            try:
                d_obj = dt.date.fromisoformat(d_str)
                pub_dt = dt.datetime(d_obj.year, d_obj.month, d_obj.day, 7, 0, 0, tzinfo=dt.timezone.utc)
            except ValueError:
                pub_dt = dt.datetime.now(dt.timezone.utc)
        pub_rfc2822 = email.utils.format_datetime(pub_dt)

        ep_url = (
            f"http://{host}/audio/{urllib.parse.quote(ep_reader)}/{d_str}"
            if ep_reader
            else f"http://{host}/audio/{d_str}"
        )
        guid = f"morning-gazette-{d_str}-{ep_reader or 'master'}"
        ep_title = f"Morning Gazette — {d_str}" + (f" ({ep_reader.title()})" if ep_reader else "") + f" [{style}]"
        size_bytes = audio_path.stat().st_size
        dur_tag = f"\n      <itunes:duration>{int(dur_sec)}</itunes:duration>" if dur_sec else ""
        item_xml.append(
            f"""    <item>
      <title>{_esc(ep_title)}</title>
      <description>{_esc(desc)}</description>
      <guid isPermaLink="false">{_esc(guid)}</guid>
      <pubDate>{_esc(pub_rfc2822)}</pubDate>
      <enclosure url="{_esc(ep_url)}" length="{size_bytes}" type="{_esc(mime_type)}" />{dur_tag}
    </item>"""
        )

    build_date = email.utils.format_datetime(dt.datetime.now(dt.timezone.utc))
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:atom="http://www.w3.org/2005/Atom">\n'
        "  <channel>\n"
        f"    <title>{_esc(channel_title)}</title>\n"
        f"    <link>{_esc(channel_link)}</link>\n"
        f"    <description>{_esc('Private LAN morning audio briefing generated by The Morning Gazette.')}</description>\n"
        "    <language>en-us</language>\n"
        "    <itunes:author>The Morning Gazette</itunes:author>\n"
        f'    <atom:link href="{_esc(self_link)}" rel="self" type="application/rss+xml" />\n'
        f"    <lastBuildDate>{_esc(build_date)}</lastBuildDate>\n"
        + ("\n".join(item_xml) + "\n" if item_xml else "")
        + "  </channel>\n"
        "</rss>\n"
    )


def _page_shell(
    title: str,
    body_html: str,
    date_str: str = "",
    active: str = "front",
    kindle: bool = False,
    reader_id: str | None = None,
) -> str:
    k_q = _build_qs(kindle=kindle, reader_id=reader_id)
    max_w = "100%" if kindle else "920px"
    font_sz = "18px" if kindle else "16px"
    bg = "#ffffff" if kindle else "#f6f5f0"
    front_href = f"/edition/{date_str}{k_q}" if date_str else f"/{k_q}"
    hub_href = f"/edition/{date_str}/hub{k_q}" if date_str else f"/hub{k_q}"
    mobi_href = (
        f"/mobi/{urllib.parse.quote(reader_id)}/{date_str or 'latest'}"
        if reader_id
        else f"/mobi/{date_str or 'latest'}"
    )
    archive_href = f"/archive{k_q}"
    feedback_href = f"/feedback{k_q}"

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{_esc(title)}</title>
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; padding: 0;
      background: {bg}; color: #000000;
      font-family: Georgia, "Times New Roman", serif;
      font-size: {font_sz}; line-height: 1.44;
    }}
    a {{ color: #000000; }}
    .topbar {{
      background: #ffffff;
      border-bottom: 3px solid #000000;
      padding: 7px 10px;
    }}
    .wrap {{ max-width: {max_w}; margin: 0 auto; }}
    .nav-table {{ width: 100%; border-collapse: collapse; }}
    .nav-table td {{ padding: 2px; vertical-align: middle; }}
    .brand {{
      font-size: 1.05em; font-weight: bold; letter-spacing: 0.04em;
      text-decoration: none; color: #000000;
    }}
    .btn {{
      display: inline-block; padding: 7px 11px;
      border: 2px solid #000000; background: #ffffff; color: #000000;
      text-decoration: none; font-family: Helvetica, Arial, sans-serif;
      font-size: 0.8em; font-weight: bold; text-align: center; cursor: pointer;
    }}
    .btn-dark {{ background: #000000; color: #ffffff; }}
    .btn-block {{ display: block; width: 100%; }}
    .main {{ max-width: {max_w}; margin: 0 auto; padding: 8px 8px 22px 8px; }}
    .box {{
      background: #ffffff; border: 2px solid #000000;
      padding: 12px 14px; margin-bottom: 10px;
    }}
    .cite-ref {{
      font-family: Helvetica, Arial, sans-serif;
      font-size: 0.78em; font-weight: bold;
      text-decoration: underline; color: #000000;
      white-space: nowrap;
    }}
    .sources-cited {{
      margin-top: 12px; padding-top: 8px;
      border-top: 1.5px solid #000000;
    }}
    .cite-heading {{
      font-family: Helvetica, Arial, sans-serif;
      font-size: 0.76em; font-weight: bold;
      text-transform: uppercase; letter-spacing: 0.05em;
      margin: 0 0 6px 0; color: #222222;
    }}
    .cite-item {{
      font-family: Helvetica, Arial, sans-serif;
      font-size: 0.82em; line-height: 1.38;
      margin: 0 0 4px 0;
    }}
    .cite-src {{ color: #444444; }}
    .cite-orig {{ font-weight: bold; text-decoration: underline; }}
    .masthead {{
      text-align: center; border-top: 3px solid #000; border-bottom: 1.5px solid #000;
      padding: 6px 0; margin-bottom: 10px;
    }}
    .masthead h1 {{ margin: 0; font-size: 1.55em; letter-spacing: 0.05em; }}
    .meta {{ font-family: Helvetica, Arial, sans-serif; font-size: 0.78em; color: #222; }}
    .kicker {{
      font-family: Helvetica, Arial, sans-serif; font-size: 0.76em; font-weight: bold;
      text-transform: uppercase; letter-spacing: 0.05em; color: #333; margin: 0 0 4px 0;
    }}
    .headline {{ margin: 2px 0 8px 0; font-size: 1.35em; line-height: 1.22; }}
    .body-p {{ margin: 0 0 11px 0; text-align: justify; line-height: 1.48; }}
    .info-strip {{
      border: 2px solid #000; background: #fff; padding: 6px 10px;
      margin-bottom: 8px; font-family: Helvetica, Arial, sans-serif; font-size: 0.78em;
    }}
    .info-strip p {{ margin: 2px 0; }}
    .grid-table {{
      width: 100%; border-collapse: collapse; table-layout: fixed;
    }}
    .grid-cell {{
      width: 50%; vertical-align: top; padding: 0;
      border: 2px solid #000000; background: #ffffff;
    }}
    .card-link {{
      display: block; padding: 10px 11px; text-decoration: none;
      color: #000000; min-height: 135px;
    }}
    .card-link:active {{ background: #e8e8e8; }}
    .card-kicker {{
      display: block; font-family: Helvetica, Arial, sans-serif; font-size: 0.72em;
      font-weight: bold; text-transform: uppercase; color: #222; margin-bottom: 3px;
    }}
    .card-title {{
      display: block; font-size: 0.98em; font-weight: bold;
      line-height: 1.2; margin: 0 0 5px 0;
    }}
    .card-sub {{
      display: block; font-size: 0.84em; line-height: 1.3; color: #111;
    }}
    .card-cta {{
      display: block; font-family: Helvetica, Arial, sans-serif; font-size: 0.72em;
      font-weight: bold; text-transform: uppercase; text-align: right; margin-top: 6px;
    }}
    .action-table {{
      width: 100%; border-collapse: separate; border-spacing: 6px; margin: 4px -6px 0 -6px;
    }}
    .action-table td {{ padding: 0; width: 50%; }}
    .notice {{
      border: 2px solid #000; background: #eee; padding: 8px 12px;
      margin-bottom: 10px; font-family: Helvetica, Arial, sans-serif; font-size: 0.85em; font-weight: bold;
    }}
    input[type="text"], textarea, select {{
      width: 100%; padding: 8px; border: 2px solid #000;
      font-family: Georgia, serif; font-size: 0.95em; margin: 4px 0 10px 0; background: #fff;
    }}
  </style>
</head>
<body>
  <div class="topbar">
    <div class="wrap">
      <table class="nav-table">
        <tr>
          <td><a class="brand" href="{_esc(front_href)}">MORNING GAZETTE</a></td>
          <td style="text-align:right;">
            <a class="btn{' btn-dark' if active == 'front' else ''}" href="{_esc(front_href)}">Front</a>
            <a class="btn{' btn-dark' if active == 'hub' else ''}" href="{_esc(hub_href)}">Sections</a>
            <a class="btn{' btn-dark' if active == 'archive' else ''}" href="{_esc(archive_href)}">Archive</a>
            <a class="btn{' btn-dark' if active == 'feedback' else ''}" href="{_esc(feedback_href)}">Feedback</a>
            <a class="btn btn-dark" href="{_esc(mobi_href)}">.mobi</a>
          </td>
        </tr>
      </table>
    </div>
  </div>
  <div class="main">{body_html}</div>
</body>
</html>
"""


def _render_page1_front(
    edition: dict[str, Any],
    kindle: bool = False,
    reader_id: str | None = None,
    editions_dir: Path | None = None,
) -> str:
    """PAGE 1: Masthead + Morning Audio Player + LLM Editorial Morning Summary."""
    d = edition["date"]
    eff_reader = (reader_id or edition.get("reader_id") or "").strip().lower() or None
    k_q = _build_qs(kindle=kindle, reader_id=eff_reader)
    brief = edition.get("editors_brief") or {}
    paras = brief.get("paragraphs") or ([brief.get("body", "")] if brief.get("body") else [])
    para_html, sources_html = render_cited_paragraphs(
        paras, edition, mode="web", current_slug=None, kindle=kindle
    )
    para_html = _inject_reader_on_cite_links(para_html, eff_reader)
    sources_html = _inject_reader_on_cite_links(sources_html, eff_reader)
    audio_html = _render_audio_panel(edition, kindle=kindle, reader_id=eff_reader, editions_dir=editions_dir)
    mobi_href = (
        f"/mobi/{urllib.parse.quote(eff_reader)}/{d}"
        if eff_reader
        else f"/mobi/{d}"
    )

    body = f"""
    <div class="box">
      <div class="masthead">
        <h1>{_esc(edition.get('title', 'THE MORNING GAZETTE'))}</h1>
        <p class="meta" style="margin:3px 0 0 0;"><strong>{_esc(edition.get('date_display', d))}</strong> &middot; {_esc(edition.get('edition_label', 'Morning Edition'))}</p>
      </div>
      {audio_html}
      <p class="kicker">Page 1 &middot; Editorial Morning Summary</p>
      <h2 class="headline">{_esc(brief.get('headline', 'Today at a Glance'))}</h2>
      {para_html}
      {sources_html}
      <table class="action-table" style="margin-top:14px;">
        <tr>
          <td><a class="btn btn-dark btn-block" href="/edition/{d}/hub{k_q}">Open Sections Hub (2&times;3) &rarr;</a></td>
          <td><a class="btn btn-block" href="{_esc(mobi_href)}">Download Kindle .mobi</a></td>
        </tr>
      </table>
    </div>
    """
    return _page_shell(
        f"{edition.get('title')} — Editorial Brief",
        body,
        date_str=d,
        active="front",
        kindle=kindle,
        reader_id=eff_reader,
    )


def _render_page2_hub(
    edition: dict[str, Any],
    page_num: int = 1,
    kindle: bool = False,
    reader_id: str | None = None,
) -> str:
    """PAGE 2: Weather + Markets Strip + Rectangular Bordered 2x3 Sections Grid (6/page)."""
    d = edition["date"]
    eff_reader = (reader_id or edition.get("reader_id") or "").strip().lower() or None
    k_q = _build_qs(kindle=kindle, reader_id=eff_reader)
    sections = edition.get("sections") or []
    chunks = [sections[i : i + 6] for i in range(0, len(sections), 6)] or [[]]
    page_num = max(1, min(page_num, len(chunks)))
    chunk = chunks[page_num - 1]

    w = edition.get("weather")
    sw = edition.get("secondary_weather")
    w_bits = []
    if w:
        w_bits.append(f"<strong>{_esc(w.get('location'))}:</strong> {_esc(w.get('current_temp'))}{_esc(w.get('unit_symbol', '°'))} {_esc(w.get('condition'))} ({_esc(w.get('high'))}°/{_esc(w.get('low'))}°)")
    if sw:
        w_bits.append(f"<strong>{_esc(sw.get('location'))}:</strong> {_esc(sw.get('current_temp'))}{_esc(sw.get('unit_symbol', '°'))} {_esc(sw.get('condition'))} ({_esc(sw.get('high'))}°/{_esc(sw.get('low'))}°)")
    quotes = edition.get("stock_quotes") or []
    m_bits = " &middot; ".join(f"<strong>{_esc(q.get('symbol'))}</strong> {_esc(q.get('price'))} ({_esc(q.get('change_pct'))})" for q in quotes[:6])

    strip = (
        '<div class="info-strip">'
        + (f"<p><strong>Weather:</strong> {' &bull; '.join(w_bits)}</p>" if w_bits else "")
        + (f"<p><strong>Markets:</strong> {m_bits}</p>" if m_bits else "")
        + "</div>"
    )

    rows = []
    for r in range(0, len(chunk), 2):
        pair = chunk[r : r + 2]
        tds = []
        for off, sec in enumerate(pair):
            num = (page_num - 1) * 6 + r + off + 1
            href = f"/edition/{d}/section/{sec['slug']}{k_q}"
            cnt = len(sec.get("articles") or [])
            kicker = f"{num}. {cnt} STORIES" if sec.get("kind") == "news" else f"{num}. LEISURE"
            teaser = sec.get("hub_teaser") or sec.get("subtitle") or ""
            tds.append(
                f'<td class="grid-cell"><a class="card-link" href="{_esc(href)}">'
                f'<span class="card-kicker">{_esc(kicker)}</span>'
                f'<span class="card-title">{_esc(sec["title"])}</span>'
                f'<span class="card-sub">{_esc(teaser)}</span>'
                f'<span class="card-cta">Open Section &rarr;</span>'
                f"</a></td>"
            )
        if len(tds) == 1:
            tds.append('<td class="grid-cell"></td>')
        rows.append(f"<tr>{''.join(tds)}</tr>")

    next_q = _build_qs(kindle=kindle, reader_id=eff_reader, page=page_num + 1)
    mobi_href = f"/mobi/{urllib.parse.quote(eff_reader)}/{d}" if eff_reader else f"/mobi/{d}"
    right_nav = (
        f'<a class="btn btn-dark btn-block" href="/edition/{d}/hub{next_q}">Next Sections ({page_num + 1}/{len(chunks)}) &rarr;</a>'
        if page_num < len(chunks)
        else f'<a class="btn btn-dark btn-block" href="{_esc(mobi_href)}">Download Kindle .mobi</a>'
    )

    body = f"""
    {strip}
    <table class="grid-table"><tbody>{"".join(rows)}</tbody></table>
    <table class="action-table" style="margin-top:8px;">
      <tr>
        <td><a class="btn btn-block" href="/edition/{d}{k_q}">&larr; Front Editorial Brief</a></td>
        <td>{right_nav}</td>
      </tr>
    </table>
    """
    return _page_shell(f"Sections Hub — {d}", body, date_str=d, active="hub", kindle=kindle, reader_id=eff_reader)


def _render_page3_section_editorial(
    edition: dict[str, Any],
    slug: str,
    kindle: bool = False,
    reader_id: str | None = None,
) -> str:
    """PAGE 3: LLM Section Editorial Page (or Leisure page)."""
    d = edition["date"]
    eff_reader = (reader_id or edition.get("reader_id") or "").strip().lower() or None
    k_q = _build_qs(kindle=kindle, reader_id=eff_reader)
    sec = next((s for s in edition.get("sections") or [] if s["slug"] == slug), None)
    if not sec:
        return _page_shell("Not Found", "<div class='box'><h2>Section not found.</h2></div>", date_str=d, kindle=kindle, reader_id=eff_reader)

    if sec.get("kind") == "leisure":
        return _render_leisure_page(edition, sec, kindle=kindle, reader_id=eff_reader)

    ed_headline = sec.get("editorial_headline") or f"Today in {sec['title']}"
    ed_paras = sec.get("editorial_paragraphs") or ([sec.get("digest", "")] if sec.get("digest") else [])
    para_html, sources_html = render_cited_paragraphs(
        ed_paras, edition, mode="web", current_slug=slug, kindle=kindle
    )
    para_html = _inject_reader_on_cite_links(para_html, eff_reader)
    sources_html = _inject_reader_on_cite_links(sources_html, eff_reader)
    n_art = len(sec.get("articles") or [])

    body = f"""
    <div class="box">
      <table class="nav-table" style="border-bottom:1.5px solid #000; padding-bottom:6px; margin-bottom:10px;">
        <tr>
          <td><span class="kicker" style="margin:0;">Section Editorial &middot; {_esc(sec['title'])}</span></td>
          <td style="text-align:right;">
            <a class="btn" href="/edition/{d}{k_q}">&larr; Front</a>
            <a class="btn" href="/edition/{d}/hub{k_q}">Sections</a>
          </td>
        </tr>
      </table>
      <h1 class="headline">{_esc(ed_headline)}</h1>
      <p class="meta" style="margin:0 0 10px 0;"><em>{_esc(sec.get('subtitle', ''))}</em></p>
      {para_html}
      {sources_html}
      <table class="action-table" style="margin-top:14px;">
        <tr>
          <td><a class="btn btn-block" href="/edition/{d}/hub{k_q}">&larr; All Sections</a></td>
          <td><a class="btn btn-dark btn-block" href="/edition/{d}/section/{slug}/stories{k_q}">Browse {n_art} Stories Grid (2&times;3) &rarr;</a></td>
        </tr>
      </table>
    </div>
    """
    return _page_shell(f"{sec['title']} Brief — {d}", body, date_str=d, active="section", kindle=kindle, reader_id=eff_reader)


def _render_page4_stories_grid(
    edition: dict[str, Any],
    slug: str,
    page_num: int = 1,
    kindle: bool = False,
    reader_id: str | None = None,
) -> str:
    """PAGE 4: Rectangular Bordered 2x3 Stories Grid (6 per page; supports 6, 12, 18...)."""
    d = edition["date"]
    eff_reader = (reader_id or edition.get("reader_id") or "").strip().lower() or None
    k_q = _build_qs(kindle=kindle, reader_id=eff_reader)
    sections = edition.get("sections") or []
    sec_i = next((i for i, s in enumerate(sections) if s["slug"] == slug), None)
    if sec_i is None:
        return _page_shell("Not Found", "<div class='box'><h2>Section not found.</h2></div>", date_str=d, kindle=kindle, reader_id=eff_reader)

    sec = sections[sec_i]
    next_sec = sections[sec_i + 1] if sec_i + 1 < len(sections) else None
    articles = sec.get("articles") or []
    chunks = [articles[i : i + 6] for i in range(0, len(articles), 6)] or [[]]
    page_num = max(1, min(page_num, len(chunks)))
    chunk = chunks[page_num - 1]
    start_n = (page_num - 1) * 6 + 1
    end_n = start_n + len(chunk) - 1

    rows = []
    for r in range(0, len(chunk), 2):
        pair = chunk[r : r + 2]
        tds = []
        for art in pair:
            href = f"/edition/{d}/article/{slug}/{art['index']}{k_q}"
            b_head = art.get("box_headline") or art["title"]
            b_hook = art.get("short_hook") or ""
            src = art.get("source") or "News"
            ctype = art.get("content_type") or "article"
            is_ob = bool(art.get("is_outside_bubble"))
            ob_badge = ' &middot; <span style="border:1px solid #000; padding:0 4px;">OUTSIDE YOUR BUBBLE</span>' if is_ob else ""
            why_sel = (art.get("why_selected") or "").strip()
            why_sub = (
                f'<span class="meta" style="display:block; margin-top:4px; font-size:0.74em;"><em>Why selected: {_esc(why_sel)}</em></span>'
                if why_sel
                else ""
            )
            if ctype == "podcast_brief":
                kicker = f'#{art["index"]} &middot; PODCAST BRIEF{ob_badge} &middot; {_esc(src)}'
                cta = "Read Podcast Brief &rarr;"
            elif ctype == "paper":
                kicker = f'#{art["index"]} &middot; PAPER{ob_badge} &middot; {_esc(src)}'
                cta = "Read Paper Brief &rarr;"
            elif art.get("is_wire_only"):
                kicker = f'#{art["index"]} &middot; WIRE{ob_badge} &middot; {_esc(src)}'
                cta = "Read Wire &rarr;"
            else:
                kicker = f'#{art["index"]}{ob_badge} &middot; {_esc(src)}'
                cta = "Read 1-Pager &rarr;"
            tds.append(
                f'<td class="grid-cell"><a class="card-link" href="{_esc(href)}" title="{_esc(why_sel)}">'
                f'<span class="card-kicker">{kicker}</span>'
                f'<span class="card-title">{_esc(b_head)}</span>'
                f'<span class="card-sub">{_esc(b_hook)}</span>'
                f"{why_sub}"
                f'<span class="card-cta">{cta}</span>'
                f"</a></td>"
            )
        if len(tds) == 1:
            tds.append('<td class="grid-cell"></td>')
        rows.append(f"<tr>{''.join(tds)}</tr>")

    if page_num < len(chunks):
        next_q = _build_qs(kindle=kindle, reader_id=eff_reader, page=page_num + 1)
        right_btn = f'<a class="btn btn-dark btn-block" href="/edition/{d}/section/{slug}/stories{next_q}">Next Stories ({end_n + 1}&ndash;{min(len(articles), end_n + 6)}) &rarr;</a>'
    elif next_sec:
        right_btn = f'<a class="btn btn-dark btn-block" href="/edition/{d}/section/{next_sec["slug"]}{k_q}">Next: {_esc(next_sec["title"])} &rarr;</a>'
    else:
        right_btn = f'<a class="btn btn-dark btn-block" href="/edition/{d}/hub{k_q}">Back to Sections Hub</a>'

    body = f"""
    <div class="box" style="padding:8px 10px; margin-bottom:8px;">
      <table class="nav-table">
        <tr>
          <td><strong>{_esc(sec['title'])}</strong> <span class="meta">({start_n}&ndash;{end_n} of {len(articles)})</span></td>
          <td style="text-align:right;">
            <a class="btn" href="/edition/{d}/section/{slug}{k_q}">&larr; Section Brief</a>
            <a class="btn" href="/edition/{d}/hub{k_q}">Sections</a>
            <a class="btn" href="/edition/{d}{k_q}">Front</a>
          </td>
        </tr>
      </table>
    </div>
    <table class="grid-table"><tbody>{"".join(rows)}</tbody></table>
    <table class="action-table" style="margin-top:8px;">
      <tr>
        <td><a class="btn btn-block" href="/edition/{d}/section/{slug}{k_q}">&larr; Section Editorial</a></td>
        <td>{right_btn}</td>
      </tr>
    </table>
    """
    return _page_shell(f"{sec['title']} Stories — {d}", body, date_str=d, active="section", kindle=kindle, reader_id=eff_reader)


def _render_page5_article(
    edition: dict[str, Any],
    slug: str,
    idx: int,
    kindle: bool = False,
    saved_msg: str = "",
    reader_id: str | None = None,
) -> str:
    """PAGE 5: 1-Page LLM Story Brief + Clean Reader + Original Link + Feedback + Full Nav Loop."""
    d = edition["date"]
    eff_reader = (reader_id or edition.get("reader_id") or "").strip().lower() or None
    k_q = _build_qs(kindle=kindle, reader_id=eff_reader)
    sec = next((s for s in edition.get("sections") or [] if s["slug"] == slug), None)
    if not sec:
        return _page_shell("Not Found", "<div class='box'><h2>Section not found.</h2></div>", date_str=d, kindle=kindle, reader_id=eff_reader)
    articles = sec.get("articles") or []
    art = next((a for a in articles if int(a["index"]) == idx), None)
    if not art:
        return _page_shell("Not Found", "<div class='box'><h2>Article not found.</h2></div>", date_str=d, kindle=kindle, reader_id=eff_reader)

    grid_page = ((idx - 1) // 6) + 1
    grid_href = f"/edition/{d}/section/{slug}/stories{_build_qs(kindle=kindle, reader_id=eff_reader, page=grid_page)}"
    sec_href = f"/edition/{d}/section/{slug}{k_q}"
    reader_href = f"/edition/{d}/reader/{slug}/{idx}{k_q}"
    orig_url = _safe_http_url(art.get("resolved_url") or art.get("url") or "")
    ctype = art.get("content_type") or "article"
    pb = art.get("podcast_brief") if ctype == "podcast_brief" else None
    is_wire = bool(art.get("is_wire_only"))
    is_ob = bool(art.get("is_outside_bubble"))
    ob_badge = ' &middot; <span style="border:1px solid #000; padding:0 4px; font-weight:bold;">OUTSIDE YOUR BUBBLE</span>' if is_ob else ""
    why_sel = (art.get("why_selected") or "").strip()
    why_html = (
        f'<p class="meta" style="margin:0 0 8px 0;"><strong>Why selected:</strong> {_esc(why_sel)}</p>'
        if why_sel
        else ""
    )
    paras = art.get("summary_paragraphs") or ([art.get("short_hook", "")] if art.get("short_hook") else [])
    wc = sum(len(p.split()) for p in paras)

    if isinstance(pb, dict):
        tr_label_map = {
            "podcast_2_transcript": "Full Transcript",
            "embedded_transcript": "Full Transcript",
            "youtube_captions": "YouTube Captions",
            "show_notes": "Show Notes Brief",
        }
        tr_lbl = tr_label_map.get(str(pb.get("transcript_source") or ""), "Transcript Brief")
        takeaways_li = "".join(
            f'<li style="margin-bottom:6px;">{_esc(t)}</li>'
            for t in (pb.get("takeaways") or [])
            if t
        )
        quote_html = (
            f'<blockquote style="border-left:3px solid #000; margin:10px 0; padding:4px 10px; font-style:italic;">'
            f'&ldquo;{_esc(pb.get("verbatim_quote"))}&rdquo;</blockquote>'
            if pb.get("verbatim_quote")
            else ""
        )
        jump_url = _safe_http_url(pb.get("jump_url") or orig_url)
        jump_ts = pb.get("jump_timestamp") or "00:00"
        jump_topic = pb.get("jump_topic") or "Key discussion segment"
        jump_html = (
            f'<div class="sources-cited" style="margin-top:10px;">'
            f'<p class="cite-item"><strong>Jump to Timestamp:</strong> '
            f'<a class="cite-orig" href="{_esc(jump_url)}" target="_blank" rel="noopener">'
            f'&#9654; {_esc(jump_ts)} &mdash; {_esc(jump_topic)} &#8599;</a></p></div>'
            if jump_url
            else ""
        )
        meta_line = f'<strong>&#127897; PODCAST BRIEF &middot; {_esc(pb.get("podcast_name") or art.get("source", ""))}</strong> &middot; {_esc(tr_lbl)}{ob_badge}'
        para_html = (
            f'<p class="body-p"><strong>Guest &amp; Credibility:</strong> {_esc(pb.get("guest", ""))}'
            + (f' &mdash; <em>{_esc(pb.get("credibility", ""))}</em>' if pb.get("credibility") else "")
            + "</p>"
            + f'<p class="kicker" style="margin:8px 0 4px 0;">3 Frontier Takeaways</p>'
            + f'<ol class="body-p" style="padding-left:20px; margin-top:4px;">{takeaways_li}</ol>'
            + quote_html
            + jump_html
        )
    elif is_wire:
        meta_line = f'<strong>WIRE &middot; {_esc(art.get("source", "News"))}</strong> &middot; Paywalled headline pointer{ob_badge}'
        para_html = (
            '<div class="sources-cited" style="margin:6px 0 10px 0;">'
            '<p class="cite-item"><strong>Paywalled Outlet:</strong> Verified wire summary only &mdash; open the original publisher link for full coverage.</p>'
            "</div>"
            + "".join(f'<p class="body-p">{_esc(p)}</p>' for p in paras if p)
        )
    else:
        badge_prefix = "PAPER &middot; " if ctype == "paper" else ""
        meta_line = f'<strong>{badge_prefix}{_esc(art.get("source", "News"))}</strong> &middot; {wc} words (~1 min read){ob_badge}'
        para_html = "".join(f'<p class="body-p">{_esc(p)}</p>' for p in paras if p)

    notice = f'<div class="notice">{_esc(saved_msg)}</div>' if saved_msg else ""

    next_art = next((a for a in articles if int(a["index"]) == idx + 1), None)
    next_btn = (
        f'<a class="btn btn-dark btn-block" href="/edition/{d}/article/{slug}/{next_art["index"]}{k_q}">Story #{next_art["index"]} &rarr;</a>'
        if next_art
        else f'<a class="btn btn-dark btn-block" href="{_esc(grid_href)}">Done &middot; Back to 2&times;3 Grid</a>'
    )
    orig_btn_cls = "btn btn-dark btn-block" if (is_wire or isinstance(pb, dict)) else "btn btn-block"
    orig_label = "Open Episode" if isinstance(pb, dict) else "Open Original"
    orig_btn = (
        f'<a class="{orig_btn_cls}" href="{_esc(orig_url)}" target="_blank" rel="noopener">{orig_label} ({_esc(art.get("source", "Link"))}) &rarr;</a>'
        if orig_url
        else '<span class="btn btn-block">No External Link</span>'
    )
    if is_wire:
        action_row_html = f'<tr><td colspan="2">{orig_btn}</td></tr>'
    elif isinstance(pb, dict):
        j_url = _safe_http_url(pb.get("jump_url") or orig_url)
        j_ts = pb.get("jump_timestamp") or "00:00"
        j_btn = (
            f'<a class="btn btn-dark btn-block" href="{_esc(j_url)}" target="_blank" rel="noopener">&#9654; Jump to {_esc(j_ts)} &rarr;</a>'
            if j_url
            else orig_btn
        )
        action_row_html = f"<tr><td>{j_btn}</td><td>{orig_btn}</td></tr>"
    else:
        action_row_html = (
            f'<tr><td><a class="btn btn-dark btn-block" href="{_esc(reader_href)}">Clean Reader View (Full Text)</a></td>'
            f"<td>{orig_btn}</td></tr>"
        )

    corrob = art.get("corroborating_sources") or []
    corrob_html = ""
    if corrob:
        c_links = []
        for c in corrob:
            c_src = c.get("source") or "Source"
            c_url = _safe_http_url(c.get("url") or "")
            c_title = c.get("title") or c_src
            if c_url:
                c_links.append(
                    f'<a class="cite-orig" href="{_esc(c_url)}" target="_blank" rel="noopener" title="{_esc(c_title)}">{_esc(c_src)} &#8599;</a>'
                )
            else:
                c_links.append(_esc(c_src))
        corrob_html = (
            '<div class="sources-cited" style="margin-top:8px;">'
            f'<p class="cite-item"><strong>Also Covered By:</strong> {" &middot; ".join(c_links)}</p>'
            "</div>"
        )

    body = f"""
    {notice}
    <div class="box">
      <table class="nav-table" style="border-bottom:1.5px solid #000; padding-bottom:6px; margin-bottom:8px;">
        <tr>
          <td><span class="kicker" style="margin:0;">{_esc(sec['title'])} &middot; Story {idx}/{len(articles)}</span></td>
          <td style="text-align:right;">
            <a class="btn" href="{_esc(grid_href)}">&larr; 2&times;3 Grid</a>
            <a class="btn" href="{_esc(sec_href)}">Section</a>
            <a class="btn" href="/edition/{d}{k_q}">Front</a>
          </td>
        </tr>
      </table>
      <p class="meta" style="margin:0 0 4px 0;">{meta_line}</p>
      <h1 class="headline">{_esc(art['title'])}</h1>
      {why_html}
      {para_html}
      {corrob_html}
      <table class="action-table" style="border-top:1.5px solid #000; padding-top:8px; margin-top:12px;">
        {action_row_html}
      </table>
      <form method="post" action="/api/feedback" style="margin-top:6px;">
        <input type="hidden" name="edition_date" value="{_esc(d)}" />
        <input type="hidden" name="topic" value="{_esc(sec['title'])}" />
        <input type="hidden" name="article_title" value="{_esc(art['title'])}" />
        <input type="hidden" name="redirect" value="/edition/{_esc(d)}/article/{_esc(slug)}/{idx}{k_q}" />
        <table class="action-table">
          <tr>
            <td><button type="submit" name="rating" value="up" class="btn btn-block">More Like This</button></td>
            <td><button type="submit" name="rating" value="down" class="btn btn-block">Less Like This</button></td>
          </tr>
        </table>
      </form>
    </div>
    <table class="action-table">
      <tr>
        <td><a class="btn btn-block" href="{_esc(grid_href)}">&larr; Back to 2&times;3 Stories</a></td>
        <td>{next_btn}</td>
      </tr>
    </table>
    """
    return _page_shell(f"{art['title']} — The Morning Gazette", body, date_str=d, active="article", kindle=kindle, reader_id=eff_reader)


def _render_reader_page(
    edition: dict[str, Any],
    slug: str,
    idx: int,
    kindle: bool = False,
    reader_id: str | None = None,
) -> str:
    d = edition["date"]
    eff_reader = (reader_id or edition.get("reader_id") or "").strip().lower() or None
    k_q = _build_qs(kindle=kindle, reader_id=eff_reader)
    sec = next((s for s in edition.get("sections") or [] if s["slug"] == slug), None)
    if not sec:
        return _page_shell("Not Found", "<div class='box'><h2>Not found.</h2></div>", date_str=d, kindle=kindle, reader_id=eff_reader)
    art = next((a for a in sec.get("articles") or [] if int(a["index"]) == idx), None)
    if not art:
        return _page_shell("Not Found", "<div class='box'><h2>Not found.</h2></div>", date_str=d, kindle=kindle, reader_id=eff_reader)

    art_href = f"/edition/{d}/article/{slug}/{idx}{k_q}"
    orig_url = _safe_http_url(art.get("resolved_url") or art.get("url") or "")
    paras = art.get("reader_paragraphs") or []
    if not paras and orig_url:
        fetched, _, final_url = fetch_clean_article(orig_url)
        if fetched:
            paras = fetched
        if final_url:
            orig_url = final_url
    text_html = "".join(f'<p class="body-p">{_esc(p)}</p>' for p in (paras or art.get("summary_paragraphs") or []))
    orig_btn = f'<a class="btn btn-dark btn-block" href="{_esc(orig_url)}" target="_blank" rel="noopener">Open Original Page &rarr;</a>' if orig_url else ""

    body = f"""
    <div class="box">
      <table class="nav-table" style="border-bottom:1.5px solid #000; padding-bottom:6px; margin-bottom:8px;">
        <tr>
          <td><span class="kicker" style="margin:0;">Clean Reader View</span></td>
          <td style="text-align:right;"><a class="btn" href="{_esc(art_href)}">&larr; Back to 1-Pager</a></td>
        </tr>
      </table>
      <p class="meta">{_esc(art.get('source', ''))} &middot; {_esc(sec['title'])}</p>
      <h1 class="headline">{_esc(art['title'])}</h1>
      {text_html}
      <table class="action-table" style="margin-top:12px;">
        <tr>
          <td><a class="btn btn-block" href="{_esc(art_href)}">&larr; Back to 1-Pager</a></td>
          <td>{orig_btn}</td>
        </tr>
      </table>
    </div>
    """
    return _page_shell(f"Reader: {art['title']}", body, date_str=d, active="article", kindle=kindle, reader_id=eff_reader)


def _render_leisure_page(
    edition: dict[str, Any],
    sec: dict[str, Any],
    kindle: bool = False,
    reader_id: str | None = None,
) -> str:
    d = edition["date"]
    eff_reader = (reader_id or edition.get("reader_id") or "").strip().lower() or None
    k_q = _build_qs(kindle=kindle, reader_id=eff_reader)
    leisure = sec.get("leisure") or {}
    parts: list[str] = []
    story = leisure.get("story")
    if story:
        p_html = "".join(f'<p class="body-p">{_esc(p)}</p>' for p in story.get("paragraphs") or [])
        parts.append(
            f'<div class="box"><p class="kicker">Morning Leisure &middot; Short Fiction</p>'
            f'<h1 class="headline">{_esc(story.get("title", "Morning Story"))}</h1>'
            f'<p class="meta">{_esc(story.get("byline", ""))}</p>{p_html}</div>'
        )
    alm = ['<div class="box"><p class="kicker">Almanac, Laughs &amp; Brainteaser</p>']
    q = leisure.get("quote")
    if q and q.get("text"):
        alm.append(f'<p class="body-p"><em>&ldquo;{_esc(q["text"])}&rdquo;</em> &mdash; <strong>{_esc(q.get("author", ""))}</strong></p>')
    w = leisure.get("word")
    if w and w.get("word"):
        alm.append(f'<p class="body-p"><strong>Word of the Day &mdash; {_esc(w["word"])}</strong> ({_esc(w.get("part_of_speech", ""))}): {_esc(w.get("definition", ""))}</p>')
    for h in leisure.get("history") or []:
        alm.append(f'<p class="body-p"><strong>{_esc(h.get("year"))}:</strong> {_esc(h.get("text"))}</p>')
    for j in leisure.get("jokes") or []:
        if isinstance(j, dict):
            alm.append(f'<p class="body-p"><strong>{_esc(j.get("setup", ""))}</strong> {_esc(j.get("punchline", ""))}</p>')
    bt = leisure.get("brainteaser")
    if bt and bt.get("question"):
        alm.append(f'<p class="body-p"><strong>Brainteaser:</strong> {_esc(bt["question"])}<br /><em>Answer: {_esc(bt.get("answer", ""))}</em></p>')
    alm.append("</div>")
    parts.append("".join(alm))
    parts.append(
        f'<table class="action-table"><tr>'
        f'<td><a class="btn btn-block" href="/edition/{d}/hub{k_q}">&larr; Sections Hub</a></td>'
        f'<td><a class="btn btn-dark btn-block" href="/edition/{d}{k_q}">Front Editorial &rarr;</a></td>'
        f"</tr></table>"
    )
    return _page_shell(f"Morning Leisure — {d}", "".join(parts), date_str=d, active="section", kindle=kindle, reader_id=eff_reader)


def _render_archive_page(kindle: bool = False, reader_id: str | None = None) -> str:
    dates = list_editions()
    k_q = _build_qs(kindle=kindle, reader_id=reader_id)
    rows = []
    for d in dates:
        ed = load_structured_edition(EDITIONS_DIR, d, reader_id=reader_id) if reader_id else None
        if not ed:
            ed = load_structured_edition(EDITIONS_DIR, d)
        tag = "5-Screen LLM Edition" if (ed and ed.get("llm_enhanced")) else ("Structured Edition" if ed else "Legacy")
        mobi_href = f"/mobi/{urllib.parse.quote(reader_id)}/{d}" if reader_id else f"/mobi/{d}"
        rows.append(
            f'<tr><td style="border-bottom:1px solid #ccc; padding:8px 4px;"><strong>{_esc(d)}</strong> <span class="meta">({tag})</span></td>'
            f'<td style="border-bottom:1px solid #ccc; padding:8px 4px; text-align:right; white-space:nowrap;">'
            f'<a class="btn" href="/edition/{d}{k_q}">Open</a> '
            f'<a class="btn btn-dark" href="{_esc(mobi_href)}">.mobi</a> '
            f'<a class="btn" href="/epub/{d}">.epub</a></td></tr>'
        )
    body = f'<div class="box"><h1 class="headline">Past Editions ({len(dates)})</h1><table class="nav-table">{"".join(rows)}</table></div>'
    return _page_shell("Archive — The Morning Gazette", body, active="archive", kindle=kindle, reader_id=reader_id)


def _render_feedback_page(kindle: bool = False, saved_msg: str = "", reader_id: str | None = None) -> str:
    entries = load_feedback()
    dates = list_editions()
    latest = dates[0] if dates else ""
    k_q = _build_qs(kindle=kindle, reader_id=reader_id)
    notice = f'<div class="notice">{_esc(saved_msg)}</div>' if saved_msg else ""
    form = f"""
    <div class="box">
      <h1 class="headline">Reader Feedback</h1>
      <form method="post" action="/api/feedback">
        <input type="hidden" name="redirect" value="/feedback{k_q}" />
        <label><strong>Edition Date</strong></label>
        <input type="text" name="edition_date" value="{_esc(latest)}" />
        <label><strong>Section / Topic</strong></label>
        <input type="text" name="topic" placeholder="e.g., Semiconductors, 2x3 Grid, Summary Length" />
        <label><strong>Rating</strong></label>
        <select name="rating">
          <option value="up">More like this</option>
          <option value="down">Less like this</option>
          <option value="">General Note</option>
        </select>
        <label><strong>Note</strong></label>
        <textarea name="note" rows="3" placeholder="Tell the editor what to tune next..."></textarea>
        <button type="submit" class="btn btn-dark btn-block">Save Feedback</button>
      </form>
    </div>
    """
    hist_items = "".join(
        f'<p class="body-p" style="border-top:1px solid #ccc; padding-top:6px;">'
        f'<strong>{_esc((e.get("rating") or "note").upper())}</strong> '
        f'<span class="meta">({_esc(e.get("edition_date", ""))} · {_esc(e.get("topic", ""))})</span> '
        f'{_esc(e.get("article_title", ""))} {_esc(e.get("note", ""))}</p>'
        for e in entries[:25]
    )
    hist = f'<div class="box"><h2 class="headline">Recent Feedback ({len(entries)})</h2>{hist_items or "<p class=meta>No feedback yet.</p>"}</div>'
    return _page_shell("Feedback — The Morning Gazette", notice + form + hist, date_str=latest, active="feedback", kindle=kindle, reader_id=reader_id)


def _ensure_epub(date_str: str) -> Path | None:
    edition = load_structured_edition(EDITIONS_DIR, date_str)
    epub_path = EDITIONS_DIR / f"morning-gazette-{date_str}.epub"
    if edition:
        json_path = EDITIONS_DIR / f"morning-gazette-{date_str}.json"
        if not epub_path.exists() or epub_path.stat().st_mtime < json_path.stat().st_mtime:
            build_epub_from_edition(edition, epub_path)
        return epub_path
    html_path = EDITIONS_DIR / f"morning-gazette-{date_str}.html"
    if not html_path.exists():
        return None
    if not epub_path.exists() or epub_path.stat().st_mtime < html_path.stat().st_mtime:
        build_epub_from_html(html_path, epub_path)
    return epub_path


class GazetteHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:  # noqa: A002
        pass

    def _is_kindle(self, qs: dict[str, list[str]]) -> bool:
        if "kindle" in qs:
            return qs["kindle"][0] == "1"
        ua = (self.headers.get("User-Agent") or "").lower()
        return any(tok in ua for tok in ("kindle", "silk", "e-reader", "kobo"))

    def _send_html(self, body: str, status: int = 200) -> None:
        data = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(data)

    def _send_file(self, path: Path, content_type: str, filename: str) -> None:
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()
        self.wfile.write(data)

    def _send_audio_stream(self, path: Path, content_type: str) -> None:
        file_size = path.stat().st_size
        range_hdr = self.headers.get("Range")
        if range_hdr:
            parsed_range = _parse_byte_range(range_hdr, file_size)
            if parsed_range is None:
                self.send_response(416)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            start, end = parsed_range
            length = (end - start) + 1
            with path.open("rb") as fh:
                fh.seek(start)
                chunk = fh.read(length)
            self.send_response(206)
            self.send_header("Content-Type", content_type)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
            self.send_header("Content-Length", str(len(chunk)))
            self.end_headers()
            self.wfile.write(chunk)
            return

        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _load_edition(self, date_str: str | None, reader_id: str | None) -> dict[str, Any] | None:
        if not date_str:
            return None
        if reader_id:
            ed = load_structured_edition(EDITIONS_DIR, date_str, reader_id=reader_id)
            if ed:
                return ed
        return load_structured_edition(EDITIONS_DIR, date_str)

    def _latest_date(self) -> str | None:
        dates = list_editions()
        return dates[0] if dates else None

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        kindle = self._is_kindle(qs)
        saved_msg = qs.get("saved", [""])[0]
        try:
            page_num = max(1, int(qs.get("page", ["1"])[0] or "1"))
        except (TypeError, ValueError):
            page_num = 1
        reader_id = (qs.get("reader", [""])[0] or "").strip().lower() or None
        path = parsed.path.rstrip("/") or "/"

        if path == "/":
            latest = self._latest_date()
            ed = self._load_edition(latest, reader_id)
            if ed:
                self._send_html(_render_page1_front(ed, kindle=kindle, reader_id=reader_id))
            else:
                self._send_html(_page_shell("Morning Gazette", "<div class='box'><p>No structured edition found.</p></div>", kindle=kindle, reader_id=reader_id))
            return

        if path == "/archive":
            self._send_html(_render_archive_page(kindle=kindle, reader_id=reader_id))
            return

        if path == "/feedback":
            self._send_html(_render_feedback_page(kindle=kindle, saved_msg=saved_msg, reader_id=reader_id))
            return

        # Page 1: /edition/YYYY-MM-DD
        m_ed = re.match(r"^/edition/(\d{4}-\d{2}-\d{2})$", path)
        if m_ed:
            ed = self._load_edition(m_ed.group(1), reader_id)
            if ed:
                self._send_html(_render_page1_front(ed, kindle=kindle, reader_id=reader_id))
            else:
                self._send_html(_page_shell("Not Found", "<div class='box'><h2>Legacy/missing edition.</h2></div>", kindle=kindle, reader_id=reader_id), status=404)
            return

        # Page 2: /hub or /edition/YYYY-MM-DD/hub
        m_hub = re.match(r"^(?:/edition/(\d{4}-\d{2}-\d{2}))?/hub$", path)
        if m_hub:
            d = m_hub.group(1) or self._latest_date()
            ed = self._load_edition(d, reader_id)
            if ed:
                self._send_html(_render_page2_hub(ed, page_num=page_num, kindle=kindle, reader_id=reader_id))
            else:
                self._send_html(_page_shell("Not Found", "<div class='box'><h2>Edition not found.</h2></div>", kindle=kindle, reader_id=reader_id), status=404)
            return

        # Page 4: /edition/YYYY-MM-DD/section/<slug>/stories
        m_stories = re.match(r"^(?:/edition/(\d{4}-\d{2}-\d{2}))?/section/([a-z0-9_-]+)/stories$", path)
        if m_stories:
            d = m_stories.group(1) or self._latest_date()
            ed = self._load_edition(d, reader_id)
            if ed:
                self._send_html(_render_page4_stories_grid(ed, m_stories.group(2), page_num=page_num, kindle=kindle, reader_id=reader_id))
            else:
                self._send_html(_page_shell("Not Found", "<div class='box'><h2>Edition not found.</h2></div>", kindle=kindle, reader_id=reader_id), status=404)
            return

        # Page 3: /edition/YYYY-MM-DD/section/<slug>
        m_sec = re.match(r"^(?:/edition/(\d{4}-\d{2}-\d{2}))?/section/([a-z0-9_-]+)$", path)
        if m_sec:
            d = m_sec.group(1) or self._latest_date()
            ed = self._load_edition(d, reader_id)
            if ed:
                self._send_html(_render_page3_section_editorial(ed, m_sec.group(2), kindle=kindle, reader_id=reader_id))
            else:
                self._send_html(_page_shell("Not Found", "<div class='box'><h2>Edition not found.</h2></div>", kindle=kindle, reader_id=reader_id), status=404)
            return

        # Page 5: /edition/YYYY-MM-DD/article/<slug>/<idx>
        m_art = re.match(r"^(?:/edition/(\d{4}-\d{2}-\d{2}))?/article/([a-z0-9_-]+)/(\d+)$", path)
        if m_art:
            d = m_art.group(1) or self._latest_date()
            ed = self._load_edition(d, reader_id)
            if ed:
                self._send_html(_render_page5_article(ed, m_art.group(2), int(m_art.group(3)), kindle=kindle, saved_msg=saved_msg, reader_id=reader_id))
            else:
                self._send_html(_page_shell("Not Found", "<div class='box'><h2>Edition not found.</h2></div>", kindle=kindle, reader_id=reader_id), status=404)
            return

        # Clean Reader View
        m_rdr = re.match(r"^(?:/edition/(\d{4}-\d{2}-\d{2}))?/reader/([a-z0-9_-]+)/(\d+)$", path)
        if m_rdr:
            d = m_rdr.group(1) or self._latest_date()
            ed = self._load_edition(d, reader_id)
            if ed:
                self._send_html(_render_reader_page(ed, m_rdr.group(2), int(m_rdr.group(3)), kindle=kindle, reader_id=reader_id))
            else:
                self._send_html(_page_shell("Not Found", "<div class='box'><h2>Edition not found.</h2></div>", kindle=kindle, reader_id=reader_id), status=404)
            return

        # Audio stream: /audio/<reader>/<latest|YYYY-MM-DD>
        m_raudio = re.match(r"^/audio/([a-z0-9_-]+)/(latest|\d{4}-\d{2}-\d{2})$", path)
        if m_raudio:
            r_id = m_raudio.group(1).lower()
            target = self._latest_date() if m_raudio.group(2) == "latest" else m_raudio.group(2)
            resolved = _resolve_audio_file(target, None if r_id == "master" else r_id) if target else None
            if not resolved:
                self._send_html("Audio briefing not found", status=404)
                return
            self._send_audio_stream(resolved[0], resolved[1])
            return

        # Audio stream (master): /audio/<latest|YYYY-MM-DD>
        m_audio = re.match(r"^/audio/(latest|\d{4}-\d{2}-\d{2})$", path)
        if m_audio:
            target = self._latest_date() if m_audio.group(1) == "latest" else m_audio.group(1)
            resolved = _resolve_audio_file(target, reader_id) if target else None
            if not resolved:
                self._send_html("Audio briefing not found", status=404)
                return
            self._send_audio_stream(resolved[0], resolved[1])
            return

        # Private LAN Podcast RSS 2.0: /podcast/<reader|master|latest>.xml
        m_pod = re.match(r"^/podcast/([a-z0-9_-]+)\.xml$", path)
        if m_pod:
            raw_host = (self.headers.get("Host") or "").strip()
            host_hdr = re.sub(r"[^a-zA-Z0-9.:-]", "", raw_host) or f"{get_lan_ip()}:8091"
            xml_body = build_podcast_rss_xml(m_pod.group(1), host=host_hdr)
            data = xml_body.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/rss+xml; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        # Per-reader MOBI download: /mobi/<reader>/<latest|YYYY-MM-DD>
        m_rmobi = re.match(r"^/mobi/([a-z0-9_-]+)/(latest|\d{4}-\d{2}-\d{2})$", path)
        if m_rmobi:
            r_id = m_rmobi.group(1)
            target = self._latest_date() if m_rmobi.group(2) == "latest" else m_rmobi.group(2)
            if not target:
                self._send_html("No editions found", status=404)
                return
            r_mobi = EDITIONS_DIR / f"morning-gazette-{target}-{r_id}.mobi"
            r_epub = EDITIONS_DIR / f"morning-gazette-{target}-{r_id}.epub"
            if not r_mobi.exists() and r_epub.exists():
                build_mobi_from_epub(r_epub, r_mobi)
            if not r_mobi.exists():
                self._send_html(f"Edition for reader '{r_id}' not found", status=404)
                return
            self._send_file(r_mobi, "application/x-mobipocket-ebook", r_mobi.name)
            return

        # Option A: Direct Custom KF8 .mobi download
        m_mobi = re.match(r"^/mobi/(latest|\d{4}-\d{2}-\d{2})$", path)
        if m_mobi:
            target = self._latest_date() if m_mobi.group(1) == "latest" else m_mobi.group(1)
            if not target:
                self._send_html("No editions found", status=404)
                return
            epub_path = _ensure_epub(target)
            if not epub_path:
                self._send_html("Edition not found", status=404)
                return
            mobi_path = EDITIONS_DIR / f"morning-gazette-{target}.mobi"
            if not mobi_path.exists() or mobi_path.stat().st_mtime < epub_path.stat().st_mtime:
                build_mobi_from_epub(epub_path, mobi_path)
            self._send_file(mobi_path, "application/x-mobipocket-ebook", mobi_path.name)
            return

        m_epub = re.match(r"^/epub/(latest|\d{4}-\d{2}-\d{2})$", path)
        if m_epub:
            target = self._latest_date() if m_epub.group(1) == "latest" else m_epub.group(1)
            epub_path = _ensure_epub(target) if target else None
            if not epub_path:
                self._send_html("Edition not found", status=404)
                return
            self._send_file(epub_path, "application/epub+zip", epub_path.name)
            return

        if path == "/api/feedback":
            data = json.dumps(load_feedback(), indent=2).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        self._send_html(_page_shell("Not Found", "<div class='box'><h2>404 — Not Found</h2></div>", kindle=kindle), status=404)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.rstrip("/") != "/api/feedback":
            self._send_html("Not Found", status=404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except (TypeError, ValueError):
            self._send_html("Bad Request", status=400)
            return
        if length < 0 or length > 65_536:
            self._send_html("Payload Too Large", status=413)
            return
        raw = self.rfile.read(length).decode("utf-8", errors="replace")
        form = urllib.parse.parse_qs(raw)
        add_feedback(
            edition_date=form.get("edition_date", [""])[0][:32],
            rating=form.get("rating", [""])[0][:16],
            topic=form.get("topic", [""])[0][:120],
            note=form.get("note", [""])[0][:2000],
            article_title=form.get("article_title", [""])[0][:240],
        )
        redirect = _safe_local_redirect(form.get("redirect", ["/feedback"])[0], default="/feedback")
        sep = "&" if "?" in redirect else "?"
        self.send_response(303)
        self.send_header("Location", f"{redirect}{sep}saved=Feedback+saved%21")
        self.end_headers()


def run_dashboard(host: str = "0.0.0.0", port: int = 8091) -> None:
    lan_ip = get_lan_ip()
    server = ThreadingHTTPServer((host, port), GazetteHandler)
    print("Morning Gazette 5-Screen Kindle Dashboard running at:")
    print(f"  Local:   http://localhost:{port}")
    print(f"  Network: http://{lan_ip}:{port}")
    print(f"  Kindle:  http://{lan_ip}:{port}/?kindle=1")
    print(f"  MOBI:    http://{lan_ip}:{port}/mobi/latest")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down dashboard.")
    finally:
        server.server_close()
