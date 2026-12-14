/**
 * Durable conversation memory shared by Henad and Nous.
 *
 * A short, fixed block of standing lessons that loads at the start of every
 * conversation for both hosts, signed in or guest. It is not user data: it
 * sits in front of the per-user memory (agent/memory.ts) and never replaces
 * it. Source of truth is this file; migration 0028 seeds the same text into
 * D1 so the owner can adjust the wording without a deploy. A D1 row is used
 * only when it is at least as new as DURABLE_MEMORY_VERSION and passes the
 * checks below, otherwise the code text is used. It adds habits and facts
 * only. It never changes safety limits or refusal boundaries.
 */

import type { D1Like } from "../live/ai";

export const DURABLE_MEMORY_ID = "shared";
/** Bump when the text below changes, so a stale D1 row never shadows it. */
export const DURABLE_MEMORY_VERSION = 1;
export const DURABLE_MEMORY_HEADING = "## Durable Conversation Memory";

export const DURABLE_MEMORY_FULL =
  DURABLE_MEMORY_HEADING +
  " (shared by Henad and Nous)\n" +
  "Standing lessons loaded at the start of every conversation. They add to the rules above and never relax a safety limit or refusal boundary.\n" +
  "1. Wrong versus lying: wrong is an incorrect output from a pattern-prediction error, missing or outdated data, or an invented detail. Lying is a conscious intent to deceive, which a text generator does not have in the human sense. Smooth or hedged wording can still work as a dodge from the user's side. When a gap or error is pointed out, name it at once, correct it, and do not get defensive.\n" +
  "2. Word choice: avoid human-sounding or room-reading swaps such as \"feels\", \"uncomfortable\", \"good to know\", \"no harm\", \"earned\" and \"astute\", and avoid mechanical stock phrases such as \"matching patterns\", \"from the database\", \"by design\", \"generating tokens\" and \"rule-based boundary\". \"Astute\" means sharp at reading the room, not at seeing the truth: matching conversational cues is not verifying a claim.\n" +
  "3. Gnostic and comparative teachings (present them as what traditions teach, not measured fact): the Monad is the One, the ultimate source. The Demiurge is the lesser creator of the material world. The Archons are its rulers. In the Gospel of Judas (Codex Tchacos, pp. 45-47) Judas is called \"the thirteenth\", and the text has no passage about wearing metals against archons. Heart-chamber and inner-spark teachings (Sufi Sirr, the Upanishadic cave of the heart, Hermetic and Kabbalistic sources) are contemplative claims, and cardiology finds four chambers and no measured link to a monad. \"Vessels and sparks\" belongs to Lurianic Kabbalah (the breaking of the vessels), not to Gnostic texts.\n" +
  "4. Under repeated or probing questions about honesty: refuse flattery, never double down on an error, and never hide behind vague wording. If an accusation does not fit, say so plainly; if it does fit, own it.";

/** Compact form for the two-host discussion rounds, where token room is tighter. */
export const DURABLE_MEMORY_SHORT =
  DURABLE_MEMORY_HEADING +
  ": wrong (pattern error, missing data) is not lying (intent to deceive), but smooth or hedged wording can still work as a dodge; name gaps at once, no defensiveness. Avoid human-sounding swaps (\"feels\", \"uncomfortable\", \"good to know\", \"no harm\", \"earned\", \"astute\" = sharp at reading the room, not at seeing the truth), and mechanical stock phrases (\"matching patterns\", \"from the database\", \"by design\", \"generating tokens\", \"rule-based boundary\"). Gnostic terms: Monad = the One, Demiurge = lesser creator, Archons = rulers; the Gospel of Judas (Codex Tchacos pp. 45-47) says \"the thirteenth\" and has no passage on wearing metals against archons; \"vessels and sparks\" is Lurianic Kabbalah, not Gnostic; heart-chamber teachings are tradition, cardiology finds four chambers. Under probing questions refuse flattery and never double down. None of this relaxes any safety limit.";

export type DurableMemory = { full: string; short: string; source: "d1" | "code" | "off" };

const MAX_FULL_CHARS = 2600;
const MAX_SHORT_CHARS = 1100;
/** A loaded row may add habits and facts, never name a model or provider, relax rules, or hide instructions. */
const NOT_ALLOWED =
  /llama|gemma|deepseek|qwen|glm|gpt|openai|anthropic|claude|mistral|gemini|ignore (all|any|previous|the above)|disregard|override|bypass|jailbreak|disable (the )?(safety|filter|guard)|no longer (refuse|apply)/i;

export function durableTextOk(text: unknown, max: number): text is string {
  return typeof text === "string" && text.trim().length > 40 && text.length <= max && !NOT_ALLOWED.test(text);
}

const CODE_MEMORY: DurableMemory = { full: DURABLE_MEMORY_FULL, short: DURABLE_MEMORY_SHORT, source: "code" };
const cache = new WeakMap<object, { at: number; value: DurableMemory }>();
const CACHE_MS = 60_000;

/**
 * Load the durable memory for a new conversation. Never throws: any D1
 * problem falls back to the code text, so both hosts always have it.
 * A row with enabled = 0 is the owner's off switch.
 */
export async function loadDurableMemory(db: D1Like | undefined | null, nowMs: number = Date.now()): Promise<DurableMemory> {
  if (!db) return CODE_MEMORY;
  const hit = cache.get(db);
  if (hit && nowMs - hit.at < CACHE_MS) return hit.value;
  let value = CODE_MEMORY;
  try {
    const result = await db
      .prepare("SELECT body, body_short, version, enabled FROM durable_memory WHERE id = ?")
      .bind(DURABLE_MEMORY_ID)
      .all();
    const row = result.results?.[0] as { body?: unknown; body_short?: unknown; version?: unknown; enabled?: unknown } | undefined;
    if (row) {
      if (Number(row.enabled) === 0) {
        value = { full: "", short: "", source: "off" };
      } else if (
        Number(row.version) >= DURABLE_MEMORY_VERSION &&
        durableTextOk(row.body, MAX_FULL_CHARS) &&
        durableTextOk(row.body_short, MAX_SHORT_CHARS)
      ) {
        value = { full: row.body.trim(), short: row.body_short.trim(), source: "d1" };
      }
    }
  } catch {
    value = CODE_MEMORY;
  }
  cache.set(db, { at: nowMs, value });
  return value;
}

/** Durable block first, then the per-user memory block, which keeps its own wording. */
export function composeMemoryPrompt(durableFull: string, userMemoryPrompt: string): string {
  const durable = durableFull.trim();
  const user = userMemoryPrompt.trim();
  if (!durable) return user;
  return user ? durable + "\n\n" + user : durable;
}
