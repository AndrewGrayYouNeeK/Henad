import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { HENAD_MODEL, HENAD_TALK_NOTE, COHOST_TALK_NOTE, TALK_MAX_TOKENS } from "../src/agent/hosts";
import { runAgentTurn } from "../src/agent/loop";
import {
  TALK_MAX_WORDS,
  emitTalkSentences,
  createTalkStreamState,
  speakableTalkText,
  takeCompleteTalkSentences,
  trimTalkTurn,
} from "../src/agent/talk";
import { extractModelText } from "../src/live/ai";
import { parseStreamLine, readModelStream } from "../src/live/modelStream";
import { resolveSession } from "../src/auth/session";
import { SqliteD1 } from "./helpers/sqliteD1";

function member() {
  vi.mocked(resolveSession).mockResolvedValue({
    userId: "usr_talk",
    email: "a@example.com",
    role: "member",
    tokenHash: "t",
    mfaVerifiedAt: null,
    owner: false,
    mfaFresh: false,
  } as never);
}

function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("Talk turn cap", () => {
  it("keeps one or two spoken sentences and never more than 60 words", () => {
    const long =
      "Yeah, four. That's the easy one. Here's a whole extra lecture about Peano axioms and why arithmetic works the way it does, plus a few more clauses so this third sentence is clearly too much for a spoken turn.";
    const trimmed = trimTalkTurn(long);
    expect(trimmed).toBe("Yeah, four. That's the easy one.");
    expect(trimmed.split(/\s+/).length).toBeLessThanOrEqual(TALK_MAX_WORDS);
    expect(TALK_MAX_TOKENS).toBeLessThanOrEqual(120);
  });

  it("strips citations and markdown before the words are spoken", () => {
    expect(speakableTalkText("It's 4 ([Wikipedia](https://en.wikipedia.org/wiki/4)).")).toBe("It's 4.");
    expect(HENAD_TALK_NOTE).toMatch(/first person|spoken|contractions/i);
    expect(COHOST_TALK_NOTE).toMatch(/contractions/);
  });

  it("emits the first complete sentence before the rest of the buffer arrives", async () => {
    const seen: string[] = [];
    const state = createTalkStreamState();
    await emitTalkSentences(state, "Yeah, four", (sentence) => {
      seen.push(sentence);
    });
    expect(seen).toEqual([]);
    await emitTalkSentences(state, "Yeah, four. That's", (sentence) => {
      seen.push(sentence);
    });
    expect(seen).toEqual(["Yeah, four."]);
    const split = takeCompleteTalkSentences("Yeah, four. That's");
    expect(split.rest).toBe("That's");
  });
});

describe("Workers AI stream reader", () => {
  it("joins chat-completion deltas and ignores the DONE marker", async () => {
    expect(parseStreamLine("data: [DONE]")).toBeNull();
    const stream = sseStream([
      'data: {"choices":[{"delta":{"content":"Yeah, "}}]}\n',
      'data: {"choices":[{"delta":{"content":"four."}}]}\n',
      "data: [DONE]\n",
    ]);
    const seen: string[] = [];
    const out = await readModelStream(stream, (full) => {
      seen.push(full);
    });
    expect(out.text).toBe("Yeah, four.");
    expect(seen.at(-1)).toBe("Yeah, four.");
    expect(out.toolCalls).toEqual([]);
  });

  it("keeps streamed tool calls and does not treat them as spoken text", async () => {
    const stream = sseStream([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"fetch_live_data","arguments":"{\\"kind\\":"}}]}}]}\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"weather\\"}"}}]}}]}\n',
      "data: [DONE]\n",
    ]);
    const seen: string[] = [];
    const out = await readModelStream(stream, (full) => {
      seen.push(full);
    });
    expect(seen).toEqual([]);
    expect(out.toolCalls[0]?.function?.name).toBe("fetch_live_data");
    expect(out.toolCalls[0]?.function?.arguments).toBe('{"kind":"weather"}');
  });

  it("never treats hidden reasoning as spoken text and records finish_reason length", async () => {
    const stream = sseStream([
      'data: {"choices":[{"delta":{"reasoning":"Let me count the tokens first."}}]}\n',
      'data: {"choices":[{"delta":{"reasoning_content":"Still thinking."},"finish_reason":null}]}\n',
      'data: {"choices":[{"delta":{"content":""},"finish_reason":"length"}]}\n',
      "data: [DONE]\n",
    ]);
    const seen: string[] = [];
    const out = await readModelStream(stream, (full) => {
      seen.push(full);
    });
    expect(seen).toEqual([]);
    expect(out.text).toBe("");
    expect(out.finishReason).toBe("length");
    expect(
      extractModelText({
        choices: [{ finish_reason: "length", message: { content: "", reasoning: "Hidden plan." } }],
      }),
    ).toBeNull();
  });
});

