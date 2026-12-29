import { and, eq, sql } from "drizzle-orm";
import { getDb, rowsOf, schema, type DB } from "../db";
import type { Redis } from "@upstash/redis";
import { getRedis, withRedis } from "../redis";
import { closesAtMs, dayStartMs, utcDate } from "../game/rules";
import { decodeScore, encodeScore } from "./encoding";

const { plays, dailyPuzzles } = schema;

const TTL_SEC = 8 * 86_400;
/**
 * Bump KEY_VERSION whenever the composite score encoding (./encoding) or the hash layout
 * changes: boards written in an older format are then ignored (and expire via TTL) instead
 * of being decoded wrongly, and reads fall back to Postgres until the new board is built.
 */
const KEY_VERSION = "v2";
export const lbKey = (date: string) => `lb:${KEY_VERSION}:${date}`;
export const nameKey = (date: string) => `lbname:${KEY_VERSION}:${date}`;

export type BoardPlay = { id: string; score: number; durationMs: number; submittedAt: Date; handle: string };
export type BoardEntry = { rank: number; playId: string; handle: string; score: number; durationMs: number };

export function compositeFor(p: Pick<BoardPlay, "score" | "durationMs" | "submittedAt">, date: string): number {
  return encodeScore(p.score, p.durationMs, p.submittedAt.getTime() - dayStartMs(date));
}

/** Adds an eligible finished play to the live Redis board (no-op without Redis). */
export async function recordPlay(date: string, p: BoardPlay): Promise<void> {
  await withRedis(async (r) => {
    const tx = r.multi();
    tx.zadd(lbKey(date), { score: compositeFor(p, date), member: p.id });
    tx.hset(nameKey(date), { [p.id]: p.handle });
    tx.expire(lbKey(date), TTL_SEC);
    tx.expire(nameKey(date), TTL_SEC);
    await tx.exec();
  });
}

export async function withdrawPlay(date: string, playId: string): Promise<void> {
  await withRedis(async (r) => {
    const tx = r.multi();
    tx.zrem(lbKey(date), playId);
    tx.hdel(nameKey(date), playId);
    await tx.exec();
  });
}

export async function renamePlays(date: string, entries: { id: string; handle: string }[]): Promise<void> {
  if (!entries.length) return;
  await withRedis(async (r) => {
    const exists = await r.exists(nameKey(date));
    if (!exists) return;
    const inBoard = await Promise.all(entries.map((e) => r.zscore(lbKey(date), e.id)));
    const upd = Object.fromEntries(entries.filter((_, i) => inBoard[i] !== null).map((e) => [e.id, e.handle]));
    if (Object.keys(upd).length) await r.hset(nameKey(date), upd);
  });
}

// ---------------------------------------------------------------------------
// Postgres (source of truth / fallback)
// ---------------------------------------------------------------------------
const HANDLE_SQL = sql`coalesce(pr.display_name, pr.handle, ap.handle, 'Player')`;
/** Whole seconds of submit time: the tiebreak granularity of the Redis composite. */
const SUBMIT_SEC_SQL = sql`floor(extract(epoch from p.submitted_at))`;

async function puzzleIdFor(db: DB, date: string): Promise<string | null> {
  const [p] = await db.select({ id: dailyPuzzles.id }).from(dailyPuzzles).where(eq(dailyPuzzles.puzzleDate, date)).limit(1);
  return p?.id ?? null;
}

export async function eligiblePlaysFromPg(date: string, limit: number | null, dbArg?: DB): Promise<BoardPlay[]> {
  const db = dbArg ?? (await getDb());
  const pid = await puzzleIdFor(db, date);
  if (!pid) return [];
  const res = await db.execute(sql`
    select p.id, p.score, p.duration_ms, p.submitted_at, ${HANDLE_SQL} as handle
    from plays p
    left join profiles pr on pr.user_id = p.user_id
    left join anon_players ap on ap.id = p.anon_id
    where p.puzzle_id = ${pid} and p.status = 'submitted' and p.leaderboard_eligible
    order by p.score desc, p.duration_ms asc, ${SUBMIT_SEC_SQL} asc, p.id desc
    ${limit === null ? sql`` : sql`limit ${limit}`}`);
  return rowsOf<{ id: string; score: number; duration_ms: number; submitted_at: string | Date; handle: string }>(res).map((r) => ({
    id: r.id,
    score: Number(r.score),
    durationMs: Number(r.duration_ms),
    submittedAt: new Date(r.submitted_at),
    handle: r.handle,
  }));
}

