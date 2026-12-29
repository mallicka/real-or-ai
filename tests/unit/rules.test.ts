import { describe, expect, it } from "vitest";
import {
  addDays, closesAtMs, eligibleFromFlags, finalizeFlags, formatDuration, graceEndMs, isTooFast,
  isValidDate, puzzleNumber, sample, scoreOf, selectDay, shuffle, InsufficientPoolError, durationOf,
} from "@/server/game/rules";

const pool = (r: number, a: number) => [
  ...Array.from({ length: r }, (_, i) => ({ id: `r${i}`, label: "real" as const })),
  ...Array.from({ length: a }, (_, i) => ({ id: `a${i}`, label: "ai" as const })),
];

describe("selectDay (5 real + 5 AI)", () => {
  it("always returns exactly 5 real and 5 AI distinct items", () => {
    for (let i = 0; i < 200; i++) {
      const day = selectDay(pool(13, 17));
      expect(day).toHaveLength(10);
      expect(day.filter((d) => d.label === "real")).toHaveLength(5);
      expect(day.filter((d) => d.label === "ai")).toHaveLength(5);
      expect(new Set(day.map((d) => d.id)).size).toBe(10);
    }
  });
  it("throws when either label has fewer than 5", () => {
    expect(() => selectDay(pool(4, 20))).toThrow(InsufficientPoolError);
    expect(() => selectDay(pool(20, 4))).toThrow(InsufficientPoolError);
  });
  it("shuffles labels across positions (each position sees both labels)", () => {
    const aiAt = Array.from({ length: 10 }, () => 0);
    const N = 2000;
    for (let i = 0; i < N; i++) selectDay(pool(5, 5)).forEach((d, pos) => d.label === "ai" && aiAt[pos]++);
    for (const n of aiAt) {
      expect(n / N).toBeGreaterThan(0.4);
      expect(n / N).toBeLessThan(0.6);
    }
  });
  it("uses the injected RNG deterministically", () => {
    let s = 7;
    const rand = (n: number) => (s = (s * 1103515245 + 12345) % 2147483648) % n;
    const a = selectDay(pool(8, 8), rand).map((d) => d.id);
    s = 7;
    const b = selectDay(pool(8, 8), rand).map((d) => d.id);
    expect(a).toEqual(b);
  });
});

describe("shuffle/sample", () => {
  it("shuffle is a permutation", () => {
    const xs = Array.from({ length: 50 }, (_, i) => i);
    expect(shuffle(xs).sort((a, b) => a - b)).toEqual(xs);
  });
  it("sample picks distinct items and rejects oversize", () => {
    expect(new Set(sample([1, 2, 3, 4, 5], 5)).size).toBe(5);
    expect(() => sample([1], 2)).toThrow();
  });
});

describe("scoring and flags", () => {
  const ans = (ms: number[], correct = ms.map(() => true)) => ms.map((m, i) => ({ msTaken: m, correct: correct[i] }));
  it("scores 1 per correct; voided counts as correct", () => {
    expect(scoreOf([{ correct: true, msTaken: 1 }, { correct: false, msTaken: 1 }, { correct: false, voided: true, msTaken: 1 }])).toBe(2);
  });
  it("duration sums server ms", () => {
    expect(durationOf(ans([1000, 2000, -5]))).toBe(3000);
  });
  it("too_fast: >=3 images under 350ms or total under 4s", () => {
    expect(isTooFast(ans([300, 300, 300, 2000, 2000, 2000, 2000, 2000, 2000, 2000]))).toBe(true);
    expect(isTooFast(ans([300, 300, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000]))).toBe(false);
    expect(isTooFast(ans(Array(10).fill(390)))).toBe(true);
    expect(isTooFast(ans(Array(10).fill(1200)))).toBe(false);
  });
  it("late flag after 00:00 UTC D+1", () => {
    const d = "2026-12-29";
    expect(finalizeFlags(ans(Array(10).fill(1500)), closesAtMs(d) - 1, d)).toEqual([]);
    expect(finalizeFlags(ans(Array(10).fill(1500)), closesAtMs(d), d)).toEqual(["late"]);
    expect(eligibleFromFlags(["late"])).toBe(false);
    expect(eligibleFromFlags([])).toBe(true);
  });
});

describe("dates", () => {
  it("puzzle numbers, grace and validation", () => {
    expect(puzzleNumber("2026-12-29", "2026-12-29")).toBe(1);
    expect(puzzleNumber("2027-01-10", "2026-12-29")).toBe(13);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(graceEndMs("2026-12-29") - closesAtMs("2026-12-29")).toBe(30 * 60_000);
    expect(isValidDate("2026-02-30")).toBe(false);
    expect(isValidDate("2026-12-29")).toBe(true);
    // Calendar-invalid month/day: must be false, not a RangeError from Date#toISOString.
    expect(isValidDate("2026-13-01")).toBe(false);
    expect(isValidDate("2026-00-10")).toBe(false);
    expect(isValidDate("2026-01-32")).toBe(false);
    expect(formatDuration(72_400)).toBe("1:12");
  });
});
