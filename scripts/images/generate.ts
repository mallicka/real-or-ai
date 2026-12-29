import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { randomBase62 } from "@/server/crypto";
import { CliError, DIR_OPTION, parseCli, parsePositiveInt, resolveContentDir, runMain } from "../lib/cli";
import { loadManifest, saveManifest, type ManifestEntry } from "../lib/manifest";
import { buildPrompt } from "../lib/prompts";
import { generateImage, GENERATOR_LICENSE, GENERATOR_MODEL, pickProvider, PROVIDER_SOURCE } from "../lib/providers";

const HELP = `Generate AI portraits with FLUX.1 [schnell] into the content dir.

Usage: pnpm images:generate --count N [--provider fal|replicate] [--dir <path>]

  --count N        number of images to generate (required, 1..500)
  --provider       fal (FAL_KEY) or replicate (REPLICATE_API_TOKEN); default: whichever key is set
  --dir <path>     content dir (default: $CONTENT_DIR or ../real-or-ai-assets)

Images go to <dir>/raw/ai/ and are appended to <dir>/manifest.json with approved: false.
Review them, set approved: true, then run images:normalize.`;

async function main() {
  const args = parseCli(
    process.argv.slice(2),
    { ...DIR_OPTION, count: { type: "string", short: "n" }, provider: { type: "string" } },
    HELP,
  );
  if (args.count === undefined) throw new CliError(`--count is required\n\n${HELP}`);
  const count = parsePositiveInt(args.count, "count", 0, 500);
  if (count < 1) throw new CliError("--count must be at least 1");
  const provider = pickProvider(args.provider);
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
      const buf = await generateImage(provider, prompt);
      const meta = await sharp(buf).metadata();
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
        approved: false,
      });
      await saveManifest(dir, manifest); // after each image, so partial runs are kept
      ok++;
      console.log(`[${i + 1}/${count}] ${rel} (${meta.width}×${meta.height})`);
    } catch (err) {
      failed++;
      console.warn(`[${i + 1}/${count}] failed: ${(err as Error).message}`);
    }
  }
  console.log(`Done: ${ok} generated, ${failed} failed. Review and set "approved": true in manifest.json.`);
  if (ok === 0) throw new CliError("no images were generated");
}

runMain(main);
