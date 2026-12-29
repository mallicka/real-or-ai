# Real or AI: Image Sourcing and Pipeline (as built)

Status: as built (2026-12-29); supersedes the research draft (`realorai-research/IMAGE-SOURCING.md`). The licensing and ethics analysis below is condensed from that draft, whose facts were spot-checked on 2026-12-29. It is planning, not legal advice; items marked **unverified** were not confirmed against a live primary source. Pipeline code: `scripts/images/*.ts`, `scripts/lib/*.ts`.

## Changes from the research draft

| Topic | Research draft | As built |
|---|---|---|
| Daily mix | Coin flip per slot (1–9 AI); keep 14 days of *each* label because a day can need 9 of one class | Exactly 5 real + 5 AI per day, so the pool is consumed evenly: 5 per label per day |
| Difficulty | 2 easy / 5 medium / 3 hard per day, `difficulty` column, Beta-smoothed calibration | Not built. Selection is uniform within each label. Per-image % correct is shown on results, but nothing writes it back. |
| Review workflow | DB statuses ingested → approved by two reviewers | Review happens offline in `manifest.json` (`"approved": true`). Only approved entries reach the DB, as `status='approved'`. Two-person review is a process recommendation, not enforced. |
| Face crop | Local face detection, reject zero or multiple faces | A manual focal point (`focus_x`/`focus_y`), else sharp's "attention" crop. No face detection. |
| Minimum source size | About 1100 px short side after crop | 600 px short side (see §4 risk) |
| Dedup | sha256 + pHash (Hamming ≤ 8) | sha256 of the normalized output only (unique in DB). No pHash. |
| Distribution audit | Per-batch automated check | Manual (recommended, not scripted) |
| Storage of originals | Private R2 bucket for originals and evidence | The content work dir outside the repo holds originals, manifest and state. Back it up privately. |
| Repo | Private | **Public.** No manifests, labels, prompts, seeds or state files are committed. |
| AI generator | FLUX.1 [schnell] baseline, plus a hard tier (FLUX.2 pro / SDXL) after a blind test | Only FLUX.1 [schnell] via fal or Replicate is scripted. Other sources can be added by hand through the manifest. |

## 1. Sourcing policy

"Use" here means a cropped, re-encoded copy served from our own domain inside the quiz, credited after the reveal. We never offer originals, downloads or datasets.

**Real photographs (MVP):**
- Each photo is hand-picked by an admin.
- Allowed sources:
  - **Unsplash website downloads** (Unsplash License: free commercial use and modification; no compiling a competing stock service; no model releases).
  - **Pexels website downloads** (Pexels License: no showing people in a bad light, no implied endorsement, so the framing must stay neutral).
  - **CC0/public-domain Wikimedia Commons** files.
- No API ingestion and no scraping:
  - The Unsplash API requires hotlinking `images.unsplash.com`, which would leak "real" through the hostname, and requires attribution during display.
  - Persistent mirroring of Pexels API results is unclear (**unverified**).
- CC BY / BY-SA Commons files are excluded because credit can only appear after the reveal.
- Move to **commissioned, model-released portraits** before monetization.

**AI portraits (MVP):** generated ourselves with **FLUX.1 [schnell]** (Apache-2.0 weights) via fal (about $0.003/MP) or Replicate (about $0.003/image). Provider terms don't claim the outputs (fal), or grant them subject to the model terms (Replicate). Candidates for a later "hard" tier:
- SDXL (OpenRAIL++-M).
- FLUX.2 [pro] via BFL. BFL terms forbid removing Content Credentials, and our normalization strips metadata. Using it requires permission or a credential-free host first.

**Excluded:**

| Source | Reason |
|---|---|
| thispersondoesnotexist.com | Domain for sale (2026-12-29); NC-licensed code; dated look |
| FFHQ | CC BY-NC-SA; "dataset look" |
| CelebA | Non-commercial; real celebrities |
| Generated Photos | Terms prohibit caching/redistribution |
| Craiyon | Required credit/logo leaks the label; not photoreal |
| OpenAI GPT Image, Google Imagen | Invisible watermarks (SynthID) survive re-encoding, which makes them a cheat vector. We never try to defeat watermarks. |
| HF "Synthetic Identity Faces" | Attribution would leak the label; upstream rights unverified |
| FLUX.1 [dev] self-hosted | Non-commercial weights |

`images:ingest` enforces part of this list. `scripts/lib/excluded.ts` rejects entries whose source, URL, generator or author URL matches `thispersondoesnotexist`, `craiyon`, `ffhq` or `generated photos`. The rest is policy and depends on review.

