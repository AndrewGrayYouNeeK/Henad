/**
 * Dual Thinking allowance.
 *
 * - Owner: unlimited, still inside the global daily safety cap.
 * - Members (signed in): 5 Collaborative/Debate runs a day.
 * - Signed out: Independent only.
 * - All non-owners share a pool of 4,000 neurons a day for Dual Thinking.
 * Over any limit, the request falls back to today's Both relay with one notice.
 * Counters live in ai_usage (same table and UTC day as the chat caps).
 */

import { ipScope, resetLabel, utcDay, type AiCaps, type D1Like } from "../live/ai";

export const DUAL_MEMBER_DAILY_RUNS = 5;
export const DUAL_POOL_DAILY_NEURONS = 4000;
/** Rough cost of one 2-round Debate (see henad-dual-thinking/design.md §8). */
export const DUAL_ESTIMATE_NEURONS = 600;
/** Owner hard cap on discussion rounds; everyone else gets the mode default. */
export const DUAL_HARD_CAP_ROUNDS = 5;
export const DUAL_POOL_SCOPE = "dual:pool";

export type DualAllowance =
  | { ok: true; userScope: string | null }
  | { ok: false; reason: "signed_out" | "member_daily" | "pool" | "global" | "unavailable"; notice: string };

async function row(db: D1Like, day: string, scope: string): Promise<{ requests: number; neurons: number }> {
  const result = await db.prepare("SELECT requests, neurons FROM ai_usage WHERE day = ? AND scope = ?").bind(day, scope).all();
  const first = result.results?.[0] as { requests?: unknown; neurons?: unknown } | undefined;
  return { requests: Number(first?.requests || 0), neurons: Number(first?.neurons || 0) };
}

async function ensureRow(db: D1Like, day: string, scope: string): Promise<void> {
  await db
    .prepare("INSERT INTO ai_usage (day, scope, requests, neurons) VALUES (?, ?, 0, 0) ON CONFLICT(day, scope) DO NOTHING")
    .bind(day, scope)
    .all();
}

export function dualUserScope(scope: string): string {
  return `dual:${scope}`;
}

export function dualNotice(reason: "signed_out" | "member_daily" | "pool" | "global" | "unavailable", now = new Date()): string {
  const reset = resetLabel(now);
  if (reason === "signed_out") return "Collaborative and Debate need an account. Here's the regular answer from both of them.";
  if (reason === "member_daily") {
    return `You've used today's ${DUAL_MEMBER_DAILY_RUNS} Dual Thinking runs. Here's the regular answer from both. It resets at ${reset}.`;
  }
  if (reason === "unavailable") return "Dual Thinking couldn't start right now. Here's the regular answer from both.";
  return `Dual Thinking is resting for today. Here's the regular answer from both. It resets at ${reset}.`;
}

/**
 * Check and reserve one Dual Thinking run. The member's run is counted up
 * front (one request in `dual:<scope>`); neurons are added as they are spent.
 */
export async function reserveDualRun(options: {
  db: D1Like;
  owner: boolean;
  signedIn: boolean;
  capKey: string | null;
  caps: AiCaps;
  now?: Date;
}): Promise<DualAllowance> {
  const now = options.now ?? new Date();
  if (!options.owner && !options.signedIn) return { ok: false, reason: "signed_out", notice: dualNotice("signed_out", now) };
  const day = utcDay(now);
  try {
    const global = await row(options.db, day, "global");
    if (global.neurons + DUAL_ESTIMATE_NEURONS > options.caps.safety) {
      return { ok: false, reason: "global", notice: dualNotice("global", now) };
    }
    if (options.owner) return { ok: true, userScope: null };
    const pool = await row(options.db, day, DUAL_POOL_SCOPE);
    if (pool.neurons + DUAL_ESTIMATE_NEURONS > DUAL_POOL_DAILY_NEURONS) {
      return { ok: false, reason: "pool", notice: dualNotice("pool", now) };
    }
    const userScope = dualUserScope(await ipScope(options.capKey));
    await ensureRow(options.db, day, userScope);
    const updated = await options.db
      .prepare("UPDATE ai_usage SET requests = requests + 1 WHERE day = ? AND scope = ? AND requests + 1 <= ?")
      .bind(day, userScope, DUAL_MEMBER_DAILY_RUNS)
      .all();
    if ((updated.meta?.changes || 0) < 1) {
      return { ok: false, reason: "member_daily", notice: dualNotice("member_daily", now) };
    }
    return { ok: true, userScope };
  } catch {
    return { ok: false, reason: "unavailable", notice: dualNotice("unavailable", now) };
  }
}

/** Is there room for another round (global cap, and the shared pool for non-owners)? */
export async function dualRoomFor(options: {
  db: D1Like;
  owner: boolean;
  caps: AiCaps;
  neurons: number;
  now?: Date;
}): Promise<boolean> {
  const day = utcDay(options.now ?? new Date());
  try {
    const global = await row(options.db, day, "global");
    if (global.neurons + options.neurons > options.caps.safety) return false;
    if (options.owner) return true;
    const pool = await row(options.db, day, DUAL_POOL_SCOPE);
    return pool.neurons + options.neurons <= DUAL_POOL_DAILY_NEURONS + DUAL_ESTIMATE_NEURONS;
  } catch {
    return false;
  }
}

/**
 * Record neurons a Dual run spent. `direct` calls (rounds, synthesis,
 * embeddings) bypass the agent loop, so they are also added to the global
 * row and to the member's own chat allowance; the first takes already were.
 */
export async function recordDualNeurons(options: {
  db: D1Like;
  owner: boolean;
  capKey: string | null;
  neurons: number;
  direct: boolean;
  now?: Date;
}): Promise<void> {
  const neurons = Math.max(0, Math.ceil(options.neurons));
  if (!neurons) return;
  const day = utcDay(options.now ?? new Date());
  const add = async (scope: string) => {
    await ensureRow(options.db, day, scope);
    await options.db.prepare("UPDATE ai_usage SET neurons = neurons + ? WHERE day = ? AND scope = ?").bind(neurons, day, scope).all();
  };
  try {
    if (!options.owner) await add(DUAL_POOL_SCOPE);
    if (options.direct) {
      await add("global");
      if (!options.owner) await add(await ipScope(options.capKey));
    }
  } catch {
    // Accounting is best-effort; the answer already happened.
  }
}
