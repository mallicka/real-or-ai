import "server-only";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { getDb, schema, type DB } from "./db";
import { imageUrl } from "./env";
import { invalidatePuzzleCache } from "./game/puzzle";
import { addDays, utcDate } from "./game/rules";
import { ensureScheduled, poolDaysRemaining, unscheduleDay } from "./game/scheduler";
import { clearAggregateCache, dropBoard, rebuildBoard } from "./leaderboard/store";
import { getRedis } from "./redis";

const { images, imageReports, puzzleItems, dailyPuzzles, auditLog, plays } = schema;

async function audit(db: DB, actor: string, action: string, target: string, details: Record<string, unknown> = {}) {
  await db.insert(auditLog).values({ actor, action, target, details });
}

export async function listReports(status: "open" | "all" = "open", dbArg?: DB) {
  const db = dbArg ?? (await getDb());
  const rows = await db
    .select({
      id: imageReports.id,
      reason: imageReports.reason,
      details: imageReports.details,
      contactEmail: imageReports.contactEmail,
      status: imageReports.status,
      createdAt: imageReports.createdAt,
      imageId: images.id,
      publicId: images.publicId,
      label: images.label,
      imageStatus: images.status,
      source: images.source,
    })
    .from(imageReports)
    .leftJoin(images, eq(images.id, imageReports.imageId))
    .where(status === "open" ? eq(imageReports.status, "open") : undefined)
    .orderBy(desc(imageReports.createdAt))
    .limit(200);
  return rows.map((r) => ({ ...r, url: r.publicId ? imageUrl(r.publicId) : null }));
}

/**
 * Retires an image. Future puzzles containing it are unscheduled (and refilled later);
 * on a live or past puzzle the item is voided: everyone's guess on it counts as correct,
 * scores are recomputed and the board is rebuilt.
 */
export async function retireImage(imageId: string, actor: string, dbArg?: DB) {
  const db = dbArg ?? (await getDb());
  const [img] = await db.select().from(images).where(eq(images.id, imageId)).limit(1);
  if (!img) return { ok: false as const };
  // Status and its scoring effect (unschedule or void) commit together, so a failure leaves
  // the image un-retired and the whole retirement retryable. Cache/board refreshes follow.
  const { slot, effect } = await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as DB;
    // Lock order matches unscheduleDay (puzzle, then images): image status is updated last.
    const retire = () => tx.update(images).set({ status: "retired" }).where(eq(images.id, imageId));
    const [slot] = await tx
      .select({ puzzleId: puzzleItems.puzzleId, position: puzzleItems.position, date: dailyPuzzles.puzzleDate })
      .from(puzzleItems)
      .innerJoin(dailyPuzzles, eq(dailyPuzzles.id, puzzleItems.puzzleId))
      .where(eq(puzzleItems.imageId, imageId))
      .limit(1);
    if (!slot) {
      await retire();
      return { slot, effect: "none" as const };
    }
    if (slot.date > utcDate() && (await unscheduleDay(slot.date, tx))) {
      await retire();
      return { slot, effect: "unscheduled" as const };
    }
    await voidItem(tx, slot.puzzleId, slot.position);
    await retire();
    return { slot, effect: "voided" as const };
  });
  let boardRebuilt: boolean | null = null;
  if (effect === "voided") {
    invalidatePuzzleCache(slot.date);
    clearAggregateCache();
    boardRebuilt = await refreshBoardAfterVoid(slot.date, db);
  }
  await audit(db, actor, "retire_image", imageId, { effect, date: slot?.date ?? null, board_rebuilt: boardRebuilt });
  return { ok: true as const, effect, boardRebuilt };
}

/**
 * Voiding changes scores but not board membership, so a Redis board that failed to rebuild
 * would still pass the member-count freshness check with stale scores. On failure, drop
 * the Redis board so reads fall back to Postgres (and repair it later).
 */
async function refreshBoardAfterVoid(date: string, db: DB): Promise<boolean> {
  try {
    const r = await rebuildBoard(date, db);
    if (r.published === true) return true;
    // null means rebuildBoard skipped Redis; only fine if Redis isn't configured at all
    // (not merely in error backoff, which would leave the old board's stale scores).
    if (r.published === null && !(await getRedis({ ignoreBackoff: true }))) return true;
  } catch (err) {
    console.error("[admin] leaderboard rebuild after void threw:", err instanceof Error ? err.message : err);
  }
  const dropped = await dropBoard(date);
  console.error(
    `[admin] leaderboard rebuild for ${date} failed after voiding an item; ` +
      (dropped ? "dropped the Redis board, reads use Postgres." : "could not drop the Redis board, it may serve stale scores."),
  );
  return false;
}

