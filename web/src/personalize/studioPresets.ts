import type {
  AudioStyle,
  BlueprintCity,
  BlueprintSection,
  EditorialTone,
  ThemeMode,
} from "../schema/blueprint";

export type StudioTab = "start" | "topics" | "finish" | "share" | "ai";
export type StepId = "start" | "topics" | "finish";
export type TopicCategory = "all" | "tech" | "science" | "world" | "culture";

export interface DemoOption {
  id: string;
  title: string;
  subtitle: string;
  file: string;
  readerName?: string;
  locationTag?: string;
  summary?: string;
  role?: string;
  field?: string;
  employer?: string;
  tenure?: number;
  undergrad?: string;
  alma_mater?: string[];
  stakes?: string;
  cities?: string[];
  roots_country?: string;
  favorites?: string[];
  watchlist?: string[];
}

export interface StarterCombo {
  id: string;
  icon: string;
  title: string;
  tagline: string;
  badge: string;
  role: string;
  field: string;
  tone: EditorialTone;
  watchlist: string[];
  growthGoals: string[];
  sections: Array<{
    slug: string;
    title: string;
    source_domains: string[];
    include_podcasts?: boolean;
  }>;
  includeLocalNews?: boolean;
  suggestedCities?: BlueprintCity[];
}

export interface TopicTile {
  domain: string;
  icon: string;
  title: string;
  desc: string;
  category: Exclude<TopicCategory, "all">;
}

export const US_GLOBAL_CITIES: BlueprintCity[] = [
  { name: "San Jose, CA", lat: 37.3382, lon: -121.8863, expires_at: null },
  { name: "San Francisco, CA", lat: 37.7749, lon: -122.4194, expires_at: null },
  { name: "New York, NY", lat: 40.7128, lon: -74.006, expires_at: null },
  { name: "Seattle, WA", lat: 47.6062, lon: -122.3321, expires_at: null },
  { name: "Austin, TX", lat: 30.2672, lon: -97.7431, expires_at: null },
  { name: "London, UK", lat: 51.5072, lon: -0.1276, expires_at: null },
  { name: "Tokyo, JP", lat: 35.6762, lon: 139.6503, expires_at: null },
];

export const INDIA_ROOTS_CITIES: BlueprintCity[] = [
  { name: "Bengaluru, IN", lat: 12.9716, lon: 77.5946, expires_at: null },
  { name: "Mumbai, IN", lat: 19.076, lon: 72.8777, expires_at: null },
  { name: "Pune, IN", lat: 18.5204, lon: 73.8567, expires_at: null },
  { name: "Hyderabad, IN", lat: 17.385, lon: 78.4867, expires_at: null },
  { name: "Delhi NCR, IN", lat: 28.6139, lon: 77.209, expires_at: null },
  { name: "Chennai, IN", lat: 13.0827, lon: 80.2707, expires_at: null },
];

