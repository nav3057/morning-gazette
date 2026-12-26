"""Optional Gemini AI editor for personalized summaries, original stories, and jokes."""

from __future__ import annotations

import datetime as dt
import json
import re
from typing import Any

from .config import GazetteConfig
from .fetchers import Joke, NewsItem, ShortStory, WeatherData
from .puzzles import Brainteaser


def _extract_json(text: str) -> dict[str, Any]:
    """Parse JSON even if wrapped in markdown code fences."""
    cleaned = text.strip()
    match = re.search(r"```(?:json)?\s*(\{.*\})\s*```", cleaned, re.DOTALL)
    if match:
        cleaned = match.group(1)
    return json.loads(cleaned)


def enrich_with_gemini(
    config: GazetteConfig,
    target_date: dt.date,
    weather: WeatherData,
    secondary_weather: WeatherData | None,
    news_by_topic: dict[str, list[NewsItem]],
    stocks_news: list[NewsItem],
    stock_quotes: list[Any],
    india_news: list[NewsItem],
    fallback_story: ShortStory,
    fallback_jokes: list[Joke],
    fallback_brainteaser: Brainteaser,
) -> dict[str, Any]:
    """Enhance the edition using Gemini (`google-genai`), with graceful fallback."""
    default_brief = _build_fallback_brief(
        config, weather, secondary_weather, news_by_topic, stocks_news, stock_quotes, india_news
    )

    if not config.ai_enabled or not config.gemini_api_key:
        return {
            "ai_used": False,
            "editors_brief": default_brief,
            "story": fallback_story,
            "jokes": fallback_jokes,
            "brainteaser": fallback_brainteaser,
            "morning_prompt": _default_morning_prompt(target_date),
        }

    headlines_blob = []
    for cat, items in news_by_topic.items():
        for it in items[:3]:
            headlines_blob.append(f"[{cat}] {it.title} ({it.source}): {it.summary}")

    stocks_blob = [f"[Stocks] {s.title}" for s in stocks_news[:3]]
    watch_sym = next((s for s in (config.stocks_watchlist or []) if not s.startswith("^")), None)
    watch_q = next((q for q in stock_quotes if q.symbol == watch_sym), None) if watch_sym else None
    watch_note = f"{watch_q.symbol} is at {watch_q.price} ({watch_q.change_pct})." if watch_q else ""

    city_label = weather.location.split(",")[0] if weather and weather.location else "your city"
    reader_ctx = f" (based in {weather.location})" if weather and weather.location else ""
    interests_str = ", ".join(config.interests) if config.interests else "general curiosity"
    prompt = f"""You are the warm, witty editor-in-chief of "{config.title}", a classic 2-page morning broadsheet printed for {config.reader_name}{reader_ctx} on {target_date.strftime('%A, %B %d, %Y')}.

Today's local weather in {weather.location}: {weather.current_temp}{weather.unit_symbol} ({weather.condition}), high {weather.high}{weather.unit_symbol}, low {weather.low}{weather.unit_symbol}. {watch_note}

Today's top fetched headlines:
{chr(10).join(headlines_blob[:14])}

Today's Stocks & Investing headlines:
{chr(10).join(stocks_blob)}

Reader's personalization:
- Story tone: {config.story_tone}
- Humor style: {config.humor_style}
- Interests: {interests_str}

Return ONLY valid JSON matching this exact structure (no extra commentary):
{{
  "editors_brief_headline": "An irresistible, punchy 6-10 word hook headline that makes {config.reader_name} want to read the whole paper",
  "editors_brief": "A lively, story-like 3-4 sentence opening hook (70-90 words) written directly for {config.reader_name} — start with a witty morning hook tied to {city_label}'s weather in {weather.unit_symbol}, weave together today's biggest industry/watchlist beat, a wild tech/world twist, and tease Page 2's Stocks & Investing watchlist, regional news, short story, and daily Sudoku.",
  "story": {{
    "title": "Charming 2-5 word title for an original short & sweet story",
    "paragraphs": [
      "Paragraph 1 (70-85 words)...",
      "Paragraph 2 (70-85 words)...",
      "Paragraph 3 (65-80 words, heartwarming or clever ending)..."
    ]
  }},
  "jokes": [
    {{"setup": "Short clean joke setup", "punchline": "Punchline"}},
    {{"setup": "Short clean joke setup", "punchline": "Punchline"}}
  ],
  "brainteaser": {{
    "question": "A clever 1-2 sentence morning riddle or logic puzzle",
    "answer": "Concise 1-sentence answer"
  }},
  "morning_prompt": "One thoughtful, upbeat 1-sentence reflection question for the day (under 18 words)."
}}"""

    try:
        from google import genai

        client = genai.Client(api_key=config.gemini_api_key)
        interaction = client.interactions.create(
            model=config.ai_model,
            input=prompt,
            store=False,
        )
        raw_text = interaction.output_text or ""
        data = _extract_json(raw_text)

        story_data = data.get("story") or {}
        paragraphs = [p.strip() for p in (story_data.get("paragraphs") or []) if p.strip()]
        story = (
            ShortStory(
                title=story_data.get("title", "A Morning Tale").strip(),
                byline=f"Written for {config.reader_name} • Morning Fiction",
                paragraphs=paragraphs[:3],
            )
            if len(paragraphs) >= 2
            else fallback_story
        )

        ai_jokes = [
            Joke(setup=j.get("setup", "").strip(), punchline=j.get("punchline", "").strip())
            for j in (data.get("jokes") or [])
            if j.get("setup")
        ]
        # Blend AI jokes with 1 fetched public joke
        combined_jokes = (ai_jokes[:2] + fallback_jokes[:1]) or fallback_jokes

        bt_data = data.get("brainteaser") or {}
        brainteaser = (
            Brainteaser(
                question=bt_data["question"].strip(),
                answer=bt_data["answer"].strip(),
            )
            if bt_data.get("question") and bt_data.get("answer")
            else fallback_brainteaser
        )

        return {
            "ai_used": True,
            "editors_brief": {
                "headline": (data.get("editors_brief_headline") or default_brief["headline"]).strip(),
                "body": (data.get("editors_brief") or default_brief["body"]).strip(),
            },
            "story": story,
            "jokes": combined_jokes[:3],
            "brainteaser": brainteaser,
            "morning_prompt": (data.get("morning_prompt") or _default_morning_prompt(target_date)).strip(),
        }
    except Exception as exc:
        print(f"[morning-gazette] Gemini AI skipped ({exc}); using public feeds & curated anthology.")
        return {
            "ai_used": False,
            "editors_brief": default_brief,
            "story": fallback_story,
            "jokes": fallback_jokes,
            "brainteaser": fallback_brainteaser,
            "morning_prompt": _default_morning_prompt(target_date),
        }


