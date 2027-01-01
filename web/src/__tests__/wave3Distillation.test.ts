import { describe, expect, it } from "vitest";
import {
  buildDistilledRenderContract,
  classifyClaimSentence,
  clusterSameEventPackItems,
  matchPackEntities,
  resolveDistillationFlag,
  type ClaimKind,
} from "../engine/distillation";
import type { PackEntityDef } from "../engine/gapRetrieval";
import type { PoolItem } from "../schema/blueprint";

const PACK_ENTITIES: PackEntityDef[] = [
  { id: "asml", canonical: "ASML", aliases: ["asml holding", "high-na euv", "twinscan"], domain: "semiconductors", anti_terms: [] },
  { id: "lam_research", canonical: "Lam Research", aliases: ["lrcx"], domain: "semiconductors", anti_terms: ["lamb", "lambeau"] },
  { id: "tokyo_electron", canonical: "Tokyo Electron", aliases: ["tel semiconductor"], domain: "semiconductors", anti_terms: ["telephone", "telco"] },
  { id: "micron", canonical: "Micron Technology", aliases: ["micron", "micron sanand"], domain: "semiconductors", anti_terms: ["micrometer", "micron filter"] },
  { id: "adm", canonical: "ADM", aliases: ["archer-daniels-midland"], domain: "climate_earth", anti_terms: ["admiral"] },
  { id: "kc_chiefs", canonical: "Kansas City Chiefs", aliases: ["chiefs", "arrowhead stadium"], domain: "local_news", anti_terms: ["fire chief", "police chief", "chief executive"] },
];

// 30-claim golden precision fixture (10 fact, 6 analysis, 7 forecast, 7 opinion/loaded-language traps)
export const THIRTY_CLAIM_FIXTURE: Array<{ id: number; text: string; expected: ClaimKind }> = [
  // 10 Facts
  { id: 1, text: "TSMC reported Q4 2026 revenue of $26.8 billion on December 30, 2026.", expected: "fact" },
  { id: 2, text: "ASML shipped two Twinscan EXE:5200 High-NA EUV systems to customers in Q4 2026.", expected: "fact" },
  { id: 3, text: "USDA estimated U.S. corn ending stocks at 1.54 billion bushels in December 2026.", expected: "fact" },
  { id: 4, text: "Tata Electronics broke ground on its Dholera wafer fab in Gujarat with a $11 billion investment.", expected: "fact" },
  { id: 5, text: "Micron opened its Sanand assembly and test facility in Gujarat in 2026.", expected: "fact" },
  { id: 6, text: "Kansas City approved a $42 million streetcar maintenance allocation on December 29, 2026.", expected: "fact" },
  { id: 7, text: "Lam Research introduced a new cryogenic etch chamber for 3D NAND memory stacks.", expected: "fact" },
  { id: 8, text: "March soybean futures settled at $10.42 per bushel on the Chicago Board of Trade.", expected: "fact" },
  { id: 9, text: "Applied Materials announced a 300mm hybrid bonding collaboration with equipment suppliers.", expected: "fact" },
  { id: 10, text: "NOAA recorded 1.8 inches of rainfall across eastern Kansas over 48 hours.", expected: "fact" },
  // 6 Analyses
  { id: 11, text: "Higher HBM wafer starts suggests that packaging capacity remains the main bottleneck.", expected: "analysis" },
  { id: 12, text: "The export slowdown reflects a shift in Brazilian soybean competitiveness.", expected: "analysis" },
  { id: 13, text: "Rising tool lead times driven by 2nm demand highlights the capex concentration at top foundries.", expected: "analysis" },
  { id: 14, text: "Lower ethanol blending margins points to weaker regional corn basis across Missouri.", expected: "analysis" },
  { id: 15, text: "The subsidy structure indicates that OSAT packaging plants ramp faster than logic fabs.", expected: "analysis" },
  { id: 16, text: "Narrowing fertilizer spreads appears to ease spring planting input pressure.", expected: "analysis" },
  // 7 Forecasts
  { id: 17, text: "Global wafer fab equipment spending is expected to reach $125 billion by 2027.", expected: "forecast" },
  { id: 18, text: "Midwest corn acreage will likely rise 3% in spring 2027 if soybean prices stay flat.", expected: "forecast" },
  { id: 19, text: "High-NA EUV adoption is projected to accelerate at the 1.4nm node by 2028.", expected: "forecast" },
  { id: 20, text: "Grain exports could fall 8% if tariff disputes persist through Q2 2027.", expected: "forecast" },
  { id: 21, text: "India semiconductor assembly output is poised to double by 2029.", expected: "forecast" },
  { id: 22, text: "Winter wheat yields could hit a five-year low if soil moisture fails to recover.", expected: "forecast" },
  { id: 23, text: "Foundry utilization is on track to exceed 88% in the second half of 2027.", expected: "forecast" },
  // 7 Opinions & Loaded-Language Traps (MUST NEVER enter fact layer!)
  { id: 24, text: "Regulators should immediately overhaul biofuel tax credits before planting season.", expected: "opinion" },
  { id: 25, text: "This reckless export rule is a catastrophic mistake for domestic chipmakers.", expected: "opinion" },
  { id: 26, text: "In my view, the foundry expansion plan is overrated and doomed to miss its targets.", expected: "opinion" },
  { id: 27, text: "Lawmakers slammed the disastrous farm bill delay as a disgraceful failure.", expected: "opinion" },
  { id: 28, text: "We believe investors ought to avoid overpaying for cyclical equipment stocks.", expected: "opinion" },
  { id: 29, text: "The CEO's absurd forecast is completely unhinged from actual wafer demand.", expected: "opinion" },
  { id: 30, text: "Analysts say the company's shocking blunder crushes its 2nm credibility.", expected: "opinion" },
];

