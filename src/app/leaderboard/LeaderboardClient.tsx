"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import type { LeaderboardDTO, MyRankDTO } from "@/lib/api-types";
import { VerticalHistogram } from "@/components/Histogram";
import { api, errorMessage } from "@/components/client/fetcher";
import { addDaysUtc, fmtInt, formatDuration, formatPuzzleDate, utcToday } from "@/components/client/format";
import { NOT_RANKED_COPY } from "@/components/game/copy";

type Tab = "today" | "yesterday";
type Data = {
  board: LeaderboardDTO | null;
  me: MyRankDTO | null;
  /** Set when only the personal-rank request failed, so it isn't shown as "not played". */
  meError: string | null;
  error: string | null;
  q: string;
};

const MY_RANK_ERROR = "Your rank isn't available right now.";

export function LeaderboardClient() {
  const [tab, setTab] = useState<Tab>("today");
  const [todayDate, setTodayDate] = useState<string | null>(null);
  const [data, setData] = useState<Record<Tab, Data | undefined>>({ today: undefined, yesterday: undefined });

  useEffect(() => {
    if (data[tab]) return;
    let alive = true;
    const date = tab === "today" ? null : addDaysUtc(todayDate ?? utcToday(), -1);
    const q = date ? `?date=${date}` : "";
    Promise.all([api<LeaderboardDTO>(`/api/leaderboard${q}`), api<MyRankDTO>(`/api/leaderboard/me${q}`)]).then(
      ([b, m]) => {
        if (!alive) return;
        if (tab === "today" && b.ok) setTodayDate(b.data.puzzle_date);
        setData((d) => ({
          ...d,
          [tab]: {
            board: b.ok ? b.data : null,
            me: m.ok ? m.data : null,
            meError: m.ok ? null : errorMessage(m, MY_RANK_ERROR),
            q,
            error: b.ok ? null : errorMessage(b, "The leaderboard isn't available right now."),
          },
        }));
      },
    );
    return () => {
      alive = false;
    };
  }, [tab, data, todayDate]);

  const [retryingMe, setRetryingMe] = useState(false);
  const retryMe = async () => {
    const t = tab;
    const prev = data[t];
    if (!prev || retryingMe) return;
    setRetryingMe(true);
    // Pin the retry to the displayed board's day (Today may have rolled over since).
    const q = prev.board ? `?date=${prev.board.puzzle_date}` : prev.q;
    const m = await api<MyRankDTO>(`/api/leaderboard/me${q}`);
    setRetryingMe(false);
    setData((d) => {
      const cur = d[t];
      if (!cur) return d;
      return {
        ...d,
        [t]: { ...cur, me: m.ok ? m.data : null, meError: m.ok ? null : errorMessage(m, MY_RANK_ERROR) },
      };
    });
  };

  const cur = data[tab];
  const board = cur?.board ?? null;
  const me = cur?.me ?? null;
  const myRank = me && me.played && me.eligible ? me.rank : null;

  return (
    <div className="page page-wide" data-testid="leaderboard">
      <div className="page-head">
        <h1 className="display-lg">Leaderboard</h1>
        <p>Ranked by score, then time. One entry per player per day.</p>
      </div>

      <div className="segmented" role="group" aria-label="Day">
        <button type="button" aria-pressed={tab === "today"} onClick={() => setTab("today")}>
          Today
        </button>
        <button type="button" aria-pressed={tab === "yesterday"} onClick={() => setTab("yesterday")}>
          Yesterday
        </button>
      </div>

      {!cur ? (
        <p className="muted" role="status">
          Loading…
        </p>
      ) : cur.error || !board ? (
        <div className="state-inline">
          <p className="state-title">{cur.error ?? "The leaderboard isn't available right now."}</p>
        </div>
      ) : (
        <>
          <div className="lb-head">
            <div className="lb-summary">
              <div className="stat-inline">
                <div className="stat-label">
                  {board.puzzle_number ? `#${board.puzzle_number} · ` : ""}
                  {formatPuzzleDate(board.puzzle_date)} · {board.final ? "final" : "live"}
                </div>
                <div className="stat-value">{fmtInt(board.total_players)}</div>
                <div className="stat-label">{board.total_players === 1 ? "player" : "players"}</div>
              </div>
              <div className="stat-inline">
                <div className="stat-label">&nbsp;</div>
                <div className="stat-value">{board.mean_score !== null ? board.mean_score.toFixed(1) : "–"}</div>
                <div className="stat-label">average score</div>
              </div>
            </div>
            {board.total_players > 0 ? (
              <VerticalHistogram
                counts={board.histogram}
                highlight={me && me.played ? me.score : null}
                label="Score distribution"
              />
            ) : null}
          </div>

          {board.entries.length === 0 ? (
            <div className="state-inline">
              <p className="state-title">No ranked players yet.</p>
              <p>
                {tab === "today" ? (
                  <>
                    Be the first: <Link href="/">play today&apos;s puzzle</Link>.
                  </>
                ) : (
                  "Nobody made the board for this day."
                )}
              </p>
            </div>
          ) : (
            <ol className="lb-list" aria-label="Top players">
              {board.entries.map((e) => {
                // Rank alone can match another player when board and rank come from different snapshots.
                const mine = myRank !== null && e.rank === myRank && me?.played === true && e.handle === me.handle;
                return (
                  <li
                    key={`${e.rank}-${e.handle}`}
                    className={mine ? "lb-row is-me" : "lb-row"}
                    data-testid="leaderboard-entry"
                    aria-current={mine ? "true" : undefined}
                  >
                    <span className="lb-rank">#{e.rank}</span>
                    <span className="lb-handle">
                      {e.handle}
                      {mine ? <span className="sr-only"> (you)</span> : null}
                    </span>
                    <span className="lb-score">
                      {e.score}/10
                    </span>
                    <span className="lb-time">{formatDuration(e.duration_ms)}</span>
                  </li>
                );
              })}
            </ol>
          )}

          <MyRank me={me} tab={tab} error={cur.meError} retrying={retryingMe} onRetry={retryMe} />
        </>
      )}
    </div>
  );
}

function MyRank({
  me,
  tab,
  error,
  retrying,
  onRetry,
}: {
  me: MyRankDTO | null;
  tab: Tab;
  error: string | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  let body: ReactNode;
  if (error) {
    body = (
      <>
        {error}{" "}
        <button type="button" className="btn btn-ghost" onClick={onRetry} disabled={retrying}>
          {retrying ? "Retrying…" : "Try again"}
        </button>
      </>
    );
  } else if (!me || !me.played) {
    body =
      tab === "today" ? (
        <>
          You haven&apos;t played yet. <Link href="/">Play to get ranked</Link>
        </>
      ) : (
        "You didn't play this day."
      );
  } else if (!me.complete) {
    body = (
      <>
        Round in progress. <Link href="/">Finish it to get ranked</Link>
      </>
    );
  } else if (me.eligible && me.rank !== null) {
    body = (
      <>
        You: #{fmtInt(me.rank)} · {me.score}/10 · {formatDuration(me.duration_ms)}
        <span className="my-rank-sub"> of {fmtInt(me.total_players)}</span>
      </>
    );
  } else {
    body = (
      <>
        You: {me.score}/10 · {formatDuration(me.duration_ms)} · not ranked
        {me.not_ranked_reason ? (
          <span className="my-rank-sub">
            <br />
            {NOT_RANKED_COPY[me.not_ranked_reason]}
          </span>
        ) : null}
      </>
    );
  }
  return (
    <p className="my-rank" data-testid="my-rank">
      {body}
    </p>
  );
}
