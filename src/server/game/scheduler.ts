import { and, asc, eq, inArray, min, sql } from "drizzle-orm";
import { getDb, isUniqueViolation, schema, type DB } from "../db";
import { launchDate } from "../env";
import { addDays, InsufficientPoolError, puzzleNumber, selectDay, utcDate, type Label } from "./rules";

const { images, dailyPuzzles, puzzleItems } = schema;

/** A picked image stopped being approved (e.g. retired) before the puzzle committed. */
class PoolChangedError extends Error {
  constructor() {
    super("approved pool changed while scheduling");
  }
}

export type ScheduleOutcome =
  | { date: string; status: "exists" }
  | { date: string; status: "created"; puzzleNumber: number }
  | { date: string; status: "insufficient_pool"; real: number; ai: number };

async function resolveLaunch(db: DB, date: string): Promise<string> {
  const env = launchDate();
  if (env) return env;
  const [row] = await db.select({ d: min(dailyPuzzles.puzzleDate) }).from(dailyPuzzles);
  const earliest = row?.d ?? null;
  return earliest && earliest < date ? earliest : date;
}

/**
 * Idempotently creates the puzzle for `date`: exactly 5 real + 5 AI approved images in a
 * CSPRNG-shuffled order. Unique constraints (puzzle_date, image_id) make concurrent runs
 * safe: the loser rolls back and sees "exists".
 */
export async function scheduleDay(date: string, dbArg?: DB): Promise<ScheduleOutcome> {
  const db = dbArg ?? (await getDb());
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const existing = await tx
          .select({ id: dailyPuzzles.id })
          .from(dailyPuzzles)
          .where(eq(dailyPuzzles.puzzleDate, date))
          .limit(1);
        if (existing.length) return { date, status: "exists" as const };

        const pool = await tx
          .select({ id: images.id, label: images.label })
          .from(images)
          .where(eq(images.status, "approved"));
        let picked: { id: string; label: Label }[];
        try {
          picked = selectDay(pool);
        } catch (e) {
          if (e instanceof InsufficientPoolError) {
            return { date, status: "insufficient_pool" as const, real: e.real, ai: e.ai };
          }
          throw e;
        }
        const launch = await resolveLaunch(tx as unknown as DB, date);
        const number = puzzleNumber(date, launch);
        const inserted = await tx
          .insert(dailyPuzzles)
          .values({ puzzleDate: date, puzzleNumber: number })
          .onConflictDoNothing()
          .returning({ id: dailyPuzzles.id });
        if (!inserted.length) return { date, status: "exists" as const };
        const puzzleId = inserted[0].id;
        await tx.insert(puzzleItems).values(picked.map((p, position) => ({ puzzleId, position, imageId: p.id })));
        const ids = picked.map((p) => p.id);
        const claimed = await tx
          .update(images)
          .set({ status: "scheduled", usedOn: date })
          .where(and(inArray(images.id, ids), eq(images.status, "approved")))
          .returning({ id: images.id });
        // Row locks make this re-check status after any concurrent retirement commits.
        if (claimed.length !== ids.length) throw new PoolChangedError();
        return { date, status: "created" as const, puzzleNumber: number };
      });
    } catch (err) {
      // Another scheduler grabbed one of our images or the date: retry with a fresh pool.
      if ((isUniqueViolation(err) || err instanceof PoolChangedError) && attempt < 2) continue;
      throw err;
    }
  }
  return { date, status: "exists" };
}

/** Schedules `today .. today+days` (inclusive). Stops at the first empty pool. */
export async function ensureScheduled(days: number, from = utcDate(), dbArg?: DB): Promise<ScheduleOutcome[]> {
  const out: ScheduleOutcome[] = [];
  for (let i = 0; i <= days; i++) {
    const r = await scheduleDay(addDays(from, i), dbArg);
    out.push(r);
    if (r.status === "insufficient_pool") break;
  }
  return out;
}

/** Remaining approved pool in whole days (min over labels). */
export async function poolDaysRemaining(dbArg?: DB): Promise<{ real: number; ai: number; days: number }> {
  const db = dbArg ?? (await getDb());
  const rows = await db
    .select({ label: images.label, n: sql<number>`count(*)::int` })
    .from(images)
    .where(eq(images.status, "approved"))
    .groupBy(images.label);
  const real = rows.find((r) => r.label === "real")?.n ?? 0;
  const ai = rows.find((r) => r.label === "ai")?.n ?? 0;
  return { real, ai, days: Math.floor(Math.min(real / 5, ai / 5)) };
}

/** Removes a future, unplayed puzzle and returns its images to the approved pool. */
export async function unscheduleDay(date: string, dbArg?: DB): Promise<boolean> {
  const db = dbArg ?? (await getDb());
  if (date <= utcDate()) return false;
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(dailyPuzzles).where(eq(dailyPuzzles.puzzleDate, date)).limit(1);
    if (!p) return false;
    const played = await tx.execute(sql`select 1 from plays where puzzle_id = ${p.id} limit 1`);
    if ((played as { rows?: unknown[] }).rows?.length || (Array.isArray(played) && played.length)) return false;
    const items = await tx
      .select({ imageId: puzzleItems.imageId })
      .from(puzzleItems)
      .where(eq(puzzleItems.puzzleId, p.id))
      .orderBy(asc(puzzleItems.position));
    // A concurrent unschedule may already have removed the row (and a new schedule may have
    // claimed the released images): touch nothing if this call deleted nothing.
    const deleted = await tx.delete(dailyPuzzles).where(eq(dailyPuzzles.id, p.id)).returning({ id: dailyPuzzles.id });
    if (!deleted.length) return false;
    const ids = items.map((i) => i.imageId);
    if (ids.length) {
      await tx
        .update(images)
        .set({ status: "approved", usedOn: null })
        .where(and(inArray(images.id, ids), eq(images.status, "scheduled")));
    }
    return true;
  });
}
