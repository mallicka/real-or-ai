import { randomInt } from "node:crypto";
import { promises as fs } from "node:fs";
import { sha256Hex } from "@/server/crypto";
import type { ManifestEntry } from "./manifest";
import { isUploadedTo, type State, type UploadDestination } from "./state";

export type UploadItem = { id: string; file: string; outputSha256: string };

/** Fisher–Yates with a CSPRNG; returns a new array. */
export function shuffled<T>(items: readonly T[], rand: (n: number) => number = randomInt): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Picks what images:upload should send. An id counts as done only if it was uploaded to
 * `dest` (legacy records without a bucket count as the current bucket) with the current
 * output bytes. `force` re-sends everything selected. The order is randomized by default
 * (`shuffle`, default true) so upload timestamps (Last-Modified) don't cluster by label or
 * manifest order; `shuffle: false` exists only for deterministic tests.
 */
export function planUploads(args: {
  entries: readonly ManifestEntry[];
  state: State;
  dest: UploadDestination | undefined;
  all: boolean;
  force: boolean;
  shuffle?: boolean;
  isNormalized: (publicId: string) => boolean;
  pathOf: (publicId: string) => string;
  rand?: (n: number) => number;
}): { todo: UploadItem[]; notNormalized: number; already: number } {
  let todo: UploadItem[] = [];
  let notNormalized = 0;
  let already = 0;
  for (const e of args.entries) {
    if (!args.all && e.approved !== true) continue;
    const rec = args.state.normalized[e.file];
    if (!rec || !args.isNormalized(rec.public_id)) {
      notNormalized++;
      continue;
    }
    if (!args.force && isUploadedTo(args.state, rec.public_id, args.dest, rec.output_sha256)) {
      already++;
      continue;
    }
    todo.push({ id: rec.public_id, file: args.pathOf(rec.public_id), outputSha256: rec.output_sha256 });
  }
  if (args.shuffle ?? true) todo = shuffled(todo, args.rand);
  return { todo, notNormalized, already };
}

/**
 * Reads an upload item's file and checks it still has the digest planned from the state file,
 * so the bytes sent are exactly the bytes later recorded (and trusted by planning and ingest).
 */
export async function readVerified(item: UploadItem): Promise<Buffer> {
  const body = await fs.readFile(item.file);
  const actual = sha256Hex(body);
  if (actual !== item.outputSha256) {
    throw new Error(`${item.file} changed since it was normalized (sha256 ${actual}); re-run images:normalize`);
  }
  return body;
}
