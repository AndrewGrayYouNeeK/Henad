/**
 * "Compare both answers": where Henad and Nous agree, and where they diverge.
 *
 * Cost rule: at most ONE cheap text call per distinct (account, question,
 * pair of answers), made only when someone opens Compare. The result is
 * cached in D1 (`dual_compare_cache`) and returned from cache after that.
 * No voice is ever generated for a comparison.
 *
 * Neutrality rule: the two positions are shown to the model as A/B in random
 * order, and nothing here ranks, scores or declares a winner.
 */

import type { HostId } from "../agent/hosts";
import type { D1Like } from "../live/ai";
import { scrubModelNames } from "./protocol";
import { parseLooseJson, unAnonymize } from "./synthesis";

export type CompareDivergence = { point: string; henad: string; nous: string };

export type CompareResult = {
  agree: string[];
  diverge: CompareDivergence[];
  /** True when this came from the D1 cache (no model call was made). */
  cached?: boolean;
};

export type DualReportInput = {
  question: string;
  mode: string;
  henad: string;
  nous: string;
  synthesis?: string;
  compare?: CompareResult | null;
  createdAt: string;
};

const MAX_ANSWER_CHARS = 2400;

function clean(value: unknown, max = MAX_ANSWER_CHARS): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function normalizeCompareInput(body: Record<string, unknown> | null): {
  question: string;
  henad: string;
  nous: string;
  mode: string;
  synthesis: string;
} | null {
  if (!body) return null;
  const question = clean(body.question, 600);
  const henad = clean(body.henad);
  const nous = clean(body.nous);
  if (!question || !henad || !nous) return null;
  const mode = clean(body.mode, 40).toLowerCase();
  return {
    question,
    henad,
    nous,
    mode: ["independent", "debate", "synthesis", "collaborative"].includes(mode) ? mode : "independent",
    synthesis: clean(body.synthesis, MAX_ANSWER_CHARS),
  };
}

/** SHA-256 over the exact inputs, scoped per account so cached text never crosses accounts. */
export async function compareCacheKey(scope: string, input: { question: string; henad: string; nous: string }): Promise<string> {
  const material = [scope, input.question, input.henad, input.nous].join("\n---\n");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function readCachedCompare(db: D1Like, cacheKey: string): Promise<CompareResult | null> {
  const row = await db
    .prepare("SELECT result_json FROM dual_compare_cache WHERE cache_key = ? LIMIT 1")
    .bind(cacheKey)
    .first<{ result_json?: unknown }>();
  if (!row || typeof row.result_json !== "string") return null;
  try {
    const parsed = JSON.parse(row.result_json) as CompareResult;
    if (!parsed || !Array.isArray(parsed.agree) || !Array.isArray(parsed.diverge)) return null;
    return { agree: parsed.agree.slice(0, 5), diverge: parsed.diverge.slice(0, 4), cached: true };
  } catch {
    return null;
  }
}

export async function writeCachedCompare(db: D1Like, cacheKey: string, scope: string, result: CompareResult): Promise<void> {
  await db
    .prepare(
      "INSERT INTO dual_compare_cache (cache_key, scope, result_json, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(cache_key) DO NOTHING",
    )
    .bind(cacheKey, scope, JSON.stringify({ agree: result.agree, diverge: result.diverge }), new Date().toISOString())
    .run();
}

export const COMPARE_SYSTEM =
  "You compare two answers, by A and by B, to the same question. Be neutral: never say or imply that one is better, " +
  "right, stronger or the winner, and never rank them. Only report where they agree and where they genuinely differ. " +
  "Never mention models, providers or prompts. Reply with ONLY one JSON object and nothing else.";

export function compareBrief(input: { question: string; a: string; b: string }): string {
  return (
    `Question: """${input.question.slice(0, 500)}"""\n\n` +
    `A's answer: """${input.a.slice(0, 1600)}"""\n\n` +
    `B's answer: """${input.b.slice(0, 1600)}"""\n\n` +
    "Return ONE JSON object with exactly these keys:\n" +
    '{"agree":["a point both answers make, in your own short words"],' +
    '"diverge":[{"point":"what they differ on","a":"A\'s view","b":"B\'s view"}]}\n' +
    "At most 4 agree points and 3 divergences, each under 24 words. If they do not differ on something, " +
    "do not invent a difference. Compact JSON on one line, no markdown, no code fences."
  );
}

/** Parse the compare model's JSON. `aIs` says which host was shown as "A". */
export function parseCompare(raw: string, aIs: HostId, question: string): CompareResult | null {
  const data = parseLooseJson(String(raw || ""));
  if (!data) return null;
  const fix = (value: unknown, max = 260) => unAnonymize(scrubModelNames(clean(value, max), question), aIs);
  const agreeRaw = Array.isArray(data.agree) ? data.agree : [];
  const divergeRaw = Array.isArray(data.diverge) ? data.diverge : Array.isArray(data.disagree) ? data.disagree : [];
  const agree = agreeRaw.map((item) => fix(item)).filter(Boolean).slice(0, 5);
  const diverge = divergeRaw
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const point = fix(row.point, 200);
      if (!point) return null;
      const aView = fix(row.a);
      const bView = fix(row.b);
      return {
        point,
        henad: aIs === "henad" ? aView : bView,
        nous: aIs === "henad" ? bView : aView,
      };
    })
    .filter((item): item is CompareDivergence => Boolean(item))
    .slice(0, 4);
  if (!agree.length && !diverge.length) return null;
  return { agree, diverge };
}

