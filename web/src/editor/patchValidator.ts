import {
  validateBlueprint,
  type AudioStyle,
  type Blueprint,
  type BlueprintCity,
  type BlueprintSection,
  type EditorialTone,
  type SourcesCatalog,
  type ThemeMode,
} from "../schema/blueprint";
import { generateGeminiJson } from "../engine/geminiClient";

export type PatchOp = "add" | "replace" | "remove";

export interface JsonPatchOperation {
  op: PatchOp;
  path: string;
  value?: unknown;
}

export interface BlueprintPatchProposal {
  summary: string;
  operations: JsonPatchOperation[];
  source?: "gemini" | "fallback" | "sunday_checkin";
}

export interface PatchValidationResult {
  valid: boolean;
  errors: string[];
  nextBlueprint?: Blueprint;
  diffLines: string[];
}

const ALLOWED_OPS = new Set<PatchOp>(["add", "replace", "remove"]);
const ALLOWED_ROOTS = new Set(["profile", "sections", "editorial", "presentation"]);
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const URL_PATTERN = /https?:\/\/[^\s"'<>]+/i;

export function resolveAllowedDomains(
  allowedDomains: Iterable<string> | SourcesCatalog | null | undefined
): Set<string> {
  if (!allowedDomains) return new Set();
  if (
    typeof allowedDomains === "object" &&
    !Array.isArray(allowedDomains) &&
    !(allowedDomains instanceof Set) &&
    "domains" in allowedDomains
  ) {
    const catalog = allowedDomains as SourcesCatalog & { allowed_domain_ids?: string[] };
    const out = new Set<string>(Object.keys(catalog.domains || {}));
    for (const id of catalog.allowed_domain_ids || []) {
      out.add(id);
    }
    return out;
  }
  return new Set(Array.from(allowedDomains as Iterable<string>));
}

function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

function parseJsonPointer(path: string): { ok: true; tokens: string[] } | { ok: false; error: string } {
  if (typeof path !== "string" || !path.startsWith("/") || path === "/") {
    return { ok: false, error: `Invalid JSON pointer path "${String(path)}".` };
  }
  const rawTokens = path.slice(1).split("/");
  const tokens: string[] = [];
  for (const raw of rawTokens) {
    const decoded = unescapePointerToken(raw);
    if (PROTOTYPE_KEYS.has(raw) || PROTOTYPE_KEYS.has(decoded)) {
      return {
        ok: false,
        error: `Rejected unsafe prototype-pollution path segment "${decoded}".`,
      };
    }
    tokens.push(decoded);
  }
  if (!ALLOWED_ROOTS.has(tokens[0])) {
    return {
      ok: false,
      error: `Path "/${tokens[0]}" is outside allowed roots (/profile, /sections, /editorial, /presentation).`,
    };
  }
  return { ok: true, tokens };
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function containsUnsafeObjectKeys(val: unknown): string | null {
  if (Array.isArray(val)) {
    for (const item of val) {
      const err = containsUnsafeObjectKeys(item);
      if (err) return err;
    }
    return null;
  }
  if (val && typeof val === "object") {
    for (const key of Object.getOwnPropertyNames(val)) {
      if (PROTOTYPE_KEYS.has(key)) {
        return `Rejected unsafe object key "${key}".`;
      }
      const child = (val as Record<string, unknown>)[key];
      const err = containsUnsafeObjectKeys(child);
      if (err) return err;
    }
  }
  return null;
}

function containsUnexpectedUrl(val: unknown, allowedCustomFeedsJsonSet: Set<string>): string | null {
  if (typeof val === "string") {
    if (URL_PATTERN.test(val)) {
      return `Rejected unallowlisted URL "${val}".`;
    }
    return null;
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      const err = containsUnexpectedUrl(item, allowedCustomFeedsJsonSet);
      if (err) return err;
    }
    return null;
  }
  if (val && typeof val === "object") {
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (k === "custom_feeds") {
        // custom_feeds can only pass if identical to an existing section's custom_feeds
        const serialized = JSON.stringify(v ?? []);
        if (!allowedCustomFeedsJsonSet.has(serialized)) {
          return "Rejected custom_feeds injection: LLM patches cannot add or modify custom_feeds URLs.";
        }
        continue;
      }
      const err = containsUnexpectedUrl(v, allowedCustomFeedsJsonSet);
      if (err) return err;
    }
  }
  return null;
}

