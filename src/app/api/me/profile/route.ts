import { setDisplayName } from "@/server/account";
import { getSessionUser } from "@/server/auth";
import { error, handleError, json, readJson, tooMany } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";

export async function PATCH(req: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return error("unauthorized", 401);
    const rl = await rateLimit("profileUser", user.id);
    if (!rl.ok) return tooMany(rl.retryAfterSec);
    const body = await readJson(req);
    // readJson yields {} for malformed/non-object bodies: require the field (null clears).
    if (body.display_name === undefined) return error("invalid_name", 422, "display_name is required");
    const r = await setDisplayName(user.id, body.display_name);
    if (!r.ok) return error("invalid_name", 422, r.error);
    return json({ display_name: r.display_name });
  } catch (err) {
    return handleError(err, "me/profile");
  }
}
