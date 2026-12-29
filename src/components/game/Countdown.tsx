"use client";

import { useEffect, useState } from "react";
import { formatCountdown, msToNextUtcMidnight } from "../client/format";

/** Live countdown to the next puzzle (00:00 UTC). Renders a placeholder until mounted. */
export function Countdown() {
  const [ms, setMs] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setMs(msToNextUtcMidnight());
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span className="tabular" aria-hidden={ms === null}>
      {ms === null ? "--:--:--" : formatCountdown(ms)}
    </span>
  );
}
