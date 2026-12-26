import {
  createDefaultBlueprint,
  hasPrototypePollutionKeys,
  isSafePublicFeedUrl,
  type Blueprint,
  type BlueprintCity,
  type BlueprintSection,
  type SourcesCatalog,
} from "../schema/blueprint";
import {
  extractAlmaMaterAndInstitutions,
  inferBlueprintFromText,
} from "./resumePdf";

export type HistorySourceFormat =
  | "bookmarks_html"
  | "chrome_takeout"
  | "youtube_takeout"
  | "google_activity"
  | "opml"
  | "csv_links"
  | "chrome_extension"
  | "plain_text";

export interface RawHistoryItem {
  title: string;
  url?: string;
  channel?: string;
  folder?: string;
  timestampMs?: number;
  xmlUrl?: string;
}

export interface DetectedDomainInterest {
  domain: string;
  label: string;
  score: number;
  count: number;
  sharePct: number;
}

export interface DetectedOpmlFeed {
  name: string;
  url: string;
  domain?: string;
}

export interface HistoryAnalysisResult {
  sourceFormat: HistorySourceFormat;
  sourceLabel: string;
  totalScanned: number;
  keptCount: number;
  filteredPrivateCount: number;
  topDomains: DetectedDomainInterest[];
  boostEntities: string[];
  tickers: string[];
  cities: BlueprintCity[];
  almaMater: string[];
  pastInstitutions: string[];
  opmlFeeds: DetectedOpmlFeed[];
  suggestLocalNews: boolean;
  suggestedBlueprint: Blueprint;
}

export interface CompactHistoryProfilePayload {
  v: 1;
  source: "chrome_extension";
  scanned: number;
  kept: number;
  filtered: number;
  domains: Array<{ id: string; score: number; count: number }>;
  boost_entities: string[];
  tickers: string[];
  cities: BlueprintCity[];
  alma_mater?: string[];
  past_institutions?: string[];
}

const MAX_HISTORY_FILE_BYTES = 25 * 1024 * 1024; // 25 MB safety cap
const MAX_ITEMS_TO_ANALYZE = 5000;
const MAX_HASH_PAYLOAD_BYTES = 16 * 1024;

const FORMAT_LABELS: Record<HistorySourceFormat, string> = {
  bookmarks_html: "Browser Bookmarks HTML",
  chrome_takeout: "Chrome History JSON",
  youtube_takeout: "YouTube Watch History JSON",
  google_activity: "Google MyActivity JSON",
  opml: "RSS OPML Subscriptions",
  csv_links: "Read-It-Later CSV",
  chrome_extension: "Chrome Extension (Last 30 Days)",
  plain_text: "Reading List / Links",
};

const DOMAIN_PRETTY_LABELS: Record<string, string> = {
  tech_ai: "Tech & AI",
  semiconductors: "Semiconductors",
  software_systems: "Software & Systems",
  data_ml_research: "ML & Data Research",
  robotics_hardware: "Robotics & Hardware",
  cybersecurity: "Cybersecurity",
  aviation_aerospace: "Aviation & Aerospace",
  biotech_medicine: "Biotech & Medicine",
  science_chem: "Science & Chemistry",
  longevity_neuro: "Longevity & Neuro",
  physics_space: "Physics & Space",
  climate_energy: "Climate & Energy",
  climate_earth: "Earth & Ecology",
  clean_materials: "Clean Materials",
  world_markets: "World & Markets",
  economics_macro: "Economics & Macro",
  finance_investing: "Finance & Investing",
  geopolitics: "Geopolitics",
  law_policy: "Law & Policy",
  supply_chain_mfg: "Supply Chain & Mfg",
  urbanism_transit: "Cities & Transit",
  history_philosophy: "History & Philosophy",
  culture: "Culture & Curiosities",
  books_essays: "Books & Essays",
  architecture_design: "Architecture & Design",
  education_learning: "Education",
  sports: "Sports & Cricket",
};

/**
 * Strict privacy filter: strip banking, auth, mail, cloud workspaces,
 * shopping carts, local network hosts, search query URLs, and medical portals
 * BEFORE extracting any interest signals.
 */
const SENSITIVE_HOST_RE =
  /(^|\.)(localhost|127\.0\.0\.1|0\.0\.0\.0|mail\.google\.com|gmail\.com|outlook\.(live|office)\.com|mail\.yahoo\.com|proton\.me|calendar\.google\.com|drive\.google\.com|docs\.google\.com|sheets\.google\.com|meet\.google\.com|zoom\.us|slack\.com|teams\.microsoft\.com|accounts\.google\.com|login\.|auth\.|sso\.|okta\.com|duo\.com|1password\.com|bitwarden\.com|lastpass\.com|chase\.com|bankofamerica\.com|wellsfargo\.com|citi\.com|capitalone\.com|americanexpress\.com|paypal\.com|venmo\.com|schwab\.com|fidelity\.com|vanguard\.com|robinhood\.com|coinbase\.com|turbotax\.|irs\.gov|mychart\.|kaiserpermanente\.org|zocdoc\.com|amazon\.(com|in|co\.uk)|ebay\.com|walmart\.com|target\.com|costco\.com|instacart\.com|doordash\.com|ubereats\.com|airbnb\.com|expedia\.com|whatsapp\.com|messenger\.com|web\.telegram\.org|pornhub\.com|xvideos\.com|onlyfans\.com)$/i;

const PRIVATE_IP_HOST_RE =
  /^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|.*\.local)$/;

const SENSITIVE_URL_PATH_RE =
  /(\/login|\/signin|\/sign-in|\/oauth|\/auth\/|\/checkout|\/cart|\/orders|\/billing|\/invoice|\/account\/settings|\/password|\/search\?|google\.[a-z.]+\/search|bing\.com\/search|duckduckgo\.com\/\?q=)/i;

