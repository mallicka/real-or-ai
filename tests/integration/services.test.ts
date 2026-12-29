import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Redis } from "@upstash/redis";
import { freshDb } from "../helpers/db";
import { seedImages } from "../helpers/seed";
import { playFull } from "../helpers/play";
import { FakeRedis } from "../helpers/fake-redis";
import { schema, type DB } from "@/server/db";
import { deleteAccountData, ensureAnon, ensureProfile, resetAnonData, setDisplayName } from "@/server/account";
import { newUuid } from "@/server/crypto";
import { claimAnon, isUnclaimed } from "@/server/merge";
import { getResult, startPlay, type Identity } from "@/server/game/play";
import { getStats } from "@/server/game/stats";
import { addDays, utcDate } from "@/server/game/rules";
import { ensureScheduled, scheduleDay, unscheduleDay } from "@/server/game/scheduler";
import { lbKey, rankOf, topEntries, rebuildBoard } from "@/server/leaderboard/store";
import { setRedisForTests } from "@/server/redis";
import { runDailyCron } from "@/server/cron";
import { retireImage, resolveReport } from "@/server/admin";
import { createReport } from "@/server/report";
import { loadPuzzle, invalidatePuzzleCache } from "@/server/game/puzzle";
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

describe("leaderboard", () => {
  async function scenario() {
    const a = await anon();
    const b = await anon();
    const c = await anon();
    const d = await anon();
    await playFull(db, a, 7, 3_000);
    await playFull(db, b, 9, 5_000);
    await playFull(db, c, 9, 4_000);
    await playFull(db, d, 9, 100); // too fast: excluded, but told so
    return { a, b, c, d };
  }

  it("ranks score desc, duration asc (Postgres path)", async () => {
    await scenario();
    const { entries, total } = await topEntries(today, 100, db);
    expect(total).toBe(3);
    expect(entries.map((e) => [e.score, e.durationMs])).toEqual([[9, 40_000], [9, 50_000], [7, 30_000]]);
    expect(entries[0].handle).toMatch(/\d{4}$/);
  });

  it("Redis path matches Postgres; own rank; falls back when Redis fails", async () => {
    const fake = new FakeRedis();
    setRedisForTests(fake as unknown as Redis);
    const { a, c } = await scenario();
    expect(fake.z.get(lbKey(today))?.size).toBe(3);
    const viaRedis = await topEntries(today, 100, db);
    setRedisForTests(null);
    const viaPg = await topEntries(today, 100, db);
    expect(viaRedis.entries.map((e) => [e.playId, e.score, e.durationMs, e.handle])).toEqual(
      viaPg.entries.map((e) => [e.playId, e.score, e.durationMs, e.handle]),
    );
    setRedisForTests(fake as unknown as Redis);
    const ra = await getResult(a, undefined, Date.now(), db);
    expect(ra.rank).toBe(3);
    expect(ra.total_players).toBe(3);
    expect(ra.percentile).toBe(0);
    const rc = await getResult(c, undefined, Date.now(), db);
    expect(rc.rank).toBe(1);
    expect(rc.percentile).toBe(100);
    fake.fail = true;
    const pc = await topEntries(today, 100, db);
    expect(pc.total).toBe(3);
  });

  it("rebuilds an empty (flushed) Redis board from Postgres", async () => {
    await scenario();
    const fake = new FakeRedis();
    setRedisForTests(fake as unknown as Redis);
    const r = await topEntries(today, 2, db);
    expect(r.entries).toHaveLength(2);
    expect(r.total).toBe(3);
    expect(fake.z.get(lbKey(today))?.size).toBe(3);
  });

  it("limits to top N and includes anonymous handles", async () => {
    for (let i = 0; i < 5; i++) await playFull(db, await anon(), i + 3, 2_000);
    const r = await topEntries(today, 3, db);
    expect(r.entries).toHaveLength(3);
    expect(r.total).toBe(5);
    expect(r.entries.map((e) => e.rank)).toEqual([1, 2, 3]);
  });
});

