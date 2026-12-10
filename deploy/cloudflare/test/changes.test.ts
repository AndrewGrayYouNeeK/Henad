import { beforeEach, describe, expect, it } from "vitest";

import { sha256Hex } from "../src/auth/util";
import { clearChangesCache, handleChangesRoute, summarisePulls } from "../src/owner/changes";
import { SqliteD1 } from "./helpers/sqliteD1";

async function addUser(db: SqliteD1, id: string, email: string, role = "member") {
  db.exec(
    "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, 'x', ?, ?)",
    id,
    email,
    role,
    new Date().toISOString(),
  );
}

async function addSession(db: SqliteD1, userId: string, token: string, mfaAt?: string) {
  const hash = await sha256Hex(token);
  db.exec(
    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
    hash,
    userId,
    new Date(Date.now() + 86_400_000).toISOString(),
    new Date().toISOString(),
  );
  if (mfaAt) {
    db.exec("INSERT INTO session_mfa (token_hash, user_id, method, verified_at) VALUES (?, ?, 'totp', ?)", hash, userId, mfaAt);
  }
}

const PULLS = [
  {
    number: 301,
    title: "Pending thing",
    html_url: "https://github.com/AndrewGrayYouNeeK/Henad/pull/301",
    draft: false,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T10:00:00Z",
    merged_at: null,
  },
  {
    number: 300,
    title: "Merged thing",
    html_url: "https://github.com/AndrewGrayYouNeeK/Henad/pull/300",
    draft: false,
    created_at: "2026-11-28T10:00:00Z",
    updated_at: "2026-12-03T10:00:00Z",
    merged_at: "2026-12-03T09:00:00Z",
  },
  {
    number: 299,
    title: "Closed without merging",
    html_url: "https://github.com/AndrewGrayYouNeeK/Henad/pull/299",
    draft: false,
    created_at: "2026-11-20T10:00:00Z",
    updated_at: "2026-11-21T10:00:00Z",
    merged_at: null,
  },
];

function fakeFetch(url: string) {
  const state = url.includes("state=open") ? "open" : "closed";
  const body = state === "open" ? [PULLS[0]] : [PULLS[1], PULLS[2]];
  return Promise.resolve(Response.json(body));
}

describe("owner changes feed", () => {
  let db: SqliteD1;
  const env = () => ({ WORKSPACES_DB: db });
  const get = (token?: string) =>
    new Request("https://henad.youneek.dev/owner/changes", {
      headers: token ? { Cookie: `nf_session=${token}` } : {},
    });

  beforeEach(async () => {
    clearChangesCache();
    db = new SqliteD1();
    await addUser(db, "owner", "andrew.owner@example.test", "owner");
    await addUser(db, "usr_a", "member@example.test");
    await addSession(db, "owner", "owner-fresh", new Date().toISOString());
    await addSession(db, "owner", "owner-nomfa");
    await addSession(db, "usr_a", "member-session", new Date().toISOString());
  });

  it("is hidden from visitors, members and owners without a fresh second factor", async () => {
    let calls = 0;
    const counting = (url: string) => {
      calls += 1;
      return fakeFetch(url);
    };
    expect((await handleChangesRoute(get(), env(), counting))!.status).toBe(401);
    expect((await handleChangesRoute(get("member-session"), env(), counting))!.status).toBe(404);
    expect((await handleChangesRoute(get("owner-nomfa"), env(), counting))!.status).toBe(404);
    // Gate first: nobody unauthorised ever triggers a GitHub call.
    expect(calls).toBe(0);
  });

  it("lists open PRs as pending and merged PRs separately for the owner", async () => {
    const response = await handleChangesRoute(get("owner-fresh"), env(), fakeFetch);
    expect(response!.status).toBe(200);
    const body = (await response!.json()) as Record<string, any>;
    expect(body.repo).toBe("AndrewGrayYouNeeK/Henad");
    expect(body.error).toBeNull();
    expect(body.open).toEqual([
      expect.objectContaining({ number: 301, title: "Pending thing", merged_at: null }),
    ]);
    expect(body.merged).toEqual([
      expect.objectContaining({ number: 300, title: "Merged thing", merged_at: "2026-12-03T09:00:00Z" }),
    ]);
    expect(JSON.stringify(body)).not.toContain("Closed without merging");
  });

  it("caches GitHub and survives GitHub failing", async () => {
    let calls = 0;
    const counting = (url: string) => {
      calls += 1;
      return fakeFetch(url);
    };
    await handleChangesRoute(get("owner-fresh"), env(), counting);
    await handleChangesRoute(get("owner-fresh"), env(), counting);
    expect(calls).toBe(2);

    clearChangesCache();
    const down = await handleChangesRoute(get("owner-fresh"), env(), () =>
      Promise.resolve(new Response("nope", { status: 503 })),
    );
    expect(down!.status).toBe(200);
    const body = (await down!.json()) as Record<string, any>;
    expect(body.open).toEqual([]);
    expect(body.merged).toEqual([]);
    expect(body.error).toMatch(/unavailable/i);
  });

  it("summarises only well-formed pulls", () => {
    expect(summarisePulls([{ number: "x" }, null, PULLS[0]], false, 20)).toHaveLength(1);
    expect(summarisePulls(PULLS, true, 15).map((pull) => pull.number)).toEqual([300]);
  });
});
