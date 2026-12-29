import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { randomBase62 } from "@/server/crypto";
import { CliError, DIR_OPTION, parseCli, parsePositiveInt, resolveContentDir, runMain } from "../lib/cli";
import { loadManifest, saveManifest, type ManifestEntry } from "../lib/manifest";
import { buildPrompt } from "../lib/prompts";
import {
  generateImage,
  GENERATOR_LICENSE,
  GENERATOR_MODEL,
  MIN_GENERATED,
  pickProvider,
  PROVIDER_SOURCE,
} from "../lib/providers";

const HELP = `Generate AI portraits with FLUX.1 [schnell] into the content dir.

Usage: pnpm images:generate --count N [--provider fal|replicate] [--dir <path>] [--approve]

  --count N        number of images to generate (required, 1..500)
  --provider       fal (FAL_KEY) or replicate (REPLICATE_API_TOKEN); default: whichever key is set
                   (fal is preferred: it renders 1024×1280 natively; Replicate's flux-schnell caps 4:5 at
                   ~896×1120, which normalize has to upscale)
  --dir <path>     content dir (default: $CONTENT_DIR or ../real-or-ai-assets)
  --approve        mark new entries "approved": true (skip manual review; default false)

Images go to <dir>/raw/ai/ and are appended to <dir>/manifest.json with approved: false
(unless --approve). Review them, set approved: true, then run images:normalize.
Transient provider failures (timeouts, 429, 5xx) are retried up to 3 times.`;

async function main() {
  const args = parseCli(
    process.argv.slice(2),
    { ...DIR_OPTION, count: { type: "string", short: "n" }, provider: { type: "string" }, approve: { type: "boolean" } },
    HELP,
  );
  if (args.count === undefined) throw new CliError(`--count is required\n\n${HELP}`);
  const count = parsePositiveInt(args.count, "count", 0, 500);
  if (count < 1) throw new CliError("--count must be at least 1");
  const provider = pickProvider(args.provider);
  const approve = Boolean(args.approve);
  const dir = resolveContentDir(args.dir);
  const rawDir = path.join(dir, "raw", "ai");
  await fs.mkdir(rawDir, { recursive: true });

  const manifest: ManifestEntry[] = await loadManifest(dir, { allowMissing: true });
  console.log(`Generating ${count} image(s) via ${provider} into ${dir}`);
  let ok = 0;
  let failed = 0;
  for (let i = 0; i < count; i++) {
    const { prompt, tags } = buildPrompt();
    try {
      const buf = await generateImage(provider, prompt, process.env, {
        onRetry: (err, attempt, ms) =>
          console.warn(`[${i + 1}/${count}] attempt ${attempt} failed (${(err as Error).message}); retrying in ${Math.round(ms / 1000)}s`),
      });
      const meta = await sharp(buf).metadata();
      if ((meta.width ?? 0) < MIN_GENERATED.width || (meta.height ?? 0) < MIN_GENERATED.height) {
        console.warn(
          `[${i + 1}/${count}] warn: ${meta.width}×${meta.height} is below ${MIN_GENERATED.width}×${MIN_GENERATED.height}; ` +
            `normalize will upscale it`,
        );
      }
      const ext = meta.format === "jpeg" ? "jpg" : (meta.format ?? "png");
      const rel = path.posix.join("raw", "ai", `${randomBase62(16)}.${ext}`);
      await fs.writeFile(path.join(dir, rel), buf, { flag: "wx" });
      manifest.push({
        file: rel,
        label: "ai",
        source: PROVIDER_SOURCE[provider],
        license: GENERATOR_LICENSE,
        generator_model: GENERATOR_MODEL,
        prompt,
        tags,
        approved: approve,
      });
      await saveManifest(dir, manifest); // after each image, so partial runs are kept
      ok++;
      console.log(`[${i + 1}/${count}] ${rel} (${meta.width}×${meta.height})`);
    } catch (err) {
      failed++;
      console.warn(`[${i + 1}/${count}] failed: ${(err as Error).message}`);
    }
  }
  console.log(
    `Done: ${ok} generated, ${failed} failed. ` +
      (approve ? `Entries were marked "approved": true.` : `Review and set "approved": true in manifest.json.`),
  );
  if (ok === 0) throw new CliError("no images were generated");
}

runMain(main);
