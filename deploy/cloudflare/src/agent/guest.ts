/**
 * Guest trial: 3 free text messages in /app before sign-up.
 *
 * Enforcement is server-side and layered, so clearing cookies or scripting
 * the UI does not reset the allowance:
 *  - a random device cookie (`henad_guest`, HttpOnly) — 3 messages per UTC day;
 *  - the caller's IP (hashed, never stored raw) — a small multiple per day,
 *    so one network cannot farm fresh cookies for unlimited free chat;
 *  - one global guest pool per UTC day, so total guest cost stays bounded
 *    even under a distributed bot. The pool is env-tunable.
 *
 * Counters reuse the `ai_usage` table (scope + UTC day). Guests also run on
 * the lite text lane and still count toward the global AI safety cap in
 * live/ai.ts, so the ~$5/month ceiling is unchanged. Voice, files, images
 * and reminders stay account-only and are refused before a message is spent.
 */

import { ipScope, utcDay, type D1Like } from "../live/ai";

export const GUEST_COOKIE = "henad_guest";
export const GUEST_FREE_MESSAGES = 3;
/** Per-IP daily ceiling for guest messages (a few devices on one network). */
export const GUEST_PER_IP_DAILY_MESSAGES = 6;
/** Whole-site guest messages per UTC day. Env: NEURAL_FORGE_GUEST_DAILY_MESSAGES. */
export const GUEST_GLOBAL_DAILY_MESSAGES = 100;

export type GuestCaps = {
  perDevice: number;
  perIp: number;
  global: number;
};

export type GuestEnv = {
  NEURAL_FORGE_GUEST_DAILY_MESSAGES?: string;
};

export function resolveGuestCaps(env: GuestEnv = {}): GuestCaps {
  const parsed = Number(String(env.NEURAL_FORGE_GUEST_DAILY_MESSAGES ?? "").trim());
  const global = Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : GUEST_GLOBAL_DAILY_MESSAGES;
  return { perDevice: GUEST_FREE_MESSAGES, perIp: GUEST_PER_IP_DAILY_MESSAGES, global };
}

export function guestCookieFrom(request: Request): string | null {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === GUEST_COOKIE) {
      const value = rest.join("=").trim();
      return /^[A-Za-z0-9_-]{16,80}$/.test(value) ? value : null;
    }
  }
  return null;
}

export function newGuestToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function guestCookieHeader(token: string): string {
  return `${GUEST_COOKIE}=${token}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax`;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function guestDeviceScope(token: string): Promise<string> {
  return `guest-device:${(await sha256Hex(`guest:${token}`)).slice(0, 24)}`;
}

export async function guestIpScope(ip: string | null): Promise<string> {
  return `guest-${await ipScope(ip)}`;
}

export const GUEST_GLOBAL_SCOPE = "guest-global";

async function row(db: D1Like, day: string, scope: string): Promise<number> {
  const result = await db
    .prepare("SELECT requests, neurons FROM ai_usage WHERE day = ? AND scope = ?")
    .bind(day, scope)
    .all();
  return Number(result.results?.[0]?.requests || 0);
}

async function reserveOne(db: D1Like, day: string, scope: string, max: number): Promise<boolean> {
  await db
    .prepare(
      "INSERT INTO ai_usage (day, scope, requests, neurons) VALUES (?, ?, 0, 0) ON CONFLICT(day, scope) DO NOTHING",
    )
    .bind(day, scope)
    .all();
  const updated = await db
    .prepare("UPDATE ai_usage SET requests = requests + 1 WHERE day = ? AND scope = ? AND requests + 1 <= ?")
    .bind(day, scope, max)
    .all();
  return (updated.meta?.changes || 0) > 0;
}

export type GuestDecision =
  | { ok: true; used: number; remaining: number; token: string; setCookie: boolean }
  | { ok: false; reason: "device" | "ip" | "global" | "unavailable"; remaining: 0; token: string; setCookie: boolean };

/** Count one guest message before any model call. Never throws. */
export async function reserveGuestMessage(options: {
  db: D1Like;
  request: Request;
  ip: string | null;
  caps?: GuestCaps;
  now?: Date;
}): Promise<GuestDecision> {
  const caps = options.caps ?? resolveGuestCaps();
  const existing = guestCookieFrom(options.request);
  const token = existing ?? newGuestToken();
  const setCookie = !existing;
  const fail = (reason: "device" | "ip" | "global" | "unavailable"): GuestDecision => ({
    ok: false,
    reason,
    remaining: 0,
    token,
    setCookie,
  });
  try {
    const day = utcDay(options.now);
    const deviceScope = await guestDeviceScope(token);
    const ipScopeValue = await guestIpScope(options.ip);
    const [deviceUsed, ipUsed, globalUsed] = await Promise.all([
      row(options.db, day, deviceScope),
      row(options.db, day, ipScopeValue),
      row(options.db, day, GUEST_GLOBAL_SCOPE),
    ]);
    if (deviceUsed >= caps.perDevice) return fail("device");
    if (ipUsed >= caps.perIp) return fail("ip");
    if (globalUsed >= caps.global) return fail("global");
    // Reserve the scarcest pools first so a late refusal wastes the least.
    if (!(await reserveOne(options.db, day, GUEST_GLOBAL_SCOPE, caps.global))) return fail("global");
    if (!(await reserveOne(options.db, day, ipScopeValue, caps.perIp))) return fail("ip");
    if (!(await reserveOne(options.db, day, deviceScope, caps.perDevice))) return fail("device");
    return { ok: true, used: deviceUsed + 1, remaining: Math.max(0, caps.perDevice - (deviceUsed + 1)), token, setCookie };
  } catch {
    return fail("unavailable");
  }
}

/** Messages left for this device today, without spending one. */
export async function guestStatus(options: {
  db: D1Like;
  request: Request;
  ip: string | null;
  caps?: GuestCaps;
  now?: Date;
  token?: string | null;
}): Promise<{ used: number; remaining: number; limit: number }> {
  const caps = options.caps ?? resolveGuestCaps();
  const token = options.token ?? guestCookieFrom(options.request);
  if (!token) return { used: 0, remaining: caps.perDevice, limit: caps.perDevice };
  try {
    const used = await row(options.db, utcDay(options.now), await guestDeviceScope(token));
    return { used, remaining: Math.max(0, caps.perDevice - used), limit: caps.perDevice };
  } catch {
    return { used: 0, remaining: caps.perDevice, limit: caps.perDevice };
  }
}

export function guestLimitMessage(reason: "device" | "ip" | "global" | "unavailable"): string {
  switch (reason) {
    case "global":
      return "Today's free guest messages are all used up. Create a free account to keep chatting — text stays free.";
    case "unavailable":
      return "Guest chat is unavailable right now. Create a free account to keep chatting — text stays free.";
    default:
      return "You've used your 3 free messages. Create a free account to keep going — text stays free, and voice starts with a free allowance.";
  }
}
