"""Free public API & RSS fetchers for The Morning Gazette."""

from __future__ import annotations

import datetime as dt
import html
import re
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any

import feedparser
import httpx

from .config import GazetteConfig
from .registry import (
    SourceFeed,
    get_auxiliary_feeds,
    is_source_full_text_allowed,
    load_sources_registry,
)

USER_AGENT = "MorningGazette/0.1 (+https://local.morning-gazette)"
HTTP_TIMEOUT = 10.0

WMO_CODES: dict[int, tuple[str, str]] = {
    0: ("Clear Skies", "sun"),
    1: ("Mainly Clear", "sun"),
    2: ("Partly Cloudy", "partly_cloudy"),
    3: ("Overcast", "cloud"),
    45: ("Foggy", "fog"),
    48: ("Rime Fog", "fog"),
    51: ("Light Drizzle", "rain"),
    53: ("Drizzle", "rain"),
    55: ("Heavy Drizzle", "rain"),
    61: ("Light Rain", "rain"),
    63: ("Rain", "rain"),
    65: ("Heavy Rain", "rain"),
    71: ("Light Snow", "snow"),
    73: ("Snow", "snow"),
    75: ("Heavy Snow", "snow"),
    80: ("Rain Showers", "rain"),
    81: ("Showers", "rain"),
    82: ("Heavy Showers", "rain"),
    95: ("Thunderstorm", "storm"),
    96: ("Storm & Hail", "storm"),
    99: ("Severe Storm", "storm"),
}


@dataclass
class WeatherDay:
    label: str
    high: int
    low: int
    condition: str
    icon: str
    precip_pct: int


@dataclass
class WeatherData:
    location: str
    unit_symbol: str
    current_temp: int
    feels_like: int
    high: int
    low: int
    condition: str
    icon: str
    precip_pct: int
    sunrise: str
    sunset: str
    forecast: list[WeatherDay] = field(default_factory=list)


@dataclass
class NewsItem:
    title: str
    summary: str
    source: str
    category: str
    url: str = ""
    tier: str = "tier_2_trade"
    full_text_allowed: bool = True
    content_type: str = "article"
    published_at: str = ""
    podcast_brief: dict[str, Any] | None = None


@dataclass
class StockQuote:
    symbol: str
    label: str
    price: str
    change_pct: str
    is_up: bool


@dataclass
class HistoryEvent:
    year: int
    text: str


@dataclass
class WordOfTheDay:
    word: str
    part_of_speech: str
    pronunciation: str
    definition: str
    example: str


@dataclass
class Quote:
    text: str
    author: str


@dataclass
class Joke:
    setup: str
    punchline: str = ""


@dataclass
class ShortStory:
    title: str
    byline: str
    paragraphs: list[str]


WORDS_OF_THE_DAY: list[WordOfTheDay] = [
    WordOfTheDay("Apricity", "noun", "uh-PRIS-ih-tee", "The warmth of the sun in winter.", "She lingered by the window, soaking in the morning apricity with her mug of coffee."),
    WordOfTheDay("Sonder", "noun", "SON-der", "The realization that each passerby is living a life as vivid and complex as your own.", "Watching commuters from the café window sparked a quiet moment of sonder."),
    WordOfTheDay("Vellichor", "noun", "VEL-ih-kor", "The strange wistfulness of used bookstores, filled with thousands of old books.", "Stepping into the corner bookshop, he was immediately wrapped in vellichor."),
    WordOfTheDay("Petrichor", "noun", "PET-rih-kor", "The pleasant, earthy scent produced when rain falls on dry soil.", "After a week of clear skies, the morning drizzle brought a wave of petrichor."),
    WordOfTheDay("Redamancy", "noun", "RED-uh-man-see", "The act of loving the one who loves you; a love returned in full.", "The old couple's easy laughter over breakfast was pure redamancy."),
    WordOfTheDay("Komorebi", "noun", "ko-mo-REH-bee", "Sunlight filtering delicately through the leaves of trees.", "The trail glowed with dappled komorebi as the morning breeze stirred the canopy."),
    WordOfTheDay("Eudaimonia", "noun", "yoo-dy-MOH-nee-uh", "A state of deep flourishing, purpose, and well-being.", "Small daily rituals—a walk, a good read, a warm cup—often build eudaimonia."),
    WordOfTheDay("Psithurism", "noun", "SITH-yoo-riz-um", "The sound of wind rustling through trees and leaves.", "Only birdsong and gentle psithurism broke the early morning quiet."),
    WordOfTheDay("Halcyon", "adjective", "HAL-see-un", "Denoting a period of time in the past that was idyllically happy and peaceful.", "They traded stories of halcyon summers spent biking down to the lake."),
    WordOfTheDay("Serendipity", "noun", "ser-en-DIP-ih-tee", "The occurrence of finding valuable or delightful things by chance.", "Discovering a forgotten twenty-dollar bill in a winter coat felt like pure serendipity."),
    WordOfTheDay("Mellifluous", "adjective", "muh-LIF-loo-us", "Sweet or musical; pleasant and smooth to hear.", "The cellist's mellifluous notes drifted out into the courtyard."),
    WordOfTheDay("Ineffable", "adjective", "in-EF-uh-bul", "Too great or wondrous to be expressed or described in words.", "Watching the sunrise turn the clouds gold brought an ineffable sense of calm."),
    WordOfTheDay("Quixotic", "adjective", "kwik-SOT-ik", "Exceedingly idealistic; delightfully impractical and imaginative.", "His quixotic plan to map every neighborhood bakery ended up uniting the whole block."),
    WordOfTheDay("Resplendent", "adjective", "rih-SPLEN-dent", "Attractive and impressive through being richly colorful or splendid.", "The autumn maples stood resplendent against the crisp morning sky."),
]

FALLBACK_QUOTES: list[Quote] = [
    Quote("How we spend our days is, of course, how we spend our lives.", "Annie Dillard"),
    Quote("Morning is an important time of day, because how you spend your morning can often tell you what kind of day you are going to have.", "Lemony Snicket"),
    Quote("The real voyage of discovery consists not in seeking new landscapes, but in having new eyes.", "Marcel Proust"),
    Quote("Simplicity is about subtracting the obvious and adding the meaningful.", "John Maeda"),
    Quote("Curiosity is the wick in the candle of learning.", "William Arthur Ward"),
    Quote("Every morning brings new potential, but if you dwell on the misfortunes of the day before, you tend to overlook tremendous opportunities.", "Harvey Mackay"),
    Quote("We are what we repeatedly do. Excellence, then, is not an act, but a habit.", "Will Durant"),
]

