/**
 * Global voice budget + ElevenLabs account quota (owner-facing).
 *
 * The monthly cap grows with paying subscribers: cap = base pool (about the
 * owner's $50 base) + the monthly allowances of active paid subscriptions.
 * New voice units stop starting at the start limit + the same allowances;
 * the gap is the reserve for in-progress units. These numbers mirror
 * src/voice/config.py; /voice/status `plans` remains the plan source of truth.
 */

import type { D1Like } from "../live/ai";

export type VoiceBudgetEnv = {
  WORKSPACES_DB?: D1Like;
  ELEVENLABS_API_KEY?: string;
  NEURAL_FORGE_VOICE_GLOBAL_BASE_POOL?: string;
  NEURAL_FORGE_VOICE_GLOBAL_START_LIMIT?: string;
  NEURAL_FORGE_VOICE_GLOBAL_WARN_PERCENT?: string;
  NEURAL_FORGE_VOICE_GLOBAL_BILLING_DAY?: string;
  NEURAL_FORGE_VOICE_PLAN_CHARS?: string;
  NEURAL_FORGE_VOICE_PRO_CHARS?: string;
};

export const ELEVENLABS_DAILY_CRON = "23 5 * * *";
export const ELEVENLABS_SUBSCRIPTION_URL = "https://api.elevenlabs.io/v1/user/subscription";

export type VoiceBudgetConfig = {
  basePool: number;
  startLimit: number;
  warnPercent: number;
  billingDay: number;
  plusChars: number;
  proChars: number;
};

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(String(value ?? "").trim());
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.floor(parsed);
}

export function resolveVoiceBudgetConfig(env: VoiceBudgetEnv = {}): VoiceBudgetConfig {
  return {
    basePool: positiveInt(env.NEURAL_FORGE_VOICE_GLOBAL_BASE_POOL, 1_250_000),
    startLimit: positiveInt(env.NEURAL_FORGE_VOICE_GLOBAL_START_LIMIT, 1_100_000),
    warnPercent: Math.min(100, positiveInt(env.NEURAL_FORGE_VOICE_GLOBAL_WARN_PERCENT, 80)),
    billingDay: Math.min(28, positiveInt(env.NEURAL_FORGE_VOICE_GLOBAL_BILLING_DAY, 1)),
    plusChars: positiveInt(env.NEURAL_FORGE_VOICE_PLAN_CHARS, 60_000),
    proChars: positiveInt(env.NEURAL_FORGE_VOICE_PRO_CHARS, 150_000),
  };
}

/** (start, next start) ISO dates of the monthly window opening on billingDay. */
export function globalPeriod(now = new Date(), billingDay = 1): { start: string; next: string } {
  const day = Math.min(28, Math.max(1, Math.floor(billingDay) || 1));
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day));
  if (now.getUTCDate() < day) start.setUTCMonth(start.getUTCMonth() - 1);
  const next = new Date(start);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { start: start.toISOString().slice(0, 10), next: next.toISOString().slice(0, 10) };
}

export type VoiceBudget = {
  period_start: string;
  resets_on: string;
  used: number;
  paid_used: number;
  base_used: number;
  paid_allowances: number;
  paid_subscriptions: number;
  base_pool: number;
  cap: number;
  limit: number;
  warn_percent: number;
  warn_at: number;
  warning: boolean;
};

export function effectiveVoiceBudget(input: {
  used: number;
  paidUsed: number;
  allowances: number;
  subscriptions: number;
  config: VoiceBudgetConfig;
  now?: Date;
  warning?: boolean;
}): VoiceBudget {
  const period = globalPeriod(input.now, input.config.billingDay);
  const cap = input.config.basePool + input.allowances;
  return {
    period_start: period.start,
    resets_on: period.next,
    used: input.used,
    paid_used: input.paidUsed,
    base_used: Math.max(0, input.used - input.paidUsed),
    paid_allowances: input.allowances,
    paid_subscriptions: input.subscriptions,
    base_pool: input.config.basePool,
    cap,
    limit: input.config.startLimit + input.allowances,
    warn_percent: input.config.warnPercent,
    warn_at: Math.floor((cap * input.config.warnPercent) / 100),
    warning: Boolean(input.warning),
  };
}

async function one(db: D1Like, sql: string, ...values: unknown[]): Promise<Record<string, unknown> | null> {
  try {
    const result = await db.prepare(sql).bind(...values).all();
    return result.results?.[0] ?? null;
  } catch {
    return null;
  }
}

