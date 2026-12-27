"""Option A: Direct Custom KF8 (.mobi) & EPUB 3 builder with exact 5-screen Kindle navigation loop.

Exact Kindle Flow (zero Calibre filler TOC pages):
  Page 1  (p1_front.xhtml):    Masthead + ONLY the intense LLM Editorial Morning Summary
  Page 2  (p2_hub.xhtml):      Weather + Markets + Rectangular Bordered 2x3 Sections Hub (paginates 6/page)
  Page 3  (sec_<slug>.xhtml):  LLM Section Editorial synthesizing the whole section
  Page 4  (sec_<slug>.xhtml):  Rectangular Bordered 2x3 Stories Grid (6/page; scales to 6, 12, 18...)
  Page 5  (sec_<slug>.xhtml):  1-Page LLM Story Brief + Original Link + Full Back/Forward Nav Loop
"""

from __future__ import annotations

import datetime as dt
import html
import html.entities
import re
import shutil
import subprocess
import urllib.parse
import uuid
import zipfile
from pathlib import Path
from typing import Any

from .citations import render_cited_paragraphs

EPUB_CSS = """
body {
    font-family: "Bookerly", Georgia, "Palatino Linotype", serif;
    font-size: 0.96em;
    line-height: 1.38;
    margin: 0;
    padding: 0;
    color: #000000;
}
a {
    color: #000000;
    text-decoration: none;
}
a.ul {
    text-decoration: underline;
}
.page-break {
    page-break-before: always;
}
/* Top & Bottom Navigation Bars */
.nav-bar {
    width: 100%;
    border-collapse: collapse;
    border-bottom: 1.5px solid #000000;
    margin: 0 0 0.45em 0;
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.72em;
    font-weight: bold;
    text-transform: uppercase;
}
.nav-bar td {
    padding: 0.15em 0 0.25em 0;
    vertical-align: middle;
}
.nav-right {
    text-align: right;
}
.foot-bar {
    width: 100%;
    border-collapse: collapse;
    border-top: 1.5px solid #000000;
    margin: 0.6em 0 0 0;
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.74em;
    font-weight: bold;
    text-transform: uppercase;
}
.foot-bar td {
    padding: 0.35em 0 0.1em 0;
    vertical-align: middle;
}
/* Page 1 Masthead */
.masthead {
    border-top: 3px solid #000000;
    border-bottom: 1.5px solid #000000;
    padding: 0.32em 0 0.28em 0;
    margin: 0 0 0.42em 0;
}
.masthead p {
    text-align: center;
    margin: 0;
}
.m-title {
    font-size: 1.45em;
    font-weight: bold;
    letter-spacing: 0.06em;
    line-height: 1.12;
}
.m-date {
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.72em;
    font-weight: bold;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding-top: 0.18em;
}
/* Editorial Typography (Page 1, Page 3, Page 5) */
.kicker {
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.72em;
    font-weight: bold;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #333333;
    margin: 0 0 0.15em 0;
    text-align: left;
}
.headline {
    font-size: 1.24em;
    font-weight: bold;
    line-height: 1.18;
    margin: 0 0 0.28em 0;
    text-align: left;
}
.byline {
    font-style: italic;
    font-size: 0.82em;
    color: #333333;
    border-bottom: 1px solid #999999;
    padding-bottom: 0.25em;
    margin: 0 0 0.45em 0;
    text-align: left;
}
p.body-p {
    margin: 0 0 0.45em 0;
    text-indent: 0;
    text-align: justify;
    line-height: 1.36;
}
/* Inline Citations & Sources Cited Block */
a.cite-ref {
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.78em;
    font-weight: bold;
    text-decoration: underline;
    color: #000000;
}
.sources-cited {
    margin: 0.55em 0 0.35em 0;
    padding-top: 0.35em;
    border-top: 1px solid #000000;
}
p.cite-heading {
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.72em;
    font-weight: bold;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin: 0 0 0.25em 0;
    text-align: left;
}
p.cite-item {
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.75em;
    line-height: 1.3;
    margin: 0 0 0.22em 0;
    text-align: left;
}
.cite-src {
    color: #444444;
}
a.cite-orig {
    font-weight: bold;
    text-decoration: underline;
}
/* Page 2 Weather & Markets Compact Strip */
.info-strip {
    border: 1px solid #000000;
    padding: 0.3em 0.45em;
    margin: 0 0 0.45em 0;
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.73em;
    line-height: 1.35;
}
.info-strip p {
    margin: 0.1em 0;
    text-align: left;
}
/* Crisp Rectangular Bordered 2x3 Grids (Page 2 Hub & Page 4 Stories) */
table.grid2x3 {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    margin: 0;
}
td.box-cell {
    width: 50%;
    vertical-align: top;
    border: 1.5px solid #000000;
    padding: 0.48em 0.5em;
    height: 10.5em;
}
.box-kicker {
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.69em;
    font-weight: bold;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    margin: 0 0 0.2em 0;
    text-align: left;
    color: #222222;
}
.box-head {
    font-size: 0.92em;
    font-weight: bold;
    line-height: 1.18;
    margin: 0 0 0.28em 0;
    text-align: left;
}
.box-hook {
    font-size: 0.8em;
    line-height: 1.28;
    margin: 0 0 0.28em 0;
    text-align: left;
    color: #111111;
}
.box-cta {
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.68em;
    font-weight: bold;
    text-transform: uppercase;
    margin: 0;
    text-align: right;
}
.orig-line {
    font-family: Helvetica, Arial, sans-serif;
    font-size: 0.78em;
    margin: 0.5em 0 0.2em 0;
    text-align: left;
}
blockquote {
    border-left: 2.5px solid #000000;
    margin: 0.45em 0.3em;
    padding-left: 0.6em;
    font-style: italic;
}
""".strip()


