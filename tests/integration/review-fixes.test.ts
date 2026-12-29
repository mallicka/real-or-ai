import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Redis } from "@upstash/redis";
import { freshDb } from "../helpers/db";
import { seedImages } from "../helpers/seed";
import { playFull } from "../helpers/play";
import { FakeRedis } from "../helpers/fake-redis";
import { schema, type DB } from "@/server/db";
import { deleteAccountData, ensureAnon } from "@/server/account";
import { newUuid } from "@/server/crypto";
import { claimAnon } from "@/server/merge";
import { getCurrent, getResult, startPlay, submitGuess, type Identity } from "@/server/game/play";
import { loadPuzzle } from "@/server/game/puzzle";
import { addDays, utcDate } from "@/server/game/rules";
import { scheduleDay } from "@/server/game/scheduler";
import { lbKey, rankOf, rebuildBoard, topEntries } from "@/server/leaderboard/store";
import { setRedisForTests } from "@/server/redis";
import { runDailyCron } from "@/server/cron";
import { getCreditsForViewer } from "@/server/pages";
import { rateLimit, RULES, setLimiterForTests } from "@/server/ratelimit";
import type { InProgressDTO } from "@/lib/api-types";

let db: DB;
const today = utcDate();

async function anon(): Promise<Identity> {
  const id = newUuid();
  await ensureAnon(id, db);
  return { userId: null, anonId: id };
}

beforeEach(async () => {
  db = await freshDb();
  await seedImages(db, 30, 30);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  setLimiterForTests("otpEmail", undefined);
});

describe("account isolation on a shared device", () => {
  it("another account (or a signed-out session) can't read or continue an account-bound play", async () => {
    const device = await anon();
    const a: Identity = { userId: "user_A", anonId: device.anonId };
    const s = (await startPlay(a, {}, Date.now(), db)) as InProgressDTO;

    const b: Identity = { userId: "user_B", anonId: device.anonId };
    expect((await getCurrent(b, Date.now(), db)).status).toBe("none");
    await expect(startPlay(b, {}, Date.now(), db)).rejects.toMatchObject({ code: "already_played", status: 409 });
    await expect(submitGuess(b, { token: s.token, position: 0, guess: "ai" }, Date.now(), db)).rejects.toMatchObject({
      status: 403,
    });
    const signedOut: Identity = { userId: null, anonId: device.anonId };
    await expect(startPlay(signedOut, {}, Date.now(), db)).rejects.toMatchObject({ code: "already_played" });
    await expect(submitGuess(signedOut, { token: s.token, position: 0, guess: "ai" }, Date.now(), db)).rejects.toMatchObject({
      status: 403,
    });

    // The owner still can.
    await playFull(db, a, 6);
    await expect(getResult(b, undefined, Date.now(), db)).rejects.toMatchObject({ status: 404 });
    expect((await getResult(a, undefined, Date.now(), db)).score).toBe(6);
    expect(await db.select().from(schema.plays)).toHaveLength(1);
  });

  it("deleting an account keeps other accounts' plays made on its claimed device", async () => {
    const device = await anon();
    const yesterday = addDays(today, -1);
    await scheduleDay(yesterday, db);
    await playFull(db, device, 5, 2_000, Date.parse(`${yesterday}T12:00:00Z`));
    await claimAnon("user_H", device.anonId!, db);
    await playFull(db, { userId: "user_I", anonId: device.anonId }, 7);
    const r = await deleteAccountData("user_H", db);
    expect(r.plays).toBe(1);
    const left = await db.select().from(schema.plays);
    expect(left.map((p) => p.userId)).toEqual(["user_I"]);
  });
});

describe("voiding vs finalization", () => {
  it("finalization reads current void flags, not a stale cached puzzle", async () => {
    const a = await anon();
    const s = (await startPlay(a, {}, Date.now(), db)) as InProgressDTO;
    const p = (await loadPuzzle(today, db))!; // cached with voided=false
    let t = Date.now();
    for (let pos = 0; pos < 9; pos++) {
      t += 2_000;
      await submitGuess(a, { token: s.token, position: pos, guess: p.items[pos].label }, t, db);
    }
    // Retired elsewhere (another instance): this process's cache still says not voided.
    await db
      .update(schema.puzzleItems)
      .set({ voided: true })
      .where(and(eq(schema.puzzleItems.puzzleId, p.id), eq(schema.puzzleItems.position, 9)));
    const wrong = p.items[9].label === "ai" ? "real" : "ai";
    await submitGuess(a, { token: s.token, position: 9, guess: wrong }, t + 2_000, db);
    const [row] = await db.select().from(schema.plays);
    expect(row.score).toBe(10);
  });
});

