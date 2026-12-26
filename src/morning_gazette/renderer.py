"""HTML template rendering and headless Chrome PDF generation."""

from __future__ import annotations

import datetime as dt
import shutil
import subprocess
from pathlib import Path
from typing import Any

from jinja2 import Environment, FileSystemLoader, select_autoescape

from .config import EDITIONS_DIR, GazetteConfig
from .optimizer import (
    LayoutParams,
    compute_v2_layout,
    editor_fill_empty_space,
    editor_in_chief_review,
    measure_html_layout,
)

TEMPLATES_DIR = Path(__file__).resolve().parent / "templates"

CHROME_CANDIDATES = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
]


def find_chrome() -> str:
    """Locate a Chrome/Chromium binary for crisp headless PDF printing."""
    for candidate in CHROME_CANDIDATES:
        if Path(candidate).is_file():
            return candidate
    for cmd in ("google-chrome", "chromium", "chromium-browser"):
        found = shutil.which(cmd)
        if found:
            return found
    raise RuntimeError(
        "Google Chrome (or Chromium) was not found. Install Google Chrome to render PDFs."
    )


SOURCE_ABBREVS: dict[str, str] = {
    "ars technica": "Ars",
    "the verge": "Verge",
    "hacker news": "HN",
    "sciencedaily": "SciDaily",
    "nasa": "NASA",
    "quanta magazine": "Quanta",
    "bbc world": "BBC",
    "bbc business": "BBC",
    "bbc sport": "BBC",
    "npr news": "NPR",
    "npr business": "NPR",
    "npr culture": "NPR",
    "ndtv sports": "NDTV",
    "ndtv movies": "NDTV",
    "ndtv india": "NDTV",
    "the hindu": "Hindu",
    "cnbc": "CNBC",
    "espncricinfo": "Cricinfo",
    "ht cricket": "HT",
    "hindustan times": "HT",
    "bollywood hungama": "BH",
    "indian express": "IE",
    "semiengineering": "SemiEng",
    "ieee spectrum": "IEEE",
    "semiwiki": "SemiWiki",
    "phys.org nano": "PhysOrg",
    "phys.org bio": "PhysOrg",
    "phys.org earth": "PhysOrg",
    "phys.org chem": "PhysOrg",
    "chemical engineering": "ChemEng",
    "acs c&en": "C&EN",
    "scidaily matsci": "MatSci",
    "ars science": "ArsSci",
    "yahoo finance": "YFin",
    "tom's hardware": "TomsHW",
    "bloomberg": "BBG",
    "reuters": "Reuters",
    "the wall street journal": "WSJ",
    "wall street journal": "WSJ",
    "financial times": "FT",
    "construction dive": "ConstDive",
    "investing.com": "Investing",
    "seeking alpha": "SAlpha",
    "barron's": "Barrons",
    "marketwatch": "MktWatch",
    "techcrunch": "TC",
    "wired": "Wired",
}


def short_source(name: str) -> str:
    """Shorten publication names into crisp inline newspaper tags."""
    if not name:
        return ""
    key = name.strip().lower()
    if key in SOURCE_ABBREVS:
        return SOURCE_ABBREVS[key]
    clean = name.strip()
    if len(clean) <= 10:
        return clean
    words = [w for w in clean.split() if w.lower() not in {"the", "of", "and", "news"}]
    if len(words) >= 2:
        initials = "".join(w[0].upper() for w in words[:4])
        if len(initials) >= 2:
            return initials
    return clean[:9].rstrip()


def _split_topics_into_columns(
    news_by_topic: dict[str, list[Any]],
) -> tuple[list[tuple[str, list[Any]]], list[tuple[str, list[Any]]]]:
    """Distribute topic sections across Column 1 and Column 2 on Page 1 by visual weight."""
    items = list(news_by_topic.items())
    if not items:
        return [], []
    if len(items) == 5:
        # Put the deeper Work/Semis + Tech & AI in Col 1, World + Science + Sports in Col 2
        return items[:2], items[2:]
    mid = (len(items) + 1) // 2
    return items[:mid], items[mid:]