async function voidItem(db: DB, puzzleId: string, position: number) {
  await db.transaction(async (tx) => {
    // Conflicts with the share lock a finalizing submission takes on the puzzle: a
    // submission committed first is recomputed below; one committing later reads voided=true.
    await tx.select({ id: dailyPuzzles.id }).from(dailyPuzzles).where(eq(dailyPuzzles.id, puzzleId)).for("no key update");
    await tx
      .update(puzzleItems)
      .set({ voided: true })
      .where(and(eq(puzzleItems.puzzleId, puzzleId), eq(puzzleItems.position, position)));
    await tx.execute(sql`
      update plays p set score = s.score
      from (
        select a.play_id, count(*) filter (where a.correct or pi.voided)::smallint as score
        from play_answers a
        join plays q on q.id = a.play_id
        join puzzle_items pi on pi.puzzle_id = q.puzzle_id and pi.position = a.position
        where q.puzzle_id = ${puzzleId} and q.status = 'submitted'
        group by a.play_id
      ) s
      where p.id = s.play_id`);
  });
}

export async function resolveReport(reportId: string, action: "keep" | "retire", actor: string, dbArg?: DB) {
  const db = dbArg ?? (await getDb());
  const [r] = await db.select().from(imageReports).where(eq(imageReports.id, reportId)).limit(1);
  if (!r) return { ok: false as const };
  const retire = action === "retire" && r.imageId !== null;
  if (retire) await retireImage(r.imageId!, actor, db);
  await db
    .update(imageReports)
    .set({
      status: retire ? "resolved_removed" : "resolved_kept",
      resolvedAt: new Date(),
      resolvedBy: actor,
    })
    .where(retire ? eq(imageReports.imageId, r.imageId!) : eq(imageReports.id, reportId));
  await audit(db, actor, `report_${action}`, reportId);
  return { ok: true as const };
}

/** Admin-only schedule view (includes labels; never send to non-admins). */
export async function scheduleOverview(days = 14, dbArg?: DB) {
  const db = dbArg ?? (await getDb());
  const today = utcDate();
  const puzzles = await db
    .select()
    .from(dailyPuzzles)
    .where(and(gte(dailyPuzzles.puzzleDate, addDays(today, -1)), lte(dailyPuzzles.puzzleDate, addDays(today, days))))
    .orderBy(asc(dailyPuzzles.puzzleDate));
  const ids = puzzles.map((p) => p.id);
  const items = ids.length
    ? await db
        .select({
          puzzleId: puzzleItems.puzzleId,
          position: puzzleItems.position,
          voided: puzzleItems.voided,
          imageId: images.id,
          publicId: images.publicId,
          label: images.label,
          source: images.source,
          status: images.status,
        })
        .from(puzzleItems)
        .innerJoin(images, eq(images.id, puzzleItems.imageId))
        .where(inArray(puzzleItems.puzzleId, ids))
        .orderBy(asc(puzzleItems.position))
    : [];
  const counts = ids.length
    ? await db
        .select({ puzzleId: plays.puzzleId, n: sql<number>`count(*)::int` })
        .from(plays)
        .where(inArray(plays.puzzleId, ids))
        .groupBy(plays.puzzleId)
    : [];
  const pool = await poolDaysRemaining(db);
  return {
    pool,
    puzzles: puzzles.map((p) => ({
      id: p.id,
      date: p.puzzleDate,
      number: p.puzzleNumber,
      plays: counts.find((c) => c.puzzleId === p.id)?.n ?? 0,
      items: items.filter((i) => i.puzzleId === p.id).map((i) => ({ ...i, url: imageUrl(i.publicId) })),
    })),
  };
}

export async function adminEnsureScheduled(days: number, actor: string, dbArg?: DB) {
  const db = dbArg ?? (await getDb());
  const r = await ensureScheduled(days, utcDate(), db);
  await audit(db, actor, "ensure_scheduled", String(days), { results: r });
  return r;
}

export async function adminUnschedule(date: string, actor: string, dbArg?: DB) {
  const db = dbArg ?? (await getDb());
  const ok = await unscheduleDay(date, db);
  if (ok) await audit(db, actor, "unschedule_day", date);
  return ok;
}
