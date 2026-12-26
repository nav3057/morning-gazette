export type MailProvider = "resend" | "ses" | "mock" | "gmail-cli";

export type EditorialTone =
  | "economist_sharp"
  | "blunt_bullets"
  | "cozy_warm"
  | "academic_rigorous";

export type ThemeMode = "broadsheet" | "modern" | "eink_bw";

export type AudioStyle =
  | "executive_5m"
  | "deep_dive_10m"
  | "cozy_5m"
  | "none";

export type EducationLevel =
  | "phd"
  | "md"
  | "jd"
  | "mba"
  | "ms"
  | "bs"
  | "student"
  | "other";

export type CareerStage =
  | "student_new_grad"
  | "early_career"
  | "mid_career_specialist"
  | "senior_leader"
  | "research_academic";

export type CityRole = "current" | "work" | "roots" | "travel";
export type SectionEmphasis = "less" | "auto" | "more";
export type PoliticsBusinessBias = "politics_heavy" | "balanced" | "business_heavy";
export type EditorialMood =
  | "auto"
  | "sharp_brief"
  | "deep_curious"
  | "calm_reflective"
  | "contrarian_bold";

export interface EcosystemAspect {
  id: string;
  label: string;
  enabled: boolean;
  keywords: string[];
  boost_papers?: boolean;
  extra_domains?: string[];
}

export interface EcosystemLens {
  id: string;
  anchor: string;
  domain: string;
  title: string;
  focus: 1 | 2 | 3;
  aspects: EcosystemAspect[];
}

export interface BlueprintCity {
  name: string;
  lat: number;
  lon: number;
  expires_at?: string | null;
  role?: CityRole;
}

export interface BlueprintCustomFeed {
  name: string;
  url: string;
}

export interface BlueprintSection {
  slug: string;
  title: string;
  source_domains: string[];
  stories: number;
  emphasis?: SectionEmphasis;
  include_podcasts: boolean;
  outside_bubble_slot: true;
  expires_at?: string | null;
  custom_feeds?: BlueprintCustomFeed[];
}

export interface BlueprintProfile {
  name: string;
  role: string;
  field: string;
  alma_mater?: string[];
  past_institutions?: string[];
  education_level?: EducationLevel;
  research_depth?: number;
  roots_country?: string;
  current_employer?: string;
  current_tenure_years?: number;
  graduation_year?: number;
  career_stage?: CareerStage;
  watchlist: string[];
  cities: BlueprintCity[];
  growth_goals: string[];
  outside_bubble_locked: true;
}

export interface BlueprintEditorial {
  tone: EditorialTone;
  weekday_brief_words: number;
  weekend_brief_words: number;
  news_vs_growth_ratio: number;
  boost_entities: string[];
  mute_entities: string[];
  mute_sources: string[];
  ecosystem_lenses?: EcosystemLens[];
  politics_vs_business?: PoliticsBusinessBias;
  favorite_podcasts?: string[];
  muted_podcasts?: string[];
  tracked_voices?: string[];
  mood?: EditorialMood;
  editor_note?: string;
}

export interface BlueprintPresentation {
  theme: ThemeMode;
  audio_style: AudioStyle;
}

export interface Blueprint {
  version: "1.0";
  profile: BlueprintProfile;
  sections: BlueprintSection[];
  editorial: BlueprintEditorial;
  presentation: BlueprintPresentation;
}

export interface CorroboratingSource {
  source: string;
  title: string;
  url: string;
  summary?: string;
}

export interface PoolAiBrief {
  headline: string;
  hook: string;
  paragraphs: string[];
  why_it_matters?: string;
}

export interface PoolPodcastAiTakeaways {
  guest?: string;
  credibility?: string;
  takeaways?: string[];
  verbatim_quote?: string;
}

export interface PoolItem {
  id: string;
  title: string;
  source: string;
  url: string;
  domain: string;
  topic_key?: string;
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  full_text_allowed: boolean;
  content_type: "article" | "paper";
  lang?: string;
  published_at: string;
  snippet: string;
  corroborating_sources?: CorroboratingSource[];
  is_peer_reviewed_journal?: boolean;
  ai_brief?: PoolAiBrief;
}

export interface PoolPodcastItem {
  id: string;
  podcast_id: string;
  podcast_name: string;
  title: string;
  url: string;
  domains: string[];
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  published_at: string;
  transcript_source:
    | "podcast_2_transcript"
    | "embedded_transcript"
    | "youtube_captions"
    | "show_notes";
  transcript_excerpt: string;
  youtube_video_id?: string;
  audio_url?: string;
  guest?: string;
  topics?: string[];
  ai_takeaways?: PoolPodcastAiTakeaways;
}

