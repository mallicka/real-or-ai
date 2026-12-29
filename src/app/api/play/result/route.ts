import { connection, type NextRequest } from "next/server";
import { getResult } from "@/server/game/play";
import { isValidDate } from "@/server/game/rules";
import { error, handleError, json } from "@/server/http";
import { getIdentity } from "@/server/identity";

export async function GET(req: NextRequest) {
  await connection();
  const date = req.nextUrl.searchParams.get("date") ?? undefined;
  if (date !== undefined && !isValidDate(date)) return error("bad_date", 400);
  try {
    const ident = await getIdentity();
    if (!ident.userId && !ident.anonId) return error("not_played", 404);
    return json(await getResult(ident, date));
  } catch (err) {
    return handleError(err, "play/result");
  }
}
