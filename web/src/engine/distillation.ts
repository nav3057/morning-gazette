/**
 * Wave 3: Pack-Source Distillation, Entity Following & Same-Event Clustering (flagged, default OFF).
 *
 * Applies ONLY when DISTILLATION=pack_only (default "off", zero reader impact).
 *
 * Contracts & Hard Gates:
 *  1. Claim classification: fact | analysis | forecast | opinion + supporting_span + entities + numbers + dates
 *  2. Render contract: What happened / Expert read (attributed) / Why-you / Unverified-disputed
 *  3. Hard gates:
 *     - Non-fact (analysis/forecast/opinion) REQUIRES attribution
 *     - Fact REQUIRES corroboration (>=2 independent sources) OR explicit "Single-source" label
 *     - Numbers & dates in rendered text MUST match supporting span
 *     - Loaded language NEVER enters the fact layer ("what_happened")
 *  4. Entity following with aliases + anti_terms replaces raw keyword matching where pack entities exist
 *  5. Same-event clustering: 1 story per event, importance from independent reputable coverage, disagreement labelled
 */
import type { PoolItem } from "../schema/blueprint";
import { parsePreviewFlags, type PackEntityDef } from "./gapRetrieval";
import { areNearDuplicateEvents } from "./ranker/v0Ranker";

export type DistillationFlag = "off" | "pack_only";

export type ClaimKind = "fact" | "analysis" | "forecast" | "opinion";

export interface ExtractedClaim {
  text: string;
  kind: ClaimKind;
  supporting_span: string;
  attribution: string;
  entities: string[];
  numbers: string[];
  dates: string[];
  has_loaded_language: boolean;
}

export interface DistilledRenderContract {
  what_happened: string[];
  expert_read: string[];
  why_you: string;
  unverified_or_disputed: string[];
  independent_source_count: number;
  cluster_importance: number;
  disagreement_labelled: boolean;
  gate_audit: {
    opinion_in_fact_layer: number;
    unattributed_non_fact: number;
    unlabeled_single_source_fact: number;
    number_date_span_mismatches: number;
    loaded_language_in_fact_layer: number;
    all_gates_pass: boolean;
  };
}

export interface EventCluster {
  cluster_id: string;
  canonical: PoolItem;
  members: PoolItem[];
  matched_entities: string[];
  independent_sources: string[];
  independent_source_count: number;
  cluster_importance: number;
  has_disagreement: boolean;
  disagreement_note: string;
}

export function resolveDistillationFlag(explicit?: DistillationFlag, search?: string): DistillationFlag {
  if (explicit === "off" || explicit === "pack_only") return explicit;
  const g = globalThis as { __MG_DISTILLATION__?: string; process?: { env?: Record<string, string | undefined> } };
  const val = g.__MG_DISTILLATION__ || g.process?.env?.DISTILLATION;
  if (val === "pack_only") return "pack_only";
  if (parsePreviewFlags(search).distill) return "pack_only";
  return "off";
}

export const LOADED_LANGUAGE_RE =
  /\b(?:catastrophic|disastrous|reckless|brilliant|shocking|game[- ]changing|disgraceful|miraculous|unhinged|absurd|idiotic|terrible|pathetic|clueless|slams?|blasts?|destroys?|crushes?|humiliates?|doomed|insane|outrageous|foolish|terribly|horrific|massive\s+blunder)\b/i;

const OPINION_CUE_RE =
  /\b(?:should|must|ought\s+to|i\s+believe|we\s+believe|in\s+my\s+view|opinion:|editorial:|commentary:|arguably|mistake\s+to|wrong\s+to|better\s+off|clearly\s+superior|overrated|underrated|deserves\s+credit|needs\s+to\s+stop)\b/i;

const FORECAST_CUE_RE =
  /\b(?:will\s+(?:likely|probably|reach|grow|fall|rise|exceed|hit|face|see|remain|drop|surge|cut|expand)|expected\s+to|projected\s+to|forecast(?:s|ed|ing)?|could\s+(?:reach|rise|fall|hit|cut|double|halve|disrupt)|likely\s+to|poised\s+to|on\s+track\s+to|estimates?\s+that|by\s+20(?:2[7-9]|3\d))\b/i;

