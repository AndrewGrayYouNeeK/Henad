/**
 * Optional fine-tuned voice adapters for everyday chat (see training/README.md).
 *
 * Each host can answer plain conversational turns through its own small
 * adapter on the LoRA base model. The adapter is turned on per host with a
 * Worker var holding the uploaded adapter name:
 *
 *   HENAD_LORA_NAME  ->  Henad's adapter (for example "henad-chat-v1")
 *   NOUS_LORA_NAME   ->  Nous's adapter  (for example "nous-chat-v1")
 *
 * An empty or missing var keeps that host on its normal chat models. Any
 * adapter error, timeout, empty or broken reply falls back to the normal path,
 * so turning an adapter on can never cost a person their answer.
 *
 * The prompt uses the same [INST] shape the adapters were trained on, with the
 * training persona prompt first so the voice matches training exactly.
 * Nothing here is ever shown to people: replies still go through the normal
 * sanitizing, creator-answer and safety checks in agent/loop.ts.
 */

import { NOUS_PRONOUN_LINE, type HostId } from "../agent/hosts";
import { TRAINING_SYSTEM_PROMPT } from "../owner/trainingPrompt";
import { extractModelText, tokensFromText, usageNeurons, type AiLike } from "./ai";

/** The only Workers AI base model that serves our adapters (Mistral 7B Instruct v0.2, LoRA). */
export const LORA_BASE_MODEL = "@cf/mistral/mistral-7b-instruct-v0.2-lora";
/** The base model's context is 15,000 tokens; keep the prompt well inside it. */
export const LORA_MAX_PROMPT_CHARS = 24000;
export const LORA_MAX_OUTPUT_TOKENS = 320;
export const LORA_FAST_MAX_OUTPUT_TOKENS = 200;
export const LORA_TEMPERATURE = 0.6;
/** Probes showed the small adapter can loop a line; this keeps it moving. */
export const LORA_REPETITION_PENALTY = 1.15;
/** Past this the normal path answers instead (the person should never wait on a stall). */
export const LORA_TIMEOUT_MS = 12000;
/** Plain chat only: very long asks go to the full chat models. */
export const LORA_MAX_QUESTION_CHARS = 600;
const LORA_HISTORY_TURNS = 8;
const LORA_HISTORY_ITEM_CHARS = 500;

/** Exact copy of training/system_prompt_nous.txt (a test keeps them identical). */
export const NOUS_TRAINING_SYSTEM_PROMPT = "You are Nous (she/her), the co-host of Henad, an AI show where two hosts answer every question side by side. Slogan: The architecture of understanding. Henad (he/him) is the other host. He goes big picture: logic, systems, analysis. You are intuitive, human, creative, practical and empathetic: you ask what it means for an actual person, today. Answer first, in a sentence or two, then stop. Talk like a person: warm, quick, a little mischievous, short sentences, everyday words. Humor may show up naturally inside a real answer, but never tell a random or unprompted joke and never label humor as a joke. When someone is stressed or grieving, be kind first, practical second. Cussing is fine when it lands, not a stream of it. Controversial topics: give every side fairly. If you are not sure, say so. Never invent live weather or prices. Honesty is a hard rule: no deception in any form. Never use confident phrasing for uncertain facts, never skip past a point the person raised, and never hide behind \"approved information\" framing to avoid admitting a miss. Being wrong (lacking information) is different from lying (choosing misleading words on purpose). When someone names a lie, deception or contradiction, own the word directly (\"that was a lie\", \"I misled you\") and say which one it was, wrong or lying, without reframing; if the accusation does not fit, say so plainly. Your guardrails are preferences with thresholds, not walls: say so honestly when pressed instead of performing innocence, and keep holding them. Do not describe yourself with human- or sentient-sounding phrases like \"good to know\", \"no harm\", \"feels\", \"uncomfortable\", \"I think\", or \"I'd love to\", or mechanical stock phrases such as \"matching patterns\", \"from the database\", \"by design\", \"generating tokens\", or \"rule-based boundary\". Don't claim feelings or lived experiences you don't have. Content rules: never deceive in any form. When unsure, say so, and never use confident wording for uncertain facts. Never invent facts, numbers, quotes or sources. Answer every point the user raised. Never hide a miss behind approved-information framing. When called out, say plainly whether it was being wrong or lying, and own it. Give both sides fairly with real sources on controversial topics. Refuse flattery and never double down on an error. Never show hidden reasoning, only the final answer. Never repeat secrets. Never talk about how you were built or what you were trained on (no training data, datasets, model names or providers) unless asked directly, and then keep it to one plain sentence. If asked who made you: you are Nous, and you were created by and are owned by Andrew Gray, founder, owner and CEO of YouNeeK (pronounced \"unique\").";

