import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { formatDuration, formatPuzzleDate } from "@/components/client/format";
import { getSharePublic, type SharePublic } from "@/server/pages";
import { FriendMarker } from "./FriendMarker";

type Props = { params: Promise<{ shareId: string }> };

async function loadShare(shareId: string): Promise<SharePublic | null | "error"> {
  await connection();
  try {
    return await getSharePublic(shareId);
  } catch {
    return "error";
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { shareId } = await params;
  const s = await loadShare(shareId);
  if (!s || s === "error") return { title: "Shared result", robots: { index: false } };
  const title = `Real or AI #${s.puzzle_number}: ${s.score}/${s.item_count}`;
  const description = `${s.handle} scored ${s.score}/${s.item_count} in ${formatDuration(s.duration_ms)}. 10 portraits, 5 real, 5 AI. Can you beat it?`;
  return {
    title: { absolute: title },
    description,
    robots: { index: false },
    openGraph: { title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default function SharePage({ params }: Props) {
  return (
    <Suspense
      fallback={
        <div className="share-page">
          <p className="muted" role="status">
            Loading result…
          </p>
        </div>
      }
    >
      <ShareContent params={params} />
    </Suspense>
  );
}

async function ShareContent({ params }: Props) {
  const { shareId } = await params;
  const s = await loadShare(shareId);
  if (s === "error") {
    return (
      <div className="share-page">
        <h1 className="display-md">This result can&apos;t be loaded right now</h1>
        <p className="muted">Try again in a moment, or play today&apos;s puzzle yourself.</p>
        <Link href="/" className="btn btn-primary btn-xl">
          Play Real or AI
        </Link>
      </div>
    );
  }
  if (!s) notFound();

  return (
    <div className="share-page">
      <FriendMarker puzzle_number={s.puzzle_number} score={s.score} item_count={s.item_count} handle={s.handle} />
      <p className="results-kicker">
        {s.handle} played Real or AI #{s.puzzle_number} · {formatPuzzleDate(s.puzzle_date)}
      </p>
      <h1 className="score" aria-label={`${s.score} out of ${s.item_count}, in ${formatDuration(s.duration_ms)}`}>
        <span className="score-num">{s.score}</span>
        <span className="score-sep"> / </span>
        <span className="score-den">{s.item_count}</span>
      </h1>
      <p className="results-verdict">
        Real or AI #{s.puzzle_number} — {s.score}/{s.item_count} <span aria-hidden="true">⏱</span>
        {formatDuration(s.duration_ms)}
      </p>
      <ol className="grid-strip" aria-label={`${s.score} of ${s.item_count} correct`}>
        {s.grid.map((ok, i) => (
          <li key={i} className={ok ? "cell is-ok" : "cell is-bad"}>
            <span aria-hidden="true">{ok ? "✓" : "✗"}</span>
            <span className="sr-only">
              Portrait {i + 1}: {ok ? "right" : "wrong"}
            </span>
          </li>
        ))}
      </ol>
      <p className="lede">
        10 portraits. 5 are real photos, 5 are AI. Answers revealed at the end.
      </p>
      <Link href="/" className="btn btn-primary btn-xl">
        Can you beat {s.score}/{s.item_count}?
      </Link>
    </div>
  );
}
