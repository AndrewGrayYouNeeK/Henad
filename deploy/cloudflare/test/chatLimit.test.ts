import { describe, expect, it, vi } from "vitest";

vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import {
  LIMIT_NOTICE,
  LITE_PER_ACCOUNT_DAILY_REQUESTS,
  PER_IP_DAILY_REQUESTS,
  limitResetsAt,
  resetLabel,
  tryReserve,
  visitorCapMessage,
  type AiCaps,
  type D1Like,
} from "../src/live/ai";
import { runAgentTurn } from "../src/agent/loop";
import { HENAD_MODEL } from "../src/agent/hosts";
import { resolveMemoryIdentity } from "../src/agent/memory";
import { resolveSession } from "../src/auth/session";
import type { ToolContext } from "../src/agent/tools";

type Row = { day: string; scope: string; requests: number; neurons: number };

class MemoryD1 implements D1Like {
  rows = new Map<string, Row>();

  private key(day: string, scope: string): string {
    return `${day}|${scope}`;
  }

  prepare(sql: string) {
    const run = (values: unknown[]) => this.exec(sql, values);
    return {
      bind: (...values: unknown[]) => ({
        all: async () => run(values),
        first: async () => (await run(values)).results?.[0] ?? null,
        run: async () => run(values),
      }),
      all: async () => run([]),
      run: async () => run([]),
    };
  }

  private exec(sql: string, values: unknown[]) {
    const text = sql.replace(/\s+/g, " ").trim();
    if (text.startsWith("INSERT INTO ai_usage")) {
      const [day, scope] = values as string[];
      const key = this.key(day, scope);
      if (!this.rows.has(key)) this.rows.set(key, { day, scope, requests: 0, neurons: 0 });
      return { results: [], meta: { changes: 1 } };
    }
    if (text.startsWith("SELECT requests, neurons")) {
      const [day, scope] = values as string[];
      const row = this.rows.get(this.key(day, scope));
      return { results: row ? [{ requests: row.requests, neurons: row.neurons }] : [], meta: { changes: 0 } };
    }
    if (text.startsWith("UPDATE ai_usage")) {
      if (text.includes("SET requests")) {
        const [addRequests, addNeurons, day, scope, addNeuronsAgain, maxNeurons, addRequestsAgain, maxRequests] =
          values as number[];
        const row = this.rows.get(this.key(String(day), String(scope)));
        if (!row) return { results: [], meta: { changes: 0 } };
        if (row.neurons + Number(addNeuronsAgain) > Number(maxNeurons)) {
          return { results: [], meta: { changes: 0 } };
        }
        if (maxRequests != null && row.requests + Number(addRequestsAgain) > Number(maxRequests)) {
          return { results: [], meta: { changes: 0 } };
        }
        row.requests += Number(addRequests);
        row.neurons += Number(addNeurons);
        return { results: [], meta: { changes: 1 } };
      }
      const [extra, day, scope] = values as [number, string, string];
      const row = this.rows.get(this.key(day, scope));
      if (!row) return { results: [], meta: { changes: 0 } };
      row.neurons += Number(extra);
      return { results: [], meta: { changes: 1 } };
    }
    throw new Error(`unsupported sql: ${text}`);
  }
}


const NOW = new Date("2026-11-30T20:00:00Z");
const MAIN = { primary: "@cf/qwen/qwen3.8-27b", fallback: "@cf/openai/gpt-oss-120b" };

function toolContext(): ToolContext {
  return { question: "hi", visitor: {}, fetchContainer: async () => ({ status: 200, json: {} }), authHeaders: {} };
}

async function useAllowance(db: MemoryD1, ip: string, caps?: AiCaps) {
  const limit = caps?.perIpRequests ?? PER_IP_DAILY_REQUESTS;
  for (let index = 0; index < limit; index += 1) {
    const result = await tryReserve({ db, ip, owner: false, now: NOW, caps });
    expect(result.ok).toBe(true);
  }
}

function recordingAi(seen: string[]) {
  return {
    async run(model: string) {
      seen.push(model);
      return { response: "Hey, doing fine. What's on your mind?" };
    },
  };
}

