import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";

/** A user-facing failure: printed without a stack trace, exits 1. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliError";
  }
}

type Options = NonNullable<ParseArgsConfig["options"]>;

export const DIR_OPTION = { dir: { type: "string" } } as const satisfies Options;

/**
 * Thin wrapper over node:util parseArgs that always supports --help and turns parse
 * errors into friendly CliErrors.
 */
export function parseCli<O extends Options>(argv: string[], options: O, help: string) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { ...options, help: { type: "boolean", short: "h" } },
      strict: true,
      allowPositionals: false,
    });
  } catch (err) {
    throw new CliError(`${(err as Error).message}\n\n${help}`);
  }
  if ((parsed.values as Record<string, unknown>).help) {
    console.log(help);
    process.exit(0);
  }
  return parsed.values as { [K in keyof O]?: O[K]["type"] extends "boolean" ? boolean : string };
}

/** Content work dir (outside the repo): --dir, else CONTENT_DIR, else ../real-or-ai-assets. */
export function resolveContentDir(dirFlag: string | undefined, cwd = process.cwd()): string {
  const raw = dirFlag ?? process.env.CONTENT_DIR ?? "../real-or-ai-assets";
  return path.resolve(cwd, raw);
}

export function parsePositiveInt(value: string | undefined, name: string, fallback: number, max = 10_000): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > max) {
    throw new CliError(`--${name} must be an integer between 0 and ${max} (got "${value}")`);
  }
  return n;
}

export async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Write via temp file + rename so a crash never leaves a half-written file. */
export async function writeFileAtomic(file: string, data: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Runs a CLI entrypoint with friendly error output and proper exit codes. */
export function runMain(main: () => Promise<void>): void {
  main()
    .then(() => process.exit(0))
    .catch((err: unknown) => {
      if (err instanceof CliError) {
        console.error(`error: ${err.message}`);
      } else {
        console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
      }
      process.exit(1);
    });
}
