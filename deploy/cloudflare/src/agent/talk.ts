/**
 * Spoken Talk-mode helpers: short turns, sentence boundaries, and a hard
 * word cap so a host never monologues while the other person is waiting.
 */

/** Hard ceiling for one spoken Talk turn. */
export const TALK_MAX_WORDS = 60;
/** Token ceiling that keeps a Talk reply inside about 40–60 words. */
export const TALK_MAX_TOKENS = 96;

const SENTENCE_END = /(?<=[.!?]["'”’)\]]*)\s+(?=[A-Z0-9"'“‘(\[*_])/u;

export function talkWordCount(text: string): number {
  return String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

/** Strip lists, markdown, links, and source names so the voice never reads them. */
export function speakableTalkText(text: string): string {
  let value = String(text || "");
  value = value.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1");
  value = value.replace(/https?:\/\/\S+/g, "");
  value = value.replace(/[*_`#]+/g, "");
  value = value.replace(/^\s*(?:[-*]|\d+[.)])\s+/gm, "");
  value = value.replace(/\(\s*(?:Wikipedia|Wiki|Source|Sources)\s*\)/gi, "");
  value = value.replace(/\bAccording to (?:Wikipedia|the search results|sources?),?\s*/gi, "");
  value = value.replace(/\b(?:Wikipedia|search results) (?:says?|say|don't|do not|doesn't|does not)[^.?!]*[.?!]?/gi, "");
  return value.replace(/\s+/g, " ").replace(/\s+([.!?])/g, "$1").trim();
}

export function splitTalkSentences(text: string): string[] {
  const flat = speakableTalkText(text);
  if (!flat) return [];
  return flat
    .split(SENTENCE_END)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Pull complete sentences out of a growing buffer. The unfinished tail stays
 * in `rest` until a later chunk finishes it.
 */
export function takeCompleteTalkSentences(buffer: string): { sentences: string[]; rest: string } {
  const text = String(buffer || "");
  const sentences: string[] = [];
  const re = /[.!?]["'”’)\]]*(?:\s+|$)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const end = match.index + match[0].length;
    const piece = text.slice(last, end).trim();
    if (piece) sentences.push(piece);
    last = end;
  }
  return { sentences, rest: text.slice(last) };
}

/**
 * Keep one or two spoken sentences and never more than `maxWords`.
 * Cuts on a sentence boundary when it can; a single long sentence is
 * clipped at the word cap so Talk never runs long.
 */
export function trimTalkTurn(text: string, maxWords = TALK_MAX_WORDS): string {
  const clean = speakableTalkText(text);
  if (!clean) return clean;
  const sentences = splitTalkSentences(clean);
  const kept: string[] = [];
  let words = 0;
  for (const sentence of sentences) {
    const count = talkWordCount(sentence);
    if (!kept.length && count > maxWords) {
      return sentence.split(/\s+/).slice(0, maxWords).join(" ");
    }
    if (kept.length && (kept.length >= 2 || words + count > maxWords)) break;
    kept.push(sentence);
    words += count;
  }
  if (kept.length) return kept.join(" ");
  return clean.split(/\s+/).slice(0, maxWords).join(" ");
}

/** Tool-picking replies must never be spoken. */
export function looksLikeToolJson(text: string): boolean {
  const value = String(text || "").trim();
  if (!value) return false;
  return value.startsWith("{") || value.startsWith("[") || /^\s*\{\s*"tool"/i.test(value);
}

export type TalkStreamState = {
  emitted: number;
  words: number;
  hold: string;
};

export function createTalkStreamState(): TalkStreamState {
  return { emitted: 0, words: 0, hold: "" };
}

/**
 * Feed newly generated text and emit each newly completed sentence that
 * still fits the Talk word cap.
 */
export async function emitTalkSentences(
  state: TalkStreamState,
  fullText: string,
  emit: (sentence: string) => void | Promise<void>,
): Promise<void> {
  if (looksLikeToolJson(fullText)) return;
  const spoken = speakableTalkText(fullText);
  const { sentences } = takeCompleteTalkSentences(spoken);
  for (let index = state.emitted; index < sentences.length; index += 1) {
    if (state.emitted >= 2 || state.words >= TALK_MAX_WORDS) break;
    const sentence = trimTalkTurn(sentences[index]!, TALK_MAX_WORDS - state.words);
    if (!sentence) break;
    const count = talkWordCount(sentence);
    if (state.words && state.words + count > TALK_MAX_WORDS) break;
    state.emitted += 1;
    state.words += count;
    await emit(sentence);
  }
}
