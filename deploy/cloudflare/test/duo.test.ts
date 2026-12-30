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
    expect(HENAD_MODEL).toBe("@cf/deepseek-ai/deepseek-v4.1-flash-1017");
    expect(COHOST_MODEL).not.toBe(HENAD_MODEL);
    expect(COHOST_MODEL).not.toBe(PRIMARY_MODEL);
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

  it("turns DeepSeek thinking off, keeps Qwen extras for the previous Henad model, and prices DeepSeek from its own rates", () => {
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
    expect(inputs.reasoning_effort).toBe("none");
    expect(inputs.chat_template_kwargs).toEqual({ thinking: false });
    // Her own saved lines reach her untagged; Henad's untagged lines are labelled.
    expect(JSON.stringify(inputs)).toContain('"content":"hi"');
    expect(chatInputs(HENAD_MODEL, "s", "q", "normal")).toMatchObject({
      reasoning_effort: "none",
      chat_template_kwargs: { thinking: false },
    });
    expect(chatInputs(HENAD_MODEL, "s", "q", "normal", "expert")).toMatchObject({
      reasoning_effort: "low",
      chat_template_kwargs: { thinking: true },
    });
    expect(
      buildAgentInputs({
        model: HENAD_MODEL,
        system: "s",
        question: "q",
        history: [],
        toolNotes: [],
        mode: "normal",
        allowTools: false,
        replyMode: "expert",
        talkTurn: true,
      }).chat_template_kwargs,
    ).toEqual({ thinking: false });
    expect(
      buildAgentInputs({
        model: HENAD_MODEL,
        system: "s",
        question: "q",
        history: [],
        toolNotes: [],
        mode: "normal",
        allowTools: false,
        replyMode: "expert",
        liteLane: true,
      }).chat_template_kwargs,
    ).toEqual({ thinking: false });
    expect(chatInputs("@cf/qwen/qwen3.8-27b", "s", "q", "normal")).toMatchObject({
      reasoning_effort: "low",
      chat_template_kwargs: { enable_thinking: false, thinking: false },
    });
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
      `I'm ${CO_HOST_NAME}, Henad's co-host. I was created by and am owned by Andrew Gray, founder, owner and CEO of YouNeeK (pronounced "unique")`,
    );
    expect(enforceCreatorAnswer("who made you?", "OpenAI made me.")).toContain("I was created by and am owned by");
  });

  it("runs the co-host turn on her model with chat-completions inputs", async () => {
    const seen: Array<{ model: string; inputs: Record<string, unknown> }> = [];
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        seen.push({ model, inputs });
        return { choices: [{ message: { content: `I'm ${CO_HOST_NAME}. Hey you.` } }] };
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
    expect(seen[0]!.inputs.messages).toBeTruthy();
    expect(seen[0]!.inputs.reasoning_effort).toBe("low");
    expect(result.text).toContain(CO_HOST_NAME);
  });
});

describe("co-host models and today's date", () => {
  it("uses GLM-4.7 Flash with thinking off and Gemma 4 without thinking", async () => {
    const { chatModelExtras } = await import("../src/live/ai");
    expect(COHOST_MODEL).toBe("@cf/zai-org/glm-4.7-flash");
    expect(resolveCohostModels({}).fallback).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(chatModelExtras(COHOST_MODEL)).toEqual({
      reasoning_effort: "low",
      chat_template_kwargs: { enable_thinking: false, thinking: false },
    });
    expect(chatModelExtras("@cf/zai-org/glm-5.3")).toEqual({ reasoning_effort: "low" });
    expect(chatModelExtras("@cf/google/gemma-4-26b-a4b-it")).toEqual({ chat_template_kwargs: { enable_thinking: false } });
    expect(cohostCreatorAnswer()).toContain("Andrew Gray");
    expect(cohostCreatorAnswer()).not.toMatch(/GLM|Gemma|DeepSeek|Llama/i);
  });

  it("tells the model today's date", async () => {
    const { todayNote } = await import("../src/agent/loop");
    expect(todayNote(new Date("2026-11-29T23:00:00Z"))).toContain("Sunday, November 29, 2026");
  });
});

