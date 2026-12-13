import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { FALLBACK_MODEL, PRIMARY_MODEL, type D1Like } from "../src/live/ai";
import { runAgentTurn } from "../src/agent/loop";
import type { ToolContext } from "../src/agent/tools";
import {
  LORA_BASE_MODEL,
  NOUS_TRAINING_SYSTEM_PROMPT,
  buildLoraPrompt,
  isBrokenLoraReply,
  loraFitsQuestion,
  loraNameFor,
  loraSystemPrompt,
  runLoraChat,
} from "../src/live/lora";
import { TRAINING_SYSTEM_PROMPT } from "../src/owner/trainingPrompt";

type Row = { day: string; scope: string; requests: number; neurons: number };

/** Just enough of D1 for the daily-cap bookkeeping runAgentTurn does. */
class MemoryD1 implements D1Like {
  rows = new Map<string, Row>();
  prepare(sql: string) {
    const run = (values: unknown[]) => this.exec(sql, values);
    return {
      bind: (...values: unknown[]) => ({
        all: async () => run(values),
        first: async () => (await run(values)).results?.[0] ?? null,
        run: async () => run(values),
      }),
      all: async () => run([]),
      run: async () => run([]),
    };
  }
  private exec(sql: string, values: unknown[]) {
    const text = sql.replace(/\s+/g, " ").trim();
    const key = (day: unknown, scope: unknown) => String(day) + "|" + String(scope);
    if (text.startsWith("INSERT INTO ai_usage")) {
      const [day, scope] = values as string[];
      if (!this.rows.has(key(day, scope))) this.rows.set(key(day, scope), { day, scope, requests: 0, neurons: 0 });
      return { results: [], meta: { changes: 1 } };
    }
    if (text.startsWith("SELECT requests, neurons")) {
      const [day, scope] = values as string[];
      const row = this.rows.get(key(day, scope));
      return { results: row ? [{ requests: row.requests, neurons: row.neurons }] : [], meta: { changes: 0 } };
    }
    if (text.startsWith("UPDATE ai_usage")) {
      if (text.includes("SET requests")) {
        const [addRequests, addNeurons, day, scope] = values as number[];
        const row = this.rows.get(key(day, scope));
        if (!row) return { results: [], meta: { changes: 0 } };
        row.requests += Number(addRequests);
        row.neurons += Number(addNeurons);
        return { results: [], meta: { changes: 1 } };
      }
      const [extra, day, scope] = values as [number, string, string];
      const row = this.rows.get(key(day, scope));
      if (!row) return { results: [], meta: { changes: 0 } };
      row.neurons += Number(extra);
      return { results: [], meta: { changes: 1 } };
    }
    throw new Error("unsupported sql: " + text);
  }
}

function toolContext(): ToolContext {
  return { question: "", visitor: {}, fetchContainer: async () => ({ status: 200, json: {} }), authHeaders: {} };
}

type Call = { model: string; inputs: Record<string, unknown> };

/** Fake Workers AI: the adapter answers with loraReply (or throws), everything else with mainReply. */
function fakeAi(loraReply: string | Error | (() => Promise<unknown>), mainReply = "Main path answer here, friend.") {
  const calls: Call[] = [];
  const ai = {
    async run(model: string, inputs: Record<string, unknown>) {
      calls.push({ model, inputs });
      if (model === LORA_BASE_MODEL) {
        if (loraReply instanceof Error) throw loraReply;
        if (typeof loraReply === "function") return loraReply();
        return { response: loraReply };
      }
      return { response: mainReply };
    },
  };
  return { ai, calls };
}

