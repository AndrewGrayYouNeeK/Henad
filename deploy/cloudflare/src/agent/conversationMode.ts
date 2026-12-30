/**
 * Default conversational Both mode: the first host answers short, then the
 * hosts debate back and forth on the same question. Each later turn adds a
 * new point, pushes back, or reacts. They stop early on genuine agreement
 * or when a host has nothing new ([SKIP]). A hard cap ends the exchange.
 */

import { CONVERSATION_TURN_NOTE } from "./paceRouter";
import type { HostId } from "./hosts";

/** Hard cap of host turns per user question, including the first answer. */
export const MAX_DEBATE_TURNS = 8;
/** Ceiling only; the short-answer prompt is what keeps turns brief. */
export const CONVERSATION_MAX_TOKENS = 320;

export type ConversationParse = { skip: boolean; agree: boolean; text: string };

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
  const character =
    host === "cohost"
      ? "Stay poised and deadpan."
      : "Stay bold and funny.";
  return (
    `You are ${you}. Speak in first person: I, me, my. Address ${other} as you or ${other}. Never talk about yourself as ${you}. The conversation so far:\n"""${said}"""\n` +
    `This is a live debate. Disagree and argue your side in character. ${character} ` +
    "React to what was just said: add one new point, push back, or give a clear reaction. " +
    "Never repeat what was already said. One or two short sentences. " +
    "If you genuinely agree, reply with [AGREE] then one short sentence. " +
    "If you have nothing new, reply with exactly: [SKIP] nothing to add\n" +
    CONVERSATION_TURN_NOTE
  );
}

const AGREEMENT_ONLY =
  /^(?:i agree(?: with (?:you|that|henad|nous))?|agreed|you(?:'re| are) right|fair enough|that(?:'s| is) fair|i(?:'ll| will) give you that|you got me|okay,? you(?:'re| are) right|yeah,? you(?:'re| are) right)(?:[.!])?$/i;

/** Cheap local check: a short, unqualified agreement with no new point. */
export function looksLikeAgreement(text: string): boolean {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value || value.length > 80) return false;
  if (/\b(but|however|although|except|unless)\b/i.test(value)) return false;
  return AGREEMENT_ONLY.test(value);
}

export function parseConversationReply(text: string): ConversationParse {
  const raw = String(text || "").trim();
  if (!raw || /^\s*\[SKIP\]/i.test(raw) || /^nothing to add\.?$/i.test(raw)) {
    return { skip: true, agree: false, text: "" };
  }
  const agreeTag = /^\s*\[(?:AGREE|DONE)\]\s*[:\-–—]?\s*/i;
  if (agreeTag.test(raw)) {
    const spoken = raw.replace(agreeTag, "").trim();
    if (!spoken) return { skip: true, agree: true, text: "" };
    return { skip: false, agree: true, text: spoken };
  }
  const cleaned = raw.replace(/^\s*\[SKIP\]\s*/i, "").trim();
  return { skip: false, agree: looksLikeAgreement(cleaned), text: cleaned };
}

/** Alternate hosts, first host first, up to MAX_DEBATE_TURNS. */
export function conversationHosts(first: HostId = "henad", maxTurns = MAX_DEBATE_TURNS): HostId[] {
  const cap = Math.max(1, Math.min(MAX_DEBATE_TURNS, Math.floor(Number(maxTurns) || MAX_DEBATE_TURNS)));
  const other: HostId = first === "cohost" ? "henad" : "cohost";
  return Array.from({ length: cap }, (_, index) => (index % 2 === 0 ? first : other));
}

export function debateAborted(signal?: AbortSignal | null): boolean {
  return Boolean(signal?.aborted);
}
