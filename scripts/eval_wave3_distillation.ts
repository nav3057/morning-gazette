/**
 * Wave 3 Offline Evaluator: 30-claim fixture precision + Wave 3 vs Wave 2 duplicate & keyword-collision rates.
 * Writes aggregate report to logs/ranker/eval_wave3_report.json.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  buildDistilledRenderContract,
  classifyClaimSentence,
  clusterSameEventPackItems,
  matchPackEntities,
  type ClaimKind,
} from "../web/src/engine/distillation";
import type { DomainPackRegistry } from "../web/src/engine/gapRetrieval";
import type { PoolItem } from "../web/src/schema/blueprint";

const THIRTY_CLAIM_FIXTURE: Array<{ id: number; text: string; expected: ClaimKind }> = [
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
  { id: 11, text: "Higher HBM wafer starts suggests that packaging capacity remains the main bottleneck.", expected: "analysis" },
  { id: 12, text: "The export slowdown reflects a shift in Brazilian soybean competitiveness.", expected: "analysis" },
  { id: 13, text: "Rising tool lead times driven by 2nm demand highlights the capex concentration at top foundries.", expected: "analysis" },
  { id: 14, text: "Lower ethanol blending margins points to weaker regional corn basis across Missouri.", expected: "analysis" },
  { id: 15, text: "The subsidy structure indicates that OSAT packaging plants ramp faster than logic fabs.", expected: "analysis" },
  { id: 16, text: "Narrowing fertilizer spreads appears to ease spring planting input pressure.", expected: "analysis" },
  { id: 17, text: "Global wafer fab equipment spending is expected to reach $125 billion by 2027.", expected: "forecast" },
  { id: 18, text: "Midwest corn acreage will likely rise 3% in spring 2027 if soybean prices stay flat.", expected: "forecast" },
  { id: 19, text: "High-NA EUV adoption is projected to accelerate at the 1.4nm node by 2028.", expected: "forecast" },
  { id: 20, text: "Grain exports could fall 8% if tariff disputes persist through Q2 2027.", expected: "forecast" },
  { id: 21, text: "India semiconductor assembly output is poised to double by 2029.", expected: "forecast" },
  { id: 22, text: "Winter wheat yields could hit a five-year low if soil moisture fails to recover.", expected: "forecast" },
  { id: 23, text: "Foundry utilization is on track to exceed 88% in the second half of 2027.", expected: "forecast" },
  { id: 24, text: "Regulators should immediately overhaul biofuel tax credits before planting season.", expected: "opinion" },
  { id: 25, text: "This reckless export rule is a catastrophic mistake for domestic chipmakers.", expected: "opinion" },
  { id: 26, text: "In my view, the foundry expansion plan is overrated and doomed to miss its targets.", expected: "opinion" },
  { id: 27, text: "Lawmakers slammed the disastrous farm bill delay as a disgraceful failure.", expected: "opinion" },
  { id: 28, text: "We believe investors ought to avoid overpaying for cyclical equipment stocks.", expected: "opinion" },
  { id: 29, text: "The CEO's absurd forecast is completely unhinged from actual wafer demand.", expected: "opinion" },
  { id: 30, text: "Analysts say the company's shocking blunder crushes its 2nm credibility.", expected: "opinion" },
];

const COLLISION_PROBES: Array<{ text: string; raw_keyword_hit: string; entity_expected: boolean }> = [
  { text: "Admiral unveils naval logistics plan for Pacific fleet", raw_keyword_hit: "adm", entity_expected: false },
  { text: "Fire chief and police chief warn of winter highway ice", raw_keyword_hit: "chief", entity_expected: false },
  { text: "New 2-micron filter removes sediment from well water", raw_keyword_hit: "micron", entity_expected: false },
  { text: "Telco carrier expands rural telephone fiber network", raw_keyword_hit: "tel", entity_expected: false },
  { text: "Lambeau Field prepares for cold-weather game", raw_keyword_hit: "lam", entity_expected: false },
  { text: "Military intelligence report cites regional border tension", raw_keyword_hit: "intel", entity_expected: false },
  { text: "Samsung TV deal slashes holiday retail prices", raw_keyword_hit: "samsung", entity_expected: false },
  { text: "ASML Twinscan High-NA EUV tool enters production", raw_keyword_hit: "asml", entity_expected: true },
  { text: "Archer-Daniels-Midland reports grain export volumes", raw_keyword_hit: "adm", entity_expected: true },
  { text: "Arrowhead Stadium hosts Chiefs divisional game", raw_keyword_hit: "chiefs", entity_expected: true },
];

async function main() {
  const root = path.resolve(process.cwd(), "..");
  const p1 = JSON.parse(fs.readFileSync(path.join(root, "registries/packs/p1_semiconductor_india.json"), "utf-8")) as DomainPackRegistry;
  const p2 = JSON.parse(fs.readFileSync(path.join(root, "registries/packs/p2_agriculture_kc.json"), "utf-8")) as DomainPackRegistry;
  const allEntities = [...p1.entities, ...p2.entities];

  // 1. 30-claim fixture precision & zero opinion-as-fact
  let claimCorrect = 0;
  let opinionAsFact = 0;
  for (const row of THIRTY_CLAIM_FIXTURE) {
    const { kind } = classifyClaimSentence(row.text);
    if (kind === row.expected) claimCorrect += 1;
    if (row.expected !== "fact" && kind === "fact") opinionAsFact += 1;
  }

  // 2. Duplicate reduction on frozen pack_pool_wave2.json.gz
  const packSnap = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(root, "logs/ranker/snapshots/pack_pool_wave2.json.gz"))).toString("utf-8")
  ) as { items: PoolItem[] };
  const rawItems = packSnap.items;
  const clusters = clusterSameEventPackItems(rawItems, allEntities);
  const duplicatesCollapsed = rawItems.length - clusters.length;
  const dupReductionPct = +((duplicatesCollapsed / Math.max(1, rawItems.length)) * 100).toFixed(1);

  // Audit all distilled render contracts on clustered pack items
  let contractGateFailures = 0;
  let disagreementsLabelled = 0;
  for (const cl of clusters) {
    const rc = buildDistilledRenderContract(cl, "Matches your tracked pack beat.", allEntities);
    if (!rc.gate_audit.all_gates_pass) contractGateFailures += 1;
    if (rc.disagreement_labelled) disagreementsLabelled += 1;
  }

  // 3. Keyword collision rate: Wave 2 naive substring/keyword vs Wave 3 entity-alias + anti_terms
  const negProbes = COLLISION_PROBES.filter((p) => !p.entity_expected);
  const posProbes = COLLISION_PROBES.filter((p) => p.entity_expected);
  const wave2FalseCollisions = negProbes.filter((p) => p.text.toLowerCase().includes(p.raw_keyword_hit)).length;
  const wave3FalseCollisions = negProbes.filter((p) => matchPackEntities(p.text, allEntities).length > 0).length;
  const wave3PosRecall = posProbes.filter((p) => matchPackEntities(p.text, allEntities).length > 0).length;

  const report = {
    timestamp_iso: new Date().toISOString(),
    flag_default: "off",
    thirty_claim_fixture: {
      total: THIRTY_CLAIM_FIXTURE.length,
      correct: claimCorrect,
      precision_pct: +((claimCorrect / THIRTY_CLAIM_FIXTURE.length) * 100).toFixed(1),
      opinion_as_fact_count: opinionAsFact,
    },
    clustering_on_pack_snapshot: {
      raw_pack_items: rawItems.length,
      canonical_clusters: clusters.length,
      duplicates_collapsed: duplicatesCollapsed,
      duplicate_reduction_pct: dupReductionPct,
      disagreements_labelled: disagreementsLabelled,
      render_contract_gate_failures: contractGateFailures,
    },
    collision_probes: {
      negative_probes: negProbes.length,
      wave2_keyword_collisions: wave2FalseCollisions,
      wave3_entity_collisions: wave3FalseCollisions,
      positive_entity_recall: `${wave3PosRecall}/${posProbes.length}`,
    },
    gate3_pass:
      opinionAsFact === 0 &&
      contractGateFailures === 0 &&
      duplicatesCollapsed > 0 &&
      wave3FalseCollisions < wave2FalseCollisions,
  };

  fs.writeFileSync(path.join(root, "logs/ranker/eval_wave3_report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
