import { describe, expect, it } from "vitest";
import { resolveDistillationFlag } from "../engine/distillation";
import { parsePreviewFlags, resolveGapRetrievalFlag } from "../engine/gapRetrieval";
import { resolveRankerFlag } from "../engine/ranker/types";

describe("?preview= query override parsing (no persistence, RANKER always off)", () => {
  it("defaults to off when absent or empty", () => {
    expect(parsePreviewFlags("")).toEqual({ gap: false, distill: false });
    expect(resolveGapRetrievalFlag(undefined, "")).toBe("off");
    expect(resolveDistillationFlag(undefined, "")).toBe("off");
    expect(resolveRankerFlag()).toBe("off");
  });

  it("enables gap only for ?preview=gap", () => {
    expect(parsePreviewFlags("?preview=gap")).toEqual({ gap: true, distill: false });
    expect(resolveGapRetrievalFlag(undefined, "?preview=gap")).toBe("pack_offline");
    expect(resolveDistillationFlag(undefined, "?preview=gap")).toBe("off");
    expect(resolveRankerFlag()).toBe("off");
  });

  it("enables distill only for ?preview=distill", () => {
    expect(parsePreviewFlags("?preview=distill")).toEqual({ gap: false, distill: true });
    expect(resolveGapRetrievalFlag(undefined, "?preview=distill")).toBe("off");
    expect(resolveDistillationFlag(undefined, "?preview=distill")).toBe("pack_only");
    expect(resolveRankerFlag()).toBe("off");
  });

  it("enables both for ?preview=gap,distill", () => {
    expect(parsePreviewFlags("?preview=gap,distill")).toEqual({ gap: true, distill: true });
    expect(resolveGapRetrievalFlag(undefined, "?preview=gap,distill")).toBe("pack_offline");
    expect(resolveDistillationFlag(undefined, "?preview=gap,distill")).toBe("pack_only");
    expect(resolveRankerFlag()).toBe("off");
  });

  it("stays off for junk or unrecognized preview values", () => {
    expect(parsePreviewFlags("?preview=ranker,foo,bar")).toEqual({ gap: false, distill: false });
    expect(resolveGapRetrievalFlag(undefined, "?preview=ranker,foo")).toBe("off");
    expect(resolveDistillationFlag(undefined, "?preview=ranker,foo")).toBe("off");
    expect(resolveRankerFlag()).toBe("off");
  });
});
