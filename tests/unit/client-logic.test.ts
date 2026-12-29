import { describe, expect, it } from "vitest";
import { msToPuzzleAfter } from "@/components/client/format";
import { signOutConfirmed } from "@/lib/auth-client";

describe("msToPuzzleAfter", () => {
  it("counts down to 00:00 UTC after the displayed puzzle's date", () => {
    const now = Date.parse("2026-12-29T23:00:00Z");
    expect(msToPuzzleAfter("2026-12-29", now)).toBe(60 * 60 * 1000);
  });

  it("is non-positive for a grace-period result from yesterday", () => {
    // Finished yesterday's puzzle at 00:10 UTC: today's puzzle is already open.
    const now = Date.parse("2026-12-30T00:10:00Z");
    expect(msToPuzzleAfter("2026-12-29", now)).toBeLessThanOrEqual(0);
  });

  it("does not reset to 24h at midnight while the same result is shown", () => {
    expect(msToPuzzleAfter("2026-12-29", Date.parse("2026-12-30T00:00:01Z"))).toBeLessThan(0);
  });
});

describe("signOutConfirmed", () => {
  it("accepts only an explicit success result", () => {
    expect(signOutConfirmed({ data: { success: true }, error: null })).toBe(true);
  });

  it("rejects errors, missing data and unknown shapes", () => {
    expect(signOutConfirmed({ data: null, error: { message: "nope" } })).toBe(false);
    expect(signOutConfirmed({ data: { success: true }, error: { status: 500 } })).toBe(false);
    expect(signOutConfirmed({ data: { success: false }, error: null })).toBe(false);
    expect(signOutConfirmed({})).toBe(false);
    expect(signOutConfirmed(undefined)).toBe(false);
  });
});
