import { promises as fs } from "node:fs";
import sharp from "sharp";
import { sha256Hex } from "@/server/crypto";
import { getDb, schema } from "@/server/db";
import { ensureScheduled, poolDaysRemaining } from "@/server/game/scheduler";
import { utcDate } from "@/server/game/rules";
import { CliError, DIR_OPTION, parseCli, parsePositiveInt, resolveContentDir, runMain } from "../lib/cli";
import { entryExcludedMatch } from "../lib/excluded";
import { cdnObjectAvailable, hasUploadRecord, ingestDestination, usesRealPostgres } from "../lib/ingest-check";
import { loadManifest } from "../lib/manifest";
import { TARGET_HEIGHT, TARGET_WIDTH } from "../lib/normalize";
import { loadState, normalizedPath } from "../lib/state";

const HELP = `Insert approved, normalized images into Postgres and schedule upcoming days.

Usage: pnpm images:ingest [--dir <path>] [--days N] [--dry-run] [--allow-missing-upload]

  --dir <path>     content dir (default: $CONTENT_DIR or ../real-or-ai-assets)
  --days N         schedule N days starting today (UTC) (default 14)
  --dry-run        validate and print what would be inserted; no database access
  --allow-missing-upload
                   with a real Postgres DATABASE_URL, ingest entries even if images:upload has no record of
                   them (and skip the CDN availability check)

Database: DATABASE_URL (Postgres) or LOCAL_PGLITE_DIR (embedded PGlite).
Only "approved": true entries are ingested; inserts are idempotent.
With a real Postgres (not PGlite), each entry must have an upload record for R2_BUCKET (any bucket if
unset) matching its current bytes, and, when IMAGE_CDN_BASE is https, must answer a HEAD request there.`;

type Row = typeof schema.images.$inferInsert;

async function main() {
  const args = parseCli(
    process.argv.slice(2),
    {
      ...DIR_OPTION,
      days: { type: "string" },
      "dry-run": { type: "boolean" },
      "allow-missing-upload": { type: "boolean" },
    },
    HELP,
  );
  const days = parsePositiveInt(args.days, "days", 14, 60);
  const dryRun = Boolean(args["dry-run"]);
  const dir = resolveContentDir(args.dir);
  const entries = await loadManifest(dir);
  const state = await loadState(dir);
  // Scheduling an image that never reached the CDN yields an unplayable puzzle.
  const requireUpload = usesRealPostgres() && !args["allow-missing-upload"];
  const uploadDest = ingestDestination();
  const cdnBase = process.env.IMAGE_CDN_BASE?.startsWith("https://") ? process.env.IMAGE_CDN_BASE : undefined;
  if (requireUpload) {
    console.log(
      `Real Postgres: requiring upload records for ${uploadDest ? `bucket ${uploadDest.bucket}` : "any bucket (R2_BUCKET unset)"}` +
        `${cdnBase && !dryRun ? ` and CDN availability at ${cdnBase}` : ""}`,
    );
  }

  const rows: Row[] = [];
  let errors = 0;
  let unapproved = 0;
  for (const [i, e] of entries.entries()) {
    if (e.approved !== true) {
      unapproved++;
      continue;
    }
    const hit = entryExcludedMatch(e);
    if (hit) {
      errors++;
      console.error(`error: entry ${i} (${e.file}): excluded source "${hit}"; skipped`);
      continue;
    }
    const rec = state.normalized[e.file];
    if (!rec) {
      errors++;
      console.error(`error: entry ${i} (${e.file}): not normalized yet (run images:normalize); skipped`);
      continue;
    }
    let buf: Buffer;
    try {
      buf = await fs.readFile(normalizedPath(dir, rec.public_id));
    } catch {
      errors++;
      console.error(`error: entry ${i} (${e.file}): normalized file missing (re-run images:normalize); skipped`);
      continue;
    }
    const meta = await sharp(buf).metadata();
    if (meta.format !== "webp" || meta.width !== TARGET_WIDTH || meta.height !== TARGET_HEIGHT) {
      errors++;
      console.error(`error: entry ${i} (${e.file}): normalized file is not a ${TARGET_WIDTH}×${TARGET_HEIGHT} WebP; skipped`);
      continue;
    }
    if (requireUpload) {
      if (!hasUploadRecord(state, rec.public_id, rec.output_sha256, uploadDest)) {
        errors++;
        console.error(
          `error: entry ${i} (${e.file}): not uploaded${uploadDest ? ` to ${uploadDest.bucket}` : ""} ` +
            `(run images:upload, or pass --allow-missing-upload); skipped`,
        );
        continue;
      }
      if (cdnBase && !dryRun && !(await cdnObjectAvailable(cdnBase, rec.public_id))) {
        errors++;
        console.error(`error: entry ${i} (${e.file}): not reachable on ${cdnBase} (or pass --allow-missing-upload); skipped`);
        continue;
      }
    }
    rows.push({
      publicId: rec.public_id,
      label: e.label,
      source: e.source,
      sourceUrl: e.source_url ?? null,
      license: e.license,
      authorName: e.author_name ?? null,
      authorUrl: e.author_url ?? null,
      generatorModel: e.generator_model ?? null,
      prompt: e.prompt ?? null,
      tags: e.tags ?? [],
      width: TARGET_WIDTH,
      height: TARGET_HEIGHT,
      sha256: sha256Hex(buf),
      status: "approved",
    });
  }

  const count = (label: string) => rows.filter((r) => r.label === label).length;
  console.log(
    `${rows.length} approved image(s) ready (real ${count("real")}, ai ${count("ai")}); ` +
      `${unapproved} not approved, ${errors} error(s)`,
  );
  if (dryRun) {
    console.log(`dry run: would insert up to ${rows.length} row(s) and schedule ${days} day(s) from ${utcDate()}`);
    if (errors) throw new CliError(`${errors} entr(ies) had errors`);
    return;
  }

  const db = await getDb();
  let inserted = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const res = await db
      .insert(schema.images)
      .values(rows.slice(i, i + 200))
      .onConflictDoNothing()
      .returning({ id: schema.images.id });
    inserted += res.length;
  }
  console.log(`Inserted ${inserted} new image(s); ${rows.length - inserted} already present.`);

  const outcomes = await ensureScheduled(days - 1, utcDate(), db);
  const created = outcomes.filter((o) => o.status === "created");
  const existing = outcomes.filter((o) => o.status === "exists");
  const short = outcomes.find((o) => o.status === "insufficient_pool");
  for (const o of created) console.log(`scheduled ${o.date} (#${o.status === "created" ? o.puzzleNumber : ""})`);
  console.log(`Schedule: ${created.length} day(s) created, ${existing.length} already scheduled.`);
  if (short && short.status === "insufficient_pool") {
    console.warn(
      `warn: insufficient pool from ${short.date}: ${short.real} real / ${short.ai} AI approved ` +
        `(need 5 of each per day). Add and approve more images.`,
    );
  }
  const pool = await poolDaysRemaining(db);
  console.log(`Remaining approved pool: real ${pool.real}, ai ${pool.ai} (~${pool.days} more day(s)).`);
  if (errors) throw new CliError(`${errors} entr(ies) had errors (see above); valid entries were ingested`);
}

runMain(main);
