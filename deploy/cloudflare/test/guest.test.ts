import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn(async () => null) };
});

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { HENAD_MODEL } from "../src/agent/hosts";
import {
  GUEST_FREE_MESSAGES,
  guestCookieFrom,
  guestLimitMessage,
  guestStatus,
  reserveGuestMessage,
  resolveGuestCaps,
} from "../src/agent/guest";
import { isPublicPath } from "../src/auth/gate";
import { SqliteD1 } from "./helpers/sqliteD1";

function request(cookie?: string, ip = "203.0.113.7"): Request {
  const headers = new Headers({ "CF-Connecting-IP": ip });
  if (cookie) headers.set("Cookie", `henad_guest=${cookie}`);
  return new Request("https://henad.youneek.dev/agent/chat", { method: "POST", headers });
}

describe("guest trial gate", () => {
  it("lets anonymous callers reach only guest chat and guest status", () => {
    expect(isPublicPath("POST", "/agent/chat")).toBe(true);
    expect(isPublicPath("GET", "/agent/guest/status")).toBe(true);
    expect(isPublicPath("GET", "/examples/debate-car-loan-or-invest")).toBe(true);
    expect(isPublicPath("GET", "/tools")).toBe(true);
    expect(isPublicPath("GET", "/questions")).toBe(true);
    expect(isPublicPath("GET", "/pricing")).toBe(true);
    for (const [method, path] of [
      ["GET", "/agent/chat"],
      ["GET", "/agent/chats"],
      ["POST", "/agent/vision"],
      ["POST", "/voice/speak"],
      ["GET", "/agent/memory"],
    ] as const) {
      expect(isPublicPath(method, path)).toBe(false);
    }
  });
});

