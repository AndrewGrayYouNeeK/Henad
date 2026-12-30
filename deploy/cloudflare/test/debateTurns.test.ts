import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { MAX_DEBATE_TURNS } from "../src/agent/conversationMode";
import { listMessages } from "../src/agent/chats";
import { resolveSession } from "../src/auth/session";
import { SqliteD1 } from "./helpers/sqliteD1";

function member() {
  vi.mocked(resolveSession).mockResolvedValue({
    userId: "usr_debate",
    email: "a@example.com",
    role: "member",
    tokenHash: "t",
    mfaVerifiedAt: null,
    owner: false,
    mfaFresh: false,
  } as never);
}

function owner() {
  vi.mocked(resolveSession).mockResolvedValue({
    userId: "usr_owner",
    email: "owner@example.com",
    role: "owner",
    tokenHash: "t",
    mfaVerifiedAt: Date.now(),
    owner: true,
    mfaFresh: true,
  } as never);
}

function debateAi(replyFor: (turn: number, prompt: string) => string) {
  let turn = 0;
  return {
    get turns() {
      return turn;
    },
    async run(model: string, inputs: Record<string, unknown>) {
      if (model.includes("guard")) return { response: "safe" };
      if (model.includes("bge")) return { data: [[1, 0]] };
      const msgs = (inputs.messages ?? inputs.input) as Array<{ role: string; content: string }>;
      const prompt = msgs.map((m) => m.content).join("\n");
      const conversational =
        prompt.includes("You answer first, short and fast") || prompt.includes("The conversation so far");
      if (!conversational) {
        return { response: "Pay the loan first; it is a guaranteed return.", usage: { prompt_tokens: 40, completion_tokens: 12 } };
      }
      turn += 1;
      return { response: replyFor(turn, prompt), usage: { prompt_tokens: 40, completion_tokens: 12 } };
    },
  };
}

async function ask(env: AgentEnv, body: Record<string, unknown> = {}, signal?: AbortSignal) {
  const response = await handleAgent(
    new Request("https://henad.youneek.dev/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.80" },
      body: JSON.stringify({
        question: "Should I pay off my car loan early?",
        host: "both",
        reply_mode: "fast",
        ...body,
      }),
      signal,
    }),
    env,
    { waitUntil: (work) => work },
  );
  return response;
}

describe("two-host debate turns", () => {
  it("stops at MAX_DEBATE_TURNS even when both hosts keep adding points", async () => {
    member();
    const ai = debateAi((turn) => `Turn ${turn}: a new point about the loan and the cushion.`);
    const db = new SqliteD1();
    const env = { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
    const body = (await (await ask(env)).json()) as Record<string, unknown>;
    const hosts = body.hosts as Array<{ host_id: string; text: string }>;
    expect(MAX_DEBATE_TURNS).toBe(8);
    expect(hosts).toHaveLength(8);
    expect(hosts.map((h) => h.host_id)).toEqual([
      "henad",
      "cohost",
      "henad",
      "cohost",
      "henad",
      "cohost",
      "henad",
      "cohost",
    ]);
    const threadId = String(body.thread_id || "");
    const saved = await listMessages(db, threadId);
    const assistant = saved.filter((row) => row.role === "assistant");
    expect(assistant).toHaveLength(8);
  });

  it("stops early when a host genuinely agrees", async () => {
    member();
    const ai = debateAi((turn) => {
      if (turn === 1) return "Pay the loan first; the interest is a sure cost.";
      if (turn === 2) return "Hold on, I would keep a cash cushion before extra payments.";
      return "[AGREE] You're right.";
    });
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const body = (await (await ask(env)).json()) as Record<string, unknown>;
    const hosts = body.hosts as Array<{ host_id: string; text: string }>;
    expect(hosts).toHaveLength(3);
    expect(hosts[2]!.text).toBe("You're right.");
    expect(ai.turns).toBe(3);
  });

  it("stops the debate when the client aborts, as barge-in does", async () => {
    member();
    const ac = new AbortController();
    const ai = debateAi((turn) => {
      if (turn === 1) {
        queueMicrotask(() => ac.abort());
        return "Pay the loan first; the interest is a sure cost.";
      }
      return `Turn ${turn}: I still want a cushion first.`;
    });
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const response = await ask(env, { stream: true }, ac.signal);
    const text = await response.text();
    const events = text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { host_id?: string; text?: string; stage?: string });
    const spoken = events.filter((event) => event.host_id && event.text);
    expect(spoken.length).toBeGreaterThanOrEqual(1);
    expect(spoken.length).toBeLessThan(MAX_DEBATE_TURNS);
    expect(ai.turns).toBeLessThan(MAX_DEBATE_TURNS);
  });

  it("runs the same eight-turn debate for the owner", async () => {
    owner();
    const ai = debateAi((turn) => `Turn ${turn}: a new point about the loan and the cushion.`);
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const body = (await (await ask(env, { talk: true })).json()) as Record<string, unknown>;
    const hosts = body.hosts as Array<{ host_id: string }>;
    expect(hosts).toHaveLength(8);
  });
});
