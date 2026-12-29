import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cdnObjectAvailable, checkNormalizedBytes, hasUploadRecord, ingestDestination, usesRealPostgres } from "../../scripts/lib/ingest-check";
import type { ManifestEntry } from "../../scripts/lib/manifest";
import { isLoopbackDatabaseUrl } from "../../scripts/lib/local-db";
import { normalizeAll } from "../../scripts/lib/pipeline";
import {
  generateImage,
  isTransientError,
  ProviderHttpError,
  withRetry,
} from "../../scripts/lib/providers";
import {
  emptyState,
  isUploadedTo,
  loadState,
  normalizedPath,
  recordUpload,
  saveState,
  statePath,
  wasUploaded,
  type State,
} from "../../scripts/lib/state";
import { planUploads, readVerified, shuffled } from "../../scripts/lib/upload-plan";
import { sha256Hex } from "@/server/crypto";

const ID_A = "A".repeat(22);
const ID_B = "B".repeat(22);

let tmp: string;
beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "roai-upload-"));
});
afterAll(async () => fs.rm(tmp, { recursive: true, force: true }));

describe("upload state identity", () => {
  it("reads legacy single-object records as uploaded to the current bucket", async () => {
    const dir = await fs.mkdtemp(path.join(tmp, "legacy-"));
    await fs.writeFile(
      statePath(dir),
      JSON.stringify({ version: 1, normalized: {}, uploaded: { [ID_A]: { at: "2026-01-01", via: "s3" } } }),
    );
    const state = await loadState(dir);
    expect(state.uploaded[ID_A]).toEqual([{ at: "2026-01-01", via: "s3" }]);
    expect(wasUploaded(state, ID_A)).toBe(true);
    expect(isUploadedTo(state, ID_A, { bucket: "prod", account: "acc" }, "sha")).toBe(true);
    // Round-trips in the new shape.
    await saveState(dir, state);
    expect((await loadState(dir)).uploaded[ID_A]).toHaveLength(1);
  });

  it("keys uploads by bucket/account and output checksum", () => {
    const state = emptyState();
    recordUpload(state, ID_A, { bucket: "staging", account: "acc" }, { via: "s3", outputSha256: "sha1" });
    expect(isUploadedTo(state, ID_A, { bucket: "staging", account: "acc" }, "sha1")).toBe(true);
    expect(isUploadedTo(state, ID_A, { bucket: "prod", account: "acc" }, "sha1")).toBe(false);
    expect(isUploadedTo(state, ID_A, { bucket: "staging", account: "other" }, "sha1")).toBe(false);
    expect(isUploadedTo(state, ID_A, { bucket: "staging", account: "acc" }, "sha2")).toBe(false);
    // cf path has no account: matches by bucket.
    expect(isUploadedTo(state, ID_A, { bucket: "staging" }, "sha1")).toBe(true);

    recordUpload(state, ID_A, { bucket: "prod", account: "acc" }, { via: "s3", outputSha256: "sha1" });
    expect(state.uploaded[ID_A]).toHaveLength(2);
    // Re-recording the same destination replaces rather than appends.
    recordUpload(state, ID_A, { bucket: "prod", account: "acc" }, { via: "s3", outputSha256: "sha1" });
    expect(state.uploaded[ID_A]).toHaveLength(2);
  });
});

