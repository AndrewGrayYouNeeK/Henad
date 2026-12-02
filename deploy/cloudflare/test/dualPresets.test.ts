import { describe, expect, it } from "vitest";

import { DUAL_PRESET_ORDER, DUAL_PRESETS, presetFrom } from "../src/dual/presets";
import { dualSystemPrompt, initialBrief, synthesisBrief } from "../src/dual/prompts";
import { parseSynthesis, unAnonymize } from "../src/dual/synthesis";
import { clampRounds, runDual, type DualDeps, type DualEvent } from "../src/dual/orchestrator";
import type { AgentTurnResult } from "../src/agent/loop";

const MODEL_NAME = /qwen|glm|gemma|gpt-oss|llama|deepseek|zhipu|workers ai|cloudflare|openai/i;

describe("Dual Thinking mode presets", () => {
  it("has all ten modes, each with roles for both hosts and a highlight", () => {
    expect(DUAL_PRESET_ORDER).toHaveLength(10);
    for (const id of DUAL_PRESET_ORDER) {
      const p = DUAL_PRESETS[id];
      expect(p.id).toBe(id);
      expect(["debate", "collaborative"]).toContain(p.base);
      expect(p.roles.henad.length).toBeGreaterThan(20);
      expect(p.roles.cohost.length).toBeGreaterThan(20);
      expect(p.highlight.title).toBeTruthy();
      expect(`${p.label} ${p.blurb} ${p.roles.henad} ${p.roles.cohost} ${p.synthesisFocus}`).not.toMatch(MODEL_NAME);
    }
  });

  it("maps request values to presets and ignores junk", () => {
    expect(presetFrom("prediction")?.base).toBe("debate");
    expect(presetFrom("What-If")?.id).toBe("what_if");
    expect(presetFrom("code review")?.id).toBe("code_review");
    expect(presetFrom("debate")).toBeNull();
    expect(presetFrom("__proto__")).toBeNull();
    expect(presetFrom(42)).toBeNull();
  });

  it("puts the preset role into the prompts and keeps the no-jokes rule", () => {
    const p = DUAL_PRESETS.security;
    expect(dualSystemPrompt("henad", "normal", p)).toContain("attacker");
    expect(dualSystemPrompt("cohost", "normal", p)).toContain("defender");
    expect(dualSystemPrompt("henad", "normal", p)).toMatch(/joke/i);
    expect(initialBrief("cohost", DUAL_PRESETS.voice)).toContain("70 words");
    expect(initialBrief("henad", DUAL_PRESETS.prediction)).toMatch(/probability/i);
    expect(initialBrief("henad", DUAL_PRESETS.debate_room)).toMatch(/side you are arguing/i);
    const brief = synthesisBrief({
      question: "Is my login page safe?",
      a: { first: "x", final: "y" },
      b: { first: "x", final: "y" },
      exchange: [],
      mode: "debate",
      preset: p,
      roles: { a: "Attacker's view", b: "Defender's view" },
    });
    expect(brief).toContain('"title":"Risk report"');
    expect(brief).toContain("A's role: Attacker's view");
  });

  it("parses the highlight block and maps A/B back to the hosts", () => {
    const raw = JSON.stringify({
      outcome: "partial",
      answer: "About even odds.",
      highlight: {
        title: "Forecast",
        rows: [
          { label: "A", value: "40% by 2028" },
          { label: "B", value: "55% by 2028" },
          { label: "Combined", value: "40-55%, B's base rate anchors it" },
        ],
      },
    });
    const s = parseSynthesis(raw, "cohost", 0.2, "q", false);
    expect(s?.highlight?.title).toBe("Forecast");
    expect(s?.highlight?.rows[0]).toEqual({ label: "Nous", value: "40% by 2028" });
    expect(s?.highlight?.rows[1]).toEqual({ label: "Henad™", value: "55% by 2028" });
    expect(s?.highlight?.rows[2]?.value).toContain("Henad™'s base rate");
    expect(parseSynthesis(JSON.stringify({ outcome: "partial", answer: "ok" }), "henad", 0.2, "q", false)?.highlight).toBeUndefined();
  });

  it("puts host names back when the synthesis talks about A and B", () => {
    expect(unAnonymize("A sees the ban as a gamble, while B focuses on exemptions.", "cohost")).toBe(
      "Nous sees the ban as a gamble, while Henad™ focuses on exemptions.",
    );
    expect(unAnonymize("A and B agree it's fragile. B's point stands.", "henad")).toBe("Henad™ and Nous agree it's fragile. Nous's point stands.");
    expect(unAnonymize("A food truck is a smart start.", "henad")).toBe("A food truck is a smart start.");
    expect(unAnonymize("Plan B is to rent.", "henad")).toBe("Plan B is to rent.");
  });

  it("merges a highlight sent as a second object, even when cut off", () => {
    const raw = '{"outcome":"partial","answer":"Coin flip."}\n{"highlight":{"title":"Forecast","rows":[{"label":"A","value":"35%"},{"label":"Watch for","value":"a fatal cr';
    const s = parseSynthesis(raw, "henad", 0.2, "q", false);
    expect(s?.answer).toBe("Coin flip.");
    expect(s?.highlight?.rows[0]).toEqual({ label: "Henad™", value: "35%" });
  });

  it("runs a preset through the same engine and caps", async () => {
    const events: DualEvent[] = [];
    const systems: string[] = [];
    let synthBrief = "";
    const t = (text: string): AgentTurnResult => ({ text, modelId: "m", neurons: 40, toolsUsed: [], voiceResting: false, voiceMessage: null });
    const preset = DUAL_PRESETS.verdict;
    const deps: DualDeps = {
      mode: preset.base,
      preset,
      chatMode: "normal",
      question: "Should I quit my job to start a bakery?",
      maxRounds: clampRounds(preset.base, 9, false),
      primaryModels: { henad: "m", cohost: "m" },
      initial: async (host) => t(host === "henad" ? "Don't, the margins are brutal." : "Do it, but keep a runway."),
      call: async (who, system, content) => {
        if (who === "synthesis") {
          synthBrief = content;
          return { text: '{"outcome":"partial","answer":"Keep the job for now.","highlight":{"title":"Verdict","rows":[{"label":"Ruling","value":"Not yet"}]}}', modelId: "m", primaryModel: "m", fallbackUsed: false, neurons: 20, tokensIn: 1, tokensOut: 1, latencyMs: 1 };
        }
        systems.push(system);
        return { text: `Point. @@{"severity":"major","targets":[{"quote":"x","why":"y"}],"stance":"holding","final":"f"}`, modelId: "m", primaryModel: "m", fallbackUsed: false, neurons: 20, tokensIn: 1, tokensOut: 50, latencyMs: 1 };
      },
      divergence: async () => ({ score: 0.4, similarity: 0.6, crossed: true, method: "embedding", neurons: 1 }),
      emit: async (e) => {
        events.push(e);
      },
      random: () => 0.1,
    };
    const run = await runDual(deps);
    expect(run.preset).toBe("verdict");
    expect(run.rounds).toBeLessThanOrEqual(2);
    expect(systems.some((s) => s.includes("case against"))).toBe(true);
    expect(synthBrief).toContain("The Final Verdict");
    expect(run.synthesis?.highlight?.rows[0]).toEqual({ label: "Ruling", value: "Not yet" });
  });

  it("code review still runs a revision when the first takes already match", async () => {
    const preset = DUAL_PRESETS.code_review;
    const t = (text: string): AgentTurnResult => ({ text, modelId: "m", neurons: 40, toolsUsed: [], voiceResting: false, voiceMessage: null });
    const run = await runDual({
      mode: preset.base,
      preset,
      chatMode: "normal",
      question: "Is this code ready?",
      maxRounds: 1,
      primaryModels: { henad: "m", cohost: "m" },
      initial: async () => t("No. Empty lists crash it."),
      call: async (who) => {
        if (who === "synthesis") {
          return { text: '{"outcome":"agreement","answer":"Guard empty lists.","highlight":{"title":"Review","rows":[{"label":"Must fix","value":"empty list"}]}}', modelId: "m", primaryModel: "m", fallbackUsed: false, neurons: 20, tokensIn: 1, tokensOut: 1, latencyMs: 1 };
        }
        return { text: 'Fix it this way. @@{"stance":"revised","final":"Guard empty lists."}', modelId: "m", primaryModel: "m", fallbackUsed: false, neurons: 20, tokensIn: 1, tokensOut: 50, latencyMs: 1 };
      },
      divergence: async () => ({ score: 0.05, similarity: 0.95, crossed: false, method: "embedding", neurons: 1 }),
      emit: async () => undefined,
      random: () => 0.1,
    });
    expect(run.stoppedBecause).not.toBe("already_agree");
    expect(run.rounds).toBe(1);
  });
});
