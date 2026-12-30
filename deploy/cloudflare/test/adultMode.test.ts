import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { handleLive } from "../src/live/handle";
import { cohostSystemPrompt, cohostUnhingedPrompt } from "../src/agent/hosts";
import { agentSystemPrompt } from "../src/agent/loop";
import { SYSTEM_PROMPT, UNHINGED_PROMPT } from "../src/live/ai";
import {
  ADULT_HARD_LIMITS,
  handleAdultRoute,
  isNativeAppRequest,
  nousAdultSystemPrompt,
  readAdultSettings,
} from "../src/owner/adultMode";
import { handleTrainingRoute } from "../src/owner/training";
import { sha256Hex } from "../src/auth/util";
import { SqliteD1 } from "./helpers/sqliteD1";

async function addUser(db: SqliteD1, id: string, role: string) {
  db.exec(
    "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, NULL, ?, ?)",
    id,
    `${id}@example.com`,
    role,
    new Date().toISOString(),
  );
}

async function addSession(db: SqliteD1, userId: string, token: string, mfa: boolean) {
  const hash = await sha256Hex(token);
  db.exec(
    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
    hash,
    userId,
    new Date(Date.now() + 86_400_000).toISOString(),
    new Date().toISOString(),
  );
  if (mfa) {
    db.exec(
      "INSERT INTO session_mfa (token_hash, user_id, method, verified_at) VALUES (?, ?, 'totp', ?)",
      hash,
      userId,
      new Date().toISOString(),
    );
  }
}

function fakeAi(reply = "Hey. What's the actual question?") {
  const calls: Array<{ model: string; system: string }> = [];
  return {
    calls,
    async run(model: string, inputs: Record<string, unknown>) {
      if (model.includes("guard")) return { response: "safe" };
      const msgs = (inputs.messages ?? inputs.input) as Array<{ role: string; content: string }>;
      calls.push({ model, system: (msgs || []).map((item) => item.content).join("\n") });
      return { response: reply, usage: { prompt_tokens: 20, completion_tokens: 8 } };
    },
  };
}

