import { describe, expect, it } from "vitest";
import { D, T, decodeScore, encodeScore } from "@/server/leaderboard/encoding";

describe("leaderboard composite encoding", () => {
  it("round-trips", () => {
    for (const [s, d, t] of [[8, 72_000, 3_600_000], [0, 0, 0], [10, D - 1, T - 1], [5, 1234, 99]]) {
      expect(decodeScore(encodeScore(s, d, t))).toEqual({ score: s, durationMs: d, submittedOffsetMs: t });
    }
  });
  it("stays below 2^53 for max values", () => {
    expect(encodeScore(10, 0, 0)).toBeLessThan(2 ** 53);
    expect(Number.isSafeInteger(encodeScore(10, 0, 0))).toBe(true);
  });
  it("orders score desc, then duration asc, then submitted asc", () => {
    const rows = [
      { s: 7, d: 10_000, t: 5 },
      { s: 8, d: 90_000, t: 5 },
      { s: 8, d: 60_000, t: 900 },
      { s: 8, d: 60_000, t: 100 },
      { s: 10, d: 200_000, t: 1 },
    ];
    const sorted = [...rows].sort((a, b) => encodeScore(b.s, b.d, b.t) - encodeScore(a.s, a.d, a.t));
    expect(sorted).toEqual([rows[4], rows[3], rows[2], rows[1], rows[0]]);
  });
  it("caps duration and clamps offsets", () => {
    expect(decodeScore(encodeScore(3, D * 5, -10))).toEqual({ score: 3, durationMs: D - 1, submittedOffsetMs: 0 });
  });
  it("ordering property holds on random samples", () => {
    for (let i = 0; i < 2000; i++) {
      const a = { s: Math.floor(Math.random() * 11), d: Math.floor(Math.random() * D), t: Math.floor(Math.random() * T) };
      const b = { s: Math.floor(Math.random() * 11), d: Math.floor(Math.random() * D), t: Math.floor(Math.random() * T) };
      const better = a.s !== b.s ? a.s > b.s : a.d !== b.d ? a.d < b.d : a.t < b.t;
      if (a.s === b.s && a.d === b.d && a.t === b.t) continue;
      expect(encodeScore(a.s, a.d, a.t) > encodeScore(b.s, b.d, b.t)).toBe(better);
    }
  });
});
