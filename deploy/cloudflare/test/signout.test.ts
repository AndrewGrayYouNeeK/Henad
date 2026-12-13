import { describe, expect, it, vi } from "vitest";

// The container runtime only exists inside workerd; these routes never touch it.
vi.mock("@cloudflare/containers", () => ({ getContainer: vi.fn(), Container: class {} }));

import { handleAgent } from "../src/agent/handle";
import { expiredSessionCookie, logoutRoute } from "../src/auth/routes";
import { sha256Hex } from "../src/auth/util";
import type { D1Like } from "../src/live/ai";

/** D1 fake: knows one live session and returns chat rows for ANY scope, so a
 * leak would show up as threads in a signed-out response. */
class LeakyD1 implements D1Like {
  deleted: string[] = [];
  constructor(private liveHash: string | null = null) {}
  prepare(sql: string) {
    const text = sql.replace(/\s+/g, " ").trim();
    const exec = async (values: unknown[]) => {
      if (text.startsWith("DELETE FROM")) {
        this.deleted.push(text.split(" ")[2] + ":" + String(values[0]));
        if (text.startsWith("DELETE FROM sessions") && values[0] === this.liveHash) this.liveHash = null;
        return { results: [], meta: { changes: 1 } };
      }
      if (text.includes("FROM sessions")) {
        return values[0] === this.liveHash
          ? { results: [{ id: "usr_alice", email: "a@example.test", role: "member", mfa_verified_at: null }] }
          : { results: [] };
      }
      if (text.includes("chat_threads")) {
        return {
          results: [
            { id: "t-other", title: "Someone else's private chat", created_at: "2026-12-12", updated_at: "2026-12-12" },
          ],
        };
      }
      return { results: [] };
    };
    return {
      bind: (...values: unknown[]) => ({
        all: () => exec(values),
        first: async () => (await exec(values)).results?.[0] ?? null,
        run: () => exec(values),
      }),
      all: () => exec([]),
      run: () => exec([]),
    } as unknown as ReturnType<D1Like["prepare"]>;
  }
}

describe("signed-out chat history", () => {
  for (const host of ["henad.youneek.dev", "henad.youneek.xyz"]) {
    it("GET /agent/chats without a session is 401 with no threads on " + host, async () => {
      const db = new LeakyD1();
      const response = await handleAgent(
        new Request("https://" + host + "/agent/chats", { headers: { "CF-Connecting-IP": "203.0.113.7" } }),
        { WORKSPACES_DB: db } as never,
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      const body = (await response.json()) as { threads: unknown[] };
      expect(body.threads).toEqual([]);
      expect(JSON.stringify(body)).not.toContain("Someone else");
    });
  }

  it("a signed-out request cannot open a saved thread or search", async () => {
    const db = new LeakyD1();
    for (const path of ["/agent/chats/t-other", "/agent/chats?q=private"]) {
      const response = await handleAgent(new Request("https://henad.youneek.dev" + path), { WORKSPACES_DB: db } as never);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain("Someone else");
    }
  });

  it("a stale cookie for a deleted session is treated as signed out", async () => {
    const db = new LeakyD1(null);
    const response = await handleAgent(
      new Request("https://henad.youneek.dev/agent/chats", { headers: { Cookie: "nf_session=stale-token" } }),
      { WORKSPACES_DB: db } as never,
    );
    expect(response.status).toBe(401);
  });

  it("a live session still lists its own chats", async () => {
    const db = new LeakyD1(await sha256Hex("good-token"));
    const response = await handleAgent(
      new Request("https://henad.youneek.dev/agent/chats", { headers: { Cookie: "nf_session=good-token" } }),
      { WORKSPACES_DB: db } as never,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const body = (await response.json()) as { scope: string };
    expect(body.scope).toBe("user");
  });
});

describe("logout", () => {
  it("deletes the D1 session and expires the cookie with matching attributes", async () => {
    const hash = await sha256Hex("good-token");
    const db = new LeakyD1(hash);
    const response = await logoutRoute(
      new Request("https://henad.youneek.xyz/auth/logout", { method: "POST", headers: { Cookie: "nf_session=good-token" } }),
      db,
    );
    expect(response.status).toBe(200);
    expect(db.deleted).toEqual(["session_mfa:" + hash, "sessions:" + hash]);
    const cookie = response.headers.get("Set-Cookie") || "";
    expect(cookie).toMatch(/^nf_session=;/);
    expect(cookie).toContain("Max-Age=0");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).not.toMatch(/Domain=/i);
    expect(response.headers.get("Cache-Control")).toContain("no-store");

    // After logout the same cookie no longer reads any history.
    const after = await handleAgent(
      new Request("https://henad.youneek.xyz/agent/chats", { headers: { Cookie: "nf_session=good-token" } }),
      { WORKSPACES_DB: db } as never,
    );
    expect(after.status).toBe(401);
  });

  it("still clears the cookie when there is no session", async () => {
    const db = new LeakyD1();
    const response = await logoutRoute(new Request("https://henad.youneek.dev/auth/logout", { method: "POST" }), db);
    expect(response.status).toBe(200);
    expect(db.deleted).toEqual([]);
    expect(response.headers.get("Set-Cookie")).toBe(expiredSessionCookie(true));
  });
});
