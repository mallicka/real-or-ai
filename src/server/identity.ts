import "server-only";
import { cookies, headers } from "next/headers";
import { anonHandle, ensureAnon, ensureProfile } from "./account";
import { getSessionUser, type SessionUser } from "./auth";
import { ANON_COOKIE, ANON_COOKIE_MAX_AGE, hashIp, hashUa, newUuid, signAnonId, verifyAnonCookie } from "./crypto";
import { isAdminEmail, isProduction } from "./env";
import { claimAnon, needsClaim } from "./merge";
import type { Identity } from "./game/play";
import { utcDate } from "./game/rules";

export type RequestIdentity = Identity & { user: SessionUser | null };

export async function readAnonId(): Promise<string | null> {
  return verifyAnonCookie((await cookies()).get(ANON_COOKIE)?.value);
}

export async function setAnonCookie(anonId: string) {
  (await cookies()).set(ANON_COOKIE, signAnonId(anonId), {
    httpOnly: true,
    secure: isProduction(),
    sameSite: "lax",
    path: "/",
    maxAge: ANON_COOKIE_MAX_AGE,
  });
}

export async function clearAnonCookie() {
  (await cookies()).delete(ANON_COOKIE);
}

/**
 * Resolves who is calling. With `createAnon`, issues a device cookie if absent (route
 * handlers / server actions only). When a signed-in user still carries an unclaimed
 * device cookie, the merge runs lazily here.
 */
export async function getIdentity(opts: { createAnon?: boolean } = {}): Promise<RequestIdentity> {
  const user = await getSessionUser();
  let anonId = await readAnonId();
  // A validly signed cookie can outlive its row (account deletion removes every claimed
  // device). Rotate such cookies before anything writes plays.anon_id.
  if (anonId && opts.createAnon && (await anonHandle(anonId)) === null) anonId = null;
  if (!anonId && opts.createAnon) {
    anonId = newUuid();
    await ensureAnon(anonId);
    await setAnonCookie(anonId);
  }
  if (user) {
    // Claim first so a brand-new profile adopts this device's generated handle.
    if (anonId) {
      try {
        if (await needsClaim(user.id, anonId)) await claimAnon(user.id, anonId);
      } catch (err) {
        console.warn("[identity] lazy claim failed:", err instanceof Error ? err.message : err);
      }
    }
    await ensureProfile(user.id);
  }
  return { user, userId: user?.id ?? null, anonId };
}

export async function requestMeta() {
  const h = await headers();
  const ip = h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  return { ip, ipHash: hashIp(ip, utcDate()), uaHash: hashUa(h.get("user-agent")) };
}

/** Admin = a verified email on the ADMIN_EMAILS allowlist. */
export function isAdminUser(user: SessionUser | null | undefined): boolean {
  return Boolean(user && user.emailVerified && isAdminEmail(user.email));
}

/** The signed-in admin (ADMIN_EMAILS, verified email), or null. */
export async function getAdmin(): Promise<SessionUser | null> {
  const user = await getSessionUser();
  return isAdminUser(user) ? user : null;
}
