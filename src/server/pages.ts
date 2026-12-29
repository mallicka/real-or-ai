import "server-only";
import { and, desc, eq, lt } from "drizzle-orm";
import type { CreditDTO, Label } from "@/lib/api-types";
import { getDb, schema } from "./db";
import { databaseConfigured } from "./env";
import { hasCompleted, handleFor, type Identity } from "./game/play";
import { itemUrl, loadPuzzle } from "./game/puzzle";
import { graceEndMs, utcDate } from "./game/rules";

const { plays, dailyPuzzles, playAnswers, puzzleItems } = schema;

export type SharePublic = {
  share_id: string;
  puzzle_number: number;
  puzzle_date: string;
  score: number;
  item_count: number;
  duration_ms: number;
  grid: boolean[];
  handle: string;
};

/** Public, spoiler-free view of a shared result (correct/wrong only). */
export async function getSharePublic(shareId: string): Promise<SharePublic | null> {
  if (!databaseConfigured() || !/^[0-9A-Za-z]{10}$/.test(shareId)) return null;
  const db = await getDb();
  const [row] = await db
    .select({ play: plays, date: dailyPuzzles.puzzleDate, number: dailyPuzzles.puzzleNumber })
    .from(plays)
    .innerJoin(dailyPuzzles, eq(dailyPuzzles.id, plays.puzzleId))
    .where(and(eq(plays.shareId, shareId), eq(plays.status, "submitted")))
    .limit(1);
  if (!row || row.play.score === null || row.play.durationMs === null) return null;
  const answers = await db
    .select({ position: playAnswers.position, correct: playAnswers.correct, voided: puzzleItems.voided })
    .from(playAnswers)
    .innerJoin(puzzleItems, and(eq(puzzleItems.puzzleId, row.play.puzzleId), eq(puzzleItems.position, playAnswers.position)))
    .where(eq(playAnswers.playId, row.play.id))
    .orderBy(playAnswers.position);
  // Score from the same snapshot as the grid (moderation may void items between queries).
  const grid = answers.map((a) => a.correct || a.voided);
  return {
    share_id: shareId,
    puzzle_number: row.number,
    puzzle_date: row.date,
    score: grid.filter(Boolean).length,
    item_count: answers.length,
    duration_ms: row.play.durationMs,
    grid,
    handle: await handleFor(db, row.play),
  };
}

export type CreditsDay = {
  puzzle_date: string;
  puzzle_number: number;
  items: { position: number; public_id: string; label: Label; url: string; credit: CreditDTO | null; voided: boolean }[];
};

/**
 * Credits for puzzles whose grace window has ended, plus today's (and yesterday's, during
 * the grace window) only if this viewer completed it. Never exposes open labels to anyone else.
 */
export async function getCreditsForViewer(viewer: Identity, limit = 14): Promise<CreditsDay[]> {
  if (!databaseConfigured()) return [];
  const db = await getDb();
  const today = utcDate();
  const past = await db
    .select({ date: dailyPuzzles.puzzleDate })
    .from(dailyPuzzles)
    .where(lt(dailyPuzzles.puzzleDate, today))
    .orderBy(desc(dailyPuzzles.puzzleDate))
    .limit(limit);
  // Yesterday's guesses are accepted until its grace window ends: until then it is gated
  // like today (only viewers who completed it).
  const now = Date.now();
  const dates: string[] = [];
  for (const d of [today, ...past.map((p) => p.date)]) {
    if (now >= graceEndMs(d) || (await hasCompleted(viewer, d, db))) dates.push(d);
  }
  const out: CreditsDay[] = [];
  for (const d of dates) {
    const p = await loadPuzzle(d, db);
    if (!p) continue;
    out.push({
      puzzle_date: p.date,
      puzzle_number: p.number,
      items: p.items.map((i) => ({
        position: i.position,
        public_id: i.publicId,
        label: i.label,
        url: itemUrl(i),
        credit: i.retired ? null : i.credit,
        voided: i.voided,
      })),
    });
  }
  return out;
}
