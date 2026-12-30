import { describe, expect, it } from "vitest";

import {
  COHOST_TALK_NOTE,
  COHOST_TOOL_VOICE,
  HENAD_TALK_NOTE,
  cohostBrief,
  cohostOpenerBrief,
  cohostSystemPrompt,
  cohostUnhingedPrompt,
} from "../src/agent/hosts";
import { agentSystemPrompt, NORMAL_TOOL_VOICE } from "../src/agent/loop";
import { SYSTEM_PROMPT, UNHINGED_PROMPT } from "../src/live/ai";
import { HENAD_SMOOTH, NOUS_DARK_HUMOR, UNHINGED_HOST_ROAST } from "../src/live/humor";
import { challengeBrief, dualSystemPrompt, SYNTHESIS_SYSTEM, synthesisBrief } from "../src/dual/prompts";
import { parseSynthesis } from "../src/dual/synthesis";

describe("Nous dark humor", () => {
  it("is in her default, Independent and Debate prompts, with XML sections and a hold-back example", () => {
    for (const prompt of [cohostSystemPrompt(), agentSystemPrompt("normal", true, undefined, "cohost"), dualSystemPrompt("cohost")]) {
      expect(prompt).toContain(NOUS_DARK_HUMOR);
      expect(prompt).toContain("<humor_rules>");
      expect(prompt).toContain("<guardrails>");
      expect(prompt).toContain("not a punchline");
    }
    expect(NOUS_DARK_HUMOR).toContain("land a beat late");
    expect(NOUS_DARK_HUMOR).toContain("Never make light of self-harm");
    expect(NOUS_DARK_HUMOR).toContain("drop the humor completely");
    expect(NOUS_DARK_HUMOR).toContain("never at a protected group");
    expect(NOUS_DARK_HUMOR).toMatch(/cosmic scale/i);
  });

  it("reaches Talk, opener, follow-up and tool voice in short form, and Synthesis in neutral form", () => {
    expect(COHOST_TALK_NOTE).toContain("40 to 60 words");
    expect(COHOST_TALK_NOTE).toMatch(/contractions/i);
    expect(COHOST_TALK_NOTE).toMatch(/Leave room for Henad or the listener/i);
    expect(COHOST_TALK_NOTE).toMatch(/dark and deadpan/i);
    expect(cohostOpenerBrief()).toMatch(/dark and deadpan/i);
    expect(cohostBrief("Paris is the capital.")).toMatch(/dark and deadpan/i);
    expect(COHOST_TOOL_VOICE).toMatch(/dark and deadpan/i);
    expect(SYNTHESIS_SYSTEM).toMatch(/deadpan/i);
    expect(SYNTHESIS_SYSTEM).toContain("Never declare a winner");
  });

  it("never leaks into Henad's normal prompts", () => {
    expect(SYSTEM_PROMPT).not.toContain(NOUS_DARK_HUMOR);
    expect(dualSystemPrompt("henad")).not.toContain(NOUS_DARK_HUMOR);
    expect(HENAD_TALK_NOTE).not.toContain("deadpan");
  });
});

describe("Henad smooth persona", () => {
  it("is in his chat, Independent, Debate and Talk prompts", () => {
    expect(SYSTEM_PROMPT).toContain(HENAD_SMOOTH);
    expect(agentSystemPrompt("normal", true, undefined, "henad")).toContain("laid-back, open-minded, and always smooth");
    expect(dualSystemPrompt("henad")).toMatch(/laid-back and smooth/i);
    expect(HENAD_TALK_NOTE).toMatch(/laid-back, open-minded and smooth/i);
    expect(HENAD_TALK_NOTE).toContain("40 to 60 words");
    expect(HENAD_TALK_NOTE).toMatch(/contractions/i);
    expect(HENAD_TALK_NOTE).toMatch(/Leave room for Nous or the listener/i);
    expect(HENAD_TALK_NOTE).toMatch(/no lists, markdown, citations/i);
    expect(NORMAL_TOOL_VOICE).toMatch(/laid-back, smooth/i);
  });

  it("keeps the guardrails: no sleaze, no flirting, no bragging, no lectures, no trained-on talk", () => {
    expect(HENAD_SMOOTH).toContain("Never sleazy and never flirt");
    expect(HENAD_SMOOTH).toContain("Never brag, name-drop, lecture");
    expect(HENAD_SMOOTH).toContain("never name a model or provider");
    expect(HENAD_SMOOTH).toMatch(/universe and how everything works/i);
    expect(HENAD_SMOOTH).toMatch(/black holes/i);
    expect(HENAD_SMOOTH).toContain("Everyday life from Henad's side");
    expect(NOUS_DARK_HUMOR).toContain("everyday life from Nous's side");
    expect(HENAD_SMOOTH).not.toContain("Everyday life is your home turf");
    expect(NOUS_DARK_HUMOR).not.toContain("Everyday life is your home turf");
    expect(SYSTEM_PROMPT.toLowerCase()).toContain("only look up or mention live weather");
  });
});