FALLBACK_JOKES: list[Joke] = [
    Joke("Why do programmers prefer dark mode?", "Because light attracts bugs."),
    Joke("I told my suitcase there will be no vacations this year.", "Now I'm dealing with emotional baggage."),
    Joke("What do you call a bear with no teeth?", "A gummy bear."),
    Joke("Why did the scarecrow win a Nobel Prize?", "Because he was outstanding in his field."),
    Joke("What's a cat's favorite color?", "Purr-ple."),
    Joke("Why don't scientists trust atoms?", "Because they make up everything."),
    Joke("I asked the librarian if the library had books on paranoia.", "She whispered, 'They're right behind you.'"),
    Joke("Why did the coffee file a police report?", "It got mugged."),
]

FALLBACK_STORIES: list[ShortStory] = [
    ShortStory(
        title="The 7:15 Regular",
        byline="Staff Fiction Desk",
        paragraphs=[
            "Every Tuesday morning at 7:15, a ginger tabby named Marmalade sat outside Rao's corner bakery and stared with dignified patience at the glass door. Nobody owned Marmalade, or rather, the whole street owned him in shifting custody. He never meowed, never scratched, and never begged—he simply arrived on schedule, tail curled neatly around his paws, as if inspecting the neighborhood's punctuality.",
            "Rao, who opened the ovens at five, always set aside one tiny, slightly misshapen brioche roll on a saucer just behind the step. Over the months, other early risers began timing their walks to catch the ceremony. A retired violinist brought a thermos of chai; a software engineer paused her morning run to scratch behind Marmalade's notched ear; a sleepy high-schooler sketched him on the back of math homework.",
            "One rainy Thursday, Marmalade did not appear. By 7:25, four strangers stood under umbrellas outside the bakery, trading worried glances and learning each other's names for the first time. Five minutes later, Marmalade trotted down the alley—dry, unbothered, and escorting a tiny soaked kitten half his size. Rao laughed, fetched a second saucer, and the four neighbors decided that rainy Thursdays were as good a reason as any to share a pot of coffee together.",
        ],
    ),
    ShortStory(
        title="The Clockmaker's Extra Minute",
        byline="Staff Fiction Desk",
        paragraphs=[
            "In a narrow shop wedged between a tailor and a flower stall, old Mr. Lin repaired watches that everyone else had given up on. His workbench looked like the cockpit of a miniature spaceship: brass gears smaller than sesame seeds, tiny screwdrivers lined up like soldiers, and a warm brass lamp that cast a pool of amber light across his spectacles.",
            "Customers often noticed something peculiar after picking up a watch from Mr. Lin. No matter how accurately he regulated the balance wheel, every timepiece left his shop running exactly one minute fast. When a brisk young banker pointed this out one morning, expecting a quick adjustment, Mr. Lin simply smiled and polished the crystal with a square of chamois.",
            "'Everyone in this city,' Mr. Lin said softly, 'runs three minutes behind their own life. If I gave you the exact time, you would spend your days sprinting after trains and apologizing at doors.' He handed the watch back across the counter. 'Keep the extra minute. Spend it looking up at the clouds, or holding a door, or taking one unhurried breath before you walk into a room.' The banker glanced at his wrist, paused, and for the first time all week, walked out of the shop without checking his phone.",
        ],
    ),
    ShortStory(
        title="The Bench With Two Views",
        byline="Staff Fiction Desk",
        paragraphs=[
            "At the crest of Cedar Hill stood a weathered wooden bench facing east toward the harbor. Most hikers stopped there for a quick photo of the sunrise, caught their breath, and headed straight back down. Only Maya, who walked the hill before work every morning, had noticed the small brass plaque bolted to the backrest—facing the wrong way, toward the quiet pine woods behind the trail.",
            "Curiosity finally won on a crisp Friday morning. Instead of sitting facing the water, Maya turned around, rested her elbows on the top slat, and looked into the trees. At first there was nothing to see except bark and shadows. Then her eyes adjusted: a red-tailed hawk sat motionless on a dead branch twenty feet away, shafts of pale light were rising like mist from the ferns, and a tiny creek she had never heard before threaded over mossy stones.",
            "She leaned down to read the worn engraving on the brass plate. It said only: 'For everyone who remembers to turn around.' On her walk back down the hill, Maya passed three joggers racing toward the summit. She smiled to herself, already looking forward to tomorrow morning's second view.",
        ],
    ),
]


CLICKBAIT_PATTERNS = re.compile(
    r"("
    r"here['’]?s (why|the catch|what it could mean|what you need|how|what .+ really means|what they found)|"
    r"forget the hyperbole|"
    r"what you should know|"
    r"what is going on with|"
    r"what moved .+ stock|"
    r"who gets it and when|"
    r"is .+ (undervalued|overvalued|outperforming|a buy|worth|headed)|"
    r"could be \d+% (overvalued|undervalued)|"
    r"can .+ stock hit|"
    r"don['’]?t let this happen|"
    r"you won['’]?t believe|"
    r"stock price and data|"
    r"stock quote price|"
    r"symbol__|"
    r"is hiring|"
    r"top \d+ headlines|"
    r"टॉप \d+ हेडलाईन्स|"
    r"काय आहे कारण\?|"
    r"जाणून घ्या"
    r")",
    re.IGNORECASE,
)

CLICKBAIT_SUMMARY_PATTERNS = re.compile(
    r"(here['’]?s what they found|here['’]?s why|click here|read more|see post|archive submissions index)",
    re.IGNORECASE,
)


def _is_clickbait_or_non_standalone(title: str, summary: str) -> bool:
    """Reject gotcha/clickbait or cryptic headlines that convey no message in print."""
    if not title or CLICKBAIT_PATTERNS.search(title):
        return True
    if summary and CLICKBAIT_SUMMARY_PATTERNS.search(summary):
        return True
    # Reject mystery questions unless they have a substantial explanatory summary
    if title.strip().endswith("?") and len(summary) < 60:
        return True
    # Reject cryptic ultra-short titles that have no explanatory summary
    if not summary and len(title.split()) < 6:
        return True
    return False


