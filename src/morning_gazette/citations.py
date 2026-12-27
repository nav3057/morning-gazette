"""Inline citation parser and renderer for Morning Gazette editorials (Web + Kindle EPUB/MOBI).

Supports LLM-emitted citation tokens:
  - Page 3 (Section Editorial):  [[1]], [[2]], [[1, 3]]
  - Page 1 (Front Summary):      [[semiconductors:1]], [[tech_ai:2, world_markets:1]]

Resolves tokens deterministically against the current edition's sections/articles,
strips any unresolvable references safely, and renders clickable inline [1] links
plus a compact "Sources Cited" block with both Story Brief and Original URL links.
"""

from __future__ import annotations

import html
import re
import urllib.parse
from typing import Any

# Matches [[...]] containing one or more comma-separated refs like "1" or "semiconductors:2"
_CITE_BLOCK_RE = re.compile(r"\[\[([^\[\]]+)\]\]")
_REF_ITEM_RE = re.compile(r"^(?:([a-z0-9_]+)\s*[:\s]\s*)?(\d+)$", re.IGNORECASE)
_XML_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def _normalize_malformed_citations(text: str, known_slugs: set[str]) -> str:
    """Normalize malformed LLM citation variants (e.g. `science_chem {1}`, `[tech_ai:3]`, `{slug:1}`) into `[[slug:index]]`."""
    if not text or not known_slugs:
        return text
    slug_alt = "|".join(sorted((re.escape(s) for s in known_slugs if s), key=len, reverse=True))
    if not slug_alt:
        return text

    # 0. Flatten nested Gemini bracket bursts like `[[slug:2], [slug:5]]` -> `[[slug:2, slug:5]]`
    def _repl_nested(m: re.Match[str]) -> str:
        refs = re.findall(r"[a-z0-9_]+:\d+", m.group(0), flags=re.IGNORECASE)
        return "[[" + ", ".join(refs) + "]]" if refs else m.group(0)

    text = re.sub(
        r"\[\[\s*[a-z0-9_]+:\d+(?:\s*,\s*[a-z0-9_]+:\d+)*\s*\](?:\s*,\s*\[\s*[a-z0-9_]+:\d+(?:\s*,\s*[a-z0-9_]+:\d+)*\s*\])+\s*\]",
        _repl_nested,
        text,
        flags=re.IGNORECASE,
    )

    # 1. `science_chem {1}` or `science_chem {1, 2}` -> `[[science_chem:1, science_chem:2]]`
    def _repl_slug_braces(m: re.Match[str]) -> str:
        slug = m.group(1)
        nums = [n.strip() for n in m.group(2).split(",") if n.strip().isdigit()]
        if not nums:
            return m.group(0)
        return "[[" + ", ".join(f"{slug}:{n}" for n in nums) + "]]"

    text = re.sub(
        rf"\b({slug_alt})\s*\{{\s*(\d+(?:\s*,\s*\d+)*)\s*\}}",
        _repl_slug_braces,
        text,
        flags=re.IGNORECASE,
    )
    # 2. `{science_chem:1}`, `{{science_chem:1}}`, `[science_chem:1]`, `(science_chem:1)` -> `[[science_chem:1]]`
    text = re.sub(
        rf"(?<!\[)(?:\{{\{{|\{{|\[|\()\s*({slug_alt})\s*[:\s]\s*(\d+)\s*(?:\}}\}}|\}}|\]|\))(?!\])",
        r"[[\1:\2]]",
        text,
        flags=re.IGNORECASE,
    )
    return text


def _esc(val: Any) -> str:
    cleaned = _XML_CTRL_RE.sub("", str(val or ""))
    return html.escape(cleaned, quote=True)


def _safe_http_url(raw: Any) -> str:
    u = str(raw or "").strip()
    if not u:
        return ""
    parsed = urllib.parse.urlparse(u)
    if parsed.scheme in ("http", "https") and parsed.netloc:
        return u
    return ""


def _build_article_lookup(edition: dict[str, Any]) -> dict[tuple[str, int], dict[str, Any]]:
    """Map (section_slug, article_index) -> article metadata dict."""
    lookup: dict[tuple[str, int], dict[str, Any]] = {}
    for sec in edition.get("sections") or []:
        if sec.get("kind") != "news":
            continue
        slug = sec.get("slug") or ""
        sec_title = sec.get("title") or slug
        for art in sec.get("articles") or []:
            try:
                idx = int(art.get("index", 0))
            except (TypeError, ValueError):
                continue
            if slug and idx > 0:
                lookup[(slug, idx)] = {
                    "slug": slug,
                    "section_title": sec_title,
                    "index": idx,
                    "title": art.get("box_headline") or art.get("title") or f"Story {idx}",
                    "full_title": art.get("title") or art.get("box_headline") or f"Story {idx}",
                    "source": art.get("source") or "",
                    "url": art.get("url") or "",
                    "corroborating_sources": art.get("corroborating_sources") or [],
                }
    return lookup


def _brief_href(
    slug: str,
    idx: int,
    *,
    mode: str,
    date_str: str,
    current_slug: str | None,
    kindle: bool,
) -> str:
    if mode == "web":
        k_q = "?kindle=1" if kindle else ""
        return f"/edition/{date_str}/article/{slug}/{idx}{k_q}"
    # EPUB / MOBI internal link
    if current_slug and current_slug == slug:
        return f"#art-{idx}"
    return f"sec_{slug}.xhtml#art-{idx}"