describe("planUploads", () => {
  const entries: ManifestEntry[] = [
    { file: "a.jpg", label: "real", source: "x", license: "x", approved: true },
    { file: "b.png", label: "ai", source: "x", license: "x", generator_model: "m", approved: true },
    { file: "c.png", label: "ai", source: "x", license: "x", generator_model: "m" },
  ];
  const mkState = (): State => {
    const s = emptyState();
    for (const [file, id] of [["a.jpg", ID_A], ["b.png", ID_B]] as const) {
      s.normalized[file] = { public_id: id, source_sha256: "s", params: "p", output_sha256: `out-${id}`, normalized_at: "" };
    }
    return s;
  };
  const base = { all: false, force: false, shuffle: false, isNormalized: () => true, pathOf: (id: string) => `/x/${id}` };

  it("skips ids uploaded to this bucket, re-uploads after a bucket switch", () => {
    const state = mkState();
    recordUpload(state, ID_A, { bucket: "staging" }, { via: "cf", outputSha256: `out-${ID_A}` });
    const staging = planUploads({ ...base, entries, state, dest: { bucket: "staging" } });
    expect(staging.todo.map((t) => t.id)).toEqual([ID_B]);
    expect(staging.already).toBe(1);
    const prod = planUploads({ ...base, entries, state, dest: { bucket: "prod" } });
    expect(prod.todo.map((t) => t.id)).toEqual([ID_A, ID_B]);
  });

  it("--force re-uploads, --shuffle randomizes order", () => {
    const state = mkState();
    recordUpload(state, ID_A, { bucket: "prod" }, { via: "s3", outputSha256: `out-${ID_A}` });
    recordUpload(state, ID_B, { bucket: "prod" }, { via: "s3", outputSha256: `out-${ID_B}` });
    expect(planUploads({ ...base, entries, state, dest: { bucket: "prod" } }).todo).toEqual([]);
    const forced = planUploads({ ...base, entries, state, dest: { bucket: "prod" }, force: true });
    expect(forced.todo.map((t) => t.id)).toEqual([ID_A, ID_B]);
    const mixed = planUploads({ ...base, entries, state, dest: { bucket: "prod" }, force: true, shuffle: true, rand: () => 0 });
    expect(mixed.todo.map((t) => t.id)).toEqual([ID_B, ID_A]);
  });

  it("shuffles by default when shuffle is omitted", () => {
    const state = mkState();
    const out = planUploads({ ...base, shuffle: undefined, entries, state, dest: { bucket: "prod" }, rand: () => 0 });
    expect(out.todo.map((t) => t.id)).toEqual([ID_B, ID_A]);
  });

  it("readVerified returns the planned bytes and rejects a file changed since normalize", async () => {
    const file = path.join(tmp, "verify.webp");
    const bytes = Buffer.from("normalized bytes");
    await fs.writeFile(file, bytes);
    const item = { id: ID_A, file, outputSha256: sha256Hex(bytes) };
    expect((await readVerified(item)).equals(bytes)).toBe(true);
    await fs.writeFile(file, "rewritten");
    await expect(readVerified(item)).rejects.toThrow(/changed since it was normalized/);
  });

  it("shuffled is a permutation", () => {
    const xs = Array.from({ length: 50 }, (_, i) => i);
    const out = shuffled(xs);
    expect([...out].sort((a, b) => a - b)).toEqual(xs);
    expect(xs[0]).toBe(0); // input untouched
  });
});

describe("normalizeAll invalidates rejected entries", () => {
  it("drops the previous record and output when a replacement source is rejected", async () => {
    const dir = await fs.mkdtemp(path.join(tmp, "norm-"));
    await fs.mkdir(path.join(dir, "raw"), { recursive: true });
    const src = path.join(dir, "raw/a.png");
    await fs.writeFile(src, await sharp({ create: { width: 1200, height: 1500, channels: 3, background: "#456" } }).png().toBuffer());
    const entries: ManifestEntry[] = [{ file: "raw/a.png", label: "real", source: "x", license: "x" }];
    const state = emptyState();
    expect((await normalizeAll(dir, entries, state, { quality: 82 })).encoded).toBe(1);
    const id = state.normalized["raw/a.png"].public_id;

    // Replace with an undersized image: the stale record must not survive.
    await fs.writeFile(src, await sharp({ create: { width: 300, height: 400, channels: 3, background: "#456" } }).png().toBuffer());
    const s2 = await normalizeAll(dir, entries, state, { quality: 82 });
    expect(s2.rejected).toHaveLength(1);
    expect(state.normalized["raw/a.png"]).toBeUndefined();
    await expect(fs.access(normalizedPath(dir, id))).rejects.toThrow();

    // Missing source likewise; an uploaded output file is kept (immutable on the CDN).
    await fs.writeFile(src, await sharp({ create: { width: 1200, height: 1500, channels: 3, background: "#789" } }).png().toBuffer());
    await normalizeAll(dir, entries, state, { quality: 82 });
    const id2 = state.normalized["raw/a.png"].public_id;
    recordUpload(state, id2, { bucket: "prod" }, { via: "s3", outputSha256: "x" });
    await fs.rm(src);
    const s3 = await normalizeAll(dir, entries, state, { quality: 82 });
    expect(s3.rejected[0].reason).toMatch(/not found/);
    expect(state.normalized["raw/a.png"]).toBeUndefined();
    await expect(fs.access(normalizedPath(dir, id2))).resolves.toBeUndefined();
  });
});

