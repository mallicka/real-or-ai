import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { ClaimDTO } from "@/lib/api-types";
import { getDb, schema, type DB } from "./db";
import { renamePlays, withdrawPlay } from "./leaderboard/store";
import { ensureProfile } from "./account";

const { plays, anonPlayers, dailyPuzzles, profiles } = schema;

/**
 * Merges a device's anonymous plays into an account (idempotent).
 * - Plays for puzzles the account has not played move to the account.
 * - Same-puzzle conflicts keep the account's play; the device play is withdrawn from the
 *   leaderboard and flagged `merged_conflict`.
 * - An anon id already claimed by a different account is left alone.
 */
export async function claimAnon(userId: string, anonId: string, dbArg?: DB): Promise<ClaimDTO> {
  const db = dbArg ?? (await getDb());
  type Moved = { id: string; date: string };
  const r = await db.transaction(async (tx) => {
    const [anon] = await tx.select().from(anonPlayers).where(eq(anonPlayers.id, anonId)).for("update");
    if (!anon || (anon.claimedByUserId && anon.claimedByUserId !== userId)) {
      return { skipped: true, moved: [] as Moved[], conflicts: [] as Moved[] };
    }
    await tx.insert(profiles).values({ userId, handle: anon.handle }).onConflictDoNothing();

    const candidates = await tx
      .select({ id: plays.id, puzzleId: plays.puzzleId, date: dailyPuzzles.puzzleDate, flags: plays.flags })
      .from(plays)
      .innerJoin(dailyPuzzles, eq(dailyPuzzles.id, plays.puzzleId))
      .where(and(eq(plays.anonId, anonId), isNull(plays.userId)));
    const moved: Moved[] = [];
    const conflicts: Moved[] = [];
    if (candidates.length) {
      const owned = await tx
        .select({ puzzleId: plays.puzzleId })
        .from(plays)
        .where(and(eq(plays.userId, userId), inArray(plays.puzzleId, candidates.map((c) => c.puzzleId))));
      const ownedSet = new Set(owned.map((o) => o.puzzleId));
      for (const c of candidates) {
        if (ownedSet.has(c.puzzleId)) {
          if (!c.flags.includes("merged_conflict")) {
            await tx
              .update(plays)
              .set({ leaderboardEligible: false, flags: sql`array_append(${plays.flags}, 'merged_conflict')` })
              .where(eq(plays.id, c.id));
          }
          conflicts.push({ id: c.id, date: c.date });
        } else {
          await tx.update(plays).set({ userId }).where(eq(plays.id, c.id));
          moved.push({ id: c.id, date: c.date });
        }
      }
    }
    if (!anon.claimedByUserId) {
      await tx
        .update(anonPlayers)
        .set({ claimedByUserId: userId, claimedAt: new Date() })
        .where(eq(anonPlayers.id, anonId));
    }
    return { skipped: false, moved, conflicts };
  });

  if (!r.skipped) {
    for (const c of r.conflicts) await withdrawPlay(c.date, c.id);
    if (r.moved.length) {
      const profile = await ensureProfile(userId, db);
      const handle = profile.displayName ?? profile.handle;
      const byDate = new Map<string, { id: string; handle: string }[]>();
      for (const m of r.moved) byDate.set(m.date, [...(byDate.get(m.date) ?? []), { id: m.id, handle }]);
      for (const [date, entries] of byDate) await renamePlays(date, entries);
    }
  }
  return { merged_plays: r.moved.length, conflicts: r.conflicts.length, skipped: r.skipped };
}

/**
 * True when `claimAnon(userId, anonId)` has work to do: the device is unclaimed, or it is
 * claimed by this same account and still has account-less plays (e.g. an anonymous start
 * that committed after login claimed the device). Devices of other accounts never match.
 */
export async function needsClaim(userId: string, anonId: string, dbArg?: DB): Promise<boolean> {
  const db = dbArg ?? (await getDb());
  const [a] = await db
    .select({
      c: anonPlayers.claimedByUserId,
      pending: sql<boolean>`exists (
        select 1 from plays p
        where p.anon_id = "anon_players"."id" and p.user_id is null
          and not ('merged_conflict' = any(p.flags)))`,
    })
    .from(anonPlayers)
    .where(eq(anonPlayers.id, anonId))
    .limit(1);
  if (!a) return false;
  return a.c === null || (a.c === userId && Boolean(a.pending));
}

/** True when the anon id exists and nobody has claimed it yet (cheap PK lookup). */
export async function isUnclaimed(anonId: string, dbArg?: DB): Promise<boolean> {
  const db = dbArg ?? (await getDb());
  const [a] = await db
    .select({ c: anonPlayers.claimedByUserId })
    .from(anonPlayers)
    .where(eq(anonPlayers.id, anonId))
    .limit(1);
  return Boolean(a) && a.c === null;
}
