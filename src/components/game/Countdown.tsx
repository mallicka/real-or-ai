"use client";

import { useEffect, useState } from "react";
import { formatCountdown, msToPuzzleAfter } from "../client/format";

/**
 * "Next puzzle in hh:mm:ss" for the puzzle after `puzzleDate`. Once that puzzle is open (including when the
 * displayed result is from yesterday's grace period), offers a link to load it instead.
 * Renders a placeholder until mounted.
 */
export function NextPuzzle({ puzzleDate }: { puzzleDate: string }) {
  const [ms, setMs] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setMs(msToPuzzleAfter(puzzleDate));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [puzzleDate]);
  if (ms !== null && ms <= 0) {
    return (
      <p className="next-puzzle">
        The next puzzle is ready.{" "}
        {/* Results render on "/"; reloading fetches the new puzzle. */}
        <button type="button" className="btn btn-ghost" onClick={() => window.location.reload()}>
          Play it now
        </button>
      </p>
    );
  }
  return (
    <p className="next-puzzle">
      Next puzzle in{" "}
      <span className="tabular" aria-hidden={ms === null}>
        {ms === null ? "--:--:--" : formatCountdown(ms)}
      </span>
    </p>
  );
}
