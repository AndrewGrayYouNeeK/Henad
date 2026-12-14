import { beforeEach, describe, expect, it } from "vitest";

import { handleAuthRoute } from "../src/auth/routes";
import { hashPassword } from "../src/auth/password";
import { resolveSession } from "../src/auth/session";
import { sha256Hex } from "../src/auth/util";
import { allowedWhileUnverified, needsVerification, unverifiedBlock, withVerification } from "../src/auth/verify";
import { SqliteD1 } from "./helpers/sqliteD1";

type Sent = { to: string; subject: string; text?: string };

function mailer() {
  const sent: Sent[] = [];
  return {
    sent,
    binding: {
      async send(message: Sent) {
        sent.push(message);
        return { messageId: "m1" };
      },
    },
  };
}

const IP = { "CF-Connecting-IP": "203.0.113.50" };

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://henad.youneek.dev" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...IP, ...headers },
    body: JSON.stringify(body),
  });
}

function addUser(db: SqliteD1, id: string, email: string, role = "member") {
  db.exec(
    "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
    id,
    email,
    hashPassword("old-password-123"),
    role,
    new Date().toISOString(),
  );
}

async function addSession(db: SqliteD1, userId: string, token: string) {
  db.exec(
    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
    await sha256Hex(token),
    userId,
    new Date(Date.now() + 86_400_000).toISOString(),
    new Date().toISOString(),
  );
}