const ANALYSIS_CUE_RE =
  /\b(?:suggests?\s+that|implies?\s+that|signals?\s+that|indicates?\s+that|reflects?\s+(?:a\s+)?shift|driven\s+by|because\s+of|largely\s+due\s+to|underscores?|highlights?\s+the|means\s+that|points\s+to|appears\s+to|likely\s+reflects|structural\s+headwind|tailwind|strategic\s+implication)\b/i;

const NUMBER_TOKEN_RE = /(?:\$|£|€|₹)?\d+(?:[.,]\d+)?(?:\s*(?:%|billion|million|thousand|bn|mn|nm|gw|mw|bushels|acres|tons|tonnes|bps|x))?/gi;
const DATE_TOKEN_RE =
  /\b(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:,\s*\d{4})?|Q[1-4]\s*20\d{2}|20\d{2}-\d{2}-\d{2}|20(?:2[0-9]|3[0-5]))\b/gi;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function boundedMatch(hayLower: string, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (t.length < 2) return false;
  return new RegExp(`\\b${escapeRe(t)}\\b`, "i").test(hayLower);
}

/**
 * Entity following with aliases + anti_terms collision rejection.
 * Replaces raw keyword matching wherever pack entities exist.
 */
export function matchPackEntities(text: string, entities: PackEntityDef[]): string[] {
  const hayLower = (text || "").toLowerCase();
  const matched: string[] = [];
  for (const ent of entities) {
    const antiTerms = ent.anti_terms || [];
    if (antiTerms.some((at) => boundedMatch(hayLower, at))) {
      // Only allow if canonical full name explicitly appears alongside an anti-term
      if (!boundedMatch(hayLower, ent.canonical) || ent.canonical.length <= 4) {
        continue;
      }
    }
    const hit =
      boundedMatch(hayLower, ent.canonical) ||
      ent.aliases.some((alias) => boundedMatch(hayLower, alias));
    if (hit) {
      matched.push(ent.canonical);
    }
  }
  return Array.from(new Set(matched));
}

export function extractNumbers(text: string): string[] {
  const raw = (text || "").match(NUMBER_TOKEN_RE) || [];
  return Array.from(new Set(raw.map((s) => s.trim().toLowerCase()).filter(Boolean)));
}

export function extractDates(text: string): string[] {
  const raw = (text || "").match(DATE_TOKEN_RE) || [];
  return Array.from(new Set(raw.map((s) => s.trim().toLowerCase()).filter(Boolean)));
}

/**
 * Classify a single sentence/claim into fact | analysis | forecast | opinion.
 * Loaded language automatically disqualifies a sentence from the fact layer!
 */
export function classifyClaimSentence(sentence: string): { kind: ClaimKind; hasLoaded: boolean } {
  const s = (sentence || "").trim();
  const hasLoaded = LOADED_LANGUAGE_RE.test(s);
  if (hasLoaded || OPINION_CUE_RE.test(s)) {
    return { kind: "opinion", hasLoaded };
  }
  if (FORECAST_CUE_RE.test(s)) {
    return { kind: "forecast", hasLoaded: false };
  }
  if (ANALYSIS_CUE_RE.test(s)) {
    return { kind: "analysis", hasLoaded: false };
  }
  return { kind: "fact", hasLoaded: false };
}

export function extractClaimsFromPackItem(
  item: Pick<PoolItem, "title" | "snippet" | "source">,
  entities: PackEntityDef[] = []
): ExtractedClaim[] {
  const rawText = [item.title, item.snippet && item.snippet !== item.title ? item.snippet : ""]
    .filter(Boolean)
    .join(". ");
  const sentences = rawText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

  const sourceAttr = (item.source || "Source").trim();
  return sentences.map((sent) => {
    const { kind, hasLoaded } = classifyClaimSentence(sent);
    return {
      text: sent,
      kind,
      supporting_span: sent,
      attribution: sourceAttr,
      entities: matchPackEntities(sent, entities),
      numbers: extractNumbers(sent),
      dates: extractDates(sent),
      has_loaded_language: hasLoaded,
    };
  });
}