def _build_fallback_brief(
    config: GazetteConfig,
    weather: WeatherData,
    secondary_weather: WeatherData | None,
    news_by_topic: dict[str, list[NewsItem]],
    stocks_news: list[NewsItem],
    stock_quotes: list[Any],
    india_news: list[NewsItem],
) -> dict[str, str]:
    def _first(keyword: str) -> NewsItem | None:
        for cat, items in news_by_topic.items():
            if keyword.lower() in cat.lower() and items:
                return items[0]
        return None

    def _short(title: str, max_len: int = 86) -> str:
        t = title.rstrip("….").strip()
        if len(t) <= max_len:
            return t
        return t[:max_len].rsplit(" ", 1)[0].rstrip(" ,;:-") + "…"

    semi = next(
        (
            items[0]
            for cat, items in news_by_topic.items()
            if "semi" in cat.lower() and "research" not in cat.lower() and items
        ),
        None,
    )
    research = _first("semiconductor research")
    tech = _first("tech")
    world = _first("world")
    science = _first("science")
    stock_top = stocks_news[0] if stocks_news else None
    india_top = india_news[0] if india_news else None
    watch_sym = next((s for s in (config.stocks_watchlist or []) if not s.startswith("^")), None)
    watch_q = next((q for q in stock_quotes if q.symbol == watch_sym), None) if watch_sym else None

    is_c = weather.unit_symbol == "°C"
    cool_cut, warm_cut = (11, 24) if is_c else (52, 74)
    vibe = (
        "crisp"
        if weather.current_temp < cool_cut
        else ("warm" if weather.current_temp > warm_cut else "pleasant")
    )

    secondary_note = (
        f" — while back in {secondary_weather.location}, it's {secondary_weather.current_temp}{secondary_weather.unit_symbol} "
        f"({secondary_weather.condition.lower()}, high {secondary_weather.high}{secondary_weather.unit_symbol})"
        if secondary_weather
        else ""
    )

    parts = [
        f"Grab your coffee, {config.reader_name} — it's a {vibe} {weather.current_temp}{weather.unit_symbol} "
        f"morning in {weather.location} heading to {weather.high}{weather.unit_symbol}{secondary_note}."
    ]
    if semi:
        watch_bit = f" ({watch_q.symbol} {watch_q.price}, {watch_q.change_pct})" if watch_q else ""
        parts.append(f"On the work & semiconductor desk{watch_bit}: {_short(semi.title)}.")
    if research:
        parts.append(f"In chip research, {_short(research.title)}.")
    if stock_top:
        parts.append(f"Across markets, {_short(stock_top.title)}.")
    if tech and world:
        parts.append(f"In tech and world affairs, {_short(tech.title, 72)} — while {_short(world.title, 72)}.")
    if science:
        parts.append(f"In science & nature, {_short(science.title, 76)}.")

    local_label = (
        f"Marathi & {config.marathi_local_city} local briefs"
        if config.marathi_news_enabled and config.marathi_local_city
        else ("regional local briefs" if config.marathi_news_enabled else "regional updates")
    )
    if india_top:
        parts.append(
            f"Turn the page for India news ({_short(india_top.title, 62)}), {local_label}, and today's rotating puzzle & story desk."
        )
    else:
        parts.append(
            f"Turn the page for regional news, {local_label}, and today's rotating puzzle & story desk."
        )

    sec_city_short = secondary_weather.location.split(",")[0].strip() if secondary_weather and secondary_weather.location else ""
    if semi and sec_city_short:
        headline = f"Semis, Research, Markets & {sec_city_short}: Your {weather.location.split(',')[0]} Morning Briefing"
    elif semi:
        headline = f"Semis, Research & Markets: Your {weather.location.split(',')[0]} Morning Briefing"
    else:
        headline = f"Good Morning, {config.reader_name}: Today's Full Briefing"
    return {
        "headline": headline,
        "body": " ".join(parts),
    }


def _default_morning_prompt(target_date: dt.date) -> str:
    prompts = [
        "What is one small thing that would make today feel like a win?",
        "Who is someone you'd enjoy sending a quick, unexpected hello to today?",
        "What are you most curious to learn or tinker with today?",
        "What's one distraction you can happily skip this morning?",
        "What's a small joy from yesterday worth carrying into today?",
        "If today had a newspaper headline of its own, what would you want it to say?",
        "What single task, once finished, will make the rest of the day feel lighter?",
    ]
    return prompts[target_date.weekday() % len(prompts)]
