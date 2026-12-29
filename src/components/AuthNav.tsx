"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { MeDTO } from "@/lib/api-types";
import { api } from "./client/fetcher";

export const AUTH_CHANGED_EVENT = "roai:auth-changed";

/** Login state for the header menu. Fetched client-side so the layout stays static. */
export function AuthMenuItems() {
  const [me, setMe] = useState<MeDTO | null>(null);

  useEffect(() => {
    // Only the latest request may update state; older responses can resolve out of order.
    let gen = 0;
    const load = () => {
      const mine = ++gen;
      return api<MeDTO>("/api/me").then((r) => {
        if (mine === gen && r.ok) setMe(r.data);
      });
    };
    load();
    window.addEventListener(AUTH_CHANGED_EVENT, load);
    return () => {
      gen = -1;
      window.removeEventListener(AUTH_CHANGED_EVENT, load);
    };
  }, []);

  const user = me?.user ?? null;
  return (
    <>
      {user ? (
        <li className="menu-who">
          Signed in as <strong>{user.display_name ?? user.handle}</strong>
        </li>
      ) : me?.auth_mode !== "unavailable" ? (
        <li>
          <Link href="/login">Log in</Link>
        </li>
      ) : null}
      {user?.is_admin ? (
        <li>
          <Link href="/admin">Admin</Link>
        </li>
      ) : null}
    </>
  );
}