function linkToken(text: string | undefined): string {
  const match = String(text || "").match(/#verify=([A-Za-z0-9_-]+)/);
  if (!match) throw new Error("no link in email");
  return match[1];
}

function withCookie(path: string, token: string, method = "GET", body?: unknown) {
  return new Request("https://henad.youneek.dev" + path, {
    method,
    headers: { Cookie: "nf_session=" + token, "Content-Type": "application/json", ...IP },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function blocked(db: SqliteD1, request: Request): Promise<number | null> {
  const session = await resolveSession(request, db);
  const response = await unverifiedBlock(request, db, session);
  return response ? response.status : null;
}

describe("email verification is required", () => {
  let db: SqliteD1;
  let mail: ReturnType<typeof mailer>;
  let env: Record<string, unknown>;
  const forward = async () => new Response("container", { status: 500 });

  beforeEach(() => {
    db = new SqliteD1();
    db.exec("INSERT INTO app_settings (key, value, updated_at) VALUES ('email_sending', 'on', 'x')");
    mail = mailer();
    env = { WORKSPACES_DB: db, EMAIL: mail.binding, HENAD_EMAIL_FROM: "no-reply@youneek.dev" };
  });

  it("a new signup is unverified, gets one link, and cannot chat until the link is opened", async () => {
    const jobs: Promise<unknown>[] = [];
    const signupForward = async () => {
      addUser(db, "usr_new", "new@example.test");
      await addSession(db, "usr_new", "new-session");
      return Response.json({ id: "usr_new", email: "new@example.test", role: "member" }, { status: 201, headers: { "Set-Cookie": "nf_session=new-session" } });
    };
    const signup = await handleAuthRoute(post("/auth/signup", { email: "new@example.test", password: "a-long-password" }), env, signupForward, (job) => jobs.push(job));
    expect(signup!.status).toBe(201);
    expect(signup!.headers.get("Set-Cookie")).toBe("nf_session=new-session");
    const body = (await signup!.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ id: "usr_new", email_verified: false, verify_required: true });
    await Promise.all(jobs);
    expect(mail.sent.map((m) => m.to)).toEqual(["new@example.test"]);

    // Server-side: chat and account features answer 403, pages and auth still work.
    expect(await blocked(db, withCookie("/agent/chat", "new-session", "POST", { message: "hi" }))).toBe(403);
    expect(await blocked(db, withCookie("/voice/status", "new-session"))).toBe(403);
    expect(await blocked(db, withCookie("/live/weather", "new-session"))).toBe(403);
    expect(await blocked(db, withCookie("/app", "new-session"))).toBeNull();
    expect(await blocked(db, withCookie("/auth/email/status", "new-session"))).toBeNull();
    const refused = await unverifiedBlock(withCookie("/agent/chat", "new-session", "POST", {}), db, await resolveSession(withCookie("/agent/chat", "new-session"), db));
    expect(await refused!.json()).toMatchObject({ email_unverified: true });

    // The link is stored hashed, expires in about a day, and works once.
    const token = linkToken(mail.sent[0].text);
    const stored = db.rows("SELECT token_hash, expires_at FROM email_verifications");
    expect(String(stored[0].token_hash)).not.toContain(token);
    const ttl = Date.parse(String(stored[0].expires_at)) - Date.now();
    expect(ttl).toBeGreaterThan(23 * 3600 * 1000);
    expect(ttl).toBeLessThanOrEqual(24 * 3600 * 1000);
    expect((await handleAuthRoute(post("/auth/email/verify", { token }), env, forward))!.status).toBe(200);
    expect((await handleAuthRoute(post("/auth/email/verify", { token }), env, forward))!.status).toBe(400);

    expect(await blocked(db, withCookie("/agent/chat", "new-session", "POST", { message: "hi" }))).toBeNull();
    expect(await blocked(db, withCookie("/voice/status", "new-session"))).toBeNull();
  });

  it("an existing unverified account is asked on its next login, without a new email on every login", async () => {
    addUser(db, "usr_old", "old@example.test");
    const loginForward = async () => Response.json({ id: "usr_old", email: "old@example.test", role: "member" });
    const first = await handleAuthRoute(post("/auth/login", { email: "old@example.test", password: "x" }), env, loginForward);
    expect(await first!.json()).toMatchObject({ verify_required: true, email_verified: false });
    expect(mail.sent).toHaveLength(1);
    await handleAuthRoute(post("/auth/login", { email: "old@example.test", password: "x" }), env, loginForward);
    expect(mail.sent).toHaveLength(1);
    const me = await handleAuthRoute(new Request("https://henad.youneek.dev/auth/me"), env, loginForward);
    expect(await me!.json()).toMatchObject({ verify_required: true });
  });

  it("never gates the owner, verified or not", async () => {
    addUser(db, "owner", "andrewgray@youneek.xyz", "owner");
    await addSession(db, "owner", "owner-session");
    expect(await needsVerification(db, { userId: "owner", role: "owner", email: "andrewgray@youneek.xyz" })).toBe(false);
    expect(await blocked(db, withCookie("/agent/chat", "owner-session", "POST", {}))).toBeNull();
    expect(await blocked(db, withCookie("/voice/status", "owner-session"))).toBeNull();
    const ownerLogin = async () => Response.json({ id: "owner", email: "andrewgray@youneek.xyz", role: "owner", mfa: "required" });
    const login = await handleAuthRoute(post("/auth/login", { email: "andrewgray@youneek.xyz", password: "x" }), env, ownerLogin);
    expect(await login!.json()).toMatchObject({ verify_required: false, role: "owner", mfa: "required" });
    expect(mail.sent).toHaveLength(0);
    const change = await handleAuthRoute(withCookie("/auth/email/change", "owner-session", "POST", { email: "x@example.test" }), env, forward);
    expect(change!.status).toBe(403);
  });

  it("leaves guests alone: no session means no gate", async () => {
    const guest = new Request("https://henad.youneek.dev/agent/chat", { method: "POST", body: "{}" });
    expect(await unverifiedBlock(guest, db, null)).toBeNull();
    expect(allowedWhileUnverified("GET", "/agent/guest/status")).toBe(true);
    expect(allowedWhileUnverified("POST", "/agent/chat")).toBe(false);
    expect(allowedWhileUnverified("POST", "/auth/logout")).toBe(true);
  });

  it("lets an unverified account fix a mistyped email, and only that", async () => {
    addUser(db, "usr_typo", "typo@exmaple.test");
    addUser(db, "usr_taken", "taken@example.test");
    await addSession(db, "usr_typo", "typo-session");
    const taken = await handleAuthRoute(withCookie("/auth/email/change", "typo-session", "POST", { email: "taken@example.test" }), env, forward);
    expect(taken!.status).toBe(409);
    const bad = await handleAuthRoute(withCookie("/auth/email/change", "typo-session", "POST", { email: "not-an-email" }), env, forward);
    expect(bad!.status).toBe(422);
    const ok = await handleAuthRoute(withCookie("/auth/email/change", "typo-session", "POST", { email: "Typo@Example.test" }), env, forward);
    expect(ok!.status).toBe(200);
    expect(db.rows("SELECT email FROM users WHERE id = 'usr_typo'")[0].email).toBe("typo@example.test");
    expect(mail.sent.map((m) => m.to)).toEqual(["typo@example.test"]);
    const token = linkToken(mail.sent[0].text);
    expect((await handleAuthRoute(post("/auth/email/verify", { token }), env, forward))!.status).toBe(200);
    expect(await blocked(db, withCookie("/agent/chat", "typo-session", "POST", {}))).toBeNull();
    // Once confirmed, this route no longer changes the email.
    const after = await handleAuthRoute(withCookie("/auth/email/change", "typo-session", "POST", { email: "other@example.test" }), env, forward);
    expect(after!.status).toBe(409);
  });

  it("rate-limits Resend email", async () => {
    addUser(db, "usr_r", "r@example.test");
    await addSession(db, "usr_r", "r-session");
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      statuses.push((await handleAuthRoute(withCookie("/auth/email/verify/send", "r-session", "POST", {}), env, forward))!.status);
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(mail.sent).toHaveLength(3);
  });

  it("keeps failed or non-JSON account responses untouched", async () => {
    const failed = new Response("nope", { status: 401 });
    expect(await withVerification(failed, db)).toBe(failed);
    const plain = new Response("hello", { status: 200 });
    expect(await withVerification(plain, db)).toBe(plain);
  });
});
