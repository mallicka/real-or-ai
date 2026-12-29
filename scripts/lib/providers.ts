import { CliError } from "./cli";

export type Provider = "fal" | "replicate";

export const PROVIDER_SOURCE: Record<Provider, string> = {
  fal: "flux-schnell-fal",
  replicate: "flux-schnell-replicate",
};

export const GENERATOR_MODEL = "FLUX.1 [schnell]";
export const GENERATOR_LICENSE = "Apache-2.0 (FLUX.1 [schnell] output)";

const FAL_URL = "https://fal.run/fal-ai/flux/schnell";
const REPLICATE_URL = "https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions";
const REQUEST_TIMEOUT_MS = 120_000;

/**
 * Requested output sizes, per provider API:
 * - fal `fal-ai/flux/schnell` takes an explicit `image_size: { width, height }`, so we ask for
 *   exactly the normalize target (1024×1280, both multiples of 16).
 * - Replicate `black-forest-labs/flux-schnell` only takes `aspect_ratio` (enum, no "custom")
 *   and `megapixels` ("1" | "0.25"). The largest 4:5 output is ~1 MP (896×1120), which
 *   normalize must upscale. Prefer fal for the production pool.
 */
export const FAL_IMAGE_SIZE = { width: 1024, height: 1280 } as const;
export const REPLICATE_SIZE_INPUT = { aspect_ratio: "4:5", megapixels: "1" } as const;
/** Outputs smaller than this get upscaled by normalize; generate warns about them. */
export const MIN_GENERATED = { width: 1024, height: 1280 } as const;

/** An HTTP failure; `transient` ones (408/425/429/5xx) are retried. */
export class ProviderHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }
  get transient(): boolean {
    return this.status === 408 || this.status === 425 || this.status === 429 || this.status >= 500;
  }
}

/** Network failures and timeouts (fetch throws TypeError / TimeoutError / AbortError). */
export function isTransientError(err: unknown): boolean {
  if (err instanceof ProviderHttpError) return err.transient;
  if (!(err instanceof Error)) return false;
  return err instanceof TypeError || err.name === "TimeoutError" || err.name === "AbortError";
}

