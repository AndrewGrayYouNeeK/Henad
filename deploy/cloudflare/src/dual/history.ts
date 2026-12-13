/**
 * History of disagreements and resolved questions (Dual Thinking Phase 3).
 *
 * The person saves a question where Henad™ and Nous differed, and later
 * records how they resolved it, in their own words. "resolved_with" is the
 * person's choice (one host, both in part, neither, or their own answer);
 * nothing here is a verdict from the hosts or from Third Opinion.
 */

import type { D1Like } from "../live/ai";
import { scrubModelNames } from "./protocol";

export const MAX_DISAGREEMENTS = 200;
export const RESOLVED_WITH = ["henad", "nous", "both", "neither", "own"] as const;
export type ResolvedWith = (typeof RESOLVED_WITH)[number];
export type DisagreementStatus = "open" | "resolved";

export type DisagreementPoint = { point: string; henad: string; nous: string };

export type Disagreement = {
  id: string;
  question: string;
  mode: string;
  henad_position: string;
  nous_position: string;
  points: DisagreementPoint[];
  crux: string;
  status: DisagreementStatus;
  resolution: string;
  resolved_with: ResolvedWith | null;
  conversation_id: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
};

type Result<T> = { ok: true; value: T } | { ok: false; error: string; status: number };

function text(value: unknown, max: number): string {
  return typeof value === "string" ? scrubModelNames(value.replace(/\s+/g, " ").trim()).slice(0, max) : "";
}

export function validDisagreementId(id: string): boolean {
  return /^dis_[a-f0-9]{16,32}$/.test(id);
}

function newId(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return "dis_" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function resolvedWith(value: unknown): ResolvedWith | null {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "cohost") return "nous";
  return (RESOLVED_WITH as readonly string[]).includes(raw) ? (raw as ResolvedWith) : null;
}

function points(value: unknown): DisagreementPoint[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const point = text(row.point, 200);
      if (!point) return null;
      return { point, henad: text(row.henad, 300), nous: text(row.nous, 300) };
    })
    .filter((item): item is DisagreementPoint => Boolean(item))
    .slice(0, 5);
}

function fromRow(row: Record<string, unknown>): Disagreement {
  let parsed: DisagreementPoint[] = [];
  try {
    parsed = points(JSON.parse(String(row.points_json || "[]")));
  } catch {
    parsed = [];
  }
  return {
    id: String(row.id),
    question: String(row.question || ""),
    mode: String(row.mode || "independent"),
    henad_position: String(row.henad_position || ""),
    nous_position: String(row.nous_position || ""),
    points: parsed,
    crux: String(row.crux || ""),
    status: row.status === "resolved" ? "resolved" : "open",
    resolution: String(row.resolution || ""),
    resolved_with: resolvedWith(row.resolved_with),
    conversation_id: typeof row.conversation_id === "string" && row.conversation_id ? row.conversation_id : null,
    created_at: String(row.created_at || ""),
    updated_at: String(row.updated_at || ""),
    resolved_at: typeof row.resolved_at === "string" && row.resolved_at ? row.resolved_at : null,
  };
}

export async function listDisagreements(db: D1Like, scope: string, status?: string | null): Promise<Disagreement[]> {
  const filter = status === "open" || status === "resolved" ? status : null;
  const result = filter
    ? await db
        .prepare("SELECT * FROM dual_disagreements WHERE scope = ? AND status = ? ORDER BY updated_at DESC LIMIT 100")
        .bind(scope, filter)
        .all()
    : await db.prepare("SELECT * FROM dual_disagreements WHERE scope = ? ORDER BY updated_at DESC LIMIT 100").bind(scope).all();
  return ((result.results || []) as Record<string, unknown>[]).map(fromRow);
}

export async function getDisagreement(db: D1Like, scope: string, id: string): Promise<Disagreement | null> {
  const row = await db
    .prepare("SELECT * FROM dual_disagreements WHERE scope = ? AND id = ? LIMIT 1")
    .bind(scope, id)
    .first<Record<string, unknown>>();
  return row ? fromRow(row) : null;
}

