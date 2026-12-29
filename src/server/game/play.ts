import "server-only";
import { and, asc, desc, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type {
  CurrentPlayDTO,
  GuessAcceptedDTO,
  GuessDTO,
  ImageDTO,
  InProgressDTO,
  Label,
  NotRankedReason,
  ResultDTO,
  RevealItemDTO,
} from "@/lib/api-types";
import { getDb, isUniqueViolation, rowsOf, schema, type DB } from "../db";
import { newNonce, newShareId, signPlayToken, verifyPlayToken } from "../crypto";
import { siteHost, siteUrl } from "../env";
import { rankOf, recordPlay } from "../leaderboard/store";
import { getTodayPuzzle, itemUrl, loadPuzzle, todayStatusOf, type Puzzle } from "./puzzle";
import {
  durationOf,
  eligibleFromFlags,
  finalizeFlags,
  graceEndMs,
  INELIGIBLE_FLAGS,
  scoreOf,
  utcDate,
} from "./rules";
import { shareText } from "./share";
import { computeStreaks } from "./streaks";

const { plays, playAnswers, dailyPuzzles, anonPlayers, profiles, puzzleItems } = schema;

export type Identity = { userId: string | null; anonId: string | null };
export type RequestMeta = { ipHash?: string | null; uaHash?: string | null };
type PlayRow = typeof plays.$inferSelect;

export class GameError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "GameError";
  }
}

// ---------------------------------------------------------------------------
// Allowlisted DTO builders. Only these functions shape client payloads.
// ---------------------------------------------------------------------------
export function imageDto(p: Puzzle, position: number): ImageDTO {
  const it = p.items[position];
  return { position: it.position, public_id: it.publicId, url: itemUrl(it), width: it.width, height: it.height };
}

/** Current image plus one look-ahead. Never more. */
function upcoming(p: Puzzle, next: number): ImageDTO[] {
  const out: ImageDTO[] = [];
  for (let i = next; i < Math.min(next + 2, p.items.length); i++) out.push(imageDto(p, i));
  return out;
}

