import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import {
  EXPERT_MAX_OUTPUT_TOKENS,
  FAST_MAX_OUTPUT_TOKENS,
  chatInputs,
  maxOutputTokensFor,
  parseReplyMode,
  replyModeNote,
  runChatModel,
} from "../src/live/ai";
import { fastCohostBrief, parseFastCohostReply } from "../src/agent/hosts";
import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { resolveSession } from "../src/auth/session";
import { SqliteD1 } from "./helpers/sqliteD1";

describe("reply_mode parsing and token caps", () => {
  it("parses only fast/expert and keeps missing values legacy", () => {
    expect(parseReplyMode("fast")).toBe("fast");
    expect(parseReplyMode("expert")).toBe("expert");
    expect(parseReplyMode(undefined)).toBeNull();
    expect(parseReplyMode("turbo")).toBeNull();
    expect(maxOutputTokensFor("fast")).toBe(FAST_MAX_OUTPUT_TOKENS);
    expect(maxOutputTokensFor("expert")).toBe(EXPERT_MAX_OUTPUT_TOKENS);
    expect(maxOutputTokensFor(null)).toBe(EXPERT_MAX_OUTPUT_TOKENS);
    expect(FAST_MAX_OUTPUT_TOKENS).toBeGreaterThan(160);
    expect(replyModeNote("fast")).toContain("Fast");
    expect(replyModeNote("expert")).toContain("Expert");
    expect(replyModeNote(null)).toBe("");
  });

  it("applies per-mode caps and deeper reasoning only for Expert", () => {
    const fast = chatInputs("@cf/meta/llama-3.1-8b-instruct-fp8-fast", "sys", "hi", "normal", "fast");
    expect(fast.max_tokens).toBe(FAST_MAX_OUTPUT_TOKENS);
    const expert = chatInputs("@cf/qwen/qwen3.8-27b", "sys", "hi", "normal", "expert");
    expect(expert.max_tokens).toBe(EXPERT_MAX_OUTPUT_TOKENS);
    expect(expert.reasoning_effort).toBe("medium");
    const legacy = chatInputs("@cf/qwen/qwen3.8-27b", "sys", "hi", "normal");
    expect(legacy.max_tokens).toBe(EXPERT_MAX_OUTPUT_TOKENS);
    expect(legacy.reasoning_effort).toBe("low");
  });

  it("adds the pace line to the system prompt in runChatModel", async () => {
    const systems: string[] = [];
    const ai = {
      async run(_model: string, inputs: Record<string, unknown>) {
        const messages = (inputs.input || inputs.messages) as { content: string }[];
        systems.push(messages[0]!.content);
        return { response: "ok" };
      },
    };
    await runChatModel(ai, "hi", "normal", "", {}, "fast");
    await runChatModel(ai, "hi", "normal", "", {}, "expert");
    await runChatModel(ai, "hi");
    expect(systems[0]).toContain("Reply pace: Fast");
    expect(systems[1]).toContain("Reply pace: Expert");
    expect(systems[2]).not.toContain("Reply pace:");
  });
});

describe("Fast Nous follow-up", () => {
  it("briefs Nous to agree in one line or take her own short turn", () => {
    const brief = fastCohostBrief("The answer is 4.");
    expect(brief).toContain("The answer is 4.");
    expect(brief).toContain("[AGREE]");
    expect(brief).toContain("ONE short line");
    expect(brief).toContain("[TAKE]");
    expect(parseFastCohostReply("[AGREE] Yeah, that's the shape of it.")).toEqual({
      mode: "add",
      text: "Yeah, that's the shape of it.",
    });
    expect(parseFastCohostReply("[TAKE] I'd add the cushion first.")).toEqual({
      mode: "take",
      text: "I'd add the cushion first.",
    });
    expect(parseFastCohostReply("A tagless short take.").mode).toBe("take");
  });
});

