import { readFile } from "node:fs/promises";
import path from "node:path";
import { env, isProduction, isVercel } from "@/server/env";

/**
 * DEV ONLY: serves synthetic placeholder images created by `pnpm dev:seed` from
 * LOCAL_DEV_IMAGES_DIR (default .local/dev-images/img). Disabled on Vercel and in
 * production unless LOCAL_PGLITE_DIR is set (local smoke test of a production build).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  if (isVercel() || (isProduction() && !env("LOCAL_PGLITE_DIR"))) return new Response("Not found", { status: 404 });
  const { file } = await ctx.params;
  if (!/^[0-9A-Za-z]{22}\.webp$/.test(file)) return new Response("Not found", { status: 404 });
  const dir = env("LOCAL_DEV_IMAGES_DIR") ?? path.join(/* turbopackIgnore: true */ process.cwd(), ".local", "dev-images", "img");
  try {
    const buf = await readFile(/* turbopackIgnore: true */ path.join(dir, file));
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": "image/webp", "Cache-Control": "public, max-age=31536000, immutable" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
