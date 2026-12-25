/**
 * Dual Thinking communication protocol: typed messages shared by both hosts.
 * Every message carries the conversation id and round number. `meta` (which
 * model actually answered, backups, tokens) is recorded for the owner only and
 * is stripped before anything reaches a regular user.
 */

import { stripSpeakerLabel, type HostId } from "../agent/hosts";
import type { MessageCue } from "./cues";

export type DualMode = "collaborative" | "debate" | "synthesis";

export type DualType =
  | "INITIAL_ANALYSIS"
  | "CHALLENGE"
  | "REBUTTAL"
  | "REVISION"
  | "FINAL_POSITION";

export type Stance = "holding" | "revised" | "conceded";
export type Confidence = "low" | "medium" | "high";
export type Target = { quote: string; why: string };

export type DualMeta = {
  model_id: string;
  primary_model: string;
  fallback_used: boolean;
  fallback_reason?: string;
  tokens_in: number;
  tokens_out: number;
  neurons: number;
  latency_ms: number;
};

export type DualMessage = {
  conversation_id: string;
  message_id: string;
  round: number;
  seq: number;
  speaker: HostId;
  type: DualType;
  reply_to?: string;
  text: string;
  stance?: Stance;
  severity?: "major" | "minor";
  targets?: Target[];
  confidence?: Confidence;
  would_change_mind?: string;
  /** Occasional human-conversation cue for playback (interrupt/overlap/listener sound). */
  cue?: MessageCue;
  immutable: boolean;
  created_at: string;
  meta: DualMeta;
};

export type PublicDualMessage = Omit<DualMessage, "meta"> & {
  meta?: DualMeta;
  /** The host's backup engine wrote this turn (the engine is never named). */
  backup?: boolean;
};

/**
 * What each host sees, by mode (see also `dual/independent.ts` and the
 * "What each host sees" section in `deploy/cloudflare/README.md`):
 * - Independent (`dualModeFrom` returns null): each host sees only the
 *   user's message, the pre-turn history snapshot, and its own persona.
 *   Neither sees anything the other produced this turn.
 * - Debate / Collaborative / Synthesis: the first takes follow the same
 *   blind rule, in parallel. Only after both first takes are locked do
 *   Debate/Collaborative rounds show each host the other's take, and a
 *   synthesis may read both answers once both are final.
 * Prior-turn answers from both hosts inside the pre-turn history are
 * visible to both hosts in every mode: the user already saw them.
 *
 * "collaborative" / "debate" / "synthesis" select Dual Thinking; anything
 * else (including "independent") is Independent mode, never a relay.
 */
export function dualModeFrom(raw: unknown): DualMode | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  if (value === "collaborative" || value === "collab") return "collaborative";
  if (value === "debate") return "debate";
  if (value === "synthesis" || value === "synth") return "synthesis";
  return null;
}

export type Tail = {
  stance?: Stance;
  severity?: "major" | "minor";
  targets?: Target[];
  confidence?: Confidence;
  final?: string;
  change_mind?: string;
};

function oneOf<T extends string>(value: unknown, options: readonly T[]): T | undefined {
  return typeof value === "string" && (options as readonly string[]).includes(value.trim().toLowerCase())
    ? (value.trim().toLowerCase() as T)
    : undefined;
}

function cleanLine(value: unknown, max = 300): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : undefined;
}

/**
 * Split a host's round reply into the prose users see and the JSON tail
 * ("@@{...}") the server reads. A missing or broken tail gives safe defaults.
 */
export function parseTail(raw: string): { prose: string; tail: Tail } {
  const text = String(raw || "");
  let at = text.lastIndexOf("@@");
  let jsonText = "";
  if (at >= 0) {
    jsonText = text.slice(at + 2).trim();
  } else {
    // Some models drop the marker and just end with a JSON object.
    const match = text.match(/\{[^{}]*"(?:stance|targets|final|severity|confidence)"[\s\S]*\}\s*$/);
    if (match && match.index !== undefined) {
      at = match.index;
      jsonText = match[0];
    }
  }
  let prose = at >= 0 ? text.slice(0, at) : text;
  prose = stripSpeakerLabel(prose.replace(/```(?:json)?\s*$/i, "").trim(), undefined)
    .replace(/^\s*(?:INITIAL_ANALYSIS|CHALLENGE|REBUTTAL|REVISION|FINAL_POSITION)\s*[:\-–—]\s*/i, "")
    .trim();
  const tail: Tail = {};
  if (jsonText) {
    const start = jsonText.indexOf("{");
    const end = jsonText.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        const data = JSON.parse(jsonText.slice(start, end + 1)) as Record<string, unknown>;
        tail.stance = oneOf(data.stance, ["holding", "revised", "conceded"] as const);
        tail.severity = oneOf(data.severity, ["major", "minor"] as const);
        tail.confidence = oneOf(data.confidence, ["low", "medium", "high"] as const);
        tail.final = cleanLine(data.final, 400);
        tail.change_mind = cleanLine(data.change_mind ?? data.would_change_mind, 240);
        if (Array.isArray(data.targets)) {
          tail.targets = data.targets
            .map((item) => {
              if (!item || typeof item !== "object") return null;
              const quote = cleanLine((item as Record<string, unknown>).quote, 200);
              const why = cleanLine((item as Record<string, unknown>).why, 240);
              return quote && why ? { quote, why } : null;
            })
            .filter((item): item is Target => Boolean(item))
            .slice(0, 2);
        }
      } catch {
        // Defaults below.
      }
    }
  }
  return { prose, tail };
}

const MODEL_WORDS =
  /\b(?:qwen[\w.\-]*|glm[\-\s]?\d[\w.\-]*|gemma[\w.\-]*|gpt[\-\s]?oss[\w.\-]*|llama[\w.\-]*|deepseek[\w.\-]*|zhipu|z\.ai|bge-[\w.\-]*|workers ai)\b/gi;

/**
 * Users never see model or provider names. Drop any the model wrote, unless
 * the person asked about that name themselves.
 */
export function scrubModelNames(text: string, question = ""): string {
  const asked = String(question || "").toLowerCase();
  return String(text || "")
    .replace(MODEL_WORDS, (word) => (asked.includes(word.toLowerCase()) ? word : "the model"))
    .replace(/\bthe model(?:\s+the model)+/gi, "the model");
}

/** What a regular user receives: no meta. The owner also gets model metadata. */
export function publicMessage(message: DualMessage, owner: boolean): PublicDualMessage {
  const backup = Boolean(message.meta?.fallback_used);
  if (owner) return backup ? { ...message, backup } : message;
  const { meta: _meta, ...rest } = message;
  return backup ? { ...rest, backup } : rest;
}
