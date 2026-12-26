"""Fetch and extract clean article text and 100-200 word Kindle summaries."""

from __future__ import annotations

import html
import ipaddress
import json
import re
import socket
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from typing import Any

import httpx

from .config import GazetteConfig

BROWSER_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
FETCH_TIMEOUT = 7.0

_SKIP_TAGS = {
    "script", "style", "noscript", "svg", "iframe", "nav", "header",
    "footer", "aside", "form", "button", "select", "textarea", "figure", "figcaption",
}

_BOILERPLATE_RE = re.compile(
    r"(cookie|subscribe|sign in|log in|newsletter|advertisement|all rights reserved|"
    r"terms of service|privacy policy|javascript|enable cookies|accept all|"
    r"follow us on|share this article|read more:|related articles|sponsored content|"
    r"copyright \d{4}|© \d{4}|click here to|download our app|browser is not supported)",
    re.IGNORECASE,
)


class _ArticleTextParser(HTMLParser):
    """Lightweight stdlib HTML parser that extracts clean readable paragraphs."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_p = False
        self._in_article = False
        self._article_depth = 0
        self._buf: list[str] = []
        self.article_paragraphs: list[str] = []
        self.all_paragraphs: list[str] = []
        self.meta_description: str = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}

        if t == "meta":
            name = (attr_map.get("name") or attr_map.get("property") or "").lower()
            if name in ("description", "og:description", "twitter:description") and not self.meta_description:
                content = attr_map.get("content", "").strip()
                if len(content) > 40:
                    self.meta_description = content
            return

        if t in _SKIP_TAGS:
            self._skip_depth += 1
            return

        if self._skip_depth > 0:
            return

        if t in ("article", "main"):
            self._in_article = True
            self._article_depth += 1

        if t == "p":
            self._in_p = True
            self._buf = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in _SKIP_TAGS:
            if self._skip_depth > 0:
                self._skip_depth -= 1
            return

        if self._skip_depth > 0:
            return

        if t == "p" and self._in_p:
            self._in_p = False
            text = re.sub(r"\s+", " ", "".join(self._buf)).strip()
            self._buf = []
            if _is_good_paragraph(text):
                self.all_paragraphs.append(text)
                if self._in_article:
                    self.article_paragraphs.append(text)

        if t in ("article", "main") and self._article_depth > 0:
            self._article_depth -= 1
            if self._article_depth == 0:
                self._in_article = False

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0 and self._in_p:
            self._buf.append(data)


def _is_good_paragraph(text: str) -> bool:
    if len(text) < 55:
        return False
    words = text.split()
    if len(words) < 9:
        return False
    if _BOILERPLATE_RE.search(text):
        return False
    # Reject lines that look like nav breadcrumbs or pure link lists
    if text.count("|") >= 3 or text.count("•") >= 3:
        return False
    return True


def extract_article_paragraphs(raw_html: str) -> tuple[list[str], str]:
    """Return (clean_paragraphs, meta_description) from raw HTML."""
    parser = _ArticleTextParser()
    try:
        parser.feed(raw_html)
    except Exception:
        pass
    paras = parser.article_paragraphs if len(parser.article_paragraphs) >= 2 else parser.all_paragraphs
    # Deduplicate consecutive identical paragraphs
    deduped: list[str] = []
    seen: set[str] = set()
    for p in paras:
        key = p[:80].lower()
        if key not in seen:
            seen.add(key)
            deduped.append(p)
    return deduped[:25], html.unescape(parser.meta_description).strip()


def _is_safe_public_url(url: str) -> bool:
    """Block SSRF against loopback, private RFC1918, link-local, or non-HTTP(S) URLs."""
    u = (url or "").strip()
    if not u:
        return False
    parsed = urllib.parse.urlparse(u)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    host = parsed.hostname.strip().lower().rstrip(".")
    if host in ("localhost", "0.0.0.0") or host.endswith((".localhost", ".local", ".internal")):
        return False
    # Check direct IP literals first
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_global
    except ValueError:
        pass
    # Resolve DNS best-effort and block private/loopback/link-local targets
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
        for info in infos:
            addr = info[4][0]
            ip = ipaddress.ip_address(addr)
            if not ip.is_global:
                return False
    except OSError:
        return False
    return True


def fetch_clean_article(url: str) -> tuple[list[str], str, str]:
    """Fetch a public HTTP(S) URL safely (SSRF-guarded across redirects) and extract readable paragraphs."""
    if not _is_safe_public_url(url):
        return [], "", ""
    try:
        def _guard_request(req: httpx.Request) -> None:
            if not _is_safe_public_url(str(req.url)):
                raise ValueError(f"Blocked non-public redirect URL: {req.url}")

        with httpx.Client(
            timeout=FETCH_TIMEOUT,
            follow_redirects=True,
            max_redirects=5,
            event_hooks={"request": [_guard_request]},
            headers={
                "User-Agent": BROWSER_UA,
                "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.9",
            },
        ) as client:
            resp = client.get(url)
            if resp.status_code >= 400:
                return [], "", str(resp.url)
            ctype = resp.headers.get("content-type", "").lower()
            if "html" not in ctype and "xml" not in ctype:
                return [], "", str(resp.url)
            paras, meta = extract_article_paragraphs(resp.text[:350_000])
            return paras, meta, str(resp.url)
    except Exception:
        return [], "", url


def _truncate_words(text: str, max_words: int) -> str:
    words = text.split()
    if len(words) <= max_words:
        return text
    clipped = " ".join(words[:max_words])
    # End cleanly on a sentence boundary if possible
    for punct in (". ", "! ", "? "):
        idx = clipped.rfind(punct)
        if idx > len(clipped) * 0.55:
            return clipped[: idx + 1].strip()
    return clipped.rstrip(" ,;:-") + "…"


def build_extractive_summary(
    title: str,
    rss_summary: str,
    paragraphs: list[str],
    meta_desc: str,
    target_min_words: int = 140,
    target_max_words: int = 215,
) -> tuple[str, list[str]]:
    """Build (short_hook, kindle_summary_paragraphs) targeting ~100-200 words."""
    # Choose the best source paragraphs
    pool: list[str] = []
    if paragraphs:
        pool.extend(paragraphs)
    if meta_desc and (not pool or meta_desc[:40].lower() not in pool[0].lower()):
        if not pool:
            pool.append(meta_desc)
    if rss_summary:
        clean_rss = re.sub(r"\s+", " ", rss_summary).strip()
        if clean_rss and (not pool or clean_rss[:35].lower() not in " ".join(pool[:2]).lower()):
            if not pool:
                pool.append(clean_rss)

    # Assemble 100-185 words across 2-3 clean paragraphs
    selected: list[str] = []
    total_words = 0
    for p in pool:
        p_words = len(p.split())
        if total_words == 0 and p_words > target_max_words:
            selected.append(_truncate_words(p, target_max_words))
            total_words = target_max_words
            break
        if total_words + p_words <= target_max_words:
            selected.append(p)
            total_words += p_words
            if total_words >= target_min_words and len(selected) >= 2:
                break
        else:
            remaining = target_max_words - total_words
            if remaining >= 35:
                selected.append(_truncate_words(p, remaining))
            break

    if not selected:
        fallback = rss_summary or meta_desc or f"Coverage from this outlet on: {title}."
        selected = [fallback]

    # Short hook (28-44 words) for the 6-card Section page and section digest
    hook_source = selected[0] if (selected and len(selected[0].split()) >= 16) else (rss_summary or selected[0])
    short_hook = _truncate_words(hook_source, 42)
    return short_hook, selected


def _gemini_summarize_batch(
    config: GazetteConfig,
    articles: list[dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    """Optionally use Gemini in 1 batched call to write crisp 120-170 word summaries."""
    if not config.ai_enabled or not config.gemini_api_key or not articles:
        return {}
    try:
        from google import genai

        items_payload = []
        for a in articles:
            body_text = "\n".join(a.get("reader_paragraphs", [])[:6])
            if not body_text:
                body_text = a.get("rss_summary", "")
            items_payload.append(
                {
                    "id": a["uid"],
                    "title": a["title"],
                    "source": a["source"],
                    "text": _truncate_words(body_text, 420),
                }
            )

        prompt = (
            "You are an editor for a Kindle morning newspaper. For each article below, write:\n"
            "1. 'short_hook': 1 punchy sentence (18-28 words) for the section headline card.\n"
            "2. 'summary_paragraphs': 2 short paragraphs totaling 115-175 words (fits cleanly on 1 Kindle page) "
            "explaining what happened, key numbers/facts, and why it matters. Stick strictly to provided facts.\n"
            "Return ONLY valid JSON: {\"articles\": {\"<id>\": {\"short_hook\": \"...\", \"summary_paragraphs\": [\"...\", \"...\"]}}}\n\n"
            f"Articles:\n{json.dumps(items_payload, ensure_ascii=False)}"
        )

        client = genai.Client(api_key=config.gemini_api_key)
        interaction = client.interactions.create(
            model=config.ai_model,
            input=prompt,
            store=False,
        )
        raw = (interaction.output_text or "").strip()
        match = re.search(r"```(?:json)?\s*(\{.*\})\s*```", raw, re.DOTALL)
        if match:
            raw = match.group(1)
        parsed = json.loads(raw)
        return parsed.get("articles") or {}
    except Exception as exc:
        print(f"  [article_reader] Gemini batch summarize skipped ({exc}); using clean extracted summaries.")
        return {}


def enrich_articles_for_kindle(
    sections: list[dict[str, Any]],
    config: GazetteConfig,
    fetch_full_pages: bool = True,
) -> None:
    """Concurrently fetch article text and populate short_hook, summary_paragraphs (100-200w), and reader_paragraphs."""
    all_articles: list[dict[str, Any]] = []
    for sec in sections:
        for art in sec.get("articles", []):
            all_articles.append(art)

    if not all_articles:
        return

    if fetch_full_pages:
        def _worker(art: dict[str, Any]) -> tuple[dict[str, Any], list[str], str, str]:
            # Skip HTML scraping for paywalled wire-only feeds, academic abstracts, and podcast briefs
            if art.get("is_wire_only") or art.get("content_type") in ("paper", "podcast_brief"):
                return art, [], "", art.get("url", "")
            paras, meta, final_url = fetch_clean_article(art.get("url", ""))
            return art, paras, meta, final_url

        with ThreadPoolExecutor(max_workers=12) as pool:
            for art, paras, meta, final_url in pool.map(_worker, all_articles):
                if art.get("content_type") == "podcast_brief":
                    continue
                if art.get("is_wire_only"):
                    wire_line = (art.get("rss_summary") or "").strip() or (
                        f"Paywalled wire report from {art.get('source', 'publisher')}. Follow the original link to read the full story."
                    )
                    art["reader_paragraphs"] = []
                    art["short_hook"] = _truncate_words(wire_line, 24)
                    art["summary_paragraphs"] = [wire_line]
                    art["word_count"] = len(wire_line.split())
                    continue
                if final_url and not final_url.startswith("https://news.google.com/rss"):
                    art["resolved_url"] = final_url
                art["reader_paragraphs"] = paras
                short_hook, summary_paras = build_extractive_summary(
                    title=art.get("title", ""),
                    rss_summary=art.get("rss_summary", ""),
                    paragraphs=paras,
                    meta_desc=meta,
                )
                art["short_hook"] = short_hook
                art["summary_paragraphs"] = summary_paras
                art["word_count"] = sum(len(p.split()) for p in summary_paras)
    else:
        for art in all_articles:
            short_hook, summary_paras = build_extractive_summary(
                title=art.get("title", ""),
                rss_summary=art.get("rss_summary", ""),
                paragraphs=[],
                meta_desc="",
            )
            art["reader_paragraphs"] = []
            art["short_hook"] = short_hook
            art["summary_paragraphs"] = summary_paras
            art["word_count"] = sum(len(p.split()) for p in summary_paras)

    # Optional Gemini polish in batches of 15 if API key is configured
    if config.ai_enabled and config.gemini_api_key:
        for i in range(0, len(all_articles), 15):
            batch = all_articles[i : i + 15]
            ai_map = _gemini_summarize_batch(config, batch)
            for art in batch:
                entry = ai_map.get(art["uid"])
                if not entry:
                    continue
                hook = (entry.get("short_hook") or "").strip()
                paras = [p.strip() for p in (entry.get("summary_paragraphs") or []) if p.strip()]
                if hook:
                    art["short_hook"] = hook
                if paras:
                    art["summary_paragraphs"] = paras
                    art["word_count"] = sum(len(p.split()) for p in paras)
