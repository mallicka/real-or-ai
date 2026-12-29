import { withRedis } from "./redis";

export type LimitRule = { limit: number; windowSec: number };

export const RULES = {
  startIp: { limit: 30, windowSec: 60 },
  guessIp: { limit: 600, windowSec: 60 },
  guessPlay: { limit: 40, windowSec: 60 },
  otpEmail: { limit: 5, windowSec: 3600 },
  otpIp: { limit: 10, windowSec: 3600 },
  reportIp: { limit: 10, windowSec: 3600 },
  claimUser: { limit: 30, windowSec: 60 },
  profileUser: { limit: 10, windowSec: 60 },
} satisfies Record<string, LimitRule>;

export type LimitResult = { ok: boolean; retryAfterSec: number };

// ---------------------------------------------------------------------------
// In-memory sliding-window fallback (per instance)
// ---------------------------------------------------------------------------
const mem = new Map<string, number[]>();
let lastSweep = 0;

export function memoryLimit(key: string, rule: LimitRule, now = Date.now()): LimitResult {
  const windowMs = rule.windowSec * 1000;
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    for (const [k, v] of mem) if (!v.length || v[v.length - 1] < now - 3_600_000) mem.delete(k);
  }
  const hits = (mem.get(key) ?? []).filter((t) => t > now - windowMs);
  if (hits.length >= rule.limit) {
    mem.set(key, hits);
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((hits[0] + windowMs - now) / 1000)) };
  }
  hits.push(now);
  mem.set(key, hits);
  return { ok: true, retryAfterSec: 0 };
}

export function resetMemoryLimits() {
  mem.clear();
}

type Limiter = { limit: (id: string) => Promise<{ success: boolean; reset: number; reason?: string }> };
const limiters = new Map<string, Limiter>();

/** Tests inject a limiter (e.g. one that times out). */
export function setLimiterForTests(name: keyof typeof RULES, l: Limiter | undefined) {
  if (l) limiters.set(name, l);
  else limiters.delete(name);
}

/** Upstash sliding window when Redis is configured, else the in-memory limiter. */
export async function rateLimit(name: keyof typeof RULES, id: string | null | undefined): Promise<LimitResult> {
  if (!id) return { ok: true, retryAfterSec: 0 };
  const rule = RULES[name];
  const key = `${name}:${id}`;
  const viaRedis = await withRedis(async (redis) => {
    let l = limiters.get(name);
    if (!l) {
      const { Ratelimit } = await import("@upstash/ratelimit");
      l = new Ratelimit({
        redis,
        prefix: `rl:${name}`,
        limiter: Ratelimit.slidingWindow(rule.limit, `${rule.windowSec} s`),
        ephemeralCache: new Map(),
        timeout: 1500,
      });
      limiters.set(name, l);
    }
    const r = await l.limit(id);
    // On timeout Upstash allows the request (success: true); use the local limiter instead.
    if (r.reason === "timeout") return undefined;
    return { ok: r.success, retryAfterSec: r.success ? 0 : Math.max(1, Math.ceil((r.reset - Date.now()) / 1000)) };
  });
  return viaRedis ?? memoryLimit(key, rule);
}