def render_cited_paragraphs(
    paragraphs: list[str],
    edition: dict[str, Any],
    *,
    mode: str = "web",
    current_slug: str | None = None,
    kindle: bool = False,
) -> tuple[str, str]:
    """Render editorial paragraphs with clickable inline [n] citations and a compact Sources Cited block.

    Returns (paragraphs_html, sources_cited_html).
    """
    lookup = _build_article_lookup(edition)
    date_str = str(edition.get("date") or "")

    # Ordered list of unique cited articles so [1], [2], ... are sequential per page
    cited_order: list[tuple[str, int]] = []
    cite_num_by_key: dict[tuple[str, int], int] = {}

    def _register(key: tuple[str, int]) -> int:
        if key not in cite_num_by_key:
            cited_order.append(key)
            cite_num_by_key[key] = len(cited_order)
        return cite_num_by_key[key]

    def _render_single_paragraph(raw_text: str) -> str:
        raw_text = _normalize_malformed_citations(
            raw_text, {slug for slug, _ in lookup.keys()}
        )
        out: list[str] = []
        pos = 0
        for m in _CITE_BLOCK_RE.finditer(raw_text):
            out.append(_esc(raw_text[pos : m.start()]))
            pos = m.end()

            tokens = [t.strip() for t in m.group(1).split(",") if t.strip()]
            links: list[str] = []
            for tok in tokens:
                rm = _REF_ITEM_RE.match(tok)
                if not rm:
                    continue
                slug = (rm.group(1) or current_slug or "").strip()
                idx = int(rm.group(2))
                key = (slug, idx)
                info = lookup.get(key)
                if not info:
                    continue
                num = _register(key)
                href = _brief_href(
                    slug,
                    idx,
                    mode=mode,
                    date_str=date_str,
                    current_slug=current_slug,
                    kindle=kindle,
                )
                tooltip = f"{info['source']}: {info['full_title']}" if info["source"] else info["full_title"]
                links.append(
                    f'<a class="cite-ref" href="{_esc(href)}" title="{_esc(tooltip)}">[{num}]</a>'
                )

            if links:
                # Ensure a clean space before the first citation if preceded by a word char
                prev_chunk = out[-1] if out else ""
                if prev_chunk and not prev_chunk[-1].isspace() and prev_chunk[-1] not in "([":
                    out.append(" ")
                out.append(" ".join(links))
        out.append(_esc(raw_text[pos:]))
        # Clean up any double spaces left if an unresolvable citation was stripped
        rendered = re.sub(r"\s+([.,;:!?])", r"\1", "".join(out))
        rendered = re.sub(r"  +", " ", rendered).strip()
        return f'<p class="body-p">{rendered}</p>'

    para_html = "\n".join(_render_single_paragraph(p) for p in paragraphs if p)

    if not cited_order:
        return para_html, ""

    items_html: list[str] = []
    for key in cited_order:
        num = cite_num_by_key[key]
        info = lookup[key]
        href = _brief_href(
            info["slug"],
            info["index"],
            mode=mode,
            date_str=date_str,
            current_slug=current_slug,
            kindle=kindle,
        )
        corrob = info.get("corroborating_sources") or []
        all_src_names = [s for s in ([info["source"]] + [c.get("source", "") for c in corrob]) if s]
        src_label = " + ".join(all_src_names)
        src_part = f' <span class="cite-src">({_esc(src_label)})</span>' if src_label else ""
        orig_links: list[str] = []
        safe_info_url = _safe_http_url(info["url"])
        if safe_info_url:
            if mode == "web":
                orig_links.append(
                    f'<a class="cite-orig" href="{_esc(safe_info_url)}" '
                    f'target="_blank" rel="noopener">{_esc(info["source"] or "Original")} &#8599;</a>'
                )
            else:
                orig_links.append(
                    f'<a class="cite-orig" href="{_esc(safe_info_url)}">{_esc(info["source"] or "Original")}</a>'
                )
        for c in corrob[:2]:
            c_url = _safe_http_url(c.get("url") or "")
            c_src = c.get("source") or "Source"
            if c_url:
                if mode == "web":
                    orig_links.append(
                        f'<a class="cite-orig" href="{_esc(c_url)}" '
                        f'target="_blank" rel="noopener">{_esc(c_src)} &#8599;</a>'
                    )
                else:
                    orig_links.append(f'<a class="cite-orig" href="{_esc(c_url)}">{_esc(c_src)}</a>')
        orig_part = (" &#183; " + " &#183; ".join(orig_links)) if orig_links else ""
        items_html.append(
            f'<p class="cite-item">'
            f'<strong>[{num}]</strong> '
            f'<a class="ul" href="{_esc(href)}">{_esc(info["title"])}</a>'
            f"{src_part}{orig_part}"
            f"</p>"
        )

    sources_html = (
        '<div class="sources-cited">\n'
        '  <p class="cite-heading">Sources Cited in This Summary</p>\n'
        + "\n".join(f"  {it}" for it in items_html)
        + "\n</div>"
    )
    return para_html, sources_html
