import {
  validateBlueprint,
  type Blueprint,
  type BlueprintCity,
  type BlueprintSection,
  type EducationLevel,
  type SourcesCatalog,
} from "../schema/blueprint";
import type { HistoryAnalysisResult } from "./historyImport";
import {
  buildEcosystemLensesForProfile,
  deriveSignalsFromEcosystemLenses,
} from "./ecosystemGraph";

export interface FusedSignalSummary {
  hasResume: boolean;
  resumeLabel?: string;
  hasHistory: boolean;
  historyLabel?: string;
  hasBio: boolean;
  educationLevel?: EducationLevel;
  rootsCountry?: string;
}

const EDUCATION_RANK: Record<EducationLevel, number> = {
  phd: 7,
  md: 6,
  jd: 5,
  mba: 4,
  ms: 4,
  bs: 3,
  student: 2,
  other: 1,
};

function mergeUniqueStrings(
  primary: string[] | undefined,
  secondary: string[] | undefined,
  maxItems: number
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [primary || [], secondary || []]) {
    for (const raw of list) {
      const clean = (raw || "").trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= maxItems) return out;
    }
  }
  return out;
}

function mergeCitiesWithRoles(
  existing: BlueprintCity[],
  incoming: BlueprintCity[]
): BlueprintCity[] {
  const result: BlueprintCity[] = [];
  const byShort = new Map<string, number>();

  const upsert = (city: BlueprintCity) => {
    const short = city.name.split(",")[0].trim().toLowerCase();
    if (!short) return;
    const idx = byShort.get(short);
    if (idx !== undefined) {
      if (!result[idx].role && city.role) {
        result[idx] = { ...result[idx], role: city.role };
      }
      return;
    }
    if (result.length < 5) {
      byShort.set(short, result.length);
      result.push({ ...city });
    }
  };

  for (const c of existing) upsert(c);
  for (const c of incoming) upsert(c);
  return result;
}

function mergeSectionsCumulatively(
  primarySections: BlueprintSection[],
  secondarySections: BlueprintSection[],
  maxSections = 6
): BlueprintSection[] {
  const out: BlueprintSection[] = [];
  const seenSlugs = new Set<string>();
  const seenDomains = new Set<string>();
  const outsideBubbleSection =
    primarySections.find((s) => s.slug === "outside_bubble" || s.is_outside_bubble_section) ||
    secondarySections.find((s) => s.slug === "outside_bubble" || s.is_outside_bubble_section);
  const corePrimary = primarySections.filter(
    (s) => s.slug !== "outside_bubble" && !s.is_outside_bubble_section
  );
  const coreSecondary = secondarySections.filter(
    (s) => s.slug !== "outside_bubble" && !s.is_outside_bubble_section
  );
  const coreLimit = outsideBubbleSection ? Math.max(1, maxSections - 1) : maxSections;

  const addIfFresh = (sec: BlueprintSection) => {
    if (out.length >= coreLimit) return;
    if (seenSlugs.has(sec.slug)) return;
    const primaryDom = sec.source_domains[0];
    if (primaryDom && sec.slug !== "local_news" && seenDomains.has(primaryDom)) return;
    seenSlugs.add(sec.slug);
    if (primaryDom && sec.slug !== "local_news") seenDomains.add(primaryDom);
    out.push({
      ...sec,
      source_domains: [...sec.source_domains],
      outside_bubble_slot: outsideBubbleSection ? false : true,
    });
  };

  // Interleave top picks from both signals so Resume day-job AND History curiosity both shine!
  const maxLen = Math.max(corePrimary.length, coreSecondary.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (corePrimary[i]) addIfFresh(corePrimary[i]);
    if (coreSecondary[i]) addIfFresh(coreSecondary[i]);
    if (out.length >= coreLimit) break;
  }

  if (outsideBubbleSection) {
    out.push({
      ...outsideBubbleSection,
      source_domains: [...outsideBubbleSection.source_domains],
      outside_bubble_slot: true,
      is_outside_bubble_section: true,
    });
  }

  return out;
}

/**
 * Cumulatively fuses a newly extracted blueprint (from Resume PDF or Bio) with an existing blueprint
 * (which may already contain History, Locations, or earlier signals) instead of overwriting it!
 */