def _clean_text(raw: str, max_chars: int = 210, two_sentences: bool = False) -> str:
    """Strip HTML tags, raw URLs, broken stubs, and trim cleanly to 1-2 complete sentences."""
    if not raw:
        return ""
    text = re.sub(r"<[^>]+>", " ", raw)
    text = html.unescape(text)
    # Strip raw URLs inside summaries (e.g. HN RSS links)
    text = re.sub(r"https?://\S+", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    # Strip boilerplate NASA prefixes ("Description ...", "Summary ...") and WP footer
    text = re.sub(r"^(Description|Summary)\s+", "", text)
    text = re.sub(r"\s*The post\b.*$", "", text, flags=re.IGNORECASE).strip()
    if two_sentences:
        # Avoid splitting on common abbreviations like Mr., Mrs., Dr., U.S., St.
        protected = re.sub(r"\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|U\.S|U\.K)\.", r"\1<DOT>", text)
        sents = re.split(r"(?<=[.!?])\s+", protected)
        sents = [s.replace("<DOT>", ".") for s in sents if s.strip()]
        picked = ""
        for s in sents[:2]:
            candidate = f"{picked} {s}".strip() if picked else s
            if len(candidate) <= max_chars:
                picked = candidate
            elif not picked:
                picked = s[:max_chars].rsplit(" ", 1)[0].rstrip(" ,;:-") + "…"
                break
            else:
                break
        # Reject tiny broken stubs like "Mr." or "File image of..."
        if len(picked) < 28 or picked.lower().startswith("file image"):
            return ""
        return picked
    if len(text) <= max_chars:
        return text
    trimmed = text[:max_chars].rsplit(" ", 1)[0].rstrip(" ,;:-")
    return trimmed + "…"


def _resolve_location(city: str, client: httpx.Client) -> tuple[str, float, float]:
    """Resolve city name (or 'auto' via IP) to (display_name, lat, lon)."""
    if city.lower() == "auto":
        try:
            resp = client.get("https://ipapi.co/json/")
            if resp.status_code == 200:
                d = resp.json()
                if d.get("latitude") and d.get("longitude"):
                    label = ", ".join(p for p in [d.get("city"), d.get("region_code")] if p)
                    return label or "Local Area", float(d["latitude"]), float(d["longitude"])
        except Exception:
            pass
        try:
            resp = client.get("http://ip-api.com/json/")
            if resp.status_code == 200:
                d = resp.json()
                if d.get("status") == "success":
                    label = ", ".join(p for p in [d.get("city"), d.get("region")] if p)
                    return label or "Local Area", float(d["lat"]), float(d["lon"])
        except Exception:
            pass
        return "San Francisco, CA", 37.7749, -122.4194

    try:
        resp = client.get(
            "https://geocoding-api.open-meteo.com/v1/search",
            params={"name": city, "count": 1, "language": "en", "format": "json"},
        )
        if resp.status_code == 200:
            results = resp.json().get("results") or []
            if results:
                r = results[0]
                label = ", ".join(p for p in [r.get("name"), r.get("admin1")] if p)
                return label or city, float(r["latitude"]), float(r["longitude"])
    except Exception:
        pass
    return city, 37.7749, -122.4194


def fetch_weather_for_coords(
    location: str, lat: float, lon: float, units: str = "celsius"
) -> WeatherData:
    """Fetch current weather + 3-day outlook for explicit coordinates via Open-Meteo."""
    unit_param = "celsius" if units.lower().startswith("c") else "fahrenheit"
    unit_symbol = "°C" if unit_param == "celsius" else "°F"
    try:
        with httpx.Client(timeout=HTTP_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
            resp = client.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": lat,
                    "longitude": lon,
                    "current": "temperature_2m,apparent_temperature,weather_code",
                    "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset",
                    "temperature_unit": unit_param,
                    "timezone": "auto",
                    "forecast_days": 4,
                },
            )
            resp.raise_for_status()
            data = resp.json()

        cur = data["current"]
        daily = data["daily"]
        cur_cond, cur_icon = WMO_CODES.get(int(cur.get("weather_code", 0)), ("Clear", "sun"))

        def fmt_time(iso: str) -> str:
            try:
                return dt.datetime.fromisoformat(iso).strftime("%-I:%M %p")
            except Exception:
                return iso[-5:]

        forecast: list[WeatherDay] = []
        for i in range(1, min(4, len(daily["time"]))):
            d_obj = dt.date.fromisoformat(daily["time"][i])
            cond, icon = WMO_CODES.get(int(daily["weather_code"][i]), ("Fair", "partly_cloudy"))
            forecast.append(
                WeatherDay(
                    label=d_obj.strftime("%a"),
                    high=round(daily["temperature_2m_max"][i]),
                    low=round(daily["temperature_2m_min"][i]),
                    condition=cond,
                    icon=icon,
                    precip_pct=int(daily["precipitation_probability_max"][i] or 0),
                )
            )

        return WeatherData(
            location=location,
            unit_symbol=unit_symbol,
            current_temp=round(cur["temperature_2m"]),
            feels_like=round(cur["apparent_temperature"]),
            high=round(daily["temperature_2m_max"][0]),
            low=round(daily["temperature_2m_min"][0]),
            condition=cur_cond,
            icon=cur_icon,
            precip_pct=int(daily["precipitation_probability_max"][0] or 0),
            sunrise=fmt_time(daily["sunrise"][0]),
            sunset=fmt_time(daily["sunset"][0]),
            forecast=forecast,
        )
    except Exception:
        return WeatherData(
            location=location,
            unit_symbol=unit_symbol,
            current_temp=22 if unit_param == "celsius" else 72,
            feels_like=22 if unit_param == "celsius" else 72,
            high=28 if unit_param == "celsius" else 82,
            low=16 if unit_param == "celsius" else 61,
            condition="Weather Offline",
            icon="partly_cloudy",
            precip_pct=0,
            sunrise="6:45 AM",
            sunset="6:00 PM",
            forecast=[],
        )


