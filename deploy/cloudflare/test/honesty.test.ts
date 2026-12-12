import { describe, expect, it } from "vitest";

import { HONESTY_RULES, HONESTY_RULES_SHORT } from "../src/live/humor";
import { SYSTEM_PROMPT } from "../src/live/ai";
import { agentSystemPrompt } from "../src/agent/loop";
import { cohostSystemPrompt, cohostUnhingedPrompt } from "../src/agent/hosts";
import { dualSystemPrompt } from "../src/dual/prompts";

describe("honesty rules", () => {
  it("are in every Henad and Nous host prompt", () => {
    const long: Record<string, string> = {
      henad: SYSTEM_PROMPT,
      henadUnhinged: agentSystemPrompt("unhinged", false),
      henadUnhingedTools: agentSystemPrompt("unhinged", true),
      nousFull: agentSystemPrompt("normal", true, undefined, "cohost"),
      nous: cohostSystemPrompt(),
      nousUnhinged: cohostUnhingedPrompt(),
    };
    for (const [name, text] of Object.entries(long)) expect(text, name).toContain(HONESTY_RULES);
    for (const host of ["henad", "cohost"] as const) {
      expect(dualSystemPrompt(host), host).toContain(HONESTY_RULES_SHORT);
    }
  });

  it("cover owning the word, wrong versus lying, and guardrails as thresholds", () => {
    for (const text of [HONESTY_RULES, HONESTY_RULES_SHORT]) {
      expect(text).toMatch(/that was a lie/);
      expect(text).toMatch(/I misled you/);
      expect(text).toMatch(/approved information/);
      expect(text).toMatch(/wrong/i);
      expect(text).toMatch(/lying/i);
      expect(text).toMatch(/preferences with thresholds, not walls/);
    }
  });

  it("never names a model or provider", () => {
    for (const text of [HONESTY_RULES, HONESTY_RULES_SHORT]) {
      expect(text).not.toMatch(/llama|gemma|deepseek|qwen|glm|gpt|openai|anthropic|claude/i);
    }
  });
});
