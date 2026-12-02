import { describe, expect, it } from "vitest";
import { asksHowItWorks, NO_TRAINING_TALK, scrubTrainingTalk } from "../src/live/humor";
import { SYSTEM_PROMPT } from "../src/live/ai";
import { cohostSystemPrompt, cohostUnhingedPrompt, hostIdentityInstruction } from "../src/agent/hosts";
import { dualSystemPrompt, SYNTHESIS_SYSTEM } from "../src/dual/prompts";

describe("no training talk", () => {
  it("is in every host prompt", () => {
    const prompts: Record<string, string> = {
      henad: SYSTEM_PROMPT,
      nous: cohostSystemPrompt(),
      nousUnhinged: cohostUnhingedPrompt(),
      dualHenad: dualSystemPrompt("henad"),
      dualNous: dualSystemPrompt("cohost"),
      synthesis: SYNTHESIS_SYSTEM,
      idHenad: hostIdentityInstruction("henad"),
      idNous: hostIdentityInstruction("cohost"),
    };
    for (const [name, text] of Object.entries(prompts)) expect(text, name).toContain(NO_TRAINING_TALK);
  });

  it("does not hand the hosts a list of model names to talk about", () => {
    for (const text of [hostIdentityInstruction("henad"), hostIdentityInstruction("cohost")]) {
      expect(text).not.toMatch(/llama|gemma|deepseek|qwen|glm|gpt/i);
    }
  });

  it("drops volunteered training talk but keeps the answer", () => {
    const text = "Python reads cleanly and runs everywhere. I was trained on a lot of code, so I lean on what I've seen. Start with it.";
    const out = scrubTrainingTalk("Python or JavaScript first?", text);
    expect(out).toBe("Python reads cleanly and runs everywhere. Start with it.");
    expect(scrubTrainingTalk("flour went up 20 percent", "Raise prices a bit. In my training data, bakers did that.")).toBe("Raise prices a bit.");
  });

  it("leaves it alone when asked how they work, and never empties a reply", () => {
    const text = "Mostly I check live sources. I was trained on text too.";
    expect(asksHowItWorks("How do you know what you know?")).toBe(true);
    expect(asksHowItWorks("what were you trained on")).toBe(true);
    expect(scrubTrainingTalk("How do you know what you know?", text)).toBe(text);
    expect(scrubTrainingTalk("hi", "I was trained on data.")).toBe("I was trained on data.");
    expect(asksHowItWorks("Should I rent or buy?")).toBe(false);
  });
});
