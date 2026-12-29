import type { Metadata } from "next";
import { LeaderboardClient } from "./LeaderboardClient";

export const metadata: Metadata = {
  title: "Leaderboard",
  description: "Today's top Real or AI players, ranked by score and time.",
};

export default function LeaderboardPage() {
  return <LeaderboardClient />;
}
