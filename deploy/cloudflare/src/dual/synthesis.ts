/**
 * Final Synthesis: one combined answer with agreements, disagreements,
 * evidence and confidence. Positions are anonymized as A/B in random order so
 * the synthesizer cannot favor "its own" host. Consensus is never forced.
 */

import { conflictSummary, DIVERGENCE_THRESHOLD, SAME_THRESHOLD } from "../clash/divergence";
import type { HostId } from "../agent/hosts";
import { scrubModelNames, type Confidence } from "./protocol";

export type Outcome = "agreement" | "partial" | "unresolved";

export type Synthesis = {
  outcome: Outcome;
  answer: string;
  agree: string[];
  disagree: Array<{ point: string; henad: string; nous: string; assumption_henad?: string; assumption_nous?: string }>;
  evidence: Array<{ claim: string; side: "henad" | "cohost" | "both"; support: "strong" | "some" | "weak" }>;
  confidence: Confidence;
  confidence_why: string;
  open_questions: string[];
  /** 0-100: how close the final positions are (embedding) blended with agree/disagree counts. */
  consensus: number;
  /** "model" when the synthesizer answered, "fallback" when it was built from the positions. */
  source: "model" | "fallback";
};

function str(value: unknown, max = 600): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function list(value: unknown, max = 4): unknown[] {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

export function consensusScore(dFinal: number, agree: number, disagree: number): number {
  // bge divergence between two answers to the same question rarely passes 0.5,
  // so 0.5 maps to "no embedding agreement".
  const closeness = 1 - Math.min(1, Math.max(0, dFinal) / 0.5);
  const counts = agree + disagree > 0 ? agree / (agree + disagree) : closeness;
  return Math.max(0, Math.min(100, Math.round(60 * closeness + 40 * counts)));
}

function outcomeFor(dFinal: number): Outcome {
  if (dFinal < SAME_THRESHOLD) return "agreement";
  if (dFinal < DIVERGENCE_THRESHOLD) return "partial";
  return "unresolved";
}

/** Turn `\\$` style escapes JSON doesn't allow into the plain character. */
function fixEscapes(text: string): string {
  return text.replace(/\\(?!["\\/bfnrtu])/g, "");
}

/** Close a JSON object that was cut off mid-way (token cap). Best effort. */
export function closeTruncatedJson(text: string): string {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let lastSafe = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch === "{" ? "}" : "]");
    else if (ch === "}" || ch === "]") {
      stack.pop();
      lastSafe = i;
    } else if (ch === ",") lastSafe = i - 1;
  }
  if (!stack.length && !inString) return text;
  // Cut back to the last complete value, then close what is still open.
  let head = lastSafe >= 0 ? text.slice(0, lastSafe + 1) : text;
  head = head.replace(/[,:\s]+$/, "");
  const reopen: string[] = [];
  inString = false;
  escaped = false;
  for (const ch of head) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") reopen.push(ch === "{" ? "}" : "]");
    else if (ch === "}" || ch === "]") reopen.pop();
  }
  return head + reopen.reverse().join("");
}

