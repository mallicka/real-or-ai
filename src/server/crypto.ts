import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { secret } from "./env";

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Uniform CSPRNG base62 string (rejection-free via randomInt). */
export function randomBase62(len: number): string {
  let out = "";
  for (let i = 0; i < len; i++) out += B62[randomInt(62)];
  return out;
}

export const newPublicId = () => randomBase62(22);
export const newShareId = () => randomBase62(10);
export const newNonce = () => randomBytes(16).toString("base64url");
export const newUuid = () => randomUUID();

export function hmac(key: string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

// ---------------------------------------------------------------------------
// Anonymous device cookie: roai_aid = <uuid>.<sig22>
// ---------------------------------------------------------------------------
export const ANON_COOKIE = "roai_aid";
export const ANON_COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function anonSig(id: string, key = secret("ANON_COOKIE_SECRET")) {
  return hmac(key, `aid:v1:${id}`).toString("base64url").slice(0, 22);
}

export function signAnonId(id: string): string {
  return `${id}.${anonSig(id)}`;
}

/** Returns the anon id, or null for a missing, malformed or forged cookie. */
export function verifyAnonCookie(value: string | undefined | null): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (!UUID_RE.test(id)) return null;
  return safeEqual(sig, anonSig(id)) ? id : null;
}

// ---------------------------------------------------------------------------
// Play token: base64url(JSON payload).base64url(HMAC)
// ---------------------------------------------------------------------------
export type PlayTokenPayload = { v: 1; pid: string; d: string; n: string; iat: number };

function tokenKeys(): string[] {
  const keys = [secret("PLAY_TOKEN_SECRET")];
  const prev = process.env.PLAY_TOKEN_SECRET_PREV;
  if (prev) keys.push(prev);
  return keys;
}

export function signPlayToken(p: Omit<PlayTokenPayload, "v" | "iat"> & { iat?: number }): string {
  const payload: PlayTokenPayload = { v: 1, pid: p.pid, d: p.d, n: p.n, iat: p.iat ?? Date.now() };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = hmac(tokenKeys()[0], `pt:${body}`).toString("base64url");
  return `${body}.${sig}`;
}

/** Constant-time verification before any DB read. Returns null if invalid. */
export function verifyPlayToken(token: unknown): PlayTokenPayload | null {
  if (typeof token !== "string" || token.length > 600) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const ok = tokenKeys().some((k) => safeEqual(sig, hmac(k, `pt:${body}`).toString("base64url")));
  if (!ok) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PlayTokenPayload;
    if (p.v !== 1 || typeof p.pid !== "string" || typeof p.d !== "string" || typeof p.n !== "string") {
      return null;
    }
    return p;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Daily-salted IP hash (raw IPs are never stored)
// ---------------------------------------------------------------------------
export function hashIp(ip: string | null | undefined, date: string): string | null {
  if (!ip) return null;
  const salt = hmac(secret("IP_HASH_SECRET"), `ipsalt:${date}`).toString("hex");
  return sha256Hex(`${salt}|${ip}`).slice(0, 32);
}

export function hashUa(ua: string | null | undefined): string | null {
  if (!ua) return null;
  return sha256Hex(`ua|${ua}`).slice(0, 16);
}
