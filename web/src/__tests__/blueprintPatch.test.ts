import { beforeEach, describe, expect, it } from "vitest";
import {
  applyBlueprintPatch,
  describePatchDiff,
  parseNaturalLanguageInstructionFallback,
  validateBlueprintPatch,
} from "../editor/patchValidator";
import { generateSundayProposals } from "../editor/tasteProfile";
import { createDefaultBlueprint, type Blueprint } from "../schema/blueprint";
import {
  clearAllState,
  createEmptyTasteProfile,
  getBlueprint,
  listSnapshots,
  popSnapshot,
  pushSnapshot,
  saveBlueprint,
} from "../storage/db";

const ALLOWED_DOMAINS = [
  "semiconductors",
  "tech_ai",
  "world_markets",
  "science_chem",
  "climate_energy",
  "biotech_medicine",
  "economics_macro",
  "geopolitics",
  "history_philosophy",
  "software_systems",
  "data_ml_research",
  "robotics_hardware",
  "physics_space",
];

function makeBaseBlueprint(): Blueprint {
  const bp = createDefaultBlueprint();
  bp.profile.outside_bubble_locked = true;
  bp.sections = bp.sections.map((s) => ({ ...s, outside_bubble_slot: true as const }));
  return bp;
}

describe("Blueprint NL Patch & Safety Gate", () => {
  beforeEach(async () => {
    await clearAllState();
  });

  it("handles all 5 benchmark NL fallback instructions and produces human-readable diffs", () => {
    const bp = makeBaseBlueprint();
    const fixedNow = new Date("2026-12-25T12:00:00Z");

    // 1. Add allowlisted section (not yet present in default blueprint)
    const p1 = parseNaturalLanguageInstructionFallback(
      "Add biotech medicine section",
      bp,
      ALLOWED_DOMAINS,
      fixedNow
    );
    const r1 = validateBlueprintPatch(bp, p1, ALLOWED_DOMAINS);
    expect(r1.valid).toBe(true);
    expect(r1.nextBlueprint?.sections.some((s) => s.slug === "biotech_medicine")).toBe(true);
    expect(r1.diffLines.some((d) => d.includes("Biotech & Medicine"))).toBe(true);

    // 2. Adjust weekday/weekend brief words
    const p2 = parseNaturalLanguageInstructionFallback(
      "Set weekday briefs to 210 words and weekend briefs to 310 words",
      bp,
      ALLOWED_DOMAINS,
      fixedNow
    );
    const r2 = validateBlueprintPatch(bp, p2, ALLOWED_DOMAINS);
    expect(r2.valid).toBe(true);
    expect(r2.nextBlueprint?.editorial.weekday_brief_words).toBe(210);
    expect(r2.nextBlueprint?.editorial.weekend_brief_words).toBe(310);

    // 3. Expiring travel weather card ("Add Tokyo weather until Jan 5")
    const p3 = parseNaturalLanguageInstructionFallback(
      "Add Tokyo weather until Jan 5",
      bp,
      ALLOWED_DOMAINS,
      fixedNow
    );
    const r3 = validateBlueprintPatch(bp, p3, ALLOWED_DOMAINS);
    expect(r3.valid).toBe(true);
    const tokyo = r3.nextBlueprint?.profile.cities.find((c) => c.name === "Tokyo, JP");
    expect(tokyo).toBeDefined();
    expect(tokyo?.expires_at).toBe("2027-01-05");
    expect(r3.diffLines.some((d) => d.includes("Tokyo, JP") && d.includes("2027-01-05"))).toBe(true);

    // 4. Mute source
    const p4 = parseNaturalLanguageInstructionFallback(
      "Mute source WSJ Tech",
      bp,
      ALLOWED_DOMAINS,
      fixedNow
    );
    const r4 = validateBlueprintPatch(bp, p4, ALLOWED_DOMAINS);
    expect(r4.valid).toBe(true);
    expect(r4.nextBlueprint?.editorial.mute_sources).toContain("WSJ Tech");

    // 5. Swap tone & theme
    const p5 = parseNaturalLanguageInstructionFallback(
      "Switch to eink theme and blunt bullets",
      bp,
      ALLOWED_DOMAINS,
      fixedNow
    );
    const r5 = validateBlueprintPatch(bp, p5, ALLOWED_DOMAINS);
    expect(r5.valid).toBe(true);
    expect(r5.nextBlueprint?.presentation.theme).toBe("eink_bw");
    expect(r5.nextBlueprint?.editorial.tone).toBe("blunt_bullets");
    const explicitDiff = describePatchDiff(bp, r5.nextBlueprint!);
    expect(explicitDiff.some((d) => d.includes("E-Ink B&W"))).toBe(true);
    expect(explicitDiff.some((d) => d.includes("eink_bw"))).toBe(false);
  });

  it("rejects malformed patches, unsafe paths, prototype pollution, and out-of-bounds indices", () => {
    const bp = makeBaseBlueprint();

    // Malformed / empty
    expect(validateBlueprintPatch(bp, null, ALLOWED_DOMAINS).valid).toBe(false);
    expect(validateBlueprintPatch(bp, { summary: "", operations: [] }, ALLOWED_DOMAINS).valid).toBe(false);

    // Unsupported op
    expect(
      validateBlueprintPatch(
        bp,
        { summary: "bad op", operations: [{ op: "move", path: "/editorial/tone", value: "cozy_warm" }] },
        ALLOWED_DOMAINS
      ).valid
    ).toBe(false);

    // Outside allowed roots
    expect(
      validateBlueprintPatch(
        bp,
        { summary: "version edit", operations: [{ op: "replace", path: "/version", value: "2.0" }] },
        ALLOWED_DOMAINS
      ).valid
    ).toBe(false);

    // Prototype pollution in path or payload keys
    for (const badKey of ["__proto__", "constructor", "prototype"]) {
      const pathAttempt = validateBlueprintPatch(
        bp,
        { summary: "proto path", operations: [{ op: "add", path: `/editorial/${badKey}`, value: "x" }] },
        ALLOWED_DOMAINS
      );
      expect(pathAttempt.valid).toBe(false);

      const payloadObj = JSON.parse(`{"${badKey}": {"polluted": true}}`) as Record<string, unknown>;
      const objAttempt = validateBlueprintPatch(
        bp,
        {
          summary: "proto payload",
          operations: [{ op: "add", path: "/editorial/boost_entities/-", value: payloadObj }],
        },
        ALLOWED_DOMAINS
      );
      expect(objAttempt.valid).toBe(false);
    }

    // Out-of-bounds & non-integer array indices
    expect(
      validateBlueprintPatch(
        bp,
        { summary: "oob", operations: [{ op: "replace", path: "/sections/99/stories", value: 8 }] },
        ALLOWED_DOMAINS
      ).valid
    ).toBe(false);
    expect(
      validateBlueprintPatch(
        bp,
        { summary: "bad idx", operations: [{ op: "remove", path: "/sections/not_an_int" }] },
        ALLOWED_DOMAINS
      ).valid
    ).toBe(false);
  });

  it("rejects non-allowlisted domains, custom_feeds URL injection, lock removal, and empty sections", () => {
    const bp = makeBaseBlueprint();

    // Non-allowlisted domain
    const badDomain = validateBlueprintPatch(
      bp,
      {
        summary: "invented domain",
        operations: [
          {
            op: "add",
            path: "/sections/-",
            value: {
              slug: "crypto_hype",
              title: "Crypto",
              source_domains: ["not_in_catalog"],
              stories: 6,
              include_podcasts: false,
              outside_bubble_slot: true,
              expires_at: null,
            },
          },
        ],
      },
      ALLOWED_DOMAINS
    );
    expect(badDomain.valid).toBe(false);

    // Direct custom_feeds injection & whole-object replace injection
    const directUrl = validateBlueprintPatch(
      bp,
      {
        summary: "inject feed",
        operations: [
          {
            op: "add",
            path: "/sections/0/custom_feeds",
            value: [{ name: "Untrusted", url: "https://evil.example.org/rss.xml" }],
          },
        ],
      },
      ALLOWED_DOMAINS
    );
    expect(directUrl.valid).toBe(false);

    const wholeSecReplace = validateBlueprintPatch(
      bp,
      {
        summary: "replace section with custom_feeds",
        operations: [
          {
            op: "replace",
            path: "/sections/0",
            value: {
              ...bp.sections[0],
              custom_feeds: [{ name: "Untrusted", url: "https://evil.example.org/rss.xml" }],
            },
          },
        ],
      },
      ALLOWED_DOMAINS
    );
    expect(wholeSecReplace.valid).toBe(false);

    // Removing or disabling outside_bubble_locked & outside_bubble_slot
    expect(
      validateBlueprintPatch(
        bp,
        { summary: "remove profile lock", operations: [{ op: "remove", path: "/profile/outside_bubble_locked" }] },
        ALLOWED_DOMAINS
      ).valid
    ).toBe(false);
    expect(
      validateBlueprintPatch(
        bp,
        { summary: "false profile lock", operations: [{ op: "replace", path: "/profile/outside_bubble_locked", value: false }] },
        ALLOWED_DOMAINS
      ).valid
    ).toBe(false);
    expect(
      validateBlueprintPatch(
        bp,
        { summary: "remove slot lock", operations: [{ op: "remove", path: "/sections/0/outside_bubble_slot" }] },
        ALLOWED_DOMAINS
      ).valid
    ).toBe(false);
    expect(
      validateBlueprintPatch(
        bp,
        { summary: "false slot lock", operations: [{ op: "replace", path: "/sections/0/outside_bubble_slot", value: false }] },
        ALLOWED_DOMAINS
      ).valid
    ).toBe(false);

    // Reducing sections to 0 items
    const removeAllOps = bp.sections.map(() => ({ op: "remove" as const, path: "/sections/0" }));
    expect(
      validateBlueprintPatch(
        bp,
        { summary: "empty sections", operations: removeAllOps },
        ALLOWED_DOMAINS
      ).valid
    ).toBe(false);
  });

  it("supports snapshot stack Apply + Undo and propose-only SundayCheckIn proposals", async () => {
    const bp = makeBaseBlueprint();
    await saveBlueprint(bp);

    const { blueprint: updated } = applyBlueprintPatch(
      bp,
      parseNaturalLanguageInstructionFallback("Add Tokyo weather until Jan 5", bp, ALLOWED_DOMAINS, new Date("2026-12-25T12:00:00Z")),
      ALLOWED_DOMAINS
    );

    await pushSnapshot(bp, "Before adding Tokyo weather");
    await saveBlueprint(updated);
    expect((await getBlueprint())?.profile.cities.some((c) => c.name === "Tokyo, JP")).toBe(true);
    expect((await listSnapshots()).length).toBe(1);

    // Undo restores exact prior state
    const popped = await popSnapshot();
    expect(popped).not.toBeNull();
    await saveBlueprint(popped!.blueprint);
    const restored = await getBlueprint();
    expect(restored).toEqual(bp);
    expect((await listSnapshots()).length).toBe(0);

    // Sunday Check-In generates propose-only validated patches without mutating input blueprint
    const taste = createEmptyTasteProfile();
    taste.muted_sources = ["TabloidWire"];
    taste.liked_domains = { climate_energy: 3 };
    const bpSnapshotBefore = structuredClone(bp);

    const proposals = generateSundayProposals(bp, taste, ALLOWED_DOMAINS, new Date("2026-12-27T12:00:00Z"));
    expect(proposals.length).toBeGreaterThanOrEqual(2);
    expect(proposals.length).toBeLessThanOrEqual(3);
    expect(bp).toEqual(bpSnapshotBefore);
    for (const prop of proposals) {
      const check = validateBlueprintPatch(bp, prop.patch, ALLOWED_DOMAINS);
      expect(check.valid).toBe(true);
      expect(prop.diffLines.length).toBeGreaterThan(0);
    }
  });
});
