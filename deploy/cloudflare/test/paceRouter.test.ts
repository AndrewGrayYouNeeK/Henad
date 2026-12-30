import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { routePace, SHORT_ANSWER_NOTE } from "../src/agent/paceRouter";
import {
  MAX_DEBATE_TURNS,
  conversationFollowBrief,
  conversationHosts,
  conversationOpenerBrief,
  looksLikeAgreement,
  parseConversationReply,
} from "../src/agent/conversationMode";

const require = createRequire(import.meta.url);
const { createOrbSim, logEase, rmsFromTimeDomain, sentimentThrow } = require("../../../frontend/orbs.js") as {
  createOrbSim: (options?: { reducedMotion?: boolean }) => {
    sample: (
      now: number,
      amps: { henad: number; nous: number; mic: number },
    ) => void;
    snapshot: () => {
      merged: boolean;
      radius: number;
      swirl: number;
      speaking: boolean;
      henadAmp: number;
      nousAmp: number;
      henad: { x: number };
      nous: { x: number };
    };
  };
  logEase: (current: number, target: number, dt: number, pull: number) => number;
  rmsFromTimeDomain: (bytes: Uint8Array) => number;
  sentimentThrow: (text: string) => number;
};

describe("quick vs think router", () => {
  it("keeps greetings and simple facts quick", () => {
    expect(routePace("hey")).toBe("quick");
    expect(routePace("what's 2+2")).toBe("quick");
    expect(routePace("thanks")).toBe("quick");
  });

  it("sends why/how/compare and long asks to think", () => {
    expect(routePace("why is the sky blue?")).toBe("think");
    expect(routePace("compare paying off a loan versus investing")).toBe("think");
    expect(routePace("Should I pay off my car loan early?")).toBe("think");
  });
});

describe("short answer note", () => {
  it("asks for one or two sentences and keeps both sides", () => {
    expect(SHORT_ANSWER_NOTE).toMatch(/one or two sentences/);
    expect(SHORT_ANSWER_NOTE).toMatch(/both sides/);
    expect(SHORT_ANSWER_NOTE).toMatch(/Honesty/);
  });
});

describe("conversational turns", () => {
  it("alternates Henad then Nous up to the debate cap", () => {
    expect(MAX_DEBATE_TURNS).toBe(8);
    expect(conversationHosts("henad")).toEqual([
      "henad",
      "cohost",
      "henad",
      "cohost",
      "henad",
      "cohost",
      "henad",
      "cohost",
    ]);
    expect(conversationOpenerBrief()).toMatch(/one or two/i);
    expect(conversationFollowBrief("cohost", [{ host: "henad", text: "Pay the loan." }])).toContain("Pay the loan.");
    expect(conversationFollowBrief("cohost", [{ host: "henad", text: "Pay the loan." }])).toContain("Henad said:");
    expect(conversationFollowBrief("cohost", [{ host: "henad", text: "Pay the loan." }])).toMatch(/deadpan/i);
    expect(conversationFollowBrief("henad", [{ host: "cohost", text: "Keep a cushion." }])).toMatch(/bold and funny/i);
    expect(conversationFollowBrief("cohost", [{ host: "cohost", text: "Keep a cushion." }])).toContain("You said:");
    expect(conversationFollowBrief("henad", [{ host: "henad", text: "Pay the loan." }])).not.toContain("Henad:");
    expect(parseConversationReply("[SKIP] nothing to add")).toEqual({ skip: true, agree: false, text: "" });
    expect(parseConversationReply("Yeah, and keep a cushion.")).toEqual({
      skip: false,
      agree: false,
      text: "Yeah, and keep a cushion.",
    });
    expect(parseConversationReply("[AGREE] You're right.")).toEqual({
      skip: false,
      agree: true,
      text: "You're right.",
    });
    expect(looksLikeAgreement("You're right.")).toBe(true);
    expect(looksLikeAgreement("You're right, but keep a cushion.")).toBe(false);
  });
});

describe("orb speech-energy physics", () => {
  it("computes RMS and keeps the logo mark from scaling with speech", () => {
    const quiet = new Uint8Array(32).fill(128);
    expect(rmsFromTimeDomain(quiet)).toBe(0);
    const sim = createOrbSim({ reducedMotion: false });
    sim.sample(0, { henad: 0, nous: 0, mic: 0 });
    expect(sim.snapshot().merged).toBe(true);
    expect(sim.snapshot().radius).toBe(0);
    expect(sim.snapshot().speaking).toBe(false);
    expect(sim.snapshot().henad.x).toBeLessThan(0);
    expect(sim.snapshot().nous.x).toBeGreaterThan(0);
    const idleSwirl = sim.snapshot().swirl;
    sim.sample(40, { henad: 0.8, nous: 0, mic: 0 });
    sim.sample(80, { henad: 0.9, nous: 0, mic: 0 });
    expect(sim.snapshot().speaking).toBe(true);
    expect(sim.snapshot().henadAmp).toBeGreaterThan(0.7);
    expect(sim.snapshot().nousAmp).toBe(0);
    expect(sim.snapshot().radius).toBe(0);
    expect(sim.snapshot().swirl).toBeGreaterThan(idleSwirl);
    for (let t = 120; t <= 400; t += 40) sim.sample(t, { henad: 0.95, nous: 0.2, mic: 0 });
    expect(sim.snapshot().henadAmp).toBeGreaterThan(0.9);
    expect(sim.snapshot().nousAmp).toBeGreaterThan(0.1);
    expect(sim.snapshot().radius).toBe(0);
    for (let t = 440; t <= 2000; t += 40) sim.sample(t, { henad: 0.9, nous: 0.9, mic: 0 });
    expect(sim.snapshot().henadAmp).toBeGreaterThan(0.8);
    expect(sim.snapshot().nousAmp).toBeGreaterThan(0.8);
    expect(sim.snapshot().radius).toBe(0);
    expect(sim.snapshot().henad.x).toBeLessThan(0);
    expect(sim.snapshot().nous.x).toBeGreaterThan(0);
  });

  it("holds the idle swirl still when reduced motion is on", () => {
    const sim = createOrbSim({ reducedMotion: true });
    sim.sample(0, { henad: 0, nous: 0, mic: 0 });
    sim.sample(80, { henad: 0.9, nous: 0.4, mic: 0 });
    expect(sim.snapshot().swirl).toBe(0);
    expect(sim.snapshot().radius).toBe(0);
    expect(sim.snapshot().henadAmp).toBeGreaterThan(0.8);
  });

  it("eases logarithmically and weights hype wider than flat delivery", () => {
    const next = logEase(0, 1, 0.05, 5);
    expect(next).toBeGreaterThan(0);
    expect(next).toBeLessThan(1);
    expect(sentimentThrow("Wow, yes!")).toBeGreaterThan(sentimentThrow("okay"));
  });
});
