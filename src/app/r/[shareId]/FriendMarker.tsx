"use client";

import { useEffect } from "react";
import { saveFriend, type FriendScore } from "@/components/client/prefs";

/** Remembers the friend's score for the "You vs. friend" line on the results screen. */
export function FriendMarker(props: FriendScore) {
  const { puzzle_number, score, item_count, handle } = props;
  useEffect(() => {
    saveFriend({ puzzle_number, score, item_count, handle });
  }, [puzzle_number, score, item_count, handle]);
  return null;
}