_XML_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")
_XML_BUILTIN_ENTITIES = {"amp", "lt", "gt", "quot", "apos"}
_NAMED_ENTITY_RE = re.compile(r"&([A-Za-z][A-Za-z0-9]+);")


def _esc(val: Any) -> str:
    cleaned = _XML_CTRL_RE.sub("", str(val or ""))
    return html.escape(cleaned, quote=True)


def _html_named_entities_to_numeric(text: str) -> str:
    """Convert HTML4/5 named entities (e.g. &nbsp;, &mdash;) into strict-XML numeric references."""
    def _repl(match: re.Match[str]) -> str:
        name = match.group(1)
        if name in _XML_BUILTIN_ENTITIES:
            return match.group(0)
        cp = html.entities.name2codepoint.get(name)
        if cp is not None:
            return f"&#{cp};"
        return f"&amp;{name};"

    return _NAMED_ENTITY_RE.sub(_repl, _XML_CTRL_RE.sub("", text))


def _safe_http_url(raw: Any) -> str:
    u = str(raw or "").strip()
    if not u:
        return ""
    parsed = urllib.parse.urlparse(u)
    if parsed.scheme in ("http", "https") and parsed.netloc:
        return u
    return ""


def _wrap_xhtml(title: str, body_inner: str) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE html>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">\n'
        "<head>\n"
        '  <meta charset="utf-8" />\n'
        f"  <title>{_esc(title)}</title>\n"
        '  <link rel="stylesheet" type="text/css" href="style.css" />\n'
        "</head>\n"
        "<body>\n"
        f"{body_inner}\n"
        "</body>\n"
        "</html>\n"
    )


def _nav_bar(left_html: str, right_html: str, is_footer: bool = False) -> str:
    cls = "foot-bar" if is_footer else "nav-bar"
    return (
        f'<table class="{cls}"><tr>'
        f"<td>{left_html}</td>"
        f'<td class="nav-right">{right_html}</td>'
        "</tr></table>"
    )


def _render_page1_front(edition: dict[str, Any]) -> str:
    """PAGE 1: Masthead + ONLY the intense LLM Editorial Morning Summary."""
    brief = edition.get("editors_brief") or {}
    paras = brief.get("paragraphs") or ([brief.get("body", "")] if brief.get("body") else [])
    para_html, sources_html = render_cited_paragraphs(
        paras, edition, mode="epub", current_slug=None
    )

    persona_card = edition.get("persona_context_card")
    persona_card_html = ""
    if isinstance(persona_card, dict):
        p_lines = []
        if persona_card.get("title"):
            p_lines.append(f"<p><strong>Persona:</strong> {_esc(persona_card['title'])}</p>")
        if persona_card.get("context_tier"):
            p_lines.append(
                f"<p><strong>Minimum Context Landing:</strong> {_esc(persona_card['context_tier'])}</p>"
            )
        if persona_card.get("supplied"):
            p_lines.append(f"<p><strong>Supplied Threads:</strong> {_esc(persona_card['supplied'])}</p>")
        if persona_card.get("missing"):
            p_lines.append(f"<p><strong>Missing Threads:</strong> {_esc(persona_card['missing'])}</p>")
        if persona_card.get("mix"):
            p_lines.append(f"<p><strong>Research / Industry Mix:</strong> {_esc(persona_card['mix'])}</p>")
        if p_lines:
            persona_card_html = f'<div class="info-strip">{"".join(p_lines)}</div>'

    body = f"""
<div id="front">
  <div class="masthead">
    <p class="m-title">{_esc(edition.get('title', 'THE MORNING GAZETTE'))}</p>
    <p class="m-date">{_esc(edition.get('date_display', edition.get('date', '')))} &#183; {_esc(edition.get('edition_label', 'Morning Edition'))}</p>
  </div>
  {persona_card_html}
  <p class="kicker">Editorial Morning Summary</p>
  <p class="headline">{_esc(brief.get('headline', 'Today at a Glance'))}</p>
  {para_html}
  {sources_html}
  {_nav_bar('<span>Page 1 &#183; Editorial Brief</span>', '<a class="ul" href="p2_hub.xhtml">Sections Hub &#8594;</a>', is_footer=True)}
</div>
"""
    return _wrap_xhtml(f"{edition.get('title')} — Editorial Brief", body)


