"""Privacy-first local browser history & bookmarks learner for Layer 1 Morning Gazette CLI.

Reads a temporary snapshot of Chrome/Brave/Arc/Safari SQLite history (or a user-provided
Bookmarks HTML, Google Takeout JSON, or OPML file), strips sensitive/private hosts before
classification, and outputs anonymized interest & config.yaml suggestions without storing
or printing raw URLs.
"""

from __future__ import annotations

import datetime as dt
import html
import json
import math
import re
import shutil
import sqlite3
import tempfile
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .config import DEFAULT_CONFIG_PATH, load_config
from .registry import load_sources_registry

SENSITIVE_HOST_RE = re.compile(
    r"(^|\.)(localhost|127\.0\.0\.1|0\.0\.0\.0|mail\.google\.com|gmail\.com|"
    r"outlook\.(live|office)\.com|mail\.yahoo\.com|proton\.me|calendar\.google\.com|"
    r"drive\.google\.com|docs\.google\.com|sheets\.google\.com|meet\.google\.com|"
    r"zoom\.us|slack\.com|teams\.microsoft\.com|accounts\.google\.com|login\.|auth\.|"
    r"sso\.|okta\.com|duo\.com|1password\.com|bitwarden\.com|lastpass\.com|chase\.com|"
    r"bankofamerica\.com|wellsfargo\.com|citi\.com|capitalone\.com|americanexpress\.com|"
    r"paypal\.com|venmo\.com|schwab\.com|fidelity\.com|vanguard\.com|robinhood\.com|"
    r"coinbase\.com|turbotax\.|irs\.gov|mychart\.|kaiserpermanente\.org|zocdoc\.com|"
    r"amazon\.(com|in|co\.uk)|ebay\.com|walmart\.com|target\.com|costco\.com|"
    r"instacart\.com|doordash\.com|ubereats\.com|airbnb\.com|expedia\.com|"
    r"whatsapp\.com|messenger\.com|web\.telegram\.org|pornhub\.com|xvideos\.com|onlyfans\.com)$",
    re.I,
)

PRIVATE_IP_RE = re.compile(
    r"^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|.*\.local)$"
)

SENSITIVE_PATH_RE = re.compile(
    r"(/login|/signin|/sign-in|/oauth|/auth/|/checkout|/cart|/orders|/billing|/invoice|"
    r"/account/settings|/password|/search\?|google\.[a-z.]+/search|bing\.com/search|duckduckgo\.com/\?q=)",
    re.I,
)

SENSITIVE_TITLE_RE = re.compile(
    r"\b(sign in|log in|two-factor|2fa|one-time password|verification code|checkout|"
    r"order confirmation|shopping cart|inbox\s*\(|direct messages|mychart|tax return|"
    r"bank statement|credit card statement|reset password)\b",
    re.I,
)