const SENSITIVE_TITLE_RE =
  /\b(sign in|log in|two-factor|2fa|one-time password|verification code|checkout|order confirmation|shopping cart|inbox\s*\(|direct messages|mychart|tax return|bank statement|credit card statement|reset password)\b/i;

export function isSensitiveHistoryEntry(url?: string, title?: string): boolean {
  const cleanUrl = (url || "").trim();
  const cleanTitle = (title || "").trim();
  if (cleanUrl) {
    if (/^(chrome|chrome-extension|about|file|javascript|data|edge|safari-extension):/i.test(cleanUrl)) {
      return true;
    }
    try {
      const parsed = new URL(cleanUrl);
      const host = parsed.hostname.toLowerCase();
      if (PRIVATE_IP_HOST_RE.test(host) || SENSITIVE_HOST_RE.test(host)) {
        return true;
      }
      if (SENSITIVE_URL_PATH_RE.test(cleanUrl)) {
        return true;
      }
    } catch {
      // Non-URL string; evaluate title below
    }
  }
  if (cleanTitle && SENSITIVE_TITLE_RE.test(cleanTitle)) {
    return true;
  }
  return false;
}

const HOST_DOMAIN_MAP: Array<[RegExp, string]> = [
  [/(semianalysis|semiengineering|semiwiki|anandtech|tomshardware|servethehome|eetimes|tsmc|asml|lamresearch)/i, "semiconductors"],
  [/(openai\.com|anthropic\.com|deepmind\.google|theverge\.com|techcrunch\.com|stratechery\.com|arstechnica\.com|wired\.com|technologyreview\.com|platformer\.news)/i, "tech_ai"],
  [/(huggingface\.co|arxiv\.org\/(abs|pdf)\/(cs\.|stat\.)|paperswithcode\.com|distill\.pub|bair\.berkeley\.edu|research\.google|kaggle\.com)/i, "data_ml_research"],
  [/(news\.ycombinator\.com|lobste\.rs|github\.com|gitlab\.com|stackoverflow\.com|infoq\.com|cloudflare\.com\/blog|tailscale\.com|rust-lang\.org|lwn\.net|martinfowler\.com)/i, "software_systems"],
  [/(spectrum\.ieee\.org|robohub\.org|hackaday\.com|therobotreport\.com)/i, "robotics_hardware"],
  [/(krebsonsecurity\.com|schneier\.com|bleepingcomputer\.com|thehackernews\.com|darkreading\.com|troyhunt\.com)/i, "cybersecurity"],
  [/(statnews\.com|biorxiv\.org|medrxiv\.org|pubmed\.ncbi\.nlm\.nih\.gov|genengnews\.com|nature\.com\/nbt|nejm\.org|thelancet\.com)/i, "biotech_medicine"],
  [/(neurosciencenews\.com|fightaging\.org|peterattiamd\.com|hubermanlab\.com)/i, "longevity_neuro"],
  [/(cen\.acs\.org|chemistryworld\.com|pubs\.acs\.org|rsc\.org|nature\.com\/nmat|phys\.org|sciencedaily\.com)/i, "science_chem"],
  [/(quantamagazine\.org|physicsworld\.com|spacenews\.com|spaceflightnow\.com|nasa\.gov|arxiv\.org\/(abs|pdf)\/(quant-ph|astro-ph|hep-|cond-mat))/i, "physics_space"],
  [/(simpleflying\.com|aviationweek\.com|flightglobal\.com)/i, "aviation_aerospace"],
  [/(canarymedia\.com|carbonbrief\.org|utilitydive\.com|cleantechnica\.com|volts\.wtf)/i, "climate_energy"],
  [/(e360\.yale\.edu|insideclimatenews\.org|mongabay\.com|grist\.org)/i, "climate_earth"],
  [/(wsj\.com|ft\.com|economist\.com|reuters\.com|bloomberg\.com|bbc\.(com|co\.uk)|cnbc\.com|npr\.org|apnews\.com)/i, "world_markets"],
  [/(nber\.org|fredblog\.stlouisfed\.org|marginalrevolution\.com|imf\.org|bis\.org)/i, "economics_macro"],
  [/(seekingalpha\.com|marketwatch\.com|morningstar\.com|sec\.gov|calculatedriskblog\.com|alphaarchitect\.com|barrons\.com)/i, "finance_investing"],
  [/(foreignaffairs\.com|warontherocks\.com|thediplomat\.com|dw\.com|csis\.org)/i, "geopolitics"],
  [/(scotusblog\.com|eff\.org|techdirt\.com|lawfaremedia\.org)/i, "law_policy"],
  [/(freightwaves\.com|supplychaindive\.com|manufacturingdive\.com)/i, "supply_chain_mfg"],
  [/(strongtowns\.org|streetsblog\.org|smartcitiesdive\.com|citylab\.com)/i, "urbanism_transit"],
  [/(aeon\.co|psyche\.co|publicdomainreview\.org|dailynous\.com)/i, "history_philosophy"],
  [/(lrb\.co\.uk|themarginalian\.org|lithub\.com|newyorker\.com|theatlantic\.com|nybooks\.com|goodreads\.com)/i, "books_essays"],
  [/(atlasobscura\.com|mentalfloss\.com|99percentinvisible\.org)/i, "culture"],
  [/(dezeen\.com|archdaily\.com|core77\.com)/i, "architecture_design"],
  [/(edsurge\.com|insidehighered\.com|chronicle\.com)/i, "education_learning"],
  [/(espncricinfo\.com|cricbuzz\.com|espn\.com|theathletic\.com|bbc\.co\.uk\/sport|formula1\.com)/i, "sports"],
];

const CHANNEL_DOMAIN_MAP: Array<[RegExp, string]> = [
  [/(asianometry|semianalysis|high yield|branch education)/i, "semiconductors"],
  [/(dwarkesh|two minute papers|andrej karpathy|yannic kilcher|ai explained|matthew berman|latent space|hard fork|lex fridman)/i, "tech_ai"],
  [/(3blue1brown|statquest|welch labs)/i, "data_ml_research"],
  [/(fireship|computerphile|bytebytego|theo|primeagen|dreams of code)/i, "software_systems"],
  [/(veritasium|sabine hossenfelder|pbs space time|anton petrov|scott manley|everyday astronaut)/i, "physics_space"],
  [/(real engineering|practical engineering|stuff made here|mark rober|james bruton)/i, "robotics_hardware"],
  [/(nilered|periodic videos|applied science)/i, "science_chem"],
  [/(huberman lab|peter attia|foundmyfitness)/i, "longevity_neuro"],
  [/(undecided with matt ferrell|just have a think|technology connections)/i, "climate_energy"],
  [/(acquired|odd lots|bloomberg|cnbc|plain bagel|patrick boyle|ben felix|rational reminder)/i, "finance_investing"],
  [/(not just bikes|city beautiful|rmtransit)/i, "urbanism_transit"],
  [/(fall of civilizations|historia civilis|oversimplified|dan carlin|polymatter|wendover|real life lore)/i, "history_philosophy"],
  [/(espncricinfo|icc|cricket|f1|nba|nfl|premier league)/i, "sports"],
];

const LOCAL_NEWS_HOST_CITIES: Array<[RegExp, BlueprintCity]> = [
  [/(mercurynews\.com|sanjosespotlight\.com|siliconvalley\.com|caltrain\.com)/i, { name: "San Jose, CA", lat: 37.3382, lon: -121.8863, expires_at: null }],
  [/(sfchronicle\.com|sfgate\.com|sfstandard\.com|kqed\.org|bart\.gov)/i, { name: "San Francisco, CA", lat: 37.7749, lon: -122.4194, expires_at: null }],
  [/(gothamist\.com|thecity\.nyc|ny1\.com|mta\.info)/i, { name: "New York, NY", lat: 40.7128, lon: -74.006, expires_at: null }],
  [/(bostonglobe\.com|wbur\.org|mbta\.com)/i, { name: "Boston, MA", lat: 42.3601, lon: -71.0589, expires_at: null }],
  [/(seattletimes\.com|geekwire\.com)/i, { name: "Seattle, WA", lat: 47.6062, lon: -122.3321, expires_at: null }],
  [/(austinchronicle\.com|statesman\.com|texastribune\.org)/i, { name: "Austin, TX", lat: 30.2672, lon: -97.7431, expires_at: null }],
  [/(chicagotribune\.com|blockclubchicago\.org)/i, { name: "Chicago, IL", lat: 41.8781, lon: -87.6298, expires_at: null }],
  [/(standard\.co\.uk|londonist\.com|tfl\.gov\.uk)/i, { name: "London, UK", lat: 51.5072, lon: -0.1276, expires_at: null }],
  [/(deccanherald\.com|bangaloremirror)/i, { name: "Bengaluru, IN", lat: 12.9716, lon: 77.5946, expires_at: null }],
  [/(lokmat\.com|esakal\.com|maharashtratimes\.com|loksatta\.com)/i, { name: "Sangli, IN", lat: 16.8524, lon: 74.5815, expires_at: null }],
  [/(punemirror|hindustantimes\.com\/cities\/pune)/i, { name: "Pune, IN", lat: 18.5204, lon: 73.8567, expires_at: null }],
  [/(mid-day\.com|mumbaimirror)/i, { name: "Mumbai, IN", lat: 19.076, lon: 72.8777, expires_at: null }],
  [/(japantimes\.co\.jp)/i, { name: "Tokyo, JP", lat: 35.6762, lon: 139.6503, expires_at: null }],
];

const UNIVERSITY_HOST_MAP: Array<[RegExp, string]> = [
  [/stanford\.edu/i, "Stanford University"],
  [/mit\.edu/i, "MIT"],
  [/berkeley\.edu/i, "UC Berkeley"],
  [/cmu\.edu/i, "Carnegie Mellon University"],
  [/caltech\.edu/i, "Caltech"],
  [/harvard\.edu/i, "Harvard University"],
  [/princeton\.edu/i, "Princeton University"],
  [/cornell\.edu/i, "Cornell University"],
  [/columbia\.edu/i, "Columbia University"],
  [/gatech\.edu/i, "Georgia Tech"],
  [/utexas\.edu/i, "UT Austin"],
  [/illinois\.edu/i, "UIUC"],
  [/umich\.edu/i, "University of Michigan"],
  [/washington\.edu/i, "University of Washington"],
  [/ucla\.edu/i, "UCLA"],
  [/ucsd\.edu/i, "UC San Diego"],
  [/purdue\.edu/i, "Purdue University"],
  [/ox\.ac\.uk/i, "University of Oxford"],
  [/cam\.ac\.uk/i, "University of Cambridge"],
  [/ethz\.ch/i, "ETH Zurich"],
  [/iitb\.ac\.in/i, "IIT Bombay"],
  [/iitd\.ac\.in/i, "IIT Delhi"],
  [/iitm\.ac\.in/i, "IIT Madras"],
  [/iitk\.ac\.in/i, "IIT Kanpur"],
  [/iitkgp\.ac\.in/i, "IIT Kharagpur"],
  [/iisc\.ac\.in/i, "IISc Bengaluru"],
  [/bits-pilani\.ac\.in/i, "BITS Pilani"],
  [/ictmumbai\.edu\.in/i, "ICT Mumbai"],
  [/coep\.org\.in/i, "COEP Pune"],
  [/vjti\.ac\.in/i, "VJTI Mumbai"],
  [/walchandsangli\.ac\.in/i, "Walchand College of Engineering"],
];

const INSTITUTION_HOST_MAP: Array<[RegExp, string]> = [
  [/lamresearch\.com/i, "Lam Research"],
  [/appliedmaterials\.com/i, "Applied Materials"],
  [/kla\.com/i, "KLA"],
  [/asml\.com/i, "ASML"],
  [/tsmc\.com/i, "TSMC"],
  [/nvidia\.com/i, "NVIDIA"],
  [/intel\.com/i, "Intel"],
  [/deepmind\.google/i, "Google DeepMind"],
  [/openai\.com/i, "OpenAI"],
  [/anthropic\.com/i, "Anthropic"],
  [/stripe\.com/i, "Stripe"],
  [/spacex\.com/i, "SpaceX"],
  [/broadinstitute\.org/i, "Broad Institute"],
  [/isro\.gov\.in/i, "ISRO"],
];

const ENTITY_PATTERNS: Array<[RegExp, string, string?]> = [
  [/\bnvidia\b/i, "NVIDIA", "NVDA"],
  [/\basml\b/i, "ASML", "ASML"],
  [/\btsmc\b/i, "TSMC", "TSM"],
  [/\blam research\b/i, "Lam Research", "LRCX"],
  [/\bapplied materials\b/i, "Applied Materials", "AMAT"],
  [/\bhigh-na euv\b|\beuv lithography\b/i, "EUV Lithography"],
  [/\bopenai\b/i, "OpenAI"],
  [/\banthropic\b|\bclaude\b/i, "Anthropic"],
  [/\bdeepmind\b|\bgemini\b/i, "DeepMind"],
  [/\bcrispr\b/i, "CRISPR"],
  [/\bglp-1\b|\bozempic\b|\bsemaglutide\b/i, "GLP-1"],
  [/\bkubernetes\b|\bk8s\b/i, "Kubernetes"],
  [/\brust\b\s+(lang|programming|async|compiler)/i, "Rust"],
  [/\bquantum computing\b|\bqubit/i, "Quantum Computing"],
  [/\bsolid-state batter/i, "Solid-State Batteries"],
  [/\bnuclear fusion\b|\bsmr\b/i, "Nuclear Energy"],
  [/\bcaltrain\b|\bbart\b/i, "Bay Area Transit"],
  [/\bspacex\b|\bstarship\b/i, "SpaceX"],
  [/\bfederal reserve\b|\bfomc\b/i, "Federal Reserve"],
  [/\brbi\b|\bsensex\b|\bnifty\b/i, "Indian Markets", "^NSEI"],
  [/\bcricket\b|\bipl\b|\bbcci\b/i, "Cricket"],
  [/\bhumanoid robot/i, "Humanoid Robotics"],
  [/\bhbm\b|\bco-packaged optics\b|\bcowos\b/i, "Advanced Packaging"],
];

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}

