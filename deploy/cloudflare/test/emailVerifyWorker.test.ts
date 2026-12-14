import { describe, expect, it, vi } from "vitest";

// The container runtime only exists inside workerd; these checks never reach it.
vi.mock("@cloudflare/containers", () => ({
  getContainer: vi.fn(() => {
    throw new Error("container should not be reached");
  }),
  Container: class {},
  ContainerProxy: class {},
}));

import worker from "../src/index";
import { hashPassword } from "../src/auth/password";
import { sha256Hex } from "../src/auth/util";
import { SqliteD1 } from "./helpers/sqliteD1";

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

async function setup(role: string, id: string, email: string, verified: boolean) {
  const db = new SqliteD1();
  db.exec(
    "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
    id,
    email,
    hashPassword("old-password-123"),
    role,
    new Date().toISOString(),
  );
  db.exec(
    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
    await sha256Hex("tok-" + id),
    id,
    new Date(Date.now() + 86_400_000).toISOString(),
    new Date().toISOString(),
  );
  if (verified) {
    db.exec("INSERT INTO user_email_status (user_id, email, verified_at) VALUES (?, ?, ?)", id, email, new Date().toISOString());
  }
  return db;
}

function req(path: string, id: string, method = "GET") {
  return new Request("https://henad.youneek.dev" + path, {
    method,
    headers: { Cookie: "nf_session=tok-" + id, "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.77" },
    body: method === "GET" ? undefined : JSON.stringify({ message: "hello" }),
  });
}

describe("Worker entry enforces email verification", () => {
  it("refuses chat, voice and account routes for an unverified member", async () => {
    const db = await setup("member", "usr_u", "u@example.test", false);
    const env = { WORKSPACES_DB: db } as never;
    for (const [path, method] of [
      ["/agent/chat", "POST"],
      ["/agent/memory", "GET"],
      ["/live/weather", "GET"],
      ["/voice/status", "GET"],
      ["/workspace/datasets", "GET"],
    ] as const) {
      const response = await worker.fetch(req(path, "usr_u", method), env, ctx);
      expect(response.status, path).toBe(403);
      expect(await response.json()).toMatchObject({ email_unverified: true });
    }
  });

  it("lets a verified member and the owner through the gate", async () => {
    for (const [role, id, verified] of [
      ["member", "usr_v", true],
      ["owner", "owner", false],
    ] as const) {
      const db = await setup(role, id, id + "@example.test", verified);
      const response = await worker.fetch(req("/agent/memory", id), { WORKSPACES_DB: db } as never, ctx);
      expect(response.status, id).not.toBe(403);
    }
  });
});