describe("daily chat limit", () => {
  it("names the reset in Central time, not only UTC, and never says per-visitor", () => {
    expect(limitResetsAt(NOW)).toBe("2026-12-01T00:00:00.000Z");
    expect(resetLabel(NOW)).toBe("6 PM Central");
    expect(resetLabel(new Date("2026-07-04T12:00:00Z"))).toBe("7 PM Central");
    const message = visitorCapMessage(NOW);
    expect(message).toContain("6 PM Central");
    expect(message).not.toMatch(/per-visitor/i);
  });

  it("still refuses past the allowance when the lite lane is not allowed", async () => {
    const db = new MemoryD1();
    await useAllowance(db, "acct:usr_a");
    const refused = await tryReserve({ db, ip: "acct:usr_a", owner: false, now: NOW });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toBe("ip");
  });

  it("moves an account onto the lite lane after its allowance, flagging only the first lite turn", async () => {
    const db = new MemoryD1();
    await useAllowance(db, "acct:usr_b");
    const first = await tryReserve({ db, ip: "acct:usr_b", owner: false, now: NOW, allowLite: true });
    expect(first).toEqual({ ok: true, voiceResting: true, lite: true, firstLite: true });
    const second = await tryReserve({ db, ip: "acct:usr_b", owner: false, now: NOW, allowLite: true });
    expect(second).toEqual({ ok: true, voiceResting: true, lite: true, firstLite: false });
    const lane = [...db.rows.values()].find((row) => row.scope.endsWith(":lite"));
    expect(lane?.requests).toBe(2);
  });

  it("caps the lite lane per account", async () => {
    const db = new MemoryD1();
    await useAllowance(db, "acct:usr_c");
    for (let index = 0; index < LITE_PER_ACCOUNT_DAILY_REQUESTS; index += 1) {
      const ok = await tryReserve({ db, ip: "acct:usr_c", owner: false, now: NOW, allowLite: true });
      expect(ok.ok).toBe(true);
    }
    const done = await tryReserve({ db, ip: "acct:usr_c", owner: false, now: NOW, allowLite: true });
    expect(done.ok).toBe(false);
    if (!done.ok) expect(done.reason).toBe("ip");
  });

  it("keeps the global safety cap over the lite lane", async () => {
    const db = new MemoryD1();
    const caps: AiCaps = { safety: 200, free: 100, perIpNeurons: 3200, perIpRequests: 1, reserve: 80 };
    await useAllowance(db, "acct:usr_d", caps);
    const global = [...db.rows.values()].find((row) => row.scope === "global")!;
    global.neurons = 195;
    const blocked = await tryReserve({ db, ip: "acct:usr_d", owner: false, now: NOW, caps, allowLite: true });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toBe("global");
  });

  it("lets the owner skip the per-account cap without ever going lite", async () => {
    const db = new MemoryD1();
    await useAllowance(db, "acct:owner");
    const owner = await tryReserve({ db, ip: "acct:owner", owner: true, now: NOW, allowLite: true });
    expect(owner.ok).toBe(true);
    if (owner.ok) {
      expect(owner.lite).toBeFalsy();
      expect(owner.voiceResting).toBe(false);
    }
  });

  it("keeps Henad answering in text on the lite model after the cap, with the notice once", async () => {
    const db = new MemoryD1();
    await useAllowance(db, "acct:usr_e");
    const seen: string[] = [];
    const deps = {
      ai: recordingAi(seen),
      db,
      ip: "acct:usr_e",
      owner: false,
      now: NOW,
      safety: false,
      models: MAIN,
      toolContext: toolContext(),
    };
    const first = await runAgentTurn("hey how's it going", "normal", [], deps);
    expect(first.capped).toBeFalsy();
    expect(first.text).toContain("doing fine");
    expect(first.text).not.toContain("That's all the chat");
    expect(first.limited).toBe(true);
    expect(first.limitNotice).toBe(LIMIT_NOTICE);
    expect(first.limitResetsAt).toBe("2026-12-01T00:00:00.000Z");
    expect(first.voiceResting).toBe(true);
    expect(seen.every((model) => model === HENAD_MODEL)).toBe(true);

    const second = await runAgentTurn("what about you", "normal", [], deps);
    expect(second.text).toContain("doing fine");
    expect(second.limited).toBe(true);
    expect(second.limitNotice).toBeNull();
    expect(LIMIT_NOTICE).not.toMatch(/glm|gemma|qwen|llama|gpt|model/i);
  });

  it("gives the owner account full answers on Henad's main model past the cap", async () => {
    const db = new MemoryD1();
    await useAllowance(db, "acct:owner");
    const seen: string[] = [];
    const result = await runAgentTurn("hey how's it going", "normal", [], {
      ai: recordingAi(seen),
      db,
      ip: "acct:owner",
      owner: true,
      now: NOW,
      safety: false,
      models: MAIN,
      toolContext: toolContext(),
    });
    expect(result.capped).toBeFalsy();
    expect(result.limited).toBeFalsy();
    expect(seen[0]).toBe(MAIN.primary);
  });
});

describe("owner account identity", () => {
  it("marks a signed-in owner account for cap bypass even before the second factor", async () => {
    vi.mocked(resolveSession).mockResolvedValueOnce({
      userId: "owner",
      email: "andrewgray@youneek.xyz",
      role: "owner",
      tokenHash: "x",
      mfaVerifiedAt: null,
      owner: false,
      mfaFresh: false,
    });
    const identity = await resolveMemoryIdentity(new Request("https://henad.youneek.dev/agent/chat"), {
      db: new MemoryD1(),
      ip: "1.2.3.4",
    });
    expect(identity.owner).toBe(false);
    expect(identity.ownerAccount).toBe(true);
  });

  it("does not mark a member account", async () => {
    vi.mocked(resolveSession).mockResolvedValueOnce({
      userId: "usr_1",
      email: "someone@example.com",
      role: "member",
      tokenHash: "y",
      mfaVerifiedAt: null,
      owner: false,
      mfaFresh: false,
    });
    const identity = await resolveMemoryIdentity(new Request("https://henad.youneek.dev/agent/chat"), {
      db: new MemoryD1(),
      ip: "1.2.3.4",
    });
    expect(identity.ownerAccount).toBe(false);
  });
});
