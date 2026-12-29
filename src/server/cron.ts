import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { getDb, rowsOf, schema, type DB } from "./db";
import { scheduleAheadDays } from "./env";
import { addDays, graceEndMs, utcDate } from "./game/rules";
import { ensureScheduled, poolDaysRemaining, type ScheduleOutcome } from "./game/scheduler";
import { rebuildBoard } from "./leaderboard/store";

const { dailyPuzzles, appMeta } = schema;

export type CronReport = {
  ok: boolean;
  date: string;
  scheduled: ScheduleOutcome[];
  expired: number;
  rebuilt: number;
  pool_days: number;
  alerts: string[];
};

/** Daily maintenance. Every step is idempotent; correctness never depends on it running. */
export async function runDailyCron(now = Date.now(), dbArg?: DB): Promise<CronReport> {
  const db = dbArg ?? (await getDb());
  const today = utcDate(now);
  const yesterday = addDays(today, -1);
  const alerts: string[] = [];

  const scheduled = await ensureScheduled(scheduleAheadDays(), today, db);
  const missing = scheduled.filter((s) => s.status === "insufficient_pool").map((s) => s.date);
  if (missing.length) alerts.push(`unscheduled days from ${missing[0]}: approved pool too small`);

  await db
    .update(dailyPuzzles)
    .set({ status: "live", publishedAt: sql`coalesce(${dailyPuzzles.publishedAt}, now())` })
    .where(eq(dailyPuzzles.puzzleDate, today));
  await db
    .update(dailyPuzzles)
    .set({ status: "archived" })
    .where(and(lt(dailyPuzzles.puzzleDate, today), inArray(dailyPuzzles.status, ["scheduled", "live"])));
  // Not gated on newly archived rows: a retry after a partial run must still clean up.
  await db.execute(sql`
    update images set status = 'used'
    where status = 'scheduled' and id in (
      select image_id from puzzle_items where puzzle_id in (
        select id from daily_puzzles where puzzle_date < ${today}))`);

  // Expire in-progress plays whose grace window has passed (yesterday's only once its
  // grace has ended; older days always).
  const lastClosed = now >= graceEndMs(yesterday) ? yesterday : addDays(yesterday, -1);
  const res = await db.execute(sql`
    update plays set status = 'expired'
    where status = 'in_progress' and puzzle_id in (
      select id from daily_puzzles where puzzle_date <= ${lastClosed})
    returning id`);
  const expired = rowsOf(res).length;

  // Privacy: hashed IP/UA metadata is kept for 30 days only.
  await db.execute(sql`
    update plays set ip_hash = null, ua_hash = null
    where (ip_hash is not null or ua_hash is not null) and started_at < now() - interval '30 days'`);

  const board = await rebuildBoard(yesterday, db);
  const rebuilt = board.count;
  if (board.published === false) alerts.push(`leaderboard rebuild for ${yesterday} failed to publish to Redis`);
  const pool = await poolDaysRemaining(db);
  if (pool.days < 10) alerts.push(`approved pool covers only ${pool.days} more days (real=${pool.real}, ai=${pool.ai})`);

  await db
    .insert(appMeta)
    .values({ key: "cron:last_ok", value: new Date(now).toISOString() })
    .onConflictDoUpdate({ target: appMeta.key, set: { value: new Date(now).toISOString(), updatedAt: new Date() } });

  for (const a of alerts) console.warn(`[cron] ALERT ${a}`);
  return { ok: true, date: today, scheduled, expired, rebuilt, pool_days: pool.days, alerts };
}

export async function cronHeartbeat(dbArg?: DB): Promise<string | null> {
  const db = dbArg ?? (await getDb());
  const [r] = await db.select().from(appMeta).where(eq(appMeta.key, "cron:last_ok")).limit(1);
  return r?.value ?? null;
}
