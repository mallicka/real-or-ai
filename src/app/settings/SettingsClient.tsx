"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import type { MeDTO } from "@/lib/api-types";
import { signOut } from "@/lib/auth-client";
import { AUTH_CHANGED_EVENT } from "@/components/AuthNav";
import { api, errorMessage } from "@/components/client/fetcher";
import { getFlag, PREF_HIGH_CONTRAST, PREF_REDUCE_MOTION, setFlag } from "@/components/client/prefs";

export function SettingsClient() {
  const [me, setMe] = useState<MeDTO | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);

  useEffect(() => {
    api<MeDTO>("/api/me").then((r) => {
      if (r.ok) setMe(r.data);
      else setLoadError(errorMessage(r, "Account settings aren't available right now."));
    });
  }, []);

  const user = me?.user ?? null;

  return (
    <>
      <section className="settings-section" aria-labelledby="prefs-title">
        <h2 id="prefs-title">On this device</h2>
        <div>
          <Toggle
            pref={PREF_HIGH_CONTRAST}
            label="High-contrast share colours"
            hint="Share grid uses 🟦 for right and 🟧 for wrong instead of 🟩 and 🟥."
          />
          <Toggle
            pref={PREF_REDUCE_MOTION}
            label="Reduce motion"
            hint="Turns off animations, even if your system setting allows them."
          />
        </div>
      </section>

      {loadError ? (
        <div className="state-inline">
          <p className="state-title">{loadError}</p>
        </div>
      ) : !me ? (
        <p className="muted" role="status">
          Loading account…
        </p>
      ) : user ? (
        <>
          {deleted ? null : <DisplayName initial={user.display_name} handle={user.handle} onSaved={(display_name) => setMe({ ...me, user: { ...user, display_name } })} />}
          <SignOut mode={me.auth_mode} />
          <DeleteAccount onDeleted={() => setDeleted(true)} />
        </>
      ) : (
        <>
          <section className="settings-section" aria-labelledby="acct-title">
            <h2 id="acct-title">Account</h2>
            <p className="muted">
              You&apos;re playing anonymously as <strong>{me.anon_handle ?? "a guest"}</strong>.
              {me.auth_mode !== "unavailable" ? (
                <>
                  {" "}
                  <Link href="/login">Log in</Link> to choose a display name and sync your streak.
                </>
              ) : null}
            </p>
          </section>
          <ResetAnon />
        </>
      )}
    </>
  );
}

function Toggle({ pref, label, hint }: { pref: string; label: string; hint: string }) {
  const id = useId();
  const [on, setOn] = useState(false);
  useEffect(() => {
    // localStorage is client-only
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOn(getFlag(pref));
  }, [pref]);
  return (
    <div className="switch-row">
      <div>
        <label htmlFor={id}>{label}</label>
        <p id={`${id}-hint`}>{hint}</p>
      </div>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="switch"
        checked={on}
        aria-describedby={`${id}-hint`}
        onChange={(e) => {
          setOn(e.target.checked);
          setFlag(pref, e.target.checked);
        }}
      />
    </div>
  );
}

function DisplayName({
  initial,
  handle,
  onSaved,
}: {
  initial: string | null;
  handle: string;
  onSaved: (v: string | null) => void;
}) {
  const [value, setValue] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const name = value.trim();
    const r = await api<{ display_name: string | null }>("/api/me/profile", {
      method: "PATCH",
      body: { display_name: name === "" ? null : name },
    });
    setBusy(false);
    if (r.ok) {
      onSaved(r.data.display_name);
      setValue(r.data.display_name ?? "");
      setMsg({ ok: true, text: r.data.display_name ? "Saved." : `Saved. You'll appear as ${handle}.` });
      window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
    } else {
      setMsg({ ok: false, text: errorMessage(r, "Couldn't save that name.") });
    }
  };

  return (
    <section className="settings-section" aria-labelledby="name-title">
      <h2 id="name-title">Display name</h2>
      <form className="form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="display-name">Name on the leaderboard</label>
          <p id="name-hint" className="field-hint">
            3–20 characters. Leave empty to use your handle, {handle}.
          </p>
          <input
            id="display-name"
            className="input"
            type="text"
            autoComplete="nickname"
            maxLength={20}
            aria-describedby="name-hint"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </div>
        {msg ? (
          <p className={msg.ok ? "form-ok" : "form-error"} role={msg.ok ? "status" : "alert"}>
            {msg.text}
          </p>
        ) : null}
        <div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save name"}
          </button>
        </div>
      </form>
    </section>
  );
}

