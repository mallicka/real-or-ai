import { describe, expect, it } from "vitest";
import { D, T, decodeScore, encodeScore } from "@/server/leaderboard/encoding";

const SEC = 1000;

describe("leaderboard composite encoding", () => {
  it("round-trips (submit offset at whole-second resolution)", () => {
    for (const [s, d, t] of [[8, 72_000, 3_600 * SEC], [0, 0, 0], [10, D - 1, (T - 1) * SEC], [5, 1234, 99 * SEC]]) {
      expect(decodeScore(encodeScore(s, d, t))).toEqual({ score: s, durationMs: d, submittedOffsetMs: t });
    }
    expect(decodeScore(encodeScore(5, 1234, 99_999)).submittedOffsetMs).toBe(99_000);
  });
  it("stays exact for max values", () => {
    expect(Number.isSafeInteger(encodeScore(10, 0, 0))).toBe(true);
    expect(Number.isSafeInteger(encodeScore(50, 0, 0))).toBe(true);
  });
  it("keeps durations over an hour exact (an eligible play can last most of the day)", () => {
    for (const d of [3_600_000, 3_600_001, 5 * 3_600_000 + 17, 23 * 3_600_000]) {
      expect(decodeScore(encodeScore(9, d, 0)).durationMs).toBe(d);
    }
    expect(encodeScore(9, 3_600_000, 0)).toBeGreaterThan(encodeScore(9, 3_600_001, 0));
  });
  it("orders score desc, then duration asc, then submitted asc", () => {
    const rows = [
      { s: 7, d: 10_000, t: 5 * SEC },
      { s: 8, d: 90_000, t: 5 * SEC },
      { s: 8, d: 60_000, t: 900 * SEC },
      { s: 8, d: 60_000, t: 100 * SEC },
      { s: 10, d: 200_000, t: 1 * SEC },
    ];
    const sorted = [...rows].sort((a, b) => encodeScore(b.s, b.d, b.t) - encodeScore(a.s, a.d, a.t));
    expect(sorted).toEqual([rows[4], rows[3], rows[2], rows[1], rows[0]]);
  });
  it("caps duration and clamps offsets", () => {
    expect(decodeScore(encodeScore(3, D * 5, -10))).toEqual({ score: 3, durationMs: D - 1, submittedOffsetMs: 0 });
  });
  it("ordering property holds on random samples", () => {
    for (let i = 0; i < 2000; i++) {
      const rnd = () => ({ s: Math.floor(Math.random() * 11), d: Math.floor(Math.random() * D), t: Math.floor(Math.random() * T) * SEC });
      const a = rnd();
      const b = rnd();
      const better = a.s !== b.s ? a.s > b.s : a.d !== b.d ? a.d < b.d : a.t < b.t;
      if (a.s === b.s && a.d === b.d && a.t === b.t) continue;
      expect(encodeScore(a.s, a.d, a.t) > encodeScore(b.s, b.d, b.t)).toBe(better);
    }
  });
});