def fetch_weather(config: GazetteConfig) -> WeatherData:
    """Fetch primary weather from Open-Meteo (free, no key)."""
    if config.latitude is not None and config.longitude is not None:
        loc = config.city if config.city and config.city != "auto" else "San Jose, CA"
        return fetch_weather_for_coords(loc, float(config.latitude), float(config.longitude), config.units)
    try:
        with httpx.Client(timeout=HTTP_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
            location, lat, lon = _resolve_location(config.city, client)
        return fetch_weather_for_coords(location, lat, lon, config.units)
    except Exception:
        return fetch_weather_for_coords(config.city or "Local", 37.3918, -121.8796, config.units)


def fetch_secondary_weather(config: GazetteConfig) -> WeatherData | None:
    """Fetch secondary city weather (e.g. Sangli, IN)."""
    if not config.secondary_city or config.secondary_latitude is None or config.secondary_longitude is None:
        return None
    return fetch_weather_for_coords(
        config.secondary_city,
        float(config.secondary_latitude),
        float(config.secondary_longitude),
        config.units,
    )


def _fetch_single_feed(
    name: str,
    url: str,
    category: str,
    max_summary: int = 550,
    tier: str = "tier_2_trade",
    full_text_allowed: bool = True,
    max_items: int = 8,
) -> list[NewsItem]:
    items: list[NewsItem] = []
    try:
        with httpx.Client(
            timeout=HTTP_TIMEOUT, follow_redirects=True, headers={"User-Agent": USER_AGENT}
        ) as client:
            resp = client.get(url)
            resp.raise_for_status()
            parsed = feedparser.parse(resp.text)
        is_gnews = "news.google.com/rss" in url
        for entry in parsed.entries[:14]:
            raw_title = entry.get("title", "")
            source_name = name
            if is_gnews and " - " in raw_title:
                head, tail = raw_title.rsplit(" - ", 1)
                if 2 <= len(tail) <= 45:
                    raw_title = head
                    source_name = tail.strip()
            title = _clean_text(raw_title, max_chars=115)
            raw_summary = entry.get("summary") or entry.get("description") or ""
            # Google News RSS and Hacker News RSS descriptions are just link boilerplate
            if is_gnews or (
                "article url:" in raw_summary.lower() and "comments url:" in raw_summary.lower()
            ):
                summary = ""
            else:
                summary = _clean_text(raw_summary, max_chars=max_summary, two_sentences=False)
            if _is_clickbait_or_non_standalone(title, summary):
                continue
            item_full_text = is_source_full_text_allowed(source_name, full_text_allowed)
            items.append(
                NewsItem(
                    title=title,
                    summary=summary,
                    source=source_name,
                    category=category,
                    url=entry.get("link", ""),
                    tier=tier,
                    full_text_allowed=item_full_text,
                    content_type="article",
                    published_at=str(entry.get("published") or entry.get("updated") or ""),
                )
            )
            if len(items) >= max_items:
                break
    except Exception:
        pass
    return items


def _fetch_arxiv_feed(feed: SourceFeed, category: str, max_summary: int = 650) -> list[NewsItem]:
    """Fetch recent primary research papers from arXiv Atom API (free, no key)."""
    items: list[NewsItem] = []
    try:
        with httpx.Client(timeout=HTTP_TIMEOUT, follow_redirects=True, headers={"User-Agent": USER_AGENT}) as client:
            resp = client.get(
                "https://export.arxiv.org/api/query",
                params={
                    "search_query": feed.query,
                    "sortBy": "submittedDate",
                    "sortOrder": "descending",
                    "max_results": max(feed.max_results, 4),
                },
            )
            resp.raise_for_status()
            parsed = feedparser.parse(resp.text)
        for entry in parsed.entries[: feed.max_results]:
            title = _clean_text(re.sub(r"\s+", " ", entry.get("title") or ""), max_chars=125)
            abstract = _clean_text(re.sub(r"\s+", " ", entry.get("summary") or ""), max_chars=max_summary)
            if not title or not abstract:
                continue
            authors = [a.get("name", "") for a in (entry.get("authors") or []) if a.get("name")]
            author_note = f"{authors[0]} et al." if len(authors) > 1 else (authors[0] if authors else "")
            summary = f"[{author_note}] {abstract}" if author_note else abstract
            items.append(
                NewsItem(
                    title=title,
                    summary=summary,
                    source=feed.name,
                    category=category,
                    url=entry.get("link", ""),
                    tier=feed.tier,
                    full_text_allowed=True,
                    content_type="paper",
                    published_at=str(entry.get("published") or ""),
                )
            )
    except Exception:
        pass
    return items


def _fetch_biorxiv_feed(feed: SourceFeed, category: str, max_summary: int = 650) -> list[NewsItem]:
    """Fetch recent preprints from bioRxiv REST API (free, no key)."""
    items: list[NewsItem] = []
    try:
        end = dt.date.today()
        start = end - dt.timedelta(days=10)
        with httpx.Client(timeout=HTTP_TIMEOUT, follow_redirects=True, headers={"User-Agent": USER_AGENT}) as client:
            resp = client.get(f"https://api.biorxiv.org/details/biorxiv/{start.isoformat()}/{end.isoformat()}/0")
            resp.raise_for_status()
            collection = resp.json().get("collection") or []
        q = feed.query.lower()
        matching = [c for c in collection if q and q in str(c.get("category") or "").lower()]
        pool_items = matching if matching else collection
        for row in pool_items[: feed.max_results]:
            title = _clean_text(row.get("title") or "", max_chars=125)
            abstract = _clean_text(row.get("abstract") or "", max_chars=max_summary)
            doi = str(row.get("doi") or "").strip()
            ver = str(row.get("version") or "1").strip()
            if not title or not abstract:
                continue
            url = f"https://www.biorxiv.org/content/{doi}v{ver}" if doi else ""
            cat_tag = str(row.get("category") or "").title()
            items.append(
                NewsItem(
                    title=title,
                    summary=f"[{cat_tag}] {abstract}" if cat_tag else abstract,
                    source=feed.name,
                    category=category,
                    url=url,
                    tier=feed.tier,
                    full_text_allowed=True,
                    content_type="paper",
                    published_at=str(row.get("date") or ""),
                )
            )
    except Exception:
        pass
    return items


def _fetch_pubmed_feed(feed: SourceFeed, category: str, max_summary: int = 650) -> list[NewsItem]:
    """Fetch recent abstracts from NCBI PubMed E-utilities (free, no key)."""
    items: list[NewsItem] = []
    try:
        with httpx.Client(timeout=HTTP_TIMEOUT, follow_redirects=True, headers={"User-Agent": USER_AGENT}) as client:
            r_search = client.get(
                "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi",
                params={
                    "db": "pubmed",
                    "term": feed.query,
                    "retmode": "json",
                    "retmax": max(feed.max_results, 3),
                    "sort": "pub_date",
                },
            )
            r_search.raise_for_status()
            pmids = (r_search.json().get("esearchresult") or {}).get("idlist") or []
            if not pmids:
                return []
            r_fetch = client.get(
                "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi",
                params={"db": "pubmed", "id": ",".join(pmids), "retmode": "xml"},
            )
            r_fetch.raise_for_status()
        root = ET.fromstring(r_fetch.text)
        for art in root.findall(".//PubmedArticle")[: feed.max_results]:
            pmid = (art.findtext(".//MedlineCitation/PMID") or "").strip()
            raw_title = "".join(art.find(".//ArticleTitle").itertext()) if art.find(".//ArticleTitle") is not None else ""
            title = _clean_text(raw_title, max_chars=125)
            abs_parts = ["".join(el.itertext()).strip() for el in art.findall(".//Abstract/AbstractText")]
            abstract = _clean_text(" ".join(p for p in abs_parts if p), max_chars=max_summary)
            journal = (art.findtext(".//Journal/Title") or "").strip()
            if not title:
                continue
            items.append(
                NewsItem(
                    title=title,
                    summary=abstract or f"Published in {journal}." if journal else "",
                    source=f"PubMed ({journal})" if journal else feed.name,
                    category=category,
                    url=f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/" if pmid else "",
                    tier=feed.tier,
                    full_text_allowed=True,
                    content_type="paper",
                    published_at=(art.findtext(".//PubDate/Year") or "").strip(),
                )
            )
    except Exception:
        pass
    return items


def _reconstruct_openalex_abstract(inverted_index: dict[str, list[int]] | None) -> str:
    if not isinstance(inverted_index, dict) or not inverted_index:
        return ""
    pos_map: dict[int, str] = {}
    for word, positions in inverted_index.items():
        if not isinstance(positions, list):
            continue
        for pos in positions:
            if isinstance(pos, int) and 0 <= pos < 2000:
                pos_map[pos] = word
    if not pos_map:
        return ""
    return " ".join(pos_map[i] for i in sorted(pos_map))


def _fetch_openalex_feed(feed: SourceFeed, category: str, max_summary: int = 650) -> list[NewsItem]:
    items: list[NewsItem] = []
    try:
        with httpx.Client(
            timeout=15,
            follow_redirects=True,
            headers={"User-Agent": "MorningGazette/1.0 (mailto:noreply@example.com)"},
        ) as client:
            resp = client.get(
                "https://api.openalex.org/works",
                params={
                    "filter": feed.query,
                    "sort": "publication_date:desc",
                    "per-page": max(feed.max_results, 4),
                    "select": "id,doi,title,publication_date,primary_location,open_access,abstract_inverted_index",
                },
            )
            resp.raise_for_status()
            results = resp.json().get("results") or []
        for work in results[: feed.max_results]:
            title = _clean_text(str(work.get("title") or ""), max_chars=140)
            if not title:
                continue
            src = ((work.get("primary_location") or {}).get("source") or {}).get("display_name") or feed.name
            abstract = _clean_text(
                _reconstruct_openalex_abstract(work.get("abstract_inverted_index")),
                max_chars=max_summary,
            )
            oa_url = (work.get("open_access") or {}).get("oa_url") or ""
            landing = (work.get("primary_location") or {}).get("landing_page_url") or ""
            doi = str(work.get("doi") or "")
            url = oa_url or landing or doi
            if not url:
                continue
            items.append(
                NewsItem(
                    title=title,
                    summary=abstract or f"Peer-reviewed paper published in {src}.",
                    source=str(src)[:78],
                    category=category,
                    url=url,
                    tier=feed.tier,
                    full_text_allowed=True,
                    content_type="paper",
                    published_at=str(work.get("publication_date") or ""),
                )
            )
    except Exception:
        pass
    return items


def _fetch_source_feed(feed: SourceFeed, category: str, max_summary: int = 550) -> list[NewsItem]:
    if feed.kind == "arxiv":
        return _fetch_arxiv_feed(feed, category, max_summary=max(max_summary, 650))
    if feed.kind == "biorxiv":
        return _fetch_biorxiv_feed(feed, category, max_summary=max(max_summary, 650))
    if feed.kind == "pubmed":
        return _fetch_pubmed_feed(feed, category, max_summary=max(max_summary, 650))
    if feed.kind == "openalex":
        return _fetch_openalex_feed(feed, category, max_summary=max(max_summary, 650))
    return _fetch_single_feed(
        feed.name,
        feed.url,
        category,
        max_summary=max_summary,
        tier=feed.tier,
        full_text_allowed=feed.full_text_allowed,
        max_items=feed.max_results,
    )


def fetch_news_by_topic(
    config: GazetteConfig,
    max_per_category: int = 20,
) -> tuple[dict[str, list[NewsItem]], dict[str, list[NewsItem]]]:
    """Fetch RSS + academic headlines concurrently from registries/sources.json."""
    topics_reg, _ = load_sources_registry()
    tasks: list[tuple[SourceFeed, str]] = []
    ordered_categories: list[str] = []

    for topic_key in config.topics:
        pack = topics_reg.get(topic_key)
        if pack:
            cat_label = pack.label
            if cat_label not in ordered_categories:
                ordered_categories.append(cat_label)
            for feed in pack.feeds:
                tasks.append((feed, cat_label))

    for cf in config.custom_feeds:
        cat_label = cf.get("category") or "Custom Feed"
        if cat_label not in ordered_categories:
            ordered_categories.append(cat_label)
        if cf.get("url"):
            tasks.append(
                (
                    SourceFeed(
                        id=f"custom_{len(tasks)}",
                        name=cf.get("name", "Custom"),
                        url=cf["url"],
                        kind="rss",
                        tier="tier_2_trade",
                        full_text_allowed=True,
                    ),
                    cat_label,
                )
            )

    by_cat_source: dict[str, list[list[NewsItem]]] = {cat: [] for cat in ordered_categories}

    with ThreadPoolExecutor(max_workers=12) as pool:
        futures = [(c, pool.submit(_fetch_source_feed, f, c, 550)) for f, c in tasks]
        for cat, fut in futures:
            res = fut.result()
            if res:
                by_cat_source.setdefault(cat, []).append(res)

    # Interleave sources round-robin; keep primary items + an expanded reserve pool for Stage 1-2 scoring
    cleaned: dict[str, list[NewsItem]] = {}
    reserves: dict[str, list[NewsItem]] = {}
    seen_titles: set[str] = set()
    pool_target = max(18, int(max_per_category))
    for cat in ordered_categories:
        if "Lam" in cat:
            max_for_cat = 6
        elif "Research" in cat:
            max_for_cat = 5
        elif "Science" in cat:
            max_for_cat = 5
        elif "Chem" in cat:
            max_for_cat = 4
        else:
            max_for_cat = 4
        max_with_reserve = max(pool_target, max_for_cat + 16)
        buckets = by_cat_source.get(cat, [])
        cat_items: list[NewsItem] = []
        idx = 0
        while len(cat_items) < max_with_reserve and buckets:
            progressed = False
            for bucket in buckets:
                if idx < len(bucket):
                    progressed = True
                    item = bucket[idx]
                    norm = re.sub(r"\W+", "", item.title.lower())[:45]
                    if norm and norm not in seen_titles:
                        seen_titles.add(norm)
                        cat_items.append(item)
                        if len(cat_items) >= max_with_reserve:
                            break
            if not progressed:
                break
            idx += 1
        if cat_items:
            cleaned[cat] = cat_items[:max_for_cat]
            if len(cat_items) > max_for_cat:
                reserves[cat] = cat_items[max_for_cat:]

    return cleaned, reserves


def fetch_bollywood_news() -> list[NewsItem]:
    """Fetch diverse Bollywood news & box office headlines from registry."""
    feeds = get_auxiliary_feeds("bollywood")
    buckets: list[list[NewsItem]] = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = [pool.submit(_fetch_source_feed, f, "Bollywood", 120) for f in feeds]
        for f in futs:
            res = f.result()
            if res:
                buckets.append(res)

    picked: list[NewsItem] = []
    seen: set[str] = set()
    idx = 0
    while len(picked) < 6 and buckets:
        progressed = False
        for b in buckets:
            if idx < len(b):
                progressed = True
                it = b[idx]
                norm = re.sub(r"\W+", "", it.title.lower())[:40]
                if norm and norm not in seen:
                    seen.add(norm)
                    picked.append(it)
                    if len(picked) >= 6:
                        break
        if not progressed:
            break
        idx += 1
    return picked


def fetch_reddit_bollywood_gossip(limit: int = 6) -> list[NewsItem]:
    """Fetch trending r/BollyBlindsNGossip threads via registry."""
    feeds = get_auxiliary_feeds("reddit_bbng")
    if not feeds:
        return []
    items: list[NewsItem] = []
    try:
        with httpx.Client(
            timeout=HTTP_TIMEOUT, follow_redirects=True, headers={"User-Agent": USER_AGENT}
        ) as client:
            resp = client.get(feeds[0].url)
            resp.raise_for_status()
            parsed = feedparser.parse(resp.text)

        seen: set[str] = set()
        for entry in parsed.entries[:20]:
            raw_title = entry.get("title", "")
            # Strip trailing " - Reddit" or ": r/BollyBlindsNGossip - Reddit"
            title = re.sub(r"\s*[-–—|:]\s*(r/BollyBlindsNGossip\s*[-–—|]?\s*)?Reddit\s*$", "", raw_title, flags=re.IGNORECASE)
            title = _clean_text(title, max_chars=115)
            norm = re.sub(r"\W+", "", title.lower())[:40]
            if title and len(title) > 12 and norm not in seen:
                seen.add(norm)
                items.append(
                    NewsItem(
                        title=title,
                        summary="",
                        source="r/BollyBlindsNGossip",
                        category="Reddit Gossip",
                        url=entry.get("link", ""),
                        tier="tier_3_wire",
                        full_text_allowed=True,
                    )
                )
            if len(items) >= limit:
                break
    except Exception:
        pass
    return items


def fetch_quick_wires(limit: int = 5) -> list[NewsItem]:
    """Fetch punchy one-line wire headlines from registry."""
    feeds = get_auxiliary_feeds("quick_wires")
    buckets: list[list[NewsItem]] = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        futs = [pool.submit(_fetch_source_feed, f, "Wire", 90) for f in feeds]
        for f in futs:
            res = f.result()
            if res:
                buckets.append(res)

    wires: list[NewsItem] = []
    seen: set[str] = set()
    idx = 0
    while len(wires) < limit and buckets:
        progressed = False
        for b in buckets:
            if idx < len(b):
                progressed = True
                it = b[idx]
                norm = re.sub(r"\W+", "", it.title.lower())[:40]
                if norm and norm not in seen:
                    seen.add(norm)
                    wires.append(it)
                    if len(wires) >= limit:
                        break
        if not progressed:
            break
        idx += 1
    return wires


SYMBOL_LABELS: dict[str, str] = {
    "^GSPC": "S&P 500",
    "^IXIC": "NASDAQ",
    "^DJI": "DOW",
    "^NSEI": "NIFTY 50",
}


def fetch_stock_quotes(watchlist: list[str]) -> list[StockQuote]:
    """Fetch live/latest closing quotes from Yahoo Finance chart API."""
    headers = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"}

    def _one(sym: str) -> StockQuote | None:
        try:
            with httpx.Client(timeout=6.0, follow_redirects=True, headers=headers) as client:
                resp = client.get(
                    f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}",
                    params={"range": "2d", "interval": "1d"},
                )
                resp.raise_for_status()
                meta = resp.json()["chart"]["result"][0]["meta"]
            price = float(meta.get("regularMarketPrice") or 0)
            prev = float(meta.get("chartPreviousClose") or meta.get("previousClose") or price)
            if price <= 0:
                return None
            pct = ((price - prev) / prev * 100.0) if prev else 0.0
            label = SYMBOL_LABELS.get(sym, sym)
            price_str = f"{price:,.0f}" if sym.startswith("^") else (f"${price:,.0f}" if price >= 1000 else f"${price:,.2f}")
            sign = "+" if pct >= 0 else ""
            return StockQuote(
                symbol=sym,
                label=label,
                price=price_str,
                change_pct=f"{sign}{pct:.1f}%",
                is_up=pct >= 0,
            )
        except Exception:
            return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(_one, watchlist))
    return [q for q in results if q is not None]


