import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { formatPuzzleDate } from "@/components/client/format";
import { listReports, scheduleOverview } from "@/server/admin";
import { databaseConfigured } from "@/server/env";
import { getAdmin } from "@/server/identity";
import { ensureScheduledAction, resolveReportAction, retireImageAction, unscheduleAction } from "./actions";

export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };

export default function AdminPage() {
  return (
    <div className="page page-wide">
      <Suspense
        fallback={
          <p className="muted" role="status">
            Loading…
          </p>
        }
      >
        <AdminContent />
      </Suspense>
    </div>
  );
}

async function AdminContent() {
  await connection();
  let admin = null;
  try {
    admin = await getAdmin();
  } catch {
    admin = null;
  }
  if (!admin) {
    return (
      <div className="page-head">
        <h1 className="display-md">Not authorized</h1>
      </div>
    );
  }
  if (!databaseConfigured()) {
    return (
      <div className="page-head">
        <h1 className="display-md">Admin</h1>
        <p>The database isn&apos;t configured.</p>
      </div>
    );
  }

  let reports: Awaited<ReturnType<typeof listReports>>;
  let schedule: Awaited<ReturnType<typeof scheduleOverview>>;
  try {
    [reports, schedule] = await Promise.all([listReports("open"), scheduleOverview(14)]);
  } catch {
    return (
      <div className="page-head">
        <h1 className="display-md">Admin</h1>
        <p>The database is unavailable right now.</p>
      </div>
    );
  }

  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <div className="page-head">
        <h1 className="display-lg">Admin</h1>
        <p>
          Signed in as {admin.email}. Pool: {schedule.pool.real} real, {schedule.pool.ai} AI approved images (
          {schedule.pool.days} more days).
        </p>
      </div>

      <section className="settings-section" aria-labelledby="reports-title">
        <h2 id="reports-title">Open reports ({reports.length})</h2>
        {reports.length === 0 ? <p className="muted">Nothing to review.</p> : null}
        <div className="admin-table">
          {reports.map((r) => (
            <article key={r.id} className="admin-report">
              {r.url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={r.url} alt={`Reported image ${r.publicId}`} width={80} height={100} loading="lazy" />
              ) : (
                <div className="muted">No image id (takedown request)</div>
              )}
              <div>
                <p>
                  {r.label ? (
                    <span className={`badge badge-${r.label}`}>{r.label === "real" ? "REAL PHOTO" : "AI"}</span>
                  ) : null}{" "}
                  <strong>{r.reason}</strong> · <span className="muted">{r.source}</span> ·{" "}
                  <span className="muted">image {r.imageStatus}</span>
                </p>
                {r.details ? <p className="muted">{r.details}</p> : null}
                <p className="field-hint">
                  {r.publicId} · {new Date(r.createdAt).toISOString().slice(0, 16).replace("T", " ")} UTC
                  {r.contactEmail ? ` · ${r.contactEmail}` : ""}
                </p>
                <form action={resolveReportAction} className="admin-actions">
                  <input type="hidden" name="id" value={r.id} />
                  <button type="submit" name="action" value="keep" className="btn btn-ghost btn-sm">
                    Keep
                  </button>
                  {r.imageId ? (
                    <button type="submit" name="action" value="retire" className="btn btn-danger btn-sm">
                      Retire image
                    </button>
                  ) : null}
                </form>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="settings-section" aria-labelledby="sched-title">
        <div className="admin-day-head">
          <h2 id="sched-title">Schedule</h2>
          <form action={ensureScheduledAction}>
            <button type="submit" className="btn btn-primary btn-sm">
              Schedule next 14 days
            </button>
          </form>
        </div>
        {schedule.puzzles.length === 0 ? <p className="muted">No puzzles scheduled.</p> : null}
        {schedule.puzzles.map((p) => (
          <div key={p.id} className="admin-day">
            <div className="admin-day-head">
              <p>
                <strong>#{p.number}</strong> · {formatPuzzleDate(p.date)} ({p.date}) · {p.plays}{" "}
                {p.plays === 1 ? "play" : "plays"}
                {p.date === today ? " · today" : ""}
              </p>
              {p.date > today && p.plays === 0 ? (
                <form action={unscheduleAction}>
                  <input type="hidden" name="date" value={p.date} />
                  <button type="submit" className="btn btn-ghost btn-sm">
                    Unschedule
                  </button>
                </form>
              ) : null}
            </div>
            <ol className="admin-thumbs">
              {p.items.map((it) => (
                <li key={it.position}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={it.url} alt={`Position ${it.position + 1}`} width={88} height={110} loading="lazy" />
                  <span>
                    {it.position + 1}. {it.label === "real" ? "Real" : "AI"}
                    {it.voided ? " · voided" : ""}
                    {it.status !== "approved" ? ` · ${it.status}` : ""}
                  </span>
                  {it.status !== "retired" ? (
                    <form action={retireImageAction}>
                      <input type="hidden" name="imageId" value={it.imageId} />
                      <button type="submit" className="btn btn-danger btn-sm">
                        Retire
                      </button>
                    </form>
                  ) : null}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </section>
    </>
  );
}
