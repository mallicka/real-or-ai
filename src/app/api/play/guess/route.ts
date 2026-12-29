import { verifyPlayToken } from "@/server/crypto";
import { submitGuess } from "@/server/game/play";
import { error, handleError, json, readJson, tooMany } from "@/server/http";
import { getIdentity, requestMeta } from "@/server/identity";
import { rateLimit } from "@/server/ratelimit";

export async function POST(req: Request) {
  try {
    const body = await readJson(req);
    // Cheap rejection of forged tokens before touching the DB.
    const tok = verifyPlayToken(body.token);
    if (!tok) return error("bad_token", 401);
    const meta = await requestMeta();
    const [ipRl, playRl] = await Promise.all([
      rateLimit("guessIp", meta.ipHash ?? meta.ip),
      rateLimit("guessPlay", tok.pid),
    ]);
    if (!ipRl.ok || !playRl.ok) return tooMany(Math.max(ipRl.retryAfterSec, playRl.retryAfterSec));
    const ident = await getIdentity();
    const r = await submitGuess(ident, { token: body.token, position: body.position, guess: body.guess });
    return json(r);
  } catch (err) {
    return handleError(err, "play/guess");
  }
}
