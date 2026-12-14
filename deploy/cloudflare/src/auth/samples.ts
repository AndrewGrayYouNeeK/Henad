/**
 * Public, read-only shipped sample endpoints (weather sample, no account).
 *
 * The page tells signed-out visitors that "Show futures (weather sample)" and
 * "Train & compare (weather sample)" need no account, so exactly these four GET
 * routes skip the sign-in check. They read only the built-in starter data in
 * the image: no uploads, no workspace, no user rows. Signed-out callers share a
 * small per-IP daily allowance (the diffusion and JEPA runs are the heavy
 * ones); signed-in callers are not limited here.
 */

import { ipScope, utcDay, type D1Like } from "../live/ai";

export type SampleKind = "light" | "heavy";

export const SAMPLE_LIGHT_PER_IP_DAILY = 120;
export const SAMPLE_HEAVY_PER_IP_DAILY = 20;

const LIGHT_PATHS = new Set(["/starters", "/starters/weather/forecast"]);
const HEAVY_PATHS = new Set(["/starters/weather/diffusion", "/starters/weather/jepa-compare"]);

/** The cost class of a public sample GET, or null when the path is not one of them. */
export function sampleKind(method: string, pathname: string): SampleKind | null {
  if (method !== "GET") return null;
  if (LIGHT_PATHS.has(pathname)) return "light";
  if (HEAVY_PATHS.has(pathname)) return "heavy";
  return null;
}

export function isPublicSamplePath(method: string, pathname: string): boolean {
  return sampleKind(method, pathname) !== null;
}

/**
 * Count one signed-out sample call against this IP's daily allowance.
 * Returns null when it may go ahead, or a 429 response when the allowance is used.
 * If the counter itself is unavailable the call is refused rather than left unlimited.
 */
export async function sampleLimitResponse(
  db: D1Like | undefined,
  ip: string | null,
  kind: SampleKind,
  now: Date = new Date(),
): Promise<Response | null> {
  const max = kind === "heavy" ? SAMPLE_HEAVY_PER_IP_DAILY : SAMPLE_LIGHT_PER_IP_DAILY;
  try {
    if (!db) throw new Error("no db");
    const day = utcDay(now);
    const scope = `sample-${kind}:${await ipScope(ip)}`;
    await db
      .prepare("INSERT INTO ai_usage (day, scope, requests, neurons) VALUES (?, ?, 0, 0) ON CONFLICT(day, scope) DO NOTHING")
      .bind(day, scope)
      .all();
    const updated = await db
      .prepare("UPDATE ai_usage SET requests = requests + 1 WHERE day = ? AND scope = ? AND requests + 1 <= ?")
      .bind(day, scope, max)
      .all();
    if ((updated.meta?.changes || 0) > 0) return null;
    return Response.json(
      { detail: "That is plenty of sample runs for today. Create a free account to keep going, or try again tomorrow." , sample_limit: true },
      { status: 429, headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { detail: "Sample runs are unavailable right now. Please try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