export function fuseBlueprintsCumulatively(
  existing: Blueprint | null | undefined,
  incoming: Blueprint,
  options?: { preferIncomingIdentity?: boolean; rawTextHint?: string }
): Blueprint {
  if (!existing) {
    return structuredClone(incoming);
  }

  const preferNew = options?.preferIncomingIdentity ?? true;
  const keepExistingName =
    existing.profile.name && existing.profile.name !== "Reader" && incoming.profile.name === "Reader";

  const mergedAlma = mergeUniqueStrings(
    incoming.profile.alma_mater,
    existing.profile.alma_mater,
    5
  );
  const mergedInsts = mergeUniqueStrings(
    incoming.profile.past_institutions,
    existing.profile.past_institutions,
    8
  );
  const mergedWatchlist = mergeUniqueStrings(
    incoming.profile.watchlist,
    existing.profile.watchlist,
    12
  );
  const mergedGoals = mergeUniqueStrings(
    incoming.profile.growth_goals,
    existing.profile.growth_goals,
    8
  );

  // Drop the placeholder default San Francisco if we now have real detected cities
  const existingCities =
    existing.profile.cities.length === 1 &&
    existing.profile.cities[0].name === "San Francisco, CA" &&
    !existing.profile.cities[0].role &&
    incoming.profile.cities.length > 0
      ? []
      : existing.profile.cities;
  const mergedCities = mergeCitiesWithRoles(incoming.profile.cities, existingCities);

  // Keep highest detected education level & highest research depth
  const e1 = existing.profile.education_level || "other";
  const e2 = incoming.profile.education_level || "other";
  const educationLevel = EDUCATION_RANK[e2] >= EDUCATION_RANK[e1] ? e2 : e1;
  const researchDepth = Math.max(
    existing.profile.research_depth ?? 40,
    incoming.profile.research_depth ?? 40
  );
  const rootsCountry = incoming.profile.roots_country || existing.profile.roots_country;
  const requestedLanguage =
    incoming.profile.requested_language || existing.profile.requested_language;
  const mergedChecklist = mergeUniqueStrings(
    incoming.profile.checklist_interests,
    existing.profile.checklist_interests,
    12
  );
  const mergedRejectedSuggestions = mergeUniqueStrings(
    incoming.editorial.rejected_suggestions,
    existing.editorial.rejected_suggestions,
    30
  );
  const undergradField = incoming.profile.undergrad_field || existing.profile.undergrad_field;
  const mergedFavorites = mergeUniqueStrings(
    incoming.profile.personal_favorites,
    existing.profile.personal_favorites,
    10
  );

  // Preserve Local Pulse if either side enabled it
  const hasLocal =
    existing.sections.some((s) => s.slug === "local_news") ||
    incoming.sections.some((s) => s.slug === "local_news");
  const mergedSectionsRaw = mergeSectionsCumulatively(
    preferNew ? incoming.sections : existing.sections,
    preferNew ? existing.sections : incoming.sections,
    hasLocal ? 7 : 6
  );
  // Keep Local Pulse title synced to ALL merged cities (e.g. San Jose, Sangli & Mumbai)
  const mergedCityShorts = mergedCities.map((c) => c.name.split(",")[0].trim()).filter(Boolean);
  const syncedLocalTitle =
    mergedCityShorts.length === 0
      ? "Local Pulse"
      : mergedCityShorts.length === 1
        ? `Local Pulse: ${mergedCityShorts[0]}`.slice(0, 60)
        : mergedCityShorts.length === 2
          ? `Local Pulse: ${mergedCityShorts[0]} & ${mergedCityShorts[1]}`.slice(0, 60)
          : `Local Pulse: ${mergedCityShorts.slice(0, -1).join(", ")} & ${mergedCityShorts[mergedCityShorts.length - 1]}`.slice(0, 60);
  const mergedSections = mergedSectionsRaw.map((sec) =>
    sec.slug === "local_news" ? { ...sec, title: syncedLocalTitle } : sec
  );

  const allDomains = Array.from(
    new Set(mergedSections.flatMap((s) => s.source_domains))
  );
  const ecosystemLenses = buildEcosystemLensesForProfile({
    rawText: [
      options?.rawTextHint || "",
      incoming.profile.field,
      existing.profile.field,
    ].join(" "),
    pastInstitutions: mergedInsts,
    domains: allDomains,
    educationLevel,
    researchDepth,
    existingLenses: [
      ...(incoming.editorial.ecosystem_lenses || []),
      ...(existing.editorial.ecosystem_lenses || []),
    ],
  });
  const lensSignals = deriveSignalsFromEcosystemLenses(ecosystemLenses);

  const mergedBoosts = mergeUniqueStrings(
    [...incoming.editorial.boost_entities, ...lensSignals.boostKeywords],
    existing.editorial.boost_entities,
    25
  );
  const mergedMutes = mergeUniqueStrings(
    incoming.editorial.mute_entities,
    existing.editorial.mute_entities,
    25
  );
  const mergedMutedSources = mergeUniqueStrings(
    incoming.editorial.mute_sources,
    existing.editorial.mute_sources,
    25
  );

  const fused: Blueprint = {
    version: "1.0",
    profile: {
      name: keepExistingName ? existing.profile.name : incoming.profile.name,
      role:
        preferNew && incoming.profile.role !== "Builder & Lifelong Learner"
          ? incoming.profile.role
          : existing.profile.role || incoming.profile.role,
      field:
        preferNew && incoming.profile.field !== "Technology & Science"
          ? incoming.profile.field
          : existing.profile.field || incoming.profile.field,
      ...(mergedAlma.length > 0 ? { alma_mater: mergedAlma } : {}),
      ...(mergedInsts.length > 0 ? { past_institutions: mergedInsts } : {}),
      ...(educationLevel !== "other" ? { education_level: educationLevel } : {}),
      ...(undergradField ? { undergrad_field: undergradField } : {}),
      research_depth: researchDepth,
      ...(rootsCountry ? { roots_country: rootsCountry } : {}),
      ...(mergedChecklist.length > 0 ? { checklist_interests: mergedChecklist } : {}),
      ...(requestedLanguage ? { requested_language: requestedLanguage } : {}),
      ...(mergedFavorites.length > 0 ? { personal_favorites: mergedFavorites } : {}),
      ...(incoming.profile.current_employer || existing.profile.current_employer
        ? {
            current_employer: preferNew
              ? incoming.profile.current_employer || existing.profile.current_employer
              : existing.profile.current_employer || incoming.profile.current_employer,
          }
        : {}),
      ...(typeof incoming.profile.current_tenure_years === "number" ||
      typeof existing.profile.current_tenure_years === "number"
        ? {
            current_tenure_years: preferNew
              ? (incoming.profile.current_tenure_years ?? existing.profile.current_tenure_years)
              : (existing.profile.current_tenure_years ?? incoming.profile.current_tenure_years),
          }
        : {}),
      ...(typeof incoming.profile.graduation_year === "number" ||
      typeof existing.profile.graduation_year === "number"
        ? {
            graduation_year: preferNew
              ? (incoming.profile.graduation_year ?? existing.profile.graduation_year)
              : (existing.profile.graduation_year ?? incoming.profile.graduation_year),
          }
        : {}),
      ...(incoming.profile.career_stage || existing.profile.career_stage
        ? {
            career_stage: preferNew
              ? incoming.profile.career_stage || existing.profile.career_stage
              : existing.profile.career_stage || incoming.profile.career_stage,
          }
        : {}),
      watchlist: mergedWatchlist,
      cities: mergedCities,
      growth_goals: mergedGoals,
      outside_bubble_locked: true,
    },
    sections: mergedSections,
    editorial: {
      tone:
        educationLevel === "phd" && incoming.editorial.tone === "academic_rigorous"
          ? "academic_rigorous"
          : preferNew
            ? incoming.editorial.tone
            : existing.editorial.tone,
      weekday_brief_words: Math.max(
        existing.editorial.weekday_brief_words,
        incoming.editorial.weekday_brief_words
      ),
      weekend_brief_words: Math.max(
        existing.editorial.weekend_brief_words,
        incoming.editorial.weekend_brief_words
      ),
      news_vs_growth_ratio:
        educationLevel === "phd"
          ? Math.min(existing.editorial.news_vs_growth_ratio, incoming.editorial.news_vs_growth_ratio)
          : incoming.editorial.news_vs_growth_ratio,
      boost_entities: mergedBoosts,
      mute_entities: mergedMutes,
      mute_sources: mergedMutedSources,
      ecosystem_lenses: ecosystemLenses,
      politics_vs_business:
        incoming.editorial.politics_vs_business ||
        existing.editorial.politics_vs_business ||
        "balanced",
      ...(incoming.editorial.mood || existing.editorial.mood
        ? { mood: incoming.editorial.mood || existing.editorial.mood }
        : {}),
      ...(incoming.editorial.editor_note || existing.editorial.editor_note
        ? { editor_note: incoming.editorial.editor_note || existing.editorial.editor_note }
        : {}),
      ...(mergedRejectedSuggestions.length > 0
        ? { rejected_suggestions: mergedRejectedSuggestions }
        : {}),
      ...(mergeUniqueStrings(
        incoming.editorial.favorite_podcasts || [],
        existing.editorial.favorite_podcasts || [],
        15
      ).length > 0
        ? {
            favorite_podcasts: mergeUniqueStrings(
              incoming.editorial.favorite_podcasts || [],
              existing.editorial.favorite_podcasts || [],
              15
            ),
          }
        : {}),
      ...(mergeUniqueStrings(
        incoming.editorial.muted_podcasts || [],
        existing.editorial.muted_podcasts || [],
        15
      ).length > 0
        ? {
            muted_podcasts: mergeUniqueStrings(
              incoming.editorial.muted_podcasts || [],
              existing.editorial.muted_podcasts || [],
              15
            ),
          }
        : {}),
      ...(mergeUniqueStrings(
        incoming.editorial.tracked_voices || [],
        existing.editorial.tracked_voices || [],
        20
      ).length > 0
        ? {
            tracked_voices: mergeUniqueStrings(
              incoming.editorial.tracked_voices || [],
              existing.editorial.tracked_voices || [],
              20
            ),
          }
        : {}),
    },
    presentation: {
      theme: existing.presentation.theme || incoming.presentation.theme,
      audio_style: existing.presentation.audio_style || incoming.presentation.audio_style,
    },
  };

  const check = validateBlueprint(fused);
  return check.valid ? fused : incoming;
}

