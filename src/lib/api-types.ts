/**
 * Public API contract (JSON shapes). Shared by route handlers and client components.
 * In-progress shapes are deliberately minimal: position, the player's own guess and
 * image public_id/url/dimensions. Nothing that could reveal a label.
 */
export type Label = "real" | "ai";

export type ImageDTO = { position: number; public_id: string; url: string; width: number; height: number };
export type GuessDTO = { position: number; guess: Label };

export type PuzzleStatusDTO =
  | { status: "available"; puzzle_date: string; puzzle_number: number; item_count: number; closes_at: string }
  | { status: "unavailable"; reason: "no_puzzle" | "no_database" };

export type InProgressDTO = {
  status: "in_progress";
  token: string;
  puzzle_date: string;
  puzzle_number: number;
  item_count: number;
  next_position: number;
  guesses: GuessDTO[];
  /** The current image and at most one look-ahead image. */
  items: ImageDTO[];
};

export type CreditDTO = {
  source: string;
  source_url: string | null;
  author_name: string | null;
  author_url: string | null;
  license: string;
  generator_model: string | null;
};

export type RevealItemDTO = ImageDTO & {
  label: Label;
  guess: Label;
  correct: boolean;
  voided: boolean;
  /** Share of completed players who got this image right (0–100). */
  pct_correct: number | null;
  credit: CreditDTO | null;
};

export type NotRankedReason = "too_fast" | "late" | "merged_conflict" | "moderated";

export type ResultDTO = {
  status: "complete";
  puzzle_date: string;
  puzzle_number: number;
  item_count: number;
  score: number;
  duration_ms: number;
  submitted_at: string;
  grid: boolean[];
  items: RevealItemDTO[];
  ranked: boolean;
  not_ranked_reason: NotRankedReason | null;
  rank: number | null;
  total_players: number;
  /** "You beat N% of ranked players today". */
  percentile: number | null;
  streak: { current: number; max: number };
  share: { id: string; url: string; text: string };
  handle: string;
  logged_in: boolean;
};

/** GET /api/play/current */
export type CurrentPlayDTO =
  | { status: "none"; puzzle: Extract<PuzzleStatusDTO, { status: "available" }> }
  | { status: "unavailable"; reason: "no_puzzle" | "no_database" }
  | InProgressDTO
  | ResultDTO;

/** POST /api/play/guess (non-final) */
export type GuessAcceptedDTO = {
  status: "in_progress";
  position: number;
  guess: Label;
  next_position: number;
  items: ImageDTO[];
};
export type GuessResponseDTO = GuessAcceptedDTO | ResultDTO;

export type LeaderboardEntryDTO = { rank: number; handle: string; score: number; duration_ms: number; is_me: boolean };
export type LeaderboardDTO = {
  puzzle_date: string;
  puzzle_number: number | null;
  final: boolean;
  total_players: number;
  mean_score: number | null;
  histogram: number[];
  entries: LeaderboardEntryDTO[];
};
export type MyRankDTO =
  | { played: false }
  | {
      played: true;
      complete: boolean;
      eligible: boolean;
      not_ranked_reason: NotRankedReason | null;
      rank: number | null;
      total_players: number;
      score: number | null;
      duration_ms: number | null;
      handle: string;
    };

export type StatsDTO = {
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
  history: { puzzle_date: string; puzzle_number: number; score: number; duration_ms: number; share_id: string }[];
  logged_in: boolean;
};

export type MeDTO = {
  auth_mode: "neon" | "dev" | "unavailable";
  user: { id: string; handle: string; display_name: string | null; is_admin: boolean } | null;
  anon_handle: string | null;
};

export type ClaimDTO = { merged_plays: number; conflicts: number; skipped: boolean };

export type ApiError = { error: string; message?: string };