/** No-model fallback: put the two positions side by side and say so plainly. */
export function fallbackCompare(henad: string, nous: string): CompareResult {
  const trim = (text: string) => (text.length > 260 ? `${text.slice(0, 259).trimEnd()}…` : text);
  return {
    agree: [],
    diverge: [{ point: "They put it differently — read both positions side by side.", henad: trim(henad), nous: trim(nous) }],
  };
}

/** Henad Plus in the shared D1 store (same rows the voice checkout writes). */
export function plusActiveFromRow(row: Record<string, unknown> | null | undefined, now = new Date()): boolean {
  if (!row) return false;
  const status = typeof row.status === "string" ? row.status : "";
  if (status !== "active" && status !== "trialing") return false;
  // A paid period that Stripe has not renewed yet keeps working for 2 days,
  // matching the voice service, so a late webhook never cuts a subscriber off.
  const end = typeof row.period_end === "string" ? Date.parse(row.period_end) : NaN;
  if (Number.isFinite(end) && now.getTime() > end + 2 * 24 * 60 * 60 * 1000) return false;
  return true;
}

export async function isPlusUser(db: D1Like, userId: string | null, owner: boolean): Promise<boolean> {
  if (owner) return true;
  if (!userId) return false;
  const row = await db
    .prepare("SELECT status, period_end FROM voice_plans WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<Record<string, unknown>>();
  return plusActiveFromRow(row);
}

const FIRE_HN_LOGO_URL = "https://henad.youneek.dev/assets/brand/hn-monogram.webp";

function modeLabel(mode: string): string {
  switch (mode) {
    case "debate":
      return "Debate";
    case "synthesis":
      return "Synthesis";
    case "collaborative":
      return "Collaborative";
    default:
      return "Independent";
  }
}

/**
 * The polished, shareable report. Fire HN monogram branding (never the coil /
 * flower ring mark), both positions in full, the agreement/divergence summary,
 * and the date. No winner is declared, anywhere.
 */
export function buildReportMarkdown(input: DualReportInput): string {
  const date = input.createdAt.slice(0, 10);
  const lines: string[] = [
    `![Henad — YouNeeK](${FIRE_HN_LOGO_URL})`,
    "",
    "# Henad™ & Nous — Two hosts, one question",
    "",
    `**Question:** ${input.question}`,
    "",
    `**Mode:** ${modeLabel(input.mode)} · **Date:** ${date} · YouNeeK / Henad`,
    "",
    "Two hosts answered the same question. This report keeps both positions as they were written. No winner is declared — read the agreement and the differences, and decide for yourself.",
    "",
    "## Henad™ (amber)",
    "",
    input.henad,
    "",
    "## Nous (rose)",
    "",
    input.nous,
    "",
  ];
  if (input.synthesis) {
    lines.push("## One answer (synthesis)", "", input.synthesis, "");
  }
  lines.push("## Where they agree, and where they diverge", "");
  if (input.compare && input.compare.agree.length) {
    lines.push("### They agree", "");
    for (const item of input.compare.agree) lines.push(`- ${item}`);
    lines.push("");
  }
  if (input.compare && input.compare.diverge.length) {
    lines.push("### They diverge", "");
    for (const item of input.compare.diverge) {
      lines.push(`**${item.point}**`, "", `- Henad™: ${item.henad}`, `- Nous: ${item.nous}`, "");
    }
  }
  if (!input.compare || (!input.compare.agree.length && !input.compare.diverge.length)) {
    lines.push("No comparison was added to this report. Open “Compare both answers” in the chat to add one.", "");
  }
  lines.push("---", "", `Made with Henad™ & Nous · YouNeeK · ${date} · henad.youneek.dev`);
  return lines.join("\n");
}

export function reportSnapshot(input: DualReportInput, markdown: string): Record<string, unknown> {
  return {
    kind: "dual_report",
    question: input.question,
    mode: input.mode,
    henad: input.henad,
    nous: input.nous,
    ...(input.synthesis ? { synthesis: input.synthesis } : {}),
    ...(input.compare ? { compare: { agree: input.compare.agree, diverge: input.compare.diverge } } : {}),
    markdown,
    created_at: input.createdAt,
    logo: FIRE_HN_LOGO_URL,
  };
}
