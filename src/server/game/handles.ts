import { randomInt } from "node:crypto";

const ADJ = [
  "Curious", "Sly", "Brave", "Quiet", "Lucky", "Clever", "Swift", "Gentle", "Bold", "Witty",
  "Sunny", "Calm", "Keen", "Merry", "Nimble", "Plucky", "Sharp", "Steady", "Zesty", "Breezy",
  "Cosmic", "Dapper", "Eager", "Fuzzy", "Jolly", "Mellow", "Noble", "Peppy", "Rapid", "Snappy",
];
const ANIMAL = [
  "Otter", "Fox", "Heron", "Lynx", "Panda", "Badger", "Falcon", "Koala", "Moose", "Raven",
  "Gecko", "Hare", "Ibis", "Jaguar", "Lemur", "Marten", "Newt", "Owl", "Puffin", "Quokka",
  "Robin", "Seal", "Tapir", "Walrus", "Yak", "Zebra", "Bison", "Crane", "Dingo", "Egret",
];

export function generateHandle(rand: (n: number) => number = randomInt): string {
  return `${ADJ[rand(ADJ.length)]} ${ANIMAL[rand(ANIMAL.length)]} ${1000 + rand(9000)}`;
}

// A deliberately small blocklist: substring match on a normalized name.
const BLOCKED = [
  "fuck", "shit", "cunt", "nigg", "fag", "rape", "nazi", "hitler", "whore", "slut", "bitch",
  "dick", "cock", "pussy", "retard", "kike", "spic", "chink", "admin", "moderator", "realorai",
];

function normalizeForFilter(s: string) {
  return s
    .toLowerCase()
    .replace(/[0@]/g, "o")
    .replace(/[1!|]/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5|\$/g, "s")
    .replace(/7/g, "t")
    .replace(/[^a-z]/g, "");
}

export type NameCheck = { ok: true; value: string } | { ok: false; error: string };

/** Display names: 3–20 chars, letters/digits/space/._-, filtered. */
export function validateDisplayName(raw: unknown): NameCheck {
  if (typeof raw !== "string") return { ok: false, error: "Enter a name." };
  const value = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (value.length < 3 || value.length > 20) return { ok: false, error: "Use 3 to 20 characters." };
  if (!/^[\p{L}\p{N} ._-]+$/u.test(value)) {
    return { ok: false, error: "Letters, numbers, spaces, dots, dashes and underscores only." };
  }
  const norm = normalizeForFilter(value);
  if (BLOCKED.some((b) => norm.includes(b))) return { ok: false, error: "Please pick a different name." };
  return { ok: true, value };
}
