import Link from "next/link";

export default function NotFound() {
  return (
    <div className="oops">
      <p className="oops-code" aria-hidden="true">
        404
      </p>
      <h1 className="display-md">This page doesn&apos;t exist. Real or not.</h1>
      <p className="muted">The link may be old or mistyped. Today&apos;s portraits are still waiting for you.</p>
      <div className="row">
        <Link href="/" className="btn btn-primary btn-lg">
          Play today&apos;s puzzle
        </Link>
        <Link href="/leaderboard" className="btn btn-ghost btn-lg">
          Leaderboard
        </Link>
      </div>
    </div>
  );
}
