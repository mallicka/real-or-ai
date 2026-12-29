import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { freshDb } from "../helpers/db";
import { rowsOf } from "@/server/db";

describe("migrations", () => {
  it("apply cleanly to PGlite", async () => {
    const db = await freshDb();
    const res = await db.execute(sql`select count(*)::int as n from information_schema.tables where table_schema='public'`);
    expect(rowsOf<{ n: number }>(res)[0].n).toBe(10);
  });
});
