/**
 * Morning Gazette — 100% Local Chrome History Interest Analyzer
 * Runs strictly inside the extension popup. Never stores or transmits raw URLs.
 */

const SENSITIVE_HOST_RE =
  /(^|\.)(localhost|127\.0\.0\.1|0\.0\.0\.0|mail\.google\.com|gmail\.com|outlook\.(live|office)\.com|mail\.yahoo\.com|proton\.me|calendar\.google\.com|drive\.google\.com|docs\.google\.com|sheets\.google\.com|meet\.google\.com|zoom\.us|slack\.com|teams\.microsoft\.com|accounts\.google\.com|login\.|auth\.|sso\.|okta\.com|duo\.com|1password\.com|bitwarden\.com|lastpass\.com|chase\.com|bankofamerica\.com|wellsfargo\.com|citi\.com|capitalone\.com|americanexpress\.com|paypal\.com|venmo\.com|schwab\.com|fidelity\.com|vanguard\.com|robinhood\.com|coinbase\.com|turbotax\.|irs\.gov|mychart\.|kaiserpermanente\.org|zocdoc\.com|amazon\.(com|in|co\.uk)|ebay\.com|walmart\.com|target\.com|costco\.com|instacart\.com|doordash\.com|ubereats\.com|airbnb\.com|expedia\.com|whatsapp\.com|messenger\.com|web\.telegram\.org|pornhub\.com|xvideos\.com|onlyfans\.com)$/i;

const PRIVATE_IP_HOST_RE =
  /^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|.*\.local)$/;

const SENSITIVE_URL_PATH_RE =
  /(\/login|\/signin|\/sign-in|\/oauth|\/auth\/|\/checkout|\/cart|\/orders|\/billing|\/invoice|\/account\/settings|\/password|\/search\?|google\.[a-z.]+\/search|bing\.com\/search|duckduckgo\.com\/\?q=)/i;

