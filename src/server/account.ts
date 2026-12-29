import { and, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { getDb, schema, type DB } from "./db";
import { generateHandle, validateDisplayName } from "./game/handles";
import { addDays, utcDate } from "./game/rules";
import { renamePlays, withdrawPlay } from "./leaderboard/store";

const { profiles, anonPlayers, plays, dailyPuzzles, imageReports } = schema;
export type Profile = typeof profiles.$inferSelect;

export async function ensureProfile(userId: string, dbArg?: DB): Promise<Profile> {
  const db = dbArg ?? (await getDb());
  const [existing] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (existing) return existing;
  await db.insert(profiles).values({ userId, handle: generateHandle() }).onConflictDoNothing();
  const [p] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  return p;
}

/** Creates the anon_players row for a fresh device id (idempotent). */
export async function ensureAnon(anonId: string, dbArg?: DB): Promise<{ id: string; handle: string }> {
  const db = dbArg ?? (await getDb());
  await db.insert(anonPlayers).values({ id: anonId, handle: generateHandle() }).onConflictDoNothing();
  const [a] = await db.select().from(anonPlayers).where(eq(anonPlayers.id, anonId)).limit(1);
  return a;
}

export async function anonHandle(anonId: string, dbArg?: DB): Promise<string | null> {
  const db = dbArg ?? (await getDb());
  const [a] = await db.select({ h: anonPlayers.handle }).from(anonPlayers).where(eq(anonPlayers.id, anonId)).limit(1);
  return a?.h ?? null;
}

async function recentPlaysOf(db: DB, userId: string) {
  return db
    .select({ id: plays.id, date: dailyPuzzles.puzzleDate })
    .from(plays)
    .innerJoin(dailyPuzzles, eq(dailyPuzzles.id, plays.puzzleId))
    .where(and(eq(plays.userId, userId), gte(dailyPuzzles.puzzleDate, addDays(utcDate(), -2))));
}

export type SetNameResult = { ok: true; display_name: string | null } | { ok: false; error: string };

/** Sets (or clears with null/"") the public display name. */
export async function setDisplayName(userId: string, raw: unknown, dbArg?: DB): Promise<SetNameResult> {
  const db = dbArg ?? (await getDb());
  const profile = await ensureProfile(userId, db);
  let value: string | null = null;
  if (raw !== null && raw !== "") {
    const check = validateDisplayName(raw);
    if (!check.ok) return check;
    value = check.value;
  }
  await db.update(profiles).set({ displayName: value, updatedAt: new Date() }).where(eq(profiles.userId, userId));
  const handle = value ?? profile.handle;
  const recent = await recentPlaysOf(db, userId);
  const byDate = new Map<string, { id: string; handle: string }[]>();
  for (const r of recent) byDate.set(r.date, [...(byDate.get(r.date) ?? []), { id: r.id, handle }]);
  for (const [date, entries] of byDate) await renamePlays(date, entries);
  return { ok: true, display_name: value };
}

/** Deletes every piece of app data tied to the account (plays, merged devices, profile). */
export async function deleteAccountData(userId: string, dbArg?: DB): Promise<{ plays: number }> {
  const db = dbArg ?? (await getDb());
  const r = await db.transaction(async (tx) => {
    const anons = await tx.select({ id: anonPlayers.id }).from(anonPlayers).where(eq(anonPlayers.claimedByUserId, userId));
    const anonIds = anons.map((a) => a.id);
    // Device plays only when they are not bound to another account (shared devices).
    const where = anonIds.length
      ? or(eq(plays.userId, userId), and(inArray(plays.anonId, anonIds), isNull(plays.userId)))
      : eq(plays.userId, userId);
    const doomed = await tx
      .select({ id: plays.id, date: dailyPuzzles.puzzleDate })
      .from(plays)
      .innerJoin(dailyPuzzles, eq(dailyPuzzles.id, plays.puzzleId))
      .where(where);
    if (doomed.length) await tx.delete(plays).where(inArray(plays.id, doomed.map((d) => d.id)));
    if (anonIds.length) await tx.delete(anonPlayers).where(inArray(anonPlayers.id, anonIds));
    await tx.update(imageReports).set({ reporterUserId: null }).where(eq(imageReports.reporterUserId, userId));
    if (anonIds.length) {
      await tx.update(imageReports).set({ reporterAnonId: null }).where(inArray(imageReports.reporterAnonId, anonIds));
    }
    await tx.delete(profiles).where(eq(profiles.userId, userId));
    return doomed;
  });
  for (const d of r) await withdrawPlay(d.date, d.id);
  return { plays: r.length };
}

/**
 * Clears a device's anonymous (account-less) data. An unclaimed device row is deleted too;
 * a claimed one is kept, since account-bound plays still reference it.
 */
export async function resetAnonData(anonId: string, dbArg?: DB): Promise<{ plays: number }> {
  const db = dbArg ?? (await getDb());
  const r = await db.transaction(async (tx) => {
    const [a] = await tx.select().from(anonPlayers).where(eq(anonPlayers.id, anonId)).for("update");
    if (!a) return [];
    const doomed = await tx
      .select({ id: plays.id, date: dailyPuzzles.puzzleDate })
      .from(plays)
      .innerJoin(dailyPuzzles, eq(dailyPuzzles.id, plays.puzzleId))
      .where(and(eq(plays.anonId, anonId), isNull(plays.userId)));
    if (doomed.length) await tx.delete(plays).where(inArray(plays.id, doomed.map((d) => d.id)));
    await tx.update(imageReports).set({ reporterAnonId: null }).where(eq(imageReports.reporterAnonId, anonId));
    if (!a.claimedByUserId) await tx.delete(anonPlayers).where(eq(anonPlayers.id, anonId));
    return doomed;
  });
  for (const d of r) await withdrawPlay(d.date, d.id);
  return { plays: r.length };
}
