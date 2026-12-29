import { describe, expect, it } from "vitest";
import { generateHandle, validateDisplayName } from "@/server/game/handles";
import { memoryLimit } from "@/server/ratelimit";

describe("handles and display names", () => {
  it("generates 'Adjective Animal 1234'", () => {
    expect(generateHandle()).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+ \d{4}$/);
  });
  it("validates names", () => {
    expect(validateDisplayName("  Ada   L. ")).toEqual({ ok: true, value: "Ada L." });
    expect(validateDisplayName("ab").ok).toBe(false);
    expect(validateDisplayName("x".repeat(21)).ok).toBe(false);
    expect(validateDisplayName("<script>").ok).toBe(false);
    expect(validateDisplayName("Sh1tposter").ok).toBe(false);
    expect(validateDisplayName(5).ok).toBe(false);
  });
});

describe("in-memory rate limiter", () => {
  it("allows up to the limit per window then blocks with retry-after", () => {
    const rule = { limit: 3, windowSec: 60 };
    const t0 = 1_000_000;
    expect(memoryLimit("k", rule, t0).ok).toBe(true);
    expect(memoryLimit("k", rule, t0 + 1).ok).toBe(true);
    expect(memoryLimit("k", rule, t0 + 2).ok).toBe(true);
    const blocked = memoryLimit("k", rule, t0 + 3);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(memoryLimit("k", rule, t0 + 60_001).ok).toBe(true);
  });
});
