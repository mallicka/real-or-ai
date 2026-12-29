import { CliError, DIR_OPTION, parseCli, parsePositiveInt, resolveContentDir, runMain } from "../lib/cli";
import { loadManifest } from "../lib/manifest";
import { DEFAULT_QUALITY } from "../lib/normalize";
import { normalizeAll } from "../lib/pipeline";
import { loadState, saveState } from "../lib/state";

const HELP = `Normalize every manifest image to an identical, metadata-free 1024×1280 WebP.

Usage: pnpm images:normalize [--dir <path>] [--quality 82]

  --dir <path>     content dir (default: $CONTENT_DIR or ../real-or-ai-assets)
  --quality N      WebP quality used for BOTH labels (default ${DEFAULT_QUALITY})

Output: <dir>/normalized/img/<public_id>.webp, ids tracked in <dir>/.state.json.
Idempotent: unchanged inputs keep their id and are not re-encoded. Rejected entries lose any
earlier normalized record, and the command exits non-zero.`;

async function main() {
  const args = parseCli(process.argv.slice(2), { ...DIR_OPTION, quality: { type: "string", short: "q" } }, HELP);
  const quality = parsePositiveInt(args.quality, "quality", DEFAULT_QUALITY, 100);
  if (quality < 1) throw new CliError("--quality must be 1..100");
  const dir = resolveContentDir(args.dir);
  const entries = await loadManifest(dir);
  const state = await loadState(dir);
  console.log(`Normalizing ${entries.length} manifest entr${entries.length === 1 ? "y" : "ies"} in ${dir} (q=${quality})`);
  let summary;
  try {
    summary = await normalizeAll(dir, entries, state, { quality, log: (m) => console.log(m) });
  } finally {
    await saveState(dir, state);
  }
  console.log(
    `Done: ${summary.encoded} encoded, ${summary.skipped} unchanged, ${summary.rejected.length} rejected.`,
  );
  if (summary.rejected.length) {
    throw new CliError(
      `${summary.rejected.length} entr(ies) rejected (see warnings); fix or remove them from manifest.json`,
    );
  }
}

runMain(main);
