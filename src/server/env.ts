import { createHash } from "node:crypto";

/** Thin, lazy env access. Nothing here throws at import time. */

export function env(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === "" ? undefined : v;
}

export const isProduction = () => process.env.NODE_ENV === "production";
export const isVercel = () => Boolean(env("VERCEL"));
export const isTest = () => process.env.NODE_ENV === "test" || Boolean(env("VITEST"));

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type SecretName = "PLAY_TOKEN_SECRET" | "ANON_COOKIE_SECRET" | "IP_HASH_SECRET";

const warned = new Set<string>();

/**
 * Returns a secret. In production a missing secret fails closed (throws ConfigError).
 * Elsewhere a deterministic, clearly dev-only secret is derived so local dev and tests
 * work without configuration.
 */
export function secret(name: SecretName): string {
  const v = env(name);
  if (v) return v;
  if (isProduction() && !allowDevSecrets()) {
    throw new ConfigError(`${name} is not configured`);
  }
  if (!warned.has(name) && !isTest()) {
    warned.add(name);
    console.warn(`[real-or-ai] ${name} not set; using an insecure dev-only secret.`);
  }
  return createHash("sha256").update(`real-or-ai-dev-only:${name}`).digest("hex");
}

/**
 * A local `next build && next start` (never on Vercel) may use dev secrets when
 * explicitly opted into via LOCAL_PGLITE_DIR or DEV_AUTH, so the production bundle can be
 * smoke-tested locally.
 */
function allowDevSecrets(): boolean {
  return !isVercel() && (Boolean(env("LOCAL_PGLITE_DIR")) || env("DEV_AUTH") === "true");
}

export function cronSecret(): string | undefined {
  return env("CRON_SECRET");
}

export function siteUrl(): string {
  const explicit = env("NEXT_PUBLIC_SITE_URL");
  if (explicit) return explicit.replace(/\/+$/, "");
  const prod = env("VERCEL_PROJECT_PRODUCTION_URL");
  if (prod) return `https://${prod}`;
  const vercelUrl = env("VERCEL_URL");
  if (vercelUrl) return `https://${vercelUrl}`;
  return `http://localhost:${env("PORT") ?? "3000"}`;
}

/** Hostname used in share text, e.g. "realorai.app". */
export function siteHost(): string {
  try {
    return new URL(siteUrl()).host;
  } catch {
    return "localhost:3000";
  }
}

/** Local dev placeholder images are served by a dev-only route. */
export const DEV_IMAGE_BASE = "/dev-images";

export function imageCdnBase(): string {
  const v = env("IMAGE_CDN_BASE");
  if (v) return v.replace(/\/+$/, "");
  return DEV_IMAGE_BASE;
}

export function imageUrl(publicId: string): string {
  return `${imageCdnBase()}/img/${publicId}.webp`;
}

/** Shown in place of a voided/removed image. */
export const REMOVED_IMAGE_URL = "/removed.svg";

export function adminEmails(): string[] {
  return (env("ADMIN_EMAILS") ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return adminEmails().includes(email.toLowerCase());
}

/** Neon Managed Better Auth is configured. */
export function neonAuthConfigured(): boolean {
  return Boolean(env("NEON_AUTH_BASE_URL"));
}

/**
 * Dev-only fake auth (fixed code, logged to the console). Requires DEV_AUTH=true and is
 * hard-disabled on Vercel and whenever Neon Auth is configured.
 */
export function devAuthEnabled(): boolean {
  if (isVercel()) return false;
  if (neonAuthConfigured()) return false;
  return env("DEV_AUTH") === "true";
}

export type AuthMode = "neon" | "dev" | "unavailable";

export function authMode(): AuthMode {
  if (neonAuthConfigured()) return "neon";
  if (devAuthEnabled()) return "dev";
  return "unavailable";
}

export function pgliteDir(): string | undefined {
  if (isVercel()) return undefined;
  return env("LOCAL_PGLITE_DIR");
}

export function databaseConfigured(): boolean {
  return Boolean(env("DATABASE_URL")) || pgliteDir() !== undefined;
}

export function scheduleAheadDays(): number {
  const n = Number(env("SCHEDULE_AHEAD_DAYS") ?? "7");
  return Number.isFinite(n) && n >= 0 && n <= 60 ? Math.floor(n) : 7;
}

export function launchDate(): string | undefined {
  const v = env("LAUNCH_DATE");
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v ? v : undefined;
}
