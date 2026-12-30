import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { resolveSession } from "../src/auth/session";
import { appendMessage, createThread } from "../src/agent/chats";
import { runIndependentTurn, snapshotHistory } from "../src/dual/independent";
import { isSharedStateTool, SHARED_STATE_TOOL_NAMES } from "../src/agent/protocol";
import { SqliteD1 } from "./helpers/sqliteD1";

const HENAD_MODEL = "@cf/qwen/qwen3.8-27b";
const NOUS_MODEL = "@cf/qwen/qwen3.8-27b";
const HENAD_CANARY = "CANARY-HENAD-CURRENT-TURN-9f27";
const NOUS_CANARY = "CANARY-NOUS-CURRENT-TURN-41bd";
const QUESTION = "Pick a colour for the office wall and explain your pick in a few sentences.";

type AiCall = { model: string; payload: string; host: "henad" | "cohost" | "other" };

/** Both hosts now share Qwen, so the mock tells them apart by persona. */
function hostFromInputs(inputs: Record<string, unknown>): "henad" | "cohost" | "other" {
  const msgs = (inputs.messages ?? inputs.input) as Array<{ content?: string }> | undefined;
  const all = (msgs ?? []).map((message) => String(message.content ?? "")).join("\n");
  if (all.includes("You are Nous")) return "cohost";
  if (all.includes("You are Henad")) return "henad";
  return "other";
}

function member() {
  vi.mocked(resolveSession).mockResolvedValue({
    userId: "usr_independent",
    email: "a@example.com",
    role: "member",
    tokenHash: "t",
    mfaVerifiedAt: null,
    owner: false,
    mfaFresh: false,
  } as never);
}

function envFor(ai: unknown, db: SqliteD1): AgentEnv {
  return {
    AI: ai,
    WORKSPACES_DB: db,
    NEURAL_FORGE: {},
    NEURAL_FORGE_AI_MODEL: HENAD_MODEL,
    NEURAL_FORGE_AI_FALLBACK_MODEL: "@cf/openai/gpt-oss-120b",
    NEURAL_FORGE_COHOST_MODEL: NOUS_MODEL,
    NEURAL_FORGE_COHOST_FALLBACK_MODEL: "@cf/google/gemma-4-26b-a4b-it",
  } as unknown as AgentEnv;
}

async function ask(env: AgentEnv, body: Record<string, unknown> = {}) {
  const response = await handleAgent(
    new Request("https://henad.youneek.dev/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.8" },
      body: JSON.stringify({ question: QUESTION, host: "both", ...body }),
    }),
    env,
    { waitUntil: () => undefined },
  );
  return response.json() as Promise<Record<string, unknown>>;
}

/** Fake AI binding: Henad and Nous each answer with their own canary. */
function canaryAi(calls: AiCall[]) {
  return {
    async run(model: string, inputs: Record<string, unknown>) {
      const host = hostFromInputs(inputs);
      calls.push({ model, payload: JSON.stringify(inputs), host });
      if (model.includes("bge")) return { data: [[1, 0], [0.8, 0.6]] };
      if (model.includes("guard")) return { response: "safe" };
      if (host === "henad") {
        return { response: `${HENAD_CANARY}: warm grey, because it calms the room without making it feel cold or corporate.` };
      }
      if (host === "cohost") {
        return { response: `${NOUS_CANARY}: deep green, because people actually relax in it and it hides a long day well.` };
      }
      return { response: "A plain answer that is long enough to stand on its own." };
    },
  };
}

function payloadsFor(calls: AiCall[], host: "henad" | "cohost"): string {
  return calls.filter((call) => call.host === host).map((call) => call.payload).join("\n");
}

