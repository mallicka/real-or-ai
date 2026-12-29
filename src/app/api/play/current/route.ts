import { connection } from "next/server";
import type { CurrentPlayDTO } from "@/lib/api-types";
import { databaseConfigured } from "@/server/env";
import { getCurrent } from "@/server/game/play";
import { handleError, json } from "@/server/http";
import { getIdentity } from "@/server/identity";

export async function GET() {
  await connection();
  if (!databaseConfigured()) return json<CurrentPlayDTO>({ status: "unavailable", reason: "no_database" });
  try {
    const ident = await getIdentity();
    return json<CurrentPlayDTO>(await getCurrent(ident));
  } catch (err) {
    return handleError(err, "play/current");
  }
}