HOST_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(semianalysis|semiengineering|semiwiki|anandtech|tomshardware|servethehome|eetimes|tsmc|asml|lamresearch)", re.I), "semiconductors"),
    (re.compile(r"(openai\.com|anthropic\.com|deepmind\.google|theverge\.com|techcrunch\.com|stratechery\.com|arstechnica\.com|wired\.com|technologyreview\.com)", re.I), "tech_ai"),
    (re.compile(r"(huggingface\.co|arxiv\.org/(abs|pdf)/(cs\.|stat\.)|paperswithcode\.com|bair\.berkeley\.edu|research\.google|kaggle\.com)", re.I), "data_ml_research"),
    (re.compile(r"(news\.ycombinator\.com|lobste\.rs|github\.com|gitlab\.com|stackoverflow\.com|infoq\.com|cloudflare\.com/blog|tailscale\.com|rust-lang\.org|lwn\.net)", re.I), "software_systems"),
    (re.compile(r"(spectrum\.ieee\.org|robohub\.org|hackaday\.com|therobotreport\.com)", re.I), "robotics_hardware"),
    (re.compile(r"(krebsonsecurity\.com|schneier\.com|bleepingcomputer\.com|thehackernews\.com)", re.I), "cybersecurity"),
    (re.compile(r"(statnews\.com|biorxiv\.org|medrxiv\.org|pubmed\.ncbi\.nlm\.nih\.gov|genengnews\.com|nature\.com/nbt)", re.I), "biotech_medicine"),
    (re.compile(r"(neurosciencenews\.com|fightaging\.org|peterattiamd\.com|hubermanlab\.com)", re.I), "longevity_neuro"),
    (re.compile(r"(cen\.acs\.org|chemistryworld\.com|pubs\.acs\.org|rsc\.org|nature\.com/nmat|phys\.org|sciencedaily\.com)", re.I), "science_chem"),
    (re.compile(r"(quantamagazine\.org|physicsworld\.com|spacenews\.com|spaceflightnow\.com|nasa\.gov|arxiv\.org/(abs|pdf)/(quant-ph|astro-ph|hep-|cond-mat))", re.I), "physics_space"),
    (re.compile(r"(simpleflying\.com|aviationweek\.com)", re.I), "aviation_aerospace"),
    (re.compile(r"(canarymedia\.com|carbonbrief\.org|utilitydive\.com|cleantechnica\.com|volts\.wtf)", re.I), "climate_energy"),
    (re.compile(r"(e360\.yale\.edu|insideclimatenews\.org|mongabay\.com|grist\.org)", re.I), "climate_earth"),
    (re.compile(r"(wsj\.com|ft\.com|economist\.com|reuters\.com|bloomberg\.com|bbc\.(com|co\.uk)|cnbc\.com|npr\.org|apnews\.com)", re.I), "world_markets"),
    (re.compile(r"(nber\.org|fredblog\.stlouisfed\.org|marginalrevolution\.com|imf\.org)", re.I), "economics_macro"),
    (re.compile(r"(seekingalpha\.com|marketwatch\.com|morningstar\.com|sec\.gov|calculatedriskblog\.com|alphaarchitect\.com|barrons\.com)", re.I), "finance_investing"),
    (re.compile(r"(foreignaffairs\.com|warontherocks\.com|thediplomat\.com|dw\.com)", re.I), "geopolitics"),
    (re.compile(r"(scotusblog\.com|eff\.org|techdirt\.com|lawfaremedia\.org)", re.I), "law_policy"),
    (re.compile(r"(freightwaves\.com|supplychaindive\.com|manufacturingdive\.com)", re.I), "supply_chain_mfg"),
    (re.compile(r"(strongtowns\.org|streetsblog\.org|smartcitiesdive\.com)", re.I), "urbanism_transit"),
    (re.compile(r"(aeon\.co|psyche\.co|publicdomainreview\.org|dailynous\.com)", re.I), "history_philosophy"),
    (re.compile(r"(lrb\.co\.uk|themarginalian\.org|lithub\.com|newyorker\.com|theatlantic\.com|goodreads\.com)", re.I), "books_essays"),
    (re.compile(r"(atlasobscura\.com|mentalfloss\.com|99percentinvisible\.org)", re.I), "culture"),
    (re.compile(r"(dezeen\.com|archdaily\.com|core77\.com)", re.I), "architecture_design"),
    (re.compile(r"(edsurge\.com|insidehighered\.com)", re.I), "education_learning"),
    (re.compile(r"(espncricinfo\.com|cricbuzz\.com|espn\.com|theathletic\.com|bbc\.co\.uk/sport|formula1\.com)", re.I), "sports"),
]