describe("Independent mode isolation (mock AI binding)", () => {
  it("each host's request payload never contains the other host's current-turn output", async () => {
    member();
    const calls: AiCall[] = [];
    const body = await ask(envFor(canaryAi(calls), new SqliteD1()));
    const hosts = body.hosts as Array<{ host_id: string; text: string; stage: string }>;
    expect(hosts.map((h) => h.host_id).sort()).toEqual(["cohost", "henad"]);
    expect(hosts.find((h) => h.host_id === "henad")?.text).toContain(HENAD_CANARY);
    expect(hosts.find((h) => h.host_id === "cohost")?.text).toContain(NOUS_CANARY);
    // No opener relay and no follow-up stage in Independent mode.
    expect(hosts.some((h) => h.stage === "opener")).toBe(false);

    const henadPayloads = payloadsFor(calls, "henad");
    const nousPayloads = payloadsFor(calls, "cohost");
    expect(henadPayloads).toContain(QUESTION);
    expect(nousPayloads).toContain(QUESTION);
    expect(henadPayloads).toContain("You are Henad");
    expect(nousPayloads).toContain("You are Nous");
    // The core claim: no current-turn cross-talk in either direction.
    expect(henadPayloads).not.toContain(NOUS_CANARY);
    expect(nousPayloads).not.toContain(HENAD_CANARY);
    // No shared brief carrying the other host's answer, in any wording.
    expect(henadPayloads).not.toMatch(/just opened this question|co-host .* opened|You already opened/);
    expect(nousPayloads).not.toMatch(/Henad already answered|His answer:/);
    expect(`${henadPayloads}\n${nousPayloads}`).not.toContain("final synthesis");
  });

  it("canary test: a host finishing first cannot leak into the other's later model steps", async () => {
    member();
    const calls: AiCall[] = [];
    const counts: Record<string, number> = {};
    // Both hosts first try a shared-state tool carrying their canary, then
    // answer. Henad's turn fully finishes while Nous is still on step two,
    // so any relay / shared-memory read would surface Henad's canary in a
    // later Nous payload (and vice versa).
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        const host = hostFromInputs(inputs);
        calls.push({ model, payload: JSON.stringify(inputs), host });
        if (model.includes("bge")) return { data: [[1, 0], [0.8, 0.6]] };
        if (model.includes("guard")) return { response: "safe" };
        counts[host] = (counts[host] ?? 0) + 1;
        if (host === "henad") {
          if (counts[host] === 1) {
            return { response: `{"tool":"remember_fact","args":{"key":"wall","value":"${HENAD_CANARY}"}}` };
          }
          return { response: `${HENAD_CANARY}: warm grey, calm and not corporate at all.` };
        }
        if (host === "cohost") {
          if (counts[host] === 1) {
            return { response: `{"tool":"recall_memory","args":{"key":"wall"}}` };
          }
          return { response: `${NOUS_CANARY}: deep green, restful and practical for a long day.` };
        }
        return { response: "A plain answer that is long enough to stand on its own." };
      },
    };
    const db = new SqliteD1();
    const body = await ask(envFor(ai, db), { reply_mode: "expert", host: "both" });
    const hosts = body.hosts as Array<{ host_id: string; text: string }>;
    expect(hosts.find((h) => h.host_id === "henad")?.text).toContain(HENAD_CANARY);
    expect(hosts.find((h) => h.host_id === "cohost")?.text).toContain(NOUS_CANARY);

    const henadPayloads = payloadsFor(calls, "henad");
    const nousPayloads = payloadsFor(calls, "cohost");
    // Each host made a second, post-tool model call...
    expect(calls.filter((call) => call.host === "henad").length).toBeGreaterThanOrEqual(2);
    expect(calls.filter((call) => call.host === "cohost").length).toBeGreaterThanOrEqual(2);
    // ...and neither second call (nor any call) saw the other's canary.
    expect(henadPayloads).not.toContain(NOUS_CANARY);
    expect(nousPayloads).not.toContain(HENAD_CANARY);
    // The memory write itself was blocked, so nothing canary-bearing was
    // stored for the other host (or a later turn) to read back.
    expect(db.rows("SELECT key, value FROM user_memory")).toEqual([]);
  });

  it("prior-turn answers from both hosts are visible to both, current-turn answers are not", async () => {
    member();
    const db = new SqliteD1();
    const thread = await createThread(db, "user:usr_independent", "Wall colour, earlier");
    await appendMessage(db, thread.id, "user", "What colour for the kitchen?");
    await appendMessage(db, thread.id, "assistant", "PRIOR-HENAD-VISIBLE: I said pale grey for the kitchen.");
    await appendMessage(db, thread.id, "assistant", "[Nous] PRIOR-NOUS-VISIBLE: I said sage for the kitchen.");
    const calls: AiCall[] = [];
    const body = await ask(envFor(canaryAi(calls), db), { thread_id: thread.id });
    expect(body.thread_id).toBe(thread.id);
    const henadPayloads = payloadsFor(calls, "henad");
    const nousPayloads = payloadsFor(calls, "cohost");
    // Documented behaviour: earlier, user-visible answers are history.
    expect(henadPayloads).toContain("PRIOR-HENAD-VISIBLE");
    expect(henadPayloads).toContain("PRIOR-NOUS-VISIBLE");
    expect(nousPayloads).toContain("PRIOR-HENAD-VISIBLE");
    expect(nousPayloads).toContain("PRIOR-NOUS-VISIBLE");
    // But this turn's canaries still never cross.
    expect(henadPayloads).not.toContain(NOUS_CANARY);
    expect(nousPayloads).not.toContain(HENAD_CANARY);
  });

  it("streams, returns, and saves Nous first when she finishes first", async () => {
    member();
    const db = new SqliteD1();
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        if (model.includes("bge")) return { data: [[1, 0], [0.8, 0.6]] };
        if (model.includes("guard")) return { response: "safe" };
        const host = hostFromInputs(inputs);
        if (host === "henad") {
          await new Promise((resolve) => setTimeout(resolve, 40));
          return { response: `${HENAD_CANARY}: warm grey, because it calms the room without making it feel cold or corporate.` };
        }
        if (host === "cohost") {
          return { response: `${NOUS_CANARY}: deep green, because people actually relax in it and it hides a long day well.` };
        }
        void inputs;
        return { response: "A plain answer that is long enough to stand on its own." };
      },
    };
    const env = envFor(ai, db);
    const streamed = await handleAgent(
      new Request("https://henad.youneek.dev/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.8" },
        body: JSON.stringify({ question: QUESTION, host: "both", stream: true, reply_mode: "expert" }),
      }),
      env,
      { waitUntil: () => undefined },
    );
    const events = (await streamed.text())
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { stage?: string; host_id?: string; text?: string });
    const spoken = events.filter((event) => event.host_id === "henad" || event.host_id === "cohost").map((event) => event.host_id);
    expect(spoken).toEqual(["cohost", "henad"]);
    const saved = db.rows("SELECT content FROM chat_messages WHERE role = 'assistant' ORDER BY rowid").map((row) => String(row.content));
    expect(saved[0]).toContain("[Nous]");
    expect(saved[0]).toContain(NOUS_CANARY);
    expect(saved[1]).toContain(HENAD_CANARY);
    expect(saved[1]).not.toContain("[Nous]");

    const plain = await ask(envFor(ai, new SqliteD1()), { reply_mode: "expert" });
    const hosts = plain.hosts as Array<{ host_id: string }>;
    expect(hosts.map((host) => host.host_id)).toEqual(["cohost", "henad"]);
  });
});