export const STARTER_COMBOS: StarterCombo[] = [
  {
    id: "silicon_ai",
    icon: "⚡",
    title: "Silicon & AI Builder",
    tagline: "Chips, frontier AI models, software systems & global markets.",
    badge: "Popular",
    role: "Engineer & Builder",
    field: "Semiconductors & AI",
    tone: "economist_sharp",
    watchlist: ["NVDA", "ASML", "TSM", "LRCX", "GOOGL"],
    growthGoals: ["AI hardware co-design", "Next-gen foundry economics"],
    sections: [
      { slug: "semiconductors", title: "Semiconductors", source_domains: ["semiconductors"] },
      { slug: "tech_ai", title: "Tech & AI", source_domains: ["tech_ai"] },
      { slug: "software_systems", title: "Software & Systems", source_domains: ["software_systems"] },
      { slug: "world_markets", title: "World & Markets", source_domains: ["world_markets"] },
    ],
  },
  {
    id: "biotech_science",
    icon: "🧬",
    title: "Biotech & Deep Science",
    tagline: "CRISPR, chemistry, neuroscience, longevity & physics papers.",
    badge: "Research",
    role: "Scientist & Researcher",
    field: "Biotech & Frontier Science",
    tone: "academic_rigorous",
    watchlist: ["LLY", "VRTX", "ISRG", "^GSPC"],
    growthGoals: ["Translational biology readouts", "Cross-disciplinary lab breakthroughs"],
    sections: [
      { slug: "biotech_medicine", title: "Biotech & Medicine", source_domains: ["biotech_medicine"] },
      { slug: "science_chem", title: "Science & Chemistry", source_domains: ["science_chem"] },
      { slug: "longevity_neuro", title: "Longevity & Neuro", source_domains: ["longevity_neuro"] },
      { slug: "physics_space", title: "Physics & Space", source_domains: ["physics_space"] },
    ],
  },
  {
    id: "founder_markets",
    icon: "📈",
    title: "Founder & Markets",
    tagline: "Executive brief on AI strategy, capital markets, macro & geopolitics.",
    badge: "3-Min Read",
    role: "Founder & Operator",
    field: "Startups & Markets",
    tone: "blunt_bullets",
    watchlist: ["^GSPC", "^IXIC", "NVDA", "MSFT", "AMZN"],
    growthGoals: ["Capital allocation & macro cycles", "Strategic AI moat shifts"],
    sections: [
      { slug: "tech_ai", title: "Tech & AI", source_domains: ["tech_ai"] },
      { slug: "finance_investing", title: "Finance & Investing", source_domains: ["finance_investing"] },
      { slug: "economics_macro", title: "Economics & Macro", source_domains: ["economics_macro"] },
      { slug: "geopolitics", title: "Geopolitics", source_domains: ["geopolitics"] },
    ],
  },
  {
    id: "curious_generalist",
    icon: "🧭",
    title: "Curious Generalist",
    tagline: "Calm morning mix of world affairs, science, energy, history & culture.",
    badge: "Balanced",
    role: "Curious Reader",
    field: "World, Science & Culture",
    tone: "cozy_warm",
    watchlist: ["^GSPC", "^DJI"],
    growthGoals: ["Big ideas across disciplines", "Calm, signal-rich world context"],
    sections: [
      { slug: "world_markets", title: "World & Markets", source_domains: ["world_markets"] },
      { slug: "science_chem", title: "Science & Chemistry", source_domains: ["science_chem"] },
      { slug: "climate_energy", title: "Climate & Energy", source_domains: ["climate_energy"] },
      { slug: "history_philosophy", title: "History & Philosophy", source_domains: ["history_philosophy"] },
      { slug: "culture", title: "Culture & Ideas", source_domains: ["culture"] },
    ],
  },
  {
    id: "india_global",
    icon: "📡",
    title: "India & Global Pulse",
    tagline: "Local pulse for your cities + global AI, chips, markets & cricket.",
    badge: "Local + Global",
    role: "Global Technologist",
    field: "Global Tech & Local Pulse",
    tone: "economist_sharp",
    watchlist: ["NVDA", "TSM", "^GSPC", "^NSEI"],
    growthGoals: ["US-India tech corridor", "Macro & regional updates"],
    includeLocalNews: true,
    suggestedCities: [
      { name: "San Jose, CA", lat: 37.3382, lon: -121.8863, expires_at: null },
      { name: "Bengaluru, IN", lat: 12.9716, lon: 77.5946, expires_at: null },
    ],
    sections: [
      { slug: "tech_ai", title: "Tech & AI", source_domains: ["tech_ai"] },
      { slug: "semiconductors", title: "Semiconductors", source_domains: ["semiconductors"] },
      { slug: "world_markets", title: "World & Markets", source_domains: ["world_markets"] },
      { slug: "sports", title: "Sports & Cricket", source_domains: ["sports"], include_podcasts: false },
    ],
  },
  {
    id: "climate_cities",
    icon: "🌱",
    title: "Climate, Cities & Policy",
    tagline: "Clean energy grid, urban transit, materials science & public policy.",
    badge: "Civic & Green",
    role: "Policy & Climate Reader",
    field: "Climate, Urbanism & Policy",
    tone: "economist_sharp",
    watchlist: ["^GSPC", "TSLA", "NEE"],
    growthGoals: ["Grid decarbonization", "Transit & housing economics"],
    includeLocalNews: true,
    sections: [
      { slug: "climate_energy", title: "Climate & Energy", source_domains: ["climate_energy"] },
      { slug: "urbanism_transit", title: "Cities & Transit", source_domains: ["urbanism_transit"] },
      { slug: "clean_materials", title: "Clean Materials", source_domains: ["clean_materials"] },
      { slug: "law_policy", title: "Law & Policy", source_domains: ["law_policy"] },
    ],
  },
];