export async function saveDisagreement(db: D1Like, scope: string, input: Record<string, unknown>, now = new Date()): Promise<Result<Disagreement>> {
  const question = text(input.question, 600);
  const henad = text(input.henad ?? input.henad_position, 2400);
  const nous = text(input.nous ?? input.nous_position, 2400);
  if (!question || !henad || !nous) return { ok: false, error: "question, henad and nous are required.", status: 400 };
  const mode = text(input.mode, 40).toLowerCase() || "independent";
  const status: DisagreementStatus = input.status === "resolved" ? "resolved" : "open";
  const resolution = text(input.resolution, 1000);
  const choice = resolvedWith(input.resolved_with);
  const conversationId = text(input.conversation_id, 64) || null;
  const stamp = now.toISOString();
  const id = newId();
  await db
    .prepare(
      `INSERT INTO dual_disagreements
        (id, scope, question, mode, henad_position, nous_position, points_json, crux, status, resolution, resolved_with, conversation_id, created_at, updated_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      scope,
      question,
      mode,
      henad,
      nous,
      JSON.stringify(points(input.points)),
      text(input.crux, 240),
      status,
      resolution || null,
      choice,
      conversationId,
      stamp,
      stamp,
      status === "resolved" ? stamp : null,
    )
    .run();
  await pruneDisagreements(db, scope);
  const saved = await getDisagreement(db, scope, id);
  return saved ? { ok: true, value: saved } : { ok: false, error: "Could not save that.", status: 500 };
}

export async function resolveDisagreement(
  db: D1Like,
  scope: string,
  id: string,
  input: Record<string, unknown>,
  now = new Date(),
): Promise<Result<Disagreement>> {
  const existing = await getDisagreement(db, scope, id);
  if (!existing) return { ok: false, error: "Not found.", status: 404 };
  const reopen = input.status === "open";
  const resolution = input.resolution === undefined ? existing.resolution : text(input.resolution, 1000);
  const choice = input.resolved_with === undefined ? existing.resolved_with : resolvedWith(input.resolved_with);
  if (!reopen && !resolution && !choice) {
    return { ok: false, error: "Say how you resolved it, or pick who you sided with.", status: 400 };
  }
  const stamp = now.toISOString();
  await db
    .prepare(
      "UPDATE dual_disagreements SET status = ?, resolution = ?, resolved_with = ?, updated_at = ?, resolved_at = ? WHERE scope = ? AND id = ?",
    )
    .bind(reopen ? "open" : "resolved", resolution || null, reopen ? null : choice, stamp, reopen ? null : stamp, scope, id)
    .run();
  const saved = await getDisagreement(db, scope, id);
  return saved ? { ok: true, value: saved } : { ok: false, error: "Not found.", status: 404 };
}

export async function deleteDisagreement(db: D1Like, scope: string, id: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM dual_disagreements WHERE scope = ? AND id = ?").bind(scope, id).run();
  return Number((result as { meta?: { changes?: number } }).meta?.changes || 0) > 0;
}

/** Keep each account under MAX_DISAGREEMENTS rows, oldest resolved first. */
async function pruneDisagreements(db: D1Like, scope: string): Promise<void> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM dual_disagreements WHERE scope = ?")
    .bind(scope)
    .first<{ n?: number }>();
  const extra = Number(row?.n || 0) - MAX_DISAGREEMENTS;
  if (extra <= 0) return;
  await db
    .prepare(
      `DELETE FROM dual_disagreements WHERE id IN (
         SELECT id FROM dual_disagreements WHERE scope = ?
         ORDER BY CASE status WHEN 'resolved' THEN 0 ELSE 1 END, updated_at ASC LIMIT ?)`,
    )
    .bind(scope, extra)
    .run();
}

export function historySummary(items: Disagreement[]): { open: number; resolved: number; sided: Record<ResolvedWith, number> } {
  const sided: Record<ResolvedWith, number> = { henad: 0, nous: 0, both: 0, neither: 0, own: 0 };
  let open = 0;
  let resolved = 0;
  for (const item of items) {
    if (item.status === "resolved") resolved += 1;
    else open += 1;
    if (item.resolved_with) sided[item.resolved_with] += 1;
  }
  return { open, resolved, sided };
}
