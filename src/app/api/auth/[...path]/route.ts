import { getNeonAuth } from "@/server/auth";
import { sha256Hex } from "@/server/crypto";
import { error, tooMany } from "@/server/http";
import { requestMeta } from "@/server/identity";
import { rateLimit } from "@/server/ratelimit";

/**
 * Proxy to Neon Managed Better Auth, restricted to what email-OTP sign-in needs.
 * Our own rate limits apply to OTP sending (per IP and per email).
 */
const ALLOWED: Record<string, readonly string[]> = {
  "get-session": ["GET"],
  token: ["GET"],
  "sign-out": ["POST"],
  "email-otp/send-verification-otp": ["POST"],
  "sign-in/email-otp": ["POST"],
};

type Ctx = { params: Promise<{ path: string[] }> };

async function handle(req: Request, ctx: Ctx): Promise<Response> {
  const auth = await getNeonAuth().catch((e) => {
    console.error("[auth] init failed:", e instanceof Error ? e.message : e);
    return null;
  });
  if (!auth) return error("auth_unavailable", 503, "Login is not available right now.");
  const path = (await ctx.params).path.join("/");
  if (!ALLOWED[path]?.includes(req.method)) return error("not_found", 404);

  if (path === "email-otp/send-verification-otp") {
    const meta = await requestMeta();
    let email = "";
    try {
      email = String(((await req.clone().json()) as { email?: unknown }).email ?? "").trim().toLowerCase();
    } catch {
      return error("invalid_request", 400);
    }
    const [ipRl, emailRl] = await Promise.all([
      rateLimit("otpIp", meta.ipHash ?? meta.ip),
      rateLimit("otpEmail", email ? sha256Hex(email) : null),
    ]);
    if (!ipRl.ok || !emailRl.ok) return tooMany(Math.max(ipRl.retryAfterSec, emailRl.retryAfterSec));
  }

  const h = auth.handler();
  const fn = h[req.method as keyof typeof h];
  return fn(req, ctx);
}

export const GET = handle;
export const POST = handle;
