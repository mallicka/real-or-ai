import type { NotRankedReason } from "@/lib/api-types";

export const NOT_RANKED_COPY: Record<NotRankedReason, string> = {
  too_fast:
    "Too fast to rank: the leaderboard skips rounds with 3+ guesses under 0.35s or under 4s total. Your score still counts for your stats and streak.",
  late: "Not ranked: you finished after midnight UTC, when this puzzle's leaderboard closed. Your score still counts for your stats and streak.",
  merged_conflict:
    "Not ranked: you also played this puzzle on another device, and that play is the one that counts for your account.",
  moderated: "Not ranked: this result was removed from the leaderboard by moderation.",
};