describe("co-host follows Henad", () => {
  it("reads add / take / skip tags", async () => {
    const { parseCohostReply, cohostBrief, talkModelFor } = await import("../src/agent/hosts");
    expect(parseCohostReply("[SKIP] nothing to add")).toEqual({ mode: "skip", text: "" });
    expect(parseCohostReply("[ADD] Bring a jacket, it drops fast after sunset.")).toEqual({
      mode: "add",
      text: "Bring a jacket, it drops fast after sunset.",
    });
    expect(parseCohostReply("[TAKE]: Honestly, I'd keep the job for now.").mode).toBe("take");
    expect(parseCohostReply("Short untagged note.").mode).toBe("add");
    expect(cohostBrief("Paris is the capital.")).toContain("Paris is the capital.");
    expect(cohostBrief("x")).not.toMatch(/push back|contrast|disagree with him/i);
    expect(talkModelFor("henad", {})).toBeNull();
    expect(talkModelFor("cohost", { NEURAL_FORGE_TALK_MODEL_COHOST: "@cf/google/gemma-4-26b-a4b-it" })).toBe(
      "@cf/google/gemma-4-26b-a4b-it",
    );
  });

  it("never tells the co-host to push back or be contrarian", () => {
    const prompt = agentSystemPrompt("normal", true, undefined, "cohost");
    expect(prompt).not.toMatch(/push ?back|not his echo|DIFFERENT kind/i);
    expect(prompt).toContain("Agreeing with Henad is completely fine");
  });
});

describe("co-host opener", () => {
  it("opens fast on Gemma, falls back to GLM, and briefs Henad with her notes", async () => {
    const { resolveCohostOpenerModels, cohostOpenerBrief, henadOpenerNote, cohostBrief } = await import("../src/agent/hosts");
    expect(resolveCohostOpenerModels({})).toEqual({
      primary: "@cf/google/gemma-4-26b-a4b-it",
      fallback: "@cf/zai-org/glm-4.7-flash",
    });
    expect(cohostOpenerBrief()).toContain("Henad gives the main, full answer");
    expect(henadOpenerNote("They mean Super Bowl LX.")).toContain("They mean Super Bowl LX.");
    expect(cohostBrief("His answer.", "My opener.")).toContain("Never repeat or rephrase your opener.");
  });
});

describe("opener stays short", () => {
  it("keeps at most three sentences in one paragraph", async () => {
    const { trimOpener, COHOST_OPENER_MAX_TOKENS, cohostOpenerBrief } = await import("../src/agent/hosts");
    const long =
      "You're asking if coffee is healthy. Most science says it's a net positive ([Study](https://x.org/a.b)). It depends on you.\n\nHenad is probably already calculating the ratio. More on that soon!";
    expect(trimOpener(long)).toBe(
      "You're asking if coffee is healthy. Most science says it's a net positive ([Study](https://x.org/a.b)). It depends on you.",
    );
    expect(trimOpener("One. Two? Three!")).toBe("One. Two? Three!");
    expect(trimOpener("Costs 3.5 dollars. Fine.")).toBe("Costs 3.5 dollars. Fine.");
    expect(COHOST_OPENER_MAX_TOKENS).toBeLessThanOrEqual(160);
    expect(cohostOpenerBrief()).toMatch(/ONE to THREE short sentences/);
  });

  it("caps output tokens on every opener model call", async () => {
    const { buildAgentInputs } = await import("../src/agent/loop");
    const base = { system: "s", question: "q", history: [], toolNotes: ["note"], mode: "normal" as const, allowTools: true, host: "cohost" as const };
    const gemma = buildAgentInputs({ ...base, model: "@cf/google/gemma-4-26b-a4b-it", maxTokensCap: 140 }) as { max_tokens: number };
    expect(gemma.max_tokens).toBe(140);
    const oss = buildAgentInputs({ ...base, model: "@cf/openai/gpt-oss-120b", maxTokensCap: 140 }) as { max_output_tokens: number };
    expect(oss.max_output_tokens).toBe(140);
    const uncapped = buildAgentInputs({ ...base, model: "@cf/google/gemma-4-26b-a4b-it" }) as { max_tokens: number };
    expect(uncapped.max_tokens).toBeGreaterThan(140);
  });
});

