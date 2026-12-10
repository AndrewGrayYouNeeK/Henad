import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
// The same file the page loads as /assets/karaoke.js.
const karaoke = require("../../../frontend/karaoke.js") as {
  tokenizeWords: (text: string) => { text: string; start: number; end: number }[];
  wordsFromAlignment: (alignment: unknown) => { text: string; start: number; end: number }[];
  estimatedWordTimings: (
    words: string[],
    duration: number,
  ) => { text: string; start: number; end: number }[];
  buildWordTimings: (
    displayWords: string[],
    alignment: unknown,
    duration: number | null,
  ) => { text: string; start: number; end: number }[];
  indexAtTime: (timings: { start: number; end: number }[], seconds: number) => number;
};

const alignmentFor = (text: string, step = 0.1) => ({
  characters: text.split(""),
  character_start_times_seconds: text.split("").map((_, i) => i * step),
  character_end_times_seconds: text.split("").map((_, i) => (i + 1) * step),
});

describe("karaoke word timing", () => {
  it("groups character alignment into words", () => {
    const words = karaoke.wordsFromAlignment(alignmentFor("Hi there"));
    expect(words.map((w) => w.text)).toEqual(["Hi", "there"]);
    expect(words[0]).toMatchObject({ start: 0, end: 0.2 });
    expect(words[1].start).toBeCloseTo(0.3);
    expect(words[1].end).toBeCloseTo(0.8);
  });

  it("uses real alignment when word counts match the screen", () => {
    const timings = karaoke.buildWordTimings(
      ["Hello", "brave", "world"],
      alignmentFor("Hello brave world"),
      null,
    );
    expect(timings.map((t) => t.text)).toEqual(["Hello", "brave", "world"]);
    expect(timings[1].start).toBeCloseTo(0.6);
    expect(timings[2].start).toBeGreaterThan(timings[1].start);
  });

  it("stays monotonic when spoken words outnumber shown words", () => {
    const timings = karaoke.buildWordTimings(
      ["Costs", "$5", "today"],
      alignmentFor("Costs five dollars today"),
      null,
    );
    expect(timings).toHaveLength(3);
    for (let i = 1; i < timings.length; i += 1) {
      expect(timings[i].start).toBeGreaterThanOrEqual(timings[i - 1].start);
    }
    expect(timings[2].end).toBeGreaterThan(timings[0].start);
  });

  it("falls back to estimated timing from the clip length", () => {
    const timings = karaoke.buildWordTimings(["Short", "a much longer word"], null, 3);
    expect(timings).toHaveLength(2);
    expect(timings[0].start).toBe(0);
    expect(timings[1].end).toBeCloseTo(3);
    expect(timings[1].start).toBeGreaterThan(timings[0].start);
    // A long word holds the highlight longer than a short one.
    expect(timings[1].end - timings[1].start).toBeGreaterThan(
      timings[0].end - timings[0].start,
    );
  });

  it("rejects malformed alignment and estimates instead", () => {
    expect(karaoke.wordsFromAlignment({ characters: ["a"] })).toEqual([]);
    expect(karaoke.wordsFromAlignment(null)).toEqual([]);
    const timings = karaoke.buildWordTimings(["One", "two"], { nope: true }, 2);
    expect(timings[1].end).toBeCloseTo(2);
  });

  it("finds the word being spoken at a moment", () => {
    const timings = karaoke.buildWordTimings(
      ["Hi", "there", "now"],
      alignmentFor("Hi there now"),
      null,
    );
    expect(karaoke.indexAtTime(timings, 0.05)).toBe(0);
    expect(karaoke.indexAtTime(timings, 0.45)).toBe(1);
    expect(karaoke.indexAtTime(timings, 99)).toBe(2);
  });

  it("tokenizes keeping punctuation with its word", () => {
    expect(karaoke.tokenizeWords("Hello, brave world.").map((w) => w.text)).toEqual([
      "Hello,",
      "brave",
      "world.",
    ]);
  });
});
