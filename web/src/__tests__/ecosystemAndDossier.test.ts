import { describe, expect, it } from "vitest";
import {
  validateBlueprint,
  type DailyPool,
  type TasteProfile,
} from "../schema/blueprint";
import { inferBlueprintFromText, inferEducationLevel } from "../onboarding/resumePdf";
import {
  fuseBlueprintsCumulatively,
  fuseHistoryIntoBlueprint,
} from "../onboarding/dossierFusion";
import { analyzeHistoryItems } from "../onboarding/historyImport";
import { compileEditionFromPool } from "../engine/pipeline";
import { generateStoryDeepDive } from "../engine/deepDive";
import {
  computeEffectiveTasteWeights,
  getAutoLearningSummary,
} from "../editor/tasteProfile";
import {
  decodeBlueprintFromHash,
  encodeBlueprintPresetUrl,
} from "../personalize/sharePreset";

describe("Education inference, Roots geography & Lam Research Ecosystem Lenses", () => {
  it("infers PhD depth, India roots from IIT Bombay, Bay Area work hub, and Lam Research supply-chain lens", () => {
    const resumeText = `
      Alex Patel
      Staff Process Engineer at Lam Research, Fremont CA
      Ph.D. in Chemical Engineering, Stanford University
      B.Tech in Chemical Engineering, IIT Bombay
      High School, Sangli
      Focus: atomic layer etch, plasma deposition, semiconductor wafer fab equipment.
    `;

    const edu = inferEducationLevel(resumeText);
    expect(edu.educationLevel).toBe("phd");
    expect(edu.researchDepth).toBeGreaterThanOrEqual(80);

    const { blueprint } = inferBlueprintFromText(resumeText);
    const check = validateBlueprint(blueprint);
    expect(check.valid).toBe(true);

    expect(blueprint.profile.education_level).toBe("phd");
    expect(blueprint.profile.research_depth).toBeGreaterThanOrEqual(80);
    expect(blueprint.profile.roots_country).toBe("India");
    expect(blueprint.profile.alma_mater).toContain("IIT Bombay");
    expect(blueprint.profile.alma_mater).toContain("Stanford University");
    expect(blueprint.profile.past_institutions).toContain("Lam Research");

    // Cities should include Bay Area work hub AND India roots
    const cityNames = blueprint.profile.cities.map((c) => c.name);
    expect(cityNames.some((n) => n.includes("San Jose"))).toBe(true);
    expect(cityNames.some((n) => n.includes(", IN"))).toBe(true);

    // Lam Research ecosystem lens should be auto-created with PhD research aspect enabled
    const lenses = blueprint.editorial.ecosystem_lenses || [];
    expect(lenses.length).toBeGreaterThanOrEqual(1);
    const lamLens = lenses.find((l) => l.anchor === "Lam Research");
    expect(lamLens).toBeDefined();
    expect(lamLens!.aspects.some((a) => a.id === "supply_chain" && a.enabled)).toBe(true);
    expect(lamLens!.aspects.some((a) => a.id === "cutting_edge_research" && a.enabled)).toBe(true);
    expect(lamLens!.aspects.some((a) => a.id === "geopolitics_policy" && a.enabled)).toBe(true);
  });

  it("cumulatively fuses Resume + History without overwriting Resume institutions, PhD, or roots", () => {
    const { blueprint: resumeBp } = inferBlueprintFromText(
      "PhD researcher at Lam Research, IIT Bombay alumnus working on wafer etch and semiconductors."
    );
    const historyAnalysis = analyzeHistoryItems(
      [
        { title: "CRISPR gene editing clinical trial readout - STAT News", url: "https://www.statnews.com/crispr" },
        { title: "bioRxiv protein design breakthrough", url: "https://www.biorxiv.org/content/10.1101/test" },
        { title: "Nuclear SMR grid deployment accelerates", url: "https://www.canarymedia.com/nuclear-smr" },
        { title: "MIT News quantum battery study", url: "https://news.mit.edu/quantum-battery" },
      ],
      "bookmarks_html"
    );

    const fused = fuseHistoryIntoBlueprint(resumeBp, historyAnalysis, {
      domains: historyAnalysis.topDomains.slice(0, 3).map((d) => d.domain),
      entities: historyAnalysis.boostEntities,
      almaMater: historyAnalysis.almaMater,
      pastInstitutions: historyAnalysis.pastInstitutions,
      includeLocal: false,
    });

    expect(validateBlueprint(fused).valid).toBe(true);
    // Resume identity preserved!
    expect(fused.profile.education_level).toBe("phd");
    expect(fused.profile.roots_country).toBe("India");
    expect(fused.profile.past_institutions).toContain("Lam Research");
    expect(fused.profile.alma_mater).toContain("IIT Bombay");
    // History interest merged alongside!
    const domains = fused.sections.flatMap((s) => s.source_domains);
    expect(domains).toContain("semiconductors");
    expect(domains.some((d) => d === "biotech_medicine" || d === "climate_energy")).toBe(true);

    // Also test direct cumulative fusion of Resume + Bio
    const { blueprint: bioBp } = inferBlueprintFromText("I also follow cricket and urban transit.");
    const fused2 = fuseBlueprintsCumulatively(fused, bioBp, { preferIncomingIdentity: false });
    expect(validateBlueprint(fused2).valid).toBe(true);
    expect(fused2.profile.past_institutions).toContain("Lam Research");
    expect(fused2.profile.education_level).toBe("phd");
  });

  it("roundtrips new Blueprint fields cleanly through #preset= share links", () => {
    const { blueprint } = inferBlueprintFromText(
      "PhD at Lam Research, IIT Bombay alum in San Jose focusing on wafer etch."
    );
    const url = encodeBlueprintPresetUrl(
      blueprint,
      { anonymizeName: false, includeCities: true, includeWatchlist: true },
      "https://example.test/"
    );
    const hash = url.slice(url.indexOf("#"));
    const decoded = decodeBlueprintFromHash(hash);
    expect(decoded.error).toBeNull();
    expect(decoded.blueprint?.profile.education_level).toBe("phd");
    expect(decoded.blueprint?.profile.research_depth).toBeGreaterThanOrEqual(80);
    expect(decoded.blueprint?.editorial.ecosystem_lenses?.length).toBeGreaterThanOrEqual(1);
  });
});

