import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { resolveSession } from "../src/auth/session";
import {
  buildReportMarkdown,
  compareCacheKey,
  fallbackCompare,
  parseCompare,
  plusActiveFromRow,
  readCachedCompare,
  writeCachedCompare,
} from "../src/dual/compare";
import { SqliteD1 } from "./helpers/sqliteD1";

const MODEL_NAME = /qwen|glm|gemma|gpt-oss|llama|deepseek|zhipu|@cf\//i;

function member(role = "member", userId = "usr_compare") {
  vi.mocked(resolveSession).mockResolvedValue({
    userId,
    email: "a@example.com",
    role,
    tokenHash: "t",
    mfaVerifiedAt: null,
    owner: role === "owner",
    mfaFresh: role === "owner",
  } as never);
}

function fakeAi() {
  const calls: string[] = [];
  return {
    calls,
    async run(model: string, inputs: Record<string, unknown>) {
      calls.push(model);
      const msgs = (inputs.messages ?? inputs.input) as Array<{ content: string }>;
      const all = msgs.map((m) => m.content).join("\n");
      expect(all).toContain("never say or imply that one is better");
      return {
        response: JSON.stringify({
          agree: ["Put the emergency fund first"],
          diverge: [{ point: "Investing the rest", a: "Index funds now", b: "Wait a month" }],
        }),
        usage: { prompt_tokens: 300, completion_tokens: 60 },
      };
    },
  };
}

const PAYLOAD = {
  question: "Save or invest first?",
  henad: "Build the emergency fund, then use index funds now.",
  nous: "Build the emergency fund, then wait a month before investing.",
  mode: "debate",
};

async function post(env: AgentEnv, path: string, body: Record<string, unknown>) {
  return handleAgent(
    new Request(`https://henad.youneek.dev${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.9" },
      body: JSON.stringify(body),
    }),
    env,
    { waitUntil: () => undefined },
  );
}

describe("compare parsing", () => {
  it("maps A/B back to the hosts without ranking them", () => {
    const parsed = parseCompare(
      JSON.stringify({ agree: ["Fund first"], diverge: [{ point: "Timing", a: "Now", b: "Wait" }] }),
      "cohost",
      PAYLOAD.question,
    );
    expect(parsed?.agree).toEqual(["Fund first"]);
    // A was Nous here, so her view lands on the nous side.
    expect(parsed?.diverge[0]).toEqual({ point: "Timing", henad: "Wait", nous: "Now" });
    expect(JSON.stringify(parsed)).not.toMatch(MODEL_NAME);
  });

  it("falls back to side-by-side positions", () => {
    const fallback = fallbackCompare(PAYLOAD.henad, PAYLOAD.nous);
    expect(fallback.diverge[0]?.henad).toContain("emergency fund");
  });

  it("caches per account in D1", async () => {
    const db = new SqliteD1();
    const key = await compareCacheKey("user:1", PAYLOAD);
    expect(await readCachedCompare(db, key)).toBeNull();
    await writeCachedCompare(db, key, "user:1", { agree: ["Fund first"], diverge: [] });
    expect((await readCachedCompare(db, key))?.cached).toBe(true);
    const other = await compareCacheKey("user:2", PAYLOAD);
    expect(other).not.toBe(key);
  });
});

describe("plus gate", () => {
  it("accepts active/trialing inside the grace window only", () => {
    const now = new Date("2026-12-10T00:00:00Z");
    expect(plusActiveFromRow({ status: "active", period_end: "2026-12-20T00:00:00Z" }, now)).toBe(true);
    expect(plusActiveFromRow({ status: "active", period_end: "2026-12-01T00:00:00Z" }, now)).toBe(false);
    expect(plusActiveFromRow({ status: "canceled", period_end: "2026-12-20T00:00:00Z" }, now)).toBe(false);
    expect(plusActiveFromRow(null, now)).toBe(false);
  });
});

describe("report markdown", () => {
  it("uses fire HN branding, both positions, the summary and the date — and no winner", () => {
    const markdown = buildReportMarkdown({
      ...PAYLOAD,
      synthesis: "Fund first, then decide.",
      compare: { agree: ["Fund first"], diverge: [{ point: "Timing", henad: "Now", nous: "Wait" }] },
      createdAt: "2026-12-10T01:00:00.000Z",
    });
    expect(markdown).toContain("hn-monogram.webp");
    expect(markdown).not.toContain("henad-o");
    expect(markdown).toContain(PAYLOAD.henad);
    expect(markdown).toContain(PAYLOAD.nous);
    expect(markdown).toContain("2026-12-10");
    expect(markdown).toContain("No winner is declared");
    expect(markdown).not.toMatch(/winner is (Henad|Nous)|beats|wins\b/i);
  });
});

describe("/agent/dual/compare + /agent/dual/export routes", () => {
  it("makes one model call, then serves the cache; export upsells free users", async () => {
    member();
    const db = new SqliteD1();
    const ai = fakeAi();
    const env = { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;

    const first = await post(env, "/agent/dual/compare", PAYLOAD);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { compare: { agree: string[] }; cached: boolean };
    expect(firstBody.compare.agree).toEqual(["Put the emergency fund first"]);
    expect(firstBody.cached).toBe(false);
    expect(ai.calls.length).toBe(1);

    const second = await post(env, "/agent/dual/compare", PAYLOAD);
    const secondBody = (await second.json()) as { cached: boolean };
    expect(secondBody.cached).toBe(true);
    expect(ai.calls.length).toBe(1);

    const upsell = await post(env, "/agent/dual/export", { ...PAYLOAD, compare: firstBody.compare });
    expect(upsell.status).toBe(402);
    const upsellBody = (await upsell.json()) as { upsell: boolean; error: string };
    expect(upsellBody.upsell).toBe(true);
    expect(upsellBody.error).toContain("Henad Plus");
  });

  it("exports Markdown plus a share link for Plus users", async () => {
    member("member", "usr_plus");
    const db = new SqliteD1();
    db.exec(
      "INSERT INTO voice_plans (user_id, status, period_end, updated_at) VALUES (?, 'active', '2099-01-01T00:00:00Z', '2026-12-10T00:00:00Z')",
      "usr_plus",
    );
    const env = { AI: fakeAi(), WORKSPACES_DB: db, NEURAL_FORGE: {} } as unknown as AgentEnv;
    const response = await post(env, "/agent/dual/export", {
      ...PAYLOAD,
      compare: { agree: ["Fund first"], diverge: [{ point: "Timing", henad: "Now", nous: "Wait" }] },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { markdown: string; report: { share_url: string; id: string } };
    expect(body.markdown).toContain("hn-monogram.webp");
    expect(body.report.share_url).toBe(`/app?report=${body.report.id}`);

    const shared = await handleAgent(new Request(`https://henad.youneek.dev/agent/reports/${body.report.id}`), env);
    expect(shared.status).toBe(200);
    const sharedBody = (await shared.json()) as { snapshot: { kind: string } };
    expect(sharedBody.snapshot.kind).toBe("dual_report");
  });
});
