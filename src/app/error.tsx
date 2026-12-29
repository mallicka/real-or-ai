"use client";

import Link from "next/link";

export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="oops">
      <p className="oops-code" aria-hidden="true">
        Oops
      </p>
      <h1 className="display-md">Something went wrong on our side.</h1>
      <p className="muted">It&apos;s not you. Try again, and if it keeps happening, come back in a few minutes.</p>
      <div className="row">
        <button type="button" className="btn btn-primary btn-lg" onClick={() => retry()}>
          Try again
        </button>
        <Link href="/" className="btn btn-ghost btn-lg">
          Home
        </Link>
      </div>
    </div>
  );
}