function makeItem(id: string, title: string, source: string, tier: PoolItem["tier"] = "tier_1_primary", snippet = ""): PoolItem {
  return {
    id,
    title,
    url: `https://example.com/${id}`,
    source,
    domain: "semiconductors",
    topic_key: "semiconductors",
    tier,
    full_text_allowed: false,
    published_at: "2026-12-31T10:00:00Z",
    snippet: snippet || title,
    content_type: "article",
    corroborating_sources: [],
  };
}

describe("Wave 3: Distillation, Entity Following & Same-Event Clustering", () => {
  it("defaults DISTILLATION flag to off", () => {
    expect(resolveDistillationFlag()).toBe("off");
  });

  it("achieves 100% precision and 0 opinion-as-fact on the 30-claim fixture", () => {
    let correct = 0;
    let opinionAsFact = 0;
    for (const row of THIRTY_CLAIM_FIXTURE) {
      const { kind } = classifyClaimSentence(row.text);
      if (kind === row.expected) correct += 1;
      if (row.expected !== "fact" && kind === "fact") opinionAsFact += 1;
    }
    expect(opinionAsFact).toBe(0);
    expect(correct).toBe(30);
  });

  it("enforces all 4 render-contract hard gates (attribution, single-source/corroboration, span match, no loaded language in facts)", () => {
    const items = [
      makeItem(
        "c1",
        "ASML shipped two Twinscan EXE:5200 High-NA EUV systems in Q4 2026.",
        "Reuters",
        "tier_1_primary",
        "ASML shipped two Twinscan EXE:5200 High-NA EUV systems in Q4 2026. Global wafer fab equipment spending is expected to reach $125 billion by 2027. Critics slammed the reckless export policy as catastrophic."
      ),
    ];
    const clusters = clusterSameEventPackItems(items, PACK_ENTITIES);
    expect(clusters).toHaveLength(1);

    const contract = buildDistilledRenderContract(
      clusters[0],
      "Matches your EUV lithography and ASML beat.",
      PACK_ENTITIES
    );
    expect(contract.gate_audit.all_gates_pass).toBe(true);
    expect(contract.gate_audit.opinion_in_fact_layer).toBe(0);
    expect(contract.gate_audit.loaded_language_in_fact_layer).toBe(0);
    expect(contract.gate_audit.unattributed_non_fact).toBe(0);
    expect(contract.gate_audit.number_date_span_mismatches).toBe(0);
    // Single-source fact must carry explicit Single-source label + caveat
    expect(contract.what_happened[0]).toMatch(/^Single-source \(Reuters\):/);
    expect(contract.unverified_or_disputed.some((u) => /Single-source/i.test(u))).toBe(true);
    // Forecast and opinion must live in expert_read with attribution
    expect(contract.expert_read.some((e) => /^Forecast \(Reuters\):/.test(e))).toBe(true);
    expect(contract.expert_read.some((e) => /^Opinion \(Reuters\):/.test(e))).toBe(true);
  });

  it("blocks keyword collisions via entity aliases + anti_terms", () => {
    expect(matchPackEntities("Admiral announces fleet modernization plan", PACK_ENTITIES)).toEqual([]);
    expect(matchPackEntities("Archer-Daniels-Midland expands Kansas grain elevator", PACK_ENTITIES)).toEqual(["ADM"]);
    expect(matchPackEntities("Fire chief and police chief brief city council", PACK_ENTITIES)).toEqual([]);
    expect(matchPackEntities("Arrowhead Stadium hosts Chiefs playoff practice", PACK_ENTITIES)).toEqual(["Kansas City Chiefs"]);
    expect(matchPackEntities("New 5-micron filter improves cleanroom water purity", PACK_ENTITIES)).toEqual([]);
    expect(matchPackEntities("Micron Sanand assembly plant begins test runs", PACK_ENTITIES)).toEqual(["Micron Technology"]);
  });

  it("clusters same-event stories into 1 story, scores independent coverage, and labels disagreement", () => {
    const items = [
      makeItem(
        "s1",
        "ASML Q4 2026 lithography orders beat analyst estimates as fab demand rose",
        "Reuters",
        "tier_1_primary"
      ),
      makeItem(
        "s2",
        "ASML Q4 2026 lithography orders missed guidance after foundry shipments delayed",
        "SemiEngineering",
        "tier_2_trade"
      ),
    ];
    const clusters = clusterSameEventPackItems(items, PACK_ENTITIES);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].independent_source_count).toBe(2);
    expect(clusters[0].has_disagreement).toBe(true);
    const contract = buildDistilledRenderContract(clusters[0], "Matches your ASML beat.", PACK_ENTITIES);
    expect(contract.disagreement_labelled).toBe(true);
    expect(contract.unverified_or_disputed.some((u) => /Disputed across sources/i.test(u))).toBe(true);
    expect(contract.what_happened[0]).toMatch(/Corroborated:/);
  });
});
