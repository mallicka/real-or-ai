import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb } from "../helpers/db";
import { seedImages } from "../helpers/seed";
import { schema, type DB } from "@/server/db";
import { ensureAnon } from "@/server/account";
import { newUuid, verifyPlayToken } from "@/server/crypto";
import { GameError, getCurrent, getResult, startPlay, submitGuess, type Identity } from "@/server/game/play";
import { loadPuzzle } from "@/server/game/puzzle";
import { utcDate } from "@/server/game/rules";
import type { InProgressDTO, ResultDTO } from "@/lib/api-types";

/** Anything that would reveal a label or score before completion. */
const FORBIDDEN = /"(label|correct|score|pct_correct|credit|source|source_url|generator_model|license|author_name|author_url|attribution|prompt|voided|grid|rank)"/;
const LABEL_VALUES = /"(real|ai)"/g;

let db: DB;
let ident: Identity;
const T0 = Date.now();

async function anon(): Promise<Identity> {
  const id = newUuid();
  await ensureAnon(id, db);
  return { userId: null, anonId: id };
}

beforeEach(async () => {
  db = await freshDb();
  await seedImages(db, 8, 8);
  ident = await anon();
});

async function labels(): Promise<("real" | "ai")[]> {
  const p = await loadPuzzle(utcDate(T0), db);
  return p!.items.map((i) => i.label);
}

describe("start", () => {
  it("lazily schedules today's puzzle with exactly 5 real + 5 AI", async () => {
    const r = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    expect(r.status).toBe("in_progress");
    expect(r.item_count).toBe(10);
    const ls = await labels();
    expect(ls.filter((l) => l === "real")).toHaveLength(5);
    expect(ls.filter((l) => l === "ai")).toHaveLength(5);
  });

  it("delivers only the current image and one look-ahead, with allowlisted fields", async () => {
    const r = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    expect(r.items.map((i) => i.position)).toEqual([0, 1]);
    expect(Object.keys(r).sort()).toEqual(
      ["guesses", "item_count", "items", "next_position", "puzzle_date", "puzzle_number", "status", "token"].sort(),
    );
    for (const it of r.items) expect(Object.keys(it).sort()).toEqual(["height", "position", "public_id", "url", "width"]);
    expect(JSON.stringify(r)).not.toMatch(FORBIDDEN);
  });

  it("is idempotent and race-safe: 25 parallel starts -> one play", async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => startPlay(ident, {}, T0, db)));
    const tokens = new Set(results.map((r) => verifyPlayToken((r as InProgressDTO).token)!.pid));
    expect(tokens.size).toBe(1);
    const rows = await db.select().from(schema.plays);
    expect(rows).toHaveLength(1);
  });

  it("reports unavailable when the pool is too small", async () => {
    db = await freshDb();
    await seedImages(db, 4, 10);
    const i = await anon();
    expect(await startPlay(i, {}, T0, db)).toBeNull();
    expect(await getCurrent(i, T0, db)).toEqual({ status: "unavailable", reason: "no_puzzle" });
  });
});

