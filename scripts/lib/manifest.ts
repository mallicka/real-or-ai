import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { CliError, exists, writeJsonAtomic } from "./cli";

const unit = z.number().min(0).max(1);

export const manifestEntrySchema = z
  .strictObject({
    file: z
      .string()
      .min(1)
      .refine((f) => !path.isAbsolute(f) && !f.split(/[\\/]/).includes(".."), {
        message: "must be a path relative to the content dir (no absolute paths or '..')",
      })
      // `file` keys plain-object state maps; names like "__proto__" or "constructor" would
      // alias Object.prototype instead of being stored as records.
      .refine((f) => !Object.prototype.hasOwnProperty.call(Object.prototype, f), {
        message: "is a reserved name (rename the file)",
      }),
    label: z.enum(["real", "ai"]),
    source: z.string().min(1),
    source_url: z.url().optional(),
    author_name: z.string().min(1).optional(),
    author_url: z.url().optional(),
    license: z.string().min(1),
    generator_model: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    tags: z.array(z.string().min(1)).optional(),
    focus_x: unit.optional(),
    focus_y: unit.optional(),
    approved: z.boolean().optional(),
  })
  .superRefine((e, ctx) => {
    if (e.label === "ai" && !e.generator_model) {
      ctx.addIssue({ code: "custom", path: ["generator_model"], message: "is required when label is \"ai\"" });
    }
    if ((e.focus_x === undefined) !== (e.focus_y === undefined)) {
      ctx.addIssue({ code: "custom", path: ["focus_x"], message: "focus_x and focus_y must be given together" });
    }
  });

export type ManifestEntry = z.infer<typeof manifestEntrySchema>;

export class ManifestError extends CliError {
  constructor(public readonly problems: string[]) {
    super(`manifest.json is invalid:\n  - ${problems.join("\n  - ")}`);
    this.name = "ManifestError";
  }
}

/** Validates parsed manifest JSON; errors name the entry index and field. */
export function validateManifest(data: unknown): ManifestEntry[] {
  if (!Array.isArray(data)) throw new ManifestError(["top level must be a JSON array of entries"]);
  const problems: string[] = [];
  const out: ManifestEntry[] = [];
  const seen = new Map<string, number>();
  data.forEach((raw, i) => {
    const r = manifestEntrySchema.safeParse(raw);
    if (!r.success) {
      for (const issue of r.error.issues) {
        const field = issue.path.length ? issue.path.join(".") : "(entry)";
        problems.push(`entry ${i}: ${field} ${issue.message}`);
      }
      return;
    }
    const prev = seen.get(r.data.file);
    if (prev !== undefined) problems.push(`entry ${i}: file "${r.data.file}" duplicates entry ${prev}`);
    seen.set(r.data.file, i);
    out.push(r.data);
  });
  if (problems.length) throw new ManifestError(problems);
  return out;
}

export const manifestPath = (dir: string) => path.join(dir, "manifest.json");

export async function loadManifest(dir: string, { allowMissing = false } = {}): Promise<ManifestEntry[]> {
  const file = manifestPath(dir);
  if (!(await exists(file))) {
    if (allowMissing) return [];
    throw new CliError(`no manifest found at ${file} (use --dir or CONTENT_DIR)`);
  }
  let data: unknown;
  try {
    data = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (err) {
    throw new CliError(`could not parse ${file}: ${(err as Error).message}`);
  }
  return validateManifest(data);
}

export async function saveManifest(dir: string, entries: ManifestEntry[]): Promise<void> {
  validateManifest(entries);
  await writeJsonAtomic(manifestPath(dir), entries);
}