KEYWORD_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(semiconductor|wafer|euv|lithography|tsmc|asml|lam research|foundry|hbm|gpu|chips?)\b", re.I), "semiconductors"),
    (re.compile(r"\b(artificial intelligence|openai|anthropic|gemini|claude|llm|ai agents?)\b", re.I), "tech_ai"),
    (re.compile(r"\b(machine learning|deep learning|pytorch|transformer|fine-tuning|hugging face|arxiv)\b", re.I), "data_ml_research"),
    (re.compile(r"\b(kubernetes|postgres|distributed systems|compiler|linux kernel|devops|microservices)\b", re.I), "software_systems"),
    (re.compile(r"\b(robotics|humanoid robot|autonomous vehicle|embedded|firmware|fpga|lidar)\b", re.I), "robotics_hardware"),
    (re.compile(r"\b(cybersecurity|ransomware|zero-day|cryptography|infosec|vulnerability)\b", re.I), "cybersecurity"),
    (re.compile(r"\b(crispr|biotech|genomics|clinical trial|mrna|protein folding|drug discovery)\b", re.I), "biotech_medicine"),
    (re.compile(r"\b(neuroscience|longevity|healthspan|alzheimer|circadian|metabolic health)\b", re.I), "longevity_neuro"),
    (re.compile(r"\b(chemistry|catalysis|electrochemistry|polymer|materials science|molecular)\b", re.I), "science_chem"),
    (re.compile(r"\b(quantum computing|astrophysics|spacex|nasa|orbital|exoplanet|particle physics)\b", re.I), "physics_space"),
    (re.compile(r"\b(solar grid|nuclear fusion|smr|battery storage|clean energy|decarbonization)\b", re.I), "climate_energy"),
    (re.compile(r"\b(biodiversity|ecology|conservation|ocean warming|climate science)\b", re.I), "climate_earth"),
    (re.compile(r"\b(solid-state battery|cathode|rare earth|green steel|superconductor)\b", re.I), "clean_materials"),
    (re.compile(r"\b(federal reserve|inflation|interest rates|gdp|monetary policy|central bank)\b", re.I), "economics_macro"),
    (re.compile(r"\b(earnings|valuation|stock market|s&p 500|hedge fund|ipo|private equity)\b", re.I), "finance_investing"),
    (re.compile(r"\b(geopolitics|foreign policy|sanctions|diplomacy|indo-pacific|nato)\b", re.I), "geopolitics"),
    (re.compile(r"\b(antitrust|supreme court|tech regulation|copyright law|ftc|doj)\b", re.I), "law_policy"),
    (re.compile(r"\b(supply chain|freight|reshoring|tariff|manufacturing)\b", re.I), "supply_chain_mfg"),
    (re.compile(r"\b(public transit|high-speed rail|urban planning|housing policy|zoning|caltrain|bart)\b", re.I), "urbanism_transit"),
    (re.compile(r"\b(philosophy|ancient history|stoicism|historiography|epistemology)\b", re.I), "history_philosophy"),
    (re.compile(r"\b(book review|literary|memoir|novelist|longform essay)\b", re.I), "books_essays"),
    (re.compile(r"\b(architecture|industrial design|interior design)\b", re.I), "architecture_design"),
    (re.compile(r"\b(cricket|ipl|test match|formula 1|nba|premier league|world cup)\b", re.I), "sports"),
]

ENTITY_RULES: list[tuple[re.Pattern[str], str, str | None]] = [
    (re.compile(r"\bnvidia\b", re.I), "NVIDIA", "NVDA"),
    (re.compile(r"\basml\b", re.I), "ASML", "ASML"),
    (re.compile(r"\btsmc\b", re.I), "TSMC", "TSM"),
    (re.compile(r"\blam research\b", re.I), "Lam Research", "LRCX"),
    (re.compile(r"\bapplied materials\b", re.I), "Applied Materials", "AMAT"),
    (re.compile(r"\bopenai\b", re.I), "OpenAI", None),
    (re.compile(r"\banthropic\b|\bclaude\b", re.I), "Anthropic", None),
    (re.compile(r"\bdeepmind\b|\bgemini\b", re.I), "DeepMind", None),
    (re.compile(r"\bcrispr\b", re.I), "CRISPR", None),
    (re.compile(r"\bkubernetes\b", re.I), "Kubernetes", None),
    (re.compile(r"\bspacex\b|\bstarship\b", re.I), "SpaceX", None),
    (re.compile(r"\bcaltrain\b|\bbart\b", re.I), "Bay Area Transit", None),
    (re.compile(r"\brbi\b|\bsensex\b|\bnifty\b", re.I), "Indian Markets", "^NSEI"),
    (re.compile(r"\bcricket\b|\bipl\b", re.I), "Cricket", None),
]