def _render_page2_hub(edition: dict[str, Any]) -> str:
    """PAGE 2: Weather + Markets Strip + Rectangular Bordered 2x3 Sections Grid (scales to 6, 12, 18...)."""
    sections = edition.get("sections") or []
    w = edition.get("weather")
    sw = edition.get("secondary_weather")
    w_bits = []
    if w:
        w_bits.append(
            f"<strong>{_esc(w.get('location'))}:</strong> {_esc(w.get('current_temp'))}{_esc(w.get('unit_symbol', '°'))} "
            f"{_esc(w.get('condition'))} ({_esc(w.get('high'))}&#176;/{_esc(w.get('low'))}&#176;)"
        )
    if sw:
        w_bits.append(
            f"<strong>{_esc(sw.get('location'))}:</strong> {_esc(sw.get('current_temp'))}{_esc(sw.get('unit_symbol', '°'))} "
            f"{_esc(sw.get('condition'))} ({_esc(sw.get('high'))}&#176;/{_esc(sw.get('low'))}&#176;)"
        )
    quotes = edition.get("stock_quotes") or []
    m_bits = " &#183; ".join(
        f"<strong>{_esc(q.get('symbol'))}</strong> {_esc(q.get('price'))} ({_esc(q.get('change_pct'))})"
        for q in quotes[:6]
    )

    info_lines = []
    if w_bits:
        info_lines.append(f"<p><strong>Weather:</strong> {' &#8226; '.join(w_bits)}</p>")
    if m_bits:
        info_lines.append(f"<p><strong>Markets:</strong> {m_bits}</p>")
    info_strip = f'<div class="info-strip">{"".join(info_lines)}</div>' if info_lines else ""

    # Paginate sections in clean 2x3 (6-box) grids so 6, 12, 18 sections all look great!
    chunks = [sections[i : i + 6] for i in range(0, len(sections), 6)] or [[]]
    pages_html: list[str] = []

    for page_idx, chunk in enumerate(chunks, 1):
        cls_attr = ' class="page-break"' if page_idx > 1 else ""
        page_label = f"Sections Hub ({page_idx}/{len(chunks)})" if len(chunks) > 1 else "Sections Hub"
        top_nav = _nav_bar(
            '<a class="ul" href="p1_front.xhtml">&#8592; Editorial Brief</a>',
            f"<span>{page_label}</span>",
        )

        rows_html: list[str] = []
        for r in range(0, len(chunk), 2):
            pair = chunk[r : r + 2]
            tds: list[str] = []
            for offset, sec in enumerate(pair):
                sec_num = (page_idx - 1) * 6 + r + offset + 1
                href = f"sec_{sec['slug']}.xhtml"
                count = len(sec.get("articles") or [])
                badge = f"{sec_num}. {count} STORIES" if sec.get("kind") == "news" else f"{sec_num}. LEISURE"
                teaser = sec.get("hub_teaser") or sec.get("subtitle") or ""
                tds.append(
                    '<td class="box-cell" style="border:1.5px solid #000000; padding:6px;">'
                    f'<p class="box-kicker">{_esc(badge)}</p>'
                    f'<p class="box-head"><a href="{_esc(href)}">{_esc(sec["title"])}</a></p>'
                    f'<p class="box-hook"><a href="{_esc(href)}">{_esc(teaser)}</a></p>'
                    f'<p class="box-cta"><a class="ul" href="{_esc(href)}">Open &#8594;</a></p>'
                    "</td>"
                )
            if len(tds) == 1:
                tds.append('<td class="box-cell" style="border:1.5px solid #000000; padding:6px;">&#160;</td>')
            rows_html.append(f"<tr>{''.join(tds)}</tr>")

        if not rows_html:
            rows_html.append('<tr><td class="box-cell" colspan="2">No sections available.</td></tr>')

        next_hub = (
            f'<a class="ul" href="#hub-{page_idx + 1}">Next Sections &#8594;</a>'
            if page_idx < len(chunks)
            else f'<a class="ul" href="sec_{sections[0]["slug"]}.xhtml">Start Section 1 &#8594;</a>' if sections else ""
        )
        foot_nav = _nav_bar(
            '<a class="ul" href="p1_front.xhtml">&#8592; Front Brief</a>',
            next_hub,
            is_footer=True,
        )

        pages_html.append(
            f'<div{cls_attr} id="hub-{page_idx}">\n'
            f"  {top_nav}\n"
            f"  {info_strip if page_idx == 1 else ''}\n"
            f'  <table class="grid2x3" style="width:100%; border-collapse:collapse;"><tbody>{"".join(rows_html)}</tbody></table>\n'
            f"  {foot_nav}\n"
            "</div>"
        )

    return _wrap_xhtml("Sections Hub — The Morning Gazette", "\n".join(pages_html))


