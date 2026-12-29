import { promises as fs } from "node:fs";
import path from "node:path";
import { newPublicId, sha256Hex } from "@/server/crypto";
import { writeFileAtomic } from "./cli";
import type { ManifestEntry } from "./manifest";
import { normalizeImage, normalizeParamsKey, SourceTooSmallError, type NormalizeOptions } from "./normalize";
import { normalizedPath, planNormalize, wasUploaded, type State } from "./state";

/** Per-entry normalize options. Deliberately label-independent: both classes are identical. */
export function normalizeOptionsFor(entry: ManifestEntry, quality: number): NormalizeOptions {
  return { focusX: entry.focus_x, focusY: entry.focus_y, quality };
}

async function shaOfFile(file: string): Promise<string | null> {
  try {
    return sha256Hex(await fs.readFile(file));
  } catch {
    return null;
  }
}

export type NormalizeSummary = {
  encoded: number;
  skipped: number;
  rejected: { file: string; reason: string }[];
};

/**
 * Normalizes every manifest entry into <dir>/normalized/img/<public_id>.webp, updating
 * `state` in place. Callers persist the state afterwards.
 */
export async function normalizeAll(
  dir: string,
  entries: readonly ManifestEntry[],
  state: State,
  opts: { quality: number; log?: (msg: string) => void; newId?: () => string },
): Promise<NormalizeSummary> {
  const log = opts.log ?? (() => {});
  const newId = opts.newId ?? newPublicId;
  const summary: NormalizeSummary = { encoded: 0, skipped: 0, rejected: [] };

  /**
   * A rejected entry must not keep an earlier successful record: otherwise a replaced
   * (missing/corrupt/too small) source would keep publishing the old image under the new
   * entry's label and credits. Unuploaded outputs are deleted too.
   */
  const reject = async (file: string, reason: string) => {
    summary.rejected.push({ file, reason });
    log(`warn: ${file}: ${reason}, skipped`);
    const prev = state.normalized[file];
    if (!prev) return;
    delete state.normalized[file];
    if (!wasUploaded(state, prev.public_id)) await fs.rm(normalizedPath(dir, prev.public_id), { force: true });
  };

  for (const entry of entries) {
    const src = path.join(dir, entry.file);
    let input: Buffer;
    try {
      input = await fs.readFile(src);
    } catch {
      await reject(entry.file, "source file not found");
      continue;
    }
    const nopts = normalizeOptionsFor(entry, opts.quality);
    const params = normalizeParamsKey(nopts);
    const sourceSha256 = sha256Hex(input);
    const prev = state.normalized[entry.file];
    const outputSha256 = prev ? await shaOfFile(normalizedPath(dir, prev.public_id)) : null;
    const plan = planNormalize({
      prev,
      sourceSha256,
      params,
      outputSha256,
      uploaded: prev ? wasUploaded(state, prev.public_id) : false,
      newId,
    });
    if (plan.action === "skip") {
      summary.skipped++;
      continue;
    }

    let out: Buffer;
    try {
      out = await normalizeImage(input, nopts);
    } catch (err) {
      const reason = err instanceof SourceTooSmallError ? err.message : `could not process: ${(err as Error).message}`;
      await reject(entry.file, reason);
      continue;
    }
    await writeFileAtomic(normalizedPath(dir, plan.publicId), out);
    if (prev && prev.public_id !== plan.publicId && !wasUploaded(state, prev.public_id)) {
      await fs.rm(normalizedPath(dir, prev.public_id), { force: true });
    }
    state.normalized[entry.file] = {
      public_id: plan.publicId,
      source_sha256: sourceSha256,
      params,
      output_sha256: sha256Hex(out),
      normalized_at: new Date().toISOString(),
    };
    summary.encoded++;
    log(`${plan.reason === "new" ? "normalized" : `re-encoded (${plan.reason})`}: ${entry.file}`);
  }
  return summary;
}