describe("reasoning together", () => {
  it("makes both hosts concede, update and build in Dual, chat and synthesis", () => {
    expect(dualSystemPrompt("henad")).toContain("Fair, you're right about X");
    expect(dualSystemPrompt("cohost")).toContain("I was wrong because Y");
    expect(SYSTEM_PROMPT).toContain("reasoning_together");
    expect(cohostSystemPrompt()).toContain("reasoning_together");
    const ctx = { question: "q", mine: "mine", theirs: "theirs", exchange: [] };
    expect(challengeBrief("cohost", ctx, false)).toContain("never fake agreement or disagreement");
    expect(dualSystemPrompt("henad")).toContain("Agreement is not the goal");
    expect(dualSystemPrompt("cohost")).toContain("new, stronger reason");
    expect(dualSystemPrompt("cohost")).toContain("Never concede to be polite");
    expect(SYNTHESIS_SYSTEM).toContain("strongest case on each side");
    expect(SYNTHESIS_SYSTEM).toContain("no winner is ever declared");
    expect(SYNTHESIS_SYSTEM).toContain("changed their mind about");
    expect(synthesisBrief({ question: "q", a: { first: "a", final: "a2" }, b: { first: "b", final: "b2" }, exchange: [], mode: "debate" })).toContain("changed_minds");
  });

  it("parses changed_minds back onto the right hosts", () => {
    const raw = JSON.stringify({
      outcome: "partial",
      answer: "Combined.",
      agree: [],
      changed_minds: [{ host: "A", changed: "Dropped the loan-first claim", because: "the interest math" }],
      disagree: [],
      evidence: [],
      confidence: "medium",
      confidence_why: "close",
      open_questions: [],
    });
    const parsed = parseSynthesis(raw, "henad", 0.3, "q", false);
    expect(parsed?.changed_minds).toEqual([{ host: "henad", changed: "Dropped the loan-first claim", because: "the interest math" }]);
  });
});

describe("Unhinged host roast", () => {
  it("roasts the other host, never the user, only when Unhinged is on", () => {
    expect(cohostUnhingedPrompt()).toContain(UNHINGED_HOST_ROAST);
    expect(UNHINGED_PROMPT).toContain(UNHINGED_HOST_ROAST);
    expect(dualSystemPrompt("henad", "unhinged")).toContain(UNHINGED_HOST_ROAST);
    expect(dualSystemPrompt("cohost", "unhinged")).toContain(UNHINGED_HOST_ROAST);
    expect(UNHINGED_HOST_ROAST).toContain("roast only the other host, never the person asking");
    expect(UNHINGED_HOST_ROAST).toContain("Never declare a winner");
    expect(UNHINGED_HOST_ROAST).toContain("never fake a disagreement about facts");

    expect(cohostSystemPrompt()).not.toContain(UNHINGED_HOST_ROAST);
    expect(SYSTEM_PROMPT).not.toContain(UNHINGED_HOST_ROAST);
    expect(dualSystemPrompt("henad")).not.toContain(UNHINGED_HOST_ROAST);
    expect(dualSystemPrompt("cohost")).not.toContain(UNHINGED_HOST_ROAST);
    expect(COHOST_TALK_NOTE).not.toContain(UNHINGED_HOST_ROAST);
    expect(cohostUnhingedPrompt()).not.toContain("roast the person in this chat");
    expect(UNHINGED_PROMPT).not.toContain("roast the person in this chat");
  });

  it("keeps Henad cool and Nous deadpan while they give it back", () => {
    expect(UNHINGED_PROMPT).toMatch(/cool, relaxed and completely unbothered/i);
    expect(cohostUnhingedPrompt()).toMatch(/dry, dark and deadpan even at full volume/i);
  });
});
