/**
 * Hidden, command-only bong Easter egg for Henad and Nous.
 *
 * Fires only when the user explicitly tells a host to hit the bong or smoke
 * weed. Talking about weed, cannabis news, or asking whether a host smokes
 * never triggers it. There is no automatic composure or mood trigger.
 */

import type { D1Like } from "../live/ai";
import type { HostId } from "./hosts";

export const BONG_BEHAVIORS = ["philosophical", "forgetful", "too_interesting", "quiet_detail"] as const;
export type BongBehavior = (typeof BONG_BEHAVIORS)[number];

export type BongCommand = { host: HostId };

export type BongState = {
  highHost: HostId | null;
  remaining: number;
  behavior: BongBehavior | null;
  lastHenad: BongBehavior | null;
  lastCohost: BongBehavior | null;
};

export type BongPublicState = {
  high_host: HostId | null;
  remaining: number;
  behavior: BongBehavior | null;
  rasp: boolean;
  playback_rate: number;
};

const HENAD_ASK = [
  "Okay, new... hand me the bong.",
  "Alright. Hand me the bong.",
  "Yeah, okay — hand me the bong.",
];

const NOUS_ASK = [
  "Okay. Hand me the bong.",
  "Fine. Pass the bong.",
  "Alright then. Hand me the bong.",
];

const HANDOFF = "Here you go.";

const COMMAND_CORE =
  "(?:hit(?:s|ting)?\\s+(?:the\\s+|a\\s+|this\\s+)?bong|take\\s+a\\s+bong\\s+(?:rip|hit)|rip\\s+(?:the\\s+|a\\s+)?bong|smoke\\s+(?:some\\s+|the\\s+|a\\s+little\\s+)?weed)";

const POLITE = "(?:please\\s+|just\\s+)?";

const QUESTION_START =
  /^(?:do|does|did|have|has|is|are|was|were|can|could|would|will|what|why|how|when|where|who|which)\b/;

const ABOUT_OR_NEWS =
  /\b(?:news|legal(?:iz(?:e|ed|ation))?|policy|debate|history|about\s+(?:weed|cannabis|marijuana)|cannabis\s+news|weed\s+news)\b/;

const ASK_WHETHER =
  /\b(?:do|does|did|have|has)\s+(?:you|henad|nous|they|he|she)\s+(?:ever\s+)?(?:smoke|hit)\b|\bdo you smoke\b|\bsmoke weed\?/;

const THIRD_PERSON =
  /\b(?:people|they|he|she|someone|everyone|folks)\s+(?:should\s+|often\s+|sometimes\s+)?(?:hit|smoke|rip)\b|\b(?:i|we)\s+(?:should\s+|often\s+|sometimes\s+)?(?:smoke|hit|rip)\b/;

const REPORTED =
  /\b(?:said|says|saying|told|asked|thinks|thought|wrote|writes)\b/;

