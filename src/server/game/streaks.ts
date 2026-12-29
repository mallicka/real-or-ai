import { addDays, daysBetween } from "./rules";

export type CompletedPlay = { puzzleDate: string; score: number; durationMs: number; itemCount?: number };

/**
 * Streaks over UTC puzzle days with a completed play. The current streak is "as of read
 * time": it is 0 unless the last completed day is today or yesterday.
 */
export function computeStreaks(dates: readonly string[], today: string): { current: number; max: number } {
  const days = [...new Set(dates)].sort();
  let max = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of days) {
    run = prev && daysBetween(prev, d) === 1 ? run + 1 : 1;
    if (run > max) max = run;
    prev = d;
  }
  const last = days.at(-1);
  const current = last && (last === today || last === addDays(today, -1)) ? run : 0;
  return { current, max };
}

export type PlayerStats = {
  played: number;
  completed: number;
  completion_pct: number;
  avg_score: number | null;
  best_score: number | null;
  best_time_ms: number | null;
  perfect_days: number;
  histogram: number[];
  current_streak: number;
  max_streak: number;
};

export function computeStats(
  completed: readonly CompletedPlay[],
  startedCount: number,
  today: string,
  itemCount = 10,
): PlayerStats {
  const histogram = Array.from({ length: itemCount + 1 }, () => 0);
  let sum = 0;
  let best: number | null = null;
  let bestTime: number | null = null;
  let perfect = 0;
  for (const p of completed) {
    histogram[Math.max(0, Math.min(itemCount, p.score))]++;
    sum += p.score;
    if (p.score === itemCount) perfect++;
    if (best === null || p.score > best) {
      best = p.score;
      bestTime = p.durationMs;
    } else if (p.score === best && bestTime !== null && p.durationMs < bestTime) {
      bestTime = p.durationMs;
    }
  }
  const { current, max } = computeStreaks(completed.map((p) => p.puzzleDate), today);
  const played = Math.max(startedCount, completed.length);
  return {
    played,
    completed: completed.length,
    completion_pct: played ? Math.round((completed.length / played) * 100) : 0,
    avg_score: completed.length ? Math.round((sum / completed.length) * 10) / 10 : null,
    best_score: best,
    best_time_ms: bestTime,
    perfect_days: perfect,
    histogram,
    current_streak: current,
    max_streak: max,
  };
}