export interface DailyPool {
  schema_version: string;
  generated_at: string;
  date: string;
  domains: Record<string, { label: string; topic_keys?: string[] }>;
  items: PoolItem[];
  podcasts: PoolPodcastItem[];
  market_quotes?: Record<string, { price: string; change_pct: string; is_up: boolean }>;
  stats: {
    feed_count: number;
    ok_feeds: number;
    failed_feeds: number;
    item_count: number;
    podcast_count: number;
    domain_count: number;
    ai_enriched_items?: number;
    ai_enriched_podcasts?: number;
  };
}

export interface PodcastBrief {
  episode_title?: string;
  podcast_name?: string;
  guest: string;
  credibility: string;
  takeaways: string[];
  verbatim_quote: string;
  timestamp_label: string;
  jump_url: string;
  box_headline?: string;
  short_hook?: string;
}

export interface EditionArticle {
  index: number;
  uid: string;
  title: string;
  box_headline: string;
  source: string;
  domain?: string;
  url: string;
  short_hook: string;
  summary_paragraphs: string[];
  why_it_matters?: string;
  word_count: number;
  corroborating_sources: CorroboratingSource[];
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  full_text_allowed: boolean;
  is_wire_only: boolean;
  content_type: "article" | "paper" | "podcast_brief";
  published_at: string;
  why_selected: string;
  is_outside_bubble: boolean;
  podcast_brief: PodcastBrief | null;
  is_peer_reviewed_journal?: boolean;
  ai_enriched?: boolean;
}

export interface EditionSection {
  slug: string;
  title: string;
  subtitle: string;
  hub_teaser: string;
  editorial_headline: string;
  editorial_paragraphs: string[];
  kind: "news" | "personal";
  stories_limit: number;
  articles: EditionArticle[];
}

export interface WeatherData {
  location: string;
  unit_symbol: string;
  current_temp: number;
  feels_like: number;
  high: number;
  low: number;
  condition: string;
  precip_pct: number;
}

export interface StockQuote {
  symbol: string;
  label: string;
  price: string;
  change_pct: string;
  is_up: boolean;
}

export interface Edition {
  schema_version: number;
  date: string;
  date_display: string;
  title: string;
  motto: string;
  reader_name: string;
  edition_label: string;
  weather: WeatherData | null;
  secondary_weather: WeatherData | null;
  extra_weather?: WeatherData[];
  stock_quotes: StockQuote[];
  editors_brief: {
    headline: string;
    paragraphs: string[];
  };
  sections: EditionSection[];
  pool_generated_at?: string;
  article_count: number;
}

export interface SubscriberRow {
  id: string;
  kindle_email: string;
  owner_email: string | null;
  timezone: string;
  delivery_hour: number;
  blueprint_json: string;
  verified: number;
  verify_code: string;
  verify_attempts: number;
  manage_token: string;
  unsubscribe_token: string;
  last_sent_date: string | null;
  last_sent_at: string | null;
  send_count: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  verified_at: string | null;
}

export interface MockDeliverySummary {
  id: string;
  to: string;
  subject: string;
  filename: string;
  epub_bytes: number;
  verify_code: string | null;
  sent_at: string;
}

export interface MockDeliveryRecord extends MockDeliverySummary {
  subscriber_id: string;
  epub_base64: string;
}

export interface D1ResultLike<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: Record<string, unknown>;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  run(): Promise<D1ResultLike>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface CustomMailerInput {
  subscriberId: string;
  toEmail: string;
  subject: string;
  textBody: string;
  filename: string;
  epubBytes: Uint8Array;
  verifyCode?: string | null;
  unsubscribeUrl?: string;
  now?: Date;
}

export interface CustomMailerResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

export interface RelayEnv {
  DB: D1DatabaseLike;
  MAIL_PROVIDER?: string;
  SENDER_EMAIL?: string;
  SENDER_NAME?: string;
  DAILY_POOL_URL?: string;
  ALLOWED_ORIGIN?: string;
  PUBLIC_BASE_URL?: string;
  RESEND_API_KEY?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_SESSION_TOKEN?: string;
  AWS_REGION?: string;
  ENABLE_WEATHER?: string;
  /** Optional pool fetch timeout in milliseconds (defaults to 10000) */
  POOL_TIMEOUT_MS?: string;
  /** Optional hook for local server / unit tests to supply daily_pool.json */
  POOL_FETCHER?: (url: string) => Promise<DailyPool>;
  /** Optional hook for unit tests to mock Open-Meteo weather */
  WEATHER_FETCHER?: (lat: number, lon: number, name: string) => Promise<WeatherData | null>;
  /** Optional hook for unit tests to intercept outgoing HTTP requests */
  FETCH_IMPL?: typeof fetch;
  /** Optional custom delivery adapter (used by local-server.ts for local gmail-cli dev mode) */
  CUSTOM_MAILER?: (input: CustomMailerInput) => Promise<CustomMailerResult>;
}
