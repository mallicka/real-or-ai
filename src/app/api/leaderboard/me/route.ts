import { connection, type NextRequest } from "next/server";
import type { MyRankDTO, NotRankedReason } from "@/lib/api-types";
import { getDb } from "@/server/db";
import { databaseConfigured } from "@/server/env";
import { findPlay, handleFor } from "@/server/game/play";
import { loadPuzzle } from "@/server/game/puzzle";
import { INELIGIBLE_FLAGS, isValidDate, utcDate } from "@/server/game/rules";
import { error, handleError, json } from "@/server/http";
import { getIdentity } from "@/server/identity";
import { rankOf } from "@/server/leaderboard/store";

export async function GET(req: NextRequest) {
  await connection();
  const date = req.nextUrl.searchParams.get("date") ?? utcDate();
  if (!isValidDate(date)) return error("bad_date", 400);
  if (!databaseConfigured()) return json<MyRankDTO>({ played: false });
  try {
    const ident = await getIdentity();
    const db = await getDb();
    const p = await loadPuzzle(date, db);
    const play = p ? await findPlay(db, p.id, ident) : null;
    if (!p || !play) return json<MyRankDTO>({ played: false });
    const complete = play.status === "submitted";
    const reason = (INELIGIBLE_FLAGS.find((f) => play.flags.includes(f)) ?? null) as NotRankedReason | null;
    const eligible = complete && play.leaderboardEligible && !reason;
    const { rank, total } = await rankOf(date, play.id, db);
    return json<MyRankDTO>({
      played: true,
      complete,
      eligible,
      not_ranked_reason: complete && !eligible ? (reason ?? "moderated") : null,
      rank: eligible ? rank : null,
      total_players: total,
      score: complete ? play.score : null,
      duration_ms: complete ? play.durationMs : null,
      handle: await handleFor(db, play),
    });
  } catch (err) {
    return handleError(err, "leaderboard/me");
  }
}
