import { describe, expect, it } from "vitest";

import { cohostSystemPrompt, cohostUnhingedPrompt } from "../src/agent/hosts";
import { agentSystemPrompt } from "../src/agent/loop";
import { SYSTEM_PROMPT, UNHINGED_PROMPT } from "../src/live/ai";
import { dualSystemPrompt } from "../src/dual/prompts";
import { HENAD_UNHINGED_GILLIS_STYLE, NOUS_UNHINGED_GLASER_STYLE } from "../src/live/unhingedStyle";

const BANNED_PHRASES = ["matching patterns", "from the database", "by design", "generating tokens", "rule-based boundary"];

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

  it("describes the intended delivery of each host", () => {
    expect(NOUS_UNHINGED_GLASER_STYLE).toMatch(/fast, fearless/);
    expect(NOUS_UNHINGED_GLASER_STYLE).toMatch(/bold, self-aware/);
    expect(NOUS_UNHINGED_GLASER_STYLE).toMatch(/punchline/);
    expect(HENAD_UNHINGED_GILLIS_STYLE).toMatch(/laid-back, deadpan/);
    expect(HENAD_UNHINGED_GILLIS_STYLE).toMatch(/low/);
    expect(HENAD_UNHINGED_GILLIS_STYLE).toMatch(/no rambling/);
  });

  it("never lets either host roast the user or guest, and keeps jokes on topics, themselves or each other", () => {
    for (const style of [NOUS_UNHINGED_GLASER_STYLE, HENAD_UNHINGED_GILLIS_STYLE]) {
      expect(style).toContain("never roast, mock or insult the person asking or any guest");
      expect(style).toContain("If they ask you to roast them or their routine");
      expect(style).toContain("roast the thing instead");
      expect(style).toMatch(/only the topic, the situation, yourself as a host .*, or the other host/);
    }
    expect(agentSystemPrompt("unhinged", true, undefined, "cohost")).toContain("never roast, mock or insult the person asking");
    expect(agentSystemPrompt("unhinged", true, undefined, "henad")).toContain("never roast, mock or insult the person asking");
  });

  it("keeps both hosts off their own internals and off real comedians' jokes", () => {
    for (const style of [NOUS_UNHINGED_GLASER_STYLE, HENAD_UNHINGED_GILLIS_STYLE]) {
      expect(style).toContain("Never joke about how you work inside, how you were built, or having no body, senses, soul or feelings");
      expect(style).toContain("never a claimed personal memory");
      expect(style).toContain("Never quote or reuse anyone's real jokes or bits");
      expect(style).toContain("Keep every fact and number exact");
      expect(style).toContain("keep the existing Unhinged limits");
    }
  });

  it("uses none of the avoided stock phrases", () => {
    for (const style of [NOUS_UNHINGED_GLASER_STYLE, HENAD_UNHINGED_GILLIS_STYLE]) {
      for (const phrase of BANNED_PHRASES) expect(style.toLowerCase()).not.toContain(phrase);
    }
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