describe("ingest upload checks", () => {
  it("requires uploads only for a real Postgres", () => {
    expect(usesRealPostgres({ DATABASE_URL: "postgres://db.example/x" })).toBe(true);
    expect(usesRealPostgres({ DATABASE_URL: "postgres://x", LOCAL_PGLITE_DIR: ".local/pglite" })).toBe(false);
    expect(usesRealPostgres({ LOCAL_PGLITE_DIR: ".local/pglite" })).toBe(false);
    expect(usesRealPostgres({})).toBe(false);
    // getDb ignores LOCAL_PGLITE_DIR on Vercel.
    expect(usesRealPostgres({ VERCEL: "1", DATABASE_URL: "postgres://x", LOCAL_PGLITE_DIR: "p" })).toBe(true);
  });

  it("matches upload records against R2_BUCKET and the current bytes", () => {
    const state = emptyState();
    expect(hasUploadRecord(state, ID_A, "sha", ingestDestination({ R2_BUCKET: "prod" }))).toBe(false);
    recordUpload(state, ID_A, { bucket: "staging", account: "acc" }, { via: "s3", outputSha256: "sha" });
    expect(hasUploadRecord(state, ID_A, "sha", ingestDestination({ R2_BUCKET: "prod" }))).toBe(false);
    expect(hasUploadRecord(state, ID_A, "sha", ingestDestination({ R2_BUCKET: "staging" }))).toBe(true);
    expect(hasUploadRecord(state, ID_A, "sha", ingestDestination({}))).toBe(true);
    expect(hasUploadRecord(state, ID_A, "changed", ingestDestination({}))).toBe(false);
  });

  it("checks CDN availability with HEAD", async () => {
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(init?.method).toBe("HEAD");
      return new Response(null, { status: String(url).includes(ID_A) ? 200 : 404 });
    }) as unknown as typeof fetch;
    expect(await cdnObjectAvailable("https://img.example/", ID_A, f)).toBe(true);
    expect(await cdnObjectAvailable("https://img.example", ID_B, f)).toBe(false);
    const boom = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await cdnObjectAvailable("https://img.example", ID_A, boom)).toBe(false);
  });

  it("verifies normalized bytes against the recorded digest without throwing", async () => {
    const webp = await sharp({ create: { width: 1024, height: 1280, channels: 3, background: "#456" } }).webp().toBuffer();
    expect(await checkNormalizedBytes(webp, sha256Hex(webp))).toEqual({ ok: true, sha256: sha256Hex(webp) });
    // A different valid WebP swapped in after normalize/upload must not inherit the old record.
    const other = await sharp({ create: { width: 1024, height: 1280, channels: 3, background: "#654" } }).webp().toBuffer();
    const swapped = await checkNormalizedBytes(other, sha256Hex(webp));
    expect(swapped).toMatchObject({ ok: false, reason: expect.stringMatching(/changed since normalize/) });
    // Corrupt or empty files are reported per entry instead of rejecting.
    for (const bad of [Buffer.alloc(0), Buffer.from("not an image")]) {
      const r = await checkNormalizedBytes(bad, sha256Hex(bad));
      expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/unreadable/) });
    }
    const small = await sharp({ create: { width: 64, height: 80, channels: 3, background: "#000" } }).webp().toBuffer();
    expect(await checkNormalizedBytes(small, sha256Hex(small))).toMatchObject({ ok: false, reason: expect.stringMatching(/1024×1280 WebP/) });
  });
});

