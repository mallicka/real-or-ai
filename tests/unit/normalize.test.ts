import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "@/server/crypto";
import type { ManifestEntry } from "../../scripts/lib/manifest";
import {
  cropForFocus,
  DEFAULT_QUALITY,
  normalizeImage,
  normalizeParamsKey,
  SourceTooSmallError,
} from "../../scripts/lib/normalize";
import { normalizeAll, normalizeOptionsFor } from "../../scripts/lib/pipeline";
import { emptyState, loadState, normalizedPath, planNormalize, saveState } from "../../scripts/lib/state";

/** 1600×1200 landscape JPEG: left half red, right half blue, tagged EXIF orientation 6. */
async function orientedJpeg(): Promise<Buffer> {
  const w = 1600;
  const h = 1200;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      if (x < w / 2) raw[o] = 220;
      else raw[o + 2] = 220;
    }
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .withMetadata({
      orientation: 6,
      icc: "p3",
      exif: { IFD0: { Copyright: "Secret Source", Artist: "Someone", Software: "FLUX" } },
    })
    .jpeg({ quality: 90 })
    .toBuffer();
}

/** 1400×1750 PNG with an alpha channel. */
async function alphaPng(): Promise<Buffer> {
  return sharp({ create: { width: 1400, height: 1750, channels: 4, background: { r: 10, g: 200, b: 30, alpha: 0.3 } } })
    .png()
    .toBuffer();
}

async function assertNormalized(out: Buffer) {
  const m = await sharp(out).metadata();
  expect(m.format).toBe("webp");
  expect(m.width).toBe(1024);
  expect(m.height).toBe(1280);
  expect(m.exif).toBeUndefined();
  expect(m.icc).toBeUndefined();
  expect(m.xmp).toBeUndefined();
  expect(m.iptc).toBeUndefined();
  expect(m.orientation).toBeUndefined();
  expect(m.hasAlpha).toBe(false);
  // No metadata chunks in the RIFF container at all.
  const s = out.toString("latin1");
  for (const chunk of ["EXIF", "ICCP", "XMP "]) expect(s.includes(chunk)).toBe(false);
  expect(s.includes("Secret Source")).toBe(false);
}

describe("normalizeImage", () => {
  let jpeg: Buffer;
  let png: Buffer;
  beforeAll(async () => {
    jpeg = await orientedJpeg();
    png = await alphaPng();
    const m = await sharp(jpeg).metadata();
    // sanity: the fixture really carries metadata
    expect(m.orientation).toBe(6);
    expect(m.exif).toBeDefined();
    expect(m.icc).toBeDefined();
  });

  it("outputs a 1024×1280 WebP with no EXIF/ICC/XMP (JPEG with EXIF + ICC)", async () => {
    await assertNormalized(await normalizeImage(jpeg));
  });

  it("flattens alpha (PNG)", async () => {
    const out = await normalizeImage(png);
    await assertNormalized(out);
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    // 30% green over white
    expect(data[0]).toBeGreaterThan(150);
    expect(data[1]).toBeGreaterThan(200);
  });

  it("applies EXIF rotation before cropping", async () => {
    // Orientation 6 rotates 90° CW: the red left half becomes the top half.
    const out = await normalizeImage(jpeg, { focusX: 0.5, focusY: 0.5 });
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => {
      const o = (y * info.width + x) * info.channels;
      return [data[o], data[o + 1], data[o + 2]];
    };
    const top = px(512, 100);
    const bottom = px(512, 1180);
    expect(top[0]).toBeGreaterThan(150);
    expect(top[2]).toBeLessThan(80);
    expect(bottom[2]).toBeGreaterThan(150);
    expect(bottom[0]).toBeLessThan(80);
  });

  it("is deterministic for the same input and params", async () => {
    const a = await normalizeImage(jpeg, { quality: 82 });
    const b = await normalizeImage(jpeg, { quality: 82 });
    expect(sha256Hex(a)).toBe(sha256Hex(b));
    const c = await normalizeImage(jpeg, { focusX: 0.3, focusY: 0.6 });
    const d = await normalizeImage(jpeg, { focusX: 0.3, focusY: 0.6 });
    expect(c.equals(d)).toBe(true);
  });

  it("uses the same options for real and AI entries (no label input)", async () => {
    const base = { file: "x.jpg", source: "s", license: "l", focus_x: 0.4, focus_y: 0.5 };
    const real: ManifestEntry = { ...base, label: "real" };
    const ai: ManifestEntry = { ...base, label: "ai", generator_model: "FLUX.1 [schnell]" };
    const ro = normalizeOptionsFor(real, DEFAULT_QUALITY);
    const ao = normalizeOptionsFor(ai, DEFAULT_QUALITY);
    expect(ro).toEqual(ao);
    expect(normalizeParamsKey(ro)).toBe(normalizeParamsKey(ao));
    expect((await normalizeImage(jpeg, ro)).equals(await normalizeImage(jpeg, ao))).toBe(true);
    expect(normalizeImage.length).toBeLessThanOrEqual(2);
  });

  it("rejects sources under 600px on the short side", async () => {
    const small = await sharp({ create: { width: 800, height: 500, channels: 3, background: "#888" } })
      .jpeg()
      .toBuffer();
    await expect(normalizeImage(small)).rejects.toBeInstanceOf(SourceTooSmallError);
  });

  it("rejects bad options", async () => {
    await expect(normalizeImage(png, { quality: 0 })).rejects.toThrow(RangeError);
    await expect(normalizeImage(png, { focusX: 2, focusY: 0.5 })).rejects.toThrow(RangeError);
  });
});