function inProgressDto(p: Puzzle, play: PlayRow, guesses: GuessDTO[]): InProgressDTO {
  return {
    status: "in_progress",
    token: signPlayToken({ pid: play.id, d: p.date, n: play.tokenNonce }),
    puzzle_date: p.date,
    puzzle_number: p.number,
    item_count: p.items.length,
    next_position: play.nextPosition,
    guesses: guesses.map((g) => ({ position: g.position, guess: g.guess })),
    items: upcoming(p, play.nextPosition),
  };
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------
/**
 * Plays this identity may read or write: the account's own plays, plus anonymous
 * (account-less) plays made on this device. A device play bound to an account is only
 * visible to that account.
 */
function identityWhere(ident: Identity): SQL | undefined {
  const parts: SQL[] = [];
  if (ident.userId) parts.push(eq(plays.userId, ident.userId));
  if (ident.anonId) parts.push(and(eq(plays.anonId, ident.anonId), isNull(plays.userId))!);
  if (!parts.length) return undefined;
  return parts.length === 1 ? parts[0] : or(...parts);
}

/** The identity's play for a puzzle. The account's play wins over a device play. */
export async function findPlay(db: DB, puzzleId: string, ident: Identity): Promise<PlayRow | null> {
  const w = identityWhere(ident);
  if (!w) return null;
  const rows = await db
    .select()
    .from(plays)
    .where(and(eq(plays.puzzleId, puzzleId), w))
    .orderBy(
      ident.userId ? desc(sql`coalesce(${plays.userId} = ${ident.userId}, false)`) : asc(plays.startedAt),
      desc(plays.leaderboardEligible),
      asc(plays.startedAt),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function guessesOf(db: DB, playId: string): Promise<(GuessDTO & { correct: boolean; msTaken: number })[]> {
  const rows = await db
    .select()
    .from(playAnswers)
    .where(eq(playAnswers.playId, playId))
    .orderBy(asc(playAnswers.position));
  return rows.map((r) => ({ position: r.position, guess: r.guess, correct: r.correct, msTaken: r.msTaken }));
}

export async function handleFor(db: DB, play: Pick<PlayRow, "userId" | "anonId">): Promise<string> {
  if (play.userId) {
    const [p] = await db.select().from(profiles).where(eq(profiles.userId, play.userId)).limit(1);
    if (p) return p.displayName ?? p.handle;
  }
  if (play.anonId) {
    const [a] = await db.select().from(anonPlayers).where(eq(anonPlayers.id, play.anonId)).limit(1);
    if (a) return a.handle;
  }
  return "Player";
}

/** Completed puzzle dates for an identity (account plays, or unclaimed device plays). */
export async function completedDates(db: DB, ident: Identity): Promise<string[]> {
  const w = ident.userId
    ? eq(plays.userId, ident.userId)
    : ident.anonId
      ? and(eq(plays.anonId, ident.anonId), isNull(plays.userId))
      : undefined;
  if (!w) return [];
  const rows = await db
    .select({ d: dailyPuzzles.puzzleDate, flags: plays.flags })
    .from(plays)
    .innerJoin(dailyPuzzles, eq(dailyPuzzles.id, plays.puzzleId))
    .where(and(w, eq(plays.status, "submitted")));
  return rows.filter((r) => !r.flags.includes("merged_conflict")).map((r) => r.d);
}

/** % of completed players who got each position right (voided counts as right). */
export async function pctCorrect(db: DB, puzzleId: string): Promise<Map<number, number>> {
  const res = await db.execute(sql`
    select a.position, count(*)::int as n, count(*) filter (where a.correct)::int as c
    from play_answers a join plays p on p.id = a.play_id
    where p.puzzle_id = ${puzzleId} and p.status = 'submitted'
    group by a.position`);
  const m = new Map<number, number>();
  for (const r of rowsOf<{ position: number; n: number; c: number }>(res)) {
    if (Number(r.n) > 0) m.set(Number(r.position), Math.round((Number(r.c) / Number(r.n)) * 100));
  }
  return m;
}

// ---------------------------------------------------------------------------
// Result (only for completed plays)
// ---------------------------------------------------------------------------
export async function buildResult(db: DB, p: Puzzle, play: PlayRow, ident: Identity, now = Date.now()): Promise<ResultDTO> {
  if (play.status !== "submitted" || play.score === null || play.durationMs === null || !play.submittedAt) {
    throw new GameError("incomplete", 409, "Finish all 10 guesses to see the answers.");
  }
  const [answers, pct, handle, dates] = await Promise.all([
    guessesOf(db, play.id),
    pctCorrect(db, p.id),
    handleFor(db, play),
    completedDates(db, ident.userId || ident.anonId ? ident : { userId: play.userId, anonId: play.anonId }),
  ]);
  const byPos = new Map(answers.map((a) => [a.position, a]));
  const items: RevealItemDTO[] = p.items.map((it) => {
    const a = byPos.get(it.position);
    const hidden = it.retired;
    return {
      ...imageDto(p, it.position),
      label: it.label,
      guess: (a?.guess ?? "real") as Label,
      correct: Boolean(a?.correct) || it.voided,
      voided: it.voided,
      pct_correct: it.voided ? null : (pct.get(it.position) ?? null),
      credit: hidden ? null : it.credit,
    };
  });
  const grid = items.map((i) => i.correct);
  const reason = (INELIGIBLE_FLAGS.find((f) => play.flags.includes(f)) ?? null) as NotRankedReason | null;
  const ranked = play.leaderboardEligible && reason === null;
  const { rank, total } = await rankOf(p.date, play.id, db);
  const streak = computeStreaks(dates, utcDate(now));
  const myRank = ranked ? rank : null;
  const percentile = myRank && total > 1 ? Math.round(((total - myRank) / (total - 1)) * 100) : myRank ? 100 : null;
  const url = `${siteUrl()}/r/${play.shareId}`;
  return {
    status: "complete",
    puzzle_date: p.date,
    puzzle_number: p.number,
    item_count: p.items.length,
    score: play.score,
    duration_ms: play.durationMs,
    submitted_at: play.submittedAt.toISOString(),
    grid,
    items,
    ranked,
    not_ranked_reason: ranked ? null : (reason ?? "moderated"),
    rank: myRank,
    total_players: total,
    percentile,
    streak,
    share: {
      id: play.shareId,
      url,
      text: shareText({
        puzzleNumber: p.number,
        score: play.score,
        itemCount: p.items.length,
        durationMs: play.durationMs,
        grid,
        streak: streak.current,
        host: siteHost(),
        shareId: play.shareId,
      }),
    },
    handle,
    logged_in: Boolean(ident.userId),
  };
}

// ---------------------------------------------------------------------------
// Current state / start
// ---------------------------------------------------------------------------
export async function getCurrent(ident: Identity, now = Date.now(), dbArg?: DB): Promise<CurrentPlayDTO> {
  const db = dbArg ?? (await getDb());
  const p = await getTodayPuzzle(now, db);
  if (!p) return { status: "unavailable", reason: "no_puzzle" };
  const play = await findPlay(db, p.id, ident);
  if (!play) return { status: "none", puzzle: todayStatusOf(p) as Extract<CurrentPlayDTO, { status: "none" }>["puzzle"] };
  if (play.status === "submitted") return buildResult(db, p, play, ident, now);
  return inProgressDto(p, play, await guessesOf(db, play.id));
}

/**
 * Starts (or resumes) today's play. `ident.anonId` must be set: plays always record the
 * device id so a logout on the same device cannot replay.
 */
export async function startPlay(
  ident: Identity,
  meta: RequestMeta = {},
  now = Date.now(),
  dbArg?: DB,
): Promise<InProgressDTO | ResultDTO | null> {
  if (!ident.anonId) throw new GameError("no_identity", 400);
  const db = dbArg ?? (await getDb());
  const p = await getTodayPuzzle(now, db);
  if (!p) return null;
  let play = await findPlay(db, p.id, ident);
  if (!play) {
    try {
      const inserted = await db
        .insert(plays)
        .values({
          puzzleId: p.id,
          userId: ident.userId,
          anonId: ident.anonId,
          startedAt: new Date(now),
          lastEventAt: new Date(now),
          tokenNonce: newNonce(),
          shareId: newShareId(),
          ipHash: meta.ipHash ?? null,
          uaHash: meta.uaHash ?? null,
        })
        .onConflictDoNothing()
        .returning();
      play = inserted[0] ?? null;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
    // Lost a race (double tap / two tabs): use the winner's row.
    play ??= await findPlay(db, p.id, ident);
    if (!play) {
      // One play per device: this device already played today under another account.
      const [other] = await db
        .select({ id: plays.id })
        .from(plays)
        .where(and(eq(plays.puzzleId, p.id), eq(plays.anonId, ident.anonId)))
        .limit(1);
      if (other) {
        throw new GameError(
          "already_played",
          409,
          "Today's puzzle was already played on this device with another account. Sign in to that account to see the result.",
        );
      }
      throw new GameError("start_failed", 500);
    }
  }
  if (play.status === "submitted") return buildResult(db, p, play, ident, now);
  if (play.status === "expired") throw new GameError("puzzle_closed", 410);
  return inProgressDto(p, play, await guessesOf(db, play.id));
}

// ---------------------------------------------------------------------------
// Guess: locked server-side, in order, immutable, idempotent on exact retry
// ---------------------------------------------------------------------------
/** Account-bound plays belong to the account only; anonymous plays to their device. */
function owns(play: PlayRow, ident: Identity): boolean {
  if (play.userId) return play.userId === ident.userId;
  return Boolean(ident.anonId && play.anonId === ident.anonId);
}

export async function submitGuess(
  ident: Identity,
  input: { token: unknown; position: unknown; guess: unknown },
  now = Date.now(),
  dbArg?: DB,
): Promise<GuessAcceptedDTO | ResultDTO> {
  const tok = verifyPlayToken(input.token);
  if (!tok) throw new GameError("bad_token", 401);
  const position = input.position;
  const guess = input.guess;
  if (typeof position !== "number" || !Number.isInteger(position) || position < 0 || position > 49) {
    throw new GameError("bad_position", 400);
  }
  if (guess !== "real" && guess !== "ai") throw new GameError("bad_guess", 400);

  const db = dbArg ?? (await getDb());
  const p = await loadPuzzle(tok.d, db);
  if (!p) throw new GameError("no_puzzle", 404);
  if (position >= p.items.length) throw new GameError("bad_position", 400);

  type Outcome =
    | { kind: "accepted"; play: PlayRow }
    | { kind: "finalized"; play: PlayRow }
    | { kind: "replay"; play: PlayRow }
    | { kind: "closed"; play: PlayRow };

  const outcome: Outcome = await db.transaction(async (tx) => {
    const [play] = await tx.select().from(plays).where(eq(plays.id, tok.pid)).for("update");
    if (!play || play.tokenNonce !== tok.n || play.puzzleId !== p.id) throw new GameError("bad_token", 401);
    if (!owns(play, ident)) throw new GameError("forbidden", 403);

    if (position < play.nextPosition || play.status === "submitted") {
      const [prev] = await tx
        .select()
        .from(playAnswers)
        .where(and(eq(playAnswers.playId, play.id), eq(playAnswers.position, position)));
      if (prev && prev.guess === guess) return { kind: "replay", play };
      throw new GameError(prev ? "already_answered" : "out_of_order", 409);
    }
    if (play.status !== "in_progress" || now >= graceEndMs(p.date)) {
      if (play.status === "in_progress") {
        await tx.update(plays).set({ status: "expired" }).where(eq(plays.id, play.id));
      }
      return { kind: "closed", play }; // commit the expiry, then report 410
    }
    if (position > play.nextPosition) throw new GameError("out_of_order", 409);

    const item = p.items[position];
    const msTaken = Math.max(0, now - play.lastEventAt.getTime());
    await tx.insert(playAnswers).values({
      playId: play.id,
      position,
      guess,
      correct: guess === item.label,
      answeredAt: new Date(now),
      msTaken,
    });
    const next = position + 1;
    if (next < p.items.length) {
      const [upd] = await tx
        .update(plays)
        .set({ nextPosition: next, lastEventAt: new Date(now) })
        .where(eq(plays.id, play.id))
        .returning();
      return { kind: "accepted", play: upd };
    }
    // 10th guess: finalize atomically in the same transaction.
    // Share-lock the puzzle so this serializes with voidItem (which takes a stronger lock),
    // then read the current void flags rather than the possibly stale cached puzzle.
    await tx.select({ id: dailyPuzzles.id }).from(dailyPuzzles).where(eq(dailyPuzzles.id, p.id)).for("share");
    const voidedRows = await tx
      .select({ position: puzzleItems.position })
      .from(puzzleItems)
      .where(and(eq(puzzleItems.puzzleId, p.id), eq(puzzleItems.voided, true)));
    const voided = new Set(voidedRows.map((v) => v.position));
    const answers = await tx.select().from(playAnswers).where(eq(playAnswers.playId, play.id));
    const scored = answers.map((a) => ({
      correct: a.correct,
      voided: voided.has(a.position),
      msTaken: a.msTaken,
    }));
    const flags = [...new Set([...play.flags, ...finalizeFlags(scored, now, p.date)])];
    const [fin] = await tx
      .update(plays)
      .set({
        nextPosition: next,
        lastEventAt: new Date(now),
        status: "submitted",
        submittedAt: new Date(now),
        score: scoreOf(scored),
        durationMs: durationOf(scored),
        flags,
        leaderboardEligible: play.leaderboardEligible && eligibleFromFlags(flags),
      })
      .where(and(eq(plays.id, play.id), eq(plays.status, "in_progress")))
      .returning();
    return { kind: "finalized", play: fin };
  });

  const play = outcome.play;
  if (outcome.kind === "closed") throw new GameError("puzzle_closed", 410);
  if (outcome.kind === "finalized") {
    if (play.leaderboardEligible && play.score !== null && play.durationMs !== null && play.submittedAt) {
      await recordPlay(p.date, {
        id: play.id,
        score: play.score,
        durationMs: play.durationMs,
        submittedAt: play.submittedAt,
        handle: await handleFor(db, play),
      });
    }
    return buildResult(db, p, play, ident, now);
  }
  if (play.status === "submitted") return buildResult(db, p, play, ident, now);
  return {
    status: "in_progress",
    position,
    guess,
    next_position: play.nextPosition,
    items: upcoming(p, play.nextPosition),
  };
}

/** Result for a date. Refuses incomplete plays (409). */
export async function getResult(ident: Identity, date?: string, now = Date.now(), dbArg?: DB): Promise<ResultDTO> {
  const db = dbArg ?? (await getDb());
  const d = date ?? utcDate(now);
  const p = await loadPuzzle(d, db);
  if (!p) throw new GameError("no_puzzle", 404);
  const play = await findPlay(db, p.id, ident);
  if (!play) throw new GameError("not_played", 404);
  if (play.status !== "submitted") throw new GameError("incomplete", 409, "Finish all 10 guesses to see the answers.");
  return buildResult(db, p, play, ident, now);
}

/** Has this identity completed the puzzle for `date`? (gates credits/recaps) */
export async function hasCompleted(ident: Identity, date: string, dbArg?: DB): Promise<boolean> {
  const db = dbArg ?? (await getDb());
  const [pz] = await db.select({ id: dailyPuzzles.id }).from(dailyPuzzles).where(eq(dailyPuzzles.puzzleDate, date)).limit(1);
  if (!pz) return false;
  const play = await findPlay(db, pz.id, ident);
  return play?.status === "submitted";
}
