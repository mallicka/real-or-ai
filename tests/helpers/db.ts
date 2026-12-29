import { createPgliteDb, setDbForTests, type DB } from "@/server/db";
import { invalidatePuzzleCache } from "@/server/game/puzzle";
import { clearAggregateCache, resetBoardRepairs } from "@/server/leaderboard/store";
import { setRedisForTests } from "@/server/redis";
import { resetMemoryLimits } from "@/server/ratelimit";

/** Fresh in-memory Postgres (PGlite) with all migrations applied; Redis off by default. */
export async function freshDb(): Promise<DB> {
  const db = await createPgliteDb(undefined, true);
  setDbForTests(db);
  setRedisForTests(null);
  invalidatePuzzleCache();
  clearAggregateCache();
  resetBoardRepairs();
  resetMemoryLimits();
  return db;
}