export function parseHistoryText(
  rawText: string,
  fileName = ""
): { format: HistorySourceFormat; items: RawHistoryItem[] } {
  const trimmed = (rawText || "").trim();
  const lowerName = fileName.toLowerCase();

  // 1. JSON (Chrome BrowserHistory.json, YouTube watch-history.json, Google MyActivity.json)
  if (trimmed.startsWith("{") || trimmed.startsWith("[") || lowerName.endsWith(".json")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (hasPrototypePollutionKeys(parsed)) {
        throw new Error("Rejected JSON file containing unsafe keys.");
      }

      // Chrome Takeout: { "Browser History": [...] }
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        Array.isArray((parsed as Record<string, unknown>)["Browser History"])
      ) {
        const arr = (parsed as { "Browser History": Array<Record<string, unknown>> })[
          "Browser History"
        ];
        const items: RawHistoryItem[] = arr.slice(0, MAX_ITEMS_TO_ANALYZE).map((row) => ({
          title: String(row.title || "").trim(),
          url: String(row.url || "").trim(),
          timestampMs:
            typeof row.time_usec === "number" ? Math.round(row.time_usec / 1000) : undefined,
        }));
        return { format: "chrome_takeout", items };
      }

      // YouTube watch-history.json or Google MyActivity.json (top-level array)
      if (Array.isArray(parsed)) {
        const isYouTube = parsed
          .slice(0, 10)
          .some(
            (r) =>
              r &&
              typeof r === "object" &&
              (String((r as Record<string, unknown>).header || "").toLowerCase().includes("youtube") ||
                String((r as Record<string, unknown>).title || "").startsWith("Watched "))
          );

        const items: RawHistoryItem[] = parsed.slice(0, MAX_ITEMS_TO_ANALYZE).map((rawRow) => {
          const row = (rawRow && typeof rawRow === "object" ? rawRow : {}) as Record<string, unknown>;
          let title = String(row.title || "").trim();
          title = title.replace(/^(Watched|Visited|Read|Searched for)\s+/i, "");
          const subs = Array.isArray(row.subtitles)
            ? (row.subtitles as Array<Record<string, unknown>>)
            : [];
          const channel = subs[0]?.name ? String(subs[0].name).trim() : undefined;
          const timeStr = String(row.time || "");
          const ts = timeStr ? Date.parse(timeStr) : NaN;
          return {
            title,
            url: String(row.titleUrl || row.url || "").trim(),
            channel,
            timestampMs: Number.isNaN(ts) ? undefined : ts,
          };
        });
        return { format: isYouTube ? "youtube_takeout" : "google_activity", items };
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("unsafe keys")) throw err;
      // Fall through to other formats
    }
  }

  // 2. OPML (RSS feed subscriptions)
  if (lowerName.endsWith(".opml") || /<opml\b/i.test(trimmed.slice(0, 600))) {
    const items: RawHistoryItem[] = [];
    const outlineRe = /<outline\b([^>]+?)\/?>/gi;
    let m: RegExpExecArray | null;
    while ((m = outlineRe.exec(trimmed)) !== null && items.length < MAX_ITEMS_TO_ANALYZE) {
      const attrs = m[1];
      const getAttr = (name: string) => {
        const am = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(attrs);
        return am ? decodeHtmlEntities(am[1]).trim() : "";
      };
      const title = getAttr("title") || getAttr("text");
      const xmlUrl = getAttr("xmlUrl");
      const htmlUrl = getAttr("htmlUrl");
      if (title || xmlUrl || htmlUrl) {
        items.push({
          title,
          url: htmlUrl || xmlUrl,
          xmlUrl: xmlUrl || undefined,
        });
      }
    }
    return { format: "opml", items };
  }

  // 3. Browser Bookmarks HTML (Netscape Bookmark File)
  if (
    lowerName.endsWith(".html") ||
    lowerName.endsWith(".htm") ||
    /<!DOCTYPE\s+NETSCAPE-Bookmark-file/i.test(trimmed.slice(0, 500)) ||
    /<a\s+[^>]*href\s*=/i.test(trimmed.slice(0, 2000))
  ) {
    const items: RawHistoryItem[] = [];
    let currentFolder = "";
    const tokenRe = /<h3[^>]*>([\s\S]*?)<\/h3>|<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(trimmed)) !== null && items.length < MAX_ITEMS_TO_ANALYZE) {
      if (m[1] !== undefined) {
        currentFolder = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, "")).trim();
      } else {
        const attrs = m[2] || "";
        const label = decodeHtmlEntities((m[3] || "").replace(/<[^>]+>/g, "")).trim();
        const hrefMatch = /\bhref\s*=\s*"([^"]+)"/i.exec(attrs);
        const addDateMatch = /\badd_date\s*=\s*"(\d+)"/i.exec(attrs);
        const url = hrefMatch ? decodeHtmlEntities(hrefMatch[1]).trim() : "";
        const tsSec = addDateMatch ? Number(addDateMatch[1]) : NaN;
        if (url || label) {
          items.push({
            title: label,
            url,
            folder: currentFolder || undefined,
            timestampMs: Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : undefined,
          });
        }
      }
    }
    return { format: "bookmarks_html", items };
  }

  // 4. Read-it-later CSV (Pocket, Instapaper, Readwise, Raindrop)
  if (lowerName.endsWith(".csv") || (trimmed.includes(",") && /^[^,\n]*(url|title|link)/i.test(trimmed.split("\n")[0] || ""))) {
    const rows = parseCsvRows(trimmed);
    if (rows.length >= 2) {
      const headers = rows[0].map((h) => h.trim().toLowerCase());
      const urlIdx = headers.findIndex((h) => ["url", "link", "address", "uri"].includes(h));
      const titleIdx = headers.findIndex((h) => ["title", "name", "headline"].includes(h));
      const tagIdx = headers.findIndex((h) => ["tags", "folder", "category", "collections"].includes(h));
      const items: RawHistoryItem[] = [];
      for (let i = 1; i < rows.length && items.length < MAX_ITEMS_TO_ANALYZE; i += 1) {
        const r = rows[i];
        const url = urlIdx >= 0 ? (r[urlIdx] || "").trim() : "";
        const title = titleIdx >= 0 ? (r[titleIdx] || "").trim() : "";
        const folder = tagIdx >= 0 ? (r[tagIdx] || "").trim() : undefined;
        if (url || title) {
          items.push({ title, url, folder });
        }
      }
      if (items.length > 0) {
        return { format: "csv_links", items };
      }
    }
  }

  // 5. Plain text list of URLs, channels, sites, or titles (newline, semicolon, or comma separated)
  const rawTokens = trimmed.includes("\n")
    ? trimmed.split(/\r?\n/)
    : trimmed.split(/[;]+|,\s+/);
  const lines = rawTokens
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, MAX_ITEMS_TO_ANALYZE);
  const items: RawHistoryItem[] = lines.map((line) => {
    const urlMatch = line.match(/https?:\/\/\S+/i);
    let url = urlMatch ? urlMatch[0] : undefined;
    if (!url && /^[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(line)) {
      url = `https://${line}`;
    }
    const title = line.replace(/https?:\/\/\S+/gi, "").replace(/^[-•*\d.)\s]+/, "").trim();
    return { title: title || line, url };
  });
  return { format: "plain_text", items };
}

