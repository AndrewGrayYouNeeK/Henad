/**
 * Which Henad plan an account is on, for per-plan ability limits.
 *
 * Reads the same voice_plans row the checkout writes (plan_id from migration
 * 0026; existing rows are Plus). Plans mirror HENAD_PLANS in the frontend and
 * src/voice/config.py: Free, Henad Plus ($9/mo) and Henad Pro ($19/mo).
 * The owner account counts as its own tier. No Stripe calls here.
 */

import type { D1Like } from "../live/ai";
import { plusActiveFromRow } from "../dual/compare";

export type PlanTier = "free" | "plus" | "pro" | "owner";

export async function planTierFor(db: D1Like, userId: string | null, owner: boolean): Promise<PlanTier> {
  if (owner) return "owner";
  if (!userId) return "free";
  try {
    const row = await db
      .prepare("SELECT status, period_end, plan_id FROM voice_plans WHERE user_id = ? LIMIT 1")
      .bind(userId)
      .first<Record<string, unknown>>();
    if (!plusActiveFromRow(row)) return "free";
    return row && row.plan_id === "pro" ? "pro" : "plus";
  } catch {
    return "free";
  }
}

export function planLabel(tier: PlanTier): string {
  return tier === "pro" ? "Henad Pro" : tier === "plus" ? "Henad Plus" : tier === "owner" ? "Owner" : "Free";
}

/** First instant of the current UTC month, as an ISO string (monthly limits). */
export function monthStartIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export function nextMonthIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}