const SENSITIVE_TITLE_RE =
  /\b(sign in|log in|two-factor|2fa|one-time password|verification code|checkout|order confirmation|shopping cart|inbox\s*\(|direct messages|mychart|tax return|bank statement|credit card statement|reset password)\b/i;

const DOMAIN_LABELS = {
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

const HOST_RULES = [
  [/(semianalysis|semiengineering|semiwiki|anandtech|tomshardware|servethehome|eetimes|tsmc|asml|lamresearch)/i, "semiconductors"],
  [/(openai\.com|anthropic\.com|deepmind\.google|theverge\.com|techcrunch\.com|stratechery\.com|arstechnica\.com|wired\.com|technologyreview\.com)/i, "tech_ai"],
  [/(huggingface\.co|arxiv\.org\/(abs|pdf)\/(cs\.|stat\.)|paperswithcode\.com|bair\.berkeley\.edu|research\.google|kaggle\.com)/i, "data_ml_research"],
  [/(news\.ycombinator\.com|lobste\.rs|github\.com|gitlab\.com|stackoverflow\.com|infoq\.com|cloudflare\.com\/blog|tailscale\.com|rust-lang\.org|lwn\.net)/i, "software_systems"],
  [/(spectrum\.ieee\.org|robohub\.org|hackaday\.com|therobotreport\.com)/i, "robotics_hardware"],
  [/(krebsonsecurity\.com|schneier\.com|bleepingcomputer\.com|thehackernews\.com)/i, "cybersecurity"],
  [/(statnews\.com|biorxiv\.org|medrxiv\.org|pubmed\.ncbi\.nlm\.nih\.gov|genengnews\.com|nature\.com\/nbt)/i, "biotech_medicine"],
  [/(neurosciencenews\.com|fightaging\.org|peterattiamd\.com|hubermanlab\.com)/i, "longevity_neuro"],
  [/(cen\.acs\.org|chemistryworld\.com|pubs\.acs\.org|rsc\.org|nature\.com\/nmat|phys\.org|sciencedaily\.com)/i, "science_chem"],
  [/(quantamagazine\.org|physicsworld\.com|spacenews\.com|spaceflightnow\.com|nasa\.gov|arxiv\.org\/(abs|pdf)\/(quant-ph|astro-ph|hep-|cond-mat))/i, "physics_space"],
  [/(simpleflying\.com|aviationweek\.com)/i, "aviation_aerospace"],
  [/(canarymedia\.com|carbonbrief\.org|utilitydive\.com|cleantechnica\.com|volts\.wtf)/i, "climate_energy"],
  [/(e360\.yale\.edu|insideclimatenews\.org|mongabay\.com|grist\.org)/i, "climate_earth"],
  [/(wsj\.com|ft\.com|economist\.com|reuters\.com|bloomberg\.com|bbc\.(com|co\.uk)|cnbc\.com|npr\.org|apnews\.com)/i, "world_markets"],
  [/(nber\.org|fredblog\.stlouisfed\.org|marginalrevolution\.com|imf\.org)/i, "economics_macro"],
  [/(seekingalpha\.com|marketwatch\.com|morningstar\.com|sec\.gov|calculatedriskblog\.com|alphaarchitect\.com|barrons\.com)/i, "finance_investing"],
  [/(foreignaffairs\.com|warontherocks\.com|thediplomat\.com|dw\.com)/i, "geopolitics"],
  [/(scotusblog\.com|eff\.org|techdirt\.com|lawfaremedia\.org)/i, "law_policy"],
  [/(freightwaves\.com|supplychaindive\.com|manufacturingdive\.com)/i, "supply_chain_mfg"],
  [/(strongtowns\.org|streetsblog\.org|smartcitiesdive\.com)/i, "urbanism_transit"],
  [/(aeon\.co|psyche\.co|publicdomainreview\.org|dailynous\.com)/i, "history_philosophy"],
  [/(lrb\.co\.uk|themarginalian\.org|lithub\.com|newyorker\.com|theatlantic\.com|goodreads\.com)/i, "books_essays"],
  [/(atlasobscura\.com|mentalfloss\.com|99percentinvisible\.org)/i, "culture"],
  [/(dezeen\.com|archdaily\.com|core77\.com)/i, "architecture_design"],
  [/(edsurge\.com|insidehighered\.com)/i, "education_learning"],
  [/(espncricinfo\.com|cricbuzz\.com|espn\.com|theathletic\.com|bbc\.co\.uk\/sport|formula1\.com)/i, "sports"],
];

const KEYWORD_RULES = [
  [/\b(semiconductor|wafer|euv|lithography|tsmc|asml|lam research|foundry|hbm|gpu|chips?)\b/i, "semiconductors"],
  [/\b(artificial intelligence|openai|anthropic|gemini|claude|llm|ai agents?)\b/i, "tech_ai"],
  [/\b(machine learning|deep learning|pytorch|transformer|fine-tuning|hugging face|arxiv)\b/i, "data_ml_research"],
  [/\b(kubernetes|postgres|rust lang|distributed systems|compiler|linux kernel|devops|microservices)\b/i, "software_systems"],
  [/\b(robotics|humanoid robot|autonomous vehicle|embedded|firmware|fpga|lidar)\b/i, "robotics_hardware"],
  [/\b(cybersecurity|ransomware|zero-day|cryptography|infosec|vulnerability)\b/i, "cybersecurity"],
  [/\b(crispr|biotech|genomics|clinical trial|mrna|protein folding|drug discovery|fda approval)\b/i, "biotech_medicine"],
  [/\b(neuroscience|longevity|healthspan|alzheimer|circadian|metabolic health)\b/i, "longevity_neuro"],
  [/\b(chemistry|catalysis|electrochemistry|polymer|materials science|molecular)\b/i, "science_chem"],
  [/\b(quantum computing|astrophysics|spacex|nasa|orbital|exoplanet|particle physics)\b/i, "physics_space"],
  [/\b(solar grid|nuclear fusion|smr|battery storage|clean energy|decarbonization)\b/i, "climate_energy"],
  [/\b(biodiversity|ecology|conservation|ocean warming|climate science)\b/i, "climate_earth"],
  [/\b(solid-state battery|cathode|rare earth|green steel|superconductor)\b/i, "clean_materials"],
  [/\b(federal reserve|inflation|interest rates|gdp|monetary policy|central bank)\b/i, "economics_macro"],
  [/\b(earnings|valuation|stock market|s&p 500|hedge fund|ipo|private equity)\b/i, "finance_investing"],
  [/\b(geopolitics|foreign policy|sanctions|diplomacy|indo-pacific|nato)\b/i, "geopolitics"],
  [/\b(antitrust|supreme court|tech regulation|copyright law|ftc|doj)\b/i, "law_policy"],
  [/\b(supply chain|freight|reshoring|tariff|manufacturing)\b/i, "supply_chain_mfg"],
  [/\b(public transit|high-speed rail|urban planning|housing policy|zoning|caltrain|bart)\b/i, "urbanism_transit"],
  [/\b(philosophy|ancient history|stoicism|historiography|epistemology)\b/i, "history_philosophy"],
  [/\b(book review|literary|memoir|novelist|longform essay)\b/i, "books_essays"],
  [/\b(architecture|industrial design|interior design|bauhaus)\b/i, "architecture_design"],
  [/\b(cricket|ipl|test match|formula 1|nba|premier league|world cup)\b/i, "sports"],
];

const LOCAL_HOST_CITIES = [
  [/(mercurynews\.com|sanjosespotlight\.com|siliconvalley\.com|caltrain\.com)/i, { name: "San Jose, CA", lat: 37.3382, lon: -121.8863 }],
  [/(sfchronicle\.com|sfgate\.com|sfstandard\.com|kqed\.org|bart\.gov)/i, { name: "San Francisco, CA", lat: 37.7749, lon: -122.4194 }],
  [/(gothamist\.com|thecity\.nyc|ny1\.com|mta\.info)/i, { name: "New York, NY", lat: 40.7128, lon: -74.006 }],
  [/(bostonglobe\.com|wbur\.org|mbta\.com)/i, { name: "Boston, MA", lat: 42.3601, lon: -71.0589 }],
  [/(seattletimes\.com|geekwire\.com)/i, { name: "Seattle, WA", lat: 47.6062, lon: -122.3321 }],
  [/(standard\.co\.uk|londonist\.com|tfl\.gov\.uk)/i, { name: "London, UK", lat: 51.5072, lon: -0.1276 }],
  [/(deccanherald\.com|bangaloremirror)/i, { name: "Bengaluru, IN", lat: 12.9716, lon: 77.5946 }],
  [/(lokmat\.com|esakal\.com|maharashtratimes\.com|loksatta\.com)/i, { name: "Sangli, IN", lat: 16.8524, lon: 74.5815 }],
  [/(punemirror)/i, { name: "Pune, IN", lat: 18.5204, lon: 73.8567 }],
  [/(mid-day\.com|mumbaimirror)/i, { name: "Mumbai, IN", lat: 19.076, lon: 72.8777 }],
  [/(japantimes\.co\.jp)/i, { name: "Tokyo, JP", lat: 35.6762, lon: 139.6503 }],
];

const UNIVERSITY_RULES = [
  [/(stanford\.edu|\bstanford university\b)/i, "Stanford University"],
  [/(mit\.edu|\bmassachusetts institute of technology\b)/i, "MIT"],
  [/(berkeley\.edu|\buc berkeley\b)/i, "UC Berkeley"],
  [/(cmu\.edu|\bcarnegie mellon\b)/i, "Carnegie Mellon University"],
  [/(caltech\.edu|\bcaltech\b)/i, "Caltech"],
  [/(harvard\.edu|\bharvard university\b)/i, "Harvard University"],
  [/(princeton\.edu|\bprinceton university\b)/i, "Princeton University"],
  [/(cornell\.edu|\bcornell university\b)/i, "Cornell University"],
  [/(columbia\.edu|\bcolumbia university\b)/i, "Columbia University"],
  [/(gatech\.edu|\bgeorgia tech\b)/i, "Georgia Tech"],
  [/(utexas\.edu|\but austin\b)/i, "UT Austin"],
  [/(illinois\.edu|\buiuc\b)/i, "UIUC"],
  [/(umich\.edu|\buniversity of michigan\b)/i, "University of Michigan"],
  [/(washington\.edu|\buniversity of washington\b)/i, "University of Washington"],
  [/(purdue\.edu|\bpurdue university\b)/i, "Purdue University"],
  [/(ox\.ac\.uk|\buniversity of oxford\b)/i, "University of Oxford"],
  [/(cam\.ac\.uk|\buniversity of cambridge\b)/i, "University of Cambridge"],
  [/(ethz\.ch|\beth zurich\b)/i, "ETH Zurich"],
  [/(iitb\.ac\.in|\biit bombay\b)/i, "IIT Bombay"],
  [/(iitd\.ac\.in|\biit delhi\b)/i, "IIT Delhi"],
  [/(iitm\.ac\.in|\biit madras\b)/i, "IIT Madras"],
  [/(iitk\.ac\.in|\biit kanpur\b)/i, "IIT Kanpur"],
  [/(iisc\.ac\.in|\biisc\b)/i, "IISc Bengaluru"],
  [/(bits-pilani\.ac\.in|\bbits pilani\b)/i, "BITS Pilani"],
  [/(ictmumbai\.edu\.in|\bict mumbai\b)/i, "ICT Mumbai"],
  [/(coep\.org\.in|\bcoep pune\b)/i, "COEP Pune"],
  [/(walchandsangli\.ac\.in|\bwalchand college\b)/i, "Walchand College of Engineering"],
];

const INSTITUTION_RULES = [
  [/(lamresearch\.com|\blam research\b)/i, "Lam Research"],
  [/(appliedmaterials\.com|\bapplied materials\b)/i, "Applied Materials"],
  [/(kla\.com|\bkla corporation\b)/i, "KLA"],
  [/(asml\.com|\basml\b)/i, "ASML"],
  [/(tsmc\.com|\btsmc\b)/i, "TSMC"],
  [/(nvidia\.com|\bnvidia\b)/i, "NVIDIA"],
  [/(intel\.com|\bintel\b)/i, "Intel"],
  [/(deepmind\.google|\bdeepmind\b)/i, "Google DeepMind"],
  [/(openai\.com|\bopenai\b)/i, "OpenAI"],
  [/(anthropic\.com|\banthropic\b)/i, "Anthropic"],
  [/(stripe\.com|\bstripe\b)/i, "Stripe"],
  [/(spacex\.com|\bspacex\b)/i, "SpaceX"],
  [/(broadinstitute\.org|\bbroad institute\b)/i, "Broad Institute"],
  [/(isro\.gov\.in|\bisro\b)/i, "ISRO"],
];

const ENTITY_RULES = [
  [/\bnvidia\b/i, "NVIDIA", "NVDA"],
  [/\basml\b/i, "ASML", "ASML"],
  [/\btsmc\b/i, "TSMC", "TSM"],
  [/\blam research\b/i, "Lam Research", "LRCX"],
  [/\bopenai\b/i, "OpenAI"],
  [/\banthropic\b|\bclaude\b/i, "Anthropic"],
  [/\bdeepmind\b|\bgemini\b/i, "DeepMind"],
  [/\bcrispr\b/i, "CRISPR"],
  [/\bkubernetes\b/i, "Kubernetes"],
  [/\bspacex\b|\bstarship\b/i, "SpaceX"],
  [/\bcaltrain\b|\bbart\b/i, "Bay Area Transit"],
  [/\brbi\b|\bsensex\b|\bnifty\b/i, "Indian Markets", "^NSEI"],
  [/\bcricket\b|\bipl\b/i, "Cricket"],
];

function isSensitiveEntry(url, title) {
  if (url) {
    if (/^(chrome|chrome-extension|about|file|javascript|data|edge):/i.test(url)) return true;
    try {
      const u = new URL(url);
      const host = u.hostname.toLowerCase();
      if (PRIVATE_IP_HOST_RE.test(host) || SENSITIVE_HOST_RE.test(host)) return true;
      if (SENSITIVE_URL_PATH_RE.test(url)) return true;
    } catch {
      return true;
    }
  }
  if (title && SENSITIVE_TITLE_RE.test(title)) return true;
  return false;
}

function analyzeChromeHistoryItems(historyItems) {
  const now = Date.now();
  let filtered = 0;
  let kept = 0;
  const domainScores = new Map();
  const domainCounts = new Map();
  const entityCounts = new Map();
  const tickers = new Set();
  const citiesMap = new Map();
  const almaCounts = new Map();
  const instCounts = new Map();

  for (const item of historyItems || []) {
    const url = String(item.url || "");
    const title = String(item.title || "");
    if (isSensitiveEntry(url, title)) {
      filtered += 1;
      continue;
    }
    kept += 1;

    const ageDays = item.lastVisitTime ? Math.max(0, (now - item.lastVisitTime) / 86400000) : 30;
    const recency = ageDays <= 7 ? 1.6 : ageDays <= 30 ? 1.25 : 1.0;
    const visitWeight = Math.min(3, 1 + Math.log2(Math.max(1, Number(item.visitCount || 1))));
    const weight = recency * visitWeight;

    const matched = new Set();
    for (const [re, dom] of HOST_RULES) {
      if (re.test(url)) matched.add(dom);
    }
    for (const [re, dom] of KEYWORD_RULES) {
      if (re.test(title)) matched.add(dom);
    }
    for (const dom of matched) {
      domainScores.set(dom, (domainScores.get(dom) || 0) + weight);
      domainCounts.set(dom, (domainCounts.get(dom) || 0) + 1);
    }

    for (const [re, city] of LOCAL_HOST_CITIES) {
      if (re.test(url)) citiesMap.set(city.name, { ...city, expires_at: null });
    }
    const combined = `${url} ${title}`;
    for (const [re, uni] of UNIVERSITY_RULES) {
      if (re.test(combined)) almaCounts.set(uni, (almaCounts.get(uni) || 0) + weight);
    }
    for (const [re, org] of INSTITUTION_RULES) {
      if (re.test(combined)) instCounts.set(org, (instCounts.get(org) || 0) + weight);
    }

    for (const [re, ent, ticker] of ENTITY_RULES) {
      if (re.test(title)) {
        entityCounts.set(ent, (entityCounts.get(ent) || 0) + weight);
        if (ticker) tickers.add(ticker);
      }
    }
  }

  const domains = Array.from(domainScores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([id, score]) => ({
      id,
      label: DOMAIN_LABELS[id] || id,
      score: Number(score.toFixed(1)),
      count: domainCounts.get(id) || 1,
    }));

  const boost_entities = Array.from(entityCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([e]) => e);

  const alma_mater = Array.from(almaCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([u]) => u);

  const past_institutions = Array.from(instCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([o]) => o);

  return {
    scanned: (historyItems || []).length,
    kept,
    filtered,
    domains,
    boost_entities,
    tickers: Array.from(tickers).slice(0, 10),
    cities: Array.from(citiesMap.values()).slice(0, 5),
    alma_mater,
    past_institutions,
  };
}

function encodeProfilePayload(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

if (typeof window !== "undefined") {
  window.GazetteHistoryAnalyzer = {
    analyzeChromeHistoryItems,
    encodeProfilePayload,
    isSensitiveEntry,
  };
}
