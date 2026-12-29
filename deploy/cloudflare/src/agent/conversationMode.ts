/**
 * Default conversational Both mode: the first host answers short, then the
 * hosts alternate 3–4 short turns on the same question. Each later turn
 * adds something new or reacts. A host stops the exchange with [SKIP].
 */

import { CONVERSATION_TURN_NOTE } from "./paceRouter";
import type { HostId } from "./hosts";

export const CONVERSATION_MAX_TURNS = 4;
/** Ceiling only; the short-answer prompt is what keeps turns brief. */
export const CONVERSATION_MAX_TOKENS = 320;

export function conversationOpenerBrief(): string {
  return (
    "You answer first, short and fast. One or two sentences, only what was asked. " +
    "Lead with the answer. No lists, no extras. " +
    CONVERSATION_TURN_NOTE
  );
}

export function conversationFollowBrief(host: HostId, prior: { host: HostId; text: string }[]): string {
  const said = prior
    .map((turn) => {
      const line = turn.text.replace(/\s+/g, " ").trim().slice(0, 400);
      if (turn.host === host) return `You said: ${line}`;
      return `${turn.host === "cohost" ? "Nous" : "Henad"} said: ${line}`;
    })
    .join("\n");
  const you = host === "cohost" ? "Nous" : "Henad";
  const other = host === "cohost" ? "Henad" : "Nous";
  return (
    `You are ${you}. Speak in first person: I, me, my. Address ${other} as you or ${other}. Never talk about yourself as ${you}. The conversation so far:\n"""${said}"""\n` +
    "React to what was just said and add one new point, a catch, or a clear reaction. " +
    "Never repeat what was already said. One or two short sentences. " +
    "If you have nothing new, reply with exactly: [SKIP] nothing to add\n" +
    CONVERSATION_TURN_NOTE
  );
}

export function parseConversationReply(text: string): { skip: boolean; text: string } {
  const raw = String(text || "").trim();
  if (!raw || /^\s*\[SKIP\]/i.test(raw) || /^nothing to add\.?$/i.test(raw)) {
    return { skip: true, text: "" };
  }
  return { skip: false, text: raw.replace(/^\s*\[SKIP\]\s*/i, "").trim() };
}

/** Alternate hosts, first host first, up to CONVERSATION_MAX_TURNS. */
export function conversationHosts(first: HostId = "henad"): HostId[] {
  const other: HostId = first === "cohost" ? "henad" : "cohost";
  return [first, other, first, other];
}
