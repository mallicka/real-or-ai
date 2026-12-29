"use client";

import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { api, errorMessage } from "@/components/client/fetcher";

const REASONS = [
  { value: "self", label: "This is me, and I want it removed" },
  { value: "copyright", label: "I own this photo (copyright)" },
  { value: "offensive", label: "It's offensive or inappropriate" },
  { value: "wrong_label", label: "The real/AI label is wrong" },
  { value: "other", label: "Something else" },
] as const;

export function ReportForm() {
  const params = useSearchParams();
  const initialId = params.get("id") ?? "";
  const [publicId, setPublicId] = useState(initialId);
  const [reason, setReason] = useState<string>("self");
  const [details, setDetails] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const id = publicId.trim();
    if (!/^[0-9A-Za-z]{22}$/.test(id)) {
      // The report API needs an image ID; free-text-only reports aren't supported yet.
      setError(
        id
          ? "That doesn't look like an image ID. Use the Report link next to the image on your results or the Credits page."
          : "We need the image ID to find it. Open your results or the Credits page and use the Report link next to the image.",
      );
      return;
    }
    setBusy(true);
    const r = await api<{ ok: true; id: string }>("/api/report", {
      method: "POST",
      body: {
        public_id: id,
        reason,
        details: details.trim() || undefined,
        contact_email: email.trim() || undefined,
      },
    });
    setBusy(false);
    if (r.ok) setDone(true);
    else if (r.status === 404)
      setError("We couldn't find an image with that ID. Check it, or leave it empty and describe the image below.");
    else setError(errorMessage(r, "Couldn't send your report. Try again."));
  };

  if (done) {
    return (
      <div className="state-inline" role="status">
        <p className="state-title">Thanks, your report was sent.</p>
        <p>We review every report. If you left an email, we&apos;ll let you know what we decided.</p>
      </div>
    );
  }

  return (
    <form className="form" onSubmit={submit}>
      <div className="field">
        <label htmlFor="public-id">Image ID</label>
        <p id="public-id-hint" className="field-hint">
          Filled in when you use a &quot;Report&quot; link on your results or the{" "}
          <a href="/credits">Credits page</a>.
        </p>
        <input
          id="public-id"
          className="input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          aria-describedby="public-id-hint"
          value={publicId}
          onChange={(e) => setPublicId(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="reason">Reason</label>
        <select id="reason" className="select" value={reason} onChange={(e) => setReason(e.target.value)}>
          {REASONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="details">Details{publicId.trim() ? " (optional)" : ""}</label>
        <p id="details-hint" className="field-hint">
          {publicId.trim()
            ? "Anything that helps us review it."
            : "Describe the image: the puzzle date or number and which portrait (1–10)."}
        </p>
        <textarea
          id="details"
          className="textarea"
          maxLength={1000}
          aria-describedby="details-hint"
          value={details}
          onChange={(e) => setDetails(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="contact">Email (optional)</label>
        <p id="contact-hint" className="field-hint">
          Only used to reply about this report.
        </p>
        <input
          id="contact"
          className="input"
          type="email"
          autoComplete="email"
          aria-describedby="contact-hint"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div>
        <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>
          {busy ? "Sending…" : "Send report"}
        </button>
      </div>
    </form>
  );
}