LOCAL_CITY_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(mercurynews\.com|sanjosespotlight\.com|siliconvalley\.com|caltrain\.com|\bsan jose\b)", re.I), "San Jose, CA"),
    (re.compile(r"(sfchronicle\.com|sfgate\.com|sfstandard\.com|bart\.gov|\bsan francisco\b)", re.I), "San Francisco, CA"),
    (re.compile(r"(gothamist\.com|thecity\.nyc|mta\.info|\bnew york city\b)", re.I), "New York, NY"),
    (re.compile(r"(deccanherald\.com|\bbengaluru\b|\bbangalore\b)", re.I), "Bengaluru, IN"),
    (re.compile(r"(lokmat\.com|esakal\.com|\bsangli\b)", re.I), "Sangli, IN"),
    (re.compile(r"(punemirror|\bpune\b)", re.I), "Pune, IN"),
    (re.compile(r"(mumbaimirror|\bmumbai\b)", re.I), "Mumbai, IN"),
    (re.compile(r"(standard\.co\.uk|tfl\.gov\.uk|\blondon\b)", re.I), "London, UK"),
]

UNIVERSITY_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(stanford\.edu|\bstanford university\b)", re.I), "Stanford University"),
    (re.compile(r"(mit\.edu|\bmassachusetts institute of technology\b)", re.I), "MIT"),
    (re.compile(r"(berkeley\.edu|\buc berkeley\b)", re.I), "UC Berkeley"),
    (re.compile(r"(cmu\.edu|\bcarnegie mellon\b)", re.I), "Carnegie Mellon University"),
    (re.compile(r"(caltech\.edu|\bcaltech\b)", re.I), "Caltech"),
    (re.compile(r"(harvard\.edu|\bharvard university\b)", re.I), "Harvard University"),
    (re.compile(r"(iitb\.ac\.in|\biit bombay\b)", re.I), "IIT Bombay"),
    (re.compile(r"(iitd\.ac\.in|\biit delhi\b)", re.I), "IIT Delhi"),
    (re.compile(r"(iitm\.ac\.in|\biit madras\b)", re.I), "IIT Madras"),
    (re.compile(r"(iisc\.ac\.in|\biisc\b)", re.I), "IISc Bengaluru"),
    (re.compile(r"(ictmumbai\.edu\.in|\bict mumbai\b)", re.I), "ICT Mumbai"),
    (re.compile(r"(coep\.org\.in|\bcoep pune\b)", re.I), "COEP Pune"),
    (re.compile(r"(walchandsangli\.ac\.in|\bwalchand college\b)", re.I), "Walchand College of Engineering"),
    (re.compile(r"(ox\.ac\.uk|\buniversity of oxford\b)", re.I), "University of Oxford"),
    (re.compile(r"(cam\.ac\.uk|\buniversity of cambridge\b)", re.I), "University of Cambridge"),
    (re.compile(r"(ethz\.ch|\beth zurich\b)", re.I), "ETH Zurich"),
]

