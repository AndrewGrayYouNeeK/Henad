import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { resolveSession } from "../src/auth/session";
import { SqliteD1 } from "./helpers/sqliteD1";

const MODEL_NAME = /qwen|glm|gemma|gpt-oss|llama|deepseek|zhipu|@cf\//i;

function fakeAi() {
  const calls: string[] = [];
  return {
    calls,
    async run(model: string, inputs: Record<string, unknown>) {
      calls.push(model);
      if (model.includes("bge")) return { data: [[1, 0], [0.8, 0.6]] };
      if (model.includes("guard")) return { response: "safe" };
      const msgs = (inputs.messages ?? inputs.input) as Array<{ role: string; content: string }>;
      const all = msgs.map((m) => m.content).join("\n");
      let text = "Pay the loan first, it's a guaranteed 6.9%.";
      if (all.includes("final synthesis")) {
        text = JSON.stringify({
          outcome: "partial",
          answer: "Get the match, then mostly the loan.",
          agree: ["Match first"],
          disagree: [{ point: "Habit money", a: "none", b: "a little" }],
          evidence: [{ claim: "Debt payoff is risk-free", side: "both", support: "strong" }],
          confidence: "medium",
          confidence_why: "Depends on the match",
          open_questions: [],
        });
      } else if (all.includes("Cross-examine") || all.includes("stress-test")) {
        text = 'You skipped the match. @@{"severity":"major","targets":[{"quote":"loan first","why":"match beats it"}]}';
      } else if (all.includes("Now answer")) {
        text = 'Fair, match first. @@{"stance":"revised","final":"Match, then the loan.","change_mind":"no match"}';
      }
      return { response: text, usage: { prompt_tokens: 200, completion_tokens: 40 } };
    },
  };
}

function member(role = "member") {
  vi.mocked(resolveSession).mockResolvedValue({
    userId: "usr_dual",
    email: "a@example.com",
    role,
    tokenHash: "t",
    mfaVerifiedAt: null,
    owner: role === "owner",
    mfaFresh: role === "owner",
  } as never);
}

async function ask(env: AgentEnv, body: Record<string, unknown>) {
  const response = await handleAgent(
    new Request("https://henad.youneek.dev/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.9" },
      body: JSON.stringify({ question: "Pay off my car loan or invest?", host: "both", ...body }),
    }),
    env,
    { waitUntil: () => undefined },
  );
  return response;
}

