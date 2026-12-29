import type { DB } from "@/server/db";
import { startPlay, submitGuess, type Identity } from "@/server/game/play";
import { loadPuzzle } from "@/server/game/puzzle";
import { closesAtMs, utcDate } from "@/server/game/rules";
import type { InProgressDTO, ResultDTO } from "@/lib/api-types";

/**
 * Default start time: now, but never so close to UTC midnight that ten guesses would finish
 * on the next day (which flags the play `late` and keeps it off the live board).
 */
export function safeNow(now = Date.now()): number {
  return Math.min(now, closesAtMs(utcDate(now)) - 10 * 60_000);
}

/** Plays today's puzzle getting `correct` answers right, `msEach` ms per image. */
export async function playFull(db: DB, ident: Identity, correct: number, msEach = 2_000, t0 = safeNow()): Promise<ResultDTO> {
  const s = (await startPlay(ident, {}, t0, db)) as InProgressDTO;
  const p = (await loadPuzzle(utcDate(t0), db))!;
  let t = t0;
  let r: unknown;
  for (let pos = s.next_position; pos < 10; pos++) {
    t += msEach;
    const label = p.items[pos].label;
    const guess = pos < correct ? label : label === "ai" ? "real" : "ai";
    r = await submitGuess(ident, { token: s.token, position: pos, guess }, t, db);
  }
  return r as ResultDTO;
}