describe("cropForFocus", () => {
  it("returns the largest clamped 4:5 region", () => {
    expect(cropForFocus(1600, 1200, 0.5, 0.5)).toEqual({ left: 320, top: 0, width: 960, height: 1200 });
    expect(cropForFocus(1600, 1200, 0, 0.5)).toEqual({ left: 0, top: 0, width: 960, height: 1200 });
    expect(cropForFocus(1600, 1200, 1, 0.5)).toEqual({ left: 640, top: 0, width: 960, height: 1200 });
    expect(cropForFocus(1000, 2000, 0.5, 0)).toEqual({ left: 0, top: 0, width: 1000, height: 1250 });
  });
});

describe("planNormalize", () => {
  const prev = {
    public_id: "A".repeat(22),
    source_sha256: "src",
    params: "p",
    output_sha256: "out",
    normalized_at: "",
  };
  const newId = () => "B".repeat(22);
  const base = { prev, sourceSha256: "src", params: "p", outputSha256: "out", uploaded: false, newId };
  it("skips unchanged", () => expect(planNormalize(base)).toEqual({ action: "skip", publicId: prev.public_id }));
  it("new entries get a new id", () =>
    expect(planNormalize({ ...base, prev: undefined })).toMatchObject({ action: "encode", publicId: newId() }));
  it("changed source gets a new id", () =>
    expect(planNormalize({ ...base, sourceSha256: "x" })).toMatchObject({ publicId: newId() }));
  it("changed params keep the id unless already uploaded", () => {
    expect(planNormalize({ ...base, params: "q" })).toMatchObject({ action: "encode", publicId: prev.public_id });
    expect(planNormalize({ ...base, params: "q", uploaded: true })).toMatchObject({ publicId: newId() });
  });
  it("missing output re-encodes under the same id", () =>
    expect(planNormalize({ ...base, outputSha256: null })).toMatchObject({
      action: "encode",
      publicId: prev.public_id,
    }));
});

describe("normalizeAll (idempotent state)", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "roai-norm-"));
    await fs.mkdir(path.join(dir, "raw"), { recursive: true });
    await fs.writeFile(path.join(dir, "raw/a.jpg"), await orientedJpeg());
    await fs.writeFile(path.join(dir, "raw/b.png"), await alphaPng());
    await fs.writeFile(
      path.join(dir, "raw/tiny.jpg"),
      await sharp({ create: { width: 300, height: 400, channels: 3, background: "#123" } }).jpeg().toBuffer(),
    );
  });
  afterAll(async () => fs.rm(dir, { recursive: true, force: true }));

  const entries: ManifestEntry[] = [
    { file: "raw/a.jpg", label: "real", source: "unsplash", license: "Unsplash License" },
    { file: "raw/b.png", label: "ai", source: "flux-schnell-fal", license: "Apache-2.0", generator_model: "FLUX.1 [schnell]" },
    { file: "raw/tiny.jpg", label: "real", source: "pexels", license: "Pexels License" },
  ];

  it("encodes once, keeps ids, and skips unchanged inputs on re-run", async () => {
    const state = await loadState(dir);
    expect(state).toEqual(emptyState());
    const s1 = await normalizeAll(dir, entries, state, { quality: 82 });
    expect(s1.encoded).toBe(2);
    expect(s1.rejected.map((r) => r.file)).toEqual(["raw/tiny.jpg"]);
    await saveState(dir, state);

    const ids = Object.fromEntries(Object.entries(state.normalized).map(([k, v]) => [k, v.public_id]));
    for (const id of Object.values(ids)) {
      expect(id).toMatch(/^[0-9A-Za-z]{22}$/);
      await assertNormalized(await fs.readFile(normalizedPath(dir, id)));
    }
    const mtime = (await fs.stat(normalizedPath(dir, ids["raw/a.jpg"]))).mtimeMs;

    const state2 = await loadState(dir);
    const s2 = await normalizeAll(dir, entries, state2, { quality: 82 });
    expect(s2).toMatchObject({ encoded: 0, skipped: 2 });
    expect(Object.fromEntries(Object.entries(state2.normalized).map(([k, v]) => [k, v.public_id]))).toEqual(ids);
    expect((await fs.stat(normalizedPath(dir, ids["raw/a.jpg"]))).mtimeMs).toBe(mtime);

    // Deleted output is regenerated byte-identically under the same id.
    const before = state2.normalized["raw/b.png"].output_sha256;
    await fs.rm(normalizedPath(dir, ids["raw/b.png"]));
    const s3 = await normalizeAll(dir, entries, state2, { quality: 82 });
    expect(s3.encoded).toBe(1);
    expect(state2.normalized["raw/b.png"]).toMatchObject({ public_id: ids["raw/b.png"], output_sha256: before });

    // Changed quality re-encodes under the same id (not yet uploaded) ...
    const s4 = await normalizeAll(dir, entries, state2, { quality: 70 });
    expect(s4.encoded).toBe(2);
    expect(state2.normalized["raw/a.jpg"].public_id).toBe(ids["raw/a.jpg"]);
    // ... but an uploaded id is never overwritten.
    state2.uploaded[ids["raw/a.jpg"]] = [{ at: "", via: "s3" }];
    await normalizeAll(dir, entries, state2, { quality: 82 });
    expect(state2.normalized["raw/a.jpg"].public_id).not.toBe(ids["raw/a.jpg"]);
    expect(state2.normalized["raw/b.png"].public_id).toBe(ids["raw/b.png"]);
  });
});
