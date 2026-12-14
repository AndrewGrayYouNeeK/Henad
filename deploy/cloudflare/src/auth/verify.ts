/**
 * Email verification is required for every account except the owner.
 *
 * - A signed-in account whose email is not confirmed (user_email_status
 *   matches users.email with a verified_at) can only reach the public pages,
 *   the /auth/* routes and its own sign-out. Everything else, including
 *   POST /agent/chat, answers 403 { email_unverified: true }.
 * - The owner (users.role = 'owner', id 'owner') is never gated.
 * - Guests (no session) are untouched: the guest trial works as before.
 * - Nothing here touches billing. An unverified account keeps any Stripe
 *   subscription; it only cannot use the app until the email is confirmed.
 */

import type { D1Like } from "../live/ai";
import { isPublicPath } from "./gate";
import type { SessionInfo } from "./session";

export const OWNER_USER_ID = "owner";

export const UNVERIFIED_DETAIL =
  "Confirm your email to keep going. Check your inbox for the link we sent, or send a new one.";

type AccountLike = { userId: string; role: string };

/** The owner account is exempt from email verification, always. */
export function isOwnerAccount(account: AccountLike): boolean {
  return account.role === "owner" || account.userId === OWNER_USER_ID;
}

export async function emailConfirmed(db: D1Like, userId: string, email: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT email, verified_at FROM user_email_status WHERE user_id = ?")
    .bind(userId)
    .first<{ email?: string; verified_at?: string | null }>();
  return Boolean(row?.verified_at) && Boolean(email) && String(row?.email || "").toLowerCase() === email.toLowerCase();
}

/** True when this account must confirm its email before using the app. Fails closed. */
export async function needsVerification(db: D1Like, account: AccountLike & { email: string }): Promise<boolean> {
  if (isOwnerAccount(account)) return false;
  try {
    return !(await emailConfirmed(db, account.userId, account.email));
  } catch {
    return true;
  }
}

/** Paths an unverified, signed-in account may still use. */
export function allowedWhileUnverified(method: string, pathname: string): boolean {
  if (pathname === "/auth" || pathname.startsWith("/auth/")) return true;
  // Signed in means no guest trial: chatting waits for the confirmed email.
  if (pathname === "/agent/chat") return false;
  return isPublicPath(method, pathname);
}

export function emailUnverifiedResponse(): Response {
  return Response.json(
    { detail: UNVERIFIED_DETAIL, email_unverified: true, verify_required: true },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Worker-side enforcement. Returns a 403 for an unverified session on any
 * path outside allowedWhileUnverified, or null to let the request through.
 */
export async function unverifiedBlock(
  request: Request,
  db: D1Like | undefined,
  session: SessionInfo | null,
): Promise<Response | null> {
  if (!db || !session) return null;
  const url = new URL(request.url);
  if (allowedWhileUnverified(request.method, url.pathname)) return null;
  return (await needsVerification(db, session)) ? emailUnverifiedResponse() : null;
}

/**
 * Add email_verified / verify_required to an account JSON response
 * (signup, login, /auth/me) without changing anything else in it.
 */
export async function withVerification(response: Response, db: D1Like): Promise<Response> {
  if (!response.ok) return response;
  let body: Record<string, unknown>;
  try {
    const parsed = await response.clone().json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return response;
    body = parsed as Record<string, unknown>;
  } catch {
    return response;
  }
  const id = typeof body.id === "string" ? body.id : "";
  const email = typeof body.email === "string" ? body.email : "";
  const role = typeof body.role === "string" ? body.role : "member";
  if (!id) return response;
  const account = { userId: id, role, email };
  const owner = isOwnerAccount(account);
  let verified = false;
  try {
    verified = await emailConfirmed(db, id, email);
  } catch {
    verified = false;
  }
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ ...body, email_verified: verified, verify_required: !owner && !verified }), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