INSTITUTION_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(lamresearch\.com|\blam research\b)", re.I), "Lam Research"),
    (re.compile(r"(appliedmaterials\.com|\bapplied materials\b)", re.I), "Applied Materials"),
    (re.compile(r"(asml\.com|\basml\b)", re.I), "ASML"),
    (re.compile(r"(tsmc\.com|\btsmc\b)", re.I), "TSMC"),
    (re.compile(r"(nvidia\.com|\bnvidia\b)", re.I), "NVIDIA"),
    (re.compile(r"(intel\.com|\bintel\b)", re.I), "Intel"),
    (re.compile(r"(deepmind\.google|\bdeepmind\b)", re.I), "Google DeepMind"),
    (re.compile(r"(openai\.com|\bopenai\b)", re.I), "OpenAI"),
    (re.compile(r"(anthropic\.com|\banthropic\b)", re.I), "Anthropic"),
    (re.compile(r"(spacex\.com|\bspacex\b)", re.I), "SpaceX"),
    (re.compile(r"(isro\.gov\.in|\bisro\b)", re.I), "ISRO"),
]


@dataclass
class HistoryEntry:
    title: str
    url: str = ""
    visit_count: int = 1
    timestamp_sec: float | None = None


@dataclass
class HistoryLearningReport:
    source_used: str
    days: int
    total_scanned: int
    kept_count: int
    filtered_private_count: int
    top_domains: list[dict[str, Any]] = field(default_factory=list)
    boost_entities: list[str] = field(default_factory=list)
    suggested_tickers: list[str] = field(default_factory=list)
    detected_cities: list[str] = field(default_factory=list)
    detected_alma_mater: list[str] = field(default_factory=list)
    detected_institutions: list[str] = field(default_factory=list)
    new_domains_not_in_config: list[str] = field(default_factory=list)
    new_tickers_not_in_config: list[str] = field(default_factory=list)
    yaml_snippet: str = ""


def is_sensitive_entry(url: str, title: str) -> bool:
    clean_url = (url or "").strip()
    clean_title = (title or "").strip()
    if clean_url:
        if re.match(r"^(chrome|chrome-extension|about|file|javascript|data|edge|safari-extension):", clean_url, re.I):
            return True
        parsed = urlparse(clean_url)
        host = (parsed.hostname or "").lower()
        if host and (PRIVATE_IP_RE.match(host) or SENSITIVE_HOST_RE.search(host)):
            return True
        if SENSITIVE_PATH_RE.search(clean_url):
            return True
    if clean_title and SENSITIVE_TITLE_RE.search(clean_title):
        return True
    return False


def _candidate_browser_db_paths(source: str) -> list[tuple[str, Path, str]]:
    home = Path.home()
    candidates: list[tuple[str, Path, str]] = [
        ("chrome", home / "Library/Application Support/Google/Chrome/Default/History", "chromium"),
        ("brave", home / "Library/Application Support/BraveSoftware/Brave-Browser/Default/History", "chromium"),
        ("arc", home / "Library/Application Support/Arc/User Data/Default/History", "chromium"),
        ("safari", home / "Library/Safari/History.db", "safari"),
    ]
    if source == "auto":
        return candidates
    return [c for c in candidates if c[0] == source]