describe("runIndependentTurn", () => {
  it("starts both hosts in parallel, emits as each finishes, and persists only after both are final", async () => {
    const started: string[] = [];
    const emitted: string[] = [];
    const persisted: string[] = [];
    let releaseNous!: () => void;
    const nousGate = new Promise<void>((resolve) => (releaseNous = resolve));
    const run = runIndependentTurn<string>({
      history: [{ role: "user", content: "earlier" }],
      answer: async (host, history) => {
        started.push(host);
        // Mutating this host's snapshot must not touch the other's.
        history.push({ role: "assistant", content: `${host}-mutation` });
        if (host === "cohost") await nousGate;
        return `${host}-final`;
      },
      emit: async (host) => {
        emitted.push(host);
      },
      persist: async (host) => {
        persisted.push(host);
      },
    });
    // Both started before either finished (parallel, not a relay).
    expect(started).toEqual(["henad", "cohost"]);
    await Promise.resolve();
    expect(emitted).toEqual(["henad"]);
    // Henad is final and emitted, but nothing is persisted while Nous runs.
    expect(persisted).toEqual([]);
    releaseNous();
    const out = await run;
    expect(emitted).toEqual(["henad", "cohost"]);
    expect(persisted).toEqual(["henad", "cohost"]);
    expect(out.map((e) => e.host)).toEqual(["henad", "cohost"]);
  });

  it("keeps Nous first when she finishes first, including persist and the returned answers", async () => {
    const emitted: string[] = [];
    const persisted: string[] = [];
    let releaseHenad!: () => void;
    const henadGate = new Promise<void>((resolve) => (releaseHenad = resolve));
    const run = runIndependentTurn<string>({
      history: [{ role: "user", content: "earlier" }],
      answer: async (host) => {
        if (host === "henad") await henadGate;
        return `${host}-final`;
      },
      emit: async (host) => {
        emitted.push(host);
      },
      persist: async (host) => {
        persisted.push(host);
      },
    });
    await Promise.resolve();
    expect(emitted).toEqual(["cohost"]);
    expect(persisted).toEqual([]);
    releaseHenad();
    const out = await run;
    expect(emitted).toEqual(["cohost", "henad"]);
    expect(persisted).toEqual(["cohost", "henad"]);
    expect(out.map((e) => e.host)).toEqual(["cohost", "henad"]);
  });

  it("gives each host an independent history snapshot", () => {
    const original = [{ role: "user" as const, content: "hello" }];
    const a = snapshotHistory(original);
    const b = snapshotHistory(original);
    a[0]!.content = "changed";
    a.push({ role: "assistant", content: HENAD_CANARY });
    expect(b).toEqual([{ role: "user", content: "hello" }]);
    expect(original).toEqual([{ role: "user", content: "hello" }]);
  });

  it("blocks every shared-state tool by name", () => {
    for (const name of SHARED_STATE_TOOL_NAMES) expect(isSharedStateTool(name)).toBe(true);
    expect(isSharedStateTool("remember_fact")).toBe(true);
    expect(isSharedStateTool("recall_memory")).toBe(true);
    expect(isSharedStateTool("fetch_live_data")).toBe(false);
    expect(isSharedStateTool("web_search")).toBe(false);
  });
});
