import { connection } from "next/server";
import type { PuzzleStatusDTO } from "@/lib/api-types";
import { databaseConfigured } from "@/server/env";
import { getTodayPuzzle, todayStatusOf } from "@/server/game/puzzle";
import { json } from "@/server/http";

export async function GET() {
  await connection();
  if (!databaseConfigured()) return json<PuzzleStatusDTO>({ status: "unavailable", reason: "no_database" });
  try {
    const p = await getTodayPuzzle();
    return json<PuzzleStatusDTO>(p ? todayStatusOf(p) : { status: "unavailable", reason: "no_puzzle" });
  } catch (err) {
    console.error("[puzzle/today]", err instanceof Error ? err.message : err);
    return json<PuzzleStatusDTO>({ status: "unavailable", reason: "no_puzzle" });
  }
}
