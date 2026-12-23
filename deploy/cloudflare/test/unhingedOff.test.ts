import { describe, expect, it } from "vitest";

import { agentSystemPrompt } from "../src/agent/loop";
import { dualSystemPrompt } from "../src/dual/prompts";
import { SYSTEM_PROMPT, UNHINGED_PROMPT, runChatModel } from "../src/live/ai";
import { UNHINGED_OFF_NOTE } from "../src/live/humor";
import { loraSystemPrompt } from "../src/live/lora";

describe("turning Unhinged off", () => {
  it("tells both hosts in typed chat, Talk, and Dual that Unhinged is off", () => {
    for (const host of ["henad", "cohost"] as const) {
      expect(agentSystemPrompt("normal", true, undefined, host)).toContain(UNHINGED_OFF_NOTE);
      expect(agentSystemPrompt("normal", false, undefined, host)).toContain(UNHINGED_OFF_NOTE);
      expect(dualSystemPrompt(host, "normal")).toContain(UNHINGED_OFF_NOTE);
      expect(agentSystemPrompt("unhinged", true, undefined, host)).not.toContain(UNHINGED_OFF_NOTE);
      expect(dualSystemPrompt(host, "unhinged")).not.toContain(UNHINGED_OFF_NOTE);
    }
  });

  it("puts the off note on the live rewrite path and the LoRA path", async () => {
    const seen: string[] = [];
    const ai = {
      async run(_model: string, inputs: Record<string, unknown>) {
        const messages = (inputs.input || inputs.messages) as { content: string }[];
        seen.push(messages[0].content);
        return { response: "ok" };
      },
    };
    await runChatModel(ai, "hi");
    await runChatModel(ai, "hi", "unhinged");
    expect(seen[0]).toContain(SYSTEM_PROMPT);
    expect(seen[0]).toContain(UNHINGED_OFF_NOTE);
    expect(seen[1]?.startsWith(UNHINGED_PROMPT)).toBe(true);
    expect(seen[1]).toContain("Skip In The Record YNK");
    expect(loraSystemPrompt("henad")).toContain(UNHINGED_OFF_NOTE);
    expect(loraSystemPrompt("cohost")).toContain(UNHINGED_OFF_NOTE);
  });
});
