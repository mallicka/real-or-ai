import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Redis } from "@upstash/redis";
import { freshDb } from "../helpers/db";
import { seedImages } from "../helpers/seed";
import { playFull } from "../helpers/play";
import { FakeRedis } from "../helpers/fake-redis";
import { schema, type DB } from "@/server/db";
import { deleteAccountData, ensureAnon } from "@/server/account";
import { newUuid, signAnonId, ANON_COOKIE } from "@/server/crypto";
import { claimAnon } from "@/server/merge";
import { startPlay, type Identity } from "@/server/game/play";
import { loadPuzzle, invalidatePuzzleCache } from "@/server/game/puzzle";
import { addDays, utcDate } from "@/server/game/rules";
import { scheduleDay } from "@/server/game/scheduler";
import { lbKey, nameKey, topEntries } from "@/server/leaderboard/store";
import { setRedisForTests } from "@/server/redis";
import { retireImage } from "@/server/admin";

// --- next/headers stand-in: a cookie jar that records set() options -------------------
type SetCall = { name: string; value: string; opts?: Record<string, unknown> };
const jar = vi.hoisted(() => {
  const values = new Map<string, string>();
  const sets: { name: string; value: string; opts?: Record<string, unknown> }[] = [];
  return {
    values,
    sets,
    api: {
      get: (n: string) => (values.has(n) ? { name: n, value: values.get(n)! } : undefined),
      has: (n: string) => values.has(n),
      set: (n: string, v: string, opts?: Record<string, unknown>) => {
        sets.push({ name: n, value: v, opts });
        if (opts?.maxAge === 0) values.delete(n);
        else values.set(n, v);
      },
      delete: (n: string) => {
        sets.push({ name: n, value: "", opts: { deleted: true } });
        values.delete(n);
      },
    },
  };
});
vi.mock("next/headers", () => ({
  cookies: async () => jar.api,
  headers: async () => new Headers(),
}));
const neon = vi.hoisted(() => ({ signOut: async (): Promise<unknown> => ({ ok: true }) }));
vi.mock("@neon/auth/next/server", () => ({
  createNeonAuth: () => ({ signOut: () => neon.signOut() }),
}));

// getRedis with an optional delay, to let concurrent callers interleave at that await.
const redisDelay = vi.hoisted(() => ({ ms: 0, backoff: false }));
vi.mock("@/server/redis", async (orig) => {
  const actual = await orig<typeof import("@/server/redis")>();
  return {
    ...actual,
    getRedis: async (...args: Parameters<typeof actual.getRedis>) => {
      if (redisDelay.ms) await new Promise((r) => setTimeout(r, redisDelay.ms));
      if (redisDelay.backoff && !args[0]?.ignoreBackoff) return null; // simulated error backoff
      return actual.getRedis(...args);
    },
  };
});

let db: DB;
const today = utcDate();

async function anon(): Promise<Identity> {
  const id = newUuid();
  await ensureAnon(id, db);
  return { userId: null, anonId: id };
}

function useFake() {
  const fake = new FakeRedis();
  setRedisForTests(fake as unknown as Redis);
  return fake;
}

beforeEach(async () => {
  db = await freshDb();
  await seedImages(db, 30, 30);
  jar.values.clear();
  jar.sets.length = 0;
});

afterEach(() => {
  redisDelay.ms = 0;
  redisDelay.backoff = false;
  vi.unstubAllEnvs();
  (globalThis as { __roaiNeonAuth?: unknown }).__roaiNeonAuth = undefined;
});

describe("sign-out fallback expires Neon cookies with the SDK's attributes", () => {
  it("sets Secure/HttpOnly/SameSite=Lax/path=/ and maxAge 0 when Neon sign-out fails", async () => {
    vi.stubEnv("NEON_AUTH_BASE_URL", "https://auth.example.test");
    vi.stubEnv("NEON_AUTH_COOKIE_SECRET", "x".repeat(40));
    neon.signOut = async () => {
      throw new Error("neon down");
    };
    jar.values.set("__Secure-neon-auth.session_token", "tok");
    jar.values.set("__Secure-neon-auth.local.session_data", "data");
    const { signOutServer } = await import("@/server/auth");
    expect(await signOutServer()).toBe(false);
    const expiries = jar.sets.filter((s: SetCall) => s.name.startsWith("__Secure-neon-auth."));
    expect(expiries.map((s) => s.name).sort()).toEqual([
      "__Secure-neon-auth.local.session_data",
      "__Secure-neon-auth.session_token",
    ]);
    for (const s of expiries) {
      expect(s.value).toBe("");
      expect(s.opts).toEqual({ path: "/", httpOnly: true, secure: true, sameSite: "lax", maxAge: 0 });
    }
  });
});

describe("leaderboard Redis keys are versioned", () => {
  it("writes to versioned keys and ignores a legacy-format board", async () => {
    const fake = useFake();
    expect(lbKey(today)).not.toBe(`lb:${today}`);
    expect(nameKey(today)).not.toBe(`lbname:${today}`);
    await playFull(db, await anon(), 7, 3_000);
    expect(fake.z.get(lbKey(today))?.size).toBe(1);
    expect(fake.z.has(`lb:${today}`)).toBe(false);
  });
});

