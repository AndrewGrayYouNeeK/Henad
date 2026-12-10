import { describe, expect, it } from "vitest";

import { containerEnv } from "../src/containerEnv";
import {
  assessElevenLabsQuota,
  checkElevenLabsQuota,
  effectiveVoiceBudget,
  fetchElevenLabsQuota,
  globalPeriod,
  readVoiceBudget,
  recordElevenLabsWarnings,
  resolveVoiceBudgetConfig,
} from "../src/voice/budget";
import { SqliteD1 } from "./helpers/sqliteD1";

const NOW = new Date("2026-12-10T12:00:00Z");

function quotaFetch(payload: unknown, status = 200) {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  });
}

describe("voice budget config", () => {
  it("defaults to the $50 base pool with an 80% warning", () => {
    const config = resolveVoiceBudgetConfig({});
    expect(config.basePool).toBe(1_250_000);
    expect(config.startLimit).toBe(1_100_000);
    expect(config.warnPercent).toBe(80);
    expect(config.plusChars).toBe(60_000);
    expect(config.proChars).toBe(150_000);
  });

  it("forwards the budget env values to the container", () => {
    const vars = containerEnv({
      NEURAL_FORGE_VOICE_GLOBAL_BASE_POOL: "1250000",
      NEURAL_FORGE_VOICE_GLOBAL_START_LIMIT: "1100000",
      NEURAL_FORGE_VOICE_GLOBAL_WARN_PERCENT: "80",
      NEURAL_FORGE_VOICE_GLOBAL_BILLING_DAY: "1",
    });
    expect(vars.NEURAL_FORGE_VOICE_GLOBAL_BASE_POOL).toBe("1250000");
    expect(vars.NEURAL_FORGE_VOICE_GLOBAL_WARN_PERCENT).toBe("80");
  });
});

describe("global period and scaling cap", () => {
  it("opens the window on the billing day", () => {
    expect(globalPeriod(NOW, 15)).toEqual({ start: "2026-11-15", next: "2026-12-15" });
    expect(globalPeriod(new Date("2026-12-20T00:00:00Z"), 15).start).toBe("2026-12-15");
  });

  it("adds active paid allowances to the cap and the start limit", () => {
    const budget = effectiveVoiceBudget({
      used: 500,
      paidUsed: 200,
      allowances: 210_000,
      subscriptions: 2,
      config: resolveVoiceBudgetConfig({}),
      now: NOW,
    });
    expect(budget.cap).toBe(1_460_000);
    expect(budget.limit).toBe(1_310_000);
    expect(budget.base_used).toBe(300);
    expect(budget.warn_at).toBe(1_168_000);
  });

  it("reads usage and subscriptions from D1", async () => {
    const db = new SqliteD1();
    db.exec(
      "INSERT INTO voice_global_usage (period_key, chars, paid_chars, updated_at) VALUES (?, 1000, 400, ?)",
      globalPeriod(NOW, 1).start,
      NOW.toISOString(),
    );
    db.exec(
      "INSERT INTO voice_plans (user_id, status, period_end, cancel_at_period_end, allowance_total, allowance_remaining, updated_at, plan_id) VALUES ('usr_pro', 'active', '2099-01-01', 0, 150000, 150000, ?, 'pro')",
      NOW.toISOString(),
    );
    const budget = await readVoiceBudget(db as never, {}, NOW);
    expect(budget.used).toBe(1000);
    expect(budget.paid_used).toBe(400);
    expect(budget.paid_allowances).toBe(150_000);
    expect(budget.cap).toBe(1_400_000);
  });
});

describe("ElevenLabs quota check", () => {
  it("stores count, limit, tier, and reset without exposing the key", async () => {
    const db = new SqliteD1();
    let seenKey = "";
    const quota = await checkElevenLabsQuota(
      {
        WORKSPACES_DB: db as never,
        ELEVENLABS_API_KEY: "sk-secret-never-log",
      },
      async (url, init) => {
        expect(url).toBe("https://api.elevenlabs.io/v1/user/subscription");
        seenKey = init.headers["xi-api-key"];
        return quotaFetch({
          character_count: 900,
          character_limit: 1000,
          tier: "creator",
          next_character_count_reset_unix: 1797000000,
        })();
      },
      NOW,
    );
    expect(seenKey).toBe("sk-secret-never-log");
    expect(quota?.status).toBe("ok");
    expect(quota?.character_count).toBe(900);
    expect(quota?.warn_80).toBe(true);
    expect(JSON.stringify(quota)).not.toContain("sk-secret-never-log");
    const rows = db.rows("SELECT * FROM voice_elevenlabs_quota WHERE id = 1");
    expect(rows[0].tier).toBe("creator");
    expect(rows[0].next_reset).toBeTruthy();
  });

  it("reports a missing user_read permission instead of failing", async () => {
    const quota = await fetchElevenLabsQuota(
      "sk-x",
      quotaFetch({ detail: { code: "missing_permission", message: "user_read permission required" } }, 403) as never,
    );
    expect(quota.status).toBe("missing_permission");
    expect(quota.detail).toContain("user_read");
  });

  it("classifies billing and quota errors for the owner warning", async () => {
    const billing = await fetchElevenLabsQuota("sk-x", quotaFetch({ detail: "billing issue" }, 402) as never);
    expect(billing.status).toBe("billing_error");
    const capped = await fetchElevenLabsQuota("sk-x", quotaFetch({ detail: "quota exceeded" }, 429) as never);
    expect(capped.status).toBe("quota_error");
  });

  it("warns when the pace or committed allowances exceed the limit", () => {
    const budget = effectiveVoiceBudget({
      used: 900_000,
      paidUsed: 0,
      allowances: 1_300_000,
      subscriptions: 9,
      config: resolveVoiceBudgetConfig({}),
      now: new Date("2026-12-28T00:00:00Z"),
    });
    const quota = assessElevenLabsQuota(
      {
        status: "ok",
        character_count: 100,
        character_limit: 1_000_000,
        tier: "creator",
        next_reset: null,
        checked_at: NOW.toISOString(),
        detail: null,
      },
      budget,
      new Date("2026-12-28T00:00:00Z"),
    );
    expect(quota.committed_over).toBe(true);
    expect(quota.projected_over).toBe(true);
  });

  it("records each warning kind once per month", async () => {
    const db = new SqliteD1();
    const quota = {
      status: "quota_error" as const,
      character_count: 900,
      character_limit: 1000,
      tier: "creator",
      next_reset: null,
      checked_at: NOW.toISOString(),
      detail: "quota exceeded",
      used_percent: 90,
      projected_over: false,
      committed_over: false,
      warn_80: true,
    };
    const first = await recordElevenLabsWarnings(db as never, quota, "2026-12-01");
    const second = await recordElevenLabsWarnings(db as never, quota, "2026-12-01");
    expect(first.sort()).toEqual(["elevenlabs_80", "elevenlabs_error"]);
    expect(second).toEqual([]);
  });
});
