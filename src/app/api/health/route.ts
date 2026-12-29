import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db";
import { cronHeartbeat } from "@/server/cron";
import { databaseConfigured } from "@/server/env";
import { json } from "@/server/http";
import { getRedis } from "@/server/redis";

export async function GET() {
  await connection();
  let db: "ok" | "error" | "unconfigured" = "unconfigured";
  let cron: string | null = null;
  if (databaseConfigured()) {
    try {
      const d = await getDb();
      await d.execute(sql`select 1`);
      db = "ok";
      cron = await cronHeartbeat(d);
    } catch {
      db = "error";
    }
  }
  let redis: "ok" | "error" | "unconfigured" = "unconfigured";
  const r = await getRedis();
  if (r) {
    try {
      await r.ping();
      redis = "ok";
    } catch {
      redis = "error";
    }
  }
  return json({ ok: db === "ok", db, redis, cron_last_ok: cron }, { status: db === "error" ? 503 : 200 });
}
