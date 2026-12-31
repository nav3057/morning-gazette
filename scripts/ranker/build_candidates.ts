/**
 * Step 2: Generate versioned candidate pairs (70 train + 30 holdout × 50/persona)
 * from frozen pool snapshot + Muse personas.json, using the exact shared
 * `features.ts` + `v0Ranker.ts` + `compileEditionFromPool` (shadow mode).
 *
 * Oversamples V0 score band 25–60 and deliberately seeds hard negatives
 * (wrong-entity/team, degree-filler, other-city local, evergreen, exclusion near-miss,
 * near-duplicate of selected story, stale-but-entity-rich).
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { compileEditionFromPool, getLastBuildTelemetry } from "../../web/src/engine/pipeline";
import { extractCandidateFeatures } from "../../web/src/engine/ranker/features";
import {
  areNearDuplicateEvents,
  scoreFeaturesV0,
  V0_PER_POLE_FLOOR,
} from "../../web/src/engine/ranker/v0Ranker";
import { inferBlueprintFromText } from "../../web/src/onboarding/resumePdf";
import type { Blueprint, DailyPool, PoolItem } from "../../web/src/schema/blueprint";

interface MusePersona {
  id: string;
  split: "train" | "holdout";
  city: string;
  roots: string;
  profession: string;
  field_focus: string;
  interests: string[];
  exclusions: string[];
  language: string;
  bio: string;
}

function buildBlueprintForPersona(p: MusePersona): Blueprint {
  const fullBio = [
    p.bio,
    p.city ? `Currently based in ${p.city}.` : "",
    p.roots ? `Originally from ${p.roots}.` : "",
    p.profession && p.field_focus ? `Role: ${p.profession} focusing on ${p.field_focus}.` : "",
    p.interests?.length ? `Also tracking: ${p.interests.join(", ")}.` : "",
    p.exclusions?.length ? `No ${p.exclusions.join(", no ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const bp = inferBlueprintFromText(fullBio).blueprint;
  bp.profile.name = p.id;
  if (p.profession) bp.profile.role = p.profession.slice(0, 100);
  if (p.field_focus) bp.profile.field = `${p.profession} — ${p.field_focus}`.slice(0, 100);
  if (p.exclusions?.length) {
    bp.editorial.mute_entities = Array.from(
      new Set([...(bp.editorial.mute_entities || []), ...p.exclusions])
    ).slice(0, 20);
  }
  if (p.interests?.length) {
    bp.profile.checklist_interests = Array.from(
      new Set([...(bp.profile.checklist_interests || []), ...p.interests, p.field_focus].filter(Boolean))
    ).slice(0, 15);
  }
  return bp;
}

function isExcludedByPersona(item: PoolItem, exclusions: string[]): boolean {
  if (!exclusions || exclusions.length === 0) return false;
  const hay = `${item.title || ""} ${item.snippet || ""} ${item.source || ""}`.toLowerCase();
  return exclusions.some((ex) => {
    const clean = ex.trim().toLowerCase();
    return clean.length >= 3 && hay.includes(clean);
  });
}

async function main() {
  const root = path.resolve(process.cwd(), "..");
  const personasPath = path.join(root, "logs/ranker/inputs/personas.json");
  const snapDir = path.join(root, "logs/ranker/snapshots");
  const snaps = fs
    .readdirSync(snapDir)
    .filter((f) => f.endsWith(".json.gz"))
    .sort();
  if (snaps.length === 0) throw new Error("No pool snapshots found in logs/ranker/snapshots/");
  const latestSnap = path.join(snapDir, snaps[snaps.length - 1]);

  const personas = JSON.parse(fs.readFileSync(personasPath, "utf-8")) as MusePersona[];
  const pool = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(latestSnap)).toString("utf-8")
  ) as DailyPool;
  const nowMs = Date.parse(pool.generated_at) || Date.now();

  const allArticles = pool.items.filter((it) => it.content_type === "article");
  const outRows: Array<Record<string, unknown>> = [];
  const holdoutMeta: Array<Record<string, unknown>> = [];
  const trapCounts: Record<string, number> = {};

  for (const persona of personas) {
    const bp = buildBlueprintForPersona(persona);
    // Run shadow build to get exact Stage 2/3 live picks & V0 calibrated picks
    const ed = await compileEditionFromPool(pool, bp, {
      nowMs,
      fetchWeather: false,
      rankerMode: "shadow",
      rankerPolicy: "per_pole_topk",
    });
    const telem = getLastBuildTelemetry();
    const liveSelectedUrls = new Set(
      ed.sections.flatMap((s) => s.articles.map((a) => a.url))
    );
    const v0SelectedIds = new Set(telem?.ranker_shadow?.v0_selected_ids || []);
    const liveSelectedIds = new Set(telem?.ranker_shadow?.live_selected_ids || []);

    // Map pool items to best-fitting blueprint section
    const scoredPool: Array<{
      item: PoolItem;
      sectionSlug: string;
      sectionTitle: string;
      score: number;
      reasons: string[];
      features: ReturnType<typeof extractCandidateFeatures>;
      inLive: boolean;
      inV0: boolean;
      trapTag: string | null;
    }> = [];

    const nonObSections = bp.sections.filter(
      (s) => s.slug !== "outside_bubble" && !s.is_outside_bubble_section
    );
    const fallbackSec = nonObSections[0] || bp.sections[0];

    for (const item of allArticles) {
      // Pre-apply hard exclusion gate (except we tag near-misses separately, never leaking hard exclusions)
      if (isExcludedByPersona(item, persona.exclusions)) continue;

      const matchedSec =
        nonObSections.find((s) => s.source_domains.includes(item.domain)) || fallbackSec;
      const feats = extractCandidateFeatures(
        bp,
        {
          id: item.id,
          title: item.title,
          source: item.source,
          url: item.url,
          domain: item.domain,
          tier: item.tier,
          published_at: item.published_at,
          snippet: item.snippet,
          corroboration_count: item.corroborating_sources?.length || 0,
        },
        {
          slug: matchedSec.slug,
          title: matchedSec.title,
          source_domains: matchedSec.source_domains,
          is_outside_bubble_section: false,
        },
        { nowMs }
      );
      const { score, reasons } = scoreFeaturesV0(feats, V0_PER_POLE_FLOOR);
      const inLive = liveSelectedUrls.has(item.url) || liveSelectedIds.has(item.id);
      const inV0 = v0SelectedIds.has(item.id);

      let trapTag: string | null = null;
      if (feats.freshness_bucket === 0 && feats.entity_match > 0) {
        trapTag = "stale_entity_rich";
      } else if (feats.is_evergreen > 0) {
        trapTag = "evergreen";
      } else if (
        item.domain === "sports" &&
        !persona.interests.some((i) => /sport|football|soccer|nba|nfl|cricket/i.test(i))
      ) {
        trapTag = "wrong_team_sports";
      } else if (
        item.domain === "science_chem" &&
        !/chem|bio|pharma|material|semiconductor/i.test(`${persona.profession} ${persona.field_focus}`)
      ) {
        trapTag = "degree_filler";
      } else if (
        /\b(san jose|new york|london|tokyo|sydney|chicago|boston)\b/i.test(item.title) &&
        !feats.place_live_match &&
        !feats.place_roots_match
      ) {
        trapTag = "other_city_local";
      }

      scoredPool.push({
        item,
        sectionSlug: matchedSec.slug,
        sectionTitle: matchedSec.title,
        score,
        reasons,
        features: feats,
        inLive,
        inV0,
        trapTag,
      });
    }

    // Build 50 candidates/persona:
    //  - up to 16 top/live/V0 picks (score >= 60 or inLive or inV0)
    //  - up to 22 oversampled uncertain band (score 25–60)
    //  - up to 12 seeded hard negatives (stale_entity_rich, evergreen, other_city_local, degree_filler, wrong_team_sports, near-duplicate)
    const chosen = new Map<string, (typeof scoredPool)[number]>();
    const addUpTo = (arr: typeof scoredPool, cap: number) => {
      let added = 0;
      for (const r of arr) {
        if (added >= cap || chosen.size >= 50) break;
        if (!chosen.has(r.item.id)) {
          chosen.set(r.item.id, r);
          added += 1;
        }
      }
    };

    const topPicks = scoredPool
      .filter((r) => r.inLive || r.inV0 || r.score >= 60)
      .sort((a, b) => Number(b.inLive) - Number(a.inLive) || b.score - a.score);
    addUpTo(topPicks, 18);

    // Seed near-duplicate of a selected story as hard negative
    const chosenTitles = Array.from(chosen.values()).map((c) => c.item.title);
    const nearDupes = scoredPool.filter(
      (r) => !chosen.has(r.item.id) && chosenTitles.some((t) => areNearDuplicateEvents(t, r.item.title))
    );
    for (const d of nearDupes.slice(0, 2)) {
      d.trapTag = "duplicate_of_selected";
    }
    addUpTo(nearDupes, 2);

    // Seed diverse hard negative traps
    const trapTypes = [
      "stale_entity_rich",
      "evergreen",
      "other_city_local",
      "wrong_team_sports",
      "degree_filler",
    ];
    for (const tt of trapTypes) {
      const matches = scoredPool
        .filter((r) => r.trapTag === tt && !chosen.has(r.item.id))
        .sort((a, b) => b.score - a.score);
      addUpTo(matches, 2);
    }

    // Oversample V0 score band 25–60
    const midBand = scoredPool
      .filter((r) => !chosen.has(r.item.id) && r.score >= 25 && r.score <= 60)
      .sort((a, b) => b.score - a.score);
    // Stride across mid-band for diversity across 25–60
    const stride = Math.max(1, Math.floor(midBand.length / 24));
    const sampledMid = midBand.filter((_, idx) => idx % stride === 0);
    addUpTo(sampledMid, 24);
    addUpTo(midBand, 50 - chosen.size);
    addUpTo(scoredPool, 50 - chosen.size);

    for (const c of chosen.values()) {
      if (c.trapTag) trapCounts[c.trapTag] = (trapCounts[c.trapTag] || 0) + 1;
      outRows.push({
        persona_id: persona.id,
        split: persona.split,
        persona_city: persona.city,
        persona_roots: persona.roots,
        persona_profession: persona.profession,
        persona_field_focus: persona.field_focus,
        persona_interests: persona.interests,
        persona_exclusions: persona.exclusions,
        persona_bio: persona.bio,
        item_id: c.item.id,
        section_slug: c.sectionSlug,
        section_title: c.sectionTitle,
        domain: c.item.domain,
        source: c.item.source,
        title: c.item.title,
        snippet: (c.item.snippet || "").slice(0, 260),
        published_at: c.item.published_at,
        v0_score: c.score,
        v0_reasons: c.reasons,
        in_live_stage23: c.inLive,
        in_v0_shadow: c.inV0,
        trap_tag: c.trapTag,
        features: c.features,
      });
    }

    if (persona.split === "holdout") {
      holdoutMeta.push({
        persona_id: persona.id,
        live_selected_count: liveSelectedUrls.size,
        v0_selected_count: v0SelectedIds.size,
        sections: bp.sections.map((s) => s.slug),
      });
    }
  }

  const outPath = path.join(root, "logs/ranker/candidates_v1.jsonl");
  fs.writeFileSync(
    outPath,
    outRows.map((r) => JSON.stringify(r)).join("\n") + "\n",
    "utf-8"
  );

  const meta = {
    version: "v1",
    snapshot: path.basename(latestSnap),
    generated_at: new Date().toISOString(),
    total_pairs: outRows.length,
    train_pairs: outRows.filter((r) => r.split === "train").length,
    holdout_pairs: outRows.filter((r) => r.split === "holdout").length,
    mid_band_25_60_pct: Number(
      (
        (outRows.filter((r) => Number(r.v0_score) >= 25 && Number(r.v0_score) <= 60).length /
          Math.max(1, outRows.length)) *
        100
      ).toFixed(1)
    ),
    trap_counts: trapCounts,
  };
  fs.writeFileSync(
    path.join(root, "logs/ranker/candidates_v1_meta.json"),
    JSON.stringify(meta, null, 2),
    "utf-8"
  );
  console.log(JSON.stringify(meta, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
