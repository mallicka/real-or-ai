import "server-only";
import { NextResponse } from "next/server";
import { DbUnavailableError } from "./db";
import { ConfigError } from "./env";
import { GameError } from "./game/play";

export const NO_STORE = { "Cache-Control": "private, no-store" } as const;

export function json<T>(data: T, init: { status?: number; headers?: Record<string, string> } = {}) {
  return NextResponse.json(data, { status: init.status ?? 200, headers: { ...NO_STORE, ...init.headers } });
}

export function error(code: string, status: number, message?: string, headers?: Record<string, string>) {
  return json(message ? { error: code, message } : { error: code }, { status, headers });
}

export function tooMany(retryAfterSec: number) {
  return error("rate_limited", 429, "Too many requests. Please slow down.", { "Retry-After": String(retryAfterSec) });
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const v = await req.json();
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Maps known errors to JSON responses; logs the rest without leaking details. */
export function handleError(err: unknown, where: string) {
  if (err instanceof GameError) return error(err.code, err.status, err.message !== err.code ? err.message : undefined);
  if (err instanceof DbUnavailableError) return error("unavailable", 503, "The game is temporarily unavailable.");
  if (err instanceof ConfigError) {
    console.error(`[${where}] config error: ${err.message}`);
    return error("unavailable", 503, "The game is temporarily unavailable.");
  }
  console.error(`[${where}]`, err);
  return error("internal", 500, "Something went wrong.");
}
