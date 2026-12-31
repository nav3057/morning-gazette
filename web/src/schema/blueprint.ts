import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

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
  country_code?: string;
}

export interface BlueprintCustomFeed {
  name: string;
  url: string;
}

export type SectionEmphasis = "less" | "auto" | "more";

export interface BlueprintSection {
  slug: string;
  title: string;
  source_domains: string[];
  stories: number;
  emphasis?: SectionEmphasis;
  include_podcasts: boolean;
  outside_bubble_slot?: boolean;
  is_outside_bubble_section?: boolean;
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
  undergrad_field?: string;
  research_depth?: number;
  roots_country?: string;
  checklist_interests?: string[];
  requested_language?: string;
  personal_favorites?: string[];
  current_employer?: string;
  current_tenure_years?: number;
  graduation_year?: number;
  career_stage?: CareerStage;
  watchlist: string[];
  cities: BlueprintCity[];
  growth_goals: string[];
  outside_bubble_locked?: true;
}

export interface InterestLadderEntry {
  interest: string;
  l0_query: string;
  l1_query: string;
  l2_query: string;
  target_section_slug?: string;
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
  rejected_suggestions?: string[];
  interest_ladder?: InterestLadderEntry[];
  section_priority?: string[];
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

export interface PoolItemAiBrief {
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
  topic_key: string;
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  full_text_allowed: boolean;
  content_type: "article" | "paper";
  lang?: string;
  published_at: string;
  snippet: string;
  corroborating_sources?: CorroboratingSource[];
  is_peer_reviewed_journal?: boolean;
  ai_brief?: PoolItemAiBrief;
  geo_tag?: string;
  interest_tag?: string;
  snippet_quality?: "rich" | "headline_only";
  is_live_wire?: boolean;
  ladder_level?: "L0" | "L1" | "L2";
  freshness_window?: "72h" | "120h";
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

export type PoolPodcast = PoolPodcastItem;

export interface DailyPool {
  schema_version: string;
  generated_at: string;
  date: string;
  domains: Record<string, { label: string; topic_keys: string[] }>;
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

export interface SourcesCatalogFeed {
  id: string;
  name: string;
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  kind: string;
  full_text_allowed: boolean;
}

export interface SourcesCatalogPodcast {
  id: string;
  name: string;
  domains: string[];
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
}

export interface SourcesCatalog {
  schema_version?: string;
  version?: string;
  generated_at?: string;
  allowed_domain_ids?: string[];
  allowed_source_ids?: string[];
  domains: Record<
    string,
    {
      label: string;
      topic_keys?: string[];
      feed_count?: number;
      feeds?: SourcesCatalogFeed[];
      sources?: SourcesCatalogFeed[];
    }
  >;
  podcasts?: SourcesCatalogPodcast[];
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
  category?: string;
  domain?: string;
  url: string;
  resolved_url?: string;
  rss_summary: string;
  short_hook: string;
  summary_paragraphs: string[];
  reader_paragraphs?: string[];
  word_count: number;
  corroborating_sources: CorroboratingSource[];
  tier: "tier_1_primary" | "tier_2_trade" | "tier_3_wire";
  full_text_allowed: boolean;
  is_wire_only: boolean;
  content_type: "article" | "paper" | "podcast_brief";
  published_at: string;
  why_selected: string;
  is_outside_bubble: boolean;
  relevance_level?: "L0" | "L1" | "L2";
  freshness_window?: "72h" | "120h";
  developing_this_week?: boolean;
  podcast_brief: PodcastBrief | null;
  is_peer_reviewed_journal?: boolean;
  /** Exact reader checklist interests satisfied by this delivered story's factual text. */
  matched_interests?: string[];
}

export interface PodcastPulseControversy {
  topic: string;
  take: string;
  podcast_name: string;
  guest?: string;
  article_index?: number;
}

export interface PodcastPulseGuestSpot {
  name: string;
  show: string;
  why_notable: string;
  article_index?: number;
}

export interface PodcastPulseDigest {
  debate_headline: string;
  controversies: PodcastPulseControversy[];
  notable_guests: PodcastPulseGuestSpot[];
}

export interface InferredSuggestion {
  id: string;
  title: string;
  reason: string;
  pitch: string;
  interest_tag: string;
  target_domain: string;
  section_title?: string;
}

export interface CoverageReceipt {
  covered_interests: string[];
  quiet_interests: string[];
  live_fetched_count: number;
  pool_scanned_count: number;
  excluded_filtered_count: number;
  quotes_source?: string;
  quotes_fetched_at?: string;
}

export interface BuildProgressEvent {
  stage:
    | "context"
    | "keywords"
    | "links"
    | "wire_item"
    | "wire_summary"
    | "section_done"
    | "front_done"
    | "ready";
  message: string;
  channels?: string[];
  keywords?: string[];
  links?: Array<{ from: string; to: string; label: string }>;
  wireItem?: { title: string; source: string; beat: string; location?: string };
  stats?: { poolCount: number; liveCount: number; filteredCount: number };
  sectionTitle?: string;
  frontHeadline?: string;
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
  digest?: string;
  local_cities?: string[];
  podcast_pulse_digest?: PodcastPulseDigest;
  is_outside_bubble_section?: boolean;
}

export interface WeatherDay {
  label: string;
  high: number;
  low: number;
  condition: string;
  icon: string;
  precip_pct: number;
}

export interface WeatherData {
  location: string;
  unit_symbol: string;
  current_temp: number;
  feels_like: number;
  high: number;
  low: number;
  condition: string;
  icon: string;
  precip_pct: number;
  sunrise?: string;
  sunset?: string;
  forecast: WeatherDay[];
}

export interface StockQuote {
  symbol: string;
  label: string;
  price: string;
  change_pct: string;
  is_up: boolean;
}

export interface MajorWorldEvent {
  title: string;
  source: string;
  url: string;
  published_at: string;
  outlet_count: number;
  summary: string;
  hidden_by_exclusion?: boolean;
  geo_scope?: string;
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
    body?: string;
    paragraphs: string[];
  };
  sections: EditionSection[];
  llm_enhanced: boolean;
  llm_call_count?: number;
  ai_stages?: {
    stage3: "ai" | "fallback";
    stage4: "ai" | "partial" | "fallback";
    front_page: "ai" | "fallback";
  };
  llm_provider?: string;
  llm_model?: string;
  llm_error?: string;
  blueprint_hash?: string;
  pool_generated_at?: string;
  compiled_at?: string;
  mood_label?: string;
  mood_note?: string;
  is_demo?: boolean;
  demo_id?: string;
  coverage_receipt?: CoverageReceipt;
  suggestions?: InferredSuggestion[];
  quotes_source?: string;
  quotes_fetched_at?: string;
  requested_language_notice?: string;
  major_world_events?: MajorWorldEvent[];
}

export interface EditionCounts {
  coreBeatSections: number;
  hasOutsideBubble: boolean;
  totalNewsSections: number;
  coreStories: number;
  outsideStories: number;
  totalStories: number;
}

/** Single-source edition count computation shared across Front Page, Hub, Desk, and Harness. */
export function getEditionCounts(edition: Pick<Edition, "sections">): EditionCounts {
  const newsSecs = (edition.sections || []).filter((s) => s.kind === "news" && (s.articles?.length || 0) > 0);
  let coreBeatSections = 0;
  let hasOutsideBubble = false;
  let coreStories = 0;
  let outsideStories = 0;
  for (const s of newsSecs) {
    const isOyb = s.slug === "outside_bubble" || Boolean(s.is_outside_bubble_section);
    const n = s.articles?.length || 0;
    if (isOyb) {
      hasOutsideBubble = true;
      outsideStories += n;
    } else {
      coreBeatSections += 1;
      coreStories += n;
    }
  }
  return {
    coreBeatSections,
    hasOutsideBubble,
    totalNewsSections: coreBeatSections + (hasOutsideBubble ? 1 : 0),
    coreStories,
    outsideStories,
    totalStories: coreStories + outsideStories,
  };
}

export interface ReadHistoryEntry {
  uid: string;
  title: string;
  domain?: string;
  source: string;
  ts: string;
  opened_source?: boolean;
  dwell_ms?: number;
  content_type?: "article" | "paper" | "podcast_brief";
  signal?: "bounce" | "read" | "deep_read";
}

export interface TasteProfile {
  liked_domains: Record<string, number>;
  skipped_domains: Record<string, number>;
  liked_keywords: Record<string, number>;
  muted_sources: string[];
  liked_articles: Array<{ uid: string; title: string; domain?: string; source: string; ts: string }>;
  skipped_articles: Array<{ uid: string; title: string; domain?: string; source: string; ts: string }>;
  read_history?: ReadHistoryEntry[];
  section_visits?: Record<string, number>;
  entity_weights?: Record<string, number>;
  paper_affinity?: number;
  passive_tracking_enabled?: boolean;
  last_checkin_date?: string;
  last_auto_tune?: string;
}

export const BLUEPRINT_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Morning Gazette Reader Blueprint",
  type: "object",
  required: ["version", "profile", "sections", "editorial", "presentation"],
  additionalProperties: false,
  properties: {
    version: { type: "string", const: "1.0" },
    profile: {
      type: "object",
      required: ["name", "role", "field", "watchlist", "cities", "growth_goals"],
      additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 1, maxLength: 60 },
        role: { type: "string", minLength: 1, maxLength: 100 },
        field: { type: "string", minLength: 1, maxLength: 100 },
        alma_mater: {
          type: "array",
          maxItems: 5,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        past_institutions: {
          type: "array",
          maxItems: 8,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        education_level: {
          type: "string",
          enum: ["phd", "md", "jd", "mba", "ms", "bs", "student", "other"],
        },
        undergrad_field: {
          type: "string",
          minLength: 1,
          maxLength: 80,
        },
        research_depth: {
          type: "integer",
          minimum: 0,
          maximum: 100,
        },
        roots_country: {
          type: "string",
          minLength: 1,
          maxLength: 60,
        },
        checklist_interests: {
          type: "array",
          maxItems: 12,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        requested_language: {
          type: "string",
          minLength: 1,
          maxLength: 40,
        },
        personal_favorites: {
          type: "array",
          maxItems: 10,
          items: { type: "string", minLength: 1, maxLength: 60 },
        },
        current_employer: {
          type: "string",
          minLength: 1,
          maxLength: 80,
        },
        current_tenure_years: {
          type: "number",
          minimum: 0,
          maximum: 60,
        },
        graduation_year: {
          type: "integer",
          minimum: 1950,
          maximum: 2035,
        },
        career_stage: {
          type: "string",
          enum: [
            "student_new_grad",
            "early_career",
            "mid_career_specialist",
            "senior_leader",
            "research_academic",
          ],
        },
        watchlist: {
          type: "array",
          maxItems: 15,
          items: { type: "string", pattern: "^[A-Z0-9^.=_-]{1,12}$" },
        },
        cities: {
          type: "array",
          maxItems: 5,
          items: {
            type: "object",
            required: ["name", "lat", "lon"],
            additionalProperties: false,
            properties: {
              name: { type: "string", minLength: 1, maxLength: 80 },
              lat: { type: "number", minimum: -90, maximum: 90 },
              lon: { type: "number", minimum: -180, maximum: 180 },
              expires_at: { type: ["string", "null"], format: "date" },
              role: { type: "string", enum: ["current", "work", "roots", "travel"] },
              country_code: { type: "string", pattern: "^[A-Z]{2}$" },
            },
          },
        },
        growth_goals: {
          type: "array",
          maxItems: 10,
          items: { type: "string", minLength: 1, maxLength: 160 },
        },
        outside_bubble_locked: { type: "boolean", const: true },
      },
    },
    sections: {
      type: "array",
      minItems: 1,
      maxItems: 12,
      if: {
        contains: {
          type: "object",
          required: ["outside_bubble_slot"],
          properties: { outside_bubble_slot: { const: false } },
        },
      },
      then: {
        contains: {
          type: "object",
          required: ["outside_bubble_slot"],
          properties: { outside_bubble_slot: { const: true } },
        },
      },
      items: {
        type: "object",
        required: ["slug", "title", "source_domains", "stories", "include_podcasts"],
        additionalProperties: false,
        properties: {
          slug: { type: "string", pattern: "^[a-z0-9_]+$", minLength: 1, maxLength: 40 },
          title: { type: "string", minLength: 1, maxLength: 60 },
          source_domains: {
            type: "array",
            minItems: 1,
            maxItems: 10,
            uniqueItems: true,
            items: { type: "string", pattern: "^[a-z0-9_]+$" },
          },
          stories: { type: "integer", minimum: 1, maximum: 18 },
          emphasis: { type: "string", enum: ["less", "auto", "more"] },
          include_podcasts: { type: "boolean" },
          outside_bubble_slot: { type: "boolean" },
          is_outside_bubble_section: { type: "boolean" },
          expires_at: { type: ["string", "null"], format: "date" },
          custom_feeds: {
            type: "array",
            maxItems: 5,
            items: {
              type: "object",
              required: ["name", "url"],
              additionalProperties: false,
              properties: {
                name: { type: "string", minLength: 1, maxLength: 80 },
                url: { type: "string", format: "uri", pattern: "^https?://" },
              },
            },
          },
        },
      },
    },
    editorial: {
      type: "object",
      required: [
        "tone",
        "weekday_brief_words",
        "weekend_brief_words",
        "news_vs_growth_ratio",
        "boost_entities",
        "mute_entities",
        "mute_sources",
      ],
      additionalProperties: false,
      properties: {
        tone: {
          type: "string",
          enum: ["economist_sharp", "blunt_bullets", "cozy_warm", "academic_rigorous"],
        },
        weekday_brief_words: { type: "integer", minimum: 80, maximum: 300 },
        weekend_brief_words: { type: "integer", minimum: 120, maximum: 400 },
        news_vs_growth_ratio: { type: "number", minimum: 0.3, maximum: 0.9 },
        boost_entities: {
          type: "array",
          maxItems: 25,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        mute_entities: {
          type: "array",
          maxItems: 25,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        mute_sources: {
          type: "array",
          maxItems: 25,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        ecosystem_lenses: {
          type: "array",
          maxItems: 6,
          items: {
            type: "object",
            required: ["id", "anchor", "domain", "title", "focus", "aspects"],
            additionalProperties: false,
            properties: {
              id: { type: "string", minLength: 1, maxLength: 48 },
              anchor: { type: "string", minLength: 1, maxLength: 60 },
              domain: { type: "string", pattern: "^[a-z0-9_]+$" },
              title: { type: "string", minLength: 1, maxLength: 80 },
              focus: { type: "integer", minimum: 1, maximum: 3 },
              aspects: {
                type: "array",
                minItems: 1,
                maxItems: 6,
                items: {
                  type: "object",
                  required: ["id", "label", "enabled", "keywords"],
                  additionalProperties: false,
                  properties: {
                    id: { type: "string", minLength: 1, maxLength: 40 },
                    label: { type: "string", minLength: 1, maxLength: 60 },
                    enabled: { type: "boolean" },
                    keywords: {
                      type: "array",
                      maxItems: 16,
                      items: { type: "string", minLength: 1, maxLength: 50 },
                    },
                    boost_papers: { type: "boolean" },
                    extra_domains: {
                      type: "array",
                      maxItems: 4,
                      items: { type: "string", pattern: "^[a-z0-9_]+$" },
                    },
                  },
                },
              },
            },
          },
        },
        politics_vs_business: {
          type: "string",
          enum: ["politics_heavy", "balanced", "business_heavy"],
        },
        favorite_podcasts: {
          type: "array",
          maxItems: 15,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        muted_podcasts: {
          type: "array",
          maxItems: 15,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        tracked_voices: {
          type: "array",
          maxItems: 20,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        mood: {
          type: "string",
          enum: ["auto", "sharp_brief", "deep_curious", "calm_reflective", "contrarian_bold"],
        },
        editor_note: {
          type: "string",
          maxLength: 240,
        },
        rejected_suggestions: {
          type: "array",
          maxItems: 30,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
        interest_ladder: {
          type: "array",
          maxItems: 12,
          items: {
            type: "object",
            required: ["interest", "l0_query", "l1_query", "l2_query"],
            additionalProperties: false,
            properties: {
              interest: { type: "string", minLength: 1, maxLength: 80 },
              l0_query: { type: "string", minLength: 1, maxLength: 140 },
              l1_query: { type: "string", minLength: 1, maxLength: 140 },
              l2_query: { type: "string", minLength: 1, maxLength: 140 },
              target_section_slug: { type: "string", minLength: 1, maxLength: 40 },
            },
          },
        },
        section_priority: {
          type: "array",
          maxItems: 12,
          items: {
            type: "string",
            pattern: "^[a-z0-9_]+$",
            minLength: 1,
            maxLength: 40,
          },
        },
      },
    },
    presentation: {
      type: "object",
      required: ["theme", "audio_style"],
      additionalProperties: false,
      properties: {
        theme: { type: "string", enum: ["broadsheet", "modern", "eink_bw"] },
        audio_style: {
          type: "string",
          enum: ["executive_5m", "deep_dive_10m", "cozy_5m", "none"],
        },
      },
    },
  },
} as const;

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const compiledBlueprintValidator = ajv.compile(BLUEPRINT_JSON_SCHEMA);

export function safeHttpUrl(raw?: string | null): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {
    return "";
  }
  return "";
}

const UNSAFE_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function hasPrototypePollutionKeys(val: unknown): boolean {
  if (Array.isArray(val)) {
    return val.some((item) => hasPrototypePollutionKeys(item));
  }
  if (val && typeof val === "object") {
    for (const key of Object.getOwnPropertyNames(val)) {
      if (UNSAFE_PROTO_KEYS.has(key)) return true;
      if (hasPrototypePollutionKeys((val as Record<string, unknown>)[key])) return true;
    }
  }
  return false;
}

export function isSafePublicFeedUrl(raw?: string | null): boolean {
  const safe = safeHttpUrl(raw);
  if (!safe) return false;
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host.startsWith("127.") ||
      host.startsWith("10.") ||
      host.startsWith("169.254.") ||
      host.startsWith("192.168.") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80:")
    ) {
      return false;
    }
    const m172 = host.match(/^172\.(\d{1,3})\./);
    if (m172) {
      const second = Number(m172[1]);
      if (second >= 16 && second <= 31) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function validateBlueprint(candidate: unknown): {
  valid: boolean;
  errors: string[];
} {
  if (hasPrototypePollutionKeys(candidate)) {
    return { valid: false, errors: ["/: rejected unsafe prototype-pollution key"] };
  }
  const valid = Boolean(compiledBlueprintValidator(candidate));
  const errors = valid
    ? []
    : (compiledBlueprintValidator.errors || []).map((err) => {
        const path = err.instancePath || "/";
        return `${path}: ${err.message || "invalid"}`;
      });

  // Enforce unique section slugs and safe public custom_feeds URLs
  if (candidate && typeof candidate === "object" && "sections" in candidate) {
    const secs = (candidate as { sections?: Array<{ slug?: string; custom_feeds?: Array<{ url?: string }> }> }).sections;
    if (Array.isArray(secs)) {
      const seenSlugs = new Set<string>();
      for (let i = 0; i < secs.length; i += 1) {
        const slug = typeof secs[i]?.slug === "string" ? secs[i].slug : "";
        if (slug) {
          if (seenSlugs.has(slug)) {
            errors.push(`/sections/${i}/slug: duplicate section slug "${slug}"`);
          }
          seenSlugs.add(slug);
        }
        const cfs = secs[i]?.custom_feeds;
        if (Array.isArray(cfs)) {
          for (let j = 0; j < cfs.length; j += 1) {
            if (!isSafePublicFeedUrl(cfs[j]?.url)) {
              errors.push(`/sections/${i}/custom_feeds/${j}/url: must be a public http(s) URL`);
            }
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function createDefaultBlueprint(overrides?: Partial<Blueprint>): Blueprint {
  const base: Blueprint = {
    version: "1.0",
    profile: {
      name: "Reader",
      role: "Builder & Lifelong Learner",
      field: "Technology & Science",
      watchlist: ["NVDA", "TSM", "MSFT", "GOOGL"],
      cities: [{ name: "San Francisco, CA", lat: 37.7749, lon: -122.4194, expires_at: null }],
      growth_goals: [
        "Primary research breakthroughs",
        "Systems architecture & strategy",
        "Cross-disciplinary synthesis",
      ],
      outside_bubble_locked: true,
    },
    sections: [
      {
        slug: "tech_ai",
        title: "Frontier Tech & AI",
        source_domains: ["tech_ai", "software_systems", "data_ml_research"],
        stories: 6,
        include_podcasts: true,
        outside_bubble_slot: true,
        expires_at: null,
      },
      {
        slug: "semiconductors",
        title: "Chips & Hardware",
        source_domains: ["semiconductors", "robotics_hardware"],
        stories: 6,
        include_podcasts: true,
        outside_bubble_slot: true,
        expires_at: null,
      },
      {
        slug: "science_frontier",
        title: "Science & Energy",
        source_domains: ["science_chem", "physics_space", "climate_energy"],
        stories: 6,
        include_podcasts: true,
        outside_bubble_slot: true,
        expires_at: null,
      },
      {
        slug: "world_markets",
        title: "World & Macro",
        source_domains: ["world_markets", "economics_macro", "geopolitics"],
        stories: 6,
        include_podcasts: true,
        outside_bubble_slot: true,
        expires_at: null,
      },
      {
        slug: "podcast_pulse",
        title: "Podcast Pulse",
        source_domains: ["tech_ai", "semiconductors", "world_markets", "science_chem"],
        stories: 6,
        include_podcasts: true,
        outside_bubble_slot: true,
        expires_at: null,
      },
    ],
    editorial: {
      tone: "economist_sharp",
      weekday_brief_words: 150,
      weekend_brief_words: 240,
      news_vs_growth_ratio: 0.7,
      boost_entities: ["AI infrastructure", "open science", "foundry"],
      mute_entities: [],
      mute_sources: [],
      politics_vs_business: "balanced",
    },
    presentation: {
      theme: "broadsheet",
      audio_style: "executive_5m",
    },
  };

  if (!overrides) return base;
  return {
    ...base,
    ...overrides,
    profile: { ...base.profile, ...(overrides.profile || {}), outside_bubble_locked: true },
    editorial: { ...base.editorial, ...(overrides.editorial || {}) },
    presentation: { ...base.presentation, ...(overrides.presentation || {}) },
  };
}

/**
 * Safely clamp all schema-bounded Blueprint arrays and invariants before AJV validation
 * so LinkedIn PDFs (e.g. >5 alma_mater entries) or multi-source merges never fail validation.
 */
export function clampBlueprintToSchema(bp: Blueprint): Blueprint {
  const next = structuredClone(bp);
  next.version = "1.0";
  next.profile.outside_bubble_locked = true;
  if (next.profile.name) next.profile.name = next.profile.name.trim().slice(0, 60) || "Reader";
  if (next.profile.role) next.profile.role = next.profile.role.trim().slice(0, 100) || "Reader";
  if (next.profile.field) next.profile.field = next.profile.field.trim().slice(0, 100) || "General";
  if (next.profile.roots_country) next.profile.roots_country = next.profile.roots_country.trim().slice(0, 60);
  if (Array.isArray(next.profile.alma_mater)) {
    next.profile.alma_mater = Array.from(
      new Set(next.profile.alma_mater.map((s) => String(s || "").trim().slice(0, 80)).filter(Boolean))
    ).slice(0, 5);
  }
  if (Array.isArray(next.profile.past_institutions)) {
    next.profile.past_institutions = Array.from(
      new Set(next.profile.past_institutions.map((s) => String(s || "").trim().slice(0, 80)).filter(Boolean))
    ).slice(0, 8);
  }
  if (Array.isArray(next.profile.personal_favorites)) {
    next.profile.personal_favorites = Array.from(
      new Set(next.profile.personal_favorites.map((s) => String(s || "").trim().slice(0, 60)).filter(Boolean))
    ).slice(0, 10);
  }
  if (Array.isArray(next.profile.checklist_interests)) {
    next.profile.checklist_interests = Array.from(
      new Set(next.profile.checklist_interests.map((s) => String(s || "").trim().slice(0, 80)).filter(Boolean))
    ).slice(0, 12);
  }
  if (Array.isArray(next.profile.watchlist)) {
    next.profile.watchlist = Array.from(
      new Set(
        next.profile.watchlist
          .map((t) => String(t || "").trim().toUpperCase())
          .filter((t) => /^[A-Z0-9^.=_-]{1,12}$/.test(t))
      )
    ).slice(0, 15);
  }
  if (Array.isArray(next.profile.cities)) {
    next.profile.cities = next.profile.cities
      .filter((c) => c && c.name && Number.isFinite(c.lat) && Number.isFinite(c.lon))
      .map((c) => ({
        name: String(c.name).trim().slice(0, 80),
        lat: Number(c.lat),
        lon: Number(c.lon),
        expires_at: c.expires_at ?? null,
        ...(c.role ? { role: c.role } : {}),
        ...(c.country_code && /^[A-Z]{2}$/.test(c.country_code) ? { country_code: c.country_code } : {}),
      }))
      .slice(0, 5);
  }
  if (Array.isArray(next.profile.growth_goals)) {
    next.profile.growth_goals = Array.from(
      new Set(next.profile.growth_goals.map((g) => String(g || "").trim().slice(0, 160)).filter(Boolean))
    ).slice(0, 10);
  }
  if (Array.isArray(next.editorial.boost_entities)) {
    next.editorial.boost_entities = Array.from(
      new Set(next.editorial.boost_entities.map((e) => String(e || "").trim().slice(0, 60)).filter(Boolean))
    ).slice(0, 25);
  }
  if (Array.isArray(next.editorial.mute_entities)) {
    next.editorial.mute_entities = Array.from(
      new Set(next.editorial.mute_entities.map((e) => String(e || "").trim().slice(0, 60)).filter(Boolean))
    ).slice(0, 25);
  }
  if (Array.isArray(next.editorial.rejected_suggestions)) {
    next.editorial.rejected_suggestions = Array.from(
      new Set(next.editorial.rejected_suggestions.map((s) => String(s || "").trim().slice(0, 80)).filter(Boolean))
    ).slice(-30);
  }
  if (Array.isArray(next.sections) && next.sections.length > 12) {
    next.sections = next.sections.slice(0, 12);
  }
  if (Array.isArray(next.sections) && next.sections.length > 0) {
    const hasFalseSlot = next.sections.some((s) => s.outside_bubble_slot === false);
    const hasTrueSlot = next.sections.some((s) => s.outside_bubble_slot === true);
    if (hasFalseSlot && !hasTrueSlot) {
      next.sections[next.sections.length - 1].outside_bubble_slot = true;
    }
  }
  return next;
}
