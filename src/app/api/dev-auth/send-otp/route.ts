import { z } from "zod";
import { DEV_OTP_CODE } from "@/server/auth";
import { devAuthEnabled } from "@/server/env";
import { error, json, readJson } from "@/server/http";

/** DEV ONLY (DEV_AUTH=true, never on Vercel): logs a fixed code instead of emailing it. */
export async function POST(req: Request) {
  if (!devAuthEnabled()) return error("not_found", 404);
  const email = z.email().safeParse((await readJson(req)).email);
  if (!email.success) return error("invalid_email", 422, "Enter a valid email.");
  console.log(`[dev-auth] sign-in code for ${email.data}: ${DEV_OTP_CODE}`);
  return json({ ok: true });
}