describe("Richer Multi-Angle Synthesis, PhD Paper Boost, Deep Dive & Auto-RL", () => {
  it("synthesizes multi-outlet headlines into a rich brief, boosts PhD papers, and produces on-demand Deep Dive", async () => {
    const { blueprint } = inferBlueprintFromText(
      "PhD engineer at Lam Research, IIT Bombay alum tracking wafer etch, TSMC, and export controls."
    );
    const nowIso = new Date().toISOString();
    const pool: DailyPool = {
      schema_version: "1.0",
      generated_at: nowIso,
      date: nowIso.slice(0, 10),
      domains: {
        semiconductors: { label: "Semiconductors", topic_keys: ["semiconductors"] },
        geopolitics: { label: "Geopolitics", topic_keys: ["geopolitics"] },
      },
      items: [
        {
          id: "semi_multi_1",
          title: "Lam Research unveils next-generation cryogenic etch tool for 3D NAND",
          source: "Wall Street Journal",
          url: "https://www.wsj.com/tech/lam-cryo-etch",
          domain: "semiconductors",
          topic_key: "semiconductors",
          tier: "tier_1_primary",
          full_text_allowed: false,
          content_type: "article",
          published_at: nowIso,
          snippet: "Lam Research introduces a high-aspect-ratio cryogenic etch chamber targeting advanced memory fabs.",
          corroborating_sources: [
            {
              source: "Reuters",
              title: "Lam Research targets HBM and 3D NAND makers with faster etch hardware",
              url: "https://www.reuters.com/tech/lam-etch",
              summary: "Customers including TSMC and memory makers are qualifying the new chamber.",
            },
            {
              source: "Financial Times",
              title: "Wafer equipment competition heats up between Lam Research and Tokyo Electron",
              url: "https://www.ft.com/content/lam-tel",
            },
            {
              source: "CNBC",
              title: "LRCX shares rise as wafer fab equipment demand accelerates",
              url: "https://www.cnbc.com/lam-lrcx",
            },
          ],
        },
        {
          id: "semi_paper_1",
          title: "Atomic-Layer Etch Plasma Uniformity in Sub-2nm Gate-All-Around Transistors",
          source: "arXiv (cond-mat)",
          url: "https://arxiv.org/abs/2612.01234",
          domain: "semiconductors",
          topic_key: "semiconductors",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "paper",
          published_at: nowIso,
          snippet: "We demonstrate sub-angstrom etch selectivity using pulsed fluorocarbon plasma on gate-all-around nanosheets across 300mm silicon wafers, reducing defect density by 38%.",
        },
        {
          id: "semi_stub_1",
          title: "Minor distributor adjusts catalog pricing",
          source: "Trade Wire",
          url: "https://example.net/catalog",
          domain: "semiconductors",
          topic_key: "semiconductors",
          tier: "tier_3_wire",
          full_text_allowed: true,
          content_type: "article",
          published_at: nowIso,
          snippet: "Short note.",
        },
      ],
      podcasts: [],
      stats: {
        feed_count: 3,
        ok_feeds: 3,
        failed_feeds: 0,
        item_count: 3,
        podcast_count: 0,
        domain_count: 2,
      },
    };

    const edition = await compileEditionFromPool(pool, blueprint, { fetchWeather: false });
    const semiSec = edition.sections.find((s) => s.slug === "semiconductors");
    expect(semiSec).toBeDefined();

    const lamArt = semiSec!.articles.find((a) => a.title.includes("Lam Research"));
    expect(lamArt).toBeDefined();
    expect(lamArt!.is_wire_only).toBe(false);
    // Multi-angle synthesis cites corroborating reputable outlets
    const body = lamArt!.summary_paragraphs.join(" ");
    expect(body).toContain("Reuters");
    expect(body).toContain("Financial Times");
    expect(body).toContain("CNBC");

    // Primary paper is surfaced cleanly for PhD reader
    const paperArt = semiSec!.articles.find((a) => a.content_type === "paper");
    expect(paperArt).toBeDefined();
    expect(paperArt!.why_selected).not.toContain("Biotech");

    // On-demand key-free Deep Dive produces rich multi-angle + Scholar/News links
    const dive = await generateStoryDeepDive(lamArt!, semiSec!, blueprint);
    expect(dive.mode).toBe("local_multi_angle");
    expect(dive.multi_source_angles.length).toBeGreaterThanOrEqual(4);
    expect(dive.supply_chain_or_ecosystem_impact).toContain("Lam Research");
    expect(dive.follow_up_links.some((l) => l.url.includes("scholar.google.com"))).toBe(true);
  });

  it("prevents short-acronym cross-lens false positives (EMA inside schematic/remaining) and cleans arXiv TeX", async () => {
    const { blueprint: semiBp } = inferBlueprintFromText(
      "PhD at Lam Research, IIT Bombay alum working on semiconductors."
    );
    const hist = analyzeHistoryItems(
      [
        { title: "CRISPR clinical trial readout - STAT News", url: "https://www.statnews.com/crispr" },
        { title: "FDA biotech guidance", url: "https://www.biorxiv.org/content/10.1101/fda" },
      ],
      "bookmarks_html"
    );
    const fused = fuseHistoryIntoBlueprint(semiBp, hist, {
      domains: ["biotech_medicine"],
      entities: hist.boostEntities,
      almaMater: [],
      pastInstitutions: [],
      includeLocal: false,
    });
    const nowIso = new Date().toISOString();
    const pool: DailyPool = {
      schema_version: "1.0",
      generated_at: nowIso,
      date: nowIso.slice(0, 10),
      domains: {
        semiconductors: { label: "Semiconductors", topic_keys: ["semiconductors"] },
      },
      items: [
        {
          id: "arxiv_tex_1",
          title: "Coherent exciton hybridization in $\\text{MoSe}_2/\\text{WS}_2$ heterobilayers at $1.8^\\circ$",
          source: "arXiv Mesoscale & Semis",
          url: "https://arxiv.org/abs/2612.09999",
          domain: "semiconductors",
          topic_key: "semiconductors",
          tier: "tier_1_primary",
          full_text_allowed: true,
          content_type: "paper",
          published_at: nowIso,
          snippet: "Schematic analysis of remaining coherent layer breathing modes in $\\text{MoSe}_2$ wafers.",
          corroborating_sources: [
            {
              source: "arXiv Materials Science",
              title: "Coherent exciton hybridization in MoSe2/WS2 heterobilayers",
              url: "https://arxiv.org/abs/2612.09999v2",
            },
          ],
        },
      ],
      podcasts: [],
      stats: { feed_count: 1, ok_feeds: 1, failed_feeds: 0, item_count: 1, podcast_count: 0, domain_count: 1 },
    };

    const edition = await compileEditionFromPool(pool, fused, { fetchWeather: false });
    const semiSec = edition.sections.find((s) => s.slug === "semiconductors");
    expect(semiSec).toBeDefined();
    const art = semiSec!.articles[0];
    expect(art.title).not.toContain("$");
    expect(art.title).toContain("MoSe2/WS2");
    expect(art.corroborating_sources).toHaveLength(0);
    expect(art.why_selected).not.toContain("Biotech");
    const dive = await generateStoryDeepDive(art, semiSec!, fused);
    expect(dive.supply_chain_or_ecosystem_impact).not.toContain("Biotech");
    expect(dive.supply_chain_or_ecosystem_impact).toContain("Lam Research");
  });

  it("computes recency-decayed automatic reinforcement learning weights from dwell & deep reads", () => {
    const now = Date.now();
    const oldTs = new Date(now - 60 * 24 * 3_600_000).toISOString();
    const freshTs = new Date(now - 2 * 3_600_000).toISOString();

    const profile: TasteProfile = {
      liked_domains: { semiconductors: 2 },
      skipped_domains: {},
      liked_keywords: {},
      muted_sources: [],
      liked_articles: [],
      skipped_articles: [],
      paper_affinity: 2.0,
      read_history: [
        {
          uid: "sec-1",
          title: "Atomic layer etch breakthrough in silicon fabs",
          domain: "semiconductors",
          source: "arXiv",
          ts: freshTs,
          dwell_ms: 62_000,
          content_type: "paper",
          signal: "deep_read",
        },
        {
          uid: "sec-2",
          title: "Old celebrity gossip roundup",
          domain: "culture",
          source: "Daily Wire",
          ts: oldTs,
          dwell_ms: 2_000,
          content_type: "article",
          signal: "bounce",
        },
      ],
    };

    const weights = computeEffectiveTasteWeights(profile, now);
    expect(weights.domainBonus.semiconductors).toBeGreaterThan(1.5);
    expect(weights.domainBonus.culture).toBeLessThan(0);
    expect(weights.paperBonus).toBeGreaterThan(1.0);

    const summary = getAutoLearningSummary(profile);
    expect(summary.totalReads).toBe(2);
    expect(summary.deepReads).toBe(1);
    expect(summary.topDomains[0]).toBe("Semiconductors");
  });

  it("extracts full profile accurately from real sidebar-first LinkedIn PDF structure", () => {
    const linkedInSample = `Contact
user@example.org
www.linkedin.com/in/example-engineer
Top Skills
Measurements
Technical Reports
Continuous Improvement
Languages
Hindi
English
Certifications
Operational Excellence Foundations
Six Sigma Foundations
Doctor of Philosophy Chemical Engineering
Publications
Enhancing H2-permselectivity of high-flux hollow fiber membrane via in-situ layer-by-layer surface treatment
Radio Frequency Driven Heating of Catalytic Reactors for Portable Green Chemistry
Patents
Radio frequency driven reactors for chemical production
Rohan Sharma
Process Engineer - V | PhD in Chemical Engineering
San Francisco Bay Area
Summary
At Lam Research, my role as Process Engineer - V leverages PhD expertise in semiconductor fabrication and BEOL 2 nm and 1.4 nm logic nodes.
Experience
Lam Research
Process Engineer - V
Fremont, California, United States
Led successful qualification of new generation conductor etch tool for BEOL 2 nm and 1.4 nm logic nodes
Texas A&M University
Graduate Research Assistant
Thesis: Novel materials for gas separation membranes for hydrogen and carbon dioxide capture
Lam Research
Process Engineering Intern
Tualatin, Oregon, United States
Sabre-3D metal deposition and tin-silver electrodeposition chemistry
Indian Institute of Technology, Roorkee
Research Associate
Reliance Industries Limited
Manager
Ghent University
Bharat Petroleum Corporation Limited
Indian Oil Corporation Limited
Education
Texas A&M University
Doctor of Philosophy - PhD, Chemical Engineering
Indian Institute of Technology, Roorkee
Integrated Dual Degree, B. Tech. (Chemical Engineering) and M. Tech. (Hydrocarbon Engineering)
Sainik School Ghorakhal`;

    const { blueprint } = inferBlueprintFromText(linkedInSample);
    expect(validateBlueprint(blueprint).valid).toBe(true);
    expect(blueprint.profile.name).toBe("Rohan Sharma");
    expect(blueprint.profile.role).toBe("Process Engineer - V | PhD in Chemical Engineering");
    expect(blueprint.profile.education_level).toBe("phd");
    expect(blueprint.profile.research_depth).toBeGreaterThanOrEqual(80);
    expect(blueprint.profile.roots_country).toBe("India");
    expect(blueprint.profile.alma_mater).toContain("Texas A&M University");
    expect(blueprint.profile.alma_mater).toContain("IIT Roorkee");
    expect(blueprint.profile.alma_mater).toContain("Ghent University");
    expect(blueprint.profile.past_institutions).toContain("Lam Research");
    expect(blueprint.profile.past_institutions).toContain("Reliance Industries");
    expect(blueprint.profile.past_institutions).toContain("Bharat Petroleum");
    expect(blueprint.profile.past_institutions).toContain("Indian Oil");

    // Collapsed Bay Area duplicate: should NOT have both San Jose and San Francisco
    const bayCount = blueprint.profile.cities.filter(
      (c) => c.name.includes("San Jose") || c.name.includes("San Francisco")
    ).length;
    expect(bayCount).toBe(1);

    // Should generate BOTH Lam Research Semis lens AND Energy/Membranes/Catalysis lens
    const lenses = blueprint.editorial.ecosystem_lenses || [];
    expect(lenses.some((l) => l.anchor === "Lam Research")).toBe(true);
    expect(lenses.some((l) => l.id === "climate_energy_materials")).toBe(true);
  });
});
