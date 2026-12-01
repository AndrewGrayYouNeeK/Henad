/**
 * Clash divergence detector (TS port of henad-divergence/divergence.py).
 *
 * Two answers are embedded with Workers AI bge-base, and divergence is
 * 1 - cosine similarity (0 = pointing the same way). Dual Thinking uses the
 * score to decide whether a discussion round is worth paying for, and to
 * notice when positions stop moving. Thresholds are starting points: retune
 * them from the "which landed?" feedback log (dual_feedback).
 */

import type { AiLike } from "../live/ai";

export const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";
/** Divergence at or above this means the hosts genuinely disagree. */
export const DIVERGENCE_THRESHOLD = 0.35;
/** Below this the two answers say basically the same thing (Collaborative skips its round). */
export const SAME_THRESHOLD = 0.12;
/** A round that moves divergence less than this is "stable". */
export const STABLE_DELTA = 0.05;
/** bge-base input price in neurons per million tokens (about $0.067/M). */
export const EMBEDDING_NEURONS_PER_M = 6058;

export type DivergenceResult = {
  score: number;
  similarity: number;
  crossed: boolean;
  /** "embedding" when Workers AI answered, "words" for the word-overlap fallback. */
  method: "embedding" | "words";
  neurons: number;
};

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (!left.length || left.length !== right.length) return 0;
  let dot = 0;
  let a = 0;
  let b = 0;
  for (let i = 0; i < left.length; i += 1) {
    dot += left[i]! * right[i]!;
    a += left[i]! * left[i]!;
    b += right[i]! * right[i]!;
  }
  if (a === 0 || b === 0) return 0;
  return Math.max(-1, Math.min(1, dot / Math.sqrt(a * b)));
}

const STOP = new Set(
  "the a an and or but if then so of to in on at for with is are was were be been it this that you your i me my we our they them he she his her its as by from not no yes do does did can could would should will just than more most very".split(
    " ",
  ),
);

function contentWords(text: string): Set<string> {
  return new Set(
    String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9%$.\s]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length > 2 && !STOP.has(word)),
  );
}

/** Rough divergence from word overlap (Jaccard), used when embeddings fail. */
export function wordDivergence(left: string, right: string): number {
  const a = contentWords(left);
  const b = contentWords(right);
  if (!a.size && !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  const union = a.size + b.size - shared;
  return union ? 1 - shared / union : 0;
}

export function parseEmbeddings(raw: unknown, expected: number): number[][] | null {
  const data = raw && typeof raw === "object" ? (raw as { data?: unknown }).data : null;
  if (!Array.isArray(data) || data.length < expected) return null;
  const out: number[][] = [];
  for (const row of data.slice(0, expected)) {
    if (!Array.isArray(row) || !row.length || !row.every((value) => typeof value === "number")) return null;
    out.push(row as number[]);
  }
  return out;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Divergence between two answers. Never throws: falls back to word overlap. */
export async function measureDivergence(
  ai: AiLike | null | undefined,
  left: string,
  right: string,
  threshold = DIVERGENCE_THRESHOLD,
): Promise<DivergenceResult> {
  const a = String(left || "").slice(0, 2000);
  const b = String(right || "").slice(0, 2000);
  if (ai) {
    try {
      const raw = await ai.run(EMBEDDING_MODEL, { text: [a, b] });
      const vectors = parseEmbeddings(raw, 2);
      if (vectors) {
        const similarity = cosineSimilarity(vectors[0]!, vectors[1]!);
        const score = round3(Math.max(0, 1 - similarity));
        const tokens = Math.ceil((a.length + b.length) / 4);
        return {
          score,
          similarity: round3(similarity),
          crossed: score >= threshold,
          method: "embedding",
          neurons: Math.max(1, Math.ceil((tokens * EMBEDDING_NEURONS_PER_M) / 1_000_000)),
        };
      }
    } catch {
      // Fall through to the word-overlap estimate.
    }
  }
  // Word overlap runs higher than embedding divergence; scale it down so the
  // same thresholds stay roughly meaningful.
  const score = round3(wordDivergence(a, b) * 0.5);
  return { score, similarity: round3(1 - score), crossed: score >= threshold, method: "words", neurons: 0 };
}

function sentences(text: string): string[] {
  return String(text || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 12);
}

/** One sentence naming the likely point of conflict (cheap heuristic, no model call). */
export function conflictSummary(left: string, right: string): string {
  const a = sentences(left);
  const b = sentences(right);
  if (!a.length || !b.length) return "They answered from different angles.";
  let best: [string, string, number] = [a[0]!, b[0]!, -1];
  for (const x of a) {
    for (const y of b) {
      const d = wordDivergence(x, y);
      // Prefer pairs that share a topic word but still differ (a real clash, not two unrelated lines).
      const shares = [...contentWords(x)].some((word) => contentWords(y).has(word));
      const scoreValue = shares ? d : d * 0.5;
      if (scoreValue > best[2]) best = [x, y, scoreValue];
    }
  }
  const trim = (s: string) => (s.length > 140 ? `${s.slice(0, 137).trimEnd()}…` : s);
  return `Henad™ says "${trim(best[0])}" while Nous says "${trim(best[1])}"`;
}
