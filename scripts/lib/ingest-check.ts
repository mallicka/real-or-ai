import { isUploadedTo, type State, type UploadDestination } from "./state";

type Env = Record<string, string | undefined>;
const val = (env: Env, k: string) => (env[k] ? env[k] : undefined);

/**
 * True when ingest would write to a real Postgres (DATABASE_URL without LOCAL_PGLITE_DIR,
 * mirroring getDb's precedence; LOCAL_PGLITE_DIR is ignored on Vercel). PGlite/local dev
 * serves images locally, so it never needs a CDN upload.
 */
export function usesRealPostgres(env: Env = process.env): boolean {
  const pglite = !val(env, "VERCEL") && val(env, "LOCAL_PGLITE_DIR");
  return !pglite && Boolean(val(env, "DATABASE_URL"));
}

/** The bucket ingest checks upload records against (any bucket when R2_BUCKET is unset). */
export function ingestDestination(env: Env = process.env): UploadDestination | undefined {
  const bucket = val(env, "R2_BUCKET");
  return bucket ? { bucket } : undefined;
}

/** Does `publicId` have an upload record for `dest` matching the current output bytes? */
export function hasUploadRecord(
  state: State,
  publicId: string,
  outputSha256: string,
  dest: UploadDestination | undefined,
): boolean {
  return isUploadedTo(state, publicId, dest, outputSha256);
}

/** HEADs `<cdnBase>/img/<id>.webp`; true on 2xx. Network errors count as unavailable. */
export async function cdnObjectAvailable(
  cdnBase: string,
  publicId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const res = await fetchImpl(`${cdnBase.replace(/\/+$/, "")}/img/${publicId}.webp`, {
      method: "HEAD",
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
