/**
 * One double encodes rank order (score desc, duration asc, submitted asc). Spec §3.1.
 * Higher composite = better.
 *
 * An eligible play starts and submits inside its UTC day, so its duration is < 24 h: D
 * covers it at ms precision. The submit tiebreak uses whole seconds since day start (the
 * Postgres ranking uses the same second granularity), keeping the composite exact
 * (< 2^53) for scores up to ~1200.
 */
export const D = 86_400_000; // duration bound in ms (one UTC day)
export const T = 86_400; // seconds in a UTC day (submit offset resolution)

export function encodeScore(score: number, durationMs: number, submittedOffsetMs: number): number {
  const s = Math.max(0, Math.floor(score));
  const d = Math.min(Math.max(0, Math.floor(durationMs)), D - 1);
  const t = Math.min(Math.max(0, Math.floor(submittedOffsetMs / 1000)), T - 1);
  return s * D * T + (D - 1 - d) * T + (T - 1 - t);
}

/** `submittedOffsetMs` comes back truncated to whole seconds. */
export function decodeScore(c: number): { score: number; durationMs: number; submittedOffsetMs: number } {
  const DT = D * T;
  const score = Math.floor(c / DT);
  const rem = c - score * DT;
  const durationMs = D - 1 - Math.floor(rem / T);
  const submittedOffsetMs = (T - 1 - (rem % T)) * 1000;
  return { score, durationMs, submittedOffsetMs };
}
