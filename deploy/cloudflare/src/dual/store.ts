/** D1 persistence for Dual Thinking runs and "which landed?" feedback. */

import type { D1Like } from "../live/ai";
import type { DualRunResult } from "./orchestrator";

export async function saveDualRun(
  db: D1Like,
  run: DualRunResult,
  scope: string,
  threadId: string | null,
  now = new Date(),
): Promise<void> {
  const created = now.toISOString();
  await db
    .prepare(
      `INSERT INTO dual_conversations
        (id, thread_id, scope, mode, d_initial, d_final, rounds, outcome, consensus, stopped_because, synthesis_json, synthesis_meta_json, cost_neurons, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      run.conversationId,
      threadId,
      scope,
      run.preset ? `${run.mode}:${run.preset}` : run.mode,
      run.dInitial,
      run.dFinal,
      run.rounds,
      run.synthesis?.outcome ?? null,
      run.synthesis?.consensus ?? null,
      run.stoppedBecause,
      run.synthesis ? JSON.stringify(run.synthesis) : null,
      run.synthesisMeta ? JSON.stringify(run.synthesisMeta) : null,
      Math.round(run.neurons),
      created,
    )
    .all();
  for (const message of run.messages) {
    const { meta, conversation_id: _c, message_id, round, seq, speaker, type, reply_to, text, stance, created_at, ...rest } = message;
    await db
      .prepare(
        `INSERT INTO dual_messages (id, conversation_id, round, seq, speaker, type, reply_to, text, stance, payload_json, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        message_id,
        run.conversationId,
        round,
        seq,
        speaker,
        type,
        reply_to ?? null,
        text,
        stance ?? null,
        JSON.stringify(rest),
        JSON.stringify(meta),
        created_at,
      )
      .all();
  }
}

export const FEEDBACK_PICKS = ["henad", "cohost", "synthesis", "neither"] as const;
export type FeedbackPick = (typeof FEEDBACK_PICKS)[number];

export function feedbackPickFrom(raw: unknown): FeedbackPick | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  if (value === "nous") return "cohost";
  return (FEEDBACK_PICKS as readonly string[]).includes(value) ? (value as FeedbackPick) : null;
}

/** One vote per person per run; voting again changes it. False when the run isn't theirs. */
export async function saveDualFeedback(
  db: D1Like,
  conversationId: string,
  scope: string,
  pick: FeedbackPick,
  now = new Date(),
): Promise<boolean> {
  const found = await db
    .prepare("SELECT d_initial FROM dual_conversations WHERE id = ? AND scope = ?")
    .bind(conversationId, scope)
    .all();
  const row = found.results?.[0] as { d_initial?: unknown } | undefined;
  if (!row) return false;
  await db
    .prepare(
      `INSERT INTO dual_feedback (conversation_id, scope, pick, d_initial, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id, scope) DO UPDATE SET pick = excluded.pick, created_at = excluded.created_at`,
    )
    .bind(conversationId, scope, pick, row.d_initial ?? null, now.toISOString())
    .all();
  return true;
}
