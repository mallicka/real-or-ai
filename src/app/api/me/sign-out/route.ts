import { signOutServer } from "@/server/auth";
import { json } from "@/server/http";

export async function POST() {
  await signOutServer();
  return json({ ok: true });
}
