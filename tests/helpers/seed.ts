import { schema, type DB } from "@/server/db";
import { newPublicId, sha256Hex } from "@/server/crypto";

/** Inserts approved images: `real` real and `ai` AI. */
export async function seedImages(db: DB, real = 10, ai = 10) {
  const rows = [
    ...Array.from({ length: real }, () => ({ label: "real" as const })),
    ...Array.from({ length: ai }, () => ({ label: "ai" as const })),
  ].map((r, i) => {
    const publicId = newPublicId();
    return {
      publicId,
      label: r.label,
      source: r.label === "real" ? "unsplash" : "flux-schnell-fal",
      sourceUrl: r.label === "real" ? `https://unsplash.com/photos/secret-${i}` : null,
      license: r.label === "real" ? "Unsplash License" : "Apache-2.0 (FLUX.1 schnell output)",
      authorName: r.label === "real" ? `Photographer ${i}` : null,
      generatorModel: r.label === "ai" ? "FLUX.1 [schnell]" : null,
      prompt: r.label === "ai" ? "candid portrait, kitchen, window light" : null,
      width: 1024,
      height: 1280,
      sha256: sha256Hex(publicId),
      status: "approved" as const,
    };
  });
  return db.insert(schema.images).values(rows).returning();
}