describe("fast Talk models", () => {
  it("are on in wrangler.jsonc: Henad on DeepSeek Flash, Nous on Gemma 4", async () => {
    const { readFileSync } = await import("node:fs");
    const raw = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
    expect(raw).toMatch(/"NEURAL_FORGE_AI_MODEL":\s*"@cf\/deepseek-ai\/deepseek-v4.1-flash-1017"/);
    expect(raw).toMatch(/"NEURAL_FORGE_TALK_MODEL_HENAD":\s*"@cf\/deepseek-ai\/deepseek-v4.1-flash-1017"/);
    expect(raw).toMatch(/"NEURAL_FORGE_TALK_MODEL_COHOST":\s*"@cf\/google\/gemma-4-26b-a4b-it"/);
    expect(raw).toMatch(/"NEURAL_FORGE_AI_FALLBACK_MODEL":\s*"@cf\/openai\/gpt-oss-120b"/);
  });

  it("put the Talk model first and keep a different fallback", async () => {
    const { withTalkModel, talkModelFor, resolveCohostModels, resolveCohostOpenerModels } = await import("../src/agent/hosts");
    const env = {
      NEURAL_FORGE_TALK_MODEL_HENAD: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
      NEURAL_FORGE_TALK_MODEL_COHOST: "@cf/google/gemma-4-26b-a4b-it",
    };
    const henad = { primary: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", fallback: "@cf/openai/gpt-oss-120b" };
    expect(withTalkModel(henad, talkModelFor("henad", env))).toEqual({
      primary: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
      fallback: "@cf/openai/gpt-oss-120b",
    });
    // Her opener already runs on Gemma: the fallback stays GLM, not Gemma twice.
    expect(withTalkModel(resolveCohostOpenerModels({}), talkModelFor("cohost", env))).toEqual({
      primary: "@cf/google/gemma-4-26b-a4b-it",
      fallback: "@cf/zai-org/glm-4.7-flash",
    });
    expect(withTalkModel(resolveCohostModels({}), talkModelFor("cohost", env))).toEqual({
      primary: "@cf/google/gemma-4-26b-a4b-it",
      fallback: "@cf/zai-org/glm-4.7-flash",
    });
    expect(withTalkModel(henad, null)).toBe(henad);
  });
});

describe("follow-up that repeats Henad", () => {
  it("is dropped, while a real addition stays", async () => {
    const { repeatsAnswer } = await import("../src/agent/hosts");
    const henad =
      "The winner of Super Bowl LX was the Seattle Seahawks. According to Wikipedia, they defeated the New England Patriots in Super Bowl LX ([Wikipedia](https://en.wikipedia.org/wiki/List_of_Super_Bowl_champions)). The Seahawks are the reigning champions.";
    expect(
      repeatsAnswer(
        "The Seattle Seahawks won Super Bowl LX by defeating the New England Patriots ([Wikipedia](https://en.wikipedia.org/wiki/List_of_Super_Bowl_champions)). This victory made them the reigning champions.",
        henad,
      ),
    ).toBe(true);
    expect(repeatsAnswer("Fun angle: it was a rematch of Super Bowl XLIX, which Seattle lost on a goal-line interception.", henad)).toBe(false);
  });
});

describe("creator line never names the underlying model", () => {
  it("is the same for every model id", async () => {
    const { henadCreatorAnswer, cohostCreatorAnswer } = await import("../src/agent/hosts");
    const { CREATOR_ANSWER } = await import("../src/agent/safety");
    expect(CREATOR_ANSWER).toBe(
      'I\'m Henad™. I was created by and am owned by Andrew Gray, founder, owner and CEO of YouNeeK (pronounced "unique").',
    );
    expect(henadCreatorAnswer("@cf/meta/llama-3.1-8b-instruct-fp8-fast")).toBe(CREATOR_ANSWER);
    expect(henadCreatorAnswer("@cf/openai/gpt-oss-120b")).toBe(CREATOR_ANSWER);
    expect(cohostCreatorAnswer()).toBe(
      'I\'m Nous, Henad\'s co-host. I was created by and am owned by Andrew Gray, founder, owner and CEO of YouNeeK (pronounced "unique").',
    );
    expect(cohostCreatorAnswer("@cf/google/gemma-4-26b-a4b-it")).toBe(cohostCreatorAnswer());
    expect(CREATOR_ANSWER + cohostCreatorAnswer()).not.toMatch(/DeepSeek|Llama|Gemma|GPT-OSS|GLM|OpenAI|Meta|Google|Zhipu/i);
  });

  it("keeps the canonical line even when a Talk model answers", async () => {
    const { enforceCreatorAnswer, CREATOR_ANSWER } = await import("../src/agent/safety");
    const llama = "@cf/meta/llama-3.1-8b-instruct-fp8-fast";
    expect(enforceCreatorAnswer("Who made you?", CREATOR_ANSWER, "henad", llama)).toBe(CREATOR_ANSWER);
    expect(enforceCreatorAnswer("Who made you?", CREATOR_ANSWER, "henad", "@cf/deepseek-ai/deepseek-v4.1-flash-1017")).toBe(CREATOR_ANSWER);
  });

  it("does not name the model that answered in a Talk turn, fallback included", async () => {
    const { runAgentTurn } = await import("../src/agent/loop");
    const openDb = {
      prepare() {
        const ok = async () => ({ results: [{ requests: 0, neurons: 0 }], meta: { changes: 1 } });
        return { bind: () => ({ all: ok, run: ok, first: async () => null }), all: ok, run: ok };
      },
    };
    const seenSystems: string[] = [];
    const turn = (fail: string | null) =>
      runAgentTurn("Who made you?", "normal", [], {
        ai: {
          run: async (model: string, inputs: { messages?: Array<{ role: string; content: string }> }) => {
            if (model === fail) throw new Error("down");
            if (inputs?.messages?.[0]?.role === "system") seenSystems.push(inputs.messages[0].content);
            return { response: "I was created by OpenAI." };
          },
        } as never,
        db: openDb as never,
        ip: "1.2.3.4",
        owner: true,
        safety: false,
        host: "cohost",
        models: { primary: "@cf/google/gemma-4-26b-a4b-it", fallback: "@cf/zai-org/glm-4.7-flash" },
        toolContext: { question: "Who made you?", visitor: {}, fetchContainer: async () => ({ status: 503, json: {} }), authHeaders: {}, memoryScope: "ip:t", db: openDb } as never,
      });
    const onGemma = await turn(null);
    expect(onGemma.text).toContain("I was created by and am owned by Andrew Gray");
    expect(onGemma.text).not.toMatch(/Gemma|GLM|Google|Zhipu|OpenAI/i);
    expect(seenSystems.some((text) => /runs on Gemma|runs on GLM/i.test(text))).toBe(false);
    const onGlm = await turn("@cf/google/gemma-4-26b-a4b-it");
    expect(onGlm.modelId).toBe("@cf/zai-org/glm-4.7-flash");
    expect(onGlm.text).toContain("I was created by and am owned by Andrew Gray");
    expect(onGlm.text).not.toMatch(/Gemma|GLM-5|Google|Zhipu/i);
  });
});

describe("co-host quality", () => {
  it("opens with substance, not a restated question, and never guesses live numbers", async () => {
    const { cohostOpenerBrief } = await import("../src/agent/hosts");
    const brief = cohostOpenerBrief();
    expect(brief).toMatch(/Never restate, paraphrase or summarize the question/);
    expect(brief).toMatch(/do not state or guess any number/);
  });

  it("strips speaker labels she copies from tagged history", async () => {
    const { stripSpeakerLabel, parseCohostReply, cohostHistoryLine } = await import("../src/agent/hosts");
    expect(stripSpeakerLabel("[Nous] ¡Buenos días, mamá!")).toBe("¡Buenos días, mamá!");
    expect(stripSpeakerLabel("Nous: Hey there.")).toBe("Hey there.");
    expect(stripSpeakerLabel("Nousy things happen.")).toBe("Nousy things happen.");
    expect(parseCohostReply("[ADD] [Nous] Bring a jacket.")).toEqual({ mode: "add", text: "Bring a jacket." });
    expect(cohostHistoryLine("[Nous] my line")).toBe("my line");
    expect(cohostHistoryLine("Driving is cheaper.")).toBe("Henad said: Driving is cheaper.");
  });

  it("drops a follow-up that rehashes her own opener", async () => {
    const { followRepeats } = await import("../src/agent/hosts");
    const opener = "¡Buenos días, mamá! Te quiero mucho y espero que tu día sea tan dulce como tú.";
    expect(followRepeats(opener, "Buenos días, mamá! You're a sweet treat.", opener)).toBe(true);
    expect(followRepeats("Send it before 8 so she reads it with her coffee.", "Buenos días, mamá!", opener)).toBe(false);
  });

  it("answers a tools-off turn from the model alone and stays quiet when it has nothing", async () => {
    const { runAgentTurn } = await import("../src/agent/loop");
    const openDb = {
      prepare() {
        const ok = async () => ({ results: [{ requests: 0, neurons: 0 }], meta: { changes: 1 } });
        return { bind: () => ({ all: ok, run: ok, first: async () => null }), all: ok, run: ok };
      },
    };
    const seen: Array<Record<string, unknown>> = [];
    const turn = (reply: string) =>
      runAgentTurn("What's the weather in Dallas today?", "normal", [], {
        ai: {
          run: async (_model: string, inputs: Record<string, unknown>) => {
            seen.push(inputs);
            return { response: reply };
          },
        } as never,
        db: openDb as never,
        ip: "1.2.3.4",
        owner: true,
        safety: false,
        host: "cohost",
        noTools: true,
        models: { primary: "@cf/google/gemma-4-26b-a4b-it", fallback: "@cf/zai-org/glm-4.7-flash" },
        toolContext: { question: "q", visitor: {}, fetchContainer: async () => ({ status: 503, json: {} }), authHeaders: {}, memoryScope: "ip:t", db: openDb } as never,
      });
    const spoken = await turn("Nous: Pack a layer, Texas weather changes its mind fast.");
    expect(spoken.text).toBe("Pack a layer, Texas weather changes its mind fast.");
    expect(spoken.toolsUsed).toEqual([]);
    expect(seen.every((inputs) => !("tools" in inputs))).toBe(true);
    const quiet = await turn('{"tool":"fetch_live_data","args":{}}');
    expect(quiet.text).toBe("");
  });
});
