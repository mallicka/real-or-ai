import { connection } from "next/server";
import { databaseConfigured } from "@/server/env";
import { getStats } from "@/server/game/stats";
import { error, handleError, json } from "@/server/http";
import { getIdentity } from "@/server/identity";

export async function GET() {
  await connection();
  if (!databaseConfigured()) return error("unavailable", 503);
  try {
    return json(await getStats(await getIdentity()));
  } catch (err) {
    return handleError(err, "me/stats");
  }
}
