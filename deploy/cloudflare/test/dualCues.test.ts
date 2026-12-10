import { describe, expect, it } from "vitest";

import { planDualCues } from "../src/dual/cues";

const LONG = "This claim needs a much longer look at the evidence behind it before anyone decides";
const messages = (disagree: boolean, seed = "conv-1") => ({
  seed,
  list: [
    { message_id: "m1", speaker: "henad" as const, type: "INITIAL_ANALYSIS", text: LONG },
    { message_id: "m2", speaker: "cohost" as const, type: "INITIAL_ANALYSIS", text: LONG },
    { message_id: "m3", speaker: "henad" as const, type: "CHALLENGE", text: LONG },
    {
      message_id: "m4",
      speaker: "cohost" as const,
      type: "REBUTTAL",
      text: disagree ? "But hold on, that still misses what it costs a real person every month." : LONG,
    },
    { message_id: "m5", speaker: "henad" as const, type: "FINAL_POSITION", text: "My final position stands." },
  ],
});

describe("dual conversation cues", () => {
  it("is deterministic per conversation", () => {
    const { list, seed } = messages(true);
    expect([...planDualCues(list, seed).entries()]).toEqual([...planDualCues(list, seed).entries()]);
  });

  it("never interrupts a first take or a final position", () => {
    for (let i = 0; i < 50; i += 1) {
      const { list } = messages(true, `c-${i}`);
      const cues = planDualCues(list, `c-${i}`);
      expect(cues.get("m1")?.interruptsPrev).toBeUndefined();
      expect(cues.get("m2")?.interruptsPrev).toBeUndefined();
      expect(cues.get("m5")?.interruptsPrev).toBeUndefined();
    }
  });

  it("only interrupts and only sounds skeptical on real disagreement", () => {
    let interrupts = 0;
    let skeptical = 0;
    for (let i = 0; i < 100; i += 1) {
      const calm = messages(false, `calm-${i}`);
      const calmCues = planDualCues(calm.list, calm.seed);
      expect([...calmCues.values()].some((c) => c.interruptsPrev)).toBe(false);
      expect([...calmCues.values()].some((c) => c.backchannel?.skeptical)).toBe(false);

      const hot = messages(true, `hot-${i}`);
      const hotCues = planDualCues(hot.list, hot.seed);
      interrupts += [...hotCues.values()].filter((c) => c.interruptsPrev).length;
      skeptical += [...hotCues.values()].filter((c) => c.backchannel?.skeptical).length;
    }
    expect(interrupts).toBeGreaterThan(0);
    expect(interrupts).toBeLessThanOrEqual(100);
    expect(skeptical).toBeGreaterThan(0);
  });

  it("keeps overlaps between half a second and a second", () => {
    for (let i = 0; i < 100; i += 1) {
      const { list, seed } = messages(true, `o-${i}`);
      for (const cue of planDualCues(list, seed).values()) {
        if (cue.overlapSec) {
          expect(cue.overlapSec).toBeGreaterThanOrEqual(0.5);
          expect(cue.overlapSec).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});
