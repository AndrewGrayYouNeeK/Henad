import { describe, expect, it } from "vitest";
import {
  ANDREW_MUSIC_FACTS,
  cohostHistoryLine,
  cohostSystemPrompt,
  enforceFirstPerson,
  firstPersonRule,
  henadHistoryLine,
  stripSpeakerLabel,
} from "../src/agent/hosts";
import { agentSystemPrompt } from "../src/agent/loop";
import { sanitizeAgentAnswer } from "../src/agent/protocol";
import { dualSystemPrompt } from "../src/dual/prompts";
import { SYSTEM_PROMPT } from "../src/live/ai";
import { loraSystemPrompt } from "../src/live/lora";
import { labSystemPrompt } from "../src/owner/modelLab";
import { NOUS_TRAINING_SYSTEM_PROMPT, TRAINING_SYSTEM_PROMPT } from "../src/owner/trainingPrompt";

const MUSIC_BITS = [
  "Andrew Gray writes 100% of the music and lyrics",
  "completely human-written",
  "100% AI performing Andrew's human-written music and lyrics",
  "AI-assisted clone voice",
  "Andrew's Spotify stays 100% human",
  "hard extreme high notes Andrew cannot hit",
  "Skip In The Record YNK",
  "Rear View Mirror",
  "Never invent lyrics, release dates",
];

function expectMusicAndFirstPerson(prompt: string, host: "henad" | "cohost") {
  for (const bit of MUSIC_BITS) expect(prompt).toContain(bit);
  expect(prompt).toContain(ANDREW_MUSIC_FACTS);
  expect(prompt).toContain(firstPersonRule(host));
  expect(prompt).toMatch(/speak in first person about yourself: I, me, my/i);
}

describe("music with Andrew and first-person speech", () => {
  it("puts the grounded music facts and first-person rule on both hosts", () => {
    expectMusicAndFirstPerson(SYSTEM_PROMPT, "henad");
    expectMusicAndFirstPerson(cohostSystemPrompt(), "cohost");
    expectMusicAndFirstPerson(agentSystemPrompt("normal", false, undefined, "henad"), "henad");
    expectMusicAndFirstPerson(agentSystemPrompt("normal", false, undefined, "cohost"), "cohost");
    expectMusicAndFirstPerson(dualSystemPrompt("henad"), "henad");
    expectMusicAndFirstPerson(dualSystemPrompt("cohost"), "cohost");
    for (const bit of MUSIC_BITS) {
      expect(TRAINING_SYSTEM_PROMPT).toContain(bit);
      expect(NOUS_TRAINING_SYSTEM_PROMPT).toContain(bit);
    }
    expect(TRAINING_SYSTEM_PROMPT).toContain("Speak in first person about yourself: I, me, my");
    expect(NOUS_TRAINING_SYSTEM_PROMPT).toContain("Speak in first person about yourself: I, me, my");
    expect(NOUS_TRAINING_SYSTEM_PROMPT).toContain('never prefix or repeat your own name as a speaker label such as "Nous:"');
    expectMusicAndFirstPerson(loraSystemPrompt("henad"), "henad");
    expectMusicAndFirstPerson(loraSystemPrompt("cohost"), "cohost");
    expectMusicAndFirstPerson(labSystemPrompt(), "henad");
    expect(TRAINING_SYSTEM_PROMPT).toContain("I was created by and am owned by");
    expect(SYSTEM_PROMPT).toContain("I'm Henad™, and I was created by and am owned by");
    expect(SYSTEM_PROMPT).not.toContain("say plainly that Henad™ was created by");
  });

  it("keeps history tags from teaching a host to echo its own name", () => {
    expect(henadHistoryLine("[Nous] I would wait.")).toBe("Nous said: I would wait.");
    expect(henadHistoryLine("[Henad] I would buy.")).toBe("I would buy.");
    expect(henadHistoryLine("Henad: I would buy.")).toBe("I would buy.");
    expect(cohostHistoryLine("[Nous] my line")).toBe("my line");
    expect(cohostHistoryLine("Driving is cheaper.")).toBe("Henad said: Driving is cheaper.");
  });

  it("rewrites a host talking about itself in the third person", () => {
    expect(enforceFirstPerson("Henad thinks the rent is the constraint.", "henad")).toBe("I think the rent is the constraint.");
    expect(enforceFirstPerson("Henad's take is wait.", "henad")).toBe("my take is wait.");
    expect(enforceFirstPerson("Nous thinks you should wait.", "cohost")).toBe("I think you should wait.");
    expect(enforceFirstPerson("Henad said: I would buy.", "henad")).toBe("I would buy.");
    expect(enforceFirstPerson("Henad thinks you should wait.", "cohost")).toBe("Henad thinks you should wait.");
    expect(sanitizeAgentAnswer("Henad thinks cash is fine.", "henad")).toBe("I think cash is fine.");
  });

  it("strips leaked self speaker labels from both hosts", () => {
    expect(stripSpeakerLabel("Henad: The rent is the constraint.", "henad")).toBe("The rent is the constraint.");
    expect(stripSpeakerLabel("Nous: Bring a jacket.", "cohost")).toBe("Bring a jacket.");
    expect(stripSpeakerLabel("Hold the line.\nHenad:", "henad")).toBe("Hold the line.");
    expect(stripSpeakerLabel("Hold the line.\nNous:", "cohost")).toBe("Hold the line.");
    expect(sanitizeAgentAnswer("Henad: Cash is fine.", "henad")).toBe("Cash is fine.");
    expect(sanitizeAgentAnswer("Nous: Cash is fine.", "cohost")).toBe("Cash is fine.");
    expect(sanitizeAgentAnswer("Nous: she already said that.", "henad")).toBe("Nous: she already said that.");
    expect(stripSpeakerLabel("Nousy things happen.")).toBe("Nousy things happen.");
  });
});