export async function readVoiceBudget(db: D1Like, env: VoiceBudgetEnv = {}, now = new Date()): Promise<VoiceBudget> {
  const config = resolveVoiceBudgetConfig(env);
  const period = globalPeriod(now, config.billingDay);
  const usage = await one(db, "SELECT chars, paid_chars FROM voice_global_usage WHERE period_key = ?", period.start);
  const plans = await one(
    db,
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN plan_id = 'pro' THEN ? ELSE ? END) AS allowances
     FROM voice_plans
     WHERE status IN ('active', 'trialing') AND (period_end IS NULL OR period_end >= ?)`,
    config.proChars,
    config.plusChars,
    new Date(now.getTime() - 2 * 86_400_000).toISOString(),
  );
  const alert = await one(db, "SELECT period_key FROM voice_budget_alerts WHERE period_key = ?", period.start);
  return effectiveVoiceBudget({
    used: Number(usage?.chars || 0),
    paidUsed: Number(usage?.paid_chars || 0),
    allowances: Number(plans?.allowances || 0),
    subscriptions: Number(plans?.n || 0),
    config,
    now,
    warning: Boolean(alert),
  });
}

/* ------------------------------------------------------- ElevenLabs quota */

export type ElevenLabsQuota = {
  status: "ok" | "missing_permission" | "billing_error" | "quota_error" | "not_configured" | "error";
  character_count: number | null;
  character_limit: number | null;
  tier: string | null;
  next_reset: string | null;
  checked_at: string | null;
  detail: string | null;
  used_percent: number | null;
  projected_over: boolean;
  committed_over: boolean;
  warn_80: boolean;
};

type QuotaFetch = (url: string, init: { headers: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

function quotaDetail(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const detail = (payload as Record<string, unknown>).detail;
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object") {
    const record = detail as Record<string, unknown>;
    return String(record.code || record.status || record.message || "");
  }
  return "";
}

/** One subscription read. The key stays server-side and is never logged or returned. */
export async function fetchElevenLabsQuota(
  apiKey: string | undefined,
  fetchFn: QuotaFetch = fetch as unknown as QuotaFetch,
): Promise<Omit<ElevenLabsQuota, "projected_over" | "committed_over" | "warn_80" | "used_percent">> {
  const checked_at = new Date().toISOString();
  if (!apiKey) {
    return { status: "not_configured", character_count: null, character_limit: null, tier: null, next_reset: null, checked_at, detail: "ELEVENLABS_API_KEY is not set on the Worker." };
  }
  let response: Awaited<ReturnType<QuotaFetch>>;
  try {
    response = await fetchFn(ELEVENLABS_SUBSCRIPTION_URL, { headers: { "xi-api-key": apiKey } });
  } catch {
    return { status: "error", character_count: null, character_limit: null, tier: null, next_reset: null, checked_at, detail: "Could not reach ElevenLabs." };
  }
  let payload: Record<string, unknown> = {};
  try {
    const parsed = await response.json();
    if (parsed && typeof parsed === "object") payload = parsed as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const detail = quotaDetail(payload).slice(0, 120);
    const lower = detail.toLowerCase();
    if (response.status === 401 || response.status === 403 || lower.includes("permission") || lower.includes("user_read")) {
      return { status: "missing_permission", character_count: null, character_limit: null, tier: null, next_reset: null, checked_at, detail: "The ElevenLabs key lacks the user_read permission, so the account quota cannot be read." };
    }
    if (response.status === 402 || lower.includes("billing") || lower.includes("payment")) {
      return { status: "billing_error", character_count: null, character_limit: null, tier: null, next_reset: null, checked_at, detail: detail || `ElevenLabs billing error (HTTP ${response.status}).` };
    }
    if (response.status === 429 || lower.includes("quota")) {
      return { status: "quota_error", character_count: null, character_limit: null, tier: null, next_reset: null, checked_at, detail: detail || `ElevenLabs quota error (HTTP ${response.status}).` };
    }
    return { status: "error", character_count: null, character_limit: null, tier: null, next_reset: null, checked_at, detail: detail || `ElevenLabs returned HTTP ${response.status}.` };
  }
  const count = Number(payload.character_count);
  const limit = Number(payload.character_limit);
  const resetUnix = Number(payload.next_character_count_reset_unix);
  return {
    status: "ok",
    character_count: Number.isFinite(count) ? count : null,
    character_limit: Number.isFinite(limit) ? limit : null,
    tier: typeof payload.tier === "string" ? payload.tier : null,
    next_reset: Number.isFinite(resetUnix) && resetUnix > 0 ? new Date(resetUnix * 1000).toISOString() : null,
    checked_at,
    detail: null,
  };
}

export function assessElevenLabsQuota(
  quota: Omit<ElevenLabsQuota, "projected_over" | "committed_over" | "warn_80" | "used_percent">,
  budget: VoiceBudget,
  now = new Date(),
): ElevenLabsQuota {
  const limit = quota.character_limit;
  const usedPercent = limit && quota.character_count != null ? Math.round((quota.character_count / limit) * 1000) / 10 : null;
  // Projected month-end at the current pace in the app's monthly window.
  const start = new Date(`${budget.period_start}T00:00:00Z`).getTime();
  const next = new Date(`${budget.resets_on}T00:00:00Z`).getTime();
  const elapsed = Math.min(1, Math.max(0, (now.getTime() - start) / Math.max(1, next - start)));
  const paceProjected = elapsed > 0.02 ? Math.round(budget.used / elapsed) : budget.used;
  const projected = Math.max(paceProjected, budget.paid_allowances);
  return {
    ...quota,
    used_percent: usedPercent,
    warn_80: Boolean(limit && quota.character_count != null && quota.character_count >= limit * 0.8),
    projected_over: Boolean(limit && projected > limit),
    committed_over: Boolean(limit && budget.paid_allowances > limit),
  };
}

export async function storeElevenLabsQuota(db: D1Like, quota: ElevenLabsQuota): Promise<void> {
  await db
    .prepare(
      `INSERT INTO voice_elevenlabs_quota
       (id, status, character_count, character_limit, tier, next_reset, checked_at, detail)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status,
         character_count = excluded.character_count, character_limit = excluded.character_limit,
         tier = excluded.tier, next_reset = excluded.next_reset,
         checked_at = excluded.checked_at, detail = excluded.detail`,
    )
    .bind(quota.status, quota.character_count, quota.character_limit, quota.tier, quota.next_reset, quota.checked_at, quota.detail)
    .run();
}

export async function readStoredElevenLabsQuota(db: D1Like, budget: VoiceBudget, now = new Date()): Promise<ElevenLabsQuota> {
  const row = await one(db, "SELECT * FROM voice_elevenlabs_quota WHERE id = 1");
  if (!row) {
    return assessElevenLabsQuota(
      { status: "not_configured", character_count: null, character_limit: null, tier: null, next_reset: null, checked_at: null, detail: "ElevenLabs quota has not been checked yet." },
      budget,
      now,
    );
  }
  return assessElevenLabsQuota(
    {
      status: (["ok", "missing_permission", "billing_error", "quota_error", "not_configured", "error"].includes(String(row.status)) ? String(row.status) : "error") as ElevenLabsQuota["status"],
      character_count: row.character_count == null ? null : Number(row.character_count),
      character_limit: row.character_limit == null ? null : Number(row.character_limit),
      tier: typeof row.tier === "string" ? row.tier : null,
      next_reset: typeof row.next_reset === "string" ? row.next_reset : null,
      checked_at: typeof row.checked_at === "string" ? row.checked_at : null,
      detail: typeof row.detail === "string" ? row.detail : null,
    },
    budget,
    now,
  );
}

/** Warning kinds that should reach the owner once per billing month. */
export function elevenLabsWarningKinds(quota: ElevenLabsQuota): string[] {
  const kinds: string[] = [];
  if (quota.warn_80) kinds.push("elevenlabs_80");
  if (quota.projected_over || quota.committed_over) kinds.push("elevenlabs_projection");
  if (quota.status === "billing_error" || quota.status === "quota_error") kinds.push("elevenlabs_error");
  return kinds;
}

export async function recordElevenLabsWarnings(db: D1Like, quota: ElevenLabsQuota, periodKey: string): Promise<string[]> {
  const fresh: string[] = [];
  for (const kind of elevenLabsWarningKinds(quota)) {
    try {
      await db
        .prepare("INSERT INTO voice_quota_alerts (period_key, kind, warned_at) VALUES (?, ?, ?)")
        .bind(periodKey, kind, new Date().toISOString())
        .run();
      fresh.push(kind);
      console.warn(`elevenlabs quota warning: ${kind} (${quota.character_count ?? "?"}/${quota.character_limit ?? "?"})`);
    } catch {
      // Already warned this month.
    }
  }
  return fresh;
}

/** Daily cron / owner on-demand check: fetch, store, and record warnings. */
export async function checkElevenLabsQuota(
  env: VoiceBudgetEnv,
  fetchFn?: QuotaFetch,
  now = new Date(),
): Promise<ElevenLabsQuota | null> {
  const db = env.WORKSPACES_DB;
  if (!db) return null;
  const fetched = await fetchElevenLabsQuota(env.ELEVENLABS_API_KEY, fetchFn);
  const budget = await readVoiceBudget(db, env, now);
  const quota = assessElevenLabsQuota(fetched, budget, now);
  try {
    await storeElevenLabsQuota(db, quota);
    await recordElevenLabsWarnings(db, quota, budget.period_start);
  } catch (error) {
    console.warn(`elevenlabs quota store failed: ${String((error as Error)?.message || error).slice(0, 120)}`);
  }
  return quota;
}
