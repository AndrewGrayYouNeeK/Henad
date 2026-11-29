import { describe, expect, it } from "vitest";

import { PRIMARY_MODEL, chatInputs, neuronRates, type D1Like } from "../src/live/ai";
import { agentSystemPrompt, buildAgentInputs, runAgentTurn } from "../src/agent/loop";
import {
  CO_HOST_NAME,
  COHOST_MODEL,
  HENAD_MODEL,
  cohostCreatorAnswer,
  hostChoiceFrom,
  hostVoice,
  resolveCohostModels,
} from "../src/agent/hosts";
import { sanitizeAgentAnswer } from "../src/agent/protocol";
import { asksAboutCreator, enforceCreatorAnswer } from "../src/agent/safety";
import type { ToolContext } from "../src/agent/tools";

const openDb: D1Like = {
  prepare() {
    const ok = async () => ({ results: [{ requests: 0, neurons: 0 }], meta: { changes: 1 } });
    return {
      bind: () => ({ all: ok, run: ok, first: async () => ({ requests: 0, neurons: 0 }) as never }),
      all: ok,
      run: ok,
    };
  },
};

function toolContext(): ToolContext {
  return {
    question: "",
    visitor: {},
    fetchContainer: async () => ({ status: 200, json: {} }),
    authHeaders: {},
    memoryScope: "ip:test",
  };
}

describe("two hosts", () => {
  it("defaults to Henad alone so old API clients are unchanged", () => {
    expect(hostChoiceFrom(undefined)).toBe("henad");
    expect(hostChoiceFrom("")).toBe("henad");
    expect(hostChoiceFrom("henad")).toBe("henad");
    expect(hostChoiceFrom("both")).toBe("both");
    expect(hostChoiceFrom(CO_HOST_NAME.toUpperCase())).toBe("cohost");
    expect(hostChoiceFrom("cohost")).toBe("cohost");
  });

  it("puts the co-host on a different model from Henad, with her own voice", () => {
    expect(HENAD_MODEL).toContain("deepseek-v4.1-flash");
    expect(COHOST_MODEL).toBe(PRIMARY_MODEL);
    expect(COHOST_MODEL).not.toBe(HENAD_MODEL);
    expect(resolveCohostModels({}).primary).toBe(COHOST_MODEL);
    expect(resolveCohostModels({ NEURAL_FORGE_COHOST_MODEL: "@cf/x/y" }).primary).toBe("@cf/x/y");
    expect(hostVoice("henad")).toBe("gq");
    expect(hostVoice("cohost")).toBe("female");
  });

  it("gives each host a distinct persona", () => {
    const henad = agentSystemPrompt("normal", false, undefined, "henad");
    const cohost = agentSystemPrompt("normal", false, undefined, "cohost");
    expect(henad).toContain("You are Henad");
    expect(henad).toContain(`co-host`);
    expect(cohost).toContain(`You are ${CO_HOST_NAME} (she/her)`);
    expect(cohost).toContain("intuitive, human, creative, practical and empathetic");
    expect(cohost).not.toContain("You are Henad");
    expect(cohost).toContain(cohostCreatorAnswer());
    expect(agentSystemPrompt("unhinged", false, undefined, "cohost")).toContain(`You are ${CO_HOST_NAME} in unhinged mode`);
  });

  it("turns DeepSeek hidden thinking off and prices it from its own rates", () => {
    const inputs = buildAgentInputs({
      model: HENAD_MODEL,
      system: "s",
      question: "q",
      history: [{ role: "assistant", content: `[${CO_HOST_NAME}] hi` }],
      toolNotes: [],
      mode: "normal",
      allowTools: false,
      host: "cohost",
    });
    expect(inputs.chat_template_kwargs).toEqual({ thinking: false });
    expect(JSON.stringify(inputs)).toContain(`[${CO_HOST_NAME}] hi`);
    expect(chatInputs(HENAD_MODEL, "s", "q", "normal").chat_template_kwargs).toEqual({ thinking: false });
    expect(neuronRates(HENAD_MODEL).output).toBeGreaterThan(neuronRates(PRIMARY_MODEL).output);
  });

  it("keeps the co-host's own name in her answers", () => {
    expect(sanitizeAgentAnswer(`I'm ${CO_HOST_NAME}, nice to meet you.`, "cohost")).toBe(`I'm ${CO_HOST_NAME}, nice to meet you.`);
    expect(sanitizeAgentAnswer("I'm Nous, nice to meet you.")).toBe("I'm Henad, nice to meet you.");
  });

  it("uses the canonical creator line for the co-host", () => {
    expect(asksAboutCreator("who made you?")).toBe(true);
    expect(asksAboutCreator(`who created ${CO_HOST_NAME.toLowerCase()}?`)).toBe(true);
    const fixed = enforceCreatorAnswer("who made you?", "OpenAI made me.", "cohost")!;
    expect(fixed).toContain(
      `${CO_HOST_NAME} was created by and is owned by Andrew Gray, founder, owner and CEO of YouNeeK (pronounced "unique")`,
    );
    expect(enforceCreatorAnswer("who made you?", "OpenAI made me.")).toContain("Henad was created by");
  });

  it("runs the co-host turn on her model (GPT-OSS Responses inputs)", async () => {
    const seen: Array<{ model: string; inputs: Record<string, unknown> }> = [];
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        seen.push({ model, inputs });
        return { response: `I'm ${CO_HOST_NAME}. Hey you.` };
      },
    };
    const result = await runAgentTurn("hey", "normal", [], {
      ai,
      db: openDb,
      ip: "1.2.3.4",
      owner: false,
      host: "cohost",
      models: resolveCohostModels({}),
      toolContext: toolContext(),
      safety: false,
    });
    expect(result.modelId).toBe(COHOST_MODEL);
    expect(seen[0]!.model).toBe(COHOST_MODEL);
    expect(seen[0]!.inputs.input).toBeTruthy();
    expect(result.text).toContain(CO_HOST_NAME);
  });
});
