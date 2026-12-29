import { describe, expect, it } from "vitest";
import { shareText } from "@/server/game/share";

const base = { puzzleNumber: 42, itemCount: 10, durationMs: 72_000, host: "realorai.app", shareId: "k3J9xQabcd" };

describe("share text", () => {
  it("matches the canonical format", () => {
    const grid = [true, true, false, true, true, true, false, true, true, true];
    expect(shareText({ ...base, score: 8, grid, streak: 5 })).toBe(
      "Real or AI #42 8/10 ⏱1:12\n🟩🟩🟥🟩🟩🟩🟥🟩🟩🟩\n🔥5 realorai.app/r/k3J9xQabcd",
    );
  });
  it("perfect marker, no streak below 2, high contrast", () => {
    const t = shareText({ ...base, score: 10, grid: Array(10).fill(true), streak: 1, highContrast: true });
    expect(t).toBe("Real or AI #42 10/10 🎯 ⏱1:12\n🟦🟦🟦🟦🟦🟦🟦🟦🟦🟦\nrealorai.app/r/k3J9xQabcd");
  });
  it("never contains label words", () => {
    const t = shareText({ ...base, score: 3, grid: Array(10).fill(false), streak: 0 });
    expect(t).not.toMatch(/\b(real photo|ai-generated|label)\b/i);
  });
});