const SIGN_OUT_FAILED_MESSAGE =
  "We couldn't confirm that you were signed out. Try again in a moment.";

const AUTH_IDENTITY_KEPT_MESSAGE =
  "Your game data was deleted. Your sign-in email record is kept by our login provider and can't be removed " +
  "from here. To have it removed, send a request through the report page (choose “Something else” and " +
  "include your email).";

function SignOut({ mode }: { mode: MeDTO["auth_mode"] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    const ok = await signOut(mode);
    if (!ok) {
      setBusy(false);
      setError(SIGN_OUT_FAILED_MESSAGE);
      return;
    }
    window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
    location.reload();
  };

  return (
    <section className="settings-section" aria-labelledby="acct-title">
      <h2 id="acct-title">Account</h2>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row">
        <button type="button" className="btn btn-ghost" onClick={run} disabled={busy}>
          {busy ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </section>
  );
}

function DeleteAccount({ onDeleted }: { onDeleted: () => void }) {
  const router = useRouter();
  const [deleted, setDeleted] = useState<{ text: string; warn: boolean; identityKept: boolean } | null>(null);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (confirm !== "DELETE") return;
    setBusy(true);
    setError(null);
    const r = await api<{ ok: true; auth_user_deleted?: boolean; signed_out?: boolean }>("/api/me", {
      method: "DELETE",
      body: { confirm: "DELETE" },
    });
    setBusy(false);
    const identityKept = r.ok && r.data.auth_user_deleted === false;
    const signOutFailed = r.ok && r.data.signed_out === false;
    if (identityKept || signOutFailed) {
      // The app data is gone; stay here so the remaining step is visible before leaving the page.
      window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
      onDeleted();
      const parts = [identityKept ? AUTH_IDENTITY_KEPT_MESSAGE : "Your account data was deleted."];
      if (signOutFailed) parts.push(SIGN_OUT_FAILED_MESSAGE);
      setDeleted({ text: parts.join(" "), warn: signOutFailed, identityKept });
    } else if (r.ok) {
      window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
      router.push("/");
    } else {
      setError(errorMessage(r, "Couldn't delete your account. Try again."));
    }
  };

  if (deleted) {
    return (
      <section className="settings-section" aria-labelledby="del-title">
        <h2 id="del-title">Delete account</h2>
        <p className={deleted.warn ? "form-error" : "form-ok"} role={deleted.warn ? "alert" : "status"}>
          {deleted.text}
        </p>
        <p>
          {deleted.identityKept ? (
            <>
              <Link href="/report">Go to the report page</Link> ·{" "}
            </>
          ) : null}
          <Link href="/">Back to today&apos;s puzzle</Link>
        </p>
      </section>
    );
  }

  return (
    <section className="settings-section" aria-labelledby="del-title">
      <h2 id="del-title">Delete account</h2>
      <p className="muted">
        Permanently deletes your profile, plays, streaks and leaderboard entries. This can&apos;t be undone. Your
        sign-in email record is held by our login provider; if it can&apos;t be removed automatically, we&apos;ll
        tell you how to request its removal.
      </p>
      <form className="form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="del-confirm">Type DELETE to confirm</label>
          <input
            id="del-confirm"
            className="input"
            type="text"
            autoComplete="off"
            autoCapitalize="characters"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div>
          <button type="submit" className="btn btn-danger" disabled={busy || confirm !== "DELETE"}>
            {busy ? "Deleting…" : "Delete my account"}
          </button>
        </div>
      </form>
    </section>
  );
}

function ResetAnon() {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reset = async () => {
    setBusy(true);
    const r = await api<{ ok: true }>("/api/me/reset-anon", { method: "POST", body: {} });
    setBusy(false);
    setArmed(false);
    setMsg(
      r.ok
        ? { ok: true, text: "This device's data has been deleted." }
        : { ok: false, text: errorMessage(r, "Couldn't reset. Try again.") },
    );
  };

  return (
    <section className="settings-section" aria-labelledby="reset-title">
      <h2 id="reset-title">Reset this device&apos;s data</h2>
      <p className="muted">
        Deletes the plays, streak and leaderboard entries stored for this device.
      </p>
      {msg ? (
        <p className={msg.ok ? "form-ok" : "form-error"} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      ) : null}
      <div className="row">
        {armed ? (
          <>
            <button type="button" className="btn btn-danger" onClick={reset} disabled={busy}>
              {busy ? "Deleting…" : "Yes, delete it"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setArmed(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-danger" onClick={() => setArmed(true)}>
            Reset this device&apos;s data
          </button>
        )}
      </div>
    </section>
  );
}