export const TOPIC_TILES: TopicTile[] = [
  // Tech & Engineering
  { domain: "tech_ai", icon: "🤖", title: "Tech & AI", desc: "Frontier models, product launches & labs", category: "tech" },
  { domain: "semiconductors", icon: "⚡", title: "Semiconductors", desc: "Wafer fabs, EUV, packaging & chips", category: "tech" },
  { domain: "software_systems", icon: "💻", title: "Software & Systems", desc: "Cloud infra, databases & engineering", category: "tech" },
  { domain: "data_ml_research", icon: "🧠", title: "ML Research", desc: "arXiv papers, BAIR, Hugging Face & labs", category: "tech" },
  { domain: "robotics_hardware", icon: "🦾", title: "Robotics & Hardware", desc: "Autonomous robots, sensors & devices", category: "tech" },
  { domain: "cybersecurity", icon: "🔐", title: "Cybersecurity", desc: "Zero-days, cryptography & threat intel", category: "tech" },
  { domain: "aviation_aerospace", icon: "✈️", title: "Aviation & Aerospace", desc: "Launch vehicles, satellites & flight", category: "tech" },
  // Science & Planet
  { domain: "biotech_medicine", icon: "🧬", title: "Biotech & Medicine", desc: "Clinical trials, CRISPR & bioRxiv", category: "science" },
  { domain: "science_chem", icon: "⚗️", title: "Science & Chemistry", desc: "Materials, catalysis & discovery", category: "science" },
  { domain: "longevity_neuro", icon: "🩺", title: "Longevity & Neuro", desc: "Brain science, aging & healthspan", category: "science" },
  { domain: "physics_space", icon: "🌌", title: "Physics & Space", desc: "Quantum, astrophysics & space missions", category: "science" },
  { domain: "climate_energy", icon: "🔋", title: "Climate & Energy", desc: "Grid storage, solar, nuclear & power", category: "science" },
  { domain: "climate_earth", icon: "🌱", title: "Earth & Ecology", desc: "Oceans, biodiversity & climate science", category: "science" },
  { domain: "clean_materials", icon: "🧪", title: "Clean Materials", desc: "Batteries, semiconductors & green chem", category: "science" },
  // Markets & World
  { domain: "world_markets", icon: "🌐", title: "World & Markets", desc: "Global headlines, WSJ, FT, CNBC & BBC", category: "world" },
  { domain: "economics_macro", icon: "📊", title: "Economics & Macro", desc: "Rates, inflation, Fed & NBER research", category: "world" },
  { domain: "finance_investing", icon: "💹", title: "Finance & Investing", desc: "Earnings, valuations, SEC & markets", category: "world" },
  { domain: "geopolitics", icon: "🧭", title: "Geopolitics", desc: "Trade, diplomacy & global strategy", category: "world" },
  { domain: "law_policy", icon: "⚖️", title: "Law & Policy", desc: "Antitrust, tech regulation & courts", category: "world" },
  { domain: "supply_chain_mfg", icon: "🏭", title: "Supply Chain & Mfg", desc: "Logistics, freight & global factories", category: "world" },
  // Cities, Culture & Life
  { domain: "urbanism_transit", icon: "🏙️", title: "Cities & Transit", desc: "Housing, rail, mobility & urban design", category: "culture" },
  { domain: "history_philosophy", icon: "🏛️", title: "History & Ideas", desc: "Deep essays, history & clear thinking", category: "culture" },
  { domain: "culture", icon: "🎨", title: "Culture & Curiosities", desc: "Arts, essays & surprising stories", category: "culture" },
  { domain: "books_essays", icon: "📚", title: "Books & Essays", desc: "Literary criticism & longform reading", category: "culture" },
  { domain: "architecture_design", icon: "📐", title: "Architecture & Design", desc: "Industrial design & built spaces", category: "culture" },
  { domain: "education_learning", icon: "🎓", title: "Education", desc: "Universities, pedagogy & EdTech", category: "culture" },
  { domain: "sports", icon: "🏏", title: "Sports & Cricket", desc: "International cricket & global sports", category: "culture" },
];

export const TICKER_PACKS: Array<{ label: string; tickers: string[] }> = [
  { label: "Semis", tickers: ["NVDA", "ASML", "TSM", "LRCX", "AMAT", "KLAC"] },
  { label: "Big Tech", tickers: ["AAPL", "MSFT", "GOOGL", "META", "AMZN"] },
  { label: "Indices", tickers: ["^GSPC", "^IXIC", "^DJI", "^NSEI"] },
];