describe("dev-seed database guard", () => {
  it("accepts only loopback Postgres hosts", () => {
    for (const ok of [
      "postgres://dev:pw@localhost/game",
      "postgresql://dev:pw@127.0.0.1:5432/game",
      "postgres://dev@[::1]:5432/game",
      "postgres://dev@LOCALHOST/game?sslmode=disable",
    ]) {
      expect(isLoopbackDatabaseUrl(ok), ok).toBe(true);
    }
  });

  it("rejects remote hosts even when 'localhost' appears elsewhere in the URL", () => {
    for (const bad of [
      undefined,
      "",
      "not a url",
      "postgres://dev:pw@db.example.test/game?application_name=localhost",
      "postgres://dev:localhost@db.example.test/game",
      "postgres://localhost@db.example.test/game",
      "postgres://dev@db.example.test/localhost",
      "postgres://dev@127.0.0.1.evil.test/game",
      "postgres://dev@localhost.evil.test/game",
      "postgres://dev@localhost,db.example.test/game",
      "http://localhost/game",
      "postgres:///game",
    ]) {
      expect(isLoopbackDatabaseUrl(bad), String(bad)).toBe(false);
    }
  });

  it("rejects host/hostaddr query overrides", () => {
    expect(isLoopbackDatabaseUrl("postgres://dev@localhost/game?host=db.example.test")).toBe(false);
    expect(isLoopbackDatabaseUrl("postgres://dev@localhost/game?hostaddr=203.0.113.5")).toBe(false);
    expect(isLoopbackDatabaseUrl("postgres://dev@localhost/game?HOST=/var/run/postgresql")).toBe(false);
  });
});