def fetch_stocks_news(limit: int = 5) -> list[NewsItem]:
    """Fetch Stocks & Investing news from registry."""
    feeds = get_auxiliary_feeds("stocks")
    buckets: list[list[NewsItem]] = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        futs = [pool.submit(_fetch_source_feed, f, "Stocks", 500) for f in feeds]
        for f in futs:
            res = f.result()
            if res:
                buckets.append(res)

    picked: list[NewsItem] = []
    seen: set[str] = set()
    idx = 0
    while len(picked) < limit and buckets:
        progressed = False
        for b in buckets:
            if idx < len(b):
                progressed = True
                it = b[idx]
                norm = re.sub(r"\W+", "", it.title.lower())[:40]
                if norm and norm not in seen:
                    seen.add(norm)
                    picked.append(it)
                    if len(picked) >= limit:
                        break
        if not progressed:
            break
        idx += 1
    return picked


def fetch_india_business_news(limit: int = 8) -> list[NewsItem]:
    """Fetch India business, startups, innovation, semiconductor, monetary & foreign policy news."""
    feeds = get_auxiliary_feeds("india_business")
    buckets: list[list[NewsItem]] = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = [pool.submit(_fetch_source_feed, f, "India Business & Policy", 550) for f in feeds]
        for f in futs:
            res = f.result()
            if res:
                buckets.append(res)
    picked: list[NewsItem] = []
    seen: set[str] = set()
    idx = 0
    while len(picked) < limit and buckets:
        progressed = False
        for b in buckets:
            if idx < len(b):
                progressed = True
                it = b[idx]
                norm = re.sub(r"\W+", "", it.title.lower())[:40]
                if norm and norm not in seen:
                    seen.add(norm)
                    picked.append(it)
                    if len(picked) >= limit:
                        break
        if not progressed:
            break
        idx += 1
    return picked


