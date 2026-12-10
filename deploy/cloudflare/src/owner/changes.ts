/**
 * Owner-only "What's changed" feed for the owner dashboard.
 *
 * Reads the public GitHub repo (AndrewGrayYouNeeK/Henad) through the
 * unauthenticated public API — no token, no secret for the owner to set.
 * Results are cached in memory for ten minutes so opening the dashboard
 * does not burn the unauthenticated rate limit. Open PRs are pending
 * (not live); merged PRs are listed separately because merged is not the
 * same as deployed.
 */

import type { D1Like } from "../live/ai";
import { json } from "../auth/util";
import { ownerOnly, type OwnerEnv } from "./usage";

export const GITHUB_REPO = "AndrewGrayYouNeeK/Henad";
export const CHANGES_CACHE_SECONDS = 600;

export type ChangeItem = {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  created_at: string | null;
  updated_at: string | null;
  merged_at: string | null;
};

export type ChangesSummary = {
  repo: string;
  fetched_at: string;
  open: ChangeItem[];
  merged: ChangeItem[];
  error: string | null;
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

let cache: { at: number; data: ChangesSummary } | null = null;

export function clearChangesCache(): void {
  cache = null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

export function summarisePull(raw: unknown): ChangeItem | null {
  if (!raw || typeof raw !== "object") return null;
  const pull = raw as Record<string, unknown>;
  if (typeof pull.number !== "number" || typeof pull.title !== "string") return null;
  return {
    number: pull.number,
    title: pull.title,
    url: text(pull.html_url) || `https://github.com/${GITHUB_REPO}/pull/${pull.number}`,
    draft: pull.draft === true,
    created_at: text(pull.created_at),
    updated_at: text(pull.updated_at),
    merged_at: text(pull.merged_at),
  };
}

export function summarisePulls(raw: unknown, mergedOnly: boolean, limit: number): ChangeItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ChangeItem[] = [];
  for (const item of raw) {
    const pull = summarisePull(item);
    if (!pull) continue;
    if (mergedOnly && !pull.merged_at) continue;
    out.push(pull);
    if (out.length >= limit) break;
  }
  return out;
}

async function fetchPulls(fetchFn: FetchLike, state: "open" | "closed"): Promise<unknown> {
  const url =
    `https://api.github.com/repos/${GITHUB_REPO}/pulls?state=${state}` +
    `&sort=updated&direction=desc&per_page=30`;
  const response = await fetchFn(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "henad-owner-dashboard",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) throw new Error(`GitHub ${response.status}`);
  return response.json();
}

export async function changesSummary(
  fetchFn: FetchLike = fetch,
  now: Date = new Date(),
): Promise<ChangesSummary> {
  if (cache && now.getTime() - cache.at < CHANGES_CACHE_SECONDS * 1000) {
    return cache.data;
  }
  const base: ChangesSummary = {
    repo: GITHUB_REPO,
    fetched_at: now.toISOString(),
    open: [],
    merged: [],
    error: null,
  };
  try {
    const [openRaw, closedRaw] = await Promise.all([
      fetchPulls(fetchFn, "open"),
      fetchPulls(fetchFn, "closed"),
    ]);
    const data: ChangesSummary = {
      ...base,
      open: summarisePulls(openRaw, false, 20),
      merged: summarisePulls(closedRaw, true, 15),
    };
    cache = { at: now.getTime(), data };
    return data;
  } catch {
    // GitHub being down (or rate-limited) must not break the dashboard.
    return { ...base, error: "GitHub is unavailable right now. Try again in a few minutes." };
  }
}

export async function handleChangesRoute(
  request: Request,
  env: OwnerEnv,
  fetchFn: FetchLike = fetch,
  now: Date = new Date(),
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/owner/changes") return null;
  const db = env.WORKSPACES_DB as D1Like | undefined;
  if (!db) return json({ detail: "Not found." }, 404);
  const owner = await ownerOnly(request, db);
  if (owner instanceof Response) return owner;
  if (request.method !== "GET") return json({ detail: "Method not allowed." }, 405);
  return json(await changesSummary(fetchFn, now), 200, {
    "Cache-Control": `private, max-age=${CHANGES_CACHE_SECONDS}`,
  });
}
