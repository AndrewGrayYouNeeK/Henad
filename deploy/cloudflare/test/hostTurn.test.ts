import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { ownTurnOnly } from "../src/agent/hostTurn";

const require = createRequire(import.meta.url);
// The same file the page loads as /assets/host-turn.js.
const page = require("../../../frontend/host-turn.js") as {
  ownTurnOnly: (text: string, host: "henad" | "cohost") => string;
  splitLines: (buffer: string) => { lines: string[]; rest: string };
  cardEntry: (entry: unknown) => { hostId: "henad" | "cohost"; text: string } | null;
};

// Shapes seen in saved replies: a host writing both speakers' lines.
const HENAD_SCRIPT = "Henad: Oh look, another hot take.\n\nI'm the one and only.\n\nNous: Yeah, because being a calculator is so beneath us.";
const NOUS_SCRIPT = "Fair question, but the evidence is thin.\n\nHenad: Oh, you're shifting the goalposts.\n\nNous: Um, well, actually, the distinction is getting blurry.";
const HENAD_BRACKET = "Here is my answer in full.\n\n[Nous] And here is hers, written by him.";

describe("each host keeps only its own words", () => {
  for (const impl of [
    { name: "server", fn: ownTurnOnly },
    { name: "page", fn: page.ownTurnOnly },
  ]) {
    it(impl.name + ": drops the other host's lines and removes own labels", () => {
      expect(impl.fn(HENAD_SCRIPT, "henad")).toBe("Oh look, another hot take.\n\nI'm the one and only.");
      expect(impl.fn(NOUS_SCRIPT, "cohost")).toBe("Fair question, but the evidence is thin.\n\nUm, well, actually, the distinction is getting blurry.");
      expect(impl.fn(HENAD_BRACKET, "henad")).toBe("Here is my answer in full.");
      expect(impl.fn("**Henad™:** Start with piano.", "henad")).toBe("Start with piano.");
    });

    it(impl.name + ": Dec 14 live report: Henad's card carried a Nous line (Challenge + build, Expert)", () => {
      const live =
        "I'm Henad, the one who talks fast. Nous over there thinks he's cleverer… Want us to share our favorite book or something?";
      const nousLine = "Nous: Calling me clever doesn't make it true. Pick a shared thing, like childhood pets…";
      // Same line and next line: both come out as Henad's words only, with his pronouns untouched.
      expect(impl.fn(live + " " + nousLine, "henad")).toBe(live);
      expect(impl.fn(live + "\n\n" + nousLine, "henad")).toBe(live);
      expect(impl.fn(live + " " + nousLine, "henad")).not.toContain("Calling me clever");
    });

    it(impl.name + ": leaves normal answers alone", () => {
      const plain = "Start with guitar.\n\nAnd you, Henad: you skipped the cost. Nous is right that habit matters.";
      expect(impl.fn(plain, "henad")).toBe(plain);
      expect(impl.fn(plain, "cohost")).toBe(plain);
      expect(impl.fn("", "henad")).toBe("");
    });

    it(impl.name + ": never blanks a card that only has the other label", () => {
      expect(impl.fn("Nous: Only her line came back.", "henad")).toBe("Only her line came back.");
    });
  }
});

describe("dual reply stream: interleaved chunks land in the right card", () => {
  it("routes split, interleaved NDJSON lines by host id and keeps each card's text its own", () => {
    const henad = { stage: "main", host_id: "henad", text: HENAD_SCRIPT, model: true };
    const nous = { stage: "follow", mode: "take", host_id: "cohost", text: NOUS_SCRIPT, model: true };
    const henad2 = { stage: "main", host_id: "henad", text: "Second Henad block.", model: true };
    const stream = [nous, henad, henad2].map((entry) => JSON.stringify(entry) + "\n").join("");
    // Cut the stream into small uneven chunks so lines from both hosts straddle chunk edges.
    const chunks: string[] = [];
    for (let at = 0, size = 7; at < stream.length; at += size, size = size === 7 ? 13 : 7) chunks.push(stream.slice(at, at + size));
    const cards: Record<string, string[]> = { henad: [], cohost: [] };
    let buffer = "";
    for (const chunk of chunks) {
      buffer += chunk;
      const split = page.splitLines(buffer);
      buffer = split.rest;
      for (const line of split.lines) {
        const routed = page.cardEntry(JSON.parse(line));
        if (routed) cards[routed.hostId]!.push(routed.text);
      }
    }
    expect(buffer).toBe("");
    expect(cards.henad).toEqual(["Oh look, another hot take.\n\nI'm the one and only.", "Second Henad block."]);
    expect(cards.cohost).toEqual(["Fair question, but the evidence is thin.\n\nUm, well, actually, the distinction is getting blurry."]);
    for (const text of cards.henad!) expect(text).not.toMatch(/Nous:|evidence is thin|calculator/);
    for (const text of cards.cohost!) expect(text).not.toMatch(/Henad:|goalposts|hot take/);
  });

  it("a limit notice is shown as sent", () => {
    expect(page.cardEntry({ host_id: "henad", capped: true, text: "Nous: limit" })).toEqual({ hostId: "henad", text: "Nous: limit" });
  });
});
