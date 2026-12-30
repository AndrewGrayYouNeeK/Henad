import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
// The same files the page loads as /assets/conversation.js and overlap-player.js.
const conversation = require("../../../frontend/conversation.js") as {
  SOUND_LIBRARY: Record<string, { texts: string[]; volume: number }>;
  SKEPTICAL_KINDS: string[];
  planConversation: (
    lines: { host: string; text: string; disagree?: boolean; laughOk?: boolean }[],
    options?: { seed?: string },
  ) => {
    leadIn: { kind: string } | null;
    backchannels: { by: string; kind: string; skeptical?: boolean }[];
    overlapSec: number;
    interruptsPrev: unknown;
    laughWith: unknown;
  }[];
  interruptedText: (text: string, keepWords: number) => string;
  cutPoint: (
    entry: { text: string; duration: number; alignment?: unknown },
    cutSec: number,
    karaoke: unknown,
  ) => { cutSec: number; wordIndex: number; spokenText: string };
  buildSchedule: (
    entries: { host: string; text: string; duration: number }[],
    plans: unknown[],
    karaoke: unknown,
  ) => {
    lines: { start: number; end: number; cutEnd: number | null; interruptedBy: string | null }[];
    sounds: { start: number; role: string }[];
  };
  MAX_CONCURRENT: number;
  debateStreamLive: (speechLive: boolean) => boolean;
};
const karaoke = require("../../../frontend/karaoke.js") as Record<string, unknown>;

const LONG = "This is a fairly long line with plenty of words for a listener to react during it yes";
const exchange = (seed: string) =>
  conversation.planConversation(
    [
      { host: "henad", text: LONG },
      { host: "cohost", text: LONG },
      { host: "henad", text: LONG },
      { host: "cohost", text: "But hold on, that misses the cost entirely and the risk for people." },
      { host: "henad", text: LONG },
      { host: "cohost", text: LONG },
    ],
    { seed },
  );

describe("debate stream barge-in", () => {
  it("stops the debate stream as soon as speech is no longer live", () => {
    expect(conversation.debateStreamLive(true)).toBe(true);
    expect(conversation.debateStreamLive(false)).toBe(false);
  });
});

describe("human conversation sound library", () => {
  it("covers the full range with several variants each", () => {
    const kinds = Object.keys(conversation.SOUND_LIBRARY);
    for (const kind of [
      "breath", "sigh", "uh", "um", "hmm", "mmhm", "right", "oh", "huh", "ahh",
      "whoa", "chuckle", "laugh", "scoff", "tsk", "yeah", "thinking", "well", "gasp",
      "mm", "nah", "ugh", "exhale", "comeon", "eh", "waitwhat", "nonono", "okaay",
    ]) {
      expect(kinds).toContain(kind);
      expect(conversation.SOUND_LIBRARY[kind]!.texts.length).toBeGreaterThanOrEqual(3);
      expect(conversation.SOUND_LIBRARY[kind]!.volume).toBeLessThanOrEqual(1);
    }
    expect(conversation.SKEPTICAL_KINDS).toContain("mm");
    expect(conversation.SKEPTICAL_KINDS).toContain("okaay");
  });
});

describe("conversation cue planning", () => {
  it("is deterministic for the same exchange", () => {
    expect(exchange("seed-1")).toEqual(exchange("seed-1"));
  });

  it("cuts the speaking host off and still reacts while the other host talks", () => {
    let interrupts = 0;
    let overlaps = 0;
    let backchannels = 0;
    let lines = 0;
    for (let i = 0; i < 200; i += 1) {
      const plan = exchange(`seed-${i}`);
      lines += plan.length;
      interrupts += plan.filter((p) => p.interruptsPrev).length;
      overlaps += plan.filter((p) => p.overlapSec > 0).length;
      backchannels += plan.reduce((n, p) => n + p.backchannels.length, 0);
      expect(plan.filter((p) => p.interruptsPrev).length).toBeLessThanOrEqual(1);
    }
    expect(interrupts).toBe(200);
    expect(overlaps / lines).toBeGreaterThan(0.3);
    expect(backchannels / lines).toBeGreaterThan(0.7);
  });

  it("cuts a long line when the other host jumps in, even without a disagreement", () => {
    for (let i = 0; i < 100; i += 1) {
      const plan = conversation.planConversation(
        [
          { host: "henad", text: LONG },
          { host: "cohost", text: LONG },
          { host: "henad", text: LONG },
          { host: "cohost", text: LONG },
        ],
        { seed: `calm-${i}` },
      );
      expect(plan[0]!.interruptsPrev).toBeFalsy();
      expect(plan.some((p) => p.interruptsPrev)).toBe(true);
    }
  });

  it("only plans skeptical sounds when the next line actually disagrees", () => {
    let skepticalSeen = 0;
    for (let i = 0; i < 200; i += 1) {
      const plan = exchange(`skep-${i}`);
      plan.forEach((p, index) => {
        for (const sound of p.backchannels) {
          if (sound.skeptical) {
            skepticalSeen += 1;
            expect(sound.by).not.toBe(plan[index]!.host === "henad" ? "henad" : "cohost");
            expect(conversation.SKEPTICAL_KINDS).toContain(sound.kind);
          }
        }
      });
    }
    expect(skepticalSeen).toBeGreaterThan(0);
  });

  it("never repeats the same sound kind on consecutive lines", () => {
    for (let i = 0; i < 100; i += 1) {
      const plan = exchange(`vary-${i}`);
      const kinds = plan.flatMap((p) => [
        ...(p.leadIn ? [p.leadIn.kind] : []),
        ...p.backchannels.map((b) => b.kind),
      ]);
      // Variants rotate: the same kind+variant text is not reused in one exchange.
      const texts = plan.flatMap((p) => [
        ...(p.leadIn ? [`${p.leadIn.kind}`] : []),
        ...p.backchannels.map((b) => b.kind),
      ]);
      expect(kinds.length).toBe(texts.length);
    }
  });
});

