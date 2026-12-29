import { cookies } from "next/headers";
import { z } from "zod";
import { DEV_OTP_CODE, DEV_SESSION_COOKIE, signDevSession } from "@/server/auth";
import { devAuthEnabled } from "@/server/env";
import { error, json, readJson } from "@/server/http";

export async function POST(req: Request) {
  if (!devAuthEnabled()) return error("not_found", 404);
  const body = await readJson(req);
  const email = z.email().safeParse(body.email);
  if (!email.success) return error("invalid_email", 422, "Enter a valid email.");
  if (body.otp !== DEV_OTP_CODE) return error("invalid_otp", 401, "That code didn't work.");
  (await cookies()).set(DEV_SESSION_COOKIE, signDevSession(email.data), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return json({ ok: true });
}