/**
 * Current handles for the given plays. Redis' name hash can miss a rename (renamePlays is
 * best-effort and a Redis failure there is not retried), so served names come from here.
 */
async function handlesFromPg(db: DB, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const res = await db.execute(sql`
    select p.id, ${HANDLE_SQL} as handle
    from plays p
    left join profiles pr on pr.user_id = p.user_id
    left join anon_players ap on ap.id = p.anon_id
    where p.id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
  return new Map(rowsOf<{ id: string; handle: string }>(res).map((r) => [r.id, r.handle]));
}

async function pgCount(db: DB, pid: string): Promise<number> {
  const res = await db.execute(
    sql`select count(*)::int as n from plays where puzzle_id = ${pid} and status = 'submitted' and leaderboard_eligible`,
  );
  return Number(rowsOf<{ n: number }>(res)[0]?.n ?? 0);
}

async function pgRank(db: DB, pid: string, playId: string): Promise<number | null> {
  // Same order as the Redis composite: score, duration, submit second, then id (desc, like
  // Redis' reverse-lexicographic order for equal scores).
  const res = await db.execute(sql`
    with me as (
      select score, duration_ms, ${SUBMIT_SEC_SQL} as sec, id from plays p
      where id = ${playId} and puzzle_id = ${pid} and status = 'submitted' and leaderboard_eligible
    )
    select (select count(*)::int from plays p, me
      where p.puzzle_id = ${pid} and p.status = 'submitted' and p.leaderboard_eligible
        and (p.score > me.score
          or (p.score = me.score and p.duration_ms < me.duration_ms)
          or (p.score = me.score and p.duration_ms = me.duration_ms and ${SUBMIT_SEC_SQL} < me.sec)
          or (p.score = me.score and p.duration_ms = me.duration_ms and ${SUBMIT_SEC_SQL} = me.sec and p.id > me.id))
    ) + 1 as rank from me`);
  const row = rowsOf<{ rank: number }>(res)[0];
  return row ? Number(row.rank) : null;
}

// ---------------------------------------------------------------------------
// Rebuild: Postgres is the source of truth. Build into temporary keys, publish both keys
// atomically, then reconcile against a fresh Postgres read to pick up plays recorded or
// withdrawn while the snapshot was being built.
// ---------------------------------------------------------------------------
const BATCH = 500;
const TMP_TTL_SEC = 600;

async function publishBoard(r: Redis, date: string, all: BoardPlay[]): Promise<void> {
  const lb = lbKey(date);
  const nm = nameKey(date);
  if (!all.length) {
    await r.del(lb, nm);
    return;
  }
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const tlb = `${lb}:tmp:${tag}`;
  const tnm = `${nm}:tmp:${tag}`;
  try {
    for (let i = 0; i < all.length; i += BATCH) {
      const chunk = all.slice(i, i + BATCH);
      const tx = r.multi();
      const [first, ...rest] = chunk.map((p) => ({ score: compositeFor(p, date), member: p.id }));
      tx.zadd(tlb, first, ...rest);
      tx.hset(tnm, Object.fromEntries(chunk.map((p) => [p.id, p.handle])));
      tx.expire(tlb, TMP_TTL_SEC);
      tx.expire(tnm, TMP_TTL_SEC);
      await tx.exec();
    }
    const tx = r.multi();
    tx.rename(tlb, lb);
    tx.rename(tnm, nm);
    tx.expire(lb, TTL_SEC);
    tx.expire(nm, TTL_SEC);
    await tx.exec();
  } catch (err) {
    await r.del(tlb, tnm).catch(() => undefined);
    throw err;
  }
}

/** Makes the live board match `all`: upserts every play, removes members not in it. */
async function reconcileBoard(r: Redis, date: string, all: BoardPlay[]): Promise<void> {
  const lb = lbKey(date);
  const nm = nameKey(date);
  const want = new Set(all.map((p) => p.id));
  const members = (await r.zrange(lb, 0, -1)) as string[];
  const extra = members.map(String).filter((m) => !want.has(m));
  for (let i = 0; i < all.length; i += BATCH) {
    const chunk = all.slice(i, i + BATCH);
    const tx = r.multi();
    const [first, ...rest] = chunk.map((p) => ({ score: compositeFor(p, date), member: p.id }));
    tx.zadd(lb, first, ...rest);
    tx.hset(nm, Object.fromEntries(chunk.map((p) => [p.id, p.handle])));
    tx.expire(lb, TTL_SEC);
    tx.expire(nm, TTL_SEC);
    await tx.exec();
  }
  if (extra.length) {
    const tx = r.multi();
    for (const m of extra) {
      tx.zrem(lb, m);
      tx.hdel(nm, m);
    }
    await tx.exec();
  }
}

/**
 * Rebuilds the Redis board for a day from Postgres. `published` is null when Redis is
 * unavailable, false when publishing failed (the previous board is left untouched).
 */
export async function rebuildBoard(date: string, dbArg?: DB): Promise<{ count: number; published: boolean | null }> {
  const db = dbArg ?? (await getDb());
  const all = await eligiblePlaysFromPg(date, null, db);
  if (!(await getRedis())) return { count: all.length, published: null };
  const ok = await withRedis(async (r) => {
    await publishBoard(r, date, all);
    return true;
  });
  if (!ok) return { count: all.length, published: false };
  const fresh = await eligiblePlaysFromPg(date, null, db);
  const reconciled = await withRedis(async (r) => {
    await reconcileBoard(r, date, fresh);
    return true;
  });
  return { count: fresh.length, published: reconciled === true };
}

/**
 * Deletes the Redis board for a day so reads fall back to Postgres (and repair it later).
 * Returns false if Redis is configured but the delete failed.
 */
export async function dropBoard(date: string): Promise<boolean> {
  // Ignore the error backoff: this usually runs right after a failed Redis write.
  const r = await getRedis({ ignoreBackoff: true });
  if (!r) return true;
  try {
    await r.del(lbKey(date), nameKey(date));
    return true;
  } catch (err) {
    console.warn("[leaderboard] drop failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/** Rebuilds at most once per date per instance every REPAIR_COOLDOWN_MS. */
const REPAIR_COOLDOWN_MS = 30_000;
const repairAt = new Map<string, number>();

async function repairBoard(date: string, db: DB): Promise<void> {
  const last = repairAt.get(date);
  if (last !== undefined && Date.now() - last < REPAIR_COOLDOWN_MS) return;
  // Claim the cooldown before the first await so concurrent callers on this instance skip.
  repairAt.set(date, Date.now());
  if (!(await getRedis())) {
    repairAt.delete(date);
    return;
  }
  try {
    // A failed publish doesn't hold the cooldown; Redis' own failure backoff limits retries.
    if ((await rebuildBoard(date, db)).published !== true) repairAt.delete(date);
  } catch (err) {
    repairAt.delete(date);
    console.warn("[leaderboard] repair failed:", err instanceof Error ? err.message : err);
  }
}

export function resetBoardRepairs() {
  repairAt.clear();
}

/** Live boards (today, recent past) use Redis when available; old days read Postgres. */
function redisEligibleDate(date: string): boolean {
  return Date.now() - closesAtMs(date) < 2 * 86_400_000 && date <= utcDate();
}

/**
 * Top of the board. Redis is used only when its member count matches Postgres; otherwise
 * the answer comes from Postgres and the Redis board is repaired.
 */
export async function topEntries(date: string, limit = 100, dbArg?: DB): Promise<{ entries: BoardEntry[]; total: number }> {
  const db = dbArg ?? (await getDb());
  const pid = await puzzleIdFor(db, date);
  if (!pid) return { entries: [], total: 0 };
  const total = await pgCount(db, pid);
  if (redisEligibleDate(date)) {
    const viaRedis = await withRedis(async (r) => {
      const n = await r.zcard(lbKey(date));
      if (n !== total) return undefined;
      if (n === 0) return { entries: [] as BoardEntry[], total: 0 };
      const raw = (await r.zrange(lbKey(date), 0, limit - 1, { rev: true, withScores: true })) as (string | number)[];
      const ids: string[] = [];
      const scores: number[] = [];
      for (let i = 0; i < raw.length; i += 2) {
        ids.push(String(raw[i]));
        scores.push(Number(raw[i + 1]));
      }
      const names = ids.length ? ((await r.hmget<Record<string, string>>(nameKey(date), ...ids)) ?? {}) : {};
      return {
        total,
        entries: ids.map((id, i) => {
          const d = decodeScore(scores[i]);
          return { rank: i + 1, playId: id, handle: names[id] ?? "Player", score: d.score, durationMs: d.durationMs };
        }),
      };
    });
    if (viaRedis) {
      const current = await handlesFromPg(db, viaRedis.entries.map((e) => e.playId));
      for (const e of viaRedis.entries) e.handle = current.get(e.playId) ?? e.handle;
      return viaRedis;
    }
    await repairBoard(date, db);
  }
  const rows = await eligiblePlaysFromPg(date, limit, db);
  return {
    total,
    entries: rows.map((p, i) => ({ rank: i + 1, playId: p.id, handle: p.handle, score: p.score, durationMs: p.durationMs })),
  };
}

export async function rankOf(date: string, playId: string, dbArg?: DB): Promise<{ rank: number | null; total: number }> {
  const db = dbArg ?? (await getDb());
  const pid = await puzzleIdFor(db, date);
  if (!pid) return { rank: null, total: 0 };
  const total = await pgCount(db, pid);
  let stale = false;
  if (redisEligibleDate(date)) {
    const viaRedis = await withRedis(async (r) => {
      const [rank, n] = await Promise.all([r.zrevrank(lbKey(date), playId), r.zcard(lbKey(date))]);
      if (n !== total) {
        stale = true;
        return undefined;
      }
      // Missing: either not ranked, or a failed write. Postgres decides below.
      return rank === null ? undefined : { rank: rank + 1, total };
    });
    if (viaRedis) return viaRedis;
  }
  const rank = await pgRank(db, pid, playId);
  if (redisEligibleDate(date) && (stale || rank !== null)) await repairBoard(date, db);
  return { rank, total };
}

const aggCache = new Map<string, { at: number; v: { mean: number | null; histogram: number[] } }>();

/** Mean score and histogram for ranked plays (15 s in-process cache). */
export async function boardAggregates(date: string, dbArg?: DB): Promise<{ mean: number | null; histogram: number[] }> {
  const hit = aggCache.get(date);
  if (hit && Date.now() - hit.at < 15_000) return hit.v;
  const db = dbArg ?? (await getDb());
  const histogram = Array.from({ length: 11 }, () => 0);
  const pid = await puzzleIdFor(db, date);
  let mean: number | null = null;
  if (pid) {
    const res = await db
      .select({ score: plays.score, n: sql<number>`count(*)::int` })
      .from(plays)
      .where(and(eq(plays.puzzleId, pid), eq(plays.status, "submitted"), eq(plays.leaderboardEligible, true)))
      .groupBy(plays.score);
    let sum = 0;
    let n = 0;
    for (const r of res) {
      const s = Number(r.score ?? 0);
      histogram[Math.min(10, Math.max(0, s))] += Number(r.n);
      sum += s * Number(r.n);
      n += Number(r.n);
    }
    mean = n ? Math.round((sum / n) * 10) / 10 : null;
  }
  const v = { mean, histogram };
  aggCache.set(date, { at: Date.now(), v });
  return v;
}

export function clearAggregateCache() {
  aggCache.clear();
}
