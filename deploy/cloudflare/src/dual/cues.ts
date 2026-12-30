/**
 * Conversation cues for Dual Thinking playback: the occasional interruption,
 * overlap, listener sound or shared laugh, planned deterministically from
 * the finished messages (seeded by the conversation id, so a replay plans
 * the same way). Cues are tied to the content: an interruption or a
 * skeptical listener sound only ever follows a real challenge or rebuttal,
 * never a random turn, and Nous is never made to oppose Henad by default —
 * her cues follow her own stance in the text, like his follow his.
 *
 * The page (frontend/conversation.js) mirrors these kinds and volumes.
 * No model or provider names appear in any cue.
 */

export type CueKind =
  | "breath" | "sigh" | "uh" | "um" | "hmm" | "mmhm" | "right" | "yeah"
  | "oh" | "huh" | "ahh" | "whoa" | "chuckle" | "laugh" | "scoff" | "tsk"
  | "thinking" | "well" | "gasp"
  | "mm" | "nah" | "ugh" | "exhale" | "comeon" | "eh" | "waitwhat" | "nonono" | "okaay";

export type MessageCue = {
  /** A sound the *other* host makes while this message is spoken. */
  backchannel?: { by: "henad" | "cohost"; kind: CueKind; variant: number; atRatio: number; skeptical?: boolean };
  /** This message cuts the previous one off as it starts. */
  interruptsPrev?: { atWordRatio: number };
  /** This message starts this many seconds before the previous one ends. */
  overlapSec?: number;
  /** Both hosts laugh together as this message lands. */
  laughWith?: { kind: "laugh" | "chuckle"; variant: number; atRatio: number };
};

const SKEPTICAL: CueKind[] = ["mm", "nah", "ugh", "exhale", "comeon", "eh", "waitwhat", "nonono", "okaay", "scoff"];
const LISTENER: CueKind[] = ["mmhm", "hmm", "right", "oh", "ahh", "gasp", "laugh"];

function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seeded(seed: string): () => number {
  let state = hashSeed(seed) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const DISAGREE_OPENER = /^\s*(but|hold on|wait|no[,.\s]|actually|hang on)\b/i;
const AMUSING = /\b(haha|ha ha|funny|hilarious|laugh)\b/i;

type CueMessage = {
  message_id: string;
  speaker: "henad" | "cohost";
  type: string;
  text: string;
};

/**
 * Plan cues for one exchange. First takes and final positions are never
 * interrupted; interruptions need a challenge/rebuttal that opens by
 * disagreeing; skeptical sounds come from the host whose coming turn
 * disagrees; at most one interruption and one shared laugh per exchange.
 * An interruption cuts the previous line mid-sentence.
 */
export function planDualCues(messages: CueMessage[], conversationId: string): Map<string, MessageCue> {
  const cues = new Map<string, MessageCue>();
  const random = seeded(conversationId || messages.map((m) => m.message_id).join("|"));
  const usedKinds = new Map<CueKind, number>();
  let interruptUsed = false;
  let laughUsed = false;

  const variantFor = (kind: CueKind): number => {
    const used = usedKinds.get(kind) || 0;
    usedKinds.set(kind, used + 1);
    return used % 3;
  };

  messages.forEach((message, index) => {
    if (index === 0) return;
    const prev = messages[index - 1]!;
    if (prev.speaker === message.speaker) return;
    if (message.type === "FINAL_POSITION" || prev.type === "FINAL_POSITION") return;
    const cue: MessageCue = {};
    const disagrees =
      message.type === "CHALLENGE" || message.type === "REBUTTAL"
        ? DISAGREE_OPENER.test(message.text) || Boolean((message as { disagree?: boolean }).disagree)
        : false;
    const words = prev.text.trim().split(/\s+/).filter(Boolean).length;

    // A real disagreement cuts the previous line off. Other handoffs
    // overlap lightly so the next host can jump in over the tail.
    if (disagrees && words >= 8 && !interruptUsed) {
      cue.interruptsPrev = { atWordRatio: 0.5 + random() * 0.2 };
      interruptUsed = true;
    } else {
      cue.overlapSec = 0.28 + random() * 0.18;
    }

    // The listener reacts while the other host talks: mm-hm, a laugh, a gasp.
    if (words >= 4) {
      const kind = LISTENER[Math.floor(random() * LISTENER.length)]!;
      const prevCue = cues.get(prev.message_id) || {};
      prevCue.backchannel = { by: message.speaker, kind, variant: variantFor(kind), atRatio: 0.35 + random() * 0.4 };
      cues.set(prev.message_id, prevCue);
    }

    if (!laughUsed && AMUSING.test(message.text) && random() < 0.5) {
      cue.laughWith = { kind: random() < 0.5 ? "laugh" : "chuckle", variant: variantFor("laugh"), atRatio: 0.85 };
      laughUsed = true;
    }
    if (cue.interruptsPrev || cue.overlapSec || cue.laughWith) cues.set(message.message_id, cue);
  });
  return cues;
}
