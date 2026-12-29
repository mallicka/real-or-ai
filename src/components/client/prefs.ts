/** Device-local preferences (localStorage) and the share-page friend marker (sessionStorage). */

export const PREF_HIGH_CONTRAST = "roai:high-contrast";
export const PREF_REDUCE_MOTION = "roai:reduce-motion";
const FRIEND_KEY = "roai:friend";

function read(store: "local" | "session", key: string): string | null {
  try {
    return (store === "local" ? window.localStorage : window.sessionStorage).getItem(key);
  } catch {
    return null;
  }
}

function write(store: "local" | "session", key: string, value: string | null) {
  try {
    const s = store === "local" ? window.localStorage : window.sessionStorage;
    if (value === null) s.removeItem(key);
    else s.setItem(key, value);
  } catch {
    // storage unavailable (private mode); preference just won't persist
  }
}

export const getFlag = (key: string) => read("local", key) === "1";
export function setFlag(key: string, on: boolean) {
  write("local", key, on ? "1" : null);
  if (key === PREF_REDUCE_MOTION) document.documentElement.classList.toggle("reduce-motion", on);
}

export type FriendScore = { puzzle_number: number; score: number; item_count: number; handle: string };

export function saveFriend(f: FriendScore) {
  write("session", FRIEND_KEY, JSON.stringify(f));
}

export function readFriend(): FriendScore | null {
  const raw = read("session", FRIEND_KEY);
  if (!raw) return null;
  try {
    const f = JSON.parse(raw) as FriendScore;
    return typeof f.score === "number" && typeof f.puzzle_number === "number" ? f : null;
  } catch {
    return null;
  }
}

/** Swaps the share grid to the colour-blind friendly pair. */
export function applyContrast(text: string, highContrast: boolean): string {
  return highContrast ? text.replaceAll("🟩", "🟦").replaceAll("🟥", "🟧") : text;
}

/** Inline script for <head>: applies the reduce-motion class before first paint. */
export const PREFS_BOOT_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(PREF_REDUCE_MOTION)})==="1")document.documentElement.classList.add("reduce-motion")}catch(e){}`;