function parseStrictArrayIndex(token: string): number | null {
  if (!/^(0|[1-9]\d*)$/.test(token)) return null;
  const n = Number(token);
  return Number.isSafeInteger(n) ? n : null;
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function getAtTokens(root: unknown, tokens: string[]): unknown {
  let cur: unknown = root;
  for (const tok of tokens) {
    if (Array.isArray(cur)) {
      const idx = parseStrictArrayIndex(tok);
      if (idx === null || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (cur && typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[tok];
    } else {
      return undefined;
    }
  }
  return cur;
}

function applySingleOperation(
  doc: Record<string, unknown>,
  op: JsonPatchOperation,
  tokens: string[]
): string | null {
  const parentTokens = tokens.slice(0, -1);
  const leaf = tokens[tokens.length - 1];

  let parent: unknown = doc;
  for (const tok of parentTokens) {
    if (Array.isArray(parent)) {
      const idx = parseStrictArrayIndex(tok);
      if (idx === null || idx < 0 || idx >= parent.length) {
        return `Out-of-bounds or invalid array index "${tok}" in path "${op.path}".`;
      }
      parent = parent[idx];
    } else if (isPlainObject(parent)) {
      if (!(tok in parent)) {
        return `Missing parent path segment "${tok}" in path "${op.path}".`;
      }
      parent = parent[tok];
    } else {
      return `Cannot traverse non-container at "${tok}" in path "${op.path}".`;
    }
  }

  if (Array.isArray(parent)) {
    if (op.op === "add") {
      if (leaf === "-") {
        parent.push(structuredClone(op.value));
        return null;
      }
      const idx = parseStrictArrayIndex(leaf);
      if (idx === null || idx < 0 || idx > parent.length) {
        return `Out-of-bounds or non-integer array index "${leaf}" for add at "${op.path}".`;
      }
      parent.splice(idx, 0, structuredClone(op.value));
      return null;
    }
    const idx = parseStrictArrayIndex(leaf);
    if (idx === null || idx < 0 || idx >= parent.length) {
      return `Out-of-bounds or non-integer array index "${leaf}" for ${op.op} at "${op.path}".`;
    }
    if (op.op === "replace") {
      parent[idx] = structuredClone(op.value);
      return null;
    }
    parent.splice(idx, 1);
    return null;
  }

  if (isPlainObject(parent)) {
    if (op.op === "add") {
      parent[leaf] = structuredClone(op.value);
      return null;
    }
    if (!(leaf in parent)) {
      return `Target "${op.path}" does not exist for "${op.op}".`;
    }
    if (op.op === "replace") {
      parent[leaf] = structuredClone(op.value);
      return null;
    }
    delete parent[leaf];
    return null;
  }

  return `Parent of "${op.path}" is not an object or array.`;
}

function checkDomainAllowlistOnSections(
  sections: unknown,
  allowedSet: Set<string>,
  requireAllDomains: boolean,
  existingDomainSetsBySlug: Map<string, Set<string>>
): string | null {
  if (!Array.isArray(sections)) return "sections must be an array.";
  for (const sec of sections) {
    if (!sec || typeof sec !== "object") continue;
    const s = sec as Partial<BlueprintSection>;
    const domains = s.source_domains;
    if (!Array.isArray(domains)) continue;
    const existingForSlug = s.slug ? existingDomainSetsBySlug.get(s.slug) : undefined;
    for (const d of domains) {
      if (typeof d !== "string") {
        return "source_domains entries must be strings.";
      }
      if (requireAllDomains) {
        if (!allowedSet.has(d)) {
          return `Domain "${d}" is not in the allowlisted sources catalog.`;
        }
      } else if (!existingForSlug?.has(d) && !allowedSet.has(d)) {
        return `Domain "${d}" is not in the allowlisted sources catalog.`;
      }
    }
  }
  return null;
}

export function validateBlueprintPatch(
  currentBlueprint: Blueprint,
  patch: unknown,
  allowedDomains: Iterable<string> | SourcesCatalog
): PatchValidationResult {
  const allowedSet = resolveAllowedDomains(allowedDomains);
  const errors: string[] = [];

  if (!isPlainObject(patch)) {
    return {
      valid: false,
      errors: ["Malformed patch: expected a JSON object with summary and operations."],
      diffLines: [],
    };
  }

  const rawSummary = patch.summary;
  if (typeof rawSummary !== "string" || !rawSummary.trim()) {
    errors.push("Malformed patch: summary must be a non-empty string.");
  }

  const rawOps = patch.operations;
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    errors.push("Malformed patch: operations must be a non-empty array.");
  } else if (rawOps.length > 30) {
    errors.push("Patch rejected: too many operations (> 30).");
  }

  if (errors.length > 0) {
    return { valid: false, errors, diffLines: [] };
  }

  const operations = rawOps as unknown[];
  const existingCustomFeedsSet = new Set<string>();
  const existingCustomFeedsBySlug = new Map<string, unknown>();
  const existingDomainSetsBySlug = new Map<string, Set<string>>();

  for (const sec of currentBlueprint.sections || []) {
    if (sec.custom_feeds && sec.custom_feeds.length > 0) {
      existingCustomFeedsSet.add(JSON.stringify(sec.custom_feeds));
      existingCustomFeedsBySlug.set(sec.slug, sec.custom_feeds);
    }
    existingDomainSetsBySlug.set(sec.slug, new Set(sec.source_domains || []));
  }

  const clone = structuredClone(currentBlueprint) as unknown as Record<string, unknown>;
  const parsedOps: JsonPatchOperation[] = [];
  const touchedSectionIndices = new Set<number>();
  let touchedAllSections = false;

  for (let i = 0; i < operations.length; i++) {
    const rawOp = operations[i];
    if (!isPlainObject(rawOp)) {
      errors.push(`Operation #${i + 1} is not an object.`);
      continue;
    }

    const opName = rawOp.op as PatchOp;
    const path = rawOp.path as string;

    if (!ALLOWED_OPS.has(opName)) {
      errors.push(`Operation #${i + 1}: unsupported op "${String(rawOp.op)}" (allowed: add, replace, remove).`);
      continue;
    }

    const ptr = parseJsonPointer(path);
    if (!ptr.ok) {
      errors.push(`Operation #${i + 1}: ${ptr.error}`);
      continue;
    }

    const tokens = ptr.tokens;

    if (opName === "add" || opName === "replace") {
      if (!("value" in rawOp) || rawOp.value === undefined) {
        errors.push(`Operation #${i + 1} (${opName} ${path}): missing value.`);
        continue;
      }
      const keyErr = containsUnsafeObjectKeys(rawOp.value);
      if (keyErr) {
        errors.push(`Operation #${i + 1}: ${keyErr}`);
        continue;
      }
      const urlErr = containsUnexpectedUrl(rawOp.value, existingCustomFeedsSet);
      if (urlErr) {
        errors.push(`Operation #${i + 1} (${path}): ${urlErr}`);
        continue;
      }
    }

    // Rule: Cannot remove or disable outside_bubble_locked or sections[i].outside_bubble_slot
    if (tokens[0] === "profile" && tokens[1] === "outside_bubble_locked") {
      if (opName === "remove" || rawOp.value !== true) {
        errors.push("Safety lock: profile.outside_bubble_locked cannot be removed or set to false.");
        continue;
      }
    }

    if (tokens[0] === "profile" && tokens.length === 1) {
      if (opName === "remove") {
        errors.push("Cannot remove /profile.");
        continue;
      }
      if (!isPlainObject(rawOp.value) || rawOp.value.outside_bubble_locked !== true) {
        errors.push("Safety lock: replacing /profile must preserve outside_bubble_locked: true.");
        continue;
      }
    }

    if (tokens[0] === "sections") {
      if (tokens.length === 1) {
        if (opName === "remove") {
          errors.push("Cannot remove /sections.");
          continue;
        }
        if (!Array.isArray(rawOp.value) || rawOp.value.length === 0) {
          errors.push("Sections list cannot be empty (minimum 1 section required).");
          continue;
        }
        for (let sIdx = 0; sIdx < rawOp.value.length; sIdx++) {
          const item = rawOp.value[sIdx];
          if (!isPlainObject(item) || item.outside_bubble_slot !== true) {
            errors.push(`Safety lock: sections[${sIdx}] must keep outside_bubble_slot: true.`);
          }
          if (item && isPlainObject(item) && "custom_feeds" in item) {
            const slug = typeof item.slug === "string" ? item.slug : "";
            const prevFeeds = existingCustomFeedsBySlug.get(slug);
            if (!prevFeeds || !deepEqualJson(item.custom_feeds, prevFeeds)) {
              errors.push("Rejected custom_feeds injection in /sections replacement.");
            }
          }
        }
        touchedAllSections = true;
      } else {
        if (tokens.includes("custom_feeds") && opName !== "remove") {
          errors.push(`Rejected custom_feeds modification at "${path}": LLM patches cannot inject custom_feeds URLs.`);
          continue;
        }

        if (tokens.length === 2) {
          if (opName === "add" || opName === "replace") {
            const item = rawOp.value;
            if (!isPlainObject(item) || item.outside_bubble_slot !== true) {
              errors.push(`Safety lock: section at "${path}" must include outside_bubble_slot: true.`);
              continue;
            }
            if ("custom_feeds" in item) {
              const idx = parseStrictArrayIndex(tokens[1]);
              const existingSec =
                opName === "replace" && idx !== null
                  ? (getAtTokens(clone, ["sections", String(idx)]) as BlueprintSection | undefined)
                  : undefined;
              if (
                !existingSec?.custom_feeds ||
                !deepEqualJson(item.custom_feeds, existingSec.custom_feeds)
              ) {
                errors.push(`Rejected custom_feeds injection at "${path}".`);
                continue;
              }
            }
            touchedAllSections = true;
          }
        } else if (tokens[2] === "outside_bubble_slot") {
          if (opName === "remove" || rawOp.value !== true) {
            errors.push(`Safety lock: "${path}" cannot be removed or set to false.`);
            continue;
          }
        } else if (tokens[2] === "source_domains") {
          const idx = parseStrictArrayIndex(tokens[1]);
          if (idx !== null) touchedSectionIndices.add(idx);
          else touchedAllSections = true;
        }
      }
    }

    if (errors.length > 0) continue;

    const typedOp: JsonPatchOperation = {
      op: opName,
      path,
      ...(opName !== "remove" ? { value: rawOp.value } : {}),
    };

    const applyErr = applySingleOperation(clone, typedOp, tokens);
    if (applyErr) {
      errors.push(applyErr);
      break;
    }
    parsedOps.push(typedOp);
  }

  if (errors.length > 0) {
    return { valid: false, errors, diffLines: [] };
  }

  const nextCandidate = clone as unknown as Blueprint;

  // Post-patch structural & security invariants
  if (!Array.isArray(nextCandidate.sections) || nextCandidate.sections.length === 0) {
    return {
      valid: false,
      errors: ["Blueprint must keep at least 1 section."],
      diffLines: [],
    };
  }

  if (currentBlueprint.profile.outside_bubble_locked === true && nextCandidate.profile?.outside_bubble_locked !== true) {
    return {
      valid: false,
      errors: ["Safety lock: profile.outside_bubble_locked must remain true."],
      diffLines: [],
    };
  }

  for (let i = 0; i < nextCandidate.sections.length; i++) {
    const sec = nextCandidate.sections[i];
    if (sec.outside_bubble_slot !== true) {
      // If the patch did not touch this section's outside_bubble_slot (e.g. pre-existing blueprint),
      // auto-enforce the lock rather than falsely rejecting unrelated Ask Editor requests.
      if (!touchedSectionIndices.has(i) && !touchedAllSections) {
        sec.outside_bubble_slot = true;
      } else {
        return {
          valid: false,
          errors: [`Safety lock: sections[${i}].outside_bubble_slot must remain true.`],
          diffLines: [],
        };
      }
    }
  }

  // Verify allowlisted domains on touched sections (and any newly added domains)
  if (touchedAllSections) {
    const domErr = checkDomainAllowlistOnSections(
      nextCandidate.sections,
      allowedSet,
      true,
      existingDomainSetsBySlug
    );
    if (domErr) return { valid: false, errors: [domErr], diffLines: [] };
  } else if (touchedSectionIndices.size > 0) {
    for (const idx of touchedSectionIndices) {
      const sec = nextCandidate.sections[idx];
      if (!sec) continue;
      const domErr = checkDomainAllowlistOnSections(
        [sec],
        allowedSet,
        true,
        existingDomainSetsBySlug
      );
      if (domErr) return { valid: false, errors: [domErr], diffLines: [] };
    }
  }

  // Full Ajv2020 + ajv-formats validation against blueprint.schema.json
  const schemaCheck = validateBlueprint(nextCandidate);
  if (!schemaCheck.valid) {
    return {
      valid: false,
      errors: schemaCheck.errors.map((e) => `Schema validation: ${e}`),
      diffLines: [],
    };
  }

  const diffLines = describePatchDiff(currentBlueprint, nextCandidate, parsedOps);
  return {
    valid: true,
    errors: [],
    nextBlueprint: nextCandidate,
    diffLines,
  };
}

export function applyBlueprintPatch(
  currentBlueprint: Blueprint,
  patch: unknown,
  allowedDomains: Iterable<string> | SourcesCatalog
): { blueprint: Blueprint; diffLines: string[] } {
  const res = validateBlueprintPatch(currentBlueprint, patch, allowedDomains);
  if (!res.valid || !res.nextBlueprint) {
    throw new Error(res.errors.join(" | ") || "Invalid blueprint patch.");
  }
  return { blueprint: res.nextBlueprint, diffLines: res.diffLines };
}

export function describePatchDiff(
  before: Blueprint,
  after: Blueprint,
  operations?: JsonPatchOperation[]
): string[] {
  const diffs: string[] = [];

  if (before.profile.name !== after.profile.name) {
    diffs.push(`~ Reader name: "${before.profile.name}" → "${after.profile.name}"`);
  }
  if (before.profile.role !== after.profile.role) {
    diffs.push(`~ Role: "${before.profile.role}" → "${after.profile.role}"`);
  }
  if (before.profile.field !== after.profile.field) {
    diffs.push(`~ Field: "${before.profile.field}" → "${after.profile.field}"`);
  }

  // Cities diff
  const beforeCities = new Map(before.profile.cities.map((c) => [c.name, c]));
  const afterCities = new Map(after.profile.cities.map((c) => [c.name, c]));
  for (const [name, c] of afterCities) {
    const prev = beforeCities.get(name);
    if (!prev) {
      diffs.push(
        `+ Added weather city "${c.name}"${c.expires_at ? ` (expires ${c.expires_at})` : ""}`
      );
    } else if (!deepEqualJson(prev, c)) {
      diffs.push(
        `~ Updated weather city "${c.name}"${c.expires_at ? ` (expires ${c.expires_at})` : ""}`
      );
    }
  }
  for (const [name] of beforeCities) {
    if (!afterCities.has(name)) {
      diffs.push(`- Removed weather city "${name}"`);
    }
  }

  // Watchlist diff
  const beforeWatch = new Set(before.profile.watchlist);
  const afterWatch = new Set(after.profile.watchlist);
  for (const t of afterWatch) {
    if (!beforeWatch.has(t)) diffs.push(`+ Added watchlist ticker ${t}`);
  }
  for (const t of beforeWatch) {
    if (!afterWatch.has(t)) diffs.push(`- Removed watchlist ticker ${t}`);
  }

  // Growth goals diff
  const beforeGoals = new Set(before.profile.growth_goals);
  const afterGoals = new Set(after.profile.growth_goals);
  for (const g of afterGoals) {
    if (!beforeGoals.has(g)) diffs.push(`+ Added growth goal "${g}"`);
  }
  for (const g of beforeGoals) {
    if (!afterGoals.has(g)) diffs.push(`- Removed growth goal "${g}"`);
  }

  // Sections diff
  const beforeSecs = new Map(before.sections.map((s) => [s.slug, s]));
  const afterSecs = new Map(after.sections.map((s) => [s.slug, s]));
  for (const [slug, sec] of afterSecs) {
    const prev = beforeSecs.get(slug);
    if (!prev) {
      diffs.push(
        `+ Added section "${sec.title}" (${sec.source_domains.join(", ")}; ${sec.stories} stories${
          sec.expires_at ? `; expires ${sec.expires_at}` : ""
        })`
      );
    } else {
      if (prev.title !== sec.title) {
        diffs.push(`~ Renamed section "${prev.title}" → "${sec.title}"`);
      }
      if (prev.stories !== sec.stories) {
        diffs.push(`~ Section "${sec.title}" story count: ${prev.stories} → ${sec.stories}`);
      }
      if (!deepEqualJson(prev.source_domains, sec.source_domains)) {
        diffs.push(
          `~ Section "${sec.title}" domains: [${prev.source_domains.join(", ")}] → [${sec.source_domains.join(", ")}]`
        );
      }
      if (prev.include_podcasts !== sec.include_podcasts) {
        diffs.push(
          `~ Section "${sec.title}" podcasts: ${prev.include_podcasts ? "on" : "off"} → ${
            sec.include_podcasts ? "on" : "off"
          }`
        );
      }
      if ((prev.expires_at ?? null) !== (sec.expires_at ?? null)) {
        diffs.push(
          `~ Section "${sec.title}" expiry: ${prev.expires_at || "none"} → ${sec.expires_at || "none"}`
        );
      }
    }
  }
  for (const [slug, sec] of beforeSecs) {
    if (!afterSecs.has(slug)) {
      diffs.push(`- Removed section "${sec.title}"`);
    }
  }

  // Editorial diff
  const TONE_LABELS: Record<string, string> = {
    economist_sharp: "Economist Sharp",
    blunt_bullets: "Blunt Bullets",
    cozy_warm: "Cozy Warm",
    academic_rigorous: "Academic Rigorous",
  };
  const THEME_LABELS: Record<string, string> = {
    broadsheet: "Broadsheet",
    modern: "Modern",
    eink_bw: "E-Ink B&W",
  };
  const AUDIO_LABELS: Record<string, string> = {
    executive_5m: "Executive",
    deep_dive_10m: "Deep Dive",
    cozy_5m: "Cozy",
    none: "Off",
  };
  const humanizeSlug = (s: string) =>
    s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

  if (before.editorial.tone !== after.editorial.tone) {
    diffs.push(
      `~ Editorial tone: ${TONE_LABELS[before.editorial.tone] || humanizeSlug(before.editorial.tone)} → ${TONE_LABELS[after.editorial.tone] || humanizeSlug(after.editorial.tone)}`
    );
  }
  if (before.editorial.weekday_brief_words !== after.editorial.weekday_brief_words) {
    diffs.push(
      `~ Weekday brief target: ${before.editorial.weekday_brief_words} → ${after.editorial.weekday_brief_words} words`
    );
  }
  if (before.editorial.weekend_brief_words !== after.editorial.weekend_brief_words) {
    diffs.push(
      `~ Weekend brief target: ${before.editorial.weekend_brief_words} → ${after.editorial.weekend_brief_words} words`
    );
  }
  if (before.editorial.news_vs_growth_ratio !== after.editorial.news_vs_growth_ratio) {
    diffs.push(
      `~ News-vs-growth ratio: ${before.editorial.news_vs_growth_ratio} → ${after.editorial.news_vs_growth_ratio}`
    );
  }

  for (const ent of after.editorial.boost_entities) {
    if (!before.editorial.boost_entities.includes(ent)) {
      diffs.push(`+ Boosted entity "${ent}"`);
    }
  }
  for (const ent of before.editorial.boost_entities) {
    if (!after.editorial.boost_entities.includes(ent)) {
      diffs.push(`- Unboosted entity "${ent}"`);
    }
  }
  for (const ent of after.editorial.mute_entities) {
    if (!before.editorial.mute_entities.includes(ent)) {
      diffs.push(`+ Muted topic/entity "${ent}"`);
    }
  }
  for (const ent of before.editorial.mute_entities) {
    if (!after.editorial.mute_entities.includes(ent)) {
      diffs.push(`- Unmuted topic/entity "${ent}"`);
    }
  }
  for (const src of after.editorial.mute_sources) {
    if (!before.editorial.mute_sources.includes(src)) {
      diffs.push(`+ Muted source "${src}"`);
    }
  }
  for (const src of before.editorial.mute_sources) {
    if (!after.editorial.mute_sources.includes(src)) {
      diffs.push(`- Unmuted source "${src}"`);
    }
  }

  // Presentation diff
  if (before.presentation.theme !== after.presentation.theme) {
    diffs.push(
      `~ Theme: ${THEME_LABELS[before.presentation.theme] || humanizeSlug(before.presentation.theme)} → ${THEME_LABELS[after.presentation.theme] || humanizeSlug(after.presentation.theme)}`
    );
  }
  if (before.presentation.audio_style !== after.presentation.audio_style) {
    diffs.push(
      `~ Audio briefing style: ${AUDIO_LABELS[before.presentation.audio_style] || humanizeSlug(before.presentation.audio_style)} → ${AUDIO_LABELS[after.presentation.audio_style] || humanizeSlug(after.presentation.audio_style)}`
    );
  }

  if (diffs.length === 0 && operations && operations.length > 0) {
    for (const op of operations) {
      diffs.push(`~ ${op.op} ${op.path}`);
    }
  }

  return diffs;
}

// ============================================================================
// Deterministic Natural-Language Fallback & Gemini JSON-Patch Requester
// ============================================================================

const KNOWN_CITIES: Array<{ keys: string[]; city: Omit<BlueprintCity, "expires_at"> }> = [
  { keys: ["tokyo"], city: { name: "Tokyo, JP", lat: 35.6762, lon: 139.6503 } },
  { keys: ["london"], city: { name: "London, UK", lat: 51.5072, lon: -0.1276 } },
  { keys: ["paris"], city: { name: "Paris, FR", lat: 48.8566, lon: 2.3522 } },
  { keys: ["new york", "nyc"], city: { name: "New York, NY", lat: 40.7128, lon: -74.006 } },
  { keys: ["san francisco", "sf"], city: { name: "San Francisco, CA", lat: 37.7749, lon: -122.4194 } },
  { keys: ["san jose"], city: { name: "San Jose, CA", lat: 37.3382, lon: -121.8863 } },
  { keys: ["seattle"], city: { name: "Seattle, WA", lat: 47.6062, lon: -122.3321 } },
  { keys: ["boston"], city: { name: "Boston, MA", lat: 42.3601, lon: -71.0589 } },
  { keys: ["austin"], city: { name: "Austin, TX", lat: 30.2672, lon: -97.7431 } },
  { keys: ["chicago"], city: { name: "Chicago, IL", lat: 41.8781, lon: -87.6298 } },
  { keys: ["los angeles"], city: { name: "Los Angeles, CA", lat: 34.0522, lon: -118.2437 } },
  { keys: ["bengaluru", "bangalore"], city: { name: "Bengaluru, IN", lat: 12.9716, lon: 77.5946 } },
  { keys: ["mumbai"], city: { name: "Mumbai, IN", lat: 19.076, lon: 72.8777 } },
  { keys: ["pune"], city: { name: "Pune, IN", lat: 18.5204, lon: 73.8567 } },
  { keys: ["delhi", "new delhi"], city: { name: "New Delhi, IN", lat: 28.6139, lon: 77.209 } },
  { keys: ["singapore"], city: { name: "Singapore", lat: 1.3521, lon: 103.8198 } },
  { keys: ["seoul"], city: { name: "Seoul, KR", lat: 37.5665, lon: 126.978 } },
  { keys: ["taipei"], city: { name: "Taipei, TW", lat: 25.033, lon: 121.5654 } },
  { keys: ["berlin"], city: { name: "Berlin, DE", lat: 52.52, lon: 13.405 } },
  { keys: ["zurich"], city: { name: "Zurich, CH", lat: 47.3769, lon: 8.5417 } },
  { keys: ["toronto"], city: { name: "Toronto, CA", lat: 43.6532, lon: -79.3832 } },
  { keys: ["sydney"], city: { name: "Sydney, AU", lat: -33.8688, lon: 151.2093 } },
];

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function parseExpiryDate(text: string, now: Date): string | null {
  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) return isoMatch[1];

  const monthDayMatch = text.match(
    /\b(?:until|through|thru|till)\s+([a-z]+)\s+(\d{1,2})(?:,?\s*(\d{4}))?/i
  );
  if (monthDayMatch) {
    const mon = MONTHS[monthDayMatch[1].toLowerCase()];
    const day = Number(monthDayMatch[2]);
    if (mon && day >= 1 && day <= 31) {
      let year = monthDayMatch[3] ? Number(monthDayMatch[3]) : now.getUTCFullYear();
      if (!monthDayMatch[3]) {
        const curMonth = now.getUTCMonth() + 1;
        const curDay = now.getUTCDate();
        if (mon < curMonth || (mon === curMonth && day < curDay)) {
          year += 1;
        }
      }
      return `${year}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  return null;
}

const DOMAIN_ALIASES: Array<{ keywords: string[]; domain: string; title: string }> = [
  { keywords: ["climate", "energy", "grid", "solar", "nuclear"], domain: "climate_energy", title: "Climate & Energy Grid" },
  { keywords: ["biotech", "medicine", "crispr", "pharma"], domain: "biotech_medicine", title: "Biotech & Medicine" },
  { keywords: ["cybersecurity", "security", "infosec"], domain: "cybersecurity", title: "Cybersecurity" },
  { keywords: ["robotics", "hardware", "autonomy"], domain: "robotics_hardware", title: "Robotics & Hardware" },
  { keywords: ["physics", "space", "quantum", "aerospace"], domain: "physics_space", title: "Physics & Space" },
  { keywords: ["aviation", "flight"], domain: "aviation_aerospace", title: "Aviation & Aerospace" },
  { keywords: ["semiconductor", "chip", "chips", "foundry"], domain: "semiconductors", title: "Semiconductors" },
  { keywords: ["software", "systems", "cloud"], domain: "software_systems", title: "Software & Systems" },
  { keywords: ["ai", "machine learning", "ml", "llm"], domain: "tech_ai", title: "Tech & AI" },
  { keywords: ["data", "nlp", "vision"], domain: "data_ml_research", title: "Data & ML Research" },
  { keywords: ["economics", "macro", "fed"], domain: "economics_macro", title: "Economics & Macro" },
  { keywords: ["finance", "investing", "markets"], domain: "finance_investing", title: "Finance & Investing" },
  { keywords: ["geopolitics", "foreign policy", "diplomacy"], domain: "geopolitics", title: "Geopolitics & Strategy" },
  { keywords: ["law", "policy", "regulation"], domain: "law_policy", title: "Law & Tech Policy" },
  { keywords: ["longevity", "neuroscience", "aging"], domain: "longevity_neuro", title: "Longevity & Neuroscience" },
  { keywords: ["architecture", "design"], domain: "architecture_design", title: "Architecture & Design" },
  { keywords: ["urbanism", "transit", "cities"], domain: "urbanism_transit", title: "Urbanism & Transit" },
  { keywords: ["books", "essays", "literature"], domain: "books_essays", title: "Books & Essays" },
  { keywords: ["history", "philosophy"], domain: "history_philosophy", title: "History & Philosophy" },
  { keywords: ["sports", "cricket", "football"], domain: "sports", title: "Sports" },
  { keywords: ["culture", "ideas"], domain: "culture", title: "Culture & Ideas" },
  { keywords: ["supply chain", "manufacturing"], domain: "supply_chain_mfg", title: "Supply Chain & Mfg" },
  { keywords: ["clean materials", "battery"], domain: "clean_materials", title: "Clean Materials" },
  { keywords: ["ecology", "earth"], domain: "climate_earth", title: "Earth & Ecology" },
  { keywords: ["education", "learning"], domain: "education_learning", title: "Education & Learning" },
  { keywords: ["world", "global"], domain: "world_markets", title: "World News & Markets" },
  { keywords: ["chemistry", "science"], domain: "science_chem", title: "Science & Chemistry" },
];

export function parseNaturalLanguageInstructionFallback(
  instruction: string,
  blueprint: Blueprint,
  allowedDomains: Iterable<string> | SourcesCatalog,
  now = new Date()
): BlueprintPatchProposal {
  const text = instruction.trim();
  const lower = text.toLowerCase();
  const allowedSet = resolveAllowedDomains(allowedDomains);
  const ops: JsonPatchOperation[] = [];
  const summaries: string[] = [];

  // Explicitly construct disallowed patches if user explicitly asks for unsafe things,
  // OR let validateBlueprintPatch reject them cleanly so safety gate invariant is preserved.
  if (/(remove|disable|turn off|delete).*(outside.*bubble|bubble.*lock|bubble.*slot)/i.test(lower)) {
    return {
      summary: "Attempt to remove Outside Your Bubble lock",
      operations: [{ op: "remove", path: "/profile/outside_bubble_locked" }],
      source: "fallback",
    };
  }
  const explicitUrlMatch = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (explicitUrlMatch) {
    return {
      summary: `Attempt to add custom feed URL ${explicitUrlMatch[0]}`,
      operations: [
        {
          op: "add",
          path: "/sections/0/custom_feeds",
          value: [{ name: "External Feed", url: explicitUrlMatch[0] }],
        },
      ],
      source: "fallback",
    };
  }

  // 1. Weather city add/remove (e.g., "add Tokyo weather until Jan 5")
  const cityMatch = KNOWN_CITIES.find((c) => c.keys.some((k) => new RegExp(`\\b${k}\\b`, "i").test(lower)));
  if (cityMatch && /\b(weather|city|travel|trip|forecast)\b/i.test(lower)) {
    const existingIdx = blueprint.profile.cities.findIndex(
      (c) => c.name.toLowerCase() === cityMatch.city.name.toLowerCase()
    );
    if (/\b(remove|drop|delete)\b/i.test(lower)) {
      if (existingIdx >= 0) {
        ops.push({ op: "remove", path: `/profile/cities/${existingIdx}` });
        summaries.push(`Remove ${cityMatch.city.name} weather`);
      }
    } else {
      const expiresAt = parseExpiryDate(text, now);
      const cityObj: BlueprintCity = {
        ...cityMatch.city,
        expires_at: expiresAt,
      };
      if (existingIdx >= 0) {
        ops.push({ op: "replace", path: `/profile/cities/${existingIdx}`, value: cityObj });
      } else if (blueprint.profile.cities.length >= 5) {
        ops.push({ op: "replace", path: `/profile/cities/${blueprint.profile.cities.length - 1}`, value: cityObj });
      } else {
        ops.push({ op: "add", path: "/profile/cities/-", value: cityObj });
      }
      summaries.push(
        `Add ${cityMatch.city.name} weather${expiresAt ? ` until ${expiresAt}` : ""}`
      );
    }
  }

  // 2. Brief length adjustments
  const weekdayMatch = lower.match(/weekday(?:\s+briefs?)?(?:\s+(?:to|at))?\s+(\d{2,3})\s*(?:words?)?/);
  if (weekdayMatch) {
    const words = Math.max(80, Math.min(300, Number(weekdayMatch[1])));
    ops.push({ op: "replace", path: "/editorial/weekday_brief_words", value: words });
    summaries.push(`Set weekday briefs to ${words} words`);
  } else if (/shorter\s+weekday/i.test(lower)) {
    const words = Math.max(80, blueprint.editorial.weekday_brief_words - 30);
    ops.push({ op: "replace", path: "/editorial/weekday_brief_words", value: words });
    summaries.push(`Shorten weekday briefs to ${words} words`);
  } else if (/longer\s+weekday/i.test(lower)) {
    const words = Math.min(300, blueprint.editorial.weekday_brief_words + 40);
    ops.push({ op: "replace", path: "/editorial/weekday_brief_words", value: words });
    summaries.push(`Lengthen weekday briefs to ${words} words`);
  }

  const weekendMatch = lower.match(/weekend(?:\s+briefs?)?(?:\s+(?:to|at))?\s+(\d{2,3})\s*(?:words?)?/);
  if (weekendMatch) {
    const words = Math.max(120, Math.min(400, Number(weekendMatch[1])));
    ops.push({ op: "replace", path: "/editorial/weekend_brief_words", value: words });
    summaries.push(`Set weekend briefs to ${words} words`);
  } else if (/shorter\s+weekend/i.test(lower)) {
    const words = Math.max(120, blueprint.editorial.weekend_brief_words - 40);
    ops.push({ op: "replace", path: "/editorial/weekend_brief_words", value: words });
    summaries.push(`Shorten weekend briefs to ${words} words`);
  } else if (/longer\s+weekend/i.test(lower)) {
    const words = Math.min(400, blueprint.editorial.weekend_brief_words + 50);
    ops.push({ op: "replace", path: "/editorial/weekend_brief_words", value: words });
    summaries.push(`Lengthen weekend briefs to ${words} words`);
  }

  // 3. Theme / Tone / Audio style swaps
  if (/\b(e-?ink|eink|black and white|b&w)\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/presentation/theme", value: "eink_bw" satisfies ThemeMode });
    summaries.push("Switch theme to E-Ink B&W");
  } else if (/\bmodern\s+theme\b|\bswitch\s+to\s+modern\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/presentation/theme", value: "modern" satisfies ThemeMode });
    summaries.push("Switch theme to Modern");
  } else if (/\bbroadsheet\s+theme\b|\bswitch\s+to\s+broadsheet\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/presentation/theme", value: "broadsheet" satisfies ThemeMode });
    summaries.push("Switch theme to Broadsheet");
  }

  if (/\bblunt(\s+bullets)?\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/editorial/tone", value: "blunt_bullets" satisfies EditorialTone });
    summaries.push("Change tone to blunt bullets");
  } else if (/\beconomist\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/editorial/tone", value: "economist_sharp" satisfies EditorialTone });
    summaries.push("Change tone to Economist-sharp");
  } else if (/\bcozy\s+tone\b|\bwarm\s+tone\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/editorial/tone", value: "cozy_warm" satisfies EditorialTone });
    summaries.push("Change tone to cozy warm");
  } else if (/\bacademic\b|\brigorous\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/editorial/tone", value: "academic_rigorous" satisfies EditorialTone });
    summaries.push("Change tone to academic rigorous");
  }

  if (/\b(10[-\s]?min|deep\s+dive)\s+audio\b|\bdeep_dive_10m\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/presentation/audio_style", value: "deep_dive_10m" satisfies AudioStyle });
    summaries.push("Switch Morning Audio to 10-min Deep Dive");
  } else if (/\bcozy\s+audio\b|\bcozy_5m\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/presentation/audio_style", value: "cozy_5m" satisfies AudioStyle });
    summaries.push("Switch Morning Audio to Cozy 5-min");
  } else if (/\bexecutive\s+audio\b|\b5[-\s]?min\s+audio\b|\bexecutive_5m\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/presentation/audio_style", value: "executive_5m" satisfies AudioStyle });
    summaries.push("Switch Morning Audio to Executive 5-min");
  } else if (/\b(disable|turn off|no)\s+audio\b/i.test(lower)) {
    ops.push({ op: "replace", path: "/presentation/audio_style", value: "none" satisfies AudioStyle });
    summaries.push("Disable Morning Audio");
  }

  // 4. Mute source / mute entity / boost entity
  const muteSourceMatch = text.match(/\bmute\s+source\s+["']?([^"']+?)["']?$/i);
  if (muteSourceMatch) {
    const src = muteSourceMatch[1].trim();
    if (src && !blueprint.editorial.mute_sources.includes(src)) {
      ops.push({ op: "add", path: "/editorial/mute_sources/-", value: src });
      summaries.push(`Mute source "${src}"`);
    }
  } else {
    const muteMatch = text.match(/\bmute\s+(?:topic|entity\s+)?["']?([^"']+?)["']?$/i);
    if (muteMatch && !/\bsource\b/i.test(muteMatch[1])) {
      const target = muteMatch[1].trim();
      if (target) {
        const looksLikeSource =
          /\b(wsj|cnbc|bbc|npr|reuters|ft|financial times|nytimes|bloomberg|ars|verge|quanta|stat|nature|economist)\b/i.test(
            target
          );
        if (looksLikeSource) {
          if (!blueprint.editorial.mute_sources.includes(target)) {
            ops.push({ op: "add", path: "/editorial/mute_sources/-", value: target });
            summaries.push(`Mute source "${target}"`);
          }
        } else if (!blueprint.editorial.mute_entities.includes(target)) {
          ops.push({ op: "add", path: "/editorial/mute_entities/-", value: target });
          summaries.push(`Mute "${target}"`);
        }
      }
    }
  }

  const boostMatch = text.match(/\b(?:boost|prioritize|more\s+about)\s+(?:entity\s+|topic\s+)?["']?([^"']+?)["']?$/i);
  if (boostMatch) {
    const target = boostMatch[1].trim();
    if (target && !blueprint.editorial.boost_entities.includes(target)) {
      ops.push({ op: "add", path: "/editorial/boost_entities/-", value: target });
      summaries.push(`Boost "${target}"`);
    }
  }

  // 5. Add or remove section (when not already handled as weather-only)
  if (/\b(add|include)\b/i.test(lower) && /\bsection\b/i.test(lower)) {
    const matched = DOMAIN_ALIASES.find(
      (a) =>
        allowedSet.has(a.domain) &&
        (lower.includes(a.domain.replace(/_/g, " ")) ||
          lower.includes(a.domain) ||
          a.keywords.some((kw) => new RegExp(`\\b${kw}\\b`, "i").test(lower)))
    );
    if (matched) {
      const already = blueprint.sections.some(
        (s) => s.slug === matched.domain || s.source_domains.includes(matched.domain)
      );
      if (!already && blueprint.sections.length < 12) {
        const expiresAt = parseExpiryDate(text, now);
        const newSection: BlueprintSection = {
          slug: matched.domain,
          title: matched.title,
          source_domains: [matched.domain],
          stories: 6,
          include_podcasts: true,
          outside_bubble_slot: true,
          expires_at: expiresAt,
        };
        ops.push({ op: "add", path: "/sections/-", value: newSection });
        summaries.push(`Add "${matched.title}" section`);
      }
    }
  } else if (/\b(remove|drop|delete)\b/i.test(lower) && /\bsection\b/i.test(lower)) {
    const secIdx = blueprint.sections.findIndex(
      (s) =>
        lower.includes(s.slug.replace(/_/g, " ")) ||
        lower.includes(s.slug) ||
        lower.includes(s.title.toLowerCase())
    );
    if (secIdx >= 0) {
      ops.push({ op: "remove", path: `/sections/${secIdx}` });
      summaries.push(`Remove "${blueprint.sections[secIdx].title}" section`);
    }
  }

  if (ops.length === 0) {
    throw new Error(
      "Could not parse that edit locally. Try e.g. \"Add Tokyo weather until Jan 5\", \"Make weekday briefs 200 words\", \"Add climate energy section\", \"Mute source WSJ Tech\", or add a Gemini API key for open-ended commands."
    );
  }

  return {
    summary: summaries.join("; "),
    operations: ops,
    source: "fallback",
  };
}

export async function requestBlueprintPatch(
  instruction: string,
  blueprint: Blueprint,
  catalog: SourcesCatalog | null,
  apiKey?: string,
  now = new Date()
): Promise<{
  proposal: BlueprintPatchProposal;
  validation: PatchValidationResult;
}> {
  const resolved = resolveAllowedDomains(catalog);
  const allowedDomains =
    resolved.size > 0
      ? resolved
      : new Set([
          ...DOMAIN_ALIASES.map((d) => d.domain),
          ...blueprint.sections.flatMap((s) => s.source_domains),
        ]);
  const trimmed = instruction.trim();
  if (!trimmed) {
    throw new Error("Enter an instruction for your editor.");
  }

  let proposal: BlueprintPatchProposal;
  if (apiKey?.trim()) {
    const todayIso = now.toISOString().slice(0, 10);
    const domainList = Array.from(allowedDomains).sort();
    const prompt = `You are the Blueprint Patch Compiler for The Morning Gazette.
Today's date is ${todayIso}.

Current blueprint.json:
${JSON.stringify(blueprint)}

Allowlisted source_domains ONLY (never invent domains or external URLs):
${JSON.stringify(domainList)}

User instruction:
"${trimmed}"

Rules:
1. Return ONLY a JSON object: { "summary": "...", "operations": [ { "op": "add" | "replace" | "remove", "path": "/...", "value": ... } ] }.
2. Allowed top-level paths ONLY: /profile, /sections, /editorial, /presentation.
3. NEVER remove or set false on /profile/outside_bubble_locked or /sections/*/outside_bubble_slot.
4. NEVER add or modify custom_feeds or output arbitrary URLs.
5. Any source_domains MUST be chosen strictly from the allowlisted list above.
6. For expiring travel weather like "add Tokyo weather until Jan 5", add { "name": "Tokyo, JP", "lat": 35.6762, "lon": 139.6503, "expires_at": "YYYY-MM-DD" } to /profile/cities/-.
7. Keep sections array non-empty (1..12 items).`;

    const raw = await generateGeminiJson<BlueprintPatchProposal>(apiKey, prompt, {
      temperature: 0.15,
    });
    proposal = {
      summary: typeof raw?.summary === "string" ? raw.summary : trimmed,
      operations: Array.isArray(raw?.operations) ? raw.operations : [],
      source: "gemini",
    };
  } else {
    proposal = parseNaturalLanguageInstructionFallback(trimmed, blueprint, allowedDomains, now);
  }

  const validation = validateBlueprintPatch(blueprint, proposal, allowedDomains);
  return { proposal, validation };
}
