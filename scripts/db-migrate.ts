import path from "node:path";
import { CliError, parseCli, runMain } from "./lib/cli";

const HELP = `Apply Drizzle migrations from ./drizzle.

Usage: pnpm db:migrate

Target: LOCAL_PGLITE_DIR (embedded PGlite) if set, else DATABASE_URL_UNPOOLED ?? DATABASE_URL.`;

async function main() {
  parseCli(process.argv.slice(2), {}, HELP);
  const pgliteDir = process.env.LOCAL_PGLITE_DIR;
  if (pgliteDir) {
    const { createPgliteDb } = await import("@/server/db");
    await createPgliteDb(pgliteDir, true);
    console.log(`Migrations applied to PGlite at ${path.resolve(pgliteDir)}`);
    return;
  }
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) {
    throw new CliError("no database configured: set DATABASE_URL_UNPOOLED or DATABASE_URL, or LOCAL_PGLITE_DIR for local PGlite");
  }
  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const { migrationsFolder } = await import("@/server/db");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: migrationsFolder() });
    let host = "database";
    try {
      host = new URL(url).hostname; // never print credentials
    } catch {}
    console.log(`Migrations applied to ${host}`);
  } finally {
    await pool.end();
  }
}

runMain(main);
