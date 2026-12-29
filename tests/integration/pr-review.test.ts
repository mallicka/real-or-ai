import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Redis } from "@upstash/redis";
import { NextRequest } from "next/server";
import { freshDb } from "../helpers/db";
import { seedImages } from "../helpers/seed";
import { playFull, safeNow } from "../helpers/play";
import { FakeRedis } from "../helpers/fake-redis";
import { rowsOf, schema, type DB } from "@/server/db";
import { deleteAccountData, ensureAnon, resetAnonData, setDisplayName } from "@/server/account";
import { newUuid } from "@/server/crypto";
import { claimAnon, needsClaim } from "@/server/merge";
import { startPlay, type Identity } from "@/server/game/play";
import { loadPuzzle, invalidatePuzzleCache } from "@/server/game/puzzle";
import { addDays, closesAtMs, utcDate } from "@/server/game/rules";
import { scheduleDay, unscheduleDay } from "@/server/game/scheduler";
import { topEntries } from "@/server/leaderboard/store";
import { setRedisForTests } from "@/server/redis";
import { runDailyCron } from "@/server/cron";
import { retireImage } from "@/server/admin";
import { launchDate } from "@/server/env";
import { getSharePublic } from "@/server/pages";

const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string; emailVerified: boolean } }));
vi.mock("@/server/auth", async (orig) => {
  const actual = await orig<typeof import("@/server/auth")>();
  return { ...actual, getSessionUser: async () => session.user };
});
vi.mock("next/server", async (orig) => {
  const actual = await orig<typeof import("next/server")>();
  return { ...actual, connection: async () => undefined };
});

const { plays, anonPlayers, images, imageReports, profiles, dailyPuzzles } = schema;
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
  session.user = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("#6 leaderboard route limit", () => {
  it("floors fractional limits instead of passing them to SQL", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://test.invalid/db");
    await playFull(db, await anon(), 7, 3_000);
    await playFull(db, await anon(), 8, 3_000);
    const { GET } = await import("@/app/api/leaderboard/route");
    const res = await GET(new NextRequest(`http://localhost/api/leaderboard?date=${today}&limit=1.5`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entries).toHaveLength(1);
    expect(body.total_players).toBe(2);
  });
});

describe("#7 PATCH /api/me/profile", () => {
  it("rejects a missing display_name and keeps the saved name; explicit null clears", async () => {
    session.user = { id: "user_P", email: "p@test", emailVerified: true };
    await setDisplayName("user_P", "Keeper", db);
    const { PATCH } = await import("@/app/api/me/profile/route");
    const patch = (body: string) => PATCH(new Request("http://localhost/api/me/profile", { method: "PATCH", body }));
    for (const body of ["{}", "[]", "not json"]) {
      expect((await patch(body)).status).toBe(422);
    }
    const [kept] = await db.select().from(profiles).where(eq(profiles.userId, "user_P"));
    expect(kept.displayName).toBe("Keeper");
    const ok = await patch(JSON.stringify({ display_name: null }));
    expect(ok.status).toBe(200);
    const [cleared] = await db.select().from(profiles).where(eq(profiles.userId, "user_P"));
    expect(cleared.displayName).toBeNull();
  });
});

describe("#15 account deletion clears device report references", () => {
  it("nulls reporter_anon_id for the deleted claimed devices but keeps the report", async () => {
    const a = await anon();
    await claimAnon("user_R", a.anonId!, db);
    const [img] = await db.select().from(images).limit(1);
    await db.insert(imageReports).values({ imageId: img.id, reason: "other", details: "keep me", reporterAnonId: a.anonId });
    await deleteAccountData("user_R", db);
    const [rep] = await db.select().from(imageReports);
    expect(rep.reporterAnonId).toBeNull();
    expect(rep.details).toBe("keep me");
  });
});

describe("#16 reset-anon on a previously claimed device", () => {
  it("deletes the account-less plays, keeps account plays and the device row", async () => {
    const a = await anon();
    await scheduleDay(addDays(today, -1), db);
    const yesterday = addDays(today, -1);
    // Account play on yesterday's puzzle via this device, then sign-out and an anonymous play today.
    await playFull(db, { userId: "user_S", anonId: a.anonId }, 5, 2_000, Date.parse(`${yesterday}T12:00:00Z`));
    await claimAnon("user_S", a.anonId!, db);
    await playFull(db, a, 6, 3_000);
    const [img] = await db.select().from(images).limit(1);
    await db.insert(imageReports).values({ imageId: img.id, reason: "other", reporterAnonId: a.anonId });

    const r = await resetAnonData(a.anonId!, db);
    expect(r.plays).toBe(1);
    const left = await db.select().from(plays).where(eq(plays.anonId, a.anonId!));
    expect(left.map((p) => p.userId)).toEqual(["user_S"]);
    expect(await db.select().from(anonPlayers).where(eq(anonPlayers.id, a.anonId!))).toHaveLength(1);
    const [rep] = await db.select().from(imageReports);
    expect(rep.reporterAnonId).toBeNull();
  });
});

