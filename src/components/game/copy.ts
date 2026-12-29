import type { NotRankedReason } from "@/lib/api-types";

export const NOT_RANKED_COPY: Record<NotRankedReason, string> = {
  too_fast:
    "Too fast to rank: the leaderboard skips rounds with 3+ guesses under 0.35s or under 4s total. Your score still counts for your stats and streak.",
  late: "Not ranked: you finished after midnight UTC, when this puzzle's leaderboard closed. Your score still counts for your stats and streak.",
  merged_conflict:
    "Not ranked: you also played this puzzle on another device, and that play is the one that counts for your account.",
  moderated: "Not ranked: this result was removed from the leaderboard by moderation.",
};

/** Below this many players a percentage reads as noise ("you beat 100%" with 2 players). */
const PERCENT_MIN_PLAYERS = 20;

/**
 * Text after "#rank of total". The server's percentile is relative to the *other* players
 * (and is 100 for a lone player), so small fields are phrased as counts instead.
 */
export function standingCopy(rank: number, total: number, percentile: number | null): string {
  if (total <= 1) return "first to finish today";
  const others = total - 1;
  const ahead = Math.max(0, total - rank);
  if (total < PERCENT_MIN_PLAYERS || percentile === null) {
    return `ahead of ${ahead.toLocaleString("en-US")} of ${others.toLocaleString("en-US")} other player${others === 1 ? "" : "s"}`;
  }
  return `ahead of ${percentile}% of other players`;
}
