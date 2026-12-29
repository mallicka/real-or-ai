import path from "node:path";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";
import { env, pgliteDir } from "../env";

export { schema };

export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;
/** Either the root db or a transaction handle. */
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0] | DB;

export class DbUnavailableError extends Error {
  constructor() {
    super("No database configured (set DATABASE_URL or LOCAL_PGLITE_DIR)");
    this.name = "DbUnavailableError";
  }
}

type Holder = { db?: Promise<DB>; override?: DB };
const g = globalThis as unknown as { __roaiDb?: Holder };
const holder: Holder = (g.__roaiDb ??= {});

/** Tests inject an isolated PGlite-backed db. */
export function setDbForTests(db: DB | undefined) {
  holder.override = db;
}

export function migrationsFolder() {
  return path.join(process.cwd(), "drizzle");
}

export async function getDb(): Promise<DB> {
  if (holder.override) return holder.override;
  if (!holder.db) {
    holder.db = createDb().catch((err) => {
      holder.db = undefined;
      throw err;
    });
  }
  return holder.db;
}

async function createDb(): Promise<DB> {
  const dir = pgliteDir();
  if (dir) return createPgliteDb(dir, true);
  const url = env("DATABASE_URL");
  if (!url) throw new DbUnavailableError();
  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const pool = new Pool({ connectionString: url, max: Number(env("PG_POOL_MAX") ?? 5) });
  pool.on("error", (e) => console.error("[db] idle client error", e.message));
  try {
    const { attachDatabasePool } = await import("@vercel/functions");
    attachDatabasePool(pool);
  } catch {
    // not on Vercel / helper unavailable: fine
  }
  return drizzle(pool, { schema }) as unknown as DB;
}

/**
 * PGlite (embedded Postgres in WASM) for tests and keyless local dev. Loaded with an
 * opaque dynamic import so production bundles never include it.
 */
export async function createPgliteDb(dataDir?: string, migrate = true): Promise<DB> {
  const pgliteMod = "@electric-sql/pglite";
  const driverMod = "drizzle-orm/pglite";
  const migratorMod = "drizzle-orm/pglite/migrator";
  const { PGlite } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ pgliteMod);
  const { drizzle } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ driverMod);
  const client = new PGlite(dataDir);
  const db = drizzle(client, { schema }) as unknown as DB;
  if (migrate) {
    const { migrate: run } = await import(
      /* webpackIgnore: true */ /* turbopackIgnore: true */ migratorMod
    );
    await run(db, { migrationsFolder: migrationsFolder() });
  }
  return db;
}

/** Normalizes `db.execute()` results across drivers. */
export function rowsOf<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  const r = (res as { rows?: T[] }).rows;
  return r ?? [];
}

export function isUniqueViolation(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && e; i++) {
    const code = (e as { code?: string }).code;
    if (code === "23505") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