def fetch_gorakhpur_up_news(limit: int = 8) -> list[NewsItem]:
    """Fetch layered local UP news: Khadda -> Kushinagar -> Gorakhpur -> Broader UP."""
    feeds = get_auxiliary_feeds("gorakhpur_up")
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = [
            (f.cap or 2, pool.submit(_fetch_source_feed, f, f.sub_category or f.name, 500))
            for f in feeds
        ]
        picked: list[NewsItem] = []
        seen: set[str] = set()
        for cap, f in futs:
            res = f.result() or []
            added = 0
            for it in res:
                norm = it.title.strip()[:35]
                if norm and norm not in seen:
                    seen.add(norm)
                    picked.append(it)
                    added += 1
                    if added >= cap or len(picked) >= limit:
                        break
            if len(picked) >= limit:
                break
    return picked[:limit]


def fetch_india_news(limit: int = 6) -> list[NewsItem]:
    """Fetch standalone India national & policy news from registry."""
    feeds = get_auxiliary_feeds("india_news")
    buckets: list[list[NewsItem]] = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = [pool.submit(_fetch_source_feed, f, "India", 500) for f in feeds]
        for f in futs:
            res = f.result()
            if res:
                buckets.append(res)

    picked: list[NewsItem] = []
    seen: set[str] = set()
    idx = 0
    while len(picked) < limit and buckets:
        progressed = False
        for b in buckets:
            if idx < len(b):
                progressed = True
                it = b[idx]
                norm = re.sub(r"\W+", "", it.title.lower())[:40]
                if norm and norm not in seen:
                    seen.add(norm)
                    picked.append(it)
                    if len(picked) >= limit:
                        break
        if not progressed:
            break
        idx += 1
    return picked