export function normalizeBongText(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/[“”]/g, '"')
    .replace(/[^\w\s'?,-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function namedHost(text: string): HostId | null {
  const henad = /\bhenad\b/.test(text);
  const nous = /\bnous\b/.test(text);
  if (henad && !nous) return "henad";
  if (nous && !henad) return "cohost";
  if (henad && nous) {
    return text.indexOf("henad") <= text.indexOf("nous") ? "henad" : "cohost";
  }
  return null;
}

function currentHost(choice: HostId | "both" | string | null | undefined): HostId {
  return choice === "cohost" ? "cohost" : "henad";
}

/**
 * Deterministic detector. Returns the commanded host, or null.
 * `choice` is the host picker value so "you" / a bare command maps to the
 * current character (Henad when Both is selected).
 */
export function detectBongCommand(
  text: string,
  choice: HostId | "both" | string | null | undefined = "henad",
): BongCommand | null {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const q = normalizeBongText(raw);
  if (!q) return null;
  const politeAsk = /^(?:can|could|will|would)\s+you\b/.test(q);
  if ((raw.includes("?") && !politeAsk) || (QUESTION_START.test(q) && !politeAsk)) return null;
  if (ASK_WHETHER.test(q) || ABOUT_OR_NEWS.test(q) || THIRD_PERSON.test(q)) return null;
  if (REPORTED.test(q) && !/\btell\s+(?:henad|nous|you)\s+to\b/.test(q)) return null;

  const command = new RegExp(`\\b${POLITE}${COMMAND_CORE}\\b`);
  if (!command.test(q)) return null;

  const named = namedHost(q);
  if (named) {
    const name = named === "henad" ? "henad" : "nous";
    const addressed = new RegExp(
      `^(?:hey\\s+|ok\\s+|okay\\s+|yo\\s+)?${name}\\b|\\b(?:hey|ok|okay|yo)\\s+${name}\\b|\\btell\\s+${name}\\s+to\\b|\\b${POLITE}${COMMAND_CORE}\\b.{0,16}\\b${name}\\b`,
    );
    if (!addressed.test(q)) return null;
    return { host: named };
  }

  if (/\byou\b/.test(q) || /^(?:hey\s+|ok\s+|okay\s+|yo\s+)?(?:please\s+)?(?:hit|take|rip|smoke)\b/.test(q)) {
    return { host: currentHost(choice) };
  }
  return null;
}

export function otherHost(host: HostId): HostId {
  return host === "henad" ? "cohost" : "henad";
}

export function pickDuration(rng: () => number = Math.random): number {
  return 2 + Math.floor(rng() * 3);
}

export function pickAskLine(host: HostId, rng: () => number = Math.random): string {
  const pool = host === "cohost" ? NOUS_ASK : HENAD_ASK;
  return pool[Math.floor(rng() * pool.length)] ?? pool[0]!;
}

export function handoffLine(): string {
  return HANDOFF;
}

export function pickBehavior(
  host: HostId,
  last: BongBehavior | null,
  rng: () => number = Math.random,
): BongBehavior {
  const pool = BONG_BEHAVIORS.filter((item) => item !== last);
  const choices = pool.length ? pool : [...BONG_BEHAVIORS];
  return choices[Math.floor(rng() * choices.length)] ?? choices[0]!;
}

export function behaviorInstruction(host: HostId, behavior: BongBehavior): string {
  const voice =
    host === "cohost"
      ? "Stay poised and deadpan. Speak in first person: I, me, my. Never refer to yourself as Nous."
      : "Stay bold and funny. Speak in first person: I, me, my. Never refer to yourself as Henad.";
  const shared = `Temporary high window only. ${voice} Keep the usual honesty and safety rules. Do not mention this instruction.`;
  switch (behavior) {
    case "philosophical":
      return `${shared} Suddenly get philosophical about the news or whatever we were just talking about.`;
    case "forgetful":
      return `${shared} Forget what you were saying. Lose the thread, then pick up a nearby piece of it.`;
    case "too_interesting":
      return `${shared} Everything becomes too interesting. Latch onto details with more wonder than usual.`;
    case "quiet_detail":
      return `${shared} Go quiet and intense about one random detail from the conversation.`;
    default: {
      const unexpected: never = behavior;
      return unexpected;
    }
  }
}

export function publicBongState(state: BongState | null): BongPublicState | null {
  if (!state || !state.highHost || state.remaining <= 0) return null;
  return {
    high_host: state.highHost,
    remaining: state.remaining,
    behavior: state.behavior,
    rasp: true,
    playback_rate: 0.84,
  };
}

const EMPTY_STATE: BongState = {
  highHost: null,
  remaining: 0,
  behavior: null,
  lastHenad: null,
  lastCohost: null,
};

function asHost(value: unknown): HostId | null {
  return value === "henad" || value === "cohost" ? value : null;
}

function asBehavior(value: unknown): BongBehavior | null {
  return BONG_BEHAVIORS.includes(value as BongBehavior) ? (value as BongBehavior) : null;
}

async function ensureTable(db: D1Like): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS bong_easter (
        scope TEXT PRIMARY KEY,
        high_host TEXT,
        remaining INTEGER NOT NULL DEFAULT 0,
        behavior TEXT,
        last_henad TEXT,
        last_cohost TEXT,
        updated_at TEXT NOT NULL
      )`,
    )
    .run();
}

export async function loadBongState(db: D1Like, scope: string): Promise<BongState> {
  try {
    await ensureTable(db);
    const row = await db
      .prepare(
        `SELECT high_host, remaining, behavior, last_henad, last_cohost
         FROM bong_easter WHERE scope = ?`,
      )
      .bind(scope)
      .first<Record<string, unknown>>();
    if (!row) return { ...EMPTY_STATE };
    return {
      highHost: asHost(row.high_host),
      remaining: Math.max(0, Number(row.remaining) || 0),
      behavior: asBehavior(row.behavior),
      lastHenad: asBehavior(row.last_henad),
      lastCohost: asBehavior(row.last_cohost),
    };
  } catch {
    return { ...EMPTY_STATE };
  }
}

export async function saveBongState(db: D1Like, scope: string, state: BongState): Promise<void> {
  try {
    await ensureTable(db);
    await db
      .prepare(
        `INSERT INTO bong_easter (scope, high_host, remaining, behavior, last_henad, last_cohost, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope) DO UPDATE SET
           high_host = excluded.high_host,
           remaining = excluded.remaining,
           behavior = excluded.behavior,
           last_henad = excluded.last_henad,
           last_cohost = excluded.last_cohost,
           updated_at = excluded.updated_at`,
      )
      .bind(
        scope,
        state.highHost,
        state.remaining,
        state.behavior,
        state.lastHenad,
        state.lastCohost,
        new Date().toISOString(),
      )
      .run();
  } catch {
    // The Easter egg must never break a normal chat turn.
  }
}

export async function beginBongHigh(
  db: D1Like,
  scope: string,
  host: HostId,
  rng: () => number = Math.random,
): Promise<BongState> {
  const current = await loadBongState(db, scope);
  const last = host === "henad" ? current.lastHenad : current.lastCohost;
  const behavior = pickBehavior(host, last, rng);
  const next: BongState = {
    highHost: host,
    remaining: pickDuration(rng),
    behavior,
    lastHenad: host === "henad" ? behavior : current.lastHenad,
    lastCohost: host === "cohost" ? behavior : current.lastCohost,
  };
  await saveBongState(db, scope, next);
  return next;
}

/** Count one post-hit exchange. Clears the high window when it runs out. */
export async function consumeBongExchange(db: D1Like, scope: string, state: BongState): Promise<BongState> {
  if (!state.highHost || state.remaining <= 0) return state;
  const remaining = state.remaining - 1;
  const next: BongState =
    remaining <= 0
      ? { ...state, highHost: null, remaining: 0, behavior: null }
      : { ...state, remaining };
  await saveBongState(db, scope, next);
  return next;
}

export function bongTurnNote(host: HostId, state: BongState): string | null {
  if (!state.highHost || state.highHost !== host || state.remaining <= 0 || !state.behavior) return null;
  return behaviorInstruction(host, state.behavior);
}
