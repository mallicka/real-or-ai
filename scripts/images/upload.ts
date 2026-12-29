import { spawn } from "node:child_process";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { CliError, DIR_OPTION, exists, parseCli, resolveContentDir, runMain } from "../lib/cli";
import { loadManifest } from "../lib/manifest";
import { loadState, normalizedPath, recordUpload, saveState, type UploadDestination } from "../lib/state";
import { planUploads, readVerified } from "../lib/upload-plan";

const HELP = `Upload normalized WebPs to the public R2 bucket as img/<public_id>.webp.

Usage: pnpm images:upload [--dir <path>] [--via s3|cf] [--all] [--shuffle] [--force] [--dry-run]

  --dir <path>     content dir (default: $CONTENT_DIR or ../real-or-ai-assets)
  --via s3         (default) S3 API: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
  --via cf         run \`cf r2 objects put\` per file (needs R2_BUCKET and a logged-in cf CLI). This path sets no
                   Cache-Control; prefer the S3 path so every image gets identical headers.
  --all            upload every normalized image, not only "approved": true entries
  --shuffle        accepted for compatibility; uploads are always in random order (so Last-Modified
                   times don't cluster by label or manifest order)
  --force          re-upload files already recorded as uploaded to this bucket (re-spreads the
                   Last-Modified times of an earlier ordered upload)
  --dry-run        print what would be uploaded; no network, no state changes

Ids already uploaded to R2_BUCKET (R2_ACCOUNT_ID for s3) with the same bytes, as recorded in
<dir>/.state.json, are skipped. Each file is checked against its recorded sha256 before it is
sent. Records from older versions without a bucket count as the current bucket.`;

const CACHE_CONTROL = "public, max-age=31536000, immutable";
const CONTENT_TYPE = "image/webp";

function requireEnv(names: string[]): Record<string, string> {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) throw new CliError(`missing environment variable(s): ${missing.join(", ")}`);
  return Object.fromEntries(names.map((n) => [n, process.env[n]!]));
}

function runCf(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("cf", args, { stdio: ["ignore", "inherit", "inherit"], shell: false });
    child.on("error", (err) =>
      reject(
        (err as NodeJS.ErrnoException).code === "ENOENT"
          ? new CliError("the `cf` CLI was not found on PATH (or use --via s3)")
          : err,
      ),
    );
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`cf exited with code ${code}`))));
  });
}

async function main() {
  const args = parseCli(
    process.argv.slice(2),
    {
      ...DIR_OPTION,
      via: { type: "string" },
      all: { type: "boolean" },
      shuffle: { type: "boolean" },
      force: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
    HELP,
  );
  const via = args.via ?? "s3";
  if (via !== "s3" && via !== "cf") throw new CliError(`--via must be "s3" or "cf" (got "${via}")`);
  const dryRun = Boolean(args["dry-run"]);
  const dir = resolveContentDir(args.dir);
  const entries = await loadManifest(dir);
  const state = await loadState(dir);

  // Upload state is per destination: a different bucket/account means nothing is uploaded there yet.
  const bucket = process.env.R2_BUCKET || undefined;
  if (!bucket && !dryRun) throw new CliError("missing environment variable(s): R2_BUCKET");
  const dest: UploadDestination | undefined = bucket
    ? { bucket, account: via === "s3" ? process.env.R2_ACCOUNT_ID || undefined : undefined }
    : undefined;
  if (!dest && dryRun) console.warn("warn: R2_BUCKET is not set; dry run treats uploads to any bucket as done");

  const normalizedIds = new Set<string>();
  for (const rec of Object.values(state.normalized)) {
    if (await exists(normalizedPath(dir, rec.public_id))) normalizedIds.add(rec.public_id);
  }
  const { todo, notNormalized, already } = planUploads({
    entries,
    state,
    dest,
    all: Boolean(args.all),
    force: Boolean(args.force),
    shuffle: true, // always; --shuffle is a no-op alias kept for old invocations
    isNormalized: (id) => normalizedIds.has(id),
    pathOf: (id) => normalizedPath(dir, id),
  });
  if (notNormalized) console.warn(`warn: ${notNormalized} selected entr(ies) not normalized yet; run images:normalize`);
  console.log(
    `${todo.length} to upload, ${already} already uploaded ` +
      `(via ${via}${bucket ? ` to ${bucket}` : ""}${args.force ? ", forced" : ""}, shuffled` +
      `${dryRun ? ", dry run" : ""})`,
  );
  if (dryRun) {
    for (const t of todo) console.log(`would upload img/${t.id}.webp`);
    return;
  }
  if (!todo.length) return;

  let put: (key: string, file: string, body: Buffer) => Promise<void>;
  let target: UploadDestination;
  if (via === "s3") {
    const e = requireEnv(["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]);
    const s3 = new S3Client({
      region: "auto",
      endpoint: `https://${e.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: e.R2_ACCESS_KEY_ID, secretAccessKey: e.R2_SECRET_ACCESS_KEY },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
    target = { bucket: e.R2_BUCKET, account: e.R2_ACCOUNT_ID };
    put = async (key, _file, body) => {
      // Identical headers for both labels and no custom metadata (anti-leak, §7).
      await s3.send(
        new PutObjectCommand({
          Bucket: e.R2_BUCKET,
          Key: key,
          Body: body,
          ContentType: CONTENT_TYPE,
          CacheControl: CACHE_CONTROL,
        }),
      );
    };
  } else {
    const e = requireEnv(["R2_BUCKET"]);
    target = { bucket: e.R2_BUCKET };
    put = (key, file) =>
      runCf(["r2", "objects", "put", key, "--bucket-name", e.R2_BUCKET, "--content-type", CONTENT_TYPE, "--file", file]);
  }

  let ok = 0;
  let failed = 0;
  for (const t of todo) {
    const key = `img/${t.id}.webp`;
    try {
      // Verify before sending so the recorded digest is the digest of what was uploaded. The cf path
      // re-reads the file itself; this narrows (but cannot close) the window for a concurrent rewrite.
      const body = await readVerified(t);
      await put(key, t.file, body);
      recordUpload(state, t.id, target, { via, outputSha256: t.outputSha256 });
      await saveState(dir, state);
      ok++;
      console.log(`uploaded ${key}`);
    } catch (err) {
      if (err instanceof CliError) throw err;
      failed++;
      console.warn(`failed ${key}: ${(err as Error).message}`);
    }
  }
  console.log(`Done: ${ok} uploaded, ${failed} failed.`);
  if (failed) throw new CliError(`${failed} upload(s) failed; re-run to retry`);
}

runMain(main);
