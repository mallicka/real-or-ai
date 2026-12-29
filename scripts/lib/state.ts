import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { CliError, exists, writeJsonAtomic } from "./cli";

/**
 * Private pipeline state (<dir>/.state.json). Maps manifest source files to their
 * random public ids. Never leaves the content dir.
 */
const normalizedRecord = z.object({
  public_id: z.string().regex(/^[0-9A-Za-z]{22}$/),
  source_sha256: z.string(),
  params: z.string(),
  output_sha256: z.string(),
  normalized_at: z.string(),
});
/**
 * One upload of a public id to one destination. `bucket`/`account`/`output_sha256` are
 * absent on records written before they were tracked; such legacy records count as
 * uploaded to whatever bucket is current.
 */
const uploadTarget = z.object({
  at: z.string(),
  via: z.enum(["s3", "cf"]),
  bucket: z.string().optional(),
  account: z.string().optional(),
  output_sha256: z.string().optional(),
});
/** Legacy state stored a single object per id; it is read as a one-element list. */
const uploadedEntry = z.union([z.array(uploadTarget), uploadTarget.transform((t) => [t])]);
const stateSchema = z.object({
  version: z.literal(1),
  normalized: z.record(z.string(), normalizedRecord),
  uploaded: z.record(z.string(), uploadedEntry),
});

export type NormalizedRecord = z.infer<typeof normalizedRecord>;
export type UploadTarget = z.infer<typeof uploadTarget>;
export type State = z.infer<typeof stateSchema>;

/** Where an upload goes / went. `account` is unknown for the cf CLI path. */
export type UploadDestination = { bucket: string; account?: string };

function sameDestination(t: UploadTarget, dest: UploadDestination): boolean {
  if (t.bucket === undefined) return true; // legacy record: assume the current bucket
  if (t.bucket !== dest.bucket) return false;
  return t.account === undefined || dest.account === undefined || t.account === dest.account;
}

/** Was any version of this id uploaded anywhere? (CDN objects are immutable once public.) */
export const wasUploaded = (state: State, publicId: string): boolean => (state.uploaded[publicId]?.length ?? 0) > 0;

/**
 * Is this id uploaded to `dest` with the given output bytes? Without `dest`, any
 * destination matches. A recorded checksum that differs from `outputSha256` does not.
 */
export function isUploadedTo(
  state: State,
  publicId: string,
  dest: UploadDestination | undefined,
  outputSha256?: string,
): boolean {
  return (state.uploaded[publicId] ?? []).some(
    (t) =>
      (!dest || sameDestination(t, dest)) &&
      (t.output_sha256 === undefined || outputSha256 === undefined || t.output_sha256 === outputSha256),
  );
}

/** Records an upload, replacing any earlier record for the same destination. */
export function recordUpload(
  state: State,
  publicId: string,
  dest: UploadDestination,
  rec: { via: UploadTarget["via"]; outputSha256: string; at?: string },
): void {
  const others = (state.uploaded[publicId] ?? []).filter((t) => !sameDestination(t, dest));
  const target: UploadTarget = {
    at: rec.at ?? new Date().toISOString(),
    via: rec.via,
    bucket: dest.bucket,
    ...(dest.account ? { account: dest.account } : {}),
    output_sha256: rec.outputSha256,
  };
  state.uploaded[publicId] = [...others, target];
}

export const statePath = (dir: string) => path.join(dir, ".state.json");
export const normalizedDir = (dir: string) => path.join(dir, "normalized", "img");
export const normalizedPath = (dir: string, publicId: string) => path.join(normalizedDir(dir), `${publicId}.webp`);

export const emptyState = (): State => ({ version: 1, normalized: {}, uploaded: {} });

export async function loadState(dir: string): Promise<State> {
  const file = statePath(dir);
  if (!(await exists(file))) return emptyState();
  try {
    return stateSchema.parse(JSON.parse(await fs.readFile(file, "utf8")));
  } catch (err) {
    throw new CliError(`state file ${file} is corrupt: ${(err as Error).message}`);
  }
}

export async function saveState(dir: string, state: State): Promise<void> {
  await writeJsonAtomic(statePath(dir), state);
}

export type NormalizePlan =
  | { action: "skip"; publicId: string }
  | { action: "encode"; publicId: string; reason: "new" | "source-changed" | "params-changed" | "output-missing" };

/**
 * Decides whether an entry needs (re-)encoding and which public id to use.
 * - unchanged source + params + intact output: skip, keep id.
 * - changed source: it's a different image, so it gets a new id.
 * - changed params: re-encode; keep the id unless it was already uploaded (CDN objects
 *   are immutable-cached, so new bytes need a new key).
 * - output missing/modified: re-encode under the same id (encoding is deterministic).
 */
export function planNormalize(args: {
  prev: NormalizedRecord | undefined;
  sourceSha256: string;
  params: string;
  outputSha256: string | null;
  uploaded: boolean;
  newId: () => string;
}): NormalizePlan {
  const { prev } = args;
  if (!prev) return { action: "encode", publicId: args.newId(), reason: "new" };
  if (prev.source_sha256 !== args.sourceSha256) {
    return { action: "encode", publicId: args.newId(), reason: "source-changed" };
  }
  if (prev.params !== args.params) {
    return { action: "encode", publicId: args.uploaded ? args.newId() : prev.public_id, reason: "params-changed" };
  }
  if (args.outputSha256 !== prev.output_sha256) {
    return { action: "encode", publicId: prev.public_id, reason: "output-missing" };
  }
  return { action: "skip", publicId: prev.public_id };
}