def fetch_sangli_marathi_news(limit: int = 5) -> list[NewsItem]:
    """Fetch Sangli local Marathi news headlines from registry."""
    feeds = get_auxiliary_feeds("sangli_marathi")
    if not feeds:
        return []
    return _fetch_source_feed(feeds[0], "Sangli Marathi", 110)[:limit]


def fetch_marathi_news(limit: int = 5) -> list[NewsItem]:
    """Fetch fresh Marathi news headlines from registry."""
    feeds = get_auxiliary_feeds("marathi")
    buckets: list[list[NewsItem]] = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        futs = [pool.submit(_fetch_source_feed, f, "Marathi", 500) for f in feeds]
        for f in futs:
            res = f.result()
            if res:
                buckets.append(res)

    picked: list[NewsItem] = []
    seen: set[str] = set()
    idx = 0
    while len(picked) < limit and buckets:
        progressed = False
        for b in buckets:
            if idx < len(b):
                progressed = True
                it = b[idx]
                norm = it.title.strip()[:35]
                if norm and norm not in seen:
                    seen.add(norm)
                    picked.append(it)
                    if len(picked) >= limit:
                        break
        if not progressed:
            break
        idx += 1
    return picked


def fetch_on_this_day(target_date: dt.date) -> list[HistoryEvent]:
    """Fetch 3 historical events from Wikipedia, prioritizing India + World milestones."""
    mm = f"{target_date.month:02d}"
    dd = f"{target_date.day:02d}"
    india_pattern = re.compile(
        r"\b(india|indian|mumbai|bombay|delhi|pune|maharashtra|maratha|shivaji|bengal|"
        r"calcutta|kolkata|madras|chennai|hyderabad|gujarat|punjab|kerala|tamil|karnataka|"
        r"gandhi|nehru|patel|ambedkar|tagore|isro|mughal|british raj|hindustan|goa|kashmir)\b",
        re.IGNORECASE,
    )

    try:
        with httpx.Client(timeout=HTTP_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
            r_sel = client.get(f"https://en.wikipedia.org/api/rest_v1/feed/onthisday/selected/{mm}/{dd}")
            r_ev = client.get(f"https://en.wikipedia.org/api/rest_v1/feed/onthisday/events/{mm}/{dd}")
            selected = r_sel.json().get("selected", []) if r_sel.status_code == 200 else []
            all_events = r_ev.json().get("events", []) if r_ev.status_code == 200 else []

        combined = selected + all_events
        india_events: list[HistoryEvent] = []
        world_events: list[HistoryEvent] = []
        seen_years: set[tuple[int, str]] = set()

        for e in combined:
            yr = e.get("year")
            txt = e.get("text", "")
            if not yr or not txt:
                continue
            key = (int(yr), txt[:35].lower())
            if key in seen_years:
                continue
            seen_years.add(key)
            ev = HistoryEvent(year=int(yr), text=_clean_text(txt, max_chars=140))
            if india_pattern.search(txt):
                india_events.append(ev)
            elif len(txt) <= 165:
                world_events.append(ev)

        picked: list[HistoryEvent] = []
        # Aim for 2 India historical events + 1 major World event
        picked.extend(india_events[:2])
        for w in world_events:
            if len(picked) >= 3:
                break
            picked.append(w)
        if picked:
            return picked[:3]
    except Exception:
        pass
    return [
        HistoryEvent(1947, "India's Constituent Assembly continued shaping the world's longest written constitution."),
        HistoryEvent(1969, "ARPANET sent its first host-to-host message, laying the foundation for the modern Internet."),
        HistoryEvent(1990, "The Hubble Space Telescope opened a new window onto the deep cosmos."),
    ]


def fetch_jokes(target_date: dt.date, count: int = 3) -> list[Joke]:
    """Fetch clean jokes from public APIs with built-in fallback."""
    jokes: list[Joke] = []
    try:
        with httpx.Client(timeout=6.0, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}) as client:
            # 1) icanhazdadjoke
            r1 = client.get("https://icanhazdadjoke.com/")
            if r1.status_code == 200:
                j_text = r1.json().get("joke", "").strip()
                if j_text and len(j_text) < 170:
                    jokes.append(Joke(setup=j_text))
            # 2) official-joke-api
            r2 = client.get("https://official-joke-api.appspot.com/random_ten")
            if r2.status_code == 200:
                for item in r2.json():
                    setup = (item.get("setup") or "").strip()
                    punch = (item.get("punchline") or "").strip()
                    if setup and punch and len(setup) + len(punch) < 165:
                        jokes.append(Joke(setup=setup, punchline=punch))
                    if len(jokes) >= count:
                        break
    except Exception:
        pass

    idx = target_date.toordinal() % len(FALLBACK_JOKES)
    while len(jokes) < count:
        jokes.append(FALLBACK_JOKES[(idx + len(jokes)) % len(FALLBACK_JOKES)])
    return jokes[:count]