function member() {
  vi.mocked(resolveSession).mockResolvedValue({
    userId: "usr_fast",
    email: "a@example.com",
    role: "member",
    tokenHash: "t",
    mfaVerifiedAt: null,
    owner: false,
    mfaFresh: false,
  } as never);
}

function fakeAi() {
  const inputsSeen: string[] = [];
  return {
    inputsSeen,
    async run(model: string, inputs: Record<string, unknown>) {
      if (model.includes("guard")) return { response: "safe" };
      if (model.includes("bge")) return { data: [[1, 0]] };
      const msgs = (inputs.messages ?? inputs.input) as Array<{ role: string; content: string }>;
      const all = msgs.map((m) => m.content).join("\n");
      inputsSeen.push(all);
      if (all.includes("[AGREE] if you would say the same thing")) {
        if (all.includes("DISAGREE_PLEASE")) return { response: "[TAKE] I'd build the cushion first, then decide." };
        return { response: "[AGREE] Yeah, Henad's got that one right." };
      }
      if (all.includes("If you have nothing new, reply with exactly: [SKIP]")) {
        if (all.includes("DISAGREE_PLEASE")) return { response: "I'd build the cushion first, then decide." };
        if (all.includes("The conversation so far") && all.includes("Yeah, and keep a cash cushion.")) {
          return { response: "[SKIP] nothing to add" };
        }
        return { response: "Yeah, and keep a cash cushion." };
      }
      return { response: "Pay the loan first; it is a guaranteed return.", usage: { prompt_tokens: 100, completion_tokens: 20 } };
    },
  };
}

async function ask(env: AgentEnv, body: Record<string, unknown>) {
  const response = await handleAgent(
    new Request("https://henad.youneek.dev/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.9" },
      body: JSON.stringify({ question: "Should I pay off my car loan early?", ...body }),
    }),
    env,
    { waitUntil: () => undefined },
  );
  return response.json() as Promise<Record<string, unknown>>;
}

describe("/agent/chat reply_mode", () => {
  it("Fast answers with Henad first, then Nous, and stops when nothing is left", async () => {
    member();
    const ai = fakeAi();
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const body = await ask(env, { reply_mode: "fast", host: "both" });
    expect(body.reply_mode).toBe("fast");
    const hosts = body.hosts as Array<{ host_id: string; mode?: string; text: string }>;
    expect(hosts[0]!.host_id).toBe("henad");
    expect(hosts[0]!.text).toContain("Pay the loan");
    expect(hosts[1]!.host_id).toBe("cohost");
    expect(hosts[1]!.text).toContain("cushion");
    expect(hosts.length).toBeGreaterThanOrEqual(2);
    expect(hosts.length).toBeLessThanOrEqual(8);
  });

  it("Fast lets Nous disagree in her own short turn", async () => {
    member();
    const ai = fakeAi();
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const body = await ask(env, { reply_mode: "fast", host: "both", question: "DISAGREE_PLEASE Should I pay off my car loan early?" });
    const hosts = body.hosts as Array<{ host_id: string; mode?: string; text: string }>;
    expect(hosts[0]!.host_id).toBe("henad");
    expect(hosts[1]!.host_id).toBe("cohost");
    expect(hosts[1]!.text).toContain("cushion");
  });

  it("Expert uses the fuller dual-host path and no pace keeps the legacy single-host shape", async () => {
    member();
    const ai = fakeAi();
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const expert = await ask(env, { reply_mode: "expert", host: "both" });
    expect(expert.reply_mode).toBe("expert");
    expect(Array.isArray(expert.hosts)).toBe(true);
    const legacyEnv = { AI: fakeAi(), WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const legacy = await ask(legacyEnv, {});
    expect(legacy.reply_mode).toBeUndefined();
    expect(legacy.hosts).toBeUndefined();
    expect(legacy.host_id).toBeUndefined();
    expect(String(legacy.text)).toContain("Pay the loan");
  });
});