**Ethics and likeness:**
- Stock licenses cover copyright, not the subject's likeness. Asking "is this person real?" about an identifiable stranger carries reputational and false-light risk. Mitigations:
  - Neutral copy ("camera photo or AI-generated?"); no names or captions.
  - **No faces in share or OG cards.**
  - No minors or uncertain ages, celebrities or lookalikes, nudity, or sensitive contexts (medical, religious, protest, police).
- Never feed real people's photos to generators, and AI portraits must not resemble real individuals. The prompt builder only describes generic adults, with no names (unit-tested). fal's safety checker is enabled.
- Takedown: report → admin retire. A future day is unscheduled; a live or past item is voided for everyone (PRD §11).
- Every AI image is labelled "AI-generated" with its model name after the reveal. Whether EU AI Act Art. 50 applies is **unverified**; get legal review before an EU launch.

## 2. Class-level tells and mitigations

| Tell | As-built mitigation |
|---|---|
| Resolution / aspect | Every image becomes exactly 1024×1280 (4:5). Ingest re-checks format and dimensions. |
| Compression | One sharp/libwebp encoder for both labels: quality 82 (`--quality` applies to all), effort 4, `smartSubsample: false`, Lanczos3. `normalizeOptionsFor()` takes no label input (tested). |
| Metadata (EXIF/XMP/IPTC/ICC/C2PA) | Decode → auto-orient → flatten alpha on white → sRGB → **raw pixels** → re-encode. Nothing from the source survives. Tests assert that the output has no EXIF, ICC or XMP. |
| Filenames / URLs | `img/<22-char base62 CSPRNG id>.webp` (about 131 bits) on one host. The id is assigned at normalization and has no relation to the source or label. |
| HTTP headers | The S3 upload path sets identical `Content-Type: image/webp` and `Cache-Control: public, max-age=31536000, immutable` and no custom metadata. R2 ETags are content MD5s. See §3 for the `--via cf` caveat. |
| File size | Not enforced. Audit byte-size distributions by label (§6). |
| Style (studio vs candid, bokeh) | `scripts/lib/prompts.ts` builds prompts that mimic stock/phone photos across ages 20s–70s, three gender presentations, seven skin-tone bands, ten everyday settings, framing, lighting, camera and expression, ending with "candid, realistic, natural skin texture … no text, no logos, no watermark". |
| Diversity | Each prompt axis becomes a private coarse tag (`age:30s`, `skin:4`, `setting:kitchen`, …) stored in `images.tags`. Tags are admin-only and never sent to clients. Real photos should be tagged the same way by hand. |
| Answer ratio | The split is a known 5/5, announced up front. Correctness is hidden until the end, so counting your own guesses reveals nothing (PRD §4). |
| Reverse image search | Accepted for stock photos. Crops and re-encoding reduce it; commissioned photos remove it. |

## 3. Pipeline as built

Everything runs locally with `tsx`, against a **content work dir outside the repo**: `--dir`, else `$CONTENT_DIR`, else `../real-or-ai-assets`.

```
<dir>/raw/ai/*.png|jpg       generated or downloaded originals (real photos: any subfolder you like)
<dir>/manifest.json          the rights register + review state (PRIVATE: contains labels)
<dir>/.state.json            file → public_id map, hashes, upload log (PRIVATE)
<dir>/normalized/img/<public_id>.webp
```

**Order:** generate/collect → review (`approved: true`) → `images:normalize` → `images:upload` → `images:ingest`. Against a real Postgres `DATABASE_URL`, ingest rejects images with no upload record (override with `--allow-missing-upload`); PGlite/local dev is exempt.

