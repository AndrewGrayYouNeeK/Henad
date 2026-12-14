import { describe, expect, it } from "vitest";

import { cohostSystemPrompt, cohostUnhingedPrompt } from "../src/agent/hosts";
import { agentSystemPrompt } from "../src/agent/loop";
import { SYSTEM_PROMPT, UNHINGED_PROMPT } from "../src/live/ai";
import { dualSystemPrompt } from "../src/dual/prompts";
import { HENAD_UNHINGED_GILLIS_STYLE, NOUS_UNHINGED_GLASER_STYLE } from "../src/live/unhingedStyle";

describe("Unhinged-only comedy styles (Dec 14, 2026)", () => {
  it("gives Nous the Nikki Glaser style in Unhinged mode only", () => {
    expect(cohostUnhingedPrompt()).toContain(NOUS_UNHINGED_GLASER_STYLE);
    expect(agentSystemPrompt("unhinged", true, undefined, "cohost")).toContain("in the style of Nikki Glaser");
    expect(agentSystemPrompt("unhinged", false, undefined, "cohost")).toContain("in the style of Nikki Glaser");
    expect(cohostSystemPrompt()).not.toContain("Glaser");
    expect(agentSystemPrompt("normal", true, undefined, "cohost")).not.toContain("Glaser");
    expect(agentSystemPrompt("normal", false, undefined, "cohost")).not.toContain("Glaser");
    // Henad never gets Nous's style.
    expect(agentSystemPrompt("unhinged", true, undefined, "henad")).not.toContain("Glaser");
  });

  it("gives Henad the Shane Gillis style in Unhinged mode only", () => {
    // UNHINGED_PROMPT itself stays hash-locked; the style rides after it in agentSystemPrompt.
    expect(UNHINGED_PROMPT).not.toContain("Gillis");
    expect(agentSystemPrompt("unhinged", true, undefined, "henad")).toContain("in the style of Shane Gillis");
    expect(agentSystemPrompt("unhinged", false, undefined, "henad")).toContain("in the style of Shane Gillis");
    expect(SYSTEM_PROMPT).not.toContain("Gillis");
    expect(agentSystemPrompt("normal", true, undefined, "henad")).not.toContain("Gillis");
    expect(agentSystemPrompt("normal", false, undefined, "henad")).not.toContain("Gillis");
    // Nous never gets Henad's style.
    expect(agentSystemPrompt("unhinged", true, undefined, "cohost")).not.toContain("Gillis");
  });

  it("leaves Dual Thinking prompts untouched", () => {
    for (const host of ["henad", "cohost"] as const) {
      for (const mode of ["normal", "unhinged"] as const) {
        expect(dualSystemPrompt(host, mode)).not.toContain("Glaser");
        expect(dualSystemPrompt(host, mode)).not.toContain("Gillis");
      }
    }
  });

  it("keeps the existing Unhinged content and honesty rules", () => {
    expect(cohostUnhingedPrompt()).toContain("Every reply must cuss a lot");
    expect(UNHINGED_PROMPT).toContain("Every reply must cuss a lot");
    expect(cohostUnhingedPrompt()).toContain("Honesty is a hard rule");
    expect(agentSystemPrompt("unhinged", true, undefined, "henad")).toContain("Honesty is a hard rule");
  });
});