def read_sqlite_history(db_path: Path, kind: str, days: int = 30, limit: int = 4000) -> list[HistoryEntry]:
    """Copy a browser SQLite DB to a temporary directory and read entries safely without locking."""
    if not db_path.exists():
        raise FileNotFoundError(f"Browser history database not found at {db_path}")

    cutoff_unix = dt.datetime.now(dt.timezone.utc).timestamp() - days * 86400
    entries: list[HistoryEntry] = []

    with tempfile.TemporaryDirectory(prefix="mg_hist_") as tmpdir:
        copied = Path(tmpdir) / "history.sqlite"
        shutil.copy2(db_path, copied)
        conn = sqlite3.connect(f"file:{copied}?mode=ro", uri=True)
        try:
            cur = conn.cursor()
            if kind == "chromium":
                # Chrome timestamps are microseconds since 1601-01-01 UTC
                chrome_epoch_offset = 11644473600
                cutoff_webkit = int((cutoff_unix + chrome_epoch_offset) * 1_000_000)
                cur.execute(
                    """
                    SELECT url, title, visit_count, last_visit_time
                    FROM urls
                    WHERE last_visit_time >= ?
                    ORDER BY last_visit_time DESC
                    LIMIT ?
                    """,
                    (cutoff_webkit, limit),
                )
                for url, title, visits, lv in cur.fetchall():
                    unix_ts = (lv / 1_000_000.0) - chrome_epoch_offset if lv else None
                    entries.append(
                        HistoryEntry(
                            title=str(title or "").strip(),
                            url=str(url or "").strip(),
                            visit_count=max(1, int(visits or 1)),
                            timestamp_sec=unix_ts,
                        )
                    )
            else:
                # Safari CFAbsoluteTime: seconds since 2001-01-01 UTC
                safari_epoch_offset = 978307200
                cutoff_cf = cutoff_unix - safari_epoch_offset
                cur.execute(
                    """
                    SELECT hi.url, hv.title, hi.visit_count, hv.visit_time
                    FROM history_items hi
                    JOIN history_visits hv ON hv.history_item = hi.id
                    WHERE hv.visit_time >= ?
                    ORDER BY hv.visit_time DESC
                    LIMIT ?
                    """,
                    (cutoff_cf, limit),
                )
                for url, title, visits, vt in cur.fetchall():
                    unix_ts = float(vt) + safari_epoch_offset if vt else None
                    entries.append(
                        HistoryEntry(
                            title=str(title or "").strip(),
                            url=str(url or "").strip(),
                            visit_count=max(1, int(visits or 1)),
                            timestamp_sec=unix_ts,
                        )
                    )
        finally:
            conn.close()

    return entries


def read_history_file(path: Path) -> list[HistoryEntry]:
    """Read Chrome/YouTube Takeout JSON, Bookmarks HTML, OPML, or plain URL/title list."""
    raw = path.read_text(encoding="utf-8", errors="ignore")
    trimmed = raw.strip()
    low_name = path.name.lower()

    if trimmed.startswith(("{", "[")) or low_name.endswith(".json"):
        data = json.loads(trimmed)
        entries: list[HistoryEntry] = []
        if isinstance(data, dict) and isinstance(data.get("Browser History"), list):
            for row in data["Browser History"][:5000]:
                if not isinstance(row, dict):
                    continue
                t_usec = row.get("time_usec")
                ts = (t_usec / 1_000_000.0) if isinstance(t_usec, (int, float)) else None
                entries.append(
                    HistoryEntry(
                        title=str(row.get("title") or "").strip(),
                        url=str(row.get("url") or "").strip(),
                        timestamp_sec=ts,
                    )
                )
            return entries
        if isinstance(data, list):
            for row in data[:5000]:
                if not isinstance(row, dict):
                    continue
                title = re.sub(r"^(Watched|Visited|Read)\s+", "", str(row.get("title") or "").strip(), flags=re.I)
                subs = row.get("subtitles")
                if isinstance(subs, list) and subs and isinstance(subs[0], dict) and subs[0].get("name"):
                    title = f"{title} {subs[0]['name']}"
                entries.append(
                    HistoryEntry(
                        title=title,
                        url=str(row.get("titleUrl") or row.get("url") or "").strip(),
                    )
                )
            return entries

    if low_name.endswith(".opml") or "<opml" in trimmed[:500].lower():
        entries = []
        for attrs in re.findall(r"<outline\b([^>]+?)/?>", trimmed, flags=re.I):
            tm = re.search(r'\b(?:title|text)\s*=\s*"([^"]*)"', attrs, re.I)
            um = re.search(r'\b(?:htmlUrl|xmlUrl)\s*=\s*"([^"]*)"', attrs, re.I)
            title = html.unescape(tm.group(1)).strip() if tm else ""
            url = html.unescape(um.group(1)).strip() if um else ""
            if title or url:
                entries.append(HistoryEntry(title=title, url=url))
        return entries

    if low_name.endswith((".html", ".htm")) or "<a " in trimmed[:2000].lower():
        entries = []
        for href, label in re.findall(r'<a\b[^>]*href\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)</a>', trimmed, flags=re.I):
            clean_label = html.unescape(re.sub(r"<[^>]+>", "", label)).strip()
            entries.append(HistoryEntry(title=clean_label, url=html.unescape(href).strip()))
        return entries

    entries = []
    for line in trimmed.splitlines()[:5000]:
        line = line.strip()
        if not line:
            continue
        um = re.search(r"https?://\S+", line, re.I)
        url = um.group(0) if um else ""
        title = re.sub(r"https?://\S+", "", line, flags=re.I).strip(" -•*\t")
        entries.append(HistoryEntry(title=title or line, url=url))
    return entries