export const TONE_OPTIONS: Array<{ value: EditorialTone; icon: string; label: string; desc: string }> = [
  {
    value: "economist_sharp",
    icon: "🗞️",
    label: "Economist Sharp",
    desc: "Crisp, analytical synthesis with wit & macro context.",
  },
  {
    value: "blunt_bullets",
    icon: "⚡",
    label: "Executive Bullets",
    desc: "Fast, scannable takeaways for busy 3-minute mornings.",
  },
  {
    value: "cozy_warm",
    icon: "☕",
    label: "Cozy & Narrative",
    desc: "Warm storytelling made for a slow cup of coffee.",
  },
  {
    value: "academic_rigorous",
    icon: "🔬",
    label: "Research Rigor",
    desc: "Methodical, numbers-first depth for papers & data.",
  },
];

export const THEME_OPTIONS: Array<{
  value: ThemeMode;
  label: string;
  desc: string;
  swatches: [string, string, string];
}> = [
  {
    value: "broadsheet",
    label: "Classic Broadsheet",
    desc: "Warm newsprint, crisp ink rules, classic serif.",
    swatches: ["#f6f5f0", "#ffffff", "#141413"],
  },
  {
    value: "modern",
    label: "Modern Editorial",
    desc: "Clean slate contrast & refined rounded cards.",
    swatches: ["#f5f7f9", "#ffffff", "#1d4ed8"],
  },
  {
    value: "eink_bw",
    label: "Kindle E-Ink B&W",
    desc: "Pure black & white, zero glare, ultra-sharp.",
    swatches: ["#ffffff", "#ffffff", "#000000"],
  },
];

export const AUDIO_OPTIONS: Array<{ value: AudioStyle; icon: string; label: string; desc: string }> = [
  { value: "executive_5m", icon: "🎙️", label: "Executive 5m", desc: "Crisp single-anchor morning wire." },
  { value: "deep_dive_10m", icon: "🎧", label: "Deep Dive 10m", desc: "Two-host debate on top stories." },
  { value: "cozy_5m", icon: "☕", label: "Cozy 5m", desc: "Warm, unhurried spoken digest." },
  { value: "none", icon: "🔇", label: "Text Only", desc: "Reading & Kindle without audio." },
];

export const LOCAL_NEWS_DOMAINS = ["world_markets", "urbanism_transit", "economics_macro"];

export function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return base || "custom_section";
}

export function ensureUniqueSlug(
  title: string,
  currentIdx: number,
  sections: BlueprintSection[]
): string {
  const base = slugify(title);
  const used = new Set(sections.filter((_, i) => i !== currentIdx).map((s) => s.slug));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base.slice(0, 34)}_${n}`)) {
    n += 1;
  }
  return `${base.slice(0, 34)}_${n}`;
}

export function shortCityName(name: string): string {
  return name.split(",")[0].trim() || name.trim();
}

export function buildLocalSectionTitle(cities: BlueprintCity[]): string {
  const names = cities.map((c) => shortCityName(c.name)).filter(Boolean);
  if (names.length === 0) return "Local Pulse";
  if (names.length === 1) return `Local Pulse: ${names[0]}`.slice(0, 60);
  if (names.length === 2) return `Local Pulse: ${names[0]} & ${names[1]}`.slice(0, 60);
  const full3 = `Local Pulse: ${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
  if (full3.length <= 60) return full3;
  return `Local Pulse: ${names[0]}, ${names[1]} +${names.length - 2}`.slice(0, 60);
}

export function summarizeCitiesShort(cities: BlueprintCity[]): string {
  const names = cities.map((c) => shortCityName(c.name)).filter(Boolean);
  if (names.length === 0) return "San Francisco";
  if (names.length <= 2) return names.join(" & ");
  if (names.length === 3) return `${names[0]}, ${names[1]} & ${names[2]}`;
  return `${names[0]}, ${names[1]} +${names.length - 2} more`;
}

export function makeLocalNewsSection(cities: BlueprintCity[]): BlueprintSection {
  return {
    slug: "local_news",
    title: buildLocalSectionTitle(cities),
    source_domains: [...LOCAL_NEWS_DOMAINS],
    stories: 6,
    include_podcasts: false,
    outside_bubble_slot: true,
    expires_at: null,
  };
}

export function mapInitialTabToStep(tab: StudioTab): StepId {
  if (tab === "topics") return "topics";
  if (tab === "finish" || tab === "share" || tab === "ai") return "finish";
  return "start";
}