describe("guessing and end reveal", () => {
  it("never leaks labels in any of the 9 in-progress responses, then reveals at the end", async () => {
    const start = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    const truth = await labels();
    const bodies: string[] = [JSON.stringify(start)];
    let t = T0;
    let final: ResultDTO | null = null;
    for (let pos = 0; pos < 10; pos++) {
      t += 2_000;
      const res = await submitGuess(ident, { token: start.token, position: pos, guess: pos % 2 ? "ai" : "real" }, t, db);
      if (pos < 9) {
        expect(res.status).toBe("in_progress");
        const body = JSON.stringify(res);
        bodies.push(body);
        expect(Object.keys(res).sort()).toEqual(["guess", "items", "next_position", "position", "status"]);
        // the resume payload too
        bodies.push(JSON.stringify(await getCurrent(ident, t, db)));
      } else {
        final = res as ResultDTO;
      }
    }
    for (const b of bodies) {
      expect(b).not.toMatch(FORBIDDEN);
      // "real"/"ai" strings may only appear as the player's own guesses
      const guessCount = (b.match(/"guess":"(real|ai)"/g) ?? []).length;
      expect((b.match(LABEL_VALUES) ?? []).length).toBe(guessCount);
    }
    expect(bodies.length).toBe(1 + 9 * 2);
    expect(final!.status).toBe("complete");
    const expected = truth.filter((l, i) => l === (i % 2 ? "ai" : "real")).length;
    expect(final!.score).toBe(expected);
    expect(final!.items.map((i) => i.label)).toEqual(truth);
    expect(final!.items.every((i) => i.pct_correct !== null && i.credit !== null)).toBe(true);
    expect(final!.duration_ms).toBe(20_000);
    expect(final!.share.text).toContain(`${expected}/10`);
  });

  it("refuses results for incomplete plays", async () => {
    const s = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    await expect(getResult(ident, undefined, T0, db)).rejects.toMatchObject({ code: "incomplete", status: 409 });
    await submitGuess(ident, { token: s.token, position: 0, guess: "ai" }, T0 + 1000, db);
    await expect(getResult(ident, undefined, T0, db)).rejects.toMatchObject({ code: "incomplete" });
  });

  it("locks guesses: exact retry is idempotent, changes and skips are rejected", async () => {
    const s = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    const a = await submitGuess(ident, { token: s.token, position: 0, guess: "ai" }, T0 + 1000, db);
    const again = await submitGuess(ident, { token: s.token, position: 0, guess: "ai" }, T0 + 1500, db);
    expect(again).toEqual(a);
    await expect(submitGuess(ident, { token: s.token, position: 0, guess: "real" }, T0 + 2000, db)).rejects.toMatchObject({
      code: "already_answered",
      status: 409,
    });
    await expect(submitGuess(ident, { token: s.token, position: 2, guess: "real" }, T0 + 2000, db)).rejects.toMatchObject({
      code: "out_of_order",
    });
    const rows = await db.select().from(schema.playAnswers);
    expect(rows).toHaveLength(1);
    expect(rows[0].guess).toBe("ai");
  });

  it("is race-safe: parallel conflicting guesses for one position store exactly one", async () => {
    const s = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    const settled = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        submitGuess(ident, { token: s.token, position: 0, guess: i % 2 ? "ai" : "real" }, T0 + 1000 + i, db),
      ),
    );
    const rows = await db.select().from(schema.playAnswers);
    expect(rows).toHaveLength(1);
    const ok = settled.filter((r) => r.status === "fulfilled");
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of settled) if (r.status === "rejected") expect((r.reason as GameError).code).toBe("already_answered");
  });

  it("rejects bad tokens, other identities and bad input", async () => {
    const s = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    const other = await anon();
    await expect(submitGuess(other, { token: s.token, position: 0, guess: "ai" }, T0, db)).rejects.toMatchObject({ status: 403 });
    await expect(submitGuess(ident, { token: s.token + "x", position: 0, guess: "ai" }, T0, db)).rejects.toMatchObject({ status: 401 });
    await expect(submitGuess(ident, { token: s.token, position: 0, guess: "maybe" }, T0, db)).rejects.toMatchObject({ status: 400 });
    await expect(submitGuess(ident, { token: s.token, position: 10, guess: "ai" }, T0, db)).rejects.toMatchObject({ status: 400 });
  });

  it("closes after the 30-minute grace and flags late/too-fast finishes visibly", async () => {
    const s = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    const day = Date.parse(`${s.puzzle_date}T00:00:00Z`);
    await expect(
      submitGuess(ident, { token: s.token, position: 0, guess: "ai" }, day + 86_400_000 + 31 * 60_000, db),
    ).rejects.toMatchObject({ code: "puzzle_closed", status: 410 });
    const [row] = await db.select().from(schema.plays);
    expect(row.status).toBe("expired");

    const i2 = await anon();
    const s2 = (await startPlay(i2, {}, T0, db)) as InProgressDTO;
    let r: unknown;
    for (let p = 0; p < 10; p++) r = await submitGuess(i2, { token: s2.token, position: p, guess: "ai" }, T0 + (p + 1) * 100, db);
    const res = r as ResultDTO;
    expect(res.ranked).toBe(false);
    expect(res.not_ranked_reason).toBe("too_fast");
    expect(res.rank).toBeNull();
  });

  it("resume returns the same play; same device can't replay after logout", async () => {
    const s = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    await submitGuess(ident, { token: s.token, position: 0, guess: "real" }, T0 + 1000, db);
    const resumed = (await startPlay(ident, {}, T0 + 2000, db)) as InProgressDTO;
    expect(resumed.next_position).toBe(1);
    expect(resumed.guesses).toEqual([{ position: 0, guess: "real" }]);
    expect(resumed.items[0].position).toBe(1);
    const loggedIn = { userId: "user_1", anonId: ident.anonId };
    const viaUser = (await startPlay(loggedIn, {}, T0 + 3000, db)) as InProgressDTO;
    expect(viaUser.token.split(".")[0]).toBeDefined();
    expect((await db.select().from(schema.plays)).length).toBe(1);
  });
});

describe("timing", () => {
  it("measures per-image time server-side from delivery", async () => {
    const s = (await startPlay(ident, {}, T0, db)) as InProgressDTO;
    await submitGuess(ident, { token: s.token, position: 0, guess: "real" }, T0 + 1234, db);
    await submitGuess(ident, { token: s.token, position: 1, guess: "real" }, T0 + 5000, db);
    const rows = await db.select().from(schema.playAnswers).where(eq(schema.playAnswers.position, 1));
    expect(rows[0].msTaken).toBe(5000 - 1234);
  });
});