describe("provider requests and retry", () => {
  const noSleep = { sleep: async () => {} };

  it("classifies transient failures", () => {
    expect(isTransientError(new ProviderHttpError("x", 503))).toBe(true);
    expect(isTransientError(new ProviderHttpError("x", 429))).toBe(true);
    expect(isTransientError(new ProviderHttpError("x", 422))).toBe(false);
    expect(isTransientError(new TypeError("fetch failed"))).toBe(true);
    expect(isTransientError(Object.assign(new Error("t"), { name: "TimeoutError" }))).toBe(true);
    expect(isTransientError(new Error("safety checker flagged"))).toBe(false);
  });

  it("retries transient errors up to the limit and honours Retry-After", async () => {
    const delays: number[] = [];
    let n = 0;
    const out = await withRetry(
      async () => {
        if (++n < 3) throw new ProviderHttpError("busy", 429, 1234);
        return "ok";
      },
      { sleep: async (ms) => void delays.push(ms) },
    );
    expect(out).toBe("ok");
    expect(delays).toEqual([1234, 1234]);

    let m = 0;
    await expect(
      withRetry(async () => {
        m++;
        throw new ProviderHttpError("bad", 400);
      }, noSleep),
    ).rejects.toThrow("bad");
    expect(m).toBe(1);

    let k = 0;
    await expect(
      withRetry(async () => {
        k++;
        throw new ProviderHttpError("down", 503);
      }, noSleep),
    ).rejects.toThrow("down");
    expect(k).toBe(3);
  });

  it("never shortens a server Retry-After; gives up when it exceeds maxDelayMs", async () => {
    const delays: number[] = [];
    let n = 0;
    const out = await withRetry(
      async () => {
        if (++n < 2) throw new ProviderHttpError("busy", 429, 20_000);
        return "ok";
      },
      { maxDelayMs: 30_000, sleep: async (ms) => void delays.push(ms) },
    );
    expect(out).toBe("ok");
    expect(delays).toEqual([20_000]);

    let m = 0;
    const slept: number[] = [];
    await expect(
      withRetry(
        async () => {
          m++;
          throw new ProviderHttpError("later", 429, 120_000);
        },
        { maxDelayMs: 30_000, sleep: async (ms) => void slept.push(ms) },
      ),
    ).rejects.toThrow("later");
    expect(m).toBe(1);
    expect(slept).toEqual([]);

    // Computed backoff is still capped.
    const capped: number[] = [];
    let k = 0;
    await withRetry(
      async () => {
        if (++k < 2) throw new ProviderHttpError("down", 503);
        return 1;
      },
      { baseDelayMs: 100_000, maxDelayMs: 5, sleep: async (ms) => void capped.push(ms) },
    );
    expect(capped).toEqual([5]);
  });

  it("re-polls an accepted Replicate prediction instead of creating another", async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#000" } }).png().toBuffer();
    let creates = 0;
    let polls = 0;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const u = String(url);
      if (u === "https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions") {
        expect(init?.method).toBe("POST");
        creates++;
        return Response.json({ status: "processing", urls: { get: "https://api.replicate.com/v1/predictions/p1" } });
      }
      if (u === "https://api.replicate.com/v1/predictions/p1") {
        polls++;
        if (polls === 1) return new Response("unavailable", { status: 503 });
        if (polls === 2) return Response.json({ status: "processing", urls: { get: u } });
        return Response.json({ status: "succeeded", output: ["https://replicate.delivery/y.png"] });
      }
      if (u === "https://replicate.delivery/y.png") return new Response(png);
      throw new Error(`unexpected ${u}`);
    });
    try {
      const buf = await generateImage("replicate", "p", { REPLICATE_API_TOKEN: "t" }, noSleep);
      expect(buf.equals(png)).toBe(true);
      expect(creates).toBe(1);
      expect(polls).toBe(3);
    } finally {
      spy.mockRestore();
    }
  });

  it("asks fal for 1024×1280 and retries a 503", async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#000" } }).png().toBuffer();
    const bodies: unknown[] = [];
    let calls = 0;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const u = String(url);
      if (u === "https://fal.run/fal-ai/flux/schnell") {
        bodies.push(JSON.parse(String(init?.body)));
        expect((init?.headers as Record<string, string>).Authorization).toBe("Key k");
        if (calls++ === 0) return new Response("overloaded", { status: 503 });
        return Response.json({ images: [{ url: "https://cdn.fal.example/i.png" }], has_nsfw_concepts: [false] });
      }
      if (u === "https://cdn.fal.example/i.png") return new Response(png);
      throw new Error(`unexpected ${u}`);
    });
    try {
      const buf = await generateImage("fal", "a portrait", { FAL_KEY: "k" }, noSleep);
      expect(buf.equals(png)).toBe(true);
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).toMatchObject({ prompt: "a portrait", image_size: { width: 1024, height: 1280 }, num_images: 1 });
    } finally {
      spy.mockRestore();
    }
  });

  it("asks Replicate for its largest 4:5 output", async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#000" } }).png().toBuffer();
    let body: { input?: Record<string, unknown> } = {};
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const u = String(url);
      if (u === "https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions") {
        body = JSON.parse(String(init?.body));
        return Response.json({ status: "succeeded", output: ["https://replicate.delivery/x.png"] });
      }
      if (u === "https://replicate.delivery/x.png") return new Response(png);
      throw new Error(`unexpected ${u}`);
    });
    try {
      await generateImage("replicate", "p", { REPLICATE_API_TOKEN: "t" }, noSleep);
      expect(body.input).toMatchObject({ prompt: "p", aspect_ratio: "4:5", megapixels: "1", num_outputs: 1 });
    } finally {
      spy.mockRestore();
    }
  });
});