describe("#17 retirement is atomic with its scoring change", () => {
  it("leaves the image un-retired (retryable) when voiding fails", async () => {
    await playFull(db, await anon(), 0, 2_000);
    const p = (await loadPuzzle(today, db))!;
    const imageId = p.items[3].imageId;
    await db.execute(sql`create function boom() returns trigger language plpgsql as $$ begin raise exception 'void failed'; end $$`);
    await db.execute(sql`create trigger boom before update on puzzle_items for each row execute function boom()`);
    await expect(retireImage(imageId, "admin@test", db)).rejects.toThrow();
    const [img] = await db.select().from(images).where(eq(images.id, imageId));
    expect(img.status).not.toBe("retired");

    await db.execute(sql`drop trigger boom on puzzle_items`);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await retireImage(imageId, "admin@test", db);
    invalidatePuzzleCache();
    expect(r).toMatchObject({ ok: true, effect: "voided" });
    const [after] = await db.select().from(images).where(eq(images.id, imageId));
    expect(after.status).toBe("retired");
  });
});

describe("#18/#19 daily cron", () => {
  it("marks past scheduled images used even when no puzzle is newly archived", async () => {
    const past = addDays(today, -3);
    await scheduleDay(past, db);
    await db.update(dailyPuzzles).set({ status: "archived" }).where(eq(dailyPuzzles.puzzleDate, past));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await runDailyCron(Date.now(), db);
    const res = await db.execute(sql`
      select i.status from images i join puzzle_items pi on pi.image_id = i.id
      join daily_puzzles d on d.id = pi.puzzle_id where d.puzzle_date = ${past}`);
    const statuses = rowsOf<{ status: string }>(res).map((r) => r.status);
    expect(statuses).toHaveLength(10);
    expect(new Set(statuses)).toEqual(new Set(["used"]));
  });

  it("clears an old ua_hash even when ip_hash is null", async () => {
    await playFull(db, await anon(), 5, 3_000);
    await db.execute(sql`update plays set ip_hash = null, ua_hash = 'ua', started_at = now() - interval '31 days'`);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await runDailyCron(Date.now(), db);
    const [p] = await db.select().from(plays);
    expect(p.uaHash).toBeNull();
  });
});

describe("#20 LAUNCH_DATE validation", () => {
  it("rejects impossible calendar dates", () => {
    vi.stubEnv("LAUNCH_DATE", "2026-13-01");
    expect(launchDate()).toBeUndefined();
    vi.stubEnv("LAUNCH_DATE", "2026-02-30");
    expect(launchDate()).toBeUndefined();
    vi.stubEnv("LAUNCH_DATE", "2028-02-29");
    expect(launchDate()).toBe("2028-02-29");
  });
});

describe("#21 unscheduleDay when the puzzle row is already gone", () => {
  it("does not release images if its delete removed nothing", async () => {
    const future = addDays(today, 3);
    await scheduleDay(future, db);
    // Simulate a concurrent unschedule having removed the row: the delete matches nothing.
    await db.execute(sql`create function skipdel() returns trigger language plpgsql as $$ begin return null; end $$`);
    await db.execute(sql`create trigger skipdel before delete on daily_puzzles for each row execute function skipdel()`);
    expect(await unscheduleDay(future, db)).toBe(false);
    const res = await db.execute(sql`
      select i.status from images i join puzzle_items pi on pi.image_id = i.id
      join daily_puzzles d on d.id = pi.puzzle_id where d.puzzle_date = ${future}`);
    expect(new Set(rowsOf<{ status: string }>(res).map((r) => r.status))).toEqual(new Set(["scheduled"]));
  });
});

describe("#22 lazy claim for devices claimed by the same account", () => {
  it("merges an account-less play that landed after the claim, never for other accounts", async () => {
    const a = await anon();
    expect(await needsClaim("user_T", a.anonId!, db)).toBe(true);
    await claimAnon("user_T", a.anonId!, db);
    expect(await needsClaim("user_T", a.anonId!, db)).toBe(false);
    await startPlay(a, {}, safeNow(), db); // anonymous start that committed after the claim
    expect(await needsClaim("user_T", a.anonId!, db)).toBe(true);
    expect(await needsClaim("user_U", a.anonId!, db)).toBe(false);
    await claimAnon("user_T", a.anonId!, db);
    const [p] = await db.select().from(plays).where(eq(plays.anonId, a.anonId!));
    expect(p.userId).toBe("user_T");
    expect(await needsClaim("user_T", a.anonId!, db)).toBe(false);
  });
});

describe("#24 renames lost to a Redis failure", () => {
  it("serves the current Postgres handle once Redis recovers", async () => {
    const fake = new FakeRedis();
    setRedisForTests(fake as unknown as Redis);
    await playFull(db, { userId: "user_V", anonId: (await anon()).anonId }, 7, 3_000);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fake.fail = true;
    await setDisplayName("user_V", "NewName", db);
    fake.fail = false;
    const top = await topEntries(today, 10, db);
    expect(top.entries.map((e) => e.handle)).toEqual(["NewName"]);
  });
});

describe("#26 playFull default clock", () => {
  it("never starts so close to midnight that ten guesses cross into the next day", () => {
    const late = closesAtMs(today) - 15_000;
    const t0 = safeNow(late);
    expect(utcDate(t0 + 10 * 10_000)).toBe(today);
    const noon = Date.parse(`${today}T12:00:00Z`);
    expect(safeNow(noon)).toBe(noon);
  });
});

describe("#33 shared result score", () => {
  it("is computed from the same answers as the grid", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://test.invalid/db");
    await playFull(db, await anon(), 7, 3_000);
    const [p] = await db.select().from(plays);
    // A moderation void the stored score has not caught up with yet.
    await db.update(schema.puzzleItems).set({ voided: true }).where(eq(schema.puzzleItems.position, 9));
    const share = (await getSharePublic(p.shareId))!;
    expect(share.grid.filter(Boolean).length).toBe(8);
    expect(share.score).toBe(8);
  });
});