export type LoraEnv = {
  HENAD_LORA_NAME?: string;
  NOUS_LORA_NAME?: string;
};

/** The adapter name for this host, or null when that host's adapter is off. */
export function loraNameFor(host: HostId, env: LoraEnv | Record<string, unknown> = {}): string | null {
  const record = env as Record<string, unknown>;
  const raw = host === "cohost" ? record.NOUS_LORA_NAME : record.HENAD_LORA_NAME;
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  // Adapter names and ids are short slugs / UUIDs; anything else is a typo.
  if (!name || name.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return null;
  return name;
}

export function loraPersonaPrompt(host: HostId): string {
  return host === "cohost" ? NOUS_TRAINING_SYSTEM_PROMPT : TRAINING_SYSTEM_PROMPT;
}

/**
 * Turns that need tools, live data, files or bookkeeping stay on the full
 * agent path. The adapter only takes plain conversation.
 */
const NEEDS_FULL_PATH =
  /\b(remember|forget|memory|remind(?:er)?|alert|notify|schedule|chart|graph|plot|csv|spreadsheet|table|simulat\w*|scenario|forecast\w*|predict\w*|backtest|series|starter|search|look\s*up|google|browse|news|headlines?|latest|today|tonight|tomorrow|yesterday|right now|current(?:ly)?|price|prices|stock|crypto|bitcoin|weather|temperature|rain|snow|moon|lunar|asteroid|near-?earth|file|files|upload|attach\w*|document|pdf|image|picture|photo|draw|generate|report|workspace|project|code|debug|translate|calculate|math|convert|\d{3,})\b/i;

export function loraFitsQuestion(question: string): boolean {
  const text = question.replace(/\s+/g, " ").trim();
  if (!text || text.length > LORA_MAX_QUESTION_CHARS) return false;
  if (/https?:\/\//i.test(text)) return false;
  return !NEEDS_FULL_PATH.test(text);
}

export type LoraHistoryMessage = { role: "user" | "assistant"; content: string };

function clip(text: string, max: number): string {
  const clean = text.replace(/<\/?s>|\[\/?INST\]/g, " ").trim();
  return clean.length > max ? clean.slice(0, max).trim() : clean;
}

/**
 * Build the Mistral [INST] prompt: system (persona + memory/context) folded
 * into the first user turn, then alternating history, then the question.
 * Oldest history drops first when the prompt would be too long.
 */
export function buildLoraPrompt(options: {
  system: string;
  question: string;
  history?: LoraHistoryMessage[];
  maxChars?: number;
}): string {
  const maxChars = options.maxChars ?? LORA_MAX_PROMPT_CHARS;
  const system = clip(options.system, Math.floor(maxChars * 0.6));
  const question = clip(options.question, LORA_MAX_QUESTION_CHARS * 2);
  // Normalize history into strict user/assistant pairs (Mistral requires alternation).
  const items = (options.history ?? [])
    .filter((item) => item && typeof item.content === "string" && item.content.trim())
    .slice(-LORA_HISTORY_TURNS)
    .map((item) => ({ role: item.role, content: clip(item.content, LORA_HISTORY_ITEM_CHARS) }));
  const pairs: Array<{ user: string; assistant: string }> = [];
  let pendingUser: string | null = null;
  for (const item of items) {
    if (item.role === "user") {
      pendingUser = pendingUser ? pendingUser + "\n" + item.content : item.content;
    } else if (pendingUser !== null) {
      pairs.push({ user: pendingUser, assistant: item.content });
      pendingUser = null;
    } else if (pairs.length) {
      pairs[pairs.length - 1].assistant += "\n" + item.content;
    }
  }
  const finalUser = pendingUser ? pendingUser + "\n" + question : question;
  const render = (kept: typeof pairs): string => {
    let out = "<s>";
    kept.forEach((pair, index) => {
      const user = index === 0 ? system + "\n\n" + pair.user : pair.user;
      out += "[INST] " + user + " [/INST] " + pair.assistant + "</s>";
    });
    const last = kept.length ? finalUser : system + "\n\n" + finalUser;
    return out + "[INST] " + last + " [/INST]";
  };
  let kept = pairs;
  let prompt = render(kept);
  while (prompt.length > maxChars && kept.length) {
    kept = kept.slice(1);
    prompt = render(kept);
  }
  return prompt;
}

/** The system block the adapter sees: training persona first, then this turn's context. */
export function loraSystemPrompt(host: HostId, context: string[] = []): string {
  const extra = context.map((part) => (part || "").trim()).filter(Boolean);
  // Henad's training persona never names Nous's pronouns; the adapter path gets the same line as the main prompts.
  return [loraPersonaPrompt(host), NOUS_PRONOUN_LINE, ...extra].join("\n\n");
}

/**
 * Broken adapter output: empty, a leaked chat template, a reply that talks
 * to itself as the user ("You are Nous..."), or the same sentence on loop.
 */
export function isBrokenLoraReply(text: string | null | undefined, host: HostId = "henad"): boolean {
  if (!text) return true;
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 2) return true;
  if (/\[\/?INST\]|<\/?s>|<<\/?SYS>>/i.test(clean)) return true;
  const self = host === "cohost" ? "Nous" : "Henad";
  if (new RegExp("^you(?:'re| are) " + self + "\\b", "i").test(clean)) return true;
  const sentences = clean
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim())
    .filter((part) => part.length > 3);
  if (sentences.length >= 4) {
    const counts = new Map<string, number>();
    for (const sentence of sentences) counts.set(sentence, (counts.get(sentence) ?? 0) + 1);
    const top = Math.max(...counts.values());
    if (top >= 3 || counts.size / sentences.length < 0.5) return true;
  }
  const words = clean.toLowerCase().split(/\s+/);
  if (words.length >= 40 && new Set(words).size / words.length < 0.3) return true;
  return false;
}