describe("anon merge on login", () => {
  it("moves anon plays to the account and adopts the anon handle", async () => {
    const a = await anon();
    await playFull(db, a, 8);
    const r = await claimAnon("user_A", a.anonId!, db);
    expect(r).toEqual({ merged_plays: 1, conflicts: 0, skipped: false });
    const profile = await ensureProfile("user_A", db);
    const [anonRow] = await db.select().from(schema.anonPlayers).where(eq(schema.anonPlayers.id, a.anonId!));
    expect(profile.handle).toBe(anonRow.handle);
    const stats = await getStats({ userId: "user_A", anonId: null }, Date.now(), db);
    expect(stats.completed).toBe(1);
    expect(await isUnclaimed(a.anonId!, db)).toBe(false);
    // idempotent
    expect(await claimAnon("user_A", a.anonId!, db)).toEqual({ merged_plays: 0, conflicts: 0, skipped: false });
  });

  it("conflict: the account's play wins and the device play leaves the leaderboard", async () => {
    const fake = new FakeRedis();
    setRedisForTests(fake as unknown as Redis);
    const deviceA = await anon();
    await playFull(db, { userId: "user_B", anonId: deviceA.anonId }, 6);
    const deviceB = await anon();
    await playFull(db, deviceB, 9);
    expect((await topEntries(today, 100, db)).total).toBe(2);
    const r = await claimAnon("user_B", deviceB.anonId!, db);
    expect(r.conflicts).toBe(1);
    expect(r.merged_plays).toBe(0);
    const board = await topEntries(today, 100, db);
    expect(board.total).toBe(1);
    expect(board.entries[0].score).toBe(6);
    setRedisForTests(null);
    expect((await topEntries(today, 100, db)).total).toBe(1);
    // the logged-in user on device B sees the account's play
    const res = await getResult({ userId: "user_B", anonId: deviceB.anonId }, undefined, Date.now(), db);
    expect(res.score).toBe(6);
    const stats = await getStats({ userId: "user_B", anonId: null }, Date.now(), db);
    expect(stats.completed).toBe(1);
  });

  it("played anonymously then logged in mid-day: no second play", async () => {
    const a = await anon();
    await playFull(db, a, 5);
    await claimAnon("user_C", a.anonId!, db);
    const again = await startPlay({ userId: "user_C", anonId: a.anonId }, {}, Date.now(), db);
    expect(again?.status).toBe("complete");
    expect((await db.select().from(schema.plays)).length).toBe(1);
  });

  it("an anon id claimed by another account is left alone", async () => {
    const a = await anon();
    await playFull(db, a, 5);
    await claimAnon("user_D", a.anonId!, db);
    expect(await claimAnon("user_E", a.anonId!, db)).toEqual({ merged_plays: 0, conflicts: 0, skipped: true });
  });

  it("merges an in-progress play so it can be finished as the account", async () => {
    const a = await anon();
    await startPlay(a, {}, Date.now(), db);
    await claimAnon("user_F", a.anonId!, db);
    const r = await playFull(db, { userId: "user_F", anonId: a.anonId }, 10);
    expect(r.score).toBe(10);
    expect(r.logged_in).toBe(true);
  });
});

describe("profile and account", () => {
  it("display names are validated and shown on the board", async () => {
    const fake = new FakeRedis();
    setRedisForTests(fake as unknown as Redis);
    const a = await anon();
    await claimAnon("user_G", a.anonId!, db);
    await playFull(db, { userId: "user_G", anonId: a.anonId }, 7);
    expect((await setDisplayName("user_G", "x", db)).ok).toBe(false);
    expect(await setDisplayName("user_G", "Grace H", db)).toEqual({ ok: true, display_name: "Grace H" });
    expect((await topEntries(today, 10, db)).entries[0].handle).toBe("Grace H");
    setRedisForTests(null);
    expect((await topEntries(today, 10, db)).entries[0].handle).toBe("Grace H");
  });

  it("account deletion removes plays, merged devices and profile", async () => {
    const a = await anon();
    await playFull(db, a, 7);
    await claimAnon("user_H", a.anonId!, db);
    const r = await deleteAccountData("user_H", db);
    expect(r.plays).toBe(1);
    expect(await db.select().from(schema.plays)).toHaveLength(0);
    expect(await db.select().from(schema.profiles)).toHaveLength(0);
    expect(await db.select().from(schema.anonPlayers).where(eq(schema.anonPlayers.id, a.anonId!))).toHaveLength(0);
    expect((await topEntries(today, 10, db)).total).toBe(0);
  });

  it("reset clears an unclaimed device's data", async () => {
    const a = await anon();
    await playFull(db, a, 7);
    expect((await resetAnonData(a.anonId!, db)).plays).toBe(1);
    expect(await db.select().from(schema.plays)).toHaveLength(0);
  });
});

describe("stats and streaks over days", () => {
  it("counts consecutive days for the identity", async () => {
    const a = await anon();
    const day = 86_400_000;
    const t = Date.now();
    await playFull(db, a, 6, 2_000, t - 2 * day);
    await playFull(db, a, 8, 2_000, t - day);
    await playFull(db, a, 10, 2_000, t);
    const s = await getStats(a, t, db);
    expect(s.completed).toBe(3);
    expect(s.current_streak).toBe(3);
    expect(s.perfect_days).toBe(1);
    expect(s.history[0].score).toBe(10);
  });
});

