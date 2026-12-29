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
      image_size: { width: 1024, height: 1280 },
      num_images: 1,
      enable_safety_checker: true,
      output_format: "png",
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`fal request failed: ${await failText(res)}`);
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

async function generateReplicate(prompt: string, token: string): Promise<string> {
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const res = await fetch(REPLICATE_URL, {
    method: "POST",
    headers: { ...headers, Prefer: "wait" },
    body: JSON.stringify({ input: { prompt, aspect_ratio: "4:5", output_format: "png", num_outputs: 1 } }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Replicate request failed: ${await failText(res)}`);
  let pred = (await res.json()) as ReplicatePrediction;
  const deadline = Date.now() + REQUEST_TIMEOUT_MS;
  // `Prefer: wait` usually returns a finished prediction; poll if it didn't.
  while (pred.status !== "succeeded" && pred.status !== "failed" && pred.status !== "canceled") {
    if (!pred.urls?.get || Date.now() > deadline) throw new Error("Replicate prediction did not finish in time");
    await new Promise((r) => setTimeout(r, 1500));
    const poll = await fetch(pred.urls.get, { headers, signal: AbortSignal.timeout(30_000) });
    if (!poll.ok) throw new Error(`Replicate poll failed: ${await failText(poll)}`);
    pred = (await poll.json()) as ReplicatePrediction;
  }
  if (pred.status !== "succeeded") throw new Error(`Replicate prediction ${pred.status}: ${pred.error ?? "unknown error"}`);
  const url = Array.isArray(pred.output) ? pred.output[0] : pred.output;
  if (!url) throw new Error("Replicate response contained no image");
  return url;
}

export async function generateImage(provider: Provider, prompt: string, env: Env = process.env): Promise<Buffer> {
  const url =
    provider === "fal"
      ? await generateFal(prompt, val(env, "FAL_KEY")!)
      : await generateReplicate(prompt, val(env, "REPLICATE_API_TOKEN")!);
  return download(url);
}

export async function download(url: string): Promise<Buffer> {
  if (url.startsWith("data:")) {
    const comma = url.indexOf(",");
    return Buffer.from(url.slice(comma + 1), url.slice(0, comma).endsWith(";base64") ? "base64" : "utf8");
  }
  if (!url.startsWith("https://")) throw new Error("refusing to download a non-https image URL");
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`image download failed: ${res.status} ${res.statusText}`);
  return Buffer.from(await res.arrayBuffer());
}
