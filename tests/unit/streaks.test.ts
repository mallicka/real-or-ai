import { describe, expect, it } from "vitest";
import { computeStats, computeStreaks } from "@/server/game/streaks";

describe("streaks", () => {
  const today = "2026-12-29";
  it("counts consecutive UTC days ending today or yesterday", () => {
    expect(computeStreaks(["2026-12-27", "2026-12-28", "2026-12-29"], today)).toEqual({ current: 3, max: 3 });
    expect(computeStreaks(["2026-12-27", "2026-12-28"], today)).toEqual({ current: 2, max: 2 });
  });
  it("breaks on a missed day and keeps max", () => {
    expect(computeStreaks(["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-24", "2026-12-29"], today)).toEqual({ current: 1, max: 3 });
    expect(computeStreaks(["2026-12-20", "2026-12-21"], today)).toEqual({ current: 0, max: 2 });
  });
  it("handles duplicates, order and month/year boundaries", () => {
    expect(computeStreaks(["2027-01-01", "2026-12-31", "2026-12-31", "2026-12-30"], "2027-01-01")).toEqual({ current: 3, max: 3 });
    expect(computeStreaks([], today)).toEqual({ current: 0, max: 0 });
  });
});

describe("stats", () => {
  it("computes histogram, averages, best, perfect days", () => {
    const s = computeStats(
      [
        { puzzleDate: "2026-12-27", score: 10, durationMs: 50_000 },
        { puzzleDate: "2026-12-28", score: 6, durationMs: 40_000 },
        { puzzleDate: "2026-12-29", score: 10, durationMs: 45_000 },
      ],
      4,
      "2026-12-29",
    );
    expect(s.histogram[10]).toBe(2);
    expect(s.histogram[6]).toBe(1);
    expect(s.avg_score).toBe(8.7);
    expect(s.best_score).toBe(10);
    expect(s.best_time_ms).toBe(45_000);
    expect(s.perfect_days).toBe(2);
    expect(s.completion_pct).toBe(75);
    expect(s.current_streak).toBe(3);
  });
});
