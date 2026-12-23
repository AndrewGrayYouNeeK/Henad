/**
 * Independent mode: truly independent.
 *
 * Each host's model call for a turn receives ONLY:
 *  1. the user's current message (supplied by the caller inside `answer`),
 *  2. a snapshot of the shared conversation history taken BEFORE this turn
 *     started (see `snapshotHistory`), and
 *  3. that host's own persona / system prompt (also inside `answer`).
 *
 * It receives nothing the other host produced in this turn: no opener, no
 * draft, no answer, no follow-up brief, and no summary/synthesis of the
 * other answer. There is no opener relay and no follow-up turn here.
 *
 * Prior turns: the pre-turn snapshot may contain BOTH hosts' answers from
 * earlier turns. That is allowed and intentional — the user already saw
 * those answers side by side, so they are part of the visible conversation,
 * not a leak. Current-turn answers are never added to the snapshot. They
 * are persisted (by the caller's `persist`) only after BOTH hosts have
 * finished, in the order they finished, so they become history only from the
 * next turn onwards.
 *
 * Both calls are started before either is awaited (parallel). Answers are
 * emitted to the user as each one finishes — emitting to the user is not
 * visible to the other host's model — but persistence is deferred until
 * both have settled, so no mid-turn reader (history reload, memory or
 * workspace tool, cache) can observe a half-finished turn.
 *
 * Synthesis/compare are not part of an Independent turn. Anything that
 * reads both answers (Debate/Collaborative/Synthesis synthesis, or the
 * user-opened Compare) runs only after both answers are final, in its
 * own mode/handler — never as an input to a host's Independent call.
 */

import type { HostId } from "../agent/hosts";
import type { HistoryMessage } from "../agent/loop";

export const INDEPENDENT_HOSTS: readonly HostId[] = ["henad", "cohost"];

/**
 * A per-host copy of the pre-turn history. Each host gets its own array
 * and its own message objects, so neither call can mutate (or append its
 * own current-turn answer to) the history the other call reads.
 */
export function snapshotHistory(history: HistoryMessage[]): HistoryMessage[] {
  return history.map((message) => ({ role: message.role, content: message.content }));
}

export type IndependentDeps<T> = {
  /** History as it stood before this turn. Snapshotted per host here. */
  history: HistoryMessage[];
  /**
   * One host's complete model turn. Must be built only from the user's
   * message, the supplied per-host history snapshot, and that host's own
   * persona prompt. Return null to emit nothing for that host.
   */
  answer(host: HostId, history: HistoryMessage[]): Promise<T | null>;
  /** Shown to the user as soon as that host finishes. Never fed to a model. */
  emit(host: HostId, value: T): Promise<void>;
  /**
   * Saved to the thread/store. Called only after both hosts have settled,
   * in the order they finished, so current-turn text enters the shared
   * history only for the next turn.
   */
  persist?(host: HostId, value: T): Promise<void>;
};

/**
 * Run both hosts in parallel with no shared current-turn state.
 * Returns the answers in the order they finished, omitting hosts that
 * failed or returned null.
 */
export async function runIndependentTurn<T>(deps: IndependentDeps<T>): Promise<Array<{ host: HostId; value: T }>> {
  const finished = new Map<HostId, T>();
  const arrived: HostId[] = [];
  // `map` invokes `answer` for both hosts synchronously, before any
  // `await` can let the first finisher's output reach the second call.
  await Promise.all(
    INDEPENDENT_HOSTS.map(async (host) => {
      let value: T | null;
      try {
        value = await deps.answer(host, snapshotHistory(deps.history));
      } catch {
        return; // The other host can still stand alone.
      }
      if (value == null) return;
      finished.set(host, value);
      await deps.emit(host, value);
      arrived.push(host);
    }),
  );
  const out: Array<{ host: HostId; value: T }> = [];
  for (const host of arrived) {
    const value = finished.get(host);
    if (value === undefined) continue;
    out.push({ host, value });
    if (deps.persist) {
      try {
        await deps.persist(host, value);
      } catch {
        // Persistence is best-effort after a successful answer.
      }
    }
  }
  return out;
}
