import { formatDuration } from "./rules";

export type ShareInput = {
  puzzleNumber: number;
  score: number;
  itemCount: number;
  durationMs: number;
  grid: readonly boolean[];
  streak: number;
  host: string;
  shareId: string;
  highContrast?: boolean;
};

/** Wordle-style, spoiler-free share text: correctness only, never labels. */
export function shareText(i: ShareInput): string {
  const [ok, bad] = i.highContrast ? ["🟦", "🟧"] : ["🟩", "🟥"];
  const perfect = i.score === i.itemCount ? " 🎯" : "";
  const line1 = `Real or AI #${i.puzzleNumber} ${i.score}/${i.itemCount}${perfect} ⏱${formatDuration(i.durationMs)}`;
  const line2 = i.grid.map((c) => (c ? ok : bad)).join("");
  const link = `${i.host}/r/${i.shareId}`;
  const line3 = i.streak >= 2 ? `🔥${i.streak} ${link}` : link;
  return `${line1}\n${line2}\n${line3}`;
}