/**
 * Fuses a HistoryAnalysisResult cleanly ON TOP OF an existing Resume/Blueprint
 * without discarding Resume institutions, education level, cities, or ecosystem lenses.
 */
export function fuseHistoryIntoBlueprint(
  existing: Blueprint,
  analysis: HistoryAnalysisResult,
  selected: {
    domains: string[];
    entities: string[];
    almaMater: string[];
    pastInstitutions: string[];
    includeLocal: boolean;
  },
  catalog?: SourcesCatalog | null
): Blueprint {
  const allowedDomains = catalog
    ? new Set([...Object.keys(catalog.domains || {}), ...(catalog.allowed_domain_ids || [])])
    : null;

  const historySections: BlueprintSection[] = selected.domains
    .filter((d) => !allowedDomains || allowedDomains.size === 0 || allowedDomains.has(d))
    .slice(0, 5)
    .map((dom) => {
      const label =
        analysis.topDomains.find((td) => td.domain === dom)?.label ||
        dom
          .split("_")
          .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
          .join(" ");
      return {
        slug: dom,
        title: label.slice(0, 60),
        source_domains: [dom],
        stories: 6,
        include_podcasts: true,
        outside_bubble_slot: true as const,
        expires_at: null,
      };
    });

  if (selected.includeLocal && !historySections.some((s) => s.slug === "local_news")) {
    const cityNames = (analysis.cities.length > 0
      ? analysis.cities
      : existing.profile.cities
    )
      .map((c) => c.name.split(",")[0].trim())
      .filter(Boolean);
    const localTitle =
      cityNames.length >= 2
        ? `Local Pulse: ${cityNames[0]} & ${cityNames[1]}`
        : cityNames[0]
          ? `Local Pulse: ${cityNames[0]}`
          : "Local Pulse";
    historySections.push({
      slug: "local_news",
      title: localTitle.slice(0, 60),
      source_domains: ["world_markets", "urbanism_transit", "economics_macro"],
      stories: 6,
      include_podcasts: false,
      outside_bubble_slot: true,
      expires_at: null,
    });
  }

  const incomingFromHistory: Blueprint = {
    ...structuredClone(existing),
    profile: {
      ...structuredClone(existing.profile),
      alma_mater: selected.almaMater,
      past_institutions: selected.pastInstitutions,
      watchlist: analysis.tickers,
      cities: analysis.cities.map((c) => ({
        ...c,
        role: c.name.endsWith(", IN") ? ("roots" as const) : ("current" as const),
      })),
    },
    sections: historySections.length > 0 ? historySections : existing.sections,
    editorial: {
      ...structuredClone(existing.editorial),
      boost_entities: selected.entities,
    },
  };

  return fuseBlueprintsCumulatively(existing, incomingFromHistory, {
    preferIncomingIdentity: false,
    rawTextHint: [...selected.entities, ...selected.pastInstitutions].join(" "),
  });
}
