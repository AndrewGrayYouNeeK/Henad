/**
 * Memory sharing controls (Dual Thinking Phase 3): the person decides what
 * Henad™ remembers, what Nous remembers, and what both share.
 *
 * Per account, per saved fact: "both" (default, how memory always worked),
 * "henad", "nous", or "none" (kept saved, but neither host uses it).
 * fact_key "*" is the account default for facts without their own row.
 */

import type { HostId } from "./hosts";
import type { MemoryFact } from "./memory";
import type { D1Like } from "../live/ai";

export const VISIBILITIES = ["both", "henad", "nous", "none"] as const;
export type Visibility = (typeof VISIBILITIES)[number];
export const DEFAULT_KEY = "*";

export type SharingSettings = { default: Visibility; facts: Record<string, Visibility> };

export function visibilityFrom(raw: unknown): Visibility | null {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (value === "cohost") return "nous";
  return (VISIBILITIES as readonly string[]).includes(value) ? (value as Visibility) : null;
}

export async function readSharing(db: D1Like, scope: string): Promise<SharingSettings> {
  const settings: SharingSettings = { default: "both", facts: {} };
  try {
    const result = await db.prepare("SELECT fact_key, visibility FROM memory_sharing WHERE scope = ?").bind(scope).all();
    for (const row of (result.results || []) as Array<{ fact_key?: unknown; visibility?: unknown }>) {
      const visibility = visibilityFrom(row.visibility);
      if (!visibility || typeof row.fact_key !== "string") continue;
      if (row.fact_key === DEFAULT_KEY) settings.default = visibility;
      else settings.facts[row.fact_key] = visibility;
    }
  } catch {
    // Missing table (before the migration): everything stays shared, as before.
  }
  return settings;
}

export async function writeSharing(
  db: D1Like,
  scope: string,
  input: { default?: unknown; facts?: unknown },
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: string }> {
  const rows: Array<[string, Visibility]> = [];
  if (input.default !== undefined) {
    const visibility = visibilityFrom(input.default);
    if (!visibility) return { ok: false, error: "default must be both, henad, nous or none." };
    rows.push([DEFAULT_KEY, visibility]);
  }
  if (input.facts !== undefined) {
    if (!input.facts || typeof input.facts !== "object" || Array.isArray(input.facts)) {
      return { ok: false, error: "facts must map a memory key to both, henad, nous or none." };
    }
    for (const [key, raw] of Object.entries(input.facts as Record<string, unknown>).slice(0, 64)) {
      const visibility = visibilityFrom(raw);
      if (!visibility || !/^[a-z][a-z0-9_]{0,39}$/.test(key)) {
        return { ok: false, error: `Can't set sharing for "${key.slice(0, 40)}".` };
      }
      rows.push([key, visibility]);
    }
  }
  if (!rows.length) return { ok: false, error: "Nothing to change." };
  const stamp = now.toISOString();
  for (const [key, visibility] of rows) {
    await db
      .prepare(
        `INSERT INTO memory_sharing (scope, fact_key, visibility, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(scope, fact_key) DO UPDATE SET visibility = excluded.visibility, updated_at = excluded.updated_at`,
      )
      .bind(scope, key, visibility, stamp)
      .run();
  }
  return { ok: true };
}

export function visibilityFor(settings: SharingSettings, key: string): Visibility {
  return settings.facts[key] ?? settings.default;
}

export function hostMaySee(visibility: Visibility, host: HostId): boolean {
  if (visibility === "both") return true;
  if (visibility === "none") return false;
  return visibility === (host === "cohost" ? "nous" : "henad");
}

/** The facts one host is allowed to use. */
export function factsForHost(facts: MemoryFact[], settings: SharingSettings, host: HostId): MemoryFact[] {
  return facts.filter((fact) => hostMaySee(visibilityFor(settings, fact.key), host));
}
