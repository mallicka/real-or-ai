import { randomInt } from "node:crypto";

/** Pure game rules. No I/O. */

export const ITEM_COUNT = 10;
export const REAL_COUNT = 5;
export const AI_COUNT = 5;
export type Label = "real" | "ai";

export const DAY_MS = 86_400_000;
/** Late-finish grace after 00:00 UTC of D+1 (counts for history/streak, not the board). */
export const GRACE_MS = 30 * 60_000;

/** Spec §8.4 plausibility thresholds. */
export const TOO_FAST_PER_IMAGE_MS = 350;
export const TOO_FAST_IMAGE_COUNT = 3;
export const TOO_FAST_TOTAL_MS = 4_000;

// ---------------------------------------------------------------------------
// Dates (UTC puzzle days as YYYY-MM-DD)
// ---------------------------------------------------------------------------
export function utcDate(at: Date | number = Date.now()): string {
  return new Date(at).toISOString().slice(0, 10);
}

export function dayStartMs(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`);
}

export function addDays(date: string, n: number): string {
  return utcDate(dayStartMs(date) + n * DAY_MS);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((dayStartMs(to) - dayStartMs(from)) / DAY_MS);
}

/** End of the leaderboard window (00:00 UTC D+1). */
export function closesAtMs(date: string): number {
  return dayStartMs(date) + DAY_MS;
}

/** Guesses are accepted until 00:30 UTC D+1. */
export function graceEndMs(date: string): number {
  return closesAtMs(date) + GRACE_MS;
}

export function puzzleNumber(date: string, launch: string): number {
  return daysBetween(launch, date) + 1;
}

export function isValidDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ms = dayStartMs(s);
  return Number.isFinite(ms) && utcDate(ms) === s;
}

// ---------------------------------------------------------------------------
// Selection: exactly 5 real + 5 AI, CSPRNG Fisher-Yates shuffle
// ---------------------------------------------------------------------------
export type RandInt = (maxExclusive: number) => number;
const cryptoRand: RandInt = (n) => randomInt(n);

export function shuffle<T>(items: readonly T[], rand: RandInt = cryptoRand): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Picks `n` distinct items uniformly at random (partial Fisher-Yates). */
export function sample<T>(items: readonly T[], n: number, rand: RandInt = cryptoRand): T[] {
  if (n > items.length) throw new Error(`need ${n} items, have ${items.length}`);
  const a = items.slice();
  for (let i = 0; i < n; i++) {
    const j = i + rand(a.length - i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

export class InsufficientPoolError extends Error {
  constructor(public readonly real: number, public readonly ai: number) {
    super(`not enough approved images (real=${real}, ai=${ai}; need ${REAL_COUNT}+${AI_COUNT})`);
    this.name = "InsufficientPoolError";
  }
}

/**
 * Picks exactly 5 real and 5 AI candidates and returns them in a shuffled order.
 * The same order is stored once and served to everyone.
 */
export function selectDay<T extends { label: Label }>(pool: readonly T[], rand: RandInt = cryptoRand): T[] {
  const real = pool.filter((p) => p.label === "real");
  const ai = pool.filter((p) => p.label === "ai");
  if (real.length < REAL_COUNT || ai.length < AI_COUNT) {
    throw new InsufficientPoolError(real.length, ai.length);
  }
  return shuffle([...sample(real, REAL_COUNT, rand), ...sample(ai, AI_COUNT, rand)], rand);
}

// ---------------------------------------------------------------------------
// Scoring and plausibility flags
// ---------------------------------------------------------------------------
export type AnswerForScoring = { correct: boolean; voided?: boolean; msTaken: number };

export function scoreOf(answers: readonly AnswerForScoring[]): number {
  return answers.reduce((n, a) => n + (a.correct || a.voided ? 1 : 0), 0);
}

export function durationOf(answers: readonly AnswerForScoring[]): number {
  return answers.reduce((n, a) => n + Math.max(0, a.msTaken), 0);
}

export function isTooFast(answers: readonly AnswerForScoring[]): boolean {
  const fast = answers.filter((a) => a.msTaken < TOO_FAST_PER_IMAGE_MS).length;
  return fast >= TOO_FAST_IMAGE_COUNT || durationOf(answers) < TOO_FAST_TOTAL_MS;
}

export type Flag = "too_fast" | "late" | "merged_conflict" | "moderated";

/** Flags computed at finalization. */
export function finalizeFlags(
  answers: readonly AnswerForScoring[],
  submittedAtMs: number,
  puzzleDate: string,
): Flag[] {
  const flags: Flag[] = [];
  if (isTooFast(answers)) flags.push("too_fast");
  if (submittedAtMs >= closesAtMs(puzzleDate)) flags.push("late");
  return flags;
}

/** Flags that remove a play from the public leaderboard. Shown to the player, never silent. */
export const INELIGIBLE_FLAGS: readonly Flag[] = ["too_fast", "late", "merged_conflict", "moderated"];

export function eligibleFromFlags(flags: readonly string[]): boolean {
  return !flags.some((f) => (INELIGIBLE_FLAGS as readonly string[]).includes(f));
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
