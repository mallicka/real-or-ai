"use client";

/**
 * Client auth facade. Mode comes from GET /api/me (`auth_mode`):
 * - "neon": Neon Managed Better Auth via @neon/auth (email OTP)
 * - "dev":  local dev-only fake (fixed code printed in the server console)
 * - "unavailable": login disabled
 * After a successful sign-in, call /api/me/claim to merge this device's anonymous plays.
 */
export type AuthMode = "neon" | "dev" | "unavailable";
export class AuthUiError extends Error {}

type NeonClient = ReturnType<typeof import("@neon/auth/next").createAuthClient>;
let neon: NeonClient | null = null;
async function neonClient(): Promise<NeonClient> {
  if (!neon) {
    const { createAuthClient } = await import("@neon/auth/next");
    neon = createAuthClient();
  }
  return neon;
}

function message(err: unknown, fallback: string): string {
  const e = err as { message?: string; code?: string; error?: { message?: string; code?: string } };
  const code = e?.code ?? e?.error?.code ?? "";
  if (/TOO_MANY|rate/i.test(code)) return "Too many attempts. Please wait a bit and request a new code.";
  if (/INVALID_OTP|invalid/i.test(code)) return "That code didn't work. Check it and try again.";
  if (/EXPIRED/i.test(code)) return "That code expired. Request a new one.";
  return e?.error?.message ?? e?.message ?? fallback;
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new AuthUiError(data?.message ?? data?.error ?? "Something went wrong.");
  return data;
}

export async function sendOtp(mode: AuthMode, email: string): Promise<void> {
  if (mode === "dev") return void (await postJson("/api/dev-auth/send-otp", { email }));
  if (mode !== "neon") throw new AuthUiError("Login is not available right now.");
  try {
    const c = await neonClient();
    const r = (await c.emailOtp.sendVerificationOtp({ email, type: "sign-in" })) as { error?: unknown };
    if (r?.error) throw r.error;
  } catch (err) {
    throw new AuthUiError(message(err, "Couldn't send a code. Try again."));
  }
}

export async function verifyOtp(mode: AuthMode, email: string, otp: string): Promise<void> {
  if (mode === "dev") {
    await postJson("/api/dev-auth/verify", { email, otp });
  } else if (mode === "neon") {
    try {
      const c = await neonClient();
      const r = (await c.signIn.emailOtp({ email, otp })) as { error?: unknown };
      if (r?.error) throw r.error;
    } catch (err) {
      throw new AuthUiError(message(err, "Couldn't sign in. Try again."));
    }
  } else {
    throw new AuthUiError("Login is not available right now.");
  }
}

/** Merge this device's anonymous plays into the account (idempotent). */
export async function claimDevice(): Promise<{ merged_plays: number; conflicts: number } | null> {
  const res = await fetch("/api/me/claim", { method: "POST" });
  return res.ok ? res.json() : null;
}

/** True only when a Better Auth client result explicitly confirms success. */
export function signOutConfirmed(r: unknown): boolean {
  if (!r || typeof r !== "object") return false;
  const { data, error } = r as { data?: { success?: unknown } | null; error?: unknown };
  return !error && data?.success === true;
}

/** Signs out; resolves false when neither the auth client nor the server confirmed the sign-out. */
export async function signOut(mode: AuthMode): Promise<boolean> {
  if (mode === "neon") {
    try {
      const c = await neonClient();
      if (signOutConfirmed(await c.signOut())) return true;
    } catch {
      // fall through to server-side sign-out
    }
  }
  const res = await fetch("/api/me/sign-out", { method: "POST" }).catch(() => null);
  return Boolean(res?.ok);
}