| Command | What it does |
|---|---|
| `pnpm images:generate --count N [--provider fal\|replicate] [--approve] [--dir]` | N (1–500) FLUX.1 [schnell] portraits via fal (`FAL_KEY`; 1024×1280 PNG, safety checker on) or Replicate (`REPLICATE_API_TOKEN`; 4:5 PNG). It picks whichever key is set if `--provider` is omitted. Saves `raw/ai/<random16>.<ext>` and appends a manifest entry (`label:"ai"`, `source:"flux-schnell-fal"` or `"flux-schnell-replicate"`, `generator_model:"FLUX.1 [schnell]"`, `license:"Apache-2.0 (FLUX.1 [schnell] output)"`, `prompt`, `tags`, `approved:false`) after every image, so partial runs are kept. `--approve` marks entries approved. Transient failures are retried (a server `Retry-After` is honoured in full; longer than 30 s gives up). A Replicate prediction is created once and its status polled, so a failed poll re-polls rather than starting a second prediction. Replicate caps 4:5 output near 896×1120, so prefer fal. |
| `pnpm images:normalize [--dir] [--quality 82]` | For every manifest entry: auto-orient, sRGB, flatten, crop 4:5 (focal point or attention), Lanczos3 to 1024×1280, WebP, no metadata. Rejects sources under 600 px on the short side. Writes `normalized/img/<public_id>.webp` atomically (temp file + rename). **Idempotent** via `.state.json`, see below. |
| `pnpm images:upload [--dir] [--via s3\|cf] [--all] [--force] [--dry-run]` | Uploads approved (or `--all`) normalized files as `img/<public_id>.webp`. `--via s3` (default) uses the R2 S3 API (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`). `--via cf` shells out to `cf r2 objects put … --content-type image/webp` (needs `R2_BUCKET` and a logged-in `cf` CLI; sets no Cache-Control). Ids already uploaded to the same bucket with the same bytes are skipped unless `--force`. Upload order is **always randomized** (CSPRNG Fisher–Yates) so public `Last-Modified` times don't cluster by label or manifest order; `--shuffle` is still accepted as a no-op alias. Objects uploaded in manifest order by an older version keep their clustered timestamps: re-send them with `--force` to re-spread them. Each file is checked against its recorded `output_sha256` before it is sent (a mismatch fails that id; re-run `images:normalize`), and each success is recorded in the state file. |
| `pnpm images:ingest [--dir] [--days 14] [--allow-missing-upload] [--dry-run]` | **Approved entries only.** Rejects excluded sources, entries that aren't normalized, and outputs that aren't a 1024×1280 WebP. Inserts `images` rows (`status='approved'`, `sha256` of the normalized bytes) idempotently (`ON CONFLICT DO NOTHING` on `public_id`/`sha256`). Then runs `ensureScheduled(days)` from today (UTC) and prints created days, any insufficient pool and the remaining pool in days. `--dry-run` needs no DB. Exits non-zero if any entry failed, after ingesting the valid ones. |
| `pnpm db:migrate` | Applies `drizzle/` migrations to `LOCAL_PGLITE_DIR`, else `DATABASE_URL_UNPOOLED`, else `DATABASE_URL`. It never prints credentials. |
| `pnpm dev:seed [--days 7] [--per-label 40]` | **Dev only.** Synthetic abstract "DEV PLACEHOLDER" WebPs, unrelated to their label, written to `.local/dev-images/img` and served by `/dev-images`. Inserts them and schedules the next 7 days. Refuses to run on Vercel, in production, with `IMAGE_CDN_BASE` set, or against a non-localhost DB. |

**Upload header caveat:** `--via cf` sets the content type but not `Cache-Control`. Objects uploaded that way would differ in headers from S3-uploaded ones. Use one path per bucket, preferably `s3`, or add the cache header before relying on `cf`.

### 3.1 Manifest format (`manifest.json`, a JSON array; strict, unknown keys rejected)

```json
[
  {
    "file": "raw/real/unsplash-abc.jpg",
    "label": "real",
    "source": "unsplash",
    "source_url": "https://unsplash.com/photos/…",
    "author_name": "Jane Doe",
    "author_url": "https://unsplash.com/@jane",
    "license": "Unsplash License",
    "tags": ["age:30s", "setting:cafe"],
    "focus_x": 0.5,
    "focus_y": 0.35,
    "approved": true
  }
]
```

Validation rules:
- `file` must be relative to the content dir (no absolute paths or `..`) and unique.
- `label` is `real` or `ai`.
- `source` and `license` are required.
- `source_url` and `author_url` must be URLs.
- `generator_model` is required when `label` is `ai`. The DB enforces this too.
- `prompt` and `tags` are optional.
- `focus_x` and `focus_y` are each 0–1 and must be given together.

Errors name the entry index and field.

### 3.2 State file (`.state.json`)

`{version:1, normalized: {<file>: {public_id, source_sha256, params, output_sha256, normalized_at}}, uploaded: {<public_id>: {at, via}}}`.

`params` encodes the pipeline version, target size, crop mode and quality. `planNormalize` decides what to do with each entry:

| Situation | Action |
|---|---|
| Unchanged source, params and output | Skip, keep the id |
| New entry | Encode with a new id |
| Changed source bytes | Encode with a **new id** (it's a different image) |
| Changed params | Re-encode. Keep the id, unless it was already uploaded, in which case use a new id, because CDN objects are cached as immutable. |
| Missing or modified output | Re-encode under the same id (encoding is deterministic) |

Superseded un-uploaded outputs are deleted. A corrupt state file stops the run.

## 4. Selection (5/5)

- At schedule time, `selectDay` takes the `approved` pool, picks 5 real and 5 AI uniformly at random (partial Fisher–Yates with `crypto.randomInt`), then shuffles the 10.
- Images move to `scheduled` (with `used_on`), then to `used` after their day. They are **never reused**: `puzzle_items.image_id` is globally unique.
- Retired images are voided or unscheduled (PRD §11).
- A day needs at least 5 approved images of *each* label; otherwise it isn't created, and the game shows "being prepared".
- The cron logs an alert when the pool covers fewer than 10 days.

Risk: sources down to 600 px short side are upscaled to 1024×1280, and that softness could become a tell if it correlates with a label. Prefer sources at least 1100 px on the short side after cropping, as the research recommended. FLUX outputs are already 1024×1280-class.

## 5. Anti-leak checklist

- [x] In-progress payloads contain only `{position, public_id, url, width, height}` and the player's own guesses. Integration-tested across all 9 in-progress responses.
- [x] At most the current image and one look-ahead are delivered.
- [x] Labels, credits, source, generator and % correct appear only in `ResultDTO` for completed plays (`no-store`).
- [x] Neutral alt text ("Portrait n of 10"); one hostname, MIME type and cache policy for both labels (S3 upload path).
- [x] No metadata in files; random ids; no upstream ids in URLs.
- [x] Analytics events never carry labels (`play_start`, `play_complete`, `share_click`).
- [x] Reports are accepted only for images that have already appeared. Credits show today's answers only to players who have completed today. Share pages show no images.
- [x] Repo is public with no labels: manifest, state and originals live outside the repo.
- [ ] Future-image protection relies on unguessable, unlisted keys. R2 custom-domain buckets don't list objects (**unverified** for this bucket configuration; confirm that directory listing is off). Day-scoped signed URLs were not built.
- [ ] Audit CDN response headers by label once the bucket is live (no `x-amz-meta-*`, same cache headers).
- Accepted residual risks: reverse image search, shared spoilers, device resets (new cookie means a new play, which is unranked only if flagged).

## 6. Volume, cost and verification

**Volume:** 10 images a day = 5 real + 5 AI. Assuming 20% approved reserve and about 70% of candidates accepted, candidates per label = ⌈days × 5 × 1.2 / 0.7⌉.

| Days | Published | Approved incl. reserve | Candidates (real + AI) | AI cost, schnell (~$0.003) |
|---|---:|---:|---:|---:|
| 30 | 300 | 360 | 258 + 258 | ≈ $0.77 |
| 90 | 900 | 1,080 | 772 + 772 | ≈ $2.32 |
| 365 | 3,650 | 4,380 | 3,129 + 3,129 | ≈ $9.39 |

- Generation is negligible. A FLUX.2 [pro] hard tier would be about $0.045 per image at 1.3 MP, or about $35 per 90 days.
- **Human curation** is the real cost: about 2 minutes per candidate per reviewer, or about 100 reviewer-hours per 90 days with two reviewers.
- Real-photo licensing is $0 for Unsplash, Pexels and CC0. Commissioned photos are by quote (an illustrative $10/image is **not a quote**).
- **Buffer:** launch with at least 30 days approved, and build to 90 before marketing.

**Delivery:** at 50K players a day × 10 images × ~150 KB ≈ 2.25 TB/month:
- **Cloudflare R2** with zero egress costs about $0–2/month. Storage is $0.015/GB-month, rising to $0.0185 for new subscriptions from 2027-01-01.
- Vercel Blob would be about $112+/month, and on Hobby, going over limits cuts off access for 30 days.
- Images carry `Cache-Control: public, max-age=31536000, immutable` (S3 path).

**Per-batch verification (manual, recommended):**
1. Compare byte size, sharpness, colour statistics and framing by label. If a trivial classifier on size/colour beats about 60%, rematch or re-encode the batch.
2. Have two people review each candidate before setting `approved: true`: adult, not a celebrity/lookalike, no nudity, logos, text or watermark, artifact severity, crop quality, label confirmed, license evidence saved.
3. Spot-check `exiftool` on outputs. The unit tests already cover this.
4. After launch, review any image above 95% or below 45% correct after about 200 responses, for leaks or mislabels.

**Research verification log (2026-12-29, carried over):**
- Confirmed live: R2 price change; thispersondoesnotexist "Domain For Sale"; FLUX.1 [schnell] Apache-2.0; BFL and fal pricing; Unsplash API limits; Vercel Blob pricing and the Hobby 30-day cutoff.
- Not fetched (bot walls): Unsplash API terms, Pexels help pages.
