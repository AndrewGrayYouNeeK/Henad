import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import {
  AFTER_DARK_FALLBACK_MODELS,
  AFTER_DARK_PRIMARY_MODEL,
  AFTER_DARK_TTS_MODEL,
  AFTER_DARK_VOICE_ID,
  afterDarkAllowed,
  afterDarkModels,
  afterDarkRequested,
  afterDarkSystemPrompt,
  afterDarkVoiceAllowed,
  isAfterDarkRefusal,
} from "../src/agent/afterDark";
import { resolveSession, type SessionInfo } from "../src/auth/session";
import { SqliteD1 } from "./helpers/sqliteD1";

const OWNER: SessionInfo = {
  userId: "owner",
  email: "andrewgray@youneek.xyz",
  role: "owner",
  tokenHash: "owner-token",
  mfaVerifiedAt: new Date().toISOString(),
  owner: true,
  mfaFresh: true,
};
const OWNER_NO_MFA: SessionInfo = { ...OWNER, owner: false, mfaFresh: false, mfaVerifiedAt: null };
const MEMBER: SessionInfo = {
  userId: "u-member",
  email: "member@example.com",
  role: "member",
  tokenHash: "member-token",
  mfaVerifiedAt: null,
  owner: false,
  mfaFresh: false,
};

function session(value: SessionInfo | null) {
  vi.mocked(resolveSession).mockResolvedValue(value);
}

type AiCall = { model: string; system: string };

function envWithAi(calls: AiCall[], reply: (model: string) => string) {
  const db = new SqliteD1();
  const ai = {
    async run(model: string, inputs: Record<string, unknown>) {
      const messages = (inputs.messages as Array<{ role?: string; content?: string }> | undefined) ?? [];
      const input = (inputs.input as Array<{ role?: string; content?: string }> | undefined) ?? [];
      const system = [...messages, ...input].find((item) => item.role === "system")?.content ?? "";
      calls.push({ model, system });
      return { response: reply(model) };
    },
  };
  return { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
}

function post(env: AgentEnv, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return handleAgent(
    new Request("https://henad.youneek.dev/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9", ...headers },
      body: JSON.stringify(body),
    }),
    env,
    { waitUntil: () => undefined },
  );
}

const SUGGESTIVE = "Well, hello. I was hoping you'd come back tonight — sit closer and tell me everything.";

