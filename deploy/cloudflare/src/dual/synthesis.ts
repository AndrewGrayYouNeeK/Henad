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
  /** What each host changed their mind about during the discussion (empty when nothing moved). */
  changed_minds: Array<{ host: HostId; changed: string; because: string }>;
  disagree: Array<{ point: string; henad: string; nous: string; assumption_henad?: string; assumption_nous?: string }>;
  evidence: Array<{ claim: string; side: "henad" | "cohost" | "both"; support: "strong" | "some" | "weak" }>;
  confidence: Confidence;
  confidence_why: string;
  open_questions: string[];
  /** 0-100: how close the final positions are (embedding) blended with agree/disagree counts. */
  consensus: number;
  /** "model" when the synthesizer answered, "fallback" when it was built from the positions. */
  source: "model" | "fallback";
  /** Mode presets: a titled block such as a forecast, a risk report or a verdict. */
  highlight?: { title: string; rows: Array<{ label: string; value: string }> };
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

/** Split "{...} {...}" into its complete top-level objects (string-aware). */
function topLevelObjects(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let begin = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") {
      if (depth === 0) begin = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && begin >= 0) {
        out.push(text.slice(begin, i + 1));
        begin = -1;
      }
    }
  }
  if (depth > 0 && begin >= 0 && out.length) out.push(text.slice(begin));
  return out;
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
  // Some replies split the answer over two objects ({...}\n{"highlight":...}); merge them.
  const parts = topLevelObjects(text.slice(start));
  if (parts.length > 1) {
    const merged: Record<string, unknown> = {};
    for (const part of parts) {
      const data = parseLooseJson(part);
      if (data) Object.assign(merged, data);
    }
    if (Object.keys(merged).length) return merged;
  }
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
  const clean = (value: unknown, max = 600) => unAnonymize(scrubModelNames(str(value, max), question), aIs);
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
  const changed_minds = list(data.changed_minds)
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const changed = clean(row.changed, 240);
      if (!changed || /^nothing\.?$/i.test(changed)) return null;
      return { host: sideOf(row.host), changed, because: clean(row.because, 240) };
    })
    .filter((item): item is { host: HostId; changed: string; because: string } => Boolean(item && item.host !== "both"));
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
    changed_minds,
    disagree,
    evidence,
    confidence,
    confidence_why: clean(data.confidence_why, 240),
    open_questions: list(data.open_questions, 3).map((item) => clean(item, 240)).filter(Boolean),
    consensus: consensusScore(dFinal, agree.length, disagree.length),
    source: "model",
    ...highlightFrom(data.highlight, aIs, clean),
  };
}

const VERBS =
  "sees|says|thinks|argues|focuses|believes|wants|is|was|has|agrees|disagrees|points|warns|insists|prefers|leans|suggests|notes|claims|worries|holds|stresses|emphasizes|sticks|counters|concedes|adds|calls|frames|views|treats|puts|pushes|favors|favours";

/** The synthesizer sometimes says "A sees … while B …" in prose; put the host names back. */
export function unAnonymize(text: string, aIs: HostId): string {
  if (!text) return text;
  const names: Record<string, string> = {
    A: aIs === "henad" ? "Henad™" : "Nous",
    B: aIs === "henad" ? "Nous" : "Henad™",
  };
  return text
    .replace(/\b([AB]) and ([AB])\b/g, (_, x: string, y: string) => `${names[x]} and ${names[y]}`)
    .replace(/\b([AB])'s\b/g, (_, side: string) => `${names[side]}'s`)
    .replace(new RegExp(`(?<!\\b(?:[Pp]lan|[Oo]ption|[Tt]ype|[Vv]itamin|[Gg]rade|[Cc]lass|[Ss]ection|[Pp]art|[Ss]tep|[Tt]ier|[Ll]evel|[Ss]eries|[Hh]epatitis)\\s)\\b([AB])\\b(?=\\s+(?:${VERBS})\\b)`, "g"), (_, side: string) => names[side]!)
    .replace(/\b(both|and|while|but|whereas|than|with|from|to) ([AB])\b(?![\w-])/gi, (_, word: string, side: string) => `${word} ${names[side]}`)
    .replace(/(^|[.!?]\s+)B\b(?![\w-])/g, (_, lead: string) => `${lead}${names.B}`);
}

/** The preset block: map the anonymous A/B back to the hosts. */
function highlightFrom(
  value: unknown,
  aIs: HostId,
  clean: (value: unknown, max?: number) => string,
): { highlight?: Synthesis["highlight"] } {
  if (!value || typeof value !== "object") return {};
  const block = value as Record<string, unknown>;
  const title = clean(block.title, 60);
  const names: Record<string, string> = {
    A: aIs === "henad" ? "Henad™" : "Nous",
    B: aIs === "henad" ? "Nous" : "Henad™",
  };
  const swap = (text: string) => text.replace(/\b([AB])'s\b/g, (_, side: string) => `${names[side]}'s`);
  const rows = list(block.rows, 5)
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const r = row as Record<string, unknown>;
      const rawLabel = clean(r.label, 40);
      const label = names[rawLabel.toUpperCase()] && rawLabel.length === 1 ? names[rawLabel.toUpperCase()]! : swap(rawLabel);
      const text = swap(clean(r.value, 240)).replace(/[\s,;]+$/, "");
      return label && text ? { label, value: text } : null;
    })
    .filter((row): row is { label: string; value: string } => Boolean(row));
  if (!title || !rows.length) return {};
  return { highlight: { title, rows } };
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
    changed_minds: [],
    disagree,
    evidence: [],
    confidence: "low",
    confidence_why: "This summary was put together from their final positions.",
    open_questions: [],
    consensus: consensusScore(dFinal, 0, disagree.length),
    source: "fallback",
  };
}