describe("/agent/chat as a guest", () => {
  it("answers 3 text messages on the lite lane, then 429s; voice spends nothing", async () => {
    const db = new SqliteD1();
    const calls: string[] = [];
    const payloads: Array<Record<string, unknown>> = [];
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        calls.push(model);
        if (model === HENAD_MODEL) payloads.push(inputs);
        return { response: "Hey, doing fine. What's on your mind?" };
      },
    };
    const env = { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
    const post = (body: Record<string, unknown>, cookie?: string) =>
      handleAgent(
        new Request("https://henad.youneek.dev/agent/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "203.0.113.20",
            ...(cookie ? { Cookie: cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
        env,
        { waitUntil: () => undefined },
      );

    // Voice is account-only and refused before a guest message is spent.
    const voice = await post({ question: "hey", talk: true });
    expect(voice.status).toBe(403);
    expect(await voice.json()).toMatchObject({ signup_required: true });

    let cookie = "";
    for (let index = 0; index < 3; index += 1) {
      const response = await post({ question: "hey how are you" }, cookie || undefined);
      expect(response.status).toBe(200);
      expect(response.headers.get("X-Henad-Guest-Remaining")).toBe(String(2 - index));
      const setCookie = response.headers.get("Set-Cookie");
      if (setCookie) cookie = setCookie.split(";")[0];
      expect(cookie).toContain("henad_guest=");
      const body = (await response.json()) as { text?: string };
      expect(body.text).toContain("doing fine");
    }
    // Guest text stays on Henad's DeepSeek Flash lane, with Gemma only as backup.
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((model) => model === HENAD_MODEL || model.includes("gemma") || model.includes("guard") || model.includes("bge"))).toBe(true);
    expect(payloads.length).toBeGreaterThan(0);
    expect(payloads.every((inputs) => inputs.chat_template_kwargs && (inputs.chat_template_kwargs as { thinking?: boolean }).thinking === false)).toBe(true);

    const fourth = await post({ question: "hey how are you" }, cookie);
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toMatchObject({ guest_limit: true, signup_required: true });

    const status = await handleAgent(
      new Request("https://henad.youneek.dev/agent/guest/status", { headers: { Cookie: cookie } }),
      env,
    );
    expect(await status.json()).toEqual({ signed_in: false, guest: { used: 3, remaining: 0, limit: 3 } });
  });
});

describe("guest allowance", () => {
  it("gives a device 3 messages, then refuses, with the cookie issued once", async () => {
    const db = new SqliteD1();
    const caps = resolveGuestCaps({});
    expect(caps.perDevice).toBe(GUEST_FREE_MESSAGES);
    let cookie: string | undefined;
    for (let index = 0; index < 3; index += 1) {
      const decision = await reserveGuestMessage({ db, request: request(cookie), ip: "203.0.113.7", caps });
      expect(decision.ok).toBe(true);
      if (decision.ok) {
        expect(decision.remaining).toBe(2 - index);
        cookie = decision.token;
        expect(decision.setCookie).toBe(index === 0);
      }
    }
    const fourth = await reserveGuestMessage({ db, request: request(cookie), ip: "203.0.113.7", caps });
    expect(fourth).toMatchObject({ ok: false, reason: "device", remaining: 0 });
    expect(guestLimitMessage("device")).toContain("3 free messages");
    const status = await guestStatus({ db, request: request(cookie), ip: "203.0.113.7", caps });
    expect(status).toEqual({ used: 3, remaining: 0, limit: 3 });
  });

  it("does not let fresh cookies on one IP farm unlimited messages", async () => {
    const db = new SqliteD1();
    const caps = { perDevice: 3, perIp: 6, global: 100 };
    let allowed = 0;
    for (let device = 0; device < 5; device += 1) {
      for (let message = 0; message < 3; message += 1) {
        const decision = await reserveGuestMessage({ db, request: request(`device${device}token123456`), ip: "198.51.100.9", caps });
        if (decision.ok) allowed += 1;
      }
    }
    expect(allowed).toBe(6);
  });

  it("stops everyone when the global daily guest pool is spent", async () => {
    const db = new SqliteD1();
    const caps = { perDevice: 3, perIp: 100, global: 2 };
    expect((await reserveGuestMessage({ db, request: request("aaaaaaaaaaaaaaaa"), ip: "192.0.2.1", caps })).ok).toBe(true);
    expect((await reserveGuestMessage({ db, request: request("bbbbbbbbbbbbbbbb"), ip: "192.0.2.2", caps })).ok).toBe(true);
    const third = await reserveGuestMessage({ db, request: request("cccccccccccccccc"), ip: "192.0.2.3", caps });
    expect(third).toMatchObject({ ok: false, reason: "global" });
    expect(resolveGuestCaps({ NEURAL_FORGE_GUEST_DAILY_MESSAGES: "25" }).global).toBe(25);
    expect(resolveGuestCaps({ NEURAL_FORGE_GUEST_DAILY_MESSAGES: "junk" }).global).toBe(100);
  });

  it("reads the device cookie and rejects malformed ones", () => {
    expect(guestCookieFrom(request("abc123abc123abc123"))).toBe("abc123abc123abc123");
    expect(guestCookieFrom(request("nope"))).toBeNull();
    expect(guestCookieFrom(new Request("https://henad.youneek.dev/"))).toBeNull();
  });

  it("resets on the next UTC day", async () => {
    const db = new SqliteD1();
    const caps = resolveGuestCaps({});
    const day1 = new Date("2026-12-10T23:00:00Z");
    const day2 = new Date("2026-12-11T01:00:00Z");
    for (let index = 0; index < 3; index += 1) {
      await reserveGuestMessage({ db, request: request("daytoken12345678"), ip: "203.0.113.8", caps, now: day1 });
    }
    expect((await reserveGuestMessage({ db, request: request("daytoken12345678"), ip: "203.0.113.8", caps, now: day1 })).ok).toBe(false);
    expect((await reserveGuestMessage({ db, request: request("daytoken12345678"), ip: "203.0.113.8", caps, now: day2 })).ok).toBe(true);
  });
});