function classifySingleItemDomain(item: RawHistoryItem): string[] {
  const hits: string[] = [];
  const urlOrTitle = [item.url, item.title].filter(Boolean).join(" ");
  if (urlOrTitle) {
    for (const [re, dom] of HOST_DOMAIN_MAP) {
      if (re.test(urlOrTitle)) hits.push(dom);
    }
  }
  const chanOrTitle = [item.channel, item.title].filter(Boolean).join(" ");
  if (chanOrTitle) {
    for (const [re, dom] of CHANNEL_DOMAIN_MAP) {
      if (re.test(chanOrTitle)) hits.push(dom);
    }
  }
  return Array.from(new Set(hits));
}

export function analyzeHistoryItems(
  items: RawHistoryItem[],
  format: HistorySourceFormat,
  options?: {
    catalog?: SourcesCatalog | null;
    existingBlueprint?: Blueprint | null;
    nowMs?: number;
  }
): HistoryAnalysisResult {
  const nowMs = options?.nowMs ?? Date.now();
  const allowedDomains = new Set<string>(
    options?.catalog?.allowed_domain_ids ||
      Object.keys(options?.catalog?.domains || {}) ||
      Object.keys(DOMAIN_PRETTY_LABELS)
  );

  let filteredPrivateCount = 0;
  const kept: RawHistoryItem[] = [];
  for (const item of items.slice(0, MAX_ITEMS_TO_ANALYZE)) {
    if (!item.title && !item.url && !item.channel) continue;
    if (isSensitiveHistoryEntry(item.url, item.title)) {
      filteredPrivateCount += 1;
      continue;
    }
    kept.push(item);
  }

  const domainScores = new Map<string, number>();
  const domainCounts = new Map<string, number>();
  const entityCounts = new Map<string, number>();
  const detectedTickers = new Set<string>();
  const detectedCitiesMap = new Map<string, BlueprintCity>();
  const almaMaterSet = new Set<string>();
  const pastInstitutionsSet = new Set<string>();
  const opmlFeeds: DetectedOpmlFeed[] = [];

  const textCorpusParts: string[] = [];

  for (const item of kept) {
    let recencyMult = 1.0;
    if (item.timestampMs && Number.isFinite(item.timestampMs)) {
      const ageDays = Math.max(0, (nowMs - item.timestampMs) / 86_400_000);
      if (ageDays <= 14) recencyMult = 1.6;
      else if (ageDays <= 60) recencyMult = 1.25;
    }

    // Direct host / YouTube channel authority classification
    const directDomains = classifySingleItemDomain(item);
    for (const dom of directDomains) {
      if (allowedDomains.size > 0 && !allowedDomains.has(dom)) continue;
      domainScores.set(dom, (domainScores.get(dom) || 0) + 2.5 * recencyMult);
      domainCounts.set(dom, (domainCounts.get(dom) || 0) + 1);
    }

    // Local news host -> city detection + alma mater / institution host detection
    if (item.url) {
      for (const [re, city] of LOCAL_NEWS_HOST_CITIES) {
        if (re.test(item.url)) {
          detectedCitiesMap.set(city.name.toLowerCase(), city);
        }
      }
      for (const [re, uni] of UNIVERSITY_HOST_MAP) {
        if (re.test(item.url)) almaMaterSet.add(uni);
      }
      for (const [re, org] of INSTITUTION_HOST_MAP) {
        if (re.test(item.url)) pastInstitutionsSet.add(org);
      }
    }

    // Valid public OPML RSS feeds
    if (item.xmlUrl && isSafePublicFeedUrl(item.xmlUrl) && opmlFeeds.length < 15) {
      opmlFeeds.push({
        name: (item.title || new URL(item.xmlUrl).hostname).slice(0, 60),
        url: item.xmlUrl,
        domain: directDomains[0],
      });
    }

    const combinedText = [item.title, item.channel, item.folder].filter(Boolean).join(" ");
    if (combinedText.length >= 4) {
      textCorpusParts.push(combinedText);
      for (const [re, entity, ticker] of ENTITY_PATTERNS) {
        if (re.test(combinedText)) {
          entityCounts.set(entity, (entityCounts.get(entity) || 0) + recencyMult);
          if (ticker) detectedTickers.add(ticker);
        }
      }
    }
  }

  // Run the full 27-domain keyword & city matcher on the aggregated cleaned titles/folders/channels
  const joinedCorpus = textCorpusParts.slice(0, 1200).join("\n");
  const textInferred = inferBlueprintFromText(joinedCorpus || "technology science world", {
    catalog: options?.catalog,
  });

  // Blend keyword-inferred domains into scores (ensures titles without known hostnames still map cleanly!)
  textInferred.matchedDomains.forEach((dom, idx) => {
    if (allowedDomains.size > 0 && !allowedDomains.has(dom)) return;
    const bonus = Math.max(1.5, 5 - idx * 0.6);
    domainScores.set(dom, (domainScores.get(dom) || 0) + bonus);
    if (!domainCounts.has(dom)) {
      domainCounts.set(dom, 1);
    }
  });

  // Merge inferred cities (skip generic fallback San Francisco unless actually mentioned!)
  for (const c of textInferred.blueprint.profile.cities) {
    const shortLower = c.name.split(",")[0].trim().toLowerCase();
    if (
      shortLower !== "san francisco" ||
      /\bsan francisco\b|\bsfgate\b|\bsfchronicle\b/i.test(joinedCorpus)
    ) {
      detectedCitiesMap.set(c.name.toLowerCase(), c);
    }
  }

  const rankedDomains = Array.from(domainScores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  const totalScore = rankedDomains.reduce((sum, [, s]) => sum + s, 0) || 1;

  const topDomains: DetectedDomainInterest[] = rankedDomains.map(([domain, score]) => ({
    domain,
    label:
      options?.catalog?.domains?.[domain]?.label ||
      DOMAIN_PRETTY_LABELS[domain] ||
      domain.replace(/_/g, " "),
    score: Number(score.toFixed(1)),
    count: domainCounts.get(domain) || 1,
    sharePct: Math.max(5, Math.round((score / totalScore) * 100)),
  }));

  const boostEntities = Array.from(entityCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([e]) => e);

  for (const t of textInferred.blueprint.profile.watchlist) {
    if (detectedTickers.size < 8) detectedTickers.add(t);
  }

  // Extract alma mater & past institutions from combined cleaned titles/folders too
  const extractedBg = extractAlmaMaterAndInstitutions(joinedCorpus);
  for (const u of extractedBg.almaMater) almaMaterSet.add(u);
  for (const org of extractedBg.pastInstitutions) pastInstitutionsSet.add(org);

  const almaMater = Array.from(almaMaterSet).slice(0, 5);
  const pastInstitutions = Array.from(pastInstitutionsSet).slice(0, 8);
  const cities = Array.from(detectedCitiesMap.values()).slice(0, 5);
  const suggestLocalNews = cities.length > 0;

  const suggestedBlueprint = buildBlueprintFromHistorySummary(
    {
      topDomains,
      boostEntities,
      tickers: Array.from(detectedTickers).slice(0, 10),
      cities,
      almaMater,
      pastInstitutions,
      opmlFeeds,
      suggestLocalNews,
    },
    options?.existingBlueprint
  );

  return {
    sourceFormat: format,
    sourceLabel: FORMAT_LABELS[format],
    totalScanned: items.length,
    keptCount: kept.length,
    filteredPrivateCount,
    topDomains,
    boostEntities,
    tickers: Array.from(detectedTickers).slice(0, 10),
    cities,
    almaMater,
    pastInstitutions,
    opmlFeeds,
    suggestLocalNews,
    suggestedBlueprint,
  };
}

export function buildBlueprintFromHistorySummary(
  summary: {
    topDomains: DetectedDomainInterest[];
    boostEntities: string[];
    tickers: string[];
    cities: BlueprintCity[];
    almaMater?: string[];
    pastInstitutions?: string[];
    opmlFeeds?: DetectedOpmlFeed[];
    suggestLocalNews?: boolean;
  },
  existingBlueprint?: Blueprint | null
): Blueprint {
  const base = existingBlueprint ? structuredClone(existingBlueprint) : createDefaultBlueprint();
  const chosenDomains = summary.topDomains.slice(0, 5);

  const sections: BlueprintSection[] = chosenDomains.map((d) => {
    const matchingFeeds = (summary.opmlFeeds || [])
      .filter((f) => f.domain === d.domain && isSafePublicFeedUrl(f.url))
      .slice(0, 5)
      .map((f) => ({ name: f.name, url: f.url }));
    return {
      slug: d.domain,
      title: d.label.slice(0, 60),
      source_domains: [d.domain],
      stories: 6,
      include_podcasts: d.domain !== "sports",
      outside_bubble_slot: true,
      expires_at: null,
      ...(matchingFeeds.length > 0 ? { custom_feeds: matchingFeeds } : {}),
    };
  });

  const mergedCities =
    summary.cities.length > 0
      ? summary.cities.slice(0, 5)
      : base.profile.cities.length > 0
      ? base.profile.cities
      : [{ name: "San Francisco, CA", lat: 37.7749, lon: -122.4194, expires_at: null }];

  if (summary.suggestLocalNews && mergedCities.length > 0) {
    const cityShorts = mergedCities.map((c) => c.name.split(",")[0].trim()).filter(Boolean);
    const title =
      cityShorts.length === 1
        ? `Local Pulse: ${cityShorts[0]}`
        : cityShorts.length === 2
        ? `Local Pulse: ${cityShorts[0]} & ${cityShorts[1]}`
        : `Local Pulse: ${cityShorts.slice(0, 2).join(", ")} +${cityShorts.length - 2}`;
    sections.unshift({
      slug: "local_news",
      title: title.slice(0, 60),
      source_domains: ["world_markets", "urbanism_transit", "economics_macro"],
      stories: 6,
      include_podcasts: false,
      outside_bubble_slot: true,
      expires_at: null,
    });
  }

  const finalSections = sections.length > 0 ? sections.slice(0, 12) : base.sections;
  const mergedWatchlist = Array.from(
    new Set([...summary.tickers, ...base.profile.watchlist])
  )
    .filter((s) => /^[A-Z0-9^.=_-]{1,12}$/.test(s))
    .slice(0, 15);
  const mergedBoosts = Array.from(
    new Set([...summary.boostEntities, ...base.editorial.boost_entities])
  ).slice(0, 25);

  const mergedAlma = Array.from(
    new Set([...(summary.almaMater || []), ...(base.profile.alma_mater || [])])
  ).slice(0, 5);
  const mergedInsts = Array.from(
    new Set([...(summary.pastInstitutions || []), ...(base.profile.past_institutions || [])])
  ).slice(0, 8);

  return {
    ...base,
    profile: {
      ...base.profile,
      field:
        chosenDomains
          .slice(0, 2)
          .map((d) => d.label)
          .join(" & ")
          .slice(0, 100) || base.profile.field,
      ...(mergedAlma.length > 0 ? { alma_mater: mergedAlma } : {}),
      ...(mergedInsts.length > 0 ? { past_institutions: mergedInsts } : {}),
      cities: mergedCities,
      watchlist: mergedWatchlist,
      outside_bubble_locked: true,
    },
    editorial: {
      ...base.editorial,
      boost_entities: mergedBoosts,
    },
    sections: finalSections,
  };
}

export async function analyzeHistoryFile(
  file: File,
  options?: { catalog?: SourcesCatalog | null; existingBlueprint?: Blueprint | null }
): Promise<HistoryAnalysisResult> {
  if (file.size > MAX_HISTORY_FILE_BYTES) {
    throw new Error(
      "File exceeds 25 MB limit. For huge Google Takeout exports, drop just BrowserHistory.json or watch-history.json."
    );
  }
  const text = await file.text();
  if (!text.trim()) {
    throw new Error("That file is empty.");
  }
  const { format, items } = parseHistoryText(text, file.name);
  if (items.length === 0) {
    throw new Error(
      "Could not find bookmarks, history items, or links in that file. Try Chrome/Safari Bookmarks HTML, YouTube/Chrome Takeout JSON, OPML, or CSV."
    );
  }
  return analyzeHistoryItems(items, format, options);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function encodeHistoryProfileToHash(payload: CompactHistoryProfilePayload): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return `#history_profile=${bytesToBase64Url(bytes)}`;
}

/**
 * Decodes an anonymized interest summary handed off by the Morning Gazette Chrome Extension
 * via `#history_profile=<base64url>`. Zero raw URLs are ever accepted or stored.
 */
export function decodeHistoryProfileFromHash(
  hash: string,
  options?: { catalog?: SourcesCatalog | null; existingBlueprint?: Blueprint | null }
): { analysis: HistoryAnalysisResult | null; error?: string } {
  const match = (hash || "").match(/history_profile=([A-Za-z0-9_-]+)/);
  if (!match) return { analysis: null };
  if (match[1].length > MAX_HASH_PAYLOAD_BYTES) {
    return { analysis: null, error: "History profile payload is too large." };
  }
  try {
    const jsonStr = new TextDecoder().decode(base64UrlToBytes(match[1]));
    const parsed = JSON.parse(jsonStr) as unknown;
    if (!parsed || typeof parsed !== "object" || hasPrototypePollutionKeys(parsed)) {
      return { analysis: null, error: "Invalid history profile payload." };
    }
    const obj = parsed as Partial<CompactHistoryProfilePayload>;
    if (obj.v !== 1 || !Array.isArray(obj.domains)) {
      return { analysis: null, error: "Unsupported history profile format." };
    }

    const allowedDomains = new Set<string>(
      options?.catalog?.allowed_domain_ids ||
        Object.keys(options?.catalog?.domains || {}) ||
        Object.keys(DOMAIN_PRETTY_LABELS)
    );

    const validDomains = obj.domains
      .filter(
        (d): d is { id: string; score: number; count: number } =>
          Boolean(
            d &&
              typeof d.id === "string" &&
              allowedDomains.has(d.id) &&
              typeof d.score === "number" &&
              Number.isFinite(d.score) &&
              d.score > 0
          )
      )
      .slice(0, 8);

    if (validDomains.length === 0) {
      return { analysis: null, error: "No matching editorial topics found in synced Chrome history." };
    }

    const totalScore = validDomains.reduce((s, d) => s + d.score, 0) || 1;
    const topDomains: DetectedDomainInterest[] = validDomains.map((d) => ({
      domain: d.id,
      label:
        options?.catalog?.domains?.[d.id]?.label ||
        DOMAIN_PRETTY_LABELS[d.id] ||
        d.id.replace(/_/g, " "),
      score: Number(d.score.toFixed(1)),
      count: Math.max(1, Math.round(Number(d.count || 1))),
      sharePct: Math.max(5, Math.round((d.score / totalScore) * 100)),
    }));

    const boostEntities = Array.isArray(obj.boost_entities)
      ? obj.boost_entities
          .map((e) => String(e || "").trim().slice(0, 60))
          .filter(Boolean)
          .slice(0, 10)
      : [];

    const tickers = Array.isArray(obj.tickers)
      ? obj.tickers
          .map((t) => String(t || "").trim().toUpperCase())
          .filter((t) => /^[A-Z0-9^.=_-]{1,12}$/.test(t))
          .slice(0, 10)
      : [];

    const cities: BlueprintCity[] = Array.isArray(obj.cities)
      ? obj.cities
          .filter(
            (c): c is BlueprintCity =>
              Boolean(
                c &&
                  typeof c.name === "string" &&
                  c.name.trim().length > 0 &&
                  typeof c.lat === "number" &&
                  Number.isFinite(c.lat) &&
                  c.lat >= -90 &&
                  c.lat <= 90 &&
                  typeof c.lon === "number" &&
                  Number.isFinite(c.lon) &&
                  c.lon >= -180 &&
                  c.lon <= 180
              )
          )
          .slice(0, 5)
          .map((c) => ({
            name: c.name.trim().slice(0, 80),
            lat: Number(c.lat.toFixed(4)),
            lon: Number(c.lon.toFixed(4)),
            expires_at: null,
          }))
      : [];

    const almaMater = Array.isArray(obj.alma_mater)
      ? obj.alma_mater
          .map((u) => String(u || "").trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, 5)
      : [];

    const pastInstitutions = Array.isArray(obj.past_institutions)
      ? obj.past_institutions
          .map((o) => String(o || "").trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, 8)
      : [];

    const suggestLocalNews = cities.length > 0;
    const suggestedBlueprint = buildBlueprintFromHistorySummary(
      {
        topDomains,
        boostEntities,
        tickers,
        cities,
        almaMater,
        pastInstitutions,
        suggestLocalNews,
      },
      options?.existingBlueprint
    );

    return {
      analysis: {
        sourceFormat: "chrome_extension",
        sourceLabel: FORMAT_LABELS.chrome_extension,
        totalScanned: Math.max(0, Math.round(Number(obj.scanned || 0))),
        keptCount: Math.max(0, Math.round(Number(obj.kept || 0))),
        filteredPrivateCount: Math.max(0, Math.round(Number(obj.filtered || 0))),
        topDomains,
        boostEntities,
        tickers,
        cities,
        almaMater,
        pastInstitutions,
        opmlFeeds: [],
        suggestLocalNews,
        suggestedBlueprint,
      },
    };
  } catch {
    return { analysis: null, error: "Could not decode Chrome history profile link." };
  }
}
