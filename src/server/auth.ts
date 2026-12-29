import "server-only";
import { cookies } from "next/headers";
import { createHash } from "node:crypto";
import { authMode, ConfigError, env, isProduction } from "./env";
import { hmac, safeEqual, sha256Hex } from "./crypto";

export type SessionUser = { id: string; email: string | null; name: string | null };

/** Neon Auth's session cookie. Without it we never call Neon. */
export const NEON_SESSION_COOKIE = "__Secure-neon-auth.session_token";
export const DEV_SESSION_COOKIE = "roai_dev_session";
export const DEV_OTP_CODE = "424242";

type NeonAuth = ReturnType<typeof import("@neon/auth/next/server").createNeonAuth>;
const g = globalThis as unknown as { __roaiNeonAuth?: NeonAuth | null };

function neonCookieSecret(): string {
  const v = env("NEON_AUTH_COOKIE_SECRET");
  if (v && v.length >= 32) return v;
  if (isProduction()) throw new ConfigError("NEON_AUTH_COOKIE_SECRET (32+ chars) is required when NEON_AUTH_BASE_URL is set");
  return createHash("sha256").update("real-or-ai-dev-only:NEON_AUTH_COOKIE_SECRET").digest("hex");
}

/** Lazily creates the Neon Auth server instance; null when not configured. */
export async function getNeonAuth(): Promise<NeonAuth | null> {
  if (authMode() !== "neon") return null;
  if (g.__roaiNeonAuth === undefined) {
    const { createNeonAuth } = await import("@neon/auth/next/server");
    g.__roaiNeonAuth = createNeonAuth({
      baseUrl: env("NEON_AUTH_BASE_URL")!,
      cookies: { secret: neonCookieSecret() },
      logLevel: "warn",
    });
  }
  return g.__roaiNeonAuth;
}

// ---------------------------------------------------------------------------
// Dev-only fake auth (DEV_AUTH=true, never on Vercel or alongside Neon Auth)
// ---------------------------------------------------------------------------
function devKey() {
  return sha256Hex(`dev-session:${env("ANON_COOKIE_SECRET") ?? "local"}`);
}

export function devUserId(email: string) {
  return `dev_${sha256Hex(email.toLowerCase()).slice(0, 24)}`;
}

export function signDevSession(email: string): string {
  const body = Buffer.from(JSON.stringify({ uid: devUserId(email), email: email.toLowerCase() })).toString("base64url");
  return `${body}.${hmac(devKey(), body).toString("base64url")}`;
}

export function verifyDevSession(v: string | undefined): SessionUser | null {
  if (!v) return null;
  const [body, sig] = v.split(".");
  if (!body || !sig || !safeEqual(sig, hmac(devKey(), body).toString("base64url"))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString()) as { uid: string; email: string };
    return { id: p.uid, email: p.email, name: null };
  } catch {
    return null;
  }
}

/** Reads the signed-in user server-side. Cheap (no network) for visitors without a session cookie. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const mode = authMode();
  if (mode === "unavailable") return null;
  const jar = await cookies();
  if (mode === "dev") return verifyDevSession(jar.get(DEV_SESSION_COOKIE)?.value);
  if (!jar.has(NEON_SESSION_COOKIE)) return null;
  try {
    const auth = await getNeonAuth();
    if (!auth) return null;
    const { data } = await auth.getSession();
    const u = data?.user as { id: string; email?: string | null; name?: string | null } | undefined;
    return u ? { id: u.id, email: u.email ?? null, name: u.name ?? null } : null;
  } catch (err) {
    console.warn("[auth] getSession failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** Signs out server-side (Neon or dev). */
export async function signOutServer(): Promise<void> {
  const jar = await cookies();
  if (authMode() === "dev") {
    jar.delete(DEV_SESSION_COOKIE);
    return;
  }
  const auth = await getNeonAuth();
  if (!auth) return;
  try {
    await auth.signOut();
  } catch (err) {
    console.warn("[auth] signOut failed:", err instanceof Error ? err.message : err);
  }
}

/**
 * Tries to delete the auth user. Neon's managed service currently answers 404 for
 * self-service deletion, so this usually returns false (documented in README).
 */
export async function tryDeleteAuthUser(): Promise<boolean> {
  if (authMode() !== "neon") return authMode() === "dev";
  const auth = await getNeonAuth();
  if (!auth) return false;
  try {
    const r = (await (auth as unknown as { deleteUser: () => Promise<{ error?: unknown }> }).deleteUser()) ?? {};
    return !r.error;
  } catch {
    return false;
  }
}
