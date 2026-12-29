import { ImageResponse } from "next/og";
import { connection } from "next/server";
import { formatDuration } from "@/components/client/format";
import { GenericCard, OG_SIZE, ScoreCard } from "@/components/og";
import { getSharePublic } from "@/server/pages";

export const alt = "A Real or AI result: score and a grid of right and wrong guesses";
export const size = OG_SIZE;
export const contentType = "image/png";

export default async function ShareOgImage({ params }: { params: Promise<{ shareId: string }> }) {
  const { shareId } = await params;
  await connection();
  let s = null;
  try {
    s = await getSharePublic(shareId);
  } catch {
    s = null;
  }
  if (!s) return new ImageResponse(<GenericCard />, { ...OG_SIZE });
  return new ImageResponse(
    (
      <ScoreCard
        number={s.puzzle_number}
        score={s.score}
        total={s.item_count}
        time={formatDuration(s.duration_ms)}
        grid={s.grid}
        handle={s.handle}
      />
    ),
    { ...OG_SIZE },
  );
}
