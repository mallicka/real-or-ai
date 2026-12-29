import { describe, expect, it } from "vitest";
import { hashIp, newPublicId, newShareId, signAnonId, signPlayToken, verifyAnonCookie, verifyPlayToken } from "@/server/crypto";

describe("anon cookie", () => {
  const id = "3f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
  it("round-trips", () => expect(verifyAnonCookie(signAnonId(id))).toBe(id));
  it("rejects tampering and junk", () => {
    const c = signAnonId(id);
    expect(verifyAnonCookie(c.replace("3f1c", "3f1d"))).toBeNull();
    expect(verifyAnonCookie(c.slice(0, -1) + (c.endsWith("A") ? "B" : "A"))).toBeNull();
    expect(verifyAnonCookie("nope")).toBeNull();
    expect(verifyAnonCookie(undefined)).toBeNull();
    expect(verifyAnonCookie(`not-a-uuid.${c.split(".")[1]}`)).toBeNull();
  });
});

describe("play token", () => {
  it("round-trips and rejects tampering", () => {
    const t = signPlayToken({ pid: "p1", d: "2026-12-29", n: "nonce" });
    expect(verifyPlayToken(t)).toMatchObject({ pid: "p1", d: "2026-12-29", n: "nonce", v: 1 });
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ v: 1, pid: "p2", d: "2026-12-29", n: "nonce", iat: 1 })).toString("base64url");
    expect(verifyPlayToken(`${forged}.${sig}`)).toBeNull();
    expect(verifyPlayToken(`${body}.${sig}x`)).toBeNull();
    expect(verifyPlayToken(123)).toBeNull();
    expect(verifyPlayToken("a.b.c")).toBeNull();
  });
});

describe("ids and hashes", () => {
  it("public ids are 22-char base62, share ids 10", () => {
    expect(newPublicId()).toMatch(/^[0-9A-Za-z]{22}$/);
    expect(newShareId()).toMatch(/^[0-9A-Za-z]{10}$/);
  });
  it("ip hash is salted per day and never the raw ip", () => {
    const a = hashIp("1.2.3.4", "2026-12-29");
    expect(a).not.toContain("1.2.3.4");
    expect(a).toBe(hashIp("1.2.3.4", "2026-12-29"));
    expect(a).not.toBe(hashIp("1.2.3.4", "2026-12-30"));
    expect(hashIp(null, "2026-12-29")).toBeNull();
  });
});
