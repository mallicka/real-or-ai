import { signOutServer } from "@/server/auth";
import { error, json } from "@/server/http";

export async function POST() {
  if (!(await signOutServer())) {
    return error("sign_out_failed", 502, "We couldn't confirm the sign-out with the auth service. Try again.");
  }
  return json({ ok: true });
}
