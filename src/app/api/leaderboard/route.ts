import { connection, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import type { LeaderboardDTO } from "@/lib/api-types";
import { getDb, schema } from "@/server/db";
import { databaseConfigured } from "@/server/env";
import { graceEndMs, isValidDate, utcDate } from "@/server/game/rules";
import { error, handleError, json } from "@/server/http";
import { boardAggregates, topEntries } from "@/server/leaderboard/store";

export async function GET(req: NextRequest) {
  await connection();
  const today = utcDate();
  const date = req.nextUrl.searchParams.get("date") ?? today;
  const limit = Math.min(100, Math.max(1, Math.floor(Number(req.nextUrl.searchParams.get("limit") ?? 100)) || 100));
  if (!isValidDate(date) || date > today) return error("bad_date", 400);
  const empty: LeaderboardDTO = { puzzle_date: date, puzzle_number: null, final: false, total_players: 0, mean_score: null, histogram: Array(11).fill(0), entries: [] };
  if (!databaseConfigured()) return json(empty);
  try {
    const db = await getDb();
    const [p] = await db.select().from(schema.dailyPuzzles).where(eq(schema.dailyPuzzles.puzzleDate, date)).limit(1);
    if (!p) return json(empty);
    const [{ entries, total }, agg] = await Promise.all([topEntries(date, limit), boardAggregates(date)]);
    const final = Date.now() >= graceEndMs(date);
    const body: LeaderboardDTO = {
      puzzle_date: date,
      puzzle_number: p.puzzleNumber,
      final,
      total_players: total,
      mean_score: agg.mean,
      histogram: agg.histogram,
      entries: entries.map((e) => ({ rank: e.rank, handle: e.handle, score: e.score, duration_ms: e.durationMs })),
    };
    return json(body, {
      headers: { "Cache-Control": final ? "public, s-maxage=3600, stale-while-revalidate=86400" : "public, s-maxage=15, stale-while-revalidate=60" },
    });
  } catch (err) {
    return handleError(err, "leaderboard");
  }
}