/** Parse the first JSON object in a model reply, tolerating fences, bad escapes and truncation. */
export function parseLooseJson(raw: string): Record<string, unknown> | null {
  const text = raw.replace(/```(?:json)?/gi, "");
  const start = text.indexOf("{");
  if (start < 0) return null;
  const end = text.lastIndexOf("}");
  const tries: string[] = [];
  if (end > start) tries.push(text.slice(start, end + 1));
  tries.push(closeTruncatedJson(text.slice(start).trim()));
  for (const candidate of tries) {
    for (const value of [candidate, fixEscapes(candidate)]) {
      try {
        const data = JSON.parse(value);
        if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
      } catch {
        // try the next repair
      }
    }
  }
  return null;
}

/**
 * Parse the synthesizer's JSON. `aIs` says which host was shown as "A".
 * Returns null when the reply is not usable.
 */
export function parseSynthesis(
  raw: string,
  aIs: HostId,
  dFinal: number,
  question: string,
  unconcededMajor: boolean,
): Synthesis | null {
  const data = parseLooseJson(String(raw || ""));
  if (!data) return null;
  const clean = (value: unknown, max = 600) => scrubModelNames(str(value, max), question);
  const answer = clean(data.answer, 1200);
  if (!answer) return null;
  const sideOf = (value: unknown): "henad" | "cohost" | "both" => {
    const v = str(value).toUpperCase();
    if (v === "A") return aIs;
    if (v === "B") return aIs === "henad" ? "cohost" : "henad";
    return "both";
  };
  const disagree = list(data.disagree)
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const point = clean(row.point, 240);
      if (!point) return null;
      const aView = clean(row.a, 300);
      const bView = clean(row.b, 300);
      const aAssume = clean(row.assumption_a, 240);
      const bAssume = clean(row.assumption_b, 240);
      const henadIsA = aIs === "henad";
      return {
        point,
        henad: henadIsA ? aView : bView,
        nous: henadIsA ? bView : aView,
        assumption_henad: (henadIsA ? aAssume : bAssume) || undefined,
        assumption_nous: (henadIsA ? bAssume : aAssume) || undefined,
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const agree = list(data.agree).map((item) => clean(item, 240)).filter(Boolean);
  const evidence = list(data.evidence)
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const claim = clean(row.claim, 300);
      if (!claim) return null;
      const support = str(row.support).toLowerCase();
      return {
        claim,
        side: sideOf(row.side),
        support: (support === "strong" || support === "weak" ? support : "some") as "strong" | "some" | "weak",
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  let outcome = str(data.outcome).toLowerCase() as Outcome;
  if (outcome !== "agreement" && outcome !== "partial" && outcome !== "unresolved") outcome = outcomeFor(dFinal);
  // Never forced: an agreement label with open disagreements, far-apart positions,
  // or an unanswered major challenge is at most partial.
  if (outcome === "agreement" && (disagree.length > 0 || dFinal >= DIVERGENCE_THRESHOLD || unconcededMajor)) {
    outcome = "partial";
  }
  const confidenceRaw = str(data.confidence).toLowerCase();
  const confidence: Confidence =
    confidenceRaw === "low" || confidenceRaw === "high" ? confidenceRaw : "medium";
  return {
    outcome,
    answer,
    agree,
    disagree,
    evidence,
    confidence,
    confidence_why: clean(data.confidence_why, 240),
    open_questions: list(data.open_questions, 3).map((item) => clean(item, 240)).filter(Boolean),
    consensus: consensusScore(dFinal, agree.length, disagree.length),
    source: "model",
  };
}

/** Built from the final positions when the synthesizer fails. Low confidence by design. */
export function fallbackSynthesis(henadFinal: string, nousFinal: string, dFinal: number): Synthesis {
  const outcome = outcomeFor(dFinal);
  const trim = (s: string, n = 420) => {
    const flat = String(s || "").replace(/\s+/g, " ").trim();
    return flat.length > n ? `${flat.slice(0, n - 1).trimEnd()}…` : flat;
  };
  const disagree =
    outcome === "agreement"
      ? []
      : [{ point: conflictSummary(henadFinal, nousFinal), henad: trim(henadFinal, 240), nous: trim(nousFinal, 240) }];
  const answer =
    outcome === "agreement"
      ? trim(henadFinal.length >= nousFinal.length ? henadFinal : nousFinal, 600)
      : `Henad™: ${trim(henadFinal, 300)} Nous: ${trim(nousFinal, 300)}`;
  return {
    outcome,
    answer,
    agree: [],
    disagree,
    evidence: [],
    confidence: "low",
    confidence_why: "This summary was put together from their final positions.",
    open_questions: [],
    consensus: consensusScore(dFinal, 0, disagree.length),
    source: "fallback",
  };
}
