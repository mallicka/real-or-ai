"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { StatsDTO } from "@/lib/api-types";
import { HorizontalHistogram } from "@/components/Histogram";
import { api, errorMessage } from "@/components/client/fetcher";
import { formatDuration, formatPuzzleDate } from "@/components/client/format";

export function StatsClient() {
  const [stats, setStats] = useState<StatsDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api<StatsDTO>("/api/me/stats").then((r) => {
      if (!alive) return;
      if (r.ok) setStats(r.data);
      else setError(errorMessage(r, "Stats aren't available right now."));
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="display-lg">Your stats</h1>
        {stats && !stats.logged_in ? (
          <p>
            These stats live on this device. <Link href="/login">Log in to sync across devices</Link> and keep your
            streak safe.
          </p>
        ) : null}
      </div>

      {error ? (
        <div className="state-inline">
          <p className="state-title">{error}</p>
        </div>
      ) : !stats ? (
        <p className="muted" role="status">
          Loading…
        </p>
      ) : stats.played === 0 ? (
        <div className="state-inline">
          <p className="state-title">No games yet.</p>
          <p>
            Your numbers show up here after your first round. <Link href="/">Play today&apos;s puzzle</Link>.
          </p>
        </div>
      ) : (
        <>
          <div className="stat-row">
            <Stat value={stats.played} label="Played" />
            <Stat value={`${Math.round(stats.completion_pct)}%`} label="Completed" />
            <Stat value={stats.avg_score !== null ? stats.avg_score.toFixed(1) : "–"} label="Average score" />
            <Stat
              value={stats.best_score !== null ? `${stats.best_score}/10` : "–"}
              label={stats.best_time_ms !== null ? `Best · ${formatDuration(stats.best_time_ms)}` : "Best"}
            />
            <Stat value={stats.perfect_days} label="Perfect days" />
            <Stat value={stats.current_streak} label="Current streak" />
            <Stat value={stats.max_streak} label="Best streak" />
          </div>

          <section className="settings-section" aria-labelledby="dist-title">
            <h2 id="dist-title">Score distribution</h2>
            <HorizontalHistogram counts={stats.histogram} highlight={stats.history[0]?.score ?? null} />
          </section>

          {stats.history.length > 0 ? (
            <section className="settings-section" aria-labelledby="hist-title">
              <h2 id="hist-title">Recent days</h2>
              <ol className="history">
                {stats.history.map((h) => (
                  <li key={h.share_id}>
                    <Link href={`/r/${h.share_id}`}>
                      <span>
                        #{h.puzzle_number} <span className="muted">· {formatPuzzleDate(h.puzzle_date)}</span>
                      </span>
                      <span className="h-score">{h.score}/10</span>
                      <span className="h-time">{formatDuration(h.duration_ms)}</span>
                    </Link>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}

function Stat({ value, label }: { value: string | number; label: string }) {
  return (
    <div className="stat">
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </div>
  );
}