describe("scheduler and cron", () => {
  it("never reuses images and stops when the pool runs out", async () => {
    const r = await ensureScheduled(10, today, db);
    expect(r.filter((x) => x.status === "created")).toHaveLength(6);
    expect(r.at(-1)!.status).toBe("insufficient_pool");
    const items = await db.select().from(schema.puzzleItems);
    expect(new Set(items.map((i) => i.imageId)).size).toBe(items.length);
  });

  it("is idempotent and concurrent-safe", async () => {
    const results = await Promise.all([scheduleDay(today, db), scheduleDay(today, db), scheduleDay(today, db)]);
    expect(results.filter((r) => r.status === "created")).toHaveLength(1);
    expect(await db.select().from(schema.dailyPuzzles)).toHaveLength(1);
  });

  it("cron schedules ahead, archives the past, expires stale plays, records heartbeat", async () => {
    const yesterday = addDays(today, -1);
    await scheduleDay(yesterday, db);
    const a = await anon();
    await startPlay(a, {}, Date.parse(`${yesterday}T12:00:00Z`), db);
    const r = await runDailyCron(Date.parse(`${today}T00:45:00Z`), db);
    expect(r.ok).toBe(true);
    expect(r.expired).toBe(1);
    const [p] = await db.select().from(schema.dailyPuzzles).where(eq(schema.dailyPuzzles.puzzleDate, yesterday));
    expect(p.status).toBe("archived");
    const again = await runDailyCron(Date.parse(`${today}T00:50:00Z`), db);
    expect(again.scheduled.every((s) => s.status !== "created")).toBe(true);
    const meta = await db.select().from(schema.appMeta);
    expect(meta[0].key).toBe("cron:last_ok");
  });

  it("unschedules only future unplayed days", async () => {
    await scheduleDay(addDays(today, 3), db);
    expect(await unscheduleDay(addDays(today, 3), db)).toBe(true);
    expect(await db.select().from(schema.puzzleItems)).toHaveLength(0);
    const imgs = await db.select().from(schema.images).where(eq(schema.images.status, "scheduled"));
    expect(imgs).toHaveLength(0);
  });
});

describe("moderation", () => {
  it("retiring a live image voids it: counted correct for everyone, board rebuilt", async () => {
    const a = await anon();
    const before = await playFull(db, a, 0, 2_000);
    expect(before.score).toBe(0);
    const p = (await loadPuzzle(today, db))!;
    await retireImage(p.items[3].imageId, "admin@test", db);
    invalidatePuzzleCache();
    const after = await getResult(a, undefined, Date.now(), db);
    expect(after.score).toBe(1);
    expect(after.items[3].voided).toBe(true);
    expect(after.items[3].credit).toBeNull();
    expect(after.items[3].url).toBe("/removed.svg");
    expect((await rankOf(today, (await db.select().from(schema.plays))[0].id, db)).rank).toBe(1);
    await rebuildBoard(today, db);
  });

  it("reports only for images that have appeared; resolve-retire works", async () => {
    const a = await anon();
    const s = (await startPlay(a, {}, Date.now(), db)) as InProgressDTO;
    const future = await scheduleDay(addDays(today, 2), db);
    expect(future.status).toBe("created");
    const futureImg = (await loadPuzzle(addDays(today, 2), db))!.items[0].publicId;
    expect(await createReport({ public_id: futureImg, reason: "self" }, a, db)).toBeNull();
    const rep = await createReport({ public_id: s.items[0].public_id, reason: "self", details: "me" }, a, db);
    expect(rep?.id).toBeTruthy();
    await resolveReport(rep!.id, "retire", "admin@test", db);
    const [r] = await db.select().from(schema.imageReports);
    expect(r.status).toBe("resolved_removed");
  });
});

describe("takedown without image id", () => {
  it("stores a described report and lists it for admins", async () => {
    const { reportSchema } = await import("@/server/report");
    const { listReports } = await import("@/server/admin");
    expect(reportSchema.safeParse({ reason: "self", details: "short" }).success).toBe(false);
    const input = reportSchema.parse({ reason: "self", details: "Puzzle #3, portrait 4 is me", contact_email: "me@example.com" });
    const a = await anon();
    expect((await createReport(input, a, db))?.id).toBeTruthy();
    const list = await listReports("open", db);
    expect(list[0].url).toBeNull();
    await resolveReport(list[0].id, "retire", "admin@test", db);
    expect((await db.select().from(schema.imageReports))[0].status).toBe("resolved_kept");
  });
});
