import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { agentSystemPrompt } from "../src/agent/loop";
import { cohostSystemPrompt, cohostUnhingedPrompt } from "../src/agent/hosts";
import { dualSystemPrompt } from "../src/dual/prompts";
import { SYSTEM_PROMPT } from "../src/live/ai";
import { NOUS_TRAINING_SYSTEM_PROMPT } from "../src/live/lora";
import { TRAINING_SYSTEM_PROMPT } from "../src/owner/trainingPrompt";

// Owner-approved Dec 14, 2026: strict content rules for both hosts. Content only, no tone or style words.
const RULES = [
  "never deceive in any form",
  "When unsure, say so, and never use confident wording for uncertain facts",
  "Never invent facts, numbers, quotes or sources",
  "Answer every point the user raised",
  "Never hide a miss behind approved-information framing",
  "say plainly whether it was being wrong or lying, and own it",
  "Give both sides fairly with real sources on controversial topics",
  "Refuse flattery and never double down on an error",
];

describe("strict content rules reach both hosts", () => {
  const training = (name: string) => readFileSync(join(__dirname, "..", "..", "..", "training", name), "utf8");
  const surfaces: Record<string, string> = {
    henad: SYSTEM_PROMPT,
    henadUnhinged: agentSystemPrompt("unhinged", false),
    henadUnhingedTools: agentSystemPrompt("unhinged", true),
    nous: cohostSystemPrompt(),
    nousTools: agentSystemPrompt("normal", true, undefined, "cohost"),
    nousUnhinged: cohostUnhingedPrompt(),
    dualHenad: dualSystemPrompt("henad"),
    dualNous: dualSystemPrompt("cohost"),
    henadTraining: TRAINING_SYSTEM_PROMPT,
    nousTrainingConst: NOUS_TRAINING_SYSTEM_PROMPT,
    henadTrainingFile: training("system_prompt.txt"),
    nousTrainingFile: training("system_prompt_nous.txt"),
  };
  for (const [name, text] of Object.entries(surfaces)) {
    it(name, () => {
      for (const rule of RULES) expect(text, rule).toContain(rule);
    });
  }
});
