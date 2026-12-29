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

  it("cuts a disagreeing rebuttal and always reacts while the other host talks", () => {
    for (let i = 0; i < 100; i += 1) {
      const calm = messages(false, `calm-${i}`);
      const calmCues = planDualCues(calm.list, calm.seed);
      expect([...calmCues.values()].some((c) => c.interruptsPrev)).toBe(false);
      expect([...calmCues.values()].some((c) => c.backchannel)).toBe(true);
      const hot = messages(true, `hot-${i}`);
      const hotCues = planDualCues(hot.list, hot.seed);
      expect(hotCues.get("m4")?.interruptsPrev).toBeTruthy();
      expect(hotCues.get("m1")?.interruptsPrev).toBeUndefined();
      expect(hotCues.get("m5")?.interruptsPrev).toBeUndefined();
    }
  });

  it("keeps handoff overlaps light so facts stay intact", () => {
    for (let i = 0; i < 100; i += 1) {
      const { list, seed } = messages(true, `o-${i}`);
      for (const cue of planDualCues(list, seed).values()) {
        if (cue.overlapSec) {
          expect(cue.overlapSec).toBeGreaterThanOrEqual(0.28);
          expect(cue.overlapSec).toBeLessThanOrEqual(0.5);
        }
      }
    }
  });
});