describe("Talk stream route", () => {
  it("sends the first sentence before the finished Talk reply", async () => {
    member();
    const seen: Array<{ model: string; inputs: Record<string, unknown> }> = [];
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        seen.push({ model, inputs });
        if (model.includes("guard")) return { response: "safe" };
        if (inputs.stream) {
          return sseStream([
            'data: {"choices":[{"delta":{"content":"Yeah, four. "}}]}\n',
            'data: {"choices":[{"delta":{"content":"Want another one?"}}]}\n',
            "data: [DONE]\n",
          ]);
        }
        return { response: "Yeah, four. Want another one?" };
      },
    };
    const env = {
      AI: ai,
      WORKSPACES_DB: new SqliteD1(),
      NEURAL_FORGE: {},
      NEURAL_FORGE_AI_MODEL: HENAD_MODEL,
      NEURAL_FORGE_AI_FALLBACK_MODEL: "@cf/openai/gpt-oss-120b",
      NEURAL_FORGE_TALK_MODEL_HENAD: HENAD_MODEL,
    } as unknown as AgentEnv;
    const response = await handleAgent(
      new Request("https://henad.youneek.dev/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.77" },
        body: JSON.stringify({ question: "What is 2+2?", host: "henad", talk: true, stream: true }),
      }),
      env,
      { waitUntil: () => undefined },
    );
    expect(response.headers.get("Content-Type")).toContain("ndjson");
    const events = (await response.text())
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { stage?: string; text?: string });
    const sentences = events.filter((event) => event.stage === "sentence").map((event) => event.text);
    expect(sentences[0]).toBe("Yeah, four.");
    expect(events.some((event) => event.stage === "single" || event.stage === "done")).toBe(true);
    const done = events.find((event) => event.stage === "single");
    expect(String(done?.text || "")).toMatch(/Yeah, four/);
    expect(String(done?.text || "").split(/\s+/).length).toBeLessThanOrEqual(60);
    const talkCall = seen.find((call) => call.model === HENAD_MODEL && call.inputs.stream);
    expect(talkCall?.inputs.chat_template_kwargs).toEqual({ thinking: false });
    expect(talkCall?.inputs.reasoning_effort).toBe("none");
  });

  it("retries the fallback when DeepSeek returns empty content after finish_reason length", async () => {
    const seen: string[] = [];
    const result = await runAgentTurn("What is 2+2?", "normal", [], {
      ai: {
        run: async (model: string) => {
          seen.push(model);
          if (model.includes("deepseek")) {
            return {
              choices: [{ finish_reason: "length", message: { content: "", reasoning: "I should answer with four." } }],
            };
          }
          return { response: "Yeah, four." };
        },
      } as never,
      db: {
        prepare() {
          const ok = async () => ({ results: [{ requests: 0, neurons: 0 }], meta: { changes: 1 } });
          return { bind: () => ({ all: ok, run: ok, first: async () => ({ requests: 0, neurons: 0 }) }), all: ok, run: ok };
        },
      } as never,
      ip: "1.2.3.4",
      owner: true,
      safety: false,
      talkTurn: true,
      extraSystem: HENAD_TALK_NOTE,
      maxAnswerTokens: TALK_MAX_TOKENS,
      models: { primary: HENAD_MODEL, fallback: "@cf/openai/gpt-oss-120b" },
      toolContext: {
        question: "What is 2+2?",
        visitor: {},
        fetchContainer: async () => ({ status: 503, json: {} }),
        authHeaders: {},
        memoryScope: "ip:t",
      } as never,
    });
    expect(seen.some((model) => model.includes("deepseek"))).toBe(true);
    expect(seen.some((model) => model.includes("gpt-oss"))).toBe(true);
    expect(result.text).toMatch(/four/i);
    expect(result.text).not.toMatch(/Hidden|reasoning|I should answer/i);
    expect(result.modelId).toContain("gpt-oss");
  });

  it("does not speak a reasoning-only Talk stream and falls back once", async () => {
    member();
    const seen: string[] = [];
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        seen.push(model);
        if (model.includes("guard")) return { response: "safe" };
        if (model.includes("deepseek") && inputs.stream) {
          return sseStream([
            'data: {"choices":[{"delta":{"reasoning":"Working through the sum."}}]}\n',
            'data: {"choices":[{"delta":{"content":""},"finish_reason":"length"}]}\n',
            "data: [DONE]\n",
          ]);
        }
        if (model.includes("deepseek")) {
          return { choices: [{ finish_reason: "length", message: { content: "", reasoning: "Working through the sum." } }] };
        }
        return { response: "Yeah, four." };
      },
    };
    const env = {
      AI: ai,
      WORKSPACES_DB: new SqliteD1(),
      NEURAL_FORGE: {},
      NEURAL_FORGE_AI_MODEL: HENAD_MODEL,
      NEURAL_FORGE_AI_FALLBACK_MODEL: "@cf/openai/gpt-oss-120b",
      NEURAL_FORGE_TALK_MODEL_HENAD: HENAD_MODEL,
    } as unknown as AgentEnv;
    const response = await handleAgent(
      new Request("https://henad.youneek.dev/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.78" },
        body: JSON.stringify({ question: "What is 2+2?", host: "henad", talk: true, stream: true }),
      }),
      env,
      { waitUntil: () => undefined },
    );
    const events = (await response.text())
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { stage?: string; text?: string });
    const spoken = events.map((event) => String(event.text || "")).join(" ");
    expect(spoken).toMatch(/four/i);
    expect(spoken).not.toMatch(/Working through the sum|reasoning/i);
    expect(seen.some((model) => model.includes("gpt-oss"))).toBe(true);
  });

  it("caps a Talk answer even when the model writes a long reply", async () => {
    const long =
      "Sure. Boil a large egg for about ten minutes if you want it hard. After that you can talk about pan size, altitude, fridge temperature, and a dozen other kitchen details that do not belong in a spoken turn.";
    const result = await runAgentTurn("How long do I boil an egg?", "normal", [], {
      ai: {
        run: async () => ({ response: long }),
      } as never,
      db: {
        prepare() {
          const ok = async () => ({ results: [{ requests: 0, neurons: 0 }], meta: { changes: 1 } });
          return { bind: () => ({ all: ok, run: ok, first: async () => ({ requests: 0, neurons: 0 }) }), all: ok, run: ok };
        },
      } as never,
      ip: "1.2.3.4",
      owner: true,
      safety: false,
      talkTurn: true,
      extraSystem: HENAD_TALK_NOTE,
      maxAnswerTokens: TALK_MAX_TOKENS,
      models: { primary: HENAD_MODEL, fallback: "@cf/openai/gpt-oss-120b" },
      toolContext: {
        question: "How long do I boil an egg?",
        visitor: {},
        fetchContainer: async () => ({ status: 503, json: {} }),
        authHeaders: {},
        memoryScope: "ip:t",
      } as never,
    });
    expect(result.text.split(/\s+/).length).toBeLessThanOrEqual(60);
    expect(result.text).not.toMatch(/Wikipedia|https?:/i);
    expect(result.toolsUsed).toEqual([]);
  });
});
