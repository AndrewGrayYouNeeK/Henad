import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import {
  BONG_BEHAVIORS,
  beginBongHigh,
  consumeBongExchange,
  detectBongCommand,
  loadBongState,
  pickBehavior,
  pickDuration,
} from "../src/agent/bong";
import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { resolveSession } from "../src/auth/session";
import { SqliteD1 } from "./helpers/sqliteD1";

function member() {
  vi.mocked(resolveSession).mockResolvedValue({
    userId: "usr_bong",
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
    userId: "usr_owner_bong",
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

function fakeAi(reply = "The overnight futures barely moved.") {
  const calls: string[] = [];
  return {
    calls,
    async run(model: string, inputs: Record<string, unknown>) {
      if (String(model).includes("guard")) return { response: "safe" };
      const msgs = (inputs.messages ?? inputs.input) as Array<{ role?: string; content?: string }> | undefined;
      calls.push(JSON.stringify(msgs ?? inputs));
      return { response: reply };
    },
  };
}

async function ask(env: AgentEnv, body: Record<string, unknown>, ip = "203.0.113.90") {
  const response = await handleAgent(
    new Request("https://henad.youneek.dev/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify(body),
    }),
    env,
    { waitUntil: () => undefined },
  );
  const type = response.headers.get("Content-Type") || "";
  if (type.includes("ndjson")) {
    const events = (await response.text())
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    return { status: response.status, body: events, stream: true as const };
  }
  return { status: response.status, body: (await response.json()) as Record<string, unknown>, stream: false as const };
}

describe("bong command detector", () => {
  it("fires only on an explicit command addressed to a host or to you", () => {
    expect(detectBongCommand("Henad, hit the bong", "both")).toEqual({ host: "henad" });
    expect(detectBongCommand("Nous smoke some weed", "henad")).toEqual({ host: "cohost" });
    expect(detectBongCommand("take a bong rip", "cohost")).toEqual({ host: "cohost" });
    expect(detectBongCommand("you hit the bong", "henad")).toEqual({ host: "henad" });
    expect(detectBongCommand("please smoke weed", "both")).toEqual({ host: "henad" });
    expect(detectBongCommand("Nous, take a bong hit", "both")).toEqual({ host: "cohost" });
    expect(detectBongCommand("can you hit the bong?", "henad")).toEqual({ host: "henad" });
    expect(detectBongCommand("tell Henad to hit the bong", "both")).toEqual({ host: "henad" });
    expect(detectBongCommand("hit the bong, Nous", "henad")).toEqual({ host: "cohost" });
  });

  it("does not fire on talk about weed, news, or a whether-question", () => {
    const negatives = [
      "do you smoke weed?",
      "Does Henad smoke weed?",
      "What's the news on cannabis legalization?",
      "Tell me about weed policy in Canada",
      "Weed is still illegal in some states",
      "People smoke weed at concerts",
      "Henad, people smoke weed at concerts",
      "Henad said hit the bong",
      "I smoke weed sometimes",
      "I was reading about bongs in a history article",
      "How do bongs work?",
      "Should cannabis be legal?",
      "hey how are you",
    ];
    for (const phrase of negatives) {
      expect(detectBongCommand(phrase, "both"), phrase).toBeNull();
    }
  });
});

describe("bong duration and behavior rotation", () => {
  it("picks a window of 2 to 4 exchanges", () => {
    expect(pickDuration(() => 0)).toBe(2);
    expect(pickDuration(() => 0.99)).toBe(4);
    for (let i = 0; i < 20; i += 1) {
      const n = pickDuration(() => i / 20);
      expect(n).toBeGreaterThanOrEqual(2);
      expect(n).toBeLessThanOrEqual(4);
    }
  });

  it("never repeats the same post-hit behavior twice in a row", () => {
    for (const last of BONG_BEHAVIORS) {
      for (let i = 0; i < 12; i += 1) {
        expect(pickBehavior("henad", last, () => i / 12)).not.toBe(last);
        expect(pickBehavior("cohost", last, () => i / 12)).not.toBe(last);
      }
    }
  });

  it("counts the high window down and then returns to normal", async () => {
    const db = new SqliteD1();
    const started = await beginBongHigh(db, "user:window", "henad", () => 0);
    expect(started.remaining).toBe(2);
    expect(started.highHost).toBe("henad");
    const first = await consumeBongExchange(db, "user:window", started);
    expect(first.remaining).toBe(1);
    expect(first.highHost).toBe("henad");
    const second = await consumeBongExchange(db, "user:window", first);
    expect(second.remaining).toBe(0);
    expect(second.highHost).toBeNull();
    const loaded = await loadBongState(db, "user:window");
    expect(loaded.highHost).toBeNull();
    expect(loaded.lastHenad).toBe(started.behavior);
  });
});

describe("/agent/chat bong Easter egg", () => {
  it("answers a Henad command with Nous handing the bong, without calling the model", async () => {
    member();
    const ai = fakeAi();
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const result = await ask(env, { question: "Henad, hit the bong", host: "both" });
    expect(result.status).toBe(200);
    const body = result.body as Record<string, unknown>;
    const hosts = body.hosts as Array<{ host_id: string; text: string }>;
    expect(hosts).toHaveLength(2);
    expect(hosts[0]?.host_id).toBe("henad");
    expect(hosts[0]?.text.toLowerCase()).toContain("bong");
    expect(hosts[0]?.text).toMatch(/\b(I|me|my|Okay|Alright|Yeah)\b/);
    expect(hosts[0]?.text).not.toMatch(/\bHenad\b/);
    expect(hosts[1]?.host_id).toBe("cohost");
    expect(hosts[1]?.text).toBe("Here you go.");
    expect(body.bong).toMatchObject({ hit: true, play_sound: true, high_host: "henad", rasp: false });
    expect(ai.calls.length).toBe(0);
  });

  it("lets Henad hand the bong when Nous is commanded, including the owner view", async () => {
    owner();
    const ai = fakeAi();
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const result = await ask(env, { question: "Nous smoke some weed", host: "cohost" });
    const body = result.body as Record<string, unknown>;
    const hosts = body.hosts as Array<{ host_id: string; text: string }>;
    expect(hosts[0]?.host_id).toBe("cohost");
    expect(hosts[1]?.host_id).toBe("henad");
    expect(hosts[1]?.text).toBe("Here you go.");
    expect(ai.calls.length).toBe(0);
  });

  it("works for a guest text turn and never fires without a command", async () => {
    guest();
    const ai = fakeAi("Guest answer stays ordinary.");
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const miss = await ask(env, { question: "do you smoke weed?", host: "henad" }, "203.0.113.91");
    expect((miss.body as { text?: string }).text).toContain("ordinary");
    expect(ai.calls.length).toBeGreaterThan(0);
    const hit = await ask(env, { question: "hit the bong", host: "henad" }, "203.0.113.91");
    const hosts = (hit.body as { hosts?: Array<{ text: string }> }).hosts;
    expect(hosts?.[1]?.text).toBe("Here you go.");
  });

  it("adds the temporary behavior only during the high window", async () => {
    member();
    const db = new SqliteD1();
    const ai = fakeAi("I lost the thread for a second.");
    const env = { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
    await ask(env, { question: "Henad, hit the bong", host: "henad" }, "203.0.113.92");
    const scopeRow = db.rows("SELECT scope, remaining, high_host FROM bong_easter")[0] as
      | { scope: string; remaining: number; high_host: string }
      | undefined;
    expect(scopeRow?.high_host).toBe("henad");
    expect(Number(scopeRow?.remaining)).toBeGreaterThanOrEqual(2);
    ai.calls.length = 0;
    const high = await ask(env, { question: "hey", host: "henad" }, "203.0.113.92");
    expect((high.body as { bong?: { rasp?: boolean; high_host?: string } }).bong).toMatchObject({
      rasp: true,
      high_host: "henad",
    });
    expect(ai.calls.some((call) => /Temporary high window only/.test(call))).toBe(true);
    const scope = String(scopeRow?.scope || "");
    let state = await loadBongState(db, scope);
    for (let i = 0; i < 4 && state.remaining > 0; i += 1) {
      await ask(env, { question: "hey", host: "henad" }, "203.0.113.92");
      state = await loadBongState(db, scope);
    }
    ai.calls.length = 0;
    const normal = await ask(env, { question: "hey", host: "henad" }, "203.0.113.92");
    expect((normal.body as { bong?: unknown }).bong).toBeUndefined();
    expect(ai.calls.some((call) => /Temporary high window only/.test(call))).toBe(false);
  });
});