def analyze_history_entries(
    entries: list[HistoryEntry],
    *,
    source_used: str,
    days: int = 30,
    config_path: str | Path | None = None,
) -> HistoryLearningReport:
    topics_map, _aux = load_sources_registry()
    domains_meta: dict[str, dict[str, Any]] = {}
    for _tkey, pack in topics_map.items():
        for dom in pack.domains:
            if dom not in domains_meta:
                domains_meta[dom] = {"label": pack.label}
    allowed_domains = set(domains_meta.keys())

    now_ts = dt.datetime.now(dt.timezone.utc).timestamp()
    filtered_private = 0
    kept = 0
    domain_scores: dict[str, float] = defaultdict(float)
    domain_counts: Counter[str] = Counter()
    entity_scores: dict[str, float] = defaultdict(float)
    tickers: set[str] = set()
    cities: Counter[str] = Counter()
    alma_mater: Counter[str] = Counter()
    institutions: Counter[str] = Counter()

    for entry in entries:
        if not entry.url and not entry.title:
            continue
        if is_sensitive_entry(entry.url, entry.title):
            filtered_private += 1
            continue
        kept += 1

        age_days = max(0.0, (now_ts - entry.timestamp_sec) / 86400.0) if entry.timestamp_sec else 20.0
        recency = 1.6 if age_days <= 7 else (1.25 if age_days <= 30 else 1.0)
        visit_w = min(3.0, 1.0 + math.log2(max(1, entry.visit_count)))
        weight = recency * visit_w

        matched_domains: set[str] = set()
        for pat, dom in HOST_RULES:
            if entry.url and pat.search(entry.url):
                matched_domains.add(dom)
        for pat, dom in KEYWORD_RULES:
            if entry.title and pat.search(entry.title):
                matched_domains.add(dom)

        for dom in matched_domains:
            if allowed_domains and dom not in allowed_domains:
                continue
            domain_scores[dom] += weight
            domain_counts[dom] += 1

        combined = f"{entry.title} {entry.url}"
        for pat, ent, ticker in ENTITY_RULES:
            if pat.search(entry.title):
                entity_scores[ent] += weight
                if ticker:
                    tickers.add(ticker)

        for pat, city in LOCAL_CITY_RULES:
            if pat.search(combined):
                cities[city] += 1
        for pat, uni in UNIVERSITY_RULES:
            if pat.search(combined):
                alma_mater[uni] += 1
        for pat, org in INSTITUTION_RULES:
            if pat.search(combined):
                institutions[org] += 1

    ranked = sorted(domain_scores.items(), key=lambda kv: kv[1], reverse=True)[:8]
    total_score = sum(s for _, s in ranked) or 1.0

    top_domains = [
        {
            "domain": dom,
            "label": domains_meta.get(dom, {}).get("label", dom.replace("_", " ").title()),
            "score": round(score, 1),
            "count": int(domain_counts[dom]),
            "share_pct": max(5, round((score / total_score) * 100)),
        }
        for dom, score in ranked
    ]

    boost_entities = [e for e, _ in sorted(entity_scores.items(), key=lambda kv: kv[1], reverse=True)[:8]]
    detected_cities = [c for c, _ in cities.most_common(4)]
    detected_alma = [u for u, _ in alma_mater.most_common(4)]
    detected_insts = [o for o, _ in institutions.most_common(6)]
    suggested_tickers = sorted(tickers)[:10]

    # Compare against current config.yaml if present
    existing_topics: set[str] = set()
    existing_watchlist: set[str] = set()
    cfg_path = Path(config_path) if config_path else DEFAULT_CONFIG_PATH
    if cfg_path.exists():
        try:
            cfg = load_config(cfg_path)
            existing_topics = set(cfg.topics)
            existing_watchlist = {str(s.get("symbol", "")).upper() for s in cfg.watchlist}
        except Exception:
            pass

    new_domains = [d["domain"] for d in top_domains if d["domain"] not in existing_topics][:5]
    new_tickers = [t for t in suggested_tickers if t.upper() not in existing_watchlist][:6]

    snippet_lines = ["# Suggested Morning Gazette config.yaml additions (review before pasting):"]
    if new_domains:
        snippet_lines.append("news:")
        snippet_lines.append("  topics:")
        for d in new_domains:
            snippet_lines.append(f"    - {d}")
    if boost_entities:
        snippet_lines.append("personalization:")
        snippet_lines.append(f'  history_focus: "{", ".join(boost_entities[:6])}"')
    if new_tickers:
        snippet_lines.append("stocks:")
        snippet_lines.append("  watchlist:")
        for t in new_tickers:
            snippet_lines.append(f'    - {{ symbol: "{t}", label: "{t}" }}')

    return HistoryLearningReport(
        source_used=source_used,
        days=days,
        total_scanned=len(entries),
        kept_count=kept,
        filtered_private_count=filtered_private,
        top_domains=top_domains,
        boost_entities=boost_entities,
        suggested_tickers=suggested_tickers,
        detected_cities=detected_cities,
        detected_alma_mater=detected_alma,
        detected_institutions=detected_insts,
        new_domains_not_in_config=new_domains,
        new_tickers_not_in_config=new_tickers,
        yaml_snippet="\n".join(snippet_lines),
    )