def _render_news_section(
    edition: dict[str, Any],
    sec: dict[str, Any],
    next_sec: dict[str, Any] | None,
) -> str:
    """PAGE 3 (LLM Section Editorial) -> PAGE 4 (Boxed 2x3 Stories Grid, 6/page) -> PAGE 5 (1-Page Story Briefs)."""
    articles = sec.get("articles") or []
    parts: list[str] = []

    # --- PAGE 3: LLM SECTION EDITORIAL ---
    ed_headline = sec.get("editorial_headline") or f"Today in {sec['title']}"
    ed_paras = sec.get("editorial_paragraphs") or ([sec.get("digest", "")] if sec.get("digest") else [])
    ed_para_html, ed_sources_html = render_cited_paragraphs(
        ed_paras, edition, mode="epub", current_slug=sec["slug"]
    )

    p3_top = _nav_bar(
        '<a class="ul" href="p1_front.xhtml">&#8592; Front</a> &#183; <a class="ul" href="p2_hub.xhtml">Sections</a>',
        f"<span>{_esc(sec['title'])}</span>",
    )
    p3_foot = _nav_bar(
        '<a class="ul" href="p2_hub.xhtml">&#8592; All Sections</a>',
        f'<a class="ul" href="#grid-1">Browse {len(articles)} Stories Grid &#8594;</a>',
        is_footer=True,
    )
    parts.append(
        f'<div id="sec-brief">\n'
        f"  {p3_top}\n"
        f'  <p class="kicker">Section Editorial &#183; {_esc(sec["title"])}</p>\n'
        f'  <p class="headline">{_esc(ed_headline)}</p>\n'
        f'  <p class="byline">{_esc(sec.get("subtitle", ""))}</p>\n'
        f"  {ed_para_html}\n"
        f"  {ed_sources_html}\n"
        f"  {p3_foot}\n"
        "</div>"
    )

    # --- PAGE 4: BOXED 2x3 STORIES GRID (6 per page; supports 6, 12, 18...) ---
    story_chunks = [articles[i : i + 6] for i in range(0, len(articles), 6)] or [[]]
    for g_idx, chunk in enumerate(story_chunks, 1):
        start_num = (g_idx - 1) * 6 + 1
        end_num = start_num + len(chunk) - 1
        range_lbl = (
            f"{_esc(sec['title'])} ({start_num}&#8211;{end_num} of {len(articles)})"
            if chunk
            else f"{_esc(sec['title'])} (0 of 0)"
        )
        p4_top = _nav_bar(
            '<a class="ul" href="p1_front.xhtml">&#8592; Front</a> &#183; <a class="ul" href="#sec-brief">Section Brief</a> &#183; <a class="ul" href="p2_hub.xhtml">Sections</a>',
            f"<span>{range_lbl}</span>",
        )

        rows_html: list[str] = []
        for r in range(0, len(chunk), 2):
            pair = chunk[r : r + 2]
            tds: list[str] = []
            for art in pair:
                href = f"#art-{art['index']}"
                b_head = art.get("box_headline") or art["title"]
                b_hook = art.get("short_hook") or ""
                src = art.get("source") or "News"
                ctype = art.get("content_type") or "article"
                is_ob = bool(art.get("is_outside_bubble"))
                ob_tag = " &#183; OUTSIDE YOUR BUBBLE" if is_ob else ""
                if ctype == "podcast_brief":
                    kicker_txt = f'#{art["index"]} &#183; PODCAST BRIEF{ob_tag} &#183; {_esc(src)}'
                    cta_txt = "Brief &#8594;"
                elif ctype == "paper":
                    kicker_txt = f'#{art["index"]} &#183; PAPER{ob_tag} &#183; {_esc(src)}'
                    cta_txt = "Paper &#8594;"
                elif art.get("is_wire_only"):
                    kicker_txt = f'#{art["index"]} &#183; WIRE{ob_tag} &#183; {_esc(src)}'
                    cta_txt = "Wire &#8594;"
                else:
                    kicker_txt = f'#{art["index"]}{ob_tag} &#183; {_esc(src)}'
                    cta_txt = "Read &#8594;"
                tds.append(
                    '<td class="box-cell" style="border:1.5px solid #000000; padding:6px;">'
                    f'<p class="box-kicker">{kicker_txt}</p>'
                    f'<p class="box-head"><a href="{href}">{_esc(b_head)}</a></p>'
                    f'<p class="box-hook"><a href="{href}">{_esc(b_hook)}</a></p>'
                    f'<p class="box-cta"><a class="ul" href="{href}">{cta_txt}</a></p>'
                    "</td>"
                )
            if len(tds) == 1:
                tds.append('<td class="box-cell" style="border:1.5px solid #000000; padding:6px;">&#160;</td>')
            rows_html.append(f"<tr>{''.join(tds)}</tr>")

        if not rows_html:
            rows_html.append('<tr><td class="box-cell" colspan="2">No stories in this section today.</td></tr>')

        right_foot = (
            f'<a class="ul" href="#grid-{g_idx + 1}">Stories {end_num + 1}&#8211;{min(len(articles), end_num + 6)} &#8594;</a>'
            if g_idx < len(story_chunks)
            else (f'<a class="ul" href="sec_{next_sec["slug"]}.xhtml">Next: {_esc(next_sec["title"])} &#8594;</a>' if next_sec else '<a class="ul" href="p2_hub.xhtml">Back to Sections &#8594;</a>')
        )
        p4_foot = _nav_bar(
            '<a class="ul" href="#sec-brief">&#8592; Section Brief</a> &#183; <a class="ul" href="p2_hub.xhtml">Sections</a>',
            right_foot,
            is_footer=True,
        )
        parts.append(
            f'<div class="page-break" id="grid-{g_idx}">\n'
            f"  {p4_top}\n"
            f'  <table class="grid2x3" style="width:100%; border-collapse:collapse;"><tbody>{"".join(rows_html)}</tbody></table>\n'
            f"  {p4_foot}\n"
            "</div>"
        )

    # --- PAGE 5: 1-PAGE LLM STORY BRIEFS (1 full page per story) ---
    for art in articles:
        idx = int(art["index"])
        grid_page = ((idx - 1) // 6) + 1
        src = art.get("source") or "News"
        url = _safe_http_url(art.get("resolved_url") or art.get("url") or "")
        ctype = art.get("content_type") or "article"
        pb = art.get("podcast_brief") if ctype == "podcast_brief" else None
        is_wire = bool(art.get("is_wire_only"))
        is_ob = bool(art.get("is_outside_bubble"))
        ob_kicker = " &#183; OUTSIDE YOUR BUBBLE" if is_ob else ""
        why_selected = (art.get("why_selected") or "").strip()
        why_html = (
            f'  <p class="orig-line"><strong>Why Selected:</strong> {_esc(why_selected)}</p>\n'
            if why_selected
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
            kicker_line = f'{_esc(sec["title"])} &#183; PODCAST BRIEF{ob_kicker}'
            byline_line = f'{_esc(pb.get("podcast_name") or src)} &#183; {_esc(tr_lbl)}'
            tk_items = "\n".join(
                f'<p class="body-p"><strong>{i}.</strong> {_esc(t)}</p>'
                for i, t in enumerate((pb.get("takeaways") or []), 1)
                if t
            )
            q_html = (
                f'<blockquote><p>&#8220;{_esc(pb.get("verbatim_quote"))}&#8221;</p></blockquote>'
                if pb.get("verbatim_quote")
                else ""
            )
            j_url = _safe_http_url(pb.get("jump_url") or url)
            j_ts = pb.get("jump_timestamp") or "00:00"
            j_topic = pb.get("jump_topic") or "Key segment"
            j_html = (
                f'<p class="orig-line"><strong>Jump to Timestamp:</strong> '
                f'<a class="ul" href="{_esc(j_url)}">&#9654; {_esc(j_ts)} &#8212; {_esc(j_topic)} &#8594;</a></p>'
                if j_url
                else ""
            )
            para_html = (
                f'<p class="body-p"><strong>Guest &amp; Credibility:</strong> {_esc(pb.get("guest", ""))}'
                + (f' &#8212; <em>{_esc(pb.get("credibility", ""))}</em>' if pb.get("credibility") else "")
                + "</p>\n"
                + '<p class="kicker" style="margin-top:0.4em;">3 Frontier Takeaways</p>\n'
                + tk_items
                + "\n"
                + q_html
                + "\n"
                + j_html
            )
        elif is_wire:
            kicker_line = f'{_esc(sec["title"])} &#183; WIRE{ob_kicker} &#183; {_esc(src)}'
            byline_line = f'{_esc(src)} &#183; Paywalled Wire Pointer'
            para_html = "\n".join(f'<p class="body-p">{_esc(p)}</p>' for p in paras if p)
        else:
            badge_str = " &#183; PAPER" if ctype == "paper" else ""
            kicker_line = f'{_esc(sec["title"])}{badge_str}{ob_kicker} &#183; {_esc(src)}'
            byline_line = f'{_esc(src)} &#183; {wc} words (~1 min read)'
            para_html = "\n".join(f'<p class="body-p">{_esc(p)}</p>' for p in paras if p)

        p5_top = _nav_bar(
            f'<a class="ul" href="#grid-{grid_page}">&#8592; 2&#215;3 Stories</a> &#183; <a class="ul" href="#sec-brief">Section</a> &#183; <a class="ul" href="p1_front.xhtml">Front</a>',
            f"<span>Story {idx} of {len(articles)}</span>",
        )
        orig_html = (
            f'<p class="orig-line"><strong>Original:</strong> <a class="ul" href="{_esc(url)}">{"Open episode at" if isinstance(pb, dict) else "Read full article at"} {_esc(src)} &#8594;</a></p>'
            if url
            else ""
        )
        corrob = art.get("corroborating_sources") or []
        corrob_html = ""
        if corrob:
            c_parts = []
            for c in corrob:
                c_src = c.get("source") or "Source"
                c_url = _safe_http_url(c.get("url") or "")
                if c_url:
                    c_parts.append(f'<a class="ul" href="{_esc(c_url)}">{_esc(c_src)}</a>')
                else:
                    c_parts.append(_esc(c_src))
            corrob_html = f'<p class="orig-line"><strong>Also Covered By:</strong> {" &#183; ".join(c_parts)}</p>'
        next_story_link = (
            f'<a class="ul" href="#art-{idx + 1}">Story #{idx + 1} &#8594;</a>'
            if idx < len(articles)
            else (f'<a class="ul" href="sec_{next_sec["slug"]}.xhtml">Next Section &#8594;</a>' if next_sec else '<a class="ul" href="p2_hub.xhtml">Sections Hub &#8594;</a>')
        )
        p5_foot = _nav_bar(
            f'<a class="ul" href="#grid-{grid_page}">&#8592; Stories</a> &#183; <a class="ul" href="p2_hub.xhtml">Sections</a> &#183; <a class="ul" href="p1_front.xhtml">Front</a>',
            next_story_link,
            is_footer=True,
        )
        parts.append(
            f'<div class="page-break" id="art-{idx}">\n'
            f"  {p5_top}\n"
            f'  <p class="kicker">{kicker_line}</p>\n'
            f'  <p class="headline">{_esc(art["title"])}</p>\n'
            f'  <p class="byline">{byline_line}</p>\n'
            f"{why_html}"
            f"  {para_html}\n"
            f"  {orig_html}\n"
            f"  {corrob_html}\n"
            f"  {p5_foot}\n"
            "</div>"
        )

    return _wrap_xhtml(sec["title"], "\n".join(parts))


def _render_leisure_section(sec: dict[str, Any]) -> str:
    leisure = sec.get("leisure") or {}
    parts: list[str] = []

    top_nav = _nav_bar(
        '<a class="ul" href="p1_front.xhtml">&#8592; Front</a> &#183; <a class="ul" href="p2_hub.xhtml">Sections</a>',
        f"<span>{_esc(sec['title'])}</span>",
    )
    foot_nav = _nav_bar(
        '<a class="ul" href="p2_hub.xhtml">&#8592; Sections Hub</a>',
        '<a class="ul" href="p1_front.xhtml">Front Editorial &#8594;</a>',
        is_footer=True,
    )

    story = leisure.get("story")
    if story:
        s_paras = "\n".join(f'<p class="body-p">{_esc(p)}</p>' for p in story.get("paragraphs") or [])
        parts.append(
            f'<div id="leisure-story">\n'
            f"  {top_nav}\n"
            f'  <p class="kicker">Morning Leisure &#183; Short Fiction</p>\n'
            f'  <p class="headline">{_esc(story.get("title", "Morning Story"))}</p>\n'
            f'  <p class="byline">{_esc(story.get("byline", ""))}</p>\n'
            f"  {s_paras}\n"
            f'  {_nav_bar("<a class=\"ul\" href=\"p2_hub.xhtml\">&#8592; Sections</a>", "<a class=\"ul\" href=\"#leisure-almanac\">Almanac &amp; Puzzles &#8594;</a>", is_footer=True)}\n'
            "</div>"
        )

    alm: list[str] = [
        '<div class="page-break" id="leisure-almanac">',
        top_nav,
        '<p class="kicker">Morning Leisure &#183; Almanac &amp; Laughs</p>',
    ]
    quote = leisure.get("quote")
    if quote and quote.get("text"):
        alm.append(
            f'<blockquote><p>&#8220;{_esc(quote["text"])}&#8221; &#8212; <strong>{_esc(quote.get("author", ""))}</strong></p></blockquote>'
        )
    word = leisure.get("word")
    if word and word.get("word"):
        alm.append(
            f'<p class="body-p"><strong>Word of the Day &#8212; {_esc(word["word"])}</strong> '
            f'<em>({_esc(word.get("part_of_speech", ""))}, {_esc(word.get("pronunciation", ""))})</em>: '
            f'{_esc(word.get("definition", ""))} '
            + (f'<em>&#8220;{_esc(word["example"])}&#8221;</em>' if word.get("example") else "")
            + "</p>"
        )
    history = leisure.get("history") or []
    if history:
        alm.append('<p class="kicker" style="margin-top:0.5em;">On This Day</p>')
        for h in history:
            alm.append(f'<p class="body-p"><strong>{_esc(h.get("year"))}:</strong> {_esc(h.get("text"))}</p>')
    jokes = leisure.get("jokes") or []
    if jokes:
        alm.append('<p class="kicker" style="margin-top:0.5em;">Morning Laughs</p>')
        for j in jokes:
            if isinstance(j, dict):
                alm.append(f'<p class="body-p"><strong>{_esc(j.get("setup", ""))}</strong> {_esc(j.get("punchline", ""))}</p>')
            else:
                alm.append(f'<p class="body-p">{_esc(j)}</p>')
    bt = leisure.get("brainteaser")
    if bt and bt.get("question"):
        alm.append('<p class="kicker" style="margin-top:0.5em;">Daily Brainteaser</p>')
        alm.append(
            f'<p class="body-p"><strong>Q:</strong> {_esc(bt["question"])}<br />'
            f'<em><strong>Answer:</strong> {_esc(bt.get("answer", ""))}</em></p>'
        )
    alm.append(foot_nav)
    alm.append("</div>")
    parts.append("\n".join(alm))

    return _wrap_xhtml(sec["title"], "\n".join(parts))


def build_epub_from_edition(edition: dict[str, Any], output_path: Path) -> Path:
    """Build exact 5-screen EPUB 3 + NCX TOC directly from the Edition JSON."""
    output_path = Path(output_path)
    date_str = edition.get("date") or dt.date.today().isoformat()
    reader_id = str(edition.get("reader_id") or "").strip().lower()
    reader_name = str(edition.get("reader_name") or "").strip()
    base_title = edition.get("title", "The Morning Gazette")
    doc_title = f"{base_title} — {reader_name} ({date_str})" if (reader_id and reader_name) else f"{base_title} ({date_str})"
    id_seed = f"morning-gazette-v4:{date_str}:{reader_id}" if reader_id else f"morning-gazette-v4:{date_str}"
    book_id = f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, id_seed)}"
    modified = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    sections = edition.get("sections") or []
    chapters: list[tuple[str, str, str, str, list[tuple[str, str]]]] = [
        ("p1_front", "p1_front.xhtml", "1. Editorial Morning Summary", _render_page1_front(edition), []),
        ("p2_hub", "p2_hub.xhtml", "2. Sections Hub (Weather & Markets)", _render_page2_hub(edition), []),
    ]

    for i, sec in enumerate(sections):
        cid = f"sec_{sec['slug']}"
        fname = f"{cid}.xhtml"
        next_sec = sections[i + 1] if i + 1 < len(sections) else None
        if sec.get("kind") == "news":
            xhtml = _render_news_section(edition, sec, next_sec)
            sub_links = [(f"{fname}#grid-1", f"2x3 Stories Grid ({len(sec.get('articles') or [])})")]
            sub_links.extend((f"{fname}#art-{a['index']}", f"#{a['index']}: {a['title']}") for a in sec.get("articles") or [])
        else:
            xhtml = _render_leisure_section(sec)
            sub_links = []
        chapters.append((cid, fname, sec["title"], xhtml, sub_links))

    manifest_items = [
        '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
        '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />',
        '    <item id="css" href="style.css" media-type="text/css" />',
    ]
    spine_items = []
    nav_li = []
    ncx_points = []
    play_order = 1

    for cid, fname, title, _, sub_links in chapters:
        manifest_items.append(f'    <item id="{cid}" href="{fname}" media-type="application/xhtml+xml" />')
        spine_items.append(f'    <itemref idref="{cid}" />')
        if sub_links:
            sub_nav = "".join(f'<li><a href="{_esc(h)}">{_esc(t)}</a></li>' for h, t in sub_links)
            nav_li.append(f'      <li><a href="{_esc(fname)}">{_esc(title)}</a><ol>{sub_nav}</ol></li>')
        else:
            nav_li.append(f'      <li><a href="{_esc(fname)}">{_esc(title)}</a></li>')

        parent_order = play_order
        play_order += 1
        sub_ncx = []
        for idx_sub, (h, t) in enumerate(sub_links, 1):
            sub_ncx.append(
                f'      <navPoint id="{cid}-s{idx_sub}" playOrder="{play_order}">'
                f'<navLabel><text>{_esc(t)}</text></navLabel><content src="{_esc(h)}" /></navPoint>'
            )
            play_order += 1
        ncx_points.append(
            f'    <navPoint id="np-{cid}" playOrder="{parent_order}">\n'
            f'      <navLabel><text>{_esc(title)}</text></navLabel>\n'
            f'      <content src="{_esc(fname)}" />\n'
            + ("\n".join(sub_ncx) + "\n" if sub_ncx else "")
            + "    </navPoint>"
        )

    container_xml = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" /></rootfiles>
