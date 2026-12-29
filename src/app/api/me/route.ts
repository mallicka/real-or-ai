import { connection } from "next/server";
import type { MeDTO } from "@/lib/api-types";
import { anonHandle, deleteAccountData, ensureProfile } from "@/server/account";
import { signOutServer, tryDeleteAuthUser } from "@/server/auth";
import { authMode, databaseConfigured } from "@/server/env";
import { error, handleError, json, readJson } from "@/server/http";
import { clearAnonCookie, getIdentity, isAdminUser } from "@/server/identity";

export async function GET() {
  await connection();
  const mode = authMode();
  if (!databaseConfigured()) return json<MeDTO>({ auth_mode: mode, user: null, anon_handle: null });
  try {
    const ident = await getIdentity();
    let user: MeDTO["user"] = null;
    if (ident.user) {
      const p = await ensureProfile(ident.user.id);
      user = { id: ident.user.id, handle: p.handle, display_name: p.displayName, is_admin: isAdminUser(ident.user) };
    }
    const anon = !user && ident.anonId ? await anonHandle(ident.anonId) : null;
    return json<MeDTO>({ auth_mode: mode, user, anon_handle: anon });
  } catch (err) {
    return handleError(err, "me");
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await readJson(req);
    if (body.confirm !== "DELETE") return error("confirm_required", 400, 'Send {"confirm":"DELETE"}.');
    const ident = await getIdentity();
    if (!ident.user) return error("unauthorized", 401);
    await deleteAccountData(ident.user.id);
    const authUserDeleted = await tryDeleteAuthUser();
    const signedOut = await signOutServer();
    await clearAnonCookie();
    return json({ ok: true, auth_user_deleted: authUserDeleted, signed_out: signedOut });
  } catch (err) {
    return handleError(err, "me/delete");
  }
}
