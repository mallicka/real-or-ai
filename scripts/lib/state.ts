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
const uploadedRecord = z.object({ at: z.string(), via: z.enum(["s3", "cf"]) });
const stateSchema = z.object({
  version: z.literal(1),
  normalized: z.record(z.string(), normalizedRecord),
  uploaded: z.record(z.string(), uploadedRecord),
});

export type NormalizedRecord = z.infer<typeof normalizedRecord>;
export type State = z.infer<typeof stateSchema>;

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
