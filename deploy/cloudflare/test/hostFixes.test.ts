import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { hostIdentityInstruction } from "../src/agent/hosts";
import { runAgentTurn } from "../src/agent/loop";
import { sanitizeAgentAnswer } from "../src/agent/protocol";
import { resolveSession } from "../src/auth/session";
import { HENAD_MODEL } from "../src/agent/hosts";
import { FALLBACK_MODEL, LITE_MODEL, resolveLiteModelsFor, runChatModel, userContent } from "../src/live/ai";
import { handleLive } from "../src/live/handle";
import { HENAD_SMOOTH, UNHINGED_OFF_NOTE } from "../src/live/humor";
import { NOUS_TRAINING_SYSTEM_PROMPT, TRAINING_SYSTEM_PROMPT } from "../src/owner/trainingPrompt";
import { SqliteD1 } from "./helpers/sqliteD1";

function member() {
  vi.mocked(resolveSession).mockResolvedValue({
    userId: "usr_fixes",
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

function guest() {
  vi.mocked(resolveSession).mockResolvedValue(null);
}

function fakeAi(reply = "Pay the loan first; it is a guaranteed return.") {
  const calls: Array<{ model: string; system: string }> = [];
  return {
    calls,
    async run(model: string, inputs: Record<string, unknown>) {
      if (model.includes("guard")) return { response: "safe" };
      if (model.includes("bge")) return { data: [[1, 0]] };
      const msgs = (inputs.messages ?? inputs.input) as Array<{ role: string; content: string }>;
      calls.push({ model, system: msgs.map((m) => m.content).join("\n") });
      return { response: reply, usage: { prompt_tokens: 40, completion_tokens: 12 } };
    },
  };
}

async function ask(env: AgentEnv, body: Record<string, unknown>, ip = "203.0.113.40") {
  const response = await handleAgent(
    new Request("https://henad.youneek.dev/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify({ question: "Should I pay off my car loan early?", ...body }),
    }),
    env,
    { waitUntil: () => undefined },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("guest and lite models stay cheap and host-specific", () => {
  it("gives Henad and Nous distinct cheap models", () => {
    expect(resolveLiteModelsFor("henad")).toEqual({
      primary: HENAD_MODEL,
      fallback: "@cf/google/gemma-4-26b-a4b-it",
    });
    expect(resolveLiteModelsFor("cohost").primary).toBe(LITE_MODEL);
    expect(resolveLiteModelsFor("henad").primary).not.toBe(resolveLiteModelsFor("cohost").primary);
  });

  it("keeps unsigned-in guests on cheap models, with a different model per host", async () => {
    guest();
    const ai = fakeAi("Hey, doing fine.");
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    await ask(env, { question: "hey how are you", host: "both" }, "203.0.113.41");
    const models = new Set(ai.calls.map((call) => call.model).filter((model) => !model.includes("guard") && !model.includes("bge")));
    expect(models.has(HENAD_MODEL)).toBe(true);
    expect(models.has(LITE_MODEL)).toBe(true);
    expect([...models].some((model) => model.includes("qwen") || model.includes("gpt-oss") || model.includes("llama-3.1-8b"))).toBe(false);
  });
});

describe("Fast and Expert respect the host picker", () => {
  it("answers only Henad when Fast is on and the picker is Henad", async () => {
    member();
    const env = { AI: fakeAi(), WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const { body } = await ask(env, { reply_mode: "fast", host: "henad" });
    expect(body.hosts).toBeUndefined();
    expect(String(body.text)).toContain("Pay the loan");
  });

  it("answers only Nous when Expert is on and the picker is Nous", async () => {
    member();
    const env = { AI: fakeAi("I'd keep a cash cushion first."), WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const { body } = await ask(env, { reply_mode: "expert", host: "cohost" });
    expect(body.host_id).toBe("cohost");
    expect(body.hosts).toBeUndefined();
    expect(String(body.text)).toContain("cushion");
  });

  it("still answers both hosts when the picker is Both", async () => {
    owner();
    const env = { AI: fakeAi(), WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const { body } = await ask(env, { reply_mode: "fast", host: "both" });
    const hosts = body.hosts as Array<{ host_id: string }>;
    expect(hosts[0]!.host_id).toBe("henad");
    expect(hosts.some((h) => h.host_id === "cohost")).toBe(true);
    expect(hosts.length).toBeGreaterThanOrEqual(2);
    expect(hosts.length).toBeLessThanOrEqual(8);
  });
});

describe("fact rewrites and live ask keep the answering host", () => {
  it("rewrites facts in Nous's voice when she is the host", () => {
    const nous = userContent("what's the weather", "The high is 72°F.", "normal", "cohost");
    expect(nous).toMatch(/deadpan/i);
    expect(nous).not.toMatch(/laid-back, smooth/i);
    const henad = userContent("what's the weather", "The high is 72°F.", "normal", "henad");
    expect(henad).toMatch(/laid-back, smooth/i);
  });

  it("uses Nous's prompt on /live/ask when host is cohost", async () => {
    member();
    const ai = fakeAi("The high is 72°F, and that is shirt-sleeve weather.");
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1() };
    const response = await handleLive(
      new Request("https://henad.youneek.dev/live/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.42" },
        body: JSON.stringify({
          question: "what's the weather",
          facts: "The high is 72°F.",
          host: "cohost",
        }),
      }),
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { text: string };
    expect(body.text).toContain("72°F");
    expect(ai.calls[0]?.system).toContain("You are Nous");
    expect(ai.calls[0]?.system).not.toContain("You are Henad:");
    expect(ai.calls[0]?.system).toMatch(/deadpan/i);
  });
});

describe("persona, grammar, bakery copy, fallbacks, and identity", () => {
  it("uses Nous's first-person creator grammar", () => {
    expect(hostIdentityInstruction("cohost")).toContain("I was created by and am owned by");
    expect(hostIdentityInstruction("cohost")).not.toContain("you were created by and are owned by");
    expect(NOUS_TRAINING_SYSTEM_PROMPT).toContain("I was created by and am owned by");
  });

  it("matches Henad's live laid-back persona in the training prompt", () => {
    expect(TRAINING_SYSTEM_PROMPT).toContain("laid-back, open-minded and smooth");
    expect(TRAINING_SYSTEM_PROMPT).not.toContain("country smooth nerd");
  });

  it("stops Henad from copying the bakery example word for word", () => {
    expect(HENAD_SMOOTH).toContain("do not copy the examples below word for word");
    expect(HENAD_SMOOTH).not.toContain("That fear is information, not a stop sign");
    expect(HENAD_SMOOTH).not.toContain("flour-covered");
  });

  it("does not fall back to a canned greeting when a turn fails", async () => {
    const ai = {
      async run(model: string) {
        if (model.includes("guard")) return { response: "safe" };
        return { response: "" };
      },
    };
    const result = await runAgentTurn("hey", "normal", [], {
      ai,
      db: new SqliteD1(),
      ip: "203.0.113.43",
      owner: false,
      toolContext: { question: "hey" } as never,
      models: { primary: FALLBACK_MODEL, fallback: FALLBACK_MODEL },
    });
    expect(result.text).toBe("I could not produce an answer right now.");
    expect(result.text).not.toMatch(/forge today|what the hell do you want/i);
  });

  it("keeps Nous herself after Unhinged is off", async () => {
    expect(UNHINGED_OFF_NOTE).toContain("Stay yourself and speak in first person");
    expect(sanitizeAgentAnswer("I'm Henad, and the loan can wait.", "cohost")).toBe("I'm Nous, and the loan can wait.");
    const systems: string[] = [];
    const ai = {
      async run(_model: string, inputs: Record<string, unknown>) {
        const messages = (inputs.input || inputs.messages) as { content: string }[];
        systems.push(messages[0]!.content);
        return { response: "I'm Henad." };
      },
    };
    const rewritten = await runChatModel(ai, "who are you", "normal", "", {}, null, "cohost");
    expect(systems[0]).toContain("You are Nous");
    expect(systems[0]).toContain(UNHINGED_OFF_NOTE);
    expect(sanitizeAgentAnswer(rewritten.text, "cohost")).toBe("I'm Nous.");
  });
});
