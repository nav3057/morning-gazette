import { describe, expect, it } from "vitest";
import { createDefaultBlueprint } from "../schema/blueprint";
import {
  blueprintToYamlConfig,
  decodeBlueprintFromHash,
  encodeBlueprintPresetUrl,
} from "../personalize/sharePreset";

describe("sharePreset URL encoding and YAML export", () => {
  it("round-trips a personalized blueprint via #preset= hash while anonymizing personal fields", () => {
    const bp = createDefaultBlueprint({
      profile: {
        name: "Alex Private Name",
        role: "Semiconductor Engineer",
        field: "Wafer Fab Equipment",
        watchlist: ["LRCX", "ASML"],
        cities: [{ name: "San Jose, CA", lat: 37.39, lon: -121.88, expires_at: null }],
        growth_goals: ["High-NA EUV"],
        outside_bubble_locked: true,
      },
    });

    const url = encodeBlueprintPresetUrl(
      bp,
      { anonymizeName: true, includeCities: false, includeWatchlist: true },
      "https://example.github.io/morning-gazette/"
    );
    expect(url).toContain("#preset=");

    const hash = url.slice(url.indexOf("#"));
    const { blueprint: decoded, error } = decodeBlueprintFromHash(hash);
    expect(error).toBeNull();
    expect(decoded).not.toBeNull();
    expect(decoded?.profile.name).toBe("Reader");
    expect(decoded?.profile.watchlist).toEqual(["LRCX", "ASML"]);
    expect(decoded?.profile.cities[0].name).toBe("San Francisco, CA");
    expect(decoded?.sections.length).toBe(bp.sections.length);
  });

  it("rejects malformed or schema-invalid #preset= hashes cleanly", () => {
    const badBase64 = decodeBlueprintFromHash("#preset=!!!not-valid-base64!!!");
    expect(badBase64.blueprint).toBeNull();
    expect(badBase64.error).toBeTruthy();

    const invalidSchema = btoa(JSON.stringify({ version: "1.0", broken: true }));
    const res = decodeBlueprintFromHash(`#preset=${invalidSchema}`);
    expect(res.blueprint).toBeNull();
    expect(res.error).toContain("validation");
  });

  it("exports a clean Layer 1 config.yaml matching blueprint sections and preferences", () => {
    const bp = createDefaultBlueprint();
    const yaml = blueprintToYamlConfig(bp);
    expect(yaml).toContain('title: "THE MORNING GAZETTE"');
    expect(yaml).toContain("slug: tech_ai");
    expect(yaml).toContain('style: "executive_5m"');
    expect(yaml).toContain("topics:");
  });
});