function retryAfterMs(res: Response): number | undefined {
  const h = res.headers.get("retry-after");
  if (!h) return undefined;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(h);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

async function httpError(prefix: string, res: Response): Promise<ProviderHttpError> {
  return new ProviderHttpError(`${prefix}: ${await failText(res)}`, res.status, retryAfterMs(res));
}

export type RetryOptions = {
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
};

/**
 * Retries `fn` on transient failures with exponential backoff. `maxDelayMs` caps only the
 * computed backoff: a server Retry-After is honoured in full, and if it exceeds `maxDelayMs`
 * we give up (rethrow) rather than retry before the server said to.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const base = opts.baseDelayMs ?? 2000;
  const max = opts.maxDelayMs ?? 30_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts || !isTransientError(err)) throw err;
      const hinted = err instanceof ProviderHttpError ? err.retryAfterMs : undefined;
      if (hinted !== undefined && hinted > max) throw err;
      const delay = hinted ?? Math.min(max, base * 2 ** (attempt - 1) * (0.75 + Math.random() * 0.5));
      opts.onRetry?.(err, attempt, delay);
      await sleep(delay);
    }
  }
}

type Env = Record<string, string | undefined>;
const val = (env: Env, k: string) => (env[k] ? env[k] : undefined);

/** Explicit --provider wins (its key must be set); otherwise picks by which key exists. */
export function pickProvider(requested: string | undefined, env: Env = process.env): Provider {
  if (requested !== undefined && requested !== "fal" && requested !== "replicate") {
    throw new CliError(`--provider must be "fal" or "replicate" (got "${requested}")`);
  }
  if (requested === "fal" && !val(env, "FAL_KEY")) throw new CliError("--provider fal needs FAL_KEY to be set");
  if (requested === "replicate" && !val(env, "REPLICATE_API_TOKEN")) {
    throw new CliError("--provider replicate needs REPLICATE_API_TOKEN to be set");
  }
  if (requested) return requested;
  if (val(env, "FAL_KEY")) return "fal";
  if (val(env, "REPLICATE_API_TOKEN")) return "replicate";
  throw new CliError("no image provider key found: set FAL_KEY (fal.ai) or REPLICATE_API_TOKEN (Replicate)");
}

async function failText(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  return `${res.status} ${res.statusText}${body ? `: ${body.slice(0, 300)}` : ""}`;
}

/** Returns a URL (or data: URI) of the generated image. */
async function generateFal(prompt: string, key: string): Promise<string> {
  const res = await fetch(FAL_URL, {
    method: "POST",
    headers: { Authorization: `Key ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      image_size: FAL_IMAGE_SIZE,
      num_images: 1,
      enable_safety_checker: true,
      output_format: "png",
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw await httpError("fal request failed", res);
  const json = (await res.json()) as { images?: { url?: string }[]; has_nsfw_concepts?: boolean[] };
  if (json.has_nsfw_concepts?.[0]) throw new Error("fal safety checker flagged the image; skipped");
  const url = json.images?.[0]?.url;
  if (!url) throw new Error("fal response contained no image");
  return url;
}

type ReplicatePrediction = {
  status?: string;
  output?: string | string[] | null;
  error?: string | null;
  urls?: { get?: string };
};

/**
 * Creation and polling are retried separately: once Replicate has accepted a prediction, a
 * transient poll failure re-polls that prediction's `urls.get` instead of creating another one.
 */
async function generateReplicate(prompt: string, token: string, retry: RetryOptions): Promise<string> {
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  let pred = await withRetry(async () => {
    const res = await fetch(REPLICATE_URL, {
      method: "POST",
      headers: { ...headers, Prefer: "wait" },
      body: JSON.stringify({ input: { prompt, ...REPLICATE_SIZE_INPUT, output_format: "png", num_outputs: 1 } }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw await httpError("Replicate request failed", res);
    return (await res.json()) as ReplicatePrediction;
  }, retry);
  const deadline = Date.now() + REQUEST_TIMEOUT_MS;
  // `Prefer: wait` usually returns a finished prediction; poll if it didn't.
  while (pred.status !== "succeeded" && pred.status !== "failed" && pred.status !== "canceled") {
    if (!pred.urls?.get || Date.now() > deadline) throw new Error("Replicate prediction did not finish in time");
    const getUrl = pred.urls.get;
    await (retry.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(1500);
    pred = await withRetry(async () => {
      const poll = await fetch(getUrl, { headers, signal: AbortSignal.timeout(30_000) });
      if (!poll.ok) throw await httpError("Replicate poll failed", poll);
      return (await poll.json()) as ReplicatePrediction;
    }, retry);
  }
  if (pred.status !== "succeeded") throw new Error(`Replicate prediction ${pred.status}: ${pred.error ?? "unknown error"}`);
  const url = Array.isArray(pred.output) ? pred.output[0] : pred.output;
  if (!url) throw new Error("Replicate response contained no image");
  return url;
}

export async function generateImage(
  provider: Provider,
  prompt: string,
  env: Env = process.env,
  retry: RetryOptions = {},
): Promise<Buffer> {
  // Replicate retries internally (see generateReplicate); wrapping it again would re-create predictions.
  const url =
    provider === "fal"
      ? await withRetry(() => generateFal(prompt, val(env, "FAL_KEY")!), retry)
      : await generateReplicate(prompt, val(env, "REPLICATE_API_TOKEN")!, retry);
  return withRetry(() => download(url), retry);
}

export async function download(url: string): Promise<Buffer> {
  if (url.startsWith("data:")) {
    const comma = url.indexOf(",");
    return Buffer.from(url.slice(comma + 1), url.slice(0, comma).endsWith(";base64") ? "base64" : "utf8");
  }
  if (!url.startsWith("https://")) throw new Error("refusing to download a non-https image URL");
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw await httpError("image download failed", res);
  return Buffer.from(await res.arrayBuffer());
}
