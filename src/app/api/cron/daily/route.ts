import { connection } from "next/server";
import { safeEqual } from "@/server/crypto";
import { runDailyCron } from "@/server/cron";
import { cronSecret } from "@/server/env";
import { error, handleError, json } from "@/server/http";

/** Vercel Cron (once a day; Hobby-compatible). Fails closed without CRON_SECRET. */
export async function GET(req: Request) {
  await connection();
  const secret = cronSecret();
  const auth = req.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return error("unauthorized", 401);
  try {
    const r = await runDailyCron();
    console.log("[cron] daily", JSON.stringify({ ...r, scheduled: r.scheduled.map((s) => `${s.date}:${s.status}`) }));
    return json(r);
  } catch (err) {
    console.error("[cron] ALERT daily cron failed");
    return handleError(err, "cron/daily");
  }
}
