/**
 * DEV ONLY. Creates synthetic placeholder "portraits" (abstract generated shapes, clearly
 * placeholders, unrelated to their label) so the game runs locally with no external
 * services. Images go to .local/dev-images/img (gitignored) and are served by the
 * dev-only /dev-images route. Refuses to run on Vercel, in production, or with
 * IMAGE_CDN_BASE set.
 *
 *   pnpm dev:seed [--days 7] [--per-label 40]
 *
 * With neither LOCAL_PGLITE_DIR nor DATABASE_URL set, LOCAL_PGLITE_DIR defaults to
 * .local/pglite (the same dir `pnpm dev:local` uses).
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomInt } from "node:crypto";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { getDb, schema } from "../src/server/db";
import { newPublicId, sha256Hex } from "../src/server/crypto";
import { ensureScheduled } from "../src/server/game/scheduler";
import { isLoopbackDatabaseUrl } from "./lib/local-db";

const DEFAULT_PGLITE_DIR = ".local/pglite";

async function main() {
  const { values } = parseArgs({
    options: { days: { type: "string", default: "7" }, "per-label": { type: "string", default: "40" }, help: { type: "boolean" } },
  });
  if (values.help) {
    console.log(
      "Usage: pnpm dev:seed [--days 7] [--per-label 40]\n" +
        `(LOCAL_PGLITE_DIR defaults to ${DEFAULT_PGLITE_DIR} when neither it nor DATABASE_URL is set)`,
    );
    return;
  }
  if (process.env.VERCEL || process.env.NODE_ENV === "production" || process.env.IMAGE_CDN_BASE) {
    throw new Error("dev:seed is for local development only (unset IMAGE_CDN_BASE, not on Vercel/production).");
  }
  if (!process.env.LOCAL_PGLITE_DIR && !process.env.DATABASE_URL) {
    process.env.LOCAL_PGLITE_DIR = DEFAULT_PGLITE_DIR;
    console.log(`LOCAL_PGLITE_DIR not set; using ${DEFAULT_PGLITE_DIR}`);
  }
  if (!process.env.LOCAL_PGLITE_DIR && !isLoopbackDatabaseUrl(process.env.DATABASE_URL)) {
    throw new Error(
      "Set LOCAL_PGLITE_DIR (recommended) or a DATABASE_URL whose host is localhost/127.0.0.1/[::1] (no host/hostaddr query parameters).",
    );
  }
  const perLabel = Number(values["per-label"]);
  const days = Number(values.days);
  const outDir = process.env.LOCAL_DEV_IMAGES_DIR ?? path.join(process.cwd(), ".local", "dev-images", "img");
  await mkdir(outDir, { recursive: true });
  const db = await getDb();

  const rows = [];
  for (let i = 0; i < perLabel * 2; i++) {
    const label = i % 2 === 0 ? "real" : "ai";
    const publicId = newPublicId();
    const webp = await placeholder(100 + randomInt(900));
    await writeFile(path.join(outDir, `${publicId}.webp`), webp);
    rows.push({
      publicId,
      label: label as "real" | "ai",
      source: "dev-placeholder",
      license: "Synthetic placeholder (dev only)",
      authorName: label === "real" ? "Dev Placeholder" : null,
      generatorModel: label === "ai" ? "dev-placeholder" : null,
      width: 1024,
      height: 1280,
      sha256: sha256Hex(webp),
      status: "approved" as const,
    });
  }
  await db.insert(schema.images).values(rows).onConflictDoNothing();
  const r = await ensureScheduled(days);
  console.log(`Seeded ${rows.length} placeholder images into ${outDir}`);
  for (const s of r) console.log(`  ${s.date}: ${s.status}`);
}

/** Abstract face-ish composition: random blobs + a big index number + PLACEHOLDER band. */
async function placeholder(n: number): Promise<Buffer> {
  const hue = randomInt(360);
  const c = (dh: number, s: number, l: number) => `hsl(${(hue + dh) % 360} ${s}% ${l}%)`;
  const blobs = Array.from({ length: 7 }, () => {
    const cx = randomInt(1024), cy = randomInt(1280), r = 80 + randomInt(260);
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c(randomInt(120), 55, 35 + randomInt(35))}" opacity="0.55"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1280">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${c(0, 40, 22)}"/><stop offset="1" stop-color="${c(60, 45, 12)}"/></linearGradient></defs>
    <rect width="1024" height="1280" fill="url(#g)"/>${blobs}
    <ellipse cx="512" cy="560" rx="230" ry="300" fill="${c(20, 30, 70)}" opacity="0.35"/>
    <rect x="0" y="1090" width="1024" height="120" fill="#000" opacity="0.55"/>
    <text x="512" y="1170" font-family="sans-serif" font-size="56" font-weight="700" fill="#fff" text-anchor="middle" letter-spacing="12">DEV PLACEHOLDER</text>
    <text x="512" y="640" font-family="sans-serif" font-size="220" font-weight="800" fill="#fff" opacity="0.8" text-anchor="middle">${n}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).webp({ quality: 82 }).toBuffer();
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