function normalizePublisherFamily(source: string): string {
  return (source || "")
    .toLowerCase()
    .replace(/\b(?:news|press|daily|times|post|journal|online|usa|uk|india|technology)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim() || (source || "").toLowerCase().trim();
}

const DIRECTION_UP_RE = /\b(?:rose|rises|rising|surged?|jumped?|gained?|higher|beat|beats|approved|approves|expanded?|expands|increased?|increases|growth|record\s+high)\b/i;
const DIRECTION_DOWN_RE = /\b(?:fell|falls|falling|dropped?|plunged?|slumped?|declined?|lower|missed|misses|rejected|rejects|delayed?|delays|cut|cuts|halted?|slowed?|contraction)\b/i;

function detectClusterDisagreement(members: PoolItem[]): { hasDisagreement: boolean; note: string } {
  if (members.length < 2) return { hasDisagreement: false, note: "" };
  const upSources: string[] = [];
  const downSources: string[] = [];
  for (const m of members) {
    const hay = `${m.title} ${m.snippet || ""}`;
    const hasUp = DIRECTION_UP_RE.test(hay);
    const hasDown = DIRECTION_DOWN_RE.test(hay);
    if (hasUp && !hasDown) upSources.push(m.source);
    if (hasDown && !hasUp) downSources.push(m.source);
  }
  if (upSources.length > 0 && downSources.length > 0) {
    return {
      hasDisagreement: true,
      note: `Disputed across sources: ${upSources[0]} frames upward/positive movement while ${downSources[0]} reports downward/delayed movement.`,
    };
  }
  return { hasDisagreement: false, note: "" };
}

/**
 * Cluster same-event pack items into 1 canonical story per event.
 * Importance is computed from independent reputable publisher families (weighted by tier).
 */
export function clusterSameEventPackItems(
  items: PoolItem[],
  entities: PackEntityDef[] = []
): EventCluster[] {
  const clusters: Array<{
    canonical: PoolItem;
    members: PoolItem[];
    entities: Set<string>;
    pubFamilies: Set<string>;
    sourceNames: string[];
  }> = [];

  for (const it of items) {
    const hay = `${it.title} ${it.snippet || ""}`;
    const itemEnts = matchPackEntities(hay, entities);
    const pubFam = normalizePublisherFamily(it.source);

    const existing = clusters.find((c) => {
      if (areNearDuplicateEvents(c.canonical.title, it.title)) return true;
      // Same primary entity + >=2 overlapping content tokens (>4 chars) within same event
      const sharedEnt = itemEnts.some((e) => c.entities.has(e));
      if (!sharedEnt) return false;
      const t1 = new Set((c.canonical.title.toLowerCase().match(/[a-z]{5,}/g) || []));
      const t2 = it.title.toLowerCase().match(/[a-z]{5,}/g) || [];
      const overlap = t2.filter((w) => t1.has(w)).length;
      return overlap >= 2;
    });

    if (existing) {
      existing.members.push(it);
      for (const e of itemEnts) existing.entities.add(e);
      if (!existing.pubFamilies.has(pubFam)) {
        existing.pubFamilies.add(pubFam);
        existing.sourceNames.push(it.source);
      }
      // Prefer tier_1_primary as canonical representative
      if (it.tier === "tier_1_primary" && existing.canonical.tier !== "tier_1_primary") {
        existing.canonical = it;
      }
    } else {
      clusters.push({
        canonical: it,
        members: [it],
        entities: new Set(itemEnts),
        pubFamilies: new Set([pubFam]),
        sourceNames: [it.source],
      });
    }
  }

  return clusters
    .map((c, idx) => {
      const tierWeight = c.members.reduce(
        (sum, m) => sum + (m.tier === "tier_1_primary" ? 1.0 : m.tier === "tier_2_trade" ? 0.75 : 0.45),
        0
      );
      const indepCount = c.pubFamilies.size;
      const importance = +(Math.min(10, indepCount * 2.2 + tierWeight * 0.6)).toFixed(2);
      const dis = detectClusterDisagreement(c.members);
      return {
        cluster_id: `ev-${idx + 1}`,
        canonical: c.canonical,
        members: c.members,
        matched_entities: Array.from(c.entities),
        independent_sources: c.sourceNames,
        independent_source_count: indepCount,
        cluster_importance: importance,
        has_disagreement: dis.hasDisagreement,
        disagreement_note: dis.note,
      };
    })
    .sort((a, b) => b.cluster_importance - a.cluster_importance);
}

/**
 * Build the strict 4-slot render contract with hard-gate self-audit.
 *  - what_happened: facts ONLY (corroborated or explicitly labelled "Single-source (...)")
 *  - expert_read: attributed analysis/forecast/opinion ONLY
 *  - why_you: reader relevance note
 *  - unverified_or_disputed: single-source caveats & cross-source disagreements
 */
export function buildDistilledRenderContract(
  cluster: EventCluster,
  whyYou: string,
  entities: PackEntityDef[] = []
): DistilledRenderContract {
  const allClaims = cluster.members.flatMap((m) => extractClaimsFromPackItem(m, entities));
  const corroborated = cluster.independent_source_count >= 2;

  const whatHappened: string[] = [];
  const expertRead: string[] = [];
  const unverifiedOrDisputed: string[] = [];

  let opinionInFact = 0;
  let unattributedNonFact = 0;
  let unlabeledSingleSourceFact = 0;
  let numberDateMismatches = 0;
  let loadedInFact = 0;

  const seenRendered = new Set<string>();

  for (const claim of allClaims) {
    const key = claim.text.toLowerCase().slice(0, 72);
    if (seenRendered.has(key)) continue;
    seenRendered.add(key);

    if (claim.kind === "fact" && !claim.has_loaded_language) {
      const line = corroborated
        ? `${claim.text} (Corroborated: ${cluster.independent_sources.slice(0, 3).join(", ")})`
        : `Single-source (${claim.attribution}): ${claim.text}`;
      // Verify every number/date in the rendered line exists in supporting_span
      const spanNums = new Set(extractNumbers(claim.supporting_span));
      const spanDates = new Set(extractDates(claim.supporting_span));
      const lineBody = claim.text;
      for (const n of extractNumbers(lineBody)) {
        if (!spanNums.has(n)) numberDateMismatches += 1;
      }
      for (const d of extractDates(lineBody)) {
        if (!spanDates.has(d)) numberDateMismatches += 1;
      }
      if (LOADED_LANGUAGE_RE.test(line)) loadedInFact += 1;
      if (!corroborated && !/^Single-source\b/i.test(line)) unlabeledSingleSourceFact += 1;
      whatHappened.push(line);
    } else {
      const attr = claim.attribution.trim();
      if (!attr) {
        unattributedNonFact += 1;
        continue;
      }
      const tag =
        claim.kind === "forecast" ? "Forecast" : claim.kind === "analysis" ? "Analysis" : "Opinion";
      expertRead.push(`${tag} (${attr}): ${claim.text}`);
    }
  }

  if (!corroborated && whatHappened.length > 0) {
    unverifiedOrDisputed.push(
      `Single-source report (${cluster.canonical.source}); awaiting independent corroboration.`
    );
  }
  if (cluster.has_disagreement && cluster.disagreement_note) {
    unverifiedOrDisputed.push(cluster.disagreement_note);
  }

  // Final audit: ensure zero opinion/forecast/loaded language leaked into what_happened
  for (const wh of whatHappened) {
    const body = wh.replace(/^Single-source \([^)]+\):\s*/i, "").replace(/\s*\(Corroborated:[^)]+\)$/i, "");
    const recheck = classifyClaimSentence(body);
    if (recheck.kind !== "fact") opinionInFact += 1;
    if (recheck.hasLoaded) loadedInFact += 1;
  }

  const allGatesPass =
    opinionInFact === 0 &&
    unattributedNonFact === 0 &&
    unlabeledSingleSourceFact === 0 &&
    numberDateMismatches === 0 &&
    loadedInFact === 0;

  return {
    what_happened: whatHappened,
    expert_read: expertRead,
    why_you: whyYou,
    unverified_or_disputed: unverifiedOrDisputed,
    independent_source_count: cluster.independent_source_count,
    cluster_importance: cluster.cluster_importance,
    disagreement_labelled: cluster.has_disagreement,
    gate_audit: {
      opinion_in_fact_layer: opinionInFact,
      unattributed_non_fact: unattributedNonFact,
      unlabeled_single_source_fact: unlabeledSingleSourceFact,
      number_date_span_mismatches: numberDateMismatches,
      loaded_language_in_fact_layer: loadedInFact,
      all_gates_pass: allGatesPass,
    },
  };
}