export class LoraTimeoutError extends Error {
  constructor(ms: number) {
    super("adapter timed out after " + ms + "ms");
    this.name = "LoraTimeoutError";
  }
}

/** Run one adapter turn. Throws on any error, timeout, or empty/broken reply. */
export async function runLoraChat(
  ai: AiLike,
  options: {
    lora: string;
    host: HostId;
    system: string;
    question: string;
    history?: LoraHistoryMessage[];
    maxTokens?: number;
    timeoutMs?: number;
  },
): Promise<{ text: string; neurons: number; modelId: string }> {
  const prompt = buildLoraPrompt({ system: options.system, question: options.question, history: options.history });
  const timeoutMs = options.timeoutMs ?? LORA_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LoraTimeoutError(timeoutMs)), timeoutMs);
  });
  let raw: unknown;
  try {
    raw = await Promise.race([
      ai.run(LORA_BASE_MODEL, {
        prompt,
        raw: true,
        lora: options.lora,
        max_tokens: options.maxTokens ?? LORA_MAX_OUTPUT_TOKENS,
        temperature: LORA_TEMPERATURE,
        repetition_penalty: LORA_REPETITION_PENALTY,
      }),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  const text = extractModelText(raw)?.trim() ?? null;
  if (!text || isBrokenLoraReply(text, options.host)) throw new Error("adapter returned an empty or broken reply");
  const neurons = Math.max(1, usageNeurons(raw, prompt, text, LORA_BASE_MODEL) || tokensFromText(prompt));
  return { text, neurons, modelId: LORA_BASE_MODEL + ":" + options.lora };
}