def _render_single_pass(
    config: GazetteConfig,
    target_date: dt.date,
    content: dict[str, Any],
    layout: LayoutParams,
    html_path: Path,
    pdf_path: Path,
    chrome_bin: str,
) -> None:
    is_letter = config.paper_size.strip().lower() == "letter"
    page_css_size = "letter" if is_letter else "A4"
    page_width = "8.5in" if is_letter else "210mm"
    page_height = "11in" if is_letter else "297mm"

    left_topics, middle_topics = _split_topics_into_columns(content["news"])
    issue_number = max(1, (target_date - dt.date(2026, 1, 1)).days + 1)

    env = Environment(
        loader=FileSystemLoader(str(TEMPLATES_DIR)),
        autoescape=select_autoescape(["html", "xml"]),
    )
    env.filters["short_src"] = short_source
    template = env.get_template("broadsheet.html")
    html_str = template.render(
        config=config,
        layout=layout,
        page_css_size=page_css_size,
        page_width=page_width,
        page_height=page_height,
        issue_number=issue_number,
        date_str=target_date.strftime("%A, %B %-d, %Y"),
        short_date=target_date.strftime("%b %-d"),
        left_topics=left_topics,
        middle_topics=middle_topics,
        **content,
    )

    html_path.write_text(html_str, encoding="utf-8")

    cmd = [
        chrome_bin,
        "--headless=new",
        "--disable-gpu",
        "--no-pdf-header-footer",
        f"--print-to-pdf={pdf_path}",
        html_path.as_uri(),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if result.returncode != 0 or not pdf_path.exists():
        raise RuntimeError(
            f"Headless Chrome failed to render PDF (code {result.returncode}): {result.stderr}"
        )


def render_edition(
    config: GazetteConfig,
    target_date: dt.date,
    content: dict[str, Any],
    output_dir: Path | None = None,
) -> tuple[Path, Path]:
    """Two-pass V1 -> Measure -> V2 Re-optimized 2-page PDF renderer."""
    out_dir = output_dir or EDITIONS_DIR
    out_dir.mkdir(parents=True, exist_ok=True)
    chrome_bin = find_chrome()
    stem = target_date.strftime("%Y-%m-%d")

    # Pass 1: Render V1
    v1_html = out_dir / f"morning-gazette-{stem}-v1.html"
    v1_pdf = out_dir / f"morning-gazette-{stem}-v1.pdf"
    v1_layout = LayoutParams()
    print("  [Pass 1] Rendering V1 draft...")
    _render_single_pass(config, target_date, content, v1_layout, v1_html, v1_pdf, chrome_bin)

    # Editor-in-Chief Content Audit (dedupe, kill clickbait/fluff, clean summaries, refresh briefing)
    print("  [Editor-in-Chief] Auditing V1 content quality & standalone clarity...")
    v2_content, content_notes = editor_in_chief_review(config, content)
    for note in content_notes:
        print(f"    - {note}")

    # Re-render intermediate post-audit HTML to measure exact column fill after content edits
    v2_html = out_dir / f"morning-gazette-{stem}-v2.html"
    v2_pdf = out_dir / f"morning-gazette-{stem}-v2.pdf"
    _render_single_pass(config, target_date, v2_content, v1_layout, v2_html, v2_pdf, chrome_bin)

    # Measure true column fill; if Page 1 bottom-right has empty space, EIC adds reserve articles!
    print("  [Design Desk] Measuring column fill & re-optimizing V2 content + typography...")
    metrics = measure_html_layout(chrome_bin, v2_html)
    v2_content, fill_notes = editor_fill_empty_space(v2_content, metrics)
    if fill_notes:
        for note in fill_notes:
            print(f"    - {note}")
        # Re-measure after adding reserve articles
        _render_single_pass(config, target_date, v2_content, v1_layout, v2_html, v2_pdf, chrome_bin)
        metrics = measure_html_layout(chrome_bin, v2_html)

    v2_layout, layout_notes = compute_v2_layout(v1_layout, metrics)
    for note in layout_notes:
        print(f"    - {note}")

    # Pass 2: Render Final V2 (content-audited + layout-optimized)
    print("  [Pass 2] Rendering final V2 print edition...")
    _render_single_pass(config, target_date, v2_content, v2_layout, v2_html, v2_pdf, chrome_bin)

    # Also write Kindle-optimized single-column HTML + structured JSON
    import json
    from jinja2 import Environment, FileSystemLoader

    try:
        json_path = out_dir / f"morning-gazette-{stem}.json"
        json_path.write_text(json.dumps(v2_content, indent=2, default=str, ensure_ascii=False), encoding="utf-8")
        tpl_dir = Path(__file__).resolve().parent / "templates"
        env = Environment(loader=FileSystemLoader(str(tpl_dir)), autoescape=True)
        kindle_tpl = env.get_template("kindle_edition.html")
        kindle_html = kindle_tpl.render(config=config, target_date=target_date, content=v2_content)
        (out_dir / f"morning-gazette-{stem}.kindle.html").write_text(kindle_html, encoding="utf-8")
    except Exception as exc:
        print(f"    [warn] Kindle HTML export skipped: {exc}")

    # Also copy V2 to the canonical date path
    final_html = out_dir / f"morning-gazette-{stem}.html"
    final_pdf = out_dir / f"morning-gazette-{stem}.pdf"
    shutil.copyfile(v2_html, final_html)
    shutil.copyfile(v2_pdf, final_pdf)

    return final_html, final_pdf