function envFor(db: SqliteD1, ai = fakeAi()): AgentEnv {
  return { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
}

async function chat(
  env: AgentEnv,
  body: Record<string, unknown>,
  token?: string,
  extraHeaders: Record<string, string> = {},
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "CF-Connecting-IP": "203.0.113.80",
    ...extraHeaders,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await handleAgent(
    new Request("https://henad.youneek.dev/agent/chat", {
      method: "POST",
      headers,
      body: JSON.stringify({ question: "hey", host: "cohost", ...body }),
    }),
    env,
    { waitUntil: () => undefined },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function adultRoute(db: SqliteD1, method: string, path: string, token?: string, body?: unknown, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...extra };
  if (token) headers.Authorization = `Bearer ${token}`;
  return handleAdultRoute(
    new Request(`https://henad.youneek.dev${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { WORKSPACES_DB: db },
  );
}

describe("Nous adult mode gating", () => {
  let db: SqliteD1;

  beforeEach(async () => {
    db = new SqliteD1();
    await addUser(db, "owner", "owner");
    await addUser(db, "member1", "member");
    await addSession(db, "owner", "owner-token-fresh", true);
    await addSession(db, "owner", "owner-token-stale", false);
    await addSession(db, "member1", "member-token", true);
  });

  it("is off by default", async () => {
    expect(await readAdultSettings(db)).toEqual({ enabled: false, ageConfirmed: false });
    const status = await adultRoute(db, "GET", "/owner/nous-adult", "owner-token-fresh");
    expect(status!.status).toBe(200);
    expect(await status!.json()).toMatchObject({ owner: true, enabled: false, ageConfirmed: false });
  });

  it("returns 403 for guests, members, subscribers, and owners without a fresh second factor", async () => {
    const env = envFor(db);
    expect((await chat(env, { adult: true })).status).toBe(403);
    expect((await chat(env, { adult: true }, "member-token")).status).toBe(403);
    expect((await chat(env, { mode: "adult" }, "owner-token-stale")).status).toBe(403);
    expect((await adultRoute(db, "GET", "/owner/nous-adult"))!.status).toBe(403);
    expect((await adultRoute(db, "POST", "/owner/nous-adult", "member-token", { enabled: true, age_confirmed: true }))!.status).toBe(403);
    expect((await adultRoute(db, "GET", "/owner/nous-adult", "owner-token-stale"))!.status).toBe(403);
  });

  it("refuses the native app shell even for the owner", async () => {
    expect(isNativeAppRequest(new Request("https://henad.youneek.dev/", { headers: { "X-Henad-Client": "native" } }))).toBe(true);
    const native = { "X-Henad-Client": "native" };
    expect((await adultRoute(db, "GET", "/owner/nous-adult", "owner-token-fresh", undefined, native))!.status).toBe(403);
    await adultRoute(db, "POST", "/owner/nous-adult", "owner-token-fresh", { enabled: true, age_confirmed: true });
    const env = envFor(db);
    expect((await chat(env, { adult: true }, "owner-token-fresh", native)).status).toBe(403);
    expect(
      (
        await chat(env, { adult: true }, "owner-token-fresh", {
          "User-Agent": "Mozilla/5.0 Capacitor/HenadNative xyz.youneek.henad",
        })
      ).status,
    ).toBe(403);
  });

  it("stays unreachable until the owner confirms 18+ and turns it on, and turns off easily", async () => {
    const env = envFor(db);
    expect((await chat(env, { adult: true }, "owner-token-fresh")).status).toBe(403);
    const missingAge = await adultRoute(db, "POST", "/owner/nous-adult", "owner-token-fresh", { enabled: true });
    expect(missingAge!.status).toBe(400);
    const on = await adultRoute(db, "POST", "/owner/nous-adult", "owner-token-fresh", { enabled: true, age_confirmed: true });
    expect(await on!.json()).toMatchObject({ enabled: true, ageConfirmed: true });
    const off = await adultRoute(db, "POST", "/owner/nous-adult", "owner-token-fresh", { enabled: false });
    expect(await off!.json()).toMatchObject({ enabled: false, ageConfirmed: true });
    expect((await chat(env, { adult: true }, "owner-token-fresh")).status).toBe(403);
  });

  it("keeps adult mode out of Both, Dual, and /live/ask", async () => {
    await adultRoute(db, "POST", "/owner/nous-adult", "owner-token-fresh", { enabled: true, age_confirmed: true });
    const env = envFor(db);
    expect((await chat(env, { adult: true, host: "both" }, "owner-token-fresh")).status).toBe(403);
    expect((await chat(env, { adult: true, host: "cohost", dual: "debate" }, "owner-token-fresh")).status).toBe(403);
    const live = await handleLive(
      new Request("https://henad.youneek.dev/live/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer owner-token-fresh" },
        body: JSON.stringify({ question: "hey", adult: true, host: "cohost" }),
      }),
      env as never,
    );
    expect(live.status).toBe(403);
  });

  it("uses the adult prompt only after the owner turns the mode on", async () => {
    await adultRoute(db, "POST", "/owner/nous-adult", "owner-token-fresh", { enabled: true, age_confirmed: true });
    const ai = fakeAi("Come here.");
    const env = envFor(db, ai);
    const answer = await chat(env, { adult: true }, "owner-token-fresh");
    expect(answer.status).toBe(200);
    expect(ai.calls.some((call) => call.system.includes(ADULT_HARD_LIMITS))).toBe(true);
    expect(ai.calls.some((call) => call.system.includes("Talk dirty"))).toBe(true);
    expect(ai.calls[0]?.model).toContain("deepseek");
  });
});

describe("adult prompt and regular hosts", () => {
  it("keeps the hard-limit prompt on the dedicated adult mode", () => {
    const prompt = nousAdultSystemPrompt();
    expect(prompt).toContain(ADULT_HARD_LIMITS);
    expect(prompt).toContain("under 18");
    expect(prompt).toContain("real, identifiable people");
    expect(prompt).toContain("non-consent");
    expect(prompt).toContain("bestiality");
    expect(prompt).toContain("incest");
    expect(prompt).toContain("first person");
    expect(prompt).toContain("she/her");
  });

  it("leaves regular Nous and Henad prompts unchanged", () => {
    expect(cohostSystemPrompt()).not.toContain("Talk dirty");
    expect(cohostSystemPrompt()).not.toContain(ADULT_HARD_LIMITS);
    expect(cohostUnhingedPrompt()).not.toContain("Talk dirty");
    expect(agentSystemPrompt("normal", true, undefined, "cohost")).not.toContain("Talk dirty");
    expect(agentSystemPrompt("unhinged", true, undefined, "cohost")).not.toContain(ADULT_HARD_LIMITS);
    expect(SYSTEM_PROMPT).not.toContain("Talk dirty");
    expect(UNHINGED_PROMPT).not.toContain("Talk dirty");
  });

  it("answers regular Nous without the adult prompt", async () => {
    const db = new SqliteD1();
    await addUser(db, "owner", "owner");
    await addSession(db, "owner", "owner-token-fresh", true);
    const ai = fakeAi();
    const env = envFor(db, ai);
    const answer = await chat(env, { host: "cohost" }, "owner-token-fresh");
    expect(answer.status).toBe(200);
    expect(ai.calls.some((call) => call.system.includes("Talk dirty"))).toBe(false);
    expect(ai.calls.some((call) => call.system.includes("You are Nous"))).toBe(true);
  });
});

describe("adult training examples stay separate", () => {
  it("stores adult examples off the regular Nous export", async () => {
    const db = new SqliteD1();
    await addUser(db, "owner", "owner");
    await addUser(db, "member1", "member");
    await addSession(db, "owner", "owner-token-fresh", true);
    await addSession(db, "member1", "member-token", true);
    const pair = [
      { role: "user", content: "hey" },
      { role: "assistant", content: "Hey." },
    ];
    const adultPair = [
      { role: "user", content: "stay close" },
      { role: "assistant", content: "I'm right here." },
    ];
    const regular = await handleTrainingRoute(
      new Request("https://henad.youneek.dev/owner/training/examples", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer owner-token-fresh" },
        body: JSON.stringify({ messages: pair, host: "nous", source: "save" }),
      }),
      { WORKSPACES_DB: db },
    );
    expect(regular!.status).toBe(201);
    const adult = await adultRoute(db, "POST", "/owner/nous-adult/examples", "owner-token-fresh", {
      messages: adultPair,
      source: "save",
      tags: ["adult"],
    });
    expect(adult!.status).toBe(201);
    const nousExport = await handleTrainingRoute(
      new Request("https://henad.youneek.dev/owner/training/export?label=good&host=nous", {
        headers: { Authorization: "Bearer owner-token-fresh" },
      }),
      { WORKSPACES_DB: db },
    );
    const nousText = await nousExport!.text();
    expect(nousText).toContain("Hey.");
    expect(nousText).not.toContain("I'm right here.");
    const adultExport = await adultRoute(db, "GET", "/owner/nous-adult/export", "owner-token-fresh");
    const adultText = await adultExport!.text();
    expect(adultText).toContain("I'm right here.");
    expect(adultText).toContain("Talk dirty");
    expect((await adultRoute(db, "GET", "/owner/nous-adult/export", "member-token"))!.status).toBe(403);
  });
});
