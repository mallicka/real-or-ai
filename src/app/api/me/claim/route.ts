import type { ClaimDTO } from "@/lib/api-types";
import { getSessionUser } from "@/server/auth";
import { error, handleError, json, tooMany } from "@/server/http";
import { readAnonId } from "@/server/identity";
import { claimAnon } from "@/server/merge";
import { ensureProfile } from "@/server/account";
import { rateLimit } from "@/server/ratelimit";

export async function POST() {
  try {
    const user = await getSessionUser();
    if (!user) return error("unauthorized", 401);
    const rl = await rateLimit("claimUser", user.id);
    if (!rl.ok) return tooMany(rl.retryAfterSec);
    const anonId = await readAnonId();
    const r: ClaimDTO = anonId ? await claimAnon(user.id, anonId) : { merged_plays: 0, conflicts: 0, skipped: true };
    await ensureProfile(user.id);
    return json<ClaimDTO>(r);
  } catch (err) {
    return handleError(err, "me/claim");
  }
}