async function lines(response: Response): Promise<Array<Record<string, unknown>>> {
  const text = await response.text();
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("/agent/chat dual", () => {
  it("streams a member Debate without model names, then saves it for feedback", async () => {
    member();
    const db = new SqliteD1();
    const ai = fakeAi();
    const env = { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
    const response = await ask(env, { dual: "debate", stream: true });
    expect(response.headers.get("Content-Type")).toContain("ndjson");
    const raw = await response.clone().text().catch(() => "");
    const events = raw ? raw.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : await lines(response);
    const stages = events.map((e: Record<string, unknown>) => e.stage);
    expect(stages[0]).toBe("start");
    expect(stages.filter((s: unknown) => s === "dual_message").length).toBeGreaterThanOrEqual(4);
    expect(stages).toContain("dual_synthesis");
    expect(stages[stages.length - 1]).toBe("done");
    expect(raw).not.toMatch(MODEL_NAME);
    expect(ai.calls.some((m) => m.includes("bge"))).toBe(true);
    const synth = events.find((e: Record<string, unknown>) => e.stage === "dual_synthesis") as { conversation_id: string };
    const vote = await handleAgent(
      new Request("https://henad.youneek.dev/agent/dual/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: synth.conversation_id, pick: "synthesis" }),
      }),
      env,
    );
    expect(vote.status).toBe(200);
    expect(db.rows("SELECT pick FROM dual_feedback")).toEqual([{ pick: "synthesis" }]);
    const saved = db.rows("SELECT content FROM chat_messages ORDER BY rowid").map((r) => String(r.content));
    expect(saved.some((c) => c.startsWith("[Synthesis] "))).toBe(true);
  });

  it("falls back to the regular Both answer with a notice after 5 runs", async () => {
    member();
    const db = new SqliteD1();
    const env = { AI: fakeAi(), WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
    for (let i = 0; i < 5; i += 1) {
      const ok = await ask(env, { dual: "collaborative" });
      const body = (await ok.json()) as { dual?: unknown };
      expect(body.dual).toBeTruthy();
    }
    const sixth = await ask(env, { dual: "debate", stream: true });
    const events = await lines(sixth);
    const notice = events.find((e) => e.stage === "dual_notice");
    expect(String(notice?.notice)).toContain("5 Dual Thinking runs");
    expect(events.some((e) => e.stage === "dual_message")).toBe(false);
    expect(events.some((e) => e.stage === "main" || e.stage === "opener")).toBe(true);
  });

  it("runs the picked Dual Thinking mode even while Fast is selected", async () => {
    member();
    const db = new SqliteD1();
    const ai = fakeAi();
    const env = { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
    const response = await ask(env, { dual: "debate", reply_mode: "fast", stream: true });
    const events = await lines(response);
    const stages = events.map((e) => e.stage);
    expect(stages[0]).toBe("start");
    expect(events[0]?.dual).toBe("debate");
    expect(stages.filter((s) => s === "dual_message").length).toBeGreaterThanOrEqual(4);
    expect(stages).toContain("dual_synthesis");
    expect(stages).not.toContain("opener");
    // Non-streaming callers get the same labelled Challenge run.
    const plain = (await (await ask(env, { dual: "synthesis", reply_mode: "fast" })).json()) as { dual?: { mode: string } };
    expect(plain.dual?.mode).toBe("synthesis");
  });

  it("keeps the 5-a-day limit on Dual Thinking in Fast, then falls back to the plain Fast answer", async () => {
    member();
    const db = new SqliteD1();
    const env = { AI: fakeAi(), WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
    for (let i = 0; i < 5; i += 1) {
      const body = (await (await ask(env, { dual: "collaborative", reply_mode: "fast" })).json()) as { dual?: unknown };
      expect(body.dual).toBeTruthy();
    }
    const events = await lines(await ask(env, { dual: "debate", reply_mode: "fast", stream: true }));
    expect(String(events.find((e) => e.stage === "dual_notice")?.notice)).toContain("5 Dual Thinking runs");
    expect(events.some((e) => e.stage === "dual_message")).toBe(false);
    expect(events.some((e) => e.stage === "main" || e.stage === "opener")).toBe(true);
  });

  it("without a Dual Thinking mode, Fast still gives the plain two-host answer", async () => {
    member();
    const env = { AI: fakeAi(), WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const events = await lines(await ask(env, { reply_mode: "fast", stream: true }));
    expect(events.some((e) => String(e.stage).startsWith("dual_"))).toBe(false);
    expect(events.some((e) => e.stage === "main")).toBe(true);
  });

  it("saves Dual Thinking first takes in the order they arrived", async () => {
    member();
    const db = new SqliteD1();
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        if (model.includes("bge")) return { data: [[1, 0], [0.8, 0.6]] };
        if (model.includes("guard")) return { response: "safe" };
        if (!model.includes("glm") && !model.includes("gemma")) {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        const msgs = (inputs.messages ?? inputs.input) as Array<{ role: string; content: string }>;
        const all = msgs.map((m) => m.content).join("\n");
        let text = model.includes("glm") || model.includes("gemma")
          ? "Nous first take: keep a cash cushion, then split the rest."
          : "Henad later take: pay the loan first, it's a guaranteed 6.9%.";
        if (all.includes("final synthesis")) {
          text = JSON.stringify({
            outcome: "partial",
            answer: "Get the match, then mostly the loan.",
            agree: ["Match first"],
            disagree: [{ point: "Habit money", a: "none", b: "a little" }],
            evidence: [{ claim: "Debt payoff is risk-free", side: "both", support: "strong" }],
            confidence: "medium",
            confidence_why: "Depends on the match",
            open_questions: [],
          });
        } else if (all.includes("Cross-examine") || all.includes("stress-test")) {
          text = 'You skipped the match. @@{"severity":"major","targets":[{"quote":"loan first","why":"match beats it"}]}';
        } else if (all.includes("Now answer")) {
          text = 'Fair, match first. @@{"stance":"revised","final":"Match, then the loan.","change_mind":"no match"}';
        }
        return { response: text, usage: { prompt_tokens: 200, completion_tokens: 40 } };
      },
    };
    const env = { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
    const events = await lines(await ask(env, { dual: "synthesis", stream: true }));
    const firstTakes = events
      .filter((event) => event.stage === "dual_message")
      .map((event) => event.message as { type?: string; speaker?: string })
      .filter((message) => message?.type === "INITIAL_ANALYSIS")
      .map((message) => message.speaker);
    expect(firstTakes).toEqual(["cohost", "henad"]);
    const saved = db.rows("SELECT content FROM chat_messages WHERE role = 'assistant' ORDER BY rowid").map((row) => String(row.content));
    expect(saved[0]?.startsWith("[Nous] ")).toBe(true);
    expect(saved[0]).toContain("Nous first take");
    expect(saved[1]).toContain("Henad later take");
    expect(saved[1]?.startsWith("[Nous] ")).toBe(false);
  });

  it("shows model metadata to the owner only", async () => {
    member("owner");
    const env = { AI: fakeAi(), WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const response = await ask(env, { dual: "debate" });
    const body = (await response.json()) as { dual: { messages: Array<{ meta?: { model_id: string } }> } };
    expect(body.dual.messages[0]?.meta?.model_id).toBeTruthy();
  });
});