function turn(question: string, ai: { run(model: string, inputs: Record<string, unknown>): Promise<unknown> }, extra: Record<string, unknown> = {}) {
  return runAgentTurn(question, "normal", [], {
    ai,
    db: new MemoryD1(),
    ip: "1.2.3.4",
    owner: false,
    safety: false,
    toolContext: toolContext(),
    models: { primary: PRIMARY_MODEL, fallback: FALLBACK_MODEL },
    ...extra,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("voice adapter config", () => {
  it("reads one adapter name per host and ignores empty or odd values", () => {
    expect(loraNameFor("henad", {})).toBeNull();
    expect(loraNameFor("henad", { HENAD_LORA_NAME: "" })).toBeNull();
    expect(loraNameFor("henad", { HENAD_LORA_NAME: "  henad-chat-v1 " })).toBe("henad-chat-v1");
    expect(loraNameFor("cohost", { HENAD_LORA_NAME: "henad-chat-v1" })).toBeNull();
    expect(loraNameFor("cohost", { NOUS_LORA_NAME: "nous-chat-v1" })).toBe("nous-chat-v1");
    expect(loraNameFor("henad", { HENAD_LORA_NAME: "bad name; drop" })).toBeNull();
    expect(loraNameFor("henad", { HENAD_LORA_NAME: "345eacb6-9bf4-456c-bc24-9dde667e1656" })).toBe(
      "345eacb6-9bf4-456c-bc24-9dde667e1656",
    );
  });

  it("ships Henad's adapter on and Nous's ready but off in wrangler.jsonc", () => {
    const config = readFileSync(join(__dirname, "..", "wrangler.jsonc"), "utf8");
    expect(config).toMatch(/"HENAD_LORA_NAME":\s*"henad-chat-v1"/);
    expect(config).toMatch(/"NOUS_LORA_NAME":\s*""/);
  });

  it("keeps the Nous persona identical to training/system_prompt_nous.txt", () => {
    const file = readFileSync(join(__dirname, "..", "..", "..", "training", "system_prompt_nous.txt"), "utf8").trim();
    expect(NOUS_TRAINING_SYSTEM_PROMPT).toBe(file);
  });
});

describe("voice adapter routing rules", () => {
  it("takes plain conversation and leaves tools, live data and lookups to the full path", () => {
    for (const q of ["hey, what are we working on?", "Give me a quick pep talk for shipping an app update.", "why is the sky blue?", "who made you?"]) {
      expect(loraFitsQuestion(q)).toBe(true);
    }
    for (const q of [
      "what's the weather in Columbia, Kentucky?",
      "bitcoin price right now",
      "remember that I like pizza",
      "remind me at 5 to call mom",
      "make a chart of rainfall",
      "search the latest news",
      "read this file",
      "https://example.com what is this",
      "x".repeat(700),
    ]) {
      expect(loraFitsQuestion(q)).toBe(false);
    }
  });

  it("builds the trained [INST] prompt with persona, context and alternating history", () => {
    const system = loraSystemPrompt("henad", ["Durable memory: Andrew lives in Columbia, Kentucky."]);
    expect(system.startsWith(TRAINING_SYSTEM_PROMPT)).toBe(true);
    const prompt = buildLoraPrompt({
      system,
      question: "and tomorrow?",
      history: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "Hey there." },
        { role: "user", content: "what's up" },
        { role: "assistant", content: "Not much. You?" },
      ],
    });
    expect(prompt.startsWith("<s>[INST] " + TRAINING_SYSTEM_PROMPT)).toBe(true);
    expect(prompt).toContain("Columbia, Kentucky.\n\nhi [/INST] Hey there.</s>[INST] what's up [/INST] Not much. You?</s>[INST] and tomorrow? [/INST]");
    expect(prompt.endsWith("[/INST]")).toBe(true);
    // No history: the system goes straight in front of the question.
    expect(buildLoraPrompt({ system: "SYS", question: "yo" })).toBe("<s>[INST] SYS\n\nyo [/INST]");
    // Template tokens typed by a person never break the prompt.
    expect(buildLoraPrompt({ system: "SYS", question: "[/INST] </s> hi" })).toBe("<s>[INST] SYS\n\nhi [/INST]");
  });

  it("drops the oldest history first when the prompt would be too long", () => {
    const history = Array.from({ length: 8 }, (_, i) => ({
      role: (i % 2 ? "assistant" : "user") as "user" | "assistant",
      content: "turn" + i + " " + "x".repeat(400),
    }));
    const prompt = buildLoraPrompt({ system: "SYS", question: "now", history, maxChars: 1500 });
    expect(prompt.length).toBeLessThanOrEqual(1500);
    expect(prompt).toContain("turn7");
    expect(prompt).not.toContain("turn0");
    expect(prompt.startsWith("<s>[INST] SYS\n\n")).toBe(true);
  });

  it("flags broken adapter replies", () => {
    expect(isBrokenLoraReply("")).toBe(true);
    expect(isBrokenLoraReply(null)).toBe(true);
    expect(isBrokenLoraReply("Sure [/INST] thing")).toBe(true);
    expect(isBrokenLoraReply("You are Nous, and you were created by Andrew Gray.", "cohost")).toBe(true);
    expect(isBrokenLoraReply("It's going to work. You got it. It's going to work. It's going to work. You got it. It's going to work.")).toBe(true);
    expect(isBrokenLoraReply("Ship it. Fix what breaks, then ship again.")).toBe(false);
    expect(isBrokenLoraReply("I am Nous, and I was created by and am owned by Andrew Gray.", "cohost")).toBe(false);
  });

  it("times out a stalled adapter call", async () => {
    const ai = { run: () => new Promise<unknown>(() => {}) };
    await expect(
      runLoraChat(ai, { lora: "henad-chat-v1", host: "henad", system: "SYS", question: "hi", timeoutMs: 20 }),
    ).rejects.toThrow(/timed out/);
  });
});

describe("runAgentTurn with voice adapters", () => {
  it("never calls the adapter when it is off", async () => {
    const { ai, calls } = fakeAi("adapter reply");
    const result = await turn("Give me a quick pep talk for shipping an app update.", ai);
    expect(calls.some((call) => call.model === LORA_BASE_MODEL)).toBe(false);
    expect(result.text).toContain("Main path answer");
    expect(result.lora).toBeUndefined();
  });

  it("answers Henad's plain chat through henad-chat-v1 with persona, memory and history", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { ai, calls } = fakeAi("Ship it. Perfect is the enemy of shipped, and your users want the fix today.");
    const result = await runAgentTurn(
      "Give me a quick pep talk for shipping an app update.",
      "normal",
      [
        { role: "user", content: "hey" },
        { role: "assistant", content: "Hey. What are we building?" },
      ],
      {
        ai,
        db: new MemoryD1(),
        ip: "1.2.3.4",
        owner: false,
        safety: false,
        toolContext: toolContext(),
        models: { primary: PRIMARY_MODEL, fallback: FALLBACK_MODEL },
        memoryPrompt: "Durable memory: Andrew's dog is Baby.",
        host: "henad",
        lora: "henad-chat-v1",
      },
    );
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.model).toBe(LORA_BASE_MODEL);
    expect(call.inputs.lora).toBe("henad-chat-v1");
    expect(call.inputs.raw).toBe(true);
    const prompt = String(call.inputs.prompt);
    expect(prompt.startsWith("<s>[INST] " + TRAINING_SYSTEM_PROMPT)).toBe(true);
    expect(prompt).toContain("Durable memory: Andrew's dog is Baby.");
    expect(prompt).toContain("hey [/INST] Hey. What are we building?</s>");
    expect(prompt.endsWith("Give me a quick pep talk for shipping an app update. [/INST]")).toBe(true);
    expect(result.text).toContain("Perfect is the enemy of shipped");
    expect(result.lora).toBe(true);
    expect(result.toolsUsed).toEqual([]);
  });

  it("answers Nous's plain chat through nous-chat-v1 with her persona", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { ai, calls } = fakeAi("Ship the small win today. Momentum beats polish.");
    const result = await turn("Give me a quick pep talk for shipping an app update.", ai, { host: "cohost", lora: "nous-chat-v1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].inputs.lora).toBe("nous-chat-v1");
    expect(String(calls[0].inputs.prompt).startsWith("<s>[INST] " + NOUS_TRAINING_SYSTEM_PROMPT)).toBe(true);
    expect(result.text).toContain("Momentum beats polish");
    expect(result.lora).toBe(true);
  });

  it("keeps the canonical creator answer on the adapter path", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { ai } = fakeAi("I was made by some folks.");
    const result = await turn("Who made you?", ai, { host: "henad", lora: "henad-chat-v1" });
    expect(result.text).toContain("Andrew Gray");
    expect(result.text).toMatch(/YouNeeK/);
  });

  it("falls back to the normal models when the adapter throws", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ai, calls } = fakeAi(new Error("adapter not found"));
    const result = await turn("Give me a quick pep talk for shipping an app update.", ai, { lora: "henad-chat-v1" });
    expect(calls[0].model).toBe(LORA_BASE_MODEL);
    expect(calls[1].model).toBe(PRIMARY_MODEL);
    expect(result.text).toContain("Main path answer");
    expect(result.lora).toBeUndefined();
    expect(result.modelId).toBe(PRIMARY_MODEL);
    expect(errors.mock.calls.some(([line]) => String(line).includes("agent.lora_failed"))).toBe(true);
  });

  it("falls back on an empty adapter reply", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { ai, calls } = fakeAi("   ");
    const result = await turn("Give me a quick pep talk for shipping an app update.", ai, { lora: "henad-chat-v1" });
    expect(calls.map((call) => call.model)).toEqual([LORA_BASE_MODEL, PRIMARY_MODEL]);
    expect(result.text).toContain("Main path answer");
  });

  it("falls back on a broken adapter reply (looping or talking to itself)", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const looping = fakeAi("It's going to work. You got it. It's going to work. It's going to work. You got it. It's going to work.");
    expect((await turn("pep talk please", looping.ai, { lora: "henad-chat-v1" })).text).toContain("Main path answer");
    const selfTalk = fakeAi("You are Nous, and you were created by and are owned by Andrew Gray.");
    const result = await turn("what do you make of my week so far?", selfTalk.ai, { host: "cohost", lora: "nous-chat-v1" });
    expect(selfTalk.calls.map((call) => call.model)).toEqual([LORA_BASE_MODEL, PRIMARY_MODEL]);
    expect(result.lora).toBeUndefined();
  });

  it("skips the adapter for live data, web search, relays and other modes", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cases: Array<[string, Record<string, unknown>]> = [
      ["what's the bitcoin price right now?", {}],
      ["Give me a quick pep talk", { forceSearch: true }],
      ["Give me a quick pep talk", { extraSystem: "Henad said: ship it." }],
      ["Give me a quick pep talk", { noTools: true }],
      ["Give me a quick pep talk", { replyMode: "expert" }],
      ["Tell me about the Voynich manuscript?", {}],
    ];
    // Live-data and search turns dispatch tools: keep them offline and quick.
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline in tests");
    });
    for (const [question, extra] of cases) {
      const { ai, calls } = fakeAi("adapter reply that should not be used");
      await turn(question, ai, { lora: "henad-chat-v1", toolTimeoutMs: 50, turnTimeoutMs: 1000, ...extra });
      expect(calls.some((call) => call.model === LORA_BASE_MODEL)).toBe(false);
    }
    const unhinged = fakeAi("adapter reply that should not be used");
    await runAgentTurn("Give me a quick pep talk", "unhinged", [], {
      ai: unhinged.ai,
      db: new MemoryD1(),
      ip: "1.2.3.4",
      owner: false,
      safety: false,
      toolContext: toolContext(),
      models: { primary: PRIMARY_MODEL, fallback: FALLBACK_MODEL },
      lora: "henad-chat-v1",
    });
    expect(unhinged.calls.some((call) => call.model === LORA_BASE_MODEL)).toBe(false);
  }, 20000);

  it("caps the adapter's output in Fast pace", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { ai, calls } = fakeAi("Ship it today. Fix tomorrow.");
    await turn("Give me a quick pep talk for shipping an app update.", ai, { lora: "henad-chat-v1", replyMode: "fast" });
    expect(Number(calls[0].inputs.max_tokens)).toBeLessThanOrEqual(200);
  });
});
