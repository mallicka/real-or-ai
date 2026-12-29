import type { ApiError } from "@/lib/api-types";

export type ApiResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; error: ApiError };

/** JSON fetch that never throws. Network failures come back as status 0. */
export async function api<T>(url: string, init: { method?: string; body?: unknown } = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, {
      method: init.method ?? "GET",
      headers: init.body !== undefined ? { "content-type": "application/json" } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
      credentials: "same-origin",
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data !== null) return { ok: true, status: res.status, data: data as T };
    const err: ApiError =
      data && typeof data === "object" && "error" in data ? (data as ApiError) : { error: `http_${res.status}` };
    return { ok: false, status: res.status, error: err };
  } catch {
    return { ok: false, status: 0, error: { error: "network", message: "You seem to be offline." } };
  }
}

export function errorMessage(r: { status: number; error: ApiError }, fallback = "Something went wrong. Try again."): string {
  if (r.status === 0) return "Can't reach the server. Check your connection and try again.";
  if (r.status === 429) return "Too many requests. Wait a moment and try again.";
  return r.error.message ?? fallback;
}