def fetch_quote(target_date: dt.date) -> Quote:
    """Fetch quote of the day with curated literary fallback."""
    try:
        with httpx.Client(timeout=6.0, headers={"User-Agent": USER_AGENT}) as client:
            resp = client.get("https://zenquotes.io/api/today")
            if resp.status_code == 200:
                data = resp.json()
                if data and data[0].get("q") and len(data[0]["q"]) < 180:
                    return Quote(text=data[0]["q"].strip(), author=data[0].get("a", "Unknown").strip())
    except Exception:
        pass
    return FALLBACK_QUOTES[target_date.toordinal() % len(FALLBACK_QUOTES)]


def get_word_of_the_day(target_date: dt.date) -> WordOfTheDay:
    return WORDS_OF_THE_DAY[target_date.toordinal() % len(WORDS_OF_THE_DAY)]


def get_fallback_story(target_date: dt.date) -> ShortStory:
    return FALLBACK_STORIES[target_date.toordinal() % len(FALLBACK_STORIES)]


def fetch_all_content(
    config: GazetteConfig,
    target_date: dt.date,
    candidate_pool_size: int = 20,
) -> dict[str, Any]:
    """Fetch all public content concurrently."""
    from .podcast_fetcher import fetch_podcast_briefs_by_domain
    from .seen_articles import load_seen_keys

    pool_sz = max(8, int(candidate_pool_size))
    seen_urls, seen_titles = (
        load_seen_keys(retention_days=config.dedupe_retention_days)
        if config.dedupe_enabled
        else (set(), set())
    )

    with ThreadPoolExecutor(max_workers=12) as pool:
        f_weather = pool.submit(fetch_weather, config)
        f_sec_weather = pool.submit(fetch_secondary_weather, config)
        f_news = pool.submit(fetch_news_by_topic, config, pool_sz)
        f_podcasts = (
            pool.submit(
                fetch_podcast_briefs_by_domain,
                config,
                target_date,
                seen_urls,
                seen_titles,
            )
            if config.podcasts_enabled
            else None
        )
        f_wires = pool.submit(fetch_quick_wires, pool_sz)
        f_quotes = (
            pool.submit(fetch_stock_quotes, config.stocks_watchlist)
            if config.stocks_enabled
            else None
        )
        f_stocks_news = pool.submit(fetch_stocks_news, pool_sz) if config.stocks_enabled else None
        f_india_biz = pool.submit(fetch_india_business_news, pool_sz) if config.india_news_enabled else None
        f_india = pool.submit(fetch_india_news, pool_sz) if config.india_news_enabled else None
        f_sangli = pool.submit(fetch_sangli_marathi_news, max(6, pool_sz // 2)) if config.marathi_news_enabled else None
        f_marathi = pool.submit(fetch_marathi_news, max(6, pool_sz // 2)) if config.marathi_news_enabled else None
        f_gkp_up = pool.submit(fetch_gorakhpur_up_news, max(8, pool_sz // 2))
        f_bolly = pool.submit(fetch_bollywood_news) if config.bollywood_enabled else None
        f_reddit = (
            pool.submit(fetch_reddit_bollywood_gossip, 10)
            if (config.bollywood_enabled and config.bollywood_reddit_gossip)
            else None
        )
        f_history = pool.submit(fetch_on_this_day, target_date)
        f_jokes = pool.submit(fetch_jokes, target_date, 3)
        f_quote = pool.submit(fetch_quote, target_date)

        news, reserve_news = f_news.result()
        used_titles = {
            re.sub(r"\W+", "", it.title.lower())[:40]
            for items in news.values()
            for it in items
        }
        stocks_news: list[NewsItem] = []
        if f_stocks_news:
            for s in f_stocks_news.result():
                norm = re.sub(r"\W+", "", s.title.lower())[:40]
                if norm not in used_titles:
                    used_titles.add(norm)
                    stocks_news.append(s)
                if len(stocks_news) >= pool_sz:
                    break
        wires = [
            w for w in f_wires.result()
            if re.sub(r"\W+", "", w.title.lower())[:40] not in used_titles
        ][:pool_sz]

        return {
            "weather": f_weather.result(),
            "secondary_weather": f_sec_weather.result(),
            "news": news,
            "reserve_news": reserve_news,
            "podcasts_by_domain": f_podcasts.result() if f_podcasts else {},
            "quick_wires": wires,
            "stock_quotes": f_quotes.result() if f_quotes else [],
            "stocks_news": stocks_news,
            "india_business_news": f_india_biz.result() if f_india_biz else [],
            "india_news": f_india.result() if f_india else [],
            "sangli_news": f_sangli.result() if f_sangli else [],
            "marathi_news": f_marathi.result() if f_marathi else [],
            "gorakhpur_up_news": f_gkp_up.result() if f_gkp_up else [],
            "bollywood_news": f_bolly.result() if f_bolly else [],
            "reddit_gossip": f_reddit.result() if f_reddit else [],
            "history": f_history.result(),
            "jokes": f_jokes.result(),
            "quote": f_quote.result(),
            "word": get_word_of_the_day(target_date),
            "story": get_fallback_story(target_date),
        }
