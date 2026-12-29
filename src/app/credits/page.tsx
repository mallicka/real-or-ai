import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { formatPuzzleDate } from "@/components/client/format";
import { CreditLine } from "@/components/game/Credit";
import { databaseConfigured } from "@/server/env";
import { getIdentity } from "@/server/identity";
import { getCreditsForViewer, type CreditsDay } from "@/server/pages";

export const metadata: Metadata = {
  title: "Credits",
  description: "Photographers and sources for every Real or AI portrait, plus the model used for AI images.",
};

export default function CreditsPage() {
  return (
    <div className="page page-wide">
      <div className="page-head">
        <h1 className="display-lg">Credits</h1>
        <p>
          Every real photo is credited to its photographer. Credits for a day appear once that day&apos;s puzzle has
          ended, or as soon as you&apos;ve finished it.
        </p>
      </div>
      <Suspense
        fallback={
          <p className="muted" role="status">
            Loading credits…
          </p>
        }
      >
        <CreditsList />
      </Suspense>
    </div>
  );
}

async function CreditsList() {
  await connection();
  if (!databaseConfigured()) return <Unavailable />;
  let days: CreditsDay[];
  try {
    days = await getCreditsForViewer(await getIdentity());
  } catch {
    return <Unavailable />;
  }
  if (days.length === 0) {
    return (
      <div className="state-inline">
        <p className="state-title">No credits to show yet.</p>
        <p>
          They appear after a puzzle ends. Finish <Link href="/">today&apos;s puzzle</Link> to see today&apos;s now.
        </p>
      </div>
    );
  }
  return (
    <>
      {days.map((d) => (
        <section key={d.puzzle_date} className="credits-day" aria-labelledby={`day-${d.puzzle_date}`}>
          <h2 id={`day-${d.puzzle_date}`}>
            #{d.puzzle_number} · {formatPuzzleDate(d.puzzle_date)}
          </h2>
          <ol className="credits-grid">
            {d.items.map((it) => (
              <li key={it.position}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={it.url}
                  alt={`Portrait ${it.position + 1}, ${it.label === "real" ? "real photo" : "AI-generated"}`}
                  loading="lazy"
                  decoding="async"
                  width={400}
                  height={500}
                />
                <span>
                  <span className={`badge badge-${it.label}`}>{it.label === "real" ? "REAL PHOTO" : "AI"}</span>
                </span>
                <CreditLine label={it.label} credit={it.credit} voided={it.voided} />
                {publicIdFromUrl(it.url) ? (
                  <Link className="reveal-report" href={`/report?id=${publicIdFromUrl(it.url)}`}>
                    Report
                  </Link>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </>
  );
}

/** CreditsDay has no public_id field; image URLs end in /<public_id>.webp. */
function publicIdFromUrl(url: string): string | null {
  return /\/([0-9A-Za-z]{22})\.webp(?:$|\?)/.exec(url)?.[1] ?? null;
}

function Unavailable() {
  return (
    <div className="state-inline">
      <p className="state-title">Credits aren&apos;t available right now.</p>
      <p>Please check back later.</p>
    </div>
  );
}
