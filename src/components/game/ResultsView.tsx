"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ResultDTO } from "@/lib/api-types";
import { fmtInt, formatDuration, formatPuzzleDate } from "../client/format";
import { readFriend, type FriendScore } from "../client/prefs";
import { NOT_RANKED_COPY, standingCopy } from "./copy";
import { Countdown } from "./Countdown";
import { RevealGrid } from "./RevealGrid";
import { ShareBlock } from "./ShareBlock";


function verdict(score: number, total: number): string {
  const r = score / total;
  if (r === 1) return "Flawless. Nothing gets past you.";
  if (r >= 0.8) return "Sharp eye.";
  if (r >= 0.6) return "Better than a coin flip.";
  if (r >= 0.4) return "About as good as a coin flip.";
  return "The machines got you today.";
}

export function ResultsView({ result, fresh }: { result: ResultDTO; fresh: boolean }) {
  const [friend, setFriend] = useState<FriendScore | null>(null);
  useEffect(() => {
    const f = readFriend();
    // sessionStorage is client-only
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (f && f.puzzle_number === result.puzzle_number) setFriend(f);
  }, [result.puzzle_number]);

  const total = result.item_count;
  const streak = result.streak;

  return (
    <section className={`results${fresh ? " is-fresh" : ""}`} data-testid="results" aria-labelledby="results-title">
      <header className="results-hero">
        <p className="results-kicker">
          Real or AI #{result.puzzle_number} · {formatPuzzleDate(result.puzzle_date)}
        </p>
        <h1 id="results-title" className="sr-only">
          Your result
        </h1>
        <p className="score" data-testid="score" tabIndex={-1} data-focus-target>
          <span className="score-num">{result.score}</span>
          <span className="score-sep"> / </span>
          <span className="score-den">{total}</span>
        </p>
        <p className="results-verdict">{verdict(result.score, total)}</p>

        <ol className="grid-strip" aria-label={`${result.score} of ${total} correct`}>
          {result.grid.map((ok, i) => (
            <li key={i} className={ok ? "cell is-ok" : "cell is-bad"} title={`#${i + 1}: ${ok ? "right" : "wrong"}`}>
              <span aria-hidden="true">{ok ? "✓" : "✗"}</span>
              <span className="sr-only">
                Portrait {i + 1}: {ok ? "right" : "wrong"}
              </span>
            </li>
          ))}
        </ol>

        <dl className="results-facts">
          <div>
            <dt>Time</dt>
            <dd className="tabular">{formatDuration(result.duration_ms)}</dd>
          </div>
          <div>
            <dt>Rank</dt>
            <dd>
              {result.ranked && result.rank !== null ? (
                <>
                  <span className="tabular">#{fmtInt(result.rank)}</span>
                  <span className="muted"> of {fmtInt(result.total_players)}</span>
                </>
              ) : (
                <span className="muted">Not ranked</span>
              )}
            </dd>
          </div>
          <div>
            <dt>Streak</dt>
            <dd>
              <span aria-hidden="true">🔥 </span>
              <span className="tabular">{streak.current}</span>
            </dd>
          </div>
        </dl>

        {result.ranked && result.rank !== null ? (
          <p className="rank-line">
            #{fmtInt(result.rank)} of {fmtInt(result.total_players)}
            {" · "}
            {standingCopy(result.rank, result.total_players, result.percentile)}
          </p>
        ) : result.not_ranked_reason ? (
          <p className="note">{NOT_RANKED_COPY[result.not_ranked_reason]}</p>
        ) : null}

        {friend ? (
          <p className="versus">
            You <strong>{result.score}/{total}</strong> vs. {friend.handle}{" "}
            <strong>
              {friend.score}/{friend.item_count}
            </strong>
            {" · "}
            {result.score > friend.score ? "you win" : result.score === friend.score ? "a tie" : "they win"}
          </p>
        ) : null}
      </header>

      <ShareBlock text={result.share.text} />

      <div className="results-side">
        <p className="streak-line">
          <span aria-hidden="true">🔥 </span>
          {streak.current}-day streak · best {streak.max}
        </p>
        {!result.logged_in ? (
          <Link href="/login" className="btn btn-ghost save-cta">
            {streak.current > 1 ? `Save your ${streak.current}-day streak` : "Save your streak"} — log in with email
          </Link>
        ) : null}
        <p className="next-puzzle">
          Next puzzle in <Countdown />
        </p>
      </div>

      <h2 className="section-title">The reveal</h2>
      <RevealGrid items={result.items} />

      <nav className="results-links" aria-label="More">
        <Link href="/leaderboard">Leaderboard</Link>
        <Link href="/stats">Your stats</Link>
        <Link href="/credits">Credits</Link>
      </nav>
    </section>
  );
}
