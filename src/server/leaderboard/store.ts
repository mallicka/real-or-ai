import { and, eq, sql } from "drizzle-orm";
import { getDb, rowsOf, schema, type DB } from "../db";
import { withRedis } from "../redis";
import { closesAtMs, dayStartMs, utcDate } from "../game/rules";
import { decodeScore, encodeScore } from "./encoding";

const { plays, dailyPuzzles } = schema;

const TTL_SEC = 8 * 86_400;
const lbKey = (date: string) => `lb:${date}`;
const nameKey = (date: string) => `lbname:${date}`;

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
    order by p.score desc, p.duration_ms asc, p.submitted_at asc, p.id asc
    ${limit === null ? sql`` : sql`limit ${limit}`}`);
  return rowsOf<{ id: string; score: number; duration_ms: number; submitted_at: string | Date; handle: string }>(res).map((r) => ({
    id: r.id,
    score: Number(r.score),
    durationMs: Number(r.duration_ms),
    submittedAt: new Date(r.submitted_at),
    handle: r.handle,
  }));
}

async function pgCount(db: DB, pid: string): Promise<number> {
  const res = await db.execute(
    sql`select count(*)::int as n from plays where puzzle_id = ${pid} and status = 'submitted' and leaderboard_eligible`,
  );
  return Number(rowsOf<{ n: number }>(res)[0]?.n ?? 0);
}

async function pgRank(db: DB, pid: string, playId: string): Promise<number | null> {
  const res = await db.execute(sql`
    with me as (
      select score, duration_ms, submitted_at, id from plays
      where id = ${playId} and puzzle_id = ${pid} and status = 'submitted' and leaderboard_eligible
    )
    select (select count(*)::int from plays p, me
      where p.puzzle_id = ${pid} and p.status = 'submitted' and p.leaderboard_eligible
        and (p.score > me.score
          or (p.score = me.score and p.duration_ms < me.duration_ms)
          or (p.score = me.score and p.duration_ms = me.duration_ms and p.submitted_at < me.submitted_at)
          or (p.score = me.score and p.duration_ms = me.duration_ms and p.submitted_at = me.submitted_at and p.id < me.id))
    ) + 1 as rank from me`);
  const row = rowsOf<{ rank: number }>(res)[0];
  return row ? Number(row.rank) : null;
}

/** Rebuilds the Redis board for a day from Postgres. */
export async function rebuildBoard(date: string, dbArg?: DB): Promise<number> {
  const all = await eligiblePlaysFromPg(date, null, dbArg);
  await withRedis(async (r) => {
    await r.del(lbKey(date), nameKey(date));
    for (let i = 0; i < all.length; i += 500) {
      const chunk = all.slice(i, i + 500);
      const tx = r.multi();
      const [first, ...rest] = chunk.map((p) => ({ score: compositeFor(p, date), member: p.id }));
      tx.zadd(lbKey(date), first, ...rest);
      tx.hset(nameKey(date), Object.fromEntries(chunk.map((p) => [p.id, p.handle])));
      await tx.exec();
    }
    if (all.length) {
      await r.expire(lbKey(date), TTL_SEC);
      await r.expire(nameKey(date), TTL_SEC);
    }
  });
  return all.length;
}

/** Live boards (today, recent past) use Redis when available; old days read Postgres. */
function redisEligibleDate(date: string): boolean {
  return Date.now() - closesAtMs(date) < 2 * 86_400_000 && date <= utcDate();
}

export async function topEntries(date: string, limit = 100, dbArg?: DB): Promise<{ entries: BoardEntry[]; total: number }> {
  const db = dbArg ?? (await getDb());
  if (redisEligibleDate(date)) {
    const viaRedis = await withRedis(async (r) => {
      let total = await r.zcard(lbKey(date));
      if (total === 0) {
        // Redis may have been flushed: rebuild once from Postgres if PG has entries.
        const pid = await puzzleIdFor(db, date);
        if (!pid || (await pgCount(db, pid)) === 0) return { entries: [], total: 0 };
        total = await rebuildBoard(date, db);
      }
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
    if (viaRedis) return viaRedis;
  }
  const pid = await puzzleIdFor(db, date);
  if (!pid) return { entries: [], total: 0 };
  const [rows, total] = await Promise.all([eligiblePlaysFromPg(date, limit, db), pgCount(db, pid)]);
  return {
    total,
    entries: rows.map((p, i) => ({ rank: i + 1, playId: p.id, handle: p.handle, score: p.score, durationMs: p.durationMs })),
  };
}

export async function rankOf(date: string, playId: string, dbArg?: DB): Promise<{ rank: number | null; total: number }> {
  const db = dbArg ?? (await getDb());
  if (redisEligibleDate(date)) {
    const viaRedis = await withRedis(async (r) => {
      const [rank, total] = await Promise.all([r.zrevrank(lbKey(date), playId), r.zcard(lbKey(date))]);
      if (total === 0) return undefined; // possibly flushed: use PG
      return { rank: rank === null ? null : rank + 1, total };
    });
    if (viaRedis) return viaRedis;
  }
  const pid = await puzzleIdFor(db, date);
  if (!pid) return { rank: null, total: 0 };
  const [rank, total] = await Promise.all([pgRank(db, pid, playId), pgCount(db, pid)]);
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