def learn_from_local_history(
    *,
    source: str = "auto",
    file_path: str | Path | None = None,
    days: int = 30,
    config_path: str | Path | None = None,
) -> HistoryLearningReport:
    if file_path:
        fp = Path(file_path).expanduser().resolve()
        if not fp.exists():
            raise FileNotFoundError(f"History file not found: {fp}")
        if fp.suffix.lower() in {".sqlite", ".db"} or fp.name == "History":
            kind = "safari" if "safari" in fp.as_posix().lower() else "chromium"
            entries = read_sqlite_history(fp, kind=kind, days=days)
            return analyze_history_entries(entries, source_used=f"sqlite:{fp.name}", days=days, config_path=config_path)
        entries = read_history_file(fp)
        return analyze_history_entries(entries, source_used=f"file:{fp.name}", days=days, config_path=config_path)

    last_err: Exception | None = None
    for name, db_path, kind in _candidate_browser_db_paths(source):
        if not db_path.exists():
            continue
        try:
            entries = read_sqlite_history(db_path, kind=kind, days=days)
            return analyze_history_entries(entries, source_used=name, days=days, config_path=config_path)
        except PermissionError as exc:
            last_err = PermissionError(
                f"Permission denied reading {name} history ({db_path}). "
                f"On macOS, grant Full Disk Access to Terminal or pass `--file bookmarks.html` / `--source chrome`."
            )
            if source != "auto":
                raise last_err from exc
        except Exception as exc:
            last_err = exc
            if source != "auto":
                raise

    if last_err:
        raise last_err
    raise FileNotFoundError(
        "No supported local browser history database found (checked Chrome, Brave, Arc, Safari). "
        "Export Bookmarks HTML or Takeout JSON and run: morning-gazette learn-history --file <path>"
    )
