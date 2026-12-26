"""Command-line interface for The Morning Gazette."""

from __future__ import annotations

import argparse
import datetime as dt
import subprocess
import sys
from pathlib import Path

from .ai_editor import enrich_with_gemini
from .config import load_config
from .fetchers import fetch_all_content
from .printer import list_printers, print_pdf
from .puzzles import (
    generate_daily_sudoku,
    get_daily_brainteaser,
    get_daily_leisure_mode,
    get_daily_leisure_theme,
    get_daily_number_puzzles,
    get_daily_trivia,
    get_daily_word_scramble,
    get_fallback_trivia_pool,
)
from .renderer import render_edition
from .scheduler import (
    install_one_time_schedule,
    install_schedule,
    schedule_status,
    uninstall_schedule,
)


def _parse_date(date_str: str | None) -> dt.date:
    if not date_str:
        return dt.date.today()
    return dt.date.fromisoformat(date_str)


def build_edition(
    config_path: str | None,
    target_date: dt.date,
    digital_only: bool = False,
    audio_style: str | None = None,
) -> tuple[Path | None, Path | None, Path, Path, Path | None, bool]:
    """Fetch content, build 3-level Kindle edition (JSON + EPUB + MOBI), and optionally render PDF."""
    from .audio_brief import synthesize_audio_brief
    from .config import EDITIONS_DIR
    from .edition_model import build_structured_edition, save_structured_edition
    from .epub_builder import build_epub_from_edition, build_mobi_from_epub, find_ebook_convert

    config = load_config(config_path)
    print(f"Fetching weather, news, history & laughs for {target_date.isoformat()}...")
    fetched = fetch_all_content(config, target_date)

    print("Generating daily rotating puzzles & Sudoku...")
    sudoku = generate_daily_sudoku(target_date, difficulty=config.sudoku_difficulty)
    fallback_bt = get_daily_brainteaser(target_date)
    leisure_mode, leisure_label = get_daily_leisure_mode(target_date)
    leisure_theme = str(get_daily_leisure_theme(target_date)["theme"])
    word_scrambles = get_daily_word_scramble(target_date, count=5)
    trivia = get_daily_trivia(target_date, count=3)
    fallback_trivia_pool = get_fallback_trivia_pool(target_date)
    number_puzzles = get_daily_number_puzzles(target_date, count=2)

    print("Running editorial desk...")
    if digital_only:
        from .ai_editor import _build_fallback_brief, _default_morning_prompt

        ai_result = {
            "ai_used": bool(config.ai_enabled and config.gemini_api_key),
            "editors_brief": _build_fallback_brief(
                config,
                fetched["weather"],
                fetched["secondary_weather"],
                fetched["news"],
                fetched["stocks_news"],
                fetched["stock_quotes"],
                fetched["india_news"],
            ),
            "story": fetched["story"],
            "jokes": fetched["jokes"],
            "brainteaser": fallback_bt,
            "morning_prompt": _default_morning_prompt(target_date),
        }
    else:
        ai_result = enrich_with_gemini(
            config=config,
            target_date=target_date,
            weather=fetched["weather"],
            secondary_weather=fetched["secondary_weather"],
            news_by_topic=fetched["news"],
            stocks_news=fetched["stocks_news"],
            stock_quotes=fetched["stock_quotes"],
            india_news=fetched["india_news"],
            fallback_story=fetched["story"],
            fallback_jokes=fetched["jokes"],
            fallback_brainteaser=fallback_bt,
        )

    content = {
        "weather": fetched["weather"],
        "secondary_weather": fetched["secondary_weather"],
        "news": fetched["news"],
        "reserve_news": fetched["reserve_news"],
        "podcasts_by_domain": fetched.get("podcasts_by_domain", {}),
        "quick_wires": fetched["quick_wires"],
        "stock_quotes": fetched["stock_quotes"],
        "stocks_news": fetched["stocks_news"],
        "india_business_news": fetched["india_business_news"],
        "india_news": fetched["india_news"],
        "sangli_news": fetched["sangli_news"],
        "marathi_news": fetched["marathi_news"],
        "gorakhpur_up_news": fetched["gorakhpur_up_news"],
        "bollywood_news": fetched["bollywood_news"],
        "reddit_gossip": fetched["reddit_gossip"],
        "history": fetched["history"],
        "word": fetched["word"],
        "quote": fetched["quote"],
        "sudoku": sudoku,
        "leisure_mode": leisure_mode,
        "leisure_label": leisure_label,
        "leisure_theme": leisure_theme,
        "word_scrambles": word_scrambles,
        "trivia": trivia,
        "fallback_trivia_pool": fallback_trivia_pool,
        "number_puzzles": number_puzzles,
        "editors_brief": ai_result["editors_brief"],
        "story": ai_result["story"],
        "jokes": ai_result["jokes"],
        "brainteaser": ai_result["brainteaser"],
        "morning_prompt": ai_result["morning_prompt"],
    }

    print("Building 3-level 6-section edition & fetching 100-200 word article summaries...")
    edition = build_structured_edition(config, target_date, content, fetch_full_pages=True)
    json_path = save_structured_edition(edition, EDITIONS_DIR)

    epub_path = EDITIONS_DIR / f"morning-gazette-{target_date.isoformat()}.epub"
    build_epub_from_edition(edition, epub_path)

    mobi_path: Path | None = None
    if find_ebook_convert():
        print("Converting custom 5-screen KF8 .mobi via Calibre...")
        mobi_path = build_mobi_from_epub(epub_path, epub_path.with_suffix(".mobi"))

    should_synth_audio = (
        (audio_style is not None and audio_style != "none")
        or (audio_style is None and config.audio_enabled and config.audio_style != "none")
    )

    # Build individual tailored editions for each configured reader (Nav, Nutan, etc.) with ZERO duplicate news LLM calls!
    if config.readers:
        from .edition_model import build_reader_edition

        for r_cfg in config.readers:
            r_id = str(r_cfg.get("id") or "").strip().lower()
            if not r_id:
                continue
            r_ed = build_reader_edition(edition, r_cfg, config)
            if should_synth_audio:
                r_style = audio_style or str(r_cfg.get("audio_style") or config.audio_style or "executive_5m")
                if r_style != "none":
                    audio_meta = synthesize_audio_brief(
                        r_ed,
                        style=r_style,
                        config=config,
                        output_dir=EDITIONS_DIR,
                        reader_id=r_id,
                        force=audio_style is not None,
                    )
                    if audio_meta:
                        r_ed["audio"] = audio_meta
                        print(f"  Synthesized morning audio ({r_style}): {audio_meta['file_path']}")
            save_structured_edition(r_ed, EDITIONS_DIR, reader_id=r_id)
            r_epub = EDITIONS_DIR / f"morning-gazette-{target_date.isoformat()}-{r_id}.epub"
            build_epub_from_edition(r_ed, r_epub)
            if find_ebook_convert():
                build_mobi_from_epub(r_epub, r_epub.with_suffix(".mobi"))
            print(f"  Built tailored edition for {r_ed['reader_name']} ({len(r_ed['sections'])} sections): {r_epub.name}")
    elif should_synth_audio:
        m_style = audio_style or config.audio_style or "executive_5m"
        if m_style != "none":
            audio_meta = synthesize_audio_brief(
                edition,
                style=m_style,
                config=config,
                output_dir=EDITIONS_DIR,
                reader_id=None,
                force=audio_style is not None,
            )
            if audio_meta:
                edition["audio"] = audio_meta
                save_structured_edition(edition, EDITIONS_DIR)
                print(f"  Synthesized morning audio ({m_style}): {audio_meta['file_path']}")

    html_path: Path | None = None
    pdf_path: Path | None = None
    if not digital_only:
        print("Rendering 2-page broadsheet PDF via headless Chrome...")
        html_path, pdf_path = render_edition(config, target_date, content)

    return html_path, pdf_path, json_path, epub_path, mobi_path, ai_result["ai_used"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="morning-gazette",
        description="Generate and print your daily 2-page classic morning broadsheet.",
    )
    parser.add_argument("--config", help="Path to config.yaml (defaults to project config.yaml)")
    sub = parser.add_subparsers(dest="command", required=True)

    p_gen = sub.add_parser("generate", help="Generate today's 3-level Kindle edition (JSON/EPUB/MOBI) + optional PDF")
    p_gen.add_argument("--date", help="Date in YYYY-MM-DD format (default: today)")
    p_gen.add_argument("--digital-only", action="store_true", help="Skip 2-page PDF rendering (fast Kindle/Dashboard build)")
    p_gen.add_argument("--open", action="store_true", help="Open the PDF in Preview after generating")
    p_gen.add_argument(
        "--audio-style",
        choices=["executive_5m", "deep_dive_10m", "cozy_5m", "none"],
        default=None,
        help="Optional morning audio briefing style (overrides config.yaml)",
    )

    p_audio = sub.add_parser("audio", help="Synthesize morning audio briefing (.mp3) from an existing edition JSON")
    p_audio.add_argument("--date", help="Date in YYYY-MM-DD format (default: latest edition)")
    p_audio.add_argument("--reader", default="all", help="Reader id, 'master', or 'all' (default: all)")
    p_audio.add_argument(
        "--audio-style",
        choices=["executive_5m", "deep_dive_10m", "cozy_5m", "none"],
        default=None,
        help="Audio briefing style (overrides config.yaml)",
    )

    p_print = sub.add_parser("print", help="Generate and print today's 2-page edition")
    p_print.add_argument("--date", help="Date in YYYY-MM-DD format (default: today)")
    p_print.add_argument("--dry-run", action="store_true", help="Show the `lp` print command without printing")
    p_print.add_argument("--pdf", help="Print an existing PDF file instead of generating a new one")

    p_sched = sub.add_parser("schedule", help="Manage the macOS launchd print schedule")
    p_sched.add_argument("action", choices=["install", "once", "uninstall", "status"])
    p_sched.add_argument("--time", help="Time in HH:MM (24h) for `once` (default: config time)")

    sub.add_parser("printers", help="List available macOS printers")

    p_epub = sub.add_parser("epub", help="Build a multi-chapter .epub (and .mobi if Calibre is installed)")
    p_epub.add_argument("--date", help="Date in YYYY-MM-DD format (default: latest edition)")

    p_serve = sub.add_parser("serve", help="Run the live multi-device web dashboard (laptop, phone, Kindle)")
    p_serve.add_argument("--host", default="0.0.0.0", help="Host to bind (default: 0.0.0.0)")
    p_serve.add_argument("--port", type=int, default=8091, help="Port to listen on (default: 8091)")

    p_kindle = sub.add_parser("send-kindle", help="Email tailored .epub editions to each reader's @kindle.com")
    p_kindle.add_argument("--reader", default="all", help="Reader id (e.g., nav, nutan) or 'all' (default: all)")
    p_kindle.add_argument("--date", help="Date in YYYY-MM-DD format (default: latest edition)")
    p_kindle.add_argument("--dry-run", action="store_true", help="Preview recipients and files without sending")

    sub.add_parser("check-feeds", help="Verify all feeds in registries/sources.json and registries/podcasts.json")

    p_hist = sub.add_parser(
        "learn-history",
        help="Privately scan local browser history or bookmarks/Takeout file to suggest config.yaml interests",
    )
    p_hist.add_argument(
        "--source",
        choices=["auto", "chrome", "brave", "arc", "safari"],
        default="auto",
        help="Local browser history database to inspect read-only (default: auto)",
    )
    p_hist.add_argument(
        "--file",
        dest="history_file",
        help="Optional Bookmarks HTML, Google Takeout JSON, OPML, or SQLite history file",
    )
    p_hist.add_argument("--days", type=int, default=30, help="Lookback window in days (default: 30)")
    p_hist.add_argument("--json", dest="as_json", action="store_true", help="Emit JSON report")

    args = parser.parse_args(argv)

    if args.command == "audio":
        from .audio_brief import synthesize_audio_brief
        from .config import EDITIONS_DIR
        from .dashboard import list_editions
        from .edition_model import build_reader_edition, load_structured_edition, save_structured_edition

        config = load_config(args.config)
        target_date = args.date or (list_editions()[0] if list_editions() else None)
        if not target_date:
            print("No editions found to synthesize audio for.")
            return 1
        base_ed = load_structured_edition(EDITIONS_DIR, target_date)
        if not base_ed:
            print(f"Master edition {target_date} not found.")
            return 1

        req_reader = (args.reader or "all").strip().lower()
        if req_reader == "master" or (req_reader == "all" and not config.readers):
            style = args.audio_style or config.audio_style or "executive_5m"
            meta = synthesize_audio_brief(
                base_ed,
                style=style,
                config=config,
                output_dir=EDITIONS_DIR,
                reader_id=None,
                force=True,
            )
            if meta:
                base_ed["audio"] = meta
                save_structured_edition(base_ed, EDITIONS_DIR)
                print(f"Audio synthesized ({style}): {meta['file_path']} ({meta['duration_sec']}s)")
            else:
                print("Audio synthesis skipped or unavailable (check GEMINI_API_KEY / style).")
            return 0

        targets = config.readers if req_reader == "all" else [r for r in config.readers if str(r.get("id") or "").lower() == req_reader]
        if not targets:
            # Allow explicit reader JSON on disk even if not in config.readers
            r_ed = load_structured_edition(EDITIONS_DIR, target_date, reader_id=req_reader)
            if not r_ed:
                print(f"No matching reader '{req_reader}' in config.yaml or editions/.")
                return 1
            style = args.audio_style or config.audio_style or "executive_5m"
            meta = synthesize_audio_brief(
                r_ed,
                style=style,
                config=config,
                output_dir=EDITIONS_DIR,
                reader_id=req_reader,
                force=True,
            )
            if meta:
                r_ed["audio"] = meta
                save_structured_edition(r_ed, EDITIONS_DIR, reader_id=req_reader)
                print(f"Audio synthesized for {req_reader} ({style}): {meta['file_path']} ({meta['duration_sec']}s)")
            else:
                print(f"Audio synthesis skipped for {req_reader}.")
            return 0

        for r_cfg in targets:
            r_id = str(r_cfg.get("id") or "").strip().lower()
            if not r_id:
                continue
            r_ed = load_structured_edition(EDITIONS_DIR, target_date, reader_id=r_id)
            if not r_ed:
                r_ed = build_reader_edition(base_ed, r_cfg, config)
            style = args.audio_style or str(r_cfg.get("audio_style") or config.audio_style or "executive_5m")
            meta = synthesize_audio_brief(
                r_ed,
                style=style,
                config=config,
                output_dir=EDITIONS_DIR,
                reader_id=r_id,
                force=True,
            )
            if meta:
                r_ed["audio"] = meta
                save_structured_edition(r_ed, EDITIONS_DIR, reader_id=r_id)
                print(f"Audio synthesized for {r_id} ({style}): {meta['file_path']} ({meta['duration_sec']}s)")
            else:
                print(f"Audio synthesis skipped for {r_id}.")
        return 0

    if args.command == "check-feeds":
        from .registry import check_all_feeds

        results = check_all_feeds()
        ok_cnt = sum(1 for r in results if r.ok)
        fail_cnt = len(results) - ok_cnt
        for r in results:
            mark = "OK  " if r.ok else "FAIL"
            extra = f" ({r.detail})" if r.detail else ""
            print(f"  [{mark}] {r.kind:7} | {r.group:28} | {r.name:26} | {r.status:8} | {r.count:4} items{extra}")
        print(f"\nFeed health summary: {ok_cnt}/{len(results)} OK, {fail_cnt} failed.")
        return 0 if fail_cnt == 0 else 1

    if args.command == "learn-history":
        import dataclasses
        import json as _json
        from .history_learner import learn_from_local_history

        try:
            report = learn_from_local_history(
                source=args.source,
                file_path=args.history_file,
                days=max(1, min(365, args.days)),
                config_path=args.config,
            )
        except Exception as exc:
            print(f"Could not learn from history: {exc}", file=sys.stderr)
            return 1

        if args.as_json:
            print(_json.dumps(dataclasses.asdict(report), indent=2))
            return 0

        print(f"Morning Gazette — Private History Learner ({report.source_used}, last {report.days}d)")
        print(
            f"Scanned {report.total_scanned} entries · Used {report.kept_count} public items · "
            f"Stripped {report.filtered_private_count} private/auth URLs (zero raw URLs stored).\n"
        )
        if report.top_domains:
            print("Top Detected Topics:")
            for d in report.top_domains:
                print(f"  - {d['label']:28} ({d['domain']:20}) · {d['share_pct']:2d}% ({d['count']} hits)")
        else:
            print("No matching editorial topics detected in this window.")
        if report.boost_entities:
            print(f"\nFocus Entities: {', '.join(report.boost_entities)}")
        if report.detected_cities:
            print(f"Detected Cities: {', '.join(report.detected_cities)}")
        if report.detected_alma_mater:
            print(f"Detected Alma Mater: {', '.join(report.detected_alma_mater)}")
        if report.detected_institutions:
            print(f"Detected Past/Current Institutions: {', '.join(report.detected_institutions)}")
        if report.new_domains_not_in_config:
            print(f"New Domains Not Yet in config.yaml: {', '.join(report.new_domains_not_in_config)}")
        if report.new_tickers_not_in_config:
            print(f"New Watchlist Tickers: {', '.join(report.new_tickers_not_in_config)}")
        if report.yaml_snippet:
            print(f"\n{report.yaml_snippet}")
        return 0

    if args.command == "send-kindle":
        from .config import EDITIONS_DIR
        from .dashboard import list_editions
        from .edition_model import build_reader_edition, load_structured_edition, save_structured_edition
        from .epub_builder import build_epub_from_edition
        from .kindle_sender import send_epub_to_kindle

        config = load_config(args.config)
        target_date = args.date or (list_editions()[0] if list_editions() else None)
        if not target_date:
            print("No editions found to send.")
            return 1
        base_ed = load_structured_edition(EDITIONS_DIR, target_date)
        if not base_ed:
            print(f"Master edition {target_date} not found.")
            return 1
        targets = config.readers if args.reader == "all" else [r for r in config.readers if r.get("id") == args.reader]
        if not targets:
            print(f"No matching reader '{args.reader}' in config.yaml.")
            return 1
        for r_cfg in targets:
            r_id = r_cfg["id"]
            k_email = r_cfg.get("kindle_email")
            if not k_email:
                print(f"Skipping {r_id}: no kindle_email set.")
                continue
            r_epub = EDITIONS_DIR / f"morning-gazette-{target_date}-{r_id}.epub"
            if not r_epub.exists():
                r_ed = build_reader_edition(base_ed, r_cfg, config)
                save_structured_edition(r_ed, EDITIONS_DIR, reader_id=r_id)
                build_epub_from_edition(r_ed, r_epub)
            status = send_epub_to_kindle(
                r_epub,
                k_email,
                r_cfg.get("name", r_id),
                sender_email=r_cfg.get("gmail_address") or None,
                dry_run=args.dry_run,
            )
            print(status)
        return 0

    if args.command == "epub":
        from .dashboard import EDITIONS_DIR, _ensure_epub, list_editions
        from .epub_builder import build_mobi_from_epub, find_ebook_convert

        target = args.date or (list_editions()[0] if list_editions() else None)
        if not target:
            print("No editions found to convert.")
            return 1
        epub_path = _ensure_epub(target)
        if not epub_path:
            print(f"Edition {target} not found.")
            return 1
        print(f"Built EPUB: {epub_path}")
        if find_ebook_convert():
            mobi_path = build_mobi_from_epub(epub_path, epub_path.with_suffix(".mobi"))
            print(f"Built KF8 MOBI: {mobi_path}")
        return 0

    if args.command == "serve":
        from .dashboard import run_dashboard

        run_dashboard(host=args.host, port=args.port)
        return 0

    if args.command == "printers":
        print(list_printers())
        return 0

    if args.command == "schedule":
        config = load_config(args.config)
        if args.action == "install":
            plist = install_schedule(config)
            mode = "generate & print" if config.auto_print else "generate PDF only"
            print(f"Installed daily schedule ({config.schedule_hour:02d}:{config.schedule_minute:02d}, {mode}).")
            print(f"LaunchAgent: {plist}")
            return 0
        if args.action == "once":
            hh, mm = config.schedule_hour, config.schedule_minute
            if args.time:
                hh, mm = (int(x) for x in args.time.split(":", 1))
            now = dt.datetime.now()
            target = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if target <= now:
                target += dt.timedelta(days=1)
            plist = install_one_time_schedule(config, target)
            print(f"Installed ONE-TIME print for {target.strftime('%A, %B %-d at %-I:%M %p')}.")
            print(f"LaunchAgent: {plist} (auto-removes after running)")
            return 0
        if args.action == "uninstall":
            removed = uninstall_schedule()
            print("Schedule removed." if removed else "No schedule was installed.")
            return 0
        print(schedule_status())
        return 0

    if args.command == "generate":
        import json as _json

        target_date = _parse_date(args.date)
        html_path, pdf_path, json_path, epub_path, mobi_path, ai_used = build_edition(
            args.config,
            target_date,
            digital_only=args.digital_only,
            audio_style=args.audio_style,
        )
        mode = "Gemini AI + Public Feeds" if ai_used else "Public Feeds + Extracted Article Summaries"
        llm_calls_str = ""
        try:
            ed_data = _json.loads(json_path.read_text(encoding="utf-8"))
            if "llm_call_count" in ed_data:
                llm_calls_str = f", llm_call_count={ed_data['llm_call_count']}"
        except Exception:
            pass
        print(f"Done! ({mode}{llm_calls_str})")
        print(f"  JSON: {json_path}")
        print(f"  EPUB: {epub_path}")
        if mobi_path:
            print(f"  MOBI: {mobi_path}")
        if pdf_path:
            print(f"  PDF:  {pdf_path}")
        if html_path:
            print(f"  HTML: {html_path}")
        if args.open and pdf_path:
            subprocess.run(["open", str(pdf_path)], check=False)
        return 0

    if args.command == "print":
        config = load_config(args.config)
        if args.pdf:
            pdf_path = Path(args.pdf)
        else:
            target_date = _parse_date(args.date)
            _, pdf_path, _, _, _, _ = build_edition(args.config, target_date, digital_only=False)
            assert pdf_path is not None

        cmd = print_pdf(pdf_path, config, dry_run=args.dry_run)
        if args.dry_run:
            print("Dry run — would execute:")
            print("  " + " ".join(cmd))
        else:
            print(f"Sent to printer `{config.printer_name}` (duplex={config.duplex}, grayscale={config.grayscale}):")
            print(f"  {pdf_path}")
        return 0

    return 0


if __name__ == "__main__":
    sys.exit(main())