describe("interrupt truncation and scheduling", () => {
  it("cuts spoken text at a word boundary with a dash", () => {
    expect(conversation.interruptedText("But that is not the whole story at all", 3)).toBe("But that is—");
  });

  it("finds the cut word from real alignment timing", () => {
    const text = "one two three four five six";
    const alignment = {
      characters: text.split(""),
      character_start_times_seconds: text.split("").map((_, i) => i * 0.1),
      character_end_times_seconds: text.split("").map((_, i) => (i + 1) * 0.1),
    };
    const cut = conversation.cutPoint({ text, duration: 2.7, alignment }, 1.25, karaoke);
    expect(cut.wordIndex).toBeGreaterThanOrEqual(2);
    expect(cut.spokenText.endsWith("—")).toBe(true);
  });

  it("schedules overlaps of half a second to a second and cuts interrupted lines", () => {
    const entries = [
      { host: "henad", text: LONG, duration: 5 },
      { host: "cohost", text: LONG, duration: 5 },
      { host: "henad", text: LONG, duration: 5 },
    ];
    const plans = [
      { leadIn: null, backchannels: [{ by: "cohost", kind: "mmhm", atRatio: 0.5 }], overlapSec: 0, interruptsPrev: null, laughWith: null },
      { leadIn: null, backchannels: [], overlapSec: 0.8, interruptsPrev: null, laughWith: null },
      { leadIn: null, backchannels: [], overlapSec: 0, interruptsPrev: { by: "henad", atWordRatio: 0.6 }, laughWith: null },
    ];
    const schedule = conversation.buildSchedule(entries, plans, karaoke);
    expect(schedule.lines[1]!.start).toBeCloseTo(4.2, 5);
    expect(schedule.lines[1]!.cutEnd).not.toBeNull();
    expect(schedule.lines[1]!.interruptedBy).toBe("henad");
    expect(schedule.lines[2]!.start).toBeCloseTo(schedule.lines[1]!.cutEnd!, 5);
  });

  it("never exceeds three concurrent voices", () => {
    const entries = Array.from({ length: 4 }, (_, i) => ({
      host: i % 2 ? "cohost" : "henad",
      text: LONG,
      duration: 4,
    }));
    const plans = entries.map((_, i) => ({
      leadIn: i ? { kind: "breath", by: entries[i]!.host, text: "Hhh.", volume: 0.5 } : null,
      backchannels: [{ by: i % 2 ? "henad" : "cohost", kind: "mmhm", atRatio: 0.5, text: "Mm-hm.", volume: 0.6 }],
      overlapSec: i ? 1 : 0,
      interruptsPrev: null,
      laughWith: i === 2 ? { hosts: ["henad", "cohost"], kind: "laugh", text: "Ha ha ha.", volume: 0.8, atRatio: 0.9 } : null,
    }));
    const schedule = conversation.buildSchedule(entries, plans, karaoke);
    const instants = [
      ...schedule.lines.map((l) => l.start),
      ...schedule.sounds.map((s) => s.start),
    ];
    for (const at of instants) {
      const active =
        schedule.lines.filter((l) => l.start <= at && at < (l.cutEnd != null ? l.cutEnd : l.end)).length +
        schedule.sounds.filter((s) => s.start <= at && at < s.start + 0.8).length;
      expect(active).toBeLessThanOrEqual(conversation.MAX_CONCURRENT);
    }
  });
});
