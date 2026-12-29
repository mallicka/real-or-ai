import { resetAnonData } from "@/server/account";
import { handleError, json } from "@/server/http";
import { clearAnonCookie, readAnonId } from "@/server/identity";

export async function POST() {
  try {
    const anonId = await readAnonId();
    if (anonId) await resetAnonData(anonId);
    await clearAnonCookie();
    return json({ ok: true });
  } catch (err) {
    return handleError(err, "me/reset-anon");
  }
}