</container>
"""
    content_opf = f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">{book_id}</dc:identifier>
    <dc:title>{_esc(doc_title)}</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>The Morning Gazette</dc:creator>
    <dc:date>{_esc(date_str)}</dc:date>
    <meta property="dcterms:modified">{modified}</meta>
  </metadata>
  <manifest>
{chr(10).join(manifest_items)}
  </manifest>
  <spine toc="ncx">
{chr(10).join(spine_items)}
  </spine>
</package>
"""
    nav_xhtml = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head><meta charset="utf-8" /><title>Table of Contents</title></head>
<body><nav epub:type="toc" id="toc"><h1>Contents</h1><ol>
{chr(10).join(nav_li)}
</ol></nav></body>
</html>
"""
    toc_ncx = f"""<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="{book_id}" />
    <meta name="dtb:depth" content="2" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>{_esc(doc_title)}</text></docTitle>
  <navMap>
{chr(10).join(ncx_points)}
  </navMap>
</ncx>
"""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr("META-INF/container.xml", container_xml, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/content.opf", content_opf, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/nav.xhtml", nav_xhtml, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/toc.ncx", toc_ncx, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/style.css", EPUB_CSS, compress_type=zipfile.ZIP_DEFLATED)
        for _, fname, _, xhtml, _ in chapters:
            zf.writestr(f"OEBPS/{fname}", xhtml, compress_type=zipfile.ZIP_DEFLATED)

    return output_path


def extract_body_html(raw_html: str) -> str:
    match = re.search(r"<body[^>]*>(.*?)</body>", raw_html, flags=re.IGNORECASE | re.DOTALL)
    body = match.group(1) if match else raw_html
    body = re.sub(r"<script[^>]*>.*?</script>", "", body, flags=re.IGNORECASE | re.DOTALL)
    body = re.sub(r"<style[^>]*>.*?</style>", "", body, flags=re.IGNORECASE | re.DOTALL)
    body = re.sub(r"\sstyle=\"[^\"]*\"", "", body, flags=re.IGNORECASE)
    return body.strip()


def build_epub_from_html(
    html_path: Path,
    output_path: Path | None = None,
    title: str | None = None,
    edition_date: dt.date | None = None,
) -> Path:
    html_path = Path(html_path)
    if edition_date is None:
        m = re.search(r"(\d{4}-\d{2}-\d{2})", html_path.name)
        edition_date = dt.date.fromisoformat(m.group(1)) if m else dt.date.today()
    output_path = Path(output_path) if output_path else html_path.with_suffix(".epub")
    doc_title = title or f"The Morning Gazette ({edition_date.isoformat()})"
    body_html = extract_body_html(html_path.read_text(encoding="utf-8", errors="replace"))
    cleaned = re.sub(r"<br\s*/?>", "<br />", body_html, flags=re.IGNORECASE)
    cleaned = re.sub(r"<hr\s*/?>", "<hr />", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"<img([^>]*?)(?<!/)>", r"<img\1 />", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"&(?!#?\w+;)", "&amp;", cleaned)
    cleaned = _html_named_entities_to_numeric(cleaned)
    book_id = f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, f'morning-gazette:{edition_date.isoformat()}')}"
    modified = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    container_xml = '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" /></rootfiles></container>'
    content_opf = f'<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">{book_id}</dc:identifier><dc:title>{_esc(doc_title)}</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">{modified}</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" /><item id="css" href="style.css" media-type="text/css" /><item id="ed" href="ed.xhtml" media-type="application/xhtml+xml" /></manifest><spine><itemref idref="ed" /></spine></package>'
    nav_xhtml = f'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en"><head><meta charset="utf-8" /><title>TOC</title></head><body><nav epub:type="toc"><ol><li><a href="ed.xhtml">{_esc(doc_title)}</a></li></ol></nav></body></html>'
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr("META-INF/container.xml", container_xml, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/content.opf", content_opf, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/nav.xhtml", nav_xhtml, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/style.css", EPUB_CSS, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/ed.xhtml", _wrap_xhtml(doc_title, cleaned), compress_type=zipfile.ZIP_DEFLATED)
    return output_path


def find_ebook_convert() -> str | None:
    for candidate in (
        shutil.which("ebook-convert"),
        "/Applications/calibre.app/Contents/MacOS/ebook-convert",
        "/opt/homebrew/bin/ebook-convert",
        "/usr/local/bin/ebook-convert",
    ):
        if candidate and Path(candidate).exists():
            return str(candidate)
    return None


def build_mobi_from_epub(epub_path: Path, output_path: Path | None = None) -> Path:
    """Option A: Direct Custom KF8+MOBI conversion — exact Page 1 start, crisp 2x3 boxes, zero filler pages."""
    ebook_convert = find_ebook_convert()
    if not ebook_convert:
        raise RuntimeError("Calibre `ebook-convert` not found.")
    epub_path = Path(epub_path)
    output_path = Path(output_path) if output_path else epub_path.with_suffix(".mobi")

    res = subprocess.run(
        [
            ebook_convert,
            str(epub_path),
            str(output_path),
            "--output-profile", "kindle_pw3",
            "--mobi-file-type", "both",
            "--no-inline-toc",
            "--chapter", "/",
            "--chapter-mark", "none",
            "--page-breaks-before", "/",
            "--margin-left", "8",
            "--margin-right", "8",
            "--margin-top", "8",
            "--margin-bottom", "8",
            "--disable-font-rescaling",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode != 0 or not output_path.exists():
        raise RuntimeError(f"ebook-convert failed: {res.stderr.strip() or res.stdout.strip()}")
    return output_path
