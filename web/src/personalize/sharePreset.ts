import {
  hasPrototypePollutionKeys,
  isSafePublicFeedUrl,
  validateBlueprint,
  type Blueprint,
  type SourcesCatalog,
} from "../schema/blueprint";

const MAX_PRESET_HASH_CHARS = 32_768;

export interface ShareOptions {
  anonymizeName: boolean;
  includeCities: boolean;
  includeWatchlist: boolean;
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64: string): string {
  const normalized = b64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Create a privacy-safe Blueprint copy suitable for sharing via URL hash.
 * Never includes API keys, seen history, or taste signals.
 */
export function sanitizeBlueprintForShare(
  blueprint: Blueprint,
  options: ShareOptions
): Blueprint {
  return {
    version: "1.0",
    profile: {
      name: options.anonymizeName ? "Reader" : blueprint.profile.name,
      role: blueprint.profile.role,
      field: blueprint.profile.field,
      ...(!options.anonymizeName && blueprint.profile.alma_mater?.length
        ? { alma_mater: [...blueprint.profile.alma_mater] }
        : {}),
      ...(!options.anonymizeName && blueprint.profile.past_institutions?.length
        ? { past_institutions: [...blueprint.profile.past_institutions] }
        : {}),
      ...(blueprint.profile.education_level
        ? { education_level: blueprint.profile.education_level }
        : {}),
      ...(blueprint.profile.career_stage
        ? { career_stage: blueprint.profile.career_stage }
        : {}),
      ...(typeof blueprint.profile.research_depth === "number"
        ? { research_depth: blueprint.profile.research_depth }
        : {}),
      ...(options.includeCities && blueprint.profile.roots_country
        ? { roots_country: blueprint.profile.roots_country }
        : {}),
      watchlist: options.includeWatchlist ? [...blueprint.profile.watchlist] : [],
      cities: options.includeCities
        ? blueprint.profile.cities.map((c) => ({ ...c }))
        : [{ name: "San Francisco, CA", lat: 37.7749, lon: -122.4194, expires_at: null }],
      growth_goals: [...blueprint.profile.growth_goals],
      outside_bubble_locked: true,
    },
    sections: blueprint.sections.map((s) => ({
      slug: s.slug,
      title: s.title,
      source_domains: [...s.source_domains],
      stories: s.stories,
      ...(s.emphasis ? { emphasis: s.emphasis } : {}),
      include_podcasts: s.include_podcasts,
      outside_bubble_slot: true,
      expires_at: s.expires_at ?? null,
      ...(s.custom_feeds && s.custom_feeds.length > 0
        ? { custom_feeds: s.custom_feeds.map((f) => ({ ...f })) }
        : {}),
    })),
    editorial: {
      tone: blueprint.editorial.tone,
      weekday_brief_words: blueprint.editorial.weekday_brief_words,
      weekend_brief_words: blueprint.editorial.weekend_brief_words,
      news_vs_growth_ratio: blueprint.editorial.news_vs_growth_ratio,
      boost_entities: [...blueprint.editorial.boost_entities],
      mute_entities: [...blueprint.editorial.mute_entities],
      mute_sources: [...blueprint.editorial.mute_sources],
      ...(blueprint.editorial.politics_vs_business
        ? { politics_vs_business: blueprint.editorial.politics_vs_business }
        : {}),
      ...(blueprint.editorial.favorite_podcasts?.length
        ? { favorite_podcasts: [...blueprint.editorial.favorite_podcasts] }
        : {}),
      ...(blueprint.editorial.muted_podcasts?.length
        ? { muted_podcasts: [...blueprint.editorial.muted_podcasts] }
        : {}),
      ...(blueprint.editorial.tracked_voices?.length
        ? { tracked_voices: [...blueprint.editorial.tracked_voices] }
        : {}),
      ...(blueprint.editorial.ecosystem_lenses?.length
        ? {
            ecosystem_lenses: blueprint.editorial.ecosystem_lenses
              .slice(0, 4)
              .map((lens) => ({
                ...lens,
                aspects: lens.aspects.map((a) => ({
                  ...a,
                  keywords: [...a.keywords],
                  ...(a.extra_domains ? { extra_domains: [...a.extra_domains] } : {}),
                })),
              })),
          }
        : {}),
    },
    presentation: {
      theme: blueprint.presentation.theme,
      audio_style: blueprint.presentation.audio_style,
    },
  };
}

export function encodeBlueprintPresetUrl(
  blueprint: Blueprint,
  options: ShareOptions,
  baseUrl?: string
): string {
  const safe = sanitizeBlueprintForShare(blueprint, options);
  const encoded = toBase64Url(JSON.stringify(safe));
  const origin =
    baseUrl ??
    (typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}`
      : "https://morning-gazette.local/");
  return `${origin}#preset=${encoded}`;
}

export function decodeBlueprintFromHash(
  hash: string,
  catalog?: SourcesCatalog | null
): {
  blueprint: Blueprint | null;
  error: string | null;
} {
  const cleaned = (hash || "").replace(/^#/, "");
  if (!cleaned) return { blueprint: null, error: null };
  if (cleaned.length > MAX_PRESET_HASH_CHARS) {
    return {
      blueprint: null,
      error: "Shared preset link exceeds maximum safe size (32 KB).",
    };
  }
  const params = new URLSearchParams(cleaned);
  const raw = params.get("preset");
  if (!raw) return { blueprint: null, error: null };
  if (raw.length > MAX_PRESET_HASH_CHARS) {
    return {
      blueprint: null,
      error: "Shared preset payload exceeds maximum safe size.",
    };
  }

  try {
    const jsonText = fromBase64Url(raw);
    const parsed = JSON.parse(jsonText) as unknown;
    if (hasPrototypePollutionKeys(parsed)) {
      return {
        blueprint: null,
        error: "Shared preset rejected: contains unsafe object keys.",
      };
    }
    const check = validateBlueprint(parsed);
    if (!check.valid) {
      return {
        blueprint: null,
        error: `Shared preset link failed validation: ${check.errors.slice(0, 2).join("; ")}`,
      };
    }
    const bp = parsed as Blueprint;
    // Enforce anti-echo-chamber locks even if omitted in shared payload
    bp.profile.outside_bubble_locked = true;
    const allowedDomains = catalog
      ? new Set([
          ...Object.keys(catalog.domains || {}),
          ...(catalog.allowed_domain_ids || []),
        ])
      : null;

    for (const sec of bp.sections) {
      sec.outside_bubble_slot = true;
      if (allowedDomains && allowedDomains.size > 0) {
        const invalidDom = sec.source_domains.find((d) => !allowedDomains.has(d));
        if (invalidDom) {
          return {
            blueprint: null,
            error: `Shared preset rejected: unknown domain "${invalidDom}".`,
          };
        }
      }
      if (sec.custom_feeds) {
        for (const cf of sec.custom_feeds) {
          if (!isSafePublicFeedUrl(cf.url)) {
            return {
              blueprint: null,
              error: `Shared preset rejected: unsafe custom feed URL "${cf.url}".`,
            };
          }
        }
      }
    }
    return { blueprint: bp, error: null };
  } catch {
    return {
      blueprint: null,
      error: "Could not decode shared preset link. Ask your friend to re-copy it.",
    };
  }
}

/**
 * Generate a clean, ready-to-use Layer 1 `config.yaml` from a Layer 2 Blueprint
 * for friends who also want automated daily Kindle/Mac delivery.
 */
export function blueprintToYamlConfig(blueprint: Blueprint): string {
  const q = (s: string) => JSON.stringify(s);
  const primaryCity = blueprint.profile.cities[0] || {
    name: "San Francisco, CA",
    lat: 37.7749,
    lon: -122.4194,
  };
  const secondaryCity = blueprint.profile.cities[1];
  const allDomains = Array.from(
    new Set(blueprint.sections.flatMap((s) => s.source_domains))
  );

  const lines: string[] = [
    "# ============================================================",
    "# THE MORNING GAZETTE — Exported from Personalization Studio",
    "# Save as config.yaml in your local morning-gazette folder",
    "# ============================================================",
    "",
    "newspaper:",
    '  title: "THE MORNING GAZETTE"',
    '  motto: "All the News, Wit & Wonder Fit to Sip With Coffee"',
    `  reader_name: ${q(blueprint.profile.name)}`,
    '  edition_label: "Morning Edition"',
    '  paper_size: "Letter"',
    "",
    "weather:",
    `  city: ${q(primaryCity.name)}`,
    `  latitude: ${primaryCity.lat}`,
    `  longitude: ${primaryCity.lon}`,
  ];

  if (secondaryCity) {
    lines.push(
      `  secondary_city: ${q(secondaryCity.name)}`,
      `  secondary_latitude: ${secondaryCity.lat}`,
      `  secondary_longitude: ${secondaryCity.lon}`
    );
  }
  lines.push('  units: "celsius"', "");

  lines.push("topics:");
  for (const dom of allDomains) {
    lines.push(`  - ${dom}`);
  }
  lines.push("");

  lines.push("stocks:", `  enabled: ${blueprint.profile.watchlist.length > 0 ? "true" : "false"}`);
  if (blueprint.profile.watchlist.length > 0) {
    lines.push("  watchlist:");
    for (const sym of blueprint.profile.watchlist) {
      lines.push(`    - ${q(sym)}`);
    }
  }
  lines.push("");

  lines.push(
    "podcasts:",
    `  enabled: ${blueprint.sections.some((s) => s.include_podcasts) ? "true" : "false"}`,
    "  max_per_section: 1",
    "",
    "audio:",
    `  enabled: ${blueprint.presentation.audio_style !== "none" ? "true" : "false"}`,
    `  style: ${q(blueprint.presentation.audio_style)}`,
    ""
  );

  lines.push("sections:");
  for (const sec of blueprint.sections) {
    lines.push(
      `  - slug: ${sec.slug}`,
      `    title: ${q(sec.title)}`,
      `    subtitle: ${q(sec.source_domains.join(", "))}`,
      "    kind: news",
      `    stories: ${sec.stories}`,
      `    include_podcasts: ${sec.include_podcasts ? "true" : "false"}`,
      "    topics:"
    );
    for (const dom of sec.source_domains) {
      lines.push(`      - ${dom}`);
    }
  }
  lines.push(
    "  - slug: leisure",
    '    title: "Morning Leisure"',
    '    subtitle: "Short story, Almanac, Word of the Day, Laughs & Brainteaser"',
    "    kind: leisure",
    ""
  );

  const customFeeds: Array<{ name: string; url: string; category: string }> = [];
  for (const sec of blueprint.sections) {
    for (const cf of sec.custom_feeds || []) {
      if (cf.name && isSafePublicFeedUrl(cf.url)) {
        customFeeds.push({ name: cf.name, url: cf.url, category: sec.title });
      }
    }
  }
  if (customFeeds.length > 0) {
    lines.push("custom_feeds:");
    for (const cf of customFeeds) {
      lines.push(
        `  - name: ${q(cf.name)}`,
        `    url: ${q(cf.url)}`,
        `    category: ${q(cf.category)}`
      );
    }
    lines.push("");
  } else {
    lines.push("custom_feeds: []", "");
  }

  const backgroundParts = [
    `${blueprint.profile.role} in ${blueprint.profile.field}`,
    blueprint.profile.alma_mater?.length
      ? `Alma mater: ${blueprint.profile.alma_mater.join(", ")}`
      : "",
    blueprint.profile.past_institutions?.length
      ? `Past institutions: ${blueprint.profile.past_institutions.join(", ")}`
      : "",
  ].filter(Boolean);

  lines.push(
    "personalization:",
    `  bio: ${q(backgroundParts.join(". "))}`,
    `  story_tone: ${q(blueprint.editorial.tone)}`,
    "  interests:"
  );
  for (const goal of [...blueprint.profile.growth_goals, ...blueprint.editorial.boost_entities].slice(0, 10)) {
    lines.push(`    - ${q(goal)}`);
  }
  lines.push(
    "",
    "ai:",
    "  enabled: true",
    '  model: "gemini-3.1-flash-lite"',
    "",
    "deduplication:",
    "  enabled: true",
    "  retention_days: 14",
    ""
  );

  return lines.join("\n");
}
