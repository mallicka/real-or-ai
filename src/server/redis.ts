import type { Redis } from "@upstash/redis";
import { env } from "./env";

/**
 * Lazy Upstash Redis client. Accepts the Vercel Marketplace names (KV_REST_API_*) and the
 * Upstash names (UPSTASH_REDIS_REST_*). Returns null when not configured.
 */
type Holder = { client?: Redis | null; override?: Redis | null; failedUntil?: number };
const g = globalThis as unknown as { __roaiRedis?: Holder };
const holder: Holder = (g.__roaiRedis ??= {});

export function redisConfig(): { url: string; token: string } | null {
  const url = env("KV_REST_API_URL") ?? env("UPSTASH_REDIS_REST_URL");
  const token = env("KV_REST_API_TOKEN") ?? env("UPSTASH_REDIS_REST_TOKEN");
  return url && token ? { url, token } : null;
}

/** Tests inject a fake (or null to force the fallback path). */
export function setRedisForTests(client: Redis | null | undefined) {
  holder.override = client;
  holder.failedUntil = undefined;
}

/** `ignoreBackoff` returns the client even during the post-error fallback window. */
export async function getRedis(opts?: { ignoreBackoff?: boolean }): Promise<Redis | null> {
  if (holder.override !== undefined) return holder.override;
  if (!opts?.ignoreBackoff && holder.failedUntil && Date.now() < holder.failedUntil) return null;
  if (holder.client === undefined) {
    const cfg = redisConfig();
    if (!cfg) {
      holder.client = null;
    } else {
      const { Redis } = await import("@upstash/redis");
      holder.client = new Redis({ url: cfg.url, token: cfg.token, retry: { retries: 1 } });
    }
  }
  return holder.client;
}

/** After a Redis error, skip Redis for a short time so requests fall back fast. */
export function markRedisFailed(err: unknown) {
  holder.failedUntil = Date.now() + 30_000;
  console.warn("[redis] error, falling back for 30s:", err instanceof Error ? err.message : err);
}

/** Runs fn against Redis, or returns undefined if Redis is absent or fails. */
export async function withRedis<T>(fn: (r: Redis) => Promise<T>): Promise<T | undefined> {
  const r = await getRedis();
  if (!r) return undefined;
  try {
    return await fn(r);
  } catch (err) {
    if (holder.override === undefined) markRedisFailed(err);
    else console.warn("[redis:test] error", err);
    return undefined;
  }
}