describe("credits during the grace window", () => {
  it("hide yesterday's labels until 00:30 unless the viewer completed it", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://test");
    const yesterday = addDays(today, -1);
    await scheduleDay(yesterday, db);
    const a = await anon();
    await playFull(db, a, 5, 2_000, Date.parse(`${yesterday}T12:00:00Z`));
    const other = await anon();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(`${today}T00:10:00Z`));
    expect((await getCreditsForViewer(other)).map((c) => c.puzzle_date)).not.toContain(yesterday);
    expect((await getCreditsForViewer(a)).map((c) => c.puzzle_date)).toContain(yesterday);
    vi.setSystemTime(Date.parse(`${today}T00:31:00Z`));
    expect((await getCreditsForViewer(other)).map((c) => c.puzzle_date)).toContain(yesterday);
  });
});

describe("cron expiry", () => {
  it("before yesterday's grace ends, still expires older abandoned plays", async () => {
    const yesterday = addDays(today, -1);
    const dayBefore = addDays(today, -2);
    await scheduleDay(dayBefore, db);
    await scheduleDay(yesterday, db);
    await startPlay(await anon(), {}, Date.parse(`${dayBefore}T12:00:00Z`), db);
    await startPlay(await anon(), {}, Date.parse(`${yesterday}T12:00:00Z`), db);
    const early = await runDailyCron(Date.parse(`${today}T00:10:00Z`), db);
    expect(early.expired).toBe(1);
    const late = await runDailyCron(Date.parse(`${today}T01:00:00Z`), db);
    expect(late.expired).toBe(1);
  });
});

describe("leaderboard: Postgres stays the source of truth", () => {
  function useFake() {
    const fake = new FakeRedis();
    setRedisForTests(fake as unknown as Redis);
    return fake;
  }

  it("a failed Redis write doesn't leave a committed play unranked; the board is repaired", async () => {
    const fake = useFake();
    await playFull(db, await anon(), 7, 3_000);
    const b = await anon();
    fake.fail = true;
    await playFull(db, b, 9, 3_000); // recordPlay fails silently
    fake.fail = false;
    expect(fake.z.get(lbKey(today))?.size).toBe(1);
    const r = await getResult(b, undefined, Date.now(), db);
    expect(r.rank).toBe(1);
    expect(r.total_players).toBe(2);
    expect(fake.z.get(lbKey(today))?.size).toBe(2); // repaired
    const top = await topEntries(today, 10, db);
    expect(top.total).toBe(2);
    expect(top.entries[0].score).toBe(9);
  });

  it("a rebuild that fails mid-way never publishes a partial board", async () => {
    const fake = useFake();
    for (let i = 0; i < 3; i++) await playFull(db, await anon(), 5 + i, 3_000);
    const before = new Map(fake.z.get(lbKey(today)));
    const origHset = fake.hset.bind(fake);
    let calls = 0;
    fake.hset = async (k: string, obj: Record<string, string>) => {
      if (k.includes(":tmp:") && ++calls === 1) throw new Error("boom");
      return origHset(k, obj);
    };
    const r = await rebuildBoard(today, db);
    expect(r.published).toBe(false);
    expect(fake.z.get(lbKey(today))).toEqual(before);
    expect([...fake.z.keys()].some((k) => k.includes(":tmp:"))).toBe(false);
  });

  it("reads ignore a stale Redis board (e.g. a withdrawn entry) and use Postgres", async () => {
    const fake = useFake();
    await playFull(db, await anon(), 7, 3_000);
    await playFull(db, await anon(), 8, 3_000);
    fake.z.get(lbKey(today))!.set("00000000-0000-0000-0000-000000000000", 1e15); // ghost
    const top = await topEntries(today, 10, db);
    expect(top.total).toBe(2);
    expect(top.entries.map((e) => e.score)).toEqual([8, 7]);
    expect(fake.z.get(lbKey(today))?.size).toBe(2); // repaired
  });

  it("plays longer than an hour rank and display identically in Redis and Postgres", async () => {
    const fake = useFake();
    const t0 = Date.parse(`${today}T00:00:01Z`);
    const slow = await anon();
    const slower = await anon();
    await playFull(db, slow, 8, 400_000, t0); // ~66 min
    await playFull(db, slower, 8, 500_000, t0); // ~83 min
    const viaRedis = await topEntries(today, 10, db);
    setRedisForTests(null);
    const viaPg = await topEntries(today, 10, db);
    expect(viaRedis.entries.map((e) => [e.playId, e.durationMs])).toEqual(viaPg.entries.map((e) => [e.playId, e.durationMs]));
    expect(viaPg.entries.map((e) => e.durationMs)).toEqual([4_000_000, 5_000_000]);
    setRedisForTests(fake as unknown as Redis);
    const [p1] = await db.select().from(schema.plays).where(eq(schema.plays.anonId, slower.anonId!));
    expect(await rankOf(today, p1.id, db)).toEqual({ rank: 2, total: 2 });
  });
});

describe("rate limit", () => {
  it("falls back to the in-memory limiter when Upstash times out", async () => {
    setRedisForTests(new FakeRedis() as unknown as Redis);
    setLimiterForTests("otpEmail", { limit: async () => ({ success: true, reset: 0, reason: "timeout" }) });
    const results = [];
    for (let i = 0; i < RULES.otpEmail.limit + 1; i++) results.push(await rateLimit("otpEmail", "x@example.com"));
    expect(results.at(-1)!.ok).toBe(false);
  });
});
