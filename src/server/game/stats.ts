import { and, desc, eq, isNull } from "drizzle-orm";
import type { StatsDTO } from "@/lib/api-types";
import { getDb, schema, type DB } from "../db";
import type { Identity } from "./play";
import { utcDate } from "./rules";
import { computeStats } from "./streaks";

const { plays, dailyPuzzles } = schema;

export async function getStats(ident: Identity, now = Date.now(), dbArg?: DB): Promise<StatsDTO> {
  const db = dbArg ?? (await getDb());
  const w = ident.userId
    ? eq(plays.userId, ident.userId)
    : ident.anonId
      ? and(eq(plays.anonId, ident.anonId), isNull(plays.userId))
      : undefined;
  const rows = w
    ? await db
        .select({
          date: dailyPuzzles.puzzleDate,
          number: dailyPuzzles.puzzleNumber,
          status: plays.status,
          score: plays.score,
          durationMs: plays.durationMs,
          shareId: plays.shareId,
          flags: plays.flags,
        })
        .from(plays)
        .innerJoin(dailyPuzzles, eq(dailyPuzzles.id, plays.puzzleId))
        .where(w)
        .orderBy(desc(dailyPuzzles.puzzleDate))
    : [];
  const mine = rows.filter((r) => !r.flags.includes("merged_conflict"));
  const done = mine.filter((r) => r.status === "submitted" && r.score !== null && r.durationMs !== null);
  const today = utcDate(now);
  // An in-progress play for today hasn't been "missed" yet; don't count it against completion.
  const started = mine.filter((r) => !(r.status === "in_progress" && r.date === today)).length;
  const stats = computeStats(
    done.map((r) => ({ puzzleDate: r.date, score: r.score!, durationMs: r.durationMs! })),
    started,
    today,
  );
  return {
    ...stats,
    history: done.slice(0, 60).map((r) => ({
      puzzle_date: r.date,
      puzzle_number: r.number,
      score: r.score!,
      duration_ms: r.durationMs!,
      share_id: r.shareId,
    })),
    logged_in: Boolean(ident.userId),
  };
}