describe("board repair cooldown", () => {
  it("concurrent stale reads on one instance trigger a single rebuild", async () => {
    const fake = useFake();
    await playFull(db, await anon(), 7, 3_000);
    await playFull(db, await anon(), 8, 3_000);
    fake.z.get(lbKey(today))!.set("00000000-0000-0000-0000-000000000000", 1e15); // ghost → stale
    let publishes = 0;
    const origRename = fake.rename.bind(fake);
    fake.rename = async (src: string, dst: string) => {
      if (dst === lbKey(today)) publishes++;
      return origRename(src, dst);
    };
    redisDelay.ms = 20;
    const results = await Promise.all(Array.from({ length: 5 }, () => topEntries(today, 10, db)));
    for (const r of results) expect(r.entries.map((e) => e.score)).toEqual([8, 7]);
    expect(publishes).toBe(1);
  });
});

describe("retirement when the board rebuild fails", () => {
  it("drops the Redis board so reads fall back to Postgres scores", async () => {
    const fake = useFake();
    await playFull(db, await anon(), 0, 2_000);
    expect(fake.z.get(lbKey(today))?.size).toBe(1);
    fake.rename = async () => {
      throw new Error("publish failed");
    };
    const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const p = (await loadPuzzle(today, db))!;
    const r = await retireImage(p.items[3].imageId, "admin@test", db);
    warn.mockRestore();
    invalidatePuzzleCache();
    expect(r).toMatchObject({ ok: true, effect: "voided", boardRebuilt: false });
    expect(fake.z.has(lbKey(today))).toBe(false);
    expect(fake.h.has(nameKey(today))).toBe(false);
    const top = await topEntries(today, 10, db);
    expect(top.entries[0].score).toBe(1); // voided item now counts as correct
  });
});

describe("retirement while Redis is in error backoff", () => {
  it("does not report the board as rebuilt and drops the stale Redis board", async () => {
    const fake = useFake();
    await playFull(db, await anon(), 0, 2_000);
    expect(fake.z.get(lbKey(today))?.size).toBe(1);
    const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const p = (await loadPuzzle(today, db))!;
    redisDelay.backoff = true;
    const r = await retireImage(p.items[3].imageId, "admin@test", db);
    redisDelay.backoff = false;
    warn.mockRestore();
    invalidatePuzzleCache();
    expect(r).toMatchObject({ ok: true, effect: "voided", boardRebuilt: false });
    expect(fake.z.has(lbKey(today))).toBe(false);
    expect(fake.h.has(nameKey(today))).toBe(false);
  });
});

describe("identity: orphaned device cookies are rotated", () => {
  it("a signed cookie whose device row was deleted gets a fresh anon id on play start", async () => {
    vi.stubEnv("ANON_COOKIE_SECRET", "s".repeat(40));
    const other = await anon(); // another browser of the same account
    await claimAnon("user_del", other.anonId!, db);
    await deleteAccountData("user_del", db);
    jar.values.set(ANON_COOKIE, signAnonId(other.anonId!));

    const { getIdentity } = await import("@/server/identity");
    const ident = await getIdentity({ createAnon: true });
    expect(ident.anonId).not.toBeNull();
    expect(ident.anonId).not.toBe(other.anonId);
    const rows = await db.select().from(schema.anonPlayers).where(eq(schema.anonPlayers.id, ident.anonId!));
    expect(rows).toHaveLength(1);
    // The play insert no longer violates plays.anon_id's foreign key.
    await expect(startPlay(ident, {}, Date.now(), db)).resolves.toBeTruthy();
  });
});

describe("scheduler: never commits a puzzle with an image that stopped being approved", () => {
  async function retireOnFirstItemInsert(when: "first_attempt" | "always") {
    await db.execute(sql.raw(`create sequence if not exists test_sched_attempt`));
    await db.execute(
      sql.raw(`
      create or replace function test_retire_picked() returns trigger as $$
      begin
        if new.position = 0 and ('${when}' = 'always' or nextval('test_sched_attempt') = 1) then
          update images set status = 'retired' where id = new.image_id;
        end if;
        return new;
      end $$ language plpgsql`),
    );
    await db.execute(
      sql.raw(`create trigger test_retire_picked before insert on puzzle_items
        for each row execute function test_retire_picked()`),
    );
  }

  it("retries with a fresh pool when a picked image is retired mid-schedule", async () => {
    await retireOnFirstItemInsert("first_attempt");
    const date = addDays(today, 5);
    const out = await scheduleDay(date, db);
    expect(out.status).toBe("created");
    const p = (await loadPuzzle(date, db))!;
    const imgs = await db.select().from(schema.images);
    const byId = new Map(imgs.map((i) => [i.id, i.status]));
    expect(p.items.map((i) => byId.get(i.imageId))).toEqual(Array(10).fill("scheduled"));
  });

  it("gives up rather than committing when the conflict persists", async () => {
    await retireOnFirstItemInsert("always");
    const date = addDays(today, 6);
    await expect(scheduleDay(date, db)).rejects.toThrow(/pool changed/);
    expect(await db.select().from(schema.dailyPuzzles).where(eq(schema.dailyPuzzles.puzzleDate, date))).toHaveLength(0);
  });
});
