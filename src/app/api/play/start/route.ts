import { databaseConfigured } from "@/server/env";
import { startPlay } from "@/server/game/play";
import { error, handleError, json, tooMany } from "@/server/http";
import { getIdentity, requestMeta } from "@/server/identity";
import { rateLimit } from "@/server/ratelimit";

export async function POST() {
  if (!databaseConfigured()) return json({ status: "unavailable", reason: "no_database" });
  try {
    const meta = await requestMeta();
    const rl = await rateLimit("startIp", meta.ipHash ?? meta.ip);
    if (!rl.ok) return tooMany(rl.retryAfterSec);
    const ident = await getIdentity({ createAnon: true });
    if (!ident.anonId) return error("no_identity", 400);
    const r = await startPlay(ident, meta);
    return json(r ?? { status: "unavailable", reason: "no_puzzle" });
  } catch (err) {
    return handleError(err, "play/start");
  }
}
