import "server-only";
import { asc, eq } from "drizzle-orm";
import { getDb, schema, type DB } from "../db";
import { imageUrl, REMOVED_IMAGE_URL } from "../env";
import { closesAtMs, utcDate, type Label } from "./rules";
import { scheduleDay } from "./scheduler";

const { images, dailyPuzzles, puzzleItems } = schema;

/** Server-only view of a puzzle INCLUDING labels. Never serialize this to a client. */
export type PuzzleItem = {
  position: number;
  imageId: string;
  publicId: string;
  width: number;
  height: number;
  label: Label;
  voided: boolean;
  retired: boolean;
  credit: {
    source: string;
    source_url: string | null;
    author_name: string | null;
    author_url: string | null;
    license: string;
    generator_model: string | null;
  };
};
export type Puzzle = { id: string; date: string; number: number; items: PuzzleItem[] };

const TTL_MS = 30_000;
const cache = new Map<string, { at: number; p: Puzzle | null }>();

export function invalidatePuzzleCache(date?: string) {
  if (date) cache.delete(date);
  else cache.clear();
}

export async function loadPuzzle(date: string, dbArg?: DB): Promise<Puzzle | null> {
  const hit = cache.get(date);
  if (hit && Date.now() - hit.at < TTL_MS && hit.p) return hit.p;
  const db = dbArg ?? (await getDb());
  const [p] = await db.select().from(dailyPuzzles).where(eq(dailyPuzzles.puzzleDate, date)).limit(1);
  if (!p) return null;
  const rows = await db
    .select({
      position: puzzleItems.position,
      voided: puzzleItems.voided,
      img: images,
    })
    .from(puzzleItems)
    .innerJoin(images, eq(images.id, puzzleItems.imageId))
    .where(eq(puzzleItems.puzzleId, p.id))
    .orderBy(asc(puzzleItems.position));
  const puzzle: Puzzle = {
    id: p.id,
    date: p.puzzleDate,
    number: p.puzzleNumber,
    items: rows.map((r) => ({
      position: r.position,
      imageId: r.img.id,
      publicId: r.img.publicId,
      width: r.img.width,
      height: r.img.height,
      label: r.img.label,
      voided: r.voided,
      retired: r.img.status === "retired",
      credit: {
        source: r.img.source,
        source_url: r.img.sourceUrl,
        author_name: r.img.authorName,
        author_url: r.img.authorUrl,
        license: r.img.license,
        generator_model: r.img.generatorModel,
      },
    })),
  };
  cache.set(date, { at: Date.now(), p: puzzle });
  return puzzle;
}

/** Today's puzzle, scheduling it lazily if the cron hasn't run. Null if the pool is empty. */
export async function getTodayPuzzle(now = Date.now(), dbArg?: DB): Promise<Puzzle | null> {
  const date = utcDate(now);
  const existing = await loadPuzzle(date, dbArg);
  if (existing) return existing;
  const r = await scheduleDay(date, dbArg);
  if (r.status === "insufficient_pool") return null;
  return loadPuzzle(date, dbArg);
}

export function itemUrl(item: Pick<PuzzleItem, "publicId" | "voided" | "retired">): string {
  return item.voided || item.retired ? REMOVED_IMAGE_URL : imageUrl(item.publicId);
}

export type TodayStatus =
  | { status: "available"; puzzle_date: string; puzzle_number: number; item_count: number; closes_at: string }
  | { status: "unavailable"; reason: "no_puzzle" | "no_database" };

export function todayStatusOf(p: Puzzle): TodayStatus {
  return {
    status: "available",
    puzzle_date: p.date,
    puzzle_number: p.number,
    item_count: p.items.length,
    closes_at: new Date(closesAtMs(p.date)).toISOString(),
  };
}
