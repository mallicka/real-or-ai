import sharp from "sharp";

/**
 * Normalization removes class-level tells (IMAGE-SOURCING.md §4): every image, real or
 * AI, goes through exactly the same pipeline: auto-orient, sRGB, alpha flattened,
 * 4:5 crop, Lanczos resize to 1024×1280, WebP at one fixed quality, no metadata.
 */
export const TARGET_WIDTH = 1024;
export const TARGET_HEIGHT = 1280;
export const TARGET_ASPECT = TARGET_WIDTH / TARGET_HEIGHT; // 4:5
export const DEFAULT_QUALITY = 82;
export const MIN_SHORT_SIDE = 600;
/** Bump when the pipeline changes so the state file forces a re-encode. */
export const PIPELINE_VERSION = 1;
const FLATTEN_BACKGROUND = "#ffffff";
const WEBP_EFFORT = 4;

export type NormalizeOptions = {
  /** Focal point (0..1). When omitted, sharp's "attention" strategy picks the crop. */
  focusX?: number;
  focusY?: number;
  quality?: number;
};

export class SourceTooSmallError extends Error {
  constructor(
    public readonly width: number,
    public readonly height: number,
  ) {
    super(`source is ${width}×${height}; the short side must be at least ${MIN_SHORT_SIDE}px`);
    this.name = "SourceTooSmallError";
  }
}

export type Region = { left: number; top: number; width: number; height: number };

/** Largest 4:5 region of a w×h image centred on the focal point (clamped to bounds). */
export function cropForFocus(w: number, h: number, fx: number, fy: number): Region {
  let width: number;
  let height: number;
  if (w / h > TARGET_ASPECT) {
    height = h;
    width = Math.min(w, Math.round(h * TARGET_ASPECT));
  } else {
    width = w;
    height = Math.min(h, Math.round(w / TARGET_ASPECT));
  }
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
  const left = clamp(Math.round(fx * w - width / 2), w - width);
  const top = clamp(Math.round(fy * h - height / 2), h - height);
  return { left, top, width, height };
}

function resolveQuality(q: number | undefined): number {
  const quality = q ?? DEFAULT_QUALITY;
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw new RangeError(`quality must be an integer 1..100 (got ${q})`);
  }
  return quality;
}

/** Stable description of the crop/encode parameters, used for idempotency. */
export function normalizeParamsKey(opts: NormalizeOptions): string {
  const crop =
    opts.focusX !== undefined && opts.focusY !== undefined ? `focus:${opts.focusX},${opts.focusY}` : "attention";
  return `v${PIPELINE_VERSION};${TARGET_WIDTH}x${TARGET_HEIGHT};${crop};q${resolveQuality(opts.quality)}`;
}

export async function normalizeImage(input: Buffer, opts: NormalizeOptions = {}): Promise<Buffer> {
  const quality = resolveQuality(opts.quality);
  for (const [k, v] of [
    ["focusX", opts.focusX],
    ["focusY", opts.focusY],
  ] as const) {
    if (v !== undefined && !(v >= 0 && v <= 1)) throw new RangeError(`${k} must be within 0..1 (got ${v})`);
  }

  // Pass 1: decode, apply EXIF orientation, convert (via any embedded ICC profile) to
  // sRGB, flatten alpha onto white, emit 8-bit raw pixels. Raw pixels carry no metadata,
  // so nothing from the source can survive into the output.
  const { data, info } = await sharp(input, { failOn: "error" })
    .rotate()
    .flatten({ background: FLATTEN_BACKGROUND })
    .toColourspace("srgb")
    .raw({ depth: "uchar" })
    .toBuffer({ resolveWithObject: true });

  if (Math.min(info.width, info.height) < MIN_SHORT_SIDE) {
    throw new SourceTooSmallError(info.width, info.height);
  }

  // Pass 2: crop 4:5, Lanczos resize, encode with pinned WebP settings.
  let img = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
  if (opts.focusX !== undefined && opts.focusY !== undefined) {
    img = img
      .extract(cropForFocus(info.width, info.height, opts.focusX, opts.focusY))
      .resize(TARGET_WIDTH, TARGET_HEIGHT, { fit: "fill", kernel: sharp.kernel.lanczos3 });
  } else {
    img = img.resize(TARGET_WIDTH, TARGET_HEIGHT, {
      fit: "cover",
      position: sharp.strategy.attention,
      kernel: sharp.kernel.lanczos3,
    });
  }
  // No withMetadata/keepMetadata/withIccProfile: sharp writes no EXIF, ICC or XMP.
  return img.webp({ quality, effort: WEBP_EFFORT, smartSubsample: false, lossless: false }).toBuffer();
}
