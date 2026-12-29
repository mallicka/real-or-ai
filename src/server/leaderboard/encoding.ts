/**
 * One double encodes rank order (score desc, duration asc, submitted asc). Spec §3.1.
 * Higher composite = better. Exact below 2^53 for scores <= 26.
 */
export const D = 3_600_000; // duration cap (1 h)
export const T = 86_400_000; // ms in a UTC day

export function encodeScore(score: number, durationMs: number, submittedOffsetMs: number): number {
  const s = Math.max(0, Math.floor(score));
  const d = Math.min(Math.max(0, Math.floor(durationMs)), D - 1);
  const t = Math.min(Math.max(0, Math.floor(submittedOffsetMs)), T - 1);
  return s * D * T + (D - 1 - d) * T + (T - 1 - t);
}

export function decodeScore(c: number): { score: number; durationMs: number; submittedOffsetMs: number } {
  const DT = D * T;
  const score = Math.floor(c / DT);
  const rem = c - score * DT;
  const durationMs = D - 1 - Math.floor(rem / T);
  const submittedOffsetMs = T - 1 - (rem % T);
  return { score, durationMs, submittedOffsetMs };
}
