import type { DB } from "@/server/db";
import { startPlay, submitGuess, type Identity } from "@/server/game/play";
import { loadPuzzle } from "@/server/game/puzzle";
import { utcDate } from "@/server/game/rules";
import type { InProgressDTO, ResultDTO } from "@/lib/api-types";

/** Plays today's puzzle getting `correct` answers right, `msEach` ms per image. */
export async function playFull(db: DB, ident: Identity, correct: number, msEach = 2_000, t0 = Date.now()): Promise<ResultDTO> {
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
