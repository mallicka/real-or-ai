"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { MeDTO } from "@/lib/api-types";
import { AuthUiError, claimDevice, sendOtp, verifyOtp, type AuthMode } from "@/lib/auth-client";
import { AUTH_CHANGED_EVENT } from "@/components/AuthNav";
import { api } from "@/components/client/fetcher";

type Step = "loading" | "email" | "code" | "claim" | "done" | "already";

const CLAIM_FAILED_MESSAGE = "You're logged in, but we couldn't move this device's plays to your account. Try again.";

export function LoginClient() {
  const [mode, setMode] = useState<AuthMode | null>(null);
  const [me, setMe] = useState<MeDTO | null>(null);
  const [step, setStep] = useState<Step>("loading");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [merged, setMerged] = useState<{ merged_plays: number; conflicts: number } | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    api<MeDTO>("/api/me").then((r) => {
      if (r.ok) {
        setMe(r.data);
        setMode(r.data.auth_mode);
        setStep(r.data.user ? "already" : "email");
      } else {
        setMode("unavailable");
        setStep("email");
      }
    });
  }, []);

  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
    if (step === "done") doneRef.current?.focus();
  }, [step]);

  const fail = (err: unknown) =>
    setError(err instanceof AuthUiError || err instanceof Error ? err.message : "Something went wrong. Try again.");

  const submitEmail = async (e: FormEvent) => {
    e.preventDefault();
    if (!mode || busy) return;
    setBusy(true);
    setError(null);
    try {
      await sendOtp(mode, email.trim());
      setStep("code");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  // Runs after sign-in succeeded; a failure here must not send the user back through OTP verification.
  const runClaim = async () => {
    try {
      const c = await claimDevice();
      if (!c) throw new Error("claim failed");
      setMerged(c);
      setError(null);
      setStep("done");
    } catch {
      setError(CLAIM_FAILED_MESSAGE);
      setStep("claim");
    }
  };

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!mode || busy) return;
    setBusy(true);
    setError(null);
    try {
      await verifyOtp(mode, email.trim(), code.trim());
    } catch (err) {
      fail(err);
      setBusy(false);
      return;
    }
    window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
    await runClaim();
    setBusy(false);
  };

  const retryClaim = async () => {
    if (busy) return;
    setBusy(true);
    await runClaim();
    window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
    setBusy(false);
  };

  if (step === "loading") {
    return (
      <p className="muted" role="status">
        Loading…
      </p>
    );
  }

  if (mode === "unavailable") {
    return (
      <div className="state-inline">
        <p className="state-title">Login is not available right now.</p>
        <p>You can keep playing without an account. Your streak is saved on this device.</p>
      </div>
    );
  }

  if (step === "already") {
    return (
      <div className="state-inline">
        <p className="state-title">
          You&apos;re logged in as {me?.user?.display_name ?? me?.user?.handle}.
        </p>
        <p>
          <Link href="/">Back to today&apos;s puzzle</Link> · <Link href="/settings">Settings</Link>
        </p>
      </div>
    );
  }

  if (step === "claim") {
    return (
      <div className="form">
        <p className="form-error" role="alert">
          {error ?? CLAIM_FAILED_MESSAGE}
        </p>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={retryClaim} disabled={busy}>
            {busy ? "Retrying…" : "Try again"}
          </button>
          <Link href="/" className="btn btn-ghost">
            Go to today&apos;s puzzle
          </Link>
        </div>
      </div>
    );
  }

  if (step === "done") {
    const n = merged?.merged_plays ?? 0;
    return (
      <div className="form">
        <h2 ref={doneRef} tabIndex={-1} className="display-md">
          You&apos;re in.
        </h2>
        <p className="form-ok" role="status">
          {n > 0
            ? `We merged ${n} ${n === 1 ? "play" : "plays"} into your account.`
            : "Your streak and stats now follow you to any device."}
        </p>
        {merged && merged.conflicts > 0 ? (
          <p className="muted">
            {merged.conflicts} {merged.conflicts === 1 ? "day was" : "days were"} played on two devices; your
            account&apos;s earlier play counts for those.
          </p>
        ) : null}
        <div className="row">
          <Link href="/" className="btn btn-primary">
            Go to today&apos;s puzzle
          </Link>
          <Link href="/settings" className="btn btn-ghost">
            Set a display name
          </Link>
        </div>
      </div>
    );
  }

  if (step === "code") {
    return (
      <form className="form" onSubmit={submitCode} noValidate>
        <div className="field">
          <label htmlFor="otp">Your 6-digit code</label>
          <p id="otp-hint" className="field-hint">
            We sent it to <strong>{email}</strong>. It expires in 5 minutes.
          </p>
          <input
            ref={codeRef}
            id="otp"
            name="otp"
            className="input input-otp"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            aria-describedby="otp-hint"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          />
        </div>
        {mode === "dev" ? (
          <p className="dev-hint">Dev mode: the code is printed in the server console.</p>
        ) : null}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="row">
          <button type="submit" className="btn btn-primary btn-lg" disabled={busy || code.length !== 6}>
            {busy ? "Checking…" : "Log in"}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setCode("");
              setError(null);
              setStep("email");
            }}
          >
            Use a different email
          </button>
        </div>
      </form>
    );
  }

  return (
    <form className="form" onSubmit={submitEmail}>
      <div className="field">
        <label htmlFor="email">Email</label>
        <p id="email-hint" className="field-hint">
          We&apos;ll email you a 6-digit code. No password needed.
        </p>
        <input
          id="email"
          name="email"
          className="input"
          type="email"
          autoComplete="email"
          inputMode="email"
          required
          aria-describedby="email-hint"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      {mode === "dev" ? <p className="dev-hint">Dev mode: the code is printed in the server console.</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div>
        <button type="submit" className="btn btn-primary btn-lg" disabled={busy || !email.includes("@")}>
          {busy ? "Sending…" : "Send code"}
        </button>
      </div>
    </form>
  );
}