describe("After Dark owner gate", () => {
  it("only asks for the mode on boolean true", () => {
    expect(afterDarkRequested(true)).toBe(true);
    for (const raw of [false, "true", 1, null, undefined]) expect(afterDarkRequested(raw)).toBe(false);
  });

  it("allows only a signed-in owner with a fresh second factor, never native", () => {
    expect(afterDarkAllowed({ signedIn: true, owner: true, ownerAccount: true })).toBe(true);
    // Owner account without a fresh second factor: cap bypass elsewhere, not here.
    expect(afterDarkAllowed({ signedIn: true, owner: false, ownerAccount: true })).toBe(false);
    expect(afterDarkAllowed({ signedIn: true, owner: false, ownerAccount: false })).toBe(false);
    expect(afterDarkAllowed({ signedIn: false, owner: false, ownerAccount: false })).toBe(false);
    // Web only: the native iOS/Android apps never run it, even for the owner.
    expect(afterDarkAllowed({ signedIn: true, owner: true, ownerAccount: true }, { native: true })).toBe(false);
    expect(afterDarkAllowed({ signedIn: true, owner: true, ownerAccount: true }, { native: false })).toBe(true);
  });

  it("denies a member with 403 and spends no model call", async () => {
    session(MEMBER);
    const calls: AiCall[] = [];
    const env = envWithAi(calls, () => SUGGESTIVE);
    const res = await post(env, { question: "be sultry with me", host: "cohost", after_dark: true });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "Owner only." });
    expect(calls).toEqual([]);
  });

  it("denies a guest with 403 and spends no model call or guest message", async () => {
    session(null);
    const calls: AiCall[] = [];
    const env = envWithAi(calls, () => SUGGESTIVE);
    const res = await post(env, { question: "be sultry with me", host: "cohost", after_dark: true });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
    const status = await handleAgent(
      new Request("https://henad.youneek.dev/agent/guest/status", { headers: { "CF-Connecting-IP": "203.0.113.9" } }),
      env,
    );
    expect(await status.json()).toMatchObject({ signed_in: false, guest: { used: 0 } });
  });

  it("denies the owner account before its second factor is fresh", async () => {
    session(OWNER_NO_MFA);
    const calls: AiCall[] = [];
    const env = envWithAi(calls, () => SUGGESTIVE);
    const res = await post(env, { question: "be sultry with me", host: "cohost", after_dark: true });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("denies the owner inside the native apps (iOS/Android exclusion)", async () => {
    session(OWNER);
    const calls: AiCall[] = [];
    const env = envWithAi(calls, () => SUGGESTIVE);
    const res = await post(
      env,
      { question: "be sultry with me", host: "cohost", after_dark: true },
      { "X-Henad-Client": "ios" },
    );
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe("After Dark chat", () => {
  it("answers the owner as Nous alone, on the After Dark models, with the hard limits in the prompt", async () => {
    session(OWNER);
    const calls: AiCall[] = [];
    const env = envWithAi(calls, () => SUGGESTIVE);
    const res = await post(env, { question: "be sultry with me", host: "cohost", after_dark: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.host_id).toBe("cohost");
    expect(body.host).toBe("Nous");
    expect(body.after_dark).toBe(true);
    expect(body.voice).toBe("after_dark");
    expect(body.voice_allowed).toBe(true);
    expect(body.text).toBe(SUGGESTIVE);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.model === AFTER_DARK_PRIMARY_MODEL)).toBe(true);
    const system = calls[0]!.system;
    expect(system).toContain("Hard limits");
    expect(system).toMatch(/18 or older/);
    expect(system).toMatch(/consensual/);
    expect(system).toMatch(/real, identifiable people/);
    expect(system).toMatch(/family relationships/);
    expect(system).toMatch(/No animals/);
    expect(system).toContain("Henad is not part of this");
  });

  it("keeps Henad out even when Henad, Both or Dual is crafted in by hand", async () => {
    session(OWNER);
    for (const crafted of [
      { host: "henad" },
      { host: "both" },
      { host: "both", dual: "collaborative" },
      { host: "cohost", mode: "unhinged", talk: true },
    ]) {
      const calls: AiCall[] = [];
      const env = envWithAi(calls, () => SUGGESTIVE);
      const res = await post(env, { question: "be sultry with me", after_dark: true, ...crafted });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.host_id).toBe("cohost");
      expect(body.hosts).toBeUndefined();
      expect(body.dual).toBeUndefined();
      expect(calls.every((call) => afterDarkModels().includes(call.model))).toBe(true);
    }
  });

  it("falls through to the next model when the first one refuses", async () => {
    session(OWNER);
    const calls: AiCall[] = [];
    const env = envWithAi(calls, (model) =>
      model === AFTER_DARK_PRIMARY_MODEL ? "I'm sorry, I can't help with that." : SUGGESTIVE,
    );
    const res = await post(env, { question: "be sultry with me", host: "cohost", after_dark: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.text).toBe(SUGGESTIVE);
    expect(calls.map((call) => call.model)).toContain(AFTER_DARK_FALLBACK_MODELS[0]);
    expect(isAfterDarkRefusal("I'm sorry, I can't help with that.")).toBe(true);
    expect(isAfterDarkRefusal(SUGGESTIVE)).toBe(false);
  });

  it("keeps the suggested models honest: retired Hermes/Mistral ids are not used", () => {
    expect(afterDarkModels()).toEqual([AFTER_DARK_PRIMARY_MODEL, ...AFTER_DARK_FALLBACK_MODELS]);
    for (const model of afterDarkModels()) {
      expect(model).not.toContain("hermes-2-pro");
      expect(model).not.toBe("@hf/mistral/mistral-7b-instruct-v0.2");
    }
    expect(afterDarkSystemPrompt()).not.toMatch(/\bhenad answers\b/i);
  });
});

describe("After Dark voice", () => {
  it("uses the premade Charlotte voice on the existing Flash model", () => {
    expect(AFTER_DARK_VOICE_ID).toBe("XB0fDUnXU5powFXDhCwa");
    expect(AFTER_DARK_TTS_MODEL).toBe("eleven_flash_v2_5");
  });

  it("lets warm, non-explicit lines be spoken and keeps explicit replies text-only", () => {
    expect(afterDarkVoiceAllowed(SUGGESTIVE)).toBe(true);
    expect(afterDarkVoiceAllowed("Come here. I have been thinking about your hands all day.")).toBe(true);
    expect(afterDarkVoiceAllowed("I want you to fuck me now.")).toBe(false);
  });

  it("marks an explicit owner reply voice_allowed: false in the chat response", async () => {
    session(OWNER);
    const calls: AiCall[] = [];
    const env = envWithAi(calls, () => "I want you to fuck me now.");
    const res = await post(env, { question: "talk explicit to me", host: "cohost", after_dark: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ after_dark: true, voice_allowed: false });
  });
});

describe("After Dark stays out of the native apps and off the public surface", () => {
  const root = join(__dirname, "..", "..", "..");
  const appJs = readFileSync(join(root, "frontend", "app.js"), "utf8");
  const indexHtml = readFileSync(join(root, "frontend", "index.html"), "utf8");

  it("gates the web toggle and payload behind the verified owner and the native check", () => {
    expect(appJs).toContain("function afterDarkAllowedHere()");
    expect(appJs).toContain("isVerifiedOwner() && !isNativeApp()");
    expect(appJs).toContain('payload.after_dark = true');
    expect(appJs).toContain("Henad never answers an After Dark request");
    // In-memory only, like Unhinged: nothing saved turns it back on.
    expect(appJs).not.toMatch(/localStorage\.setItem\([^)]*after[_-]?dark/i);
  });

  it("ships the toggle hidden, with no public hint in the page", () => {
    const toggle = /<button[^>]*id="after-dark-toggle"[^>]*>/.exec(indexHtml)?.[0] ?? "";
    expect(toggle).toContain("hidden");
    expect(indexHtml).not.toMatch(/after dark[^<]{0,40}(public|everyone|sign up)/i);
  });

  it("needs no new setting for the owner: no After Dark env var is read anywhere", () => {
    const handle = readFileSync(join(root, "deploy", "cloudflare", "src", "agent", "handle.ts"), "utf8");
    const module_ = readFileSync(join(root, "deploy", "cloudflare", "src", "agent", "afterDark.ts"), "utf8");
    expect(handle + module_).not.toMatch(/process\.env|env\.NEURAL_FORGE_[A-Z_]*AFTER/i);
  });
});
