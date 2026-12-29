export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "–";
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export const fmtInt = (n: number) => n.toLocaleString("en-US");

/** "Tue 29 Dec" from "2026-12-29" (UTC). */
export function formatPuzzleDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDaysUtc(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Milliseconds until the next 00:00 UTC. */
export function msToNextUtcMidnight(now = Date.now()): number {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return next - now;
}

/** Milliseconds until the puzzle after `puzzleDate` opens (00:00 UTC the next day); <= 0 once it has. */
export function msToPuzzleAfter(puzzleDate: string, now = Date.now()): number {
  return Date.parse(`${addDaysUtc(puzzleDate, 1)}T00:00:00Z`) - now;
}

export function formatCountdown(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return [h, m, s].map((v) => String(v).padStart(2, "0")).join(":");
}
