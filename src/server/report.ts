import { and, eq, lte } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type DB } from "./db";
import { utcDate } from "./game/rules";
import type { Identity } from "./game/play";

const { images, imageReports, puzzleItems, dailyPuzzles } = schema;

export const REPORT_REASONS = ["self", "copyright", "offensive", "wrong_label", "other"] as const;

export const reportSchema = z
  .object({
    public_id: z.union([z.string().regex(/^[0-9A-Za-z]{22}$/), z.literal("")]).optional().nullable(),
    reason: z.enum(REPORT_REASONS),
    details: z.string().trim().max(1000).optional().nullable(),
    contact_email: z.union([z.email().max(200), z.literal("")]).optional().nullable(),
  })
  // Without an image id we need a description (and an email so we can follow up).
  .refine((r) => r.public_id || ((r.details ?? "").length >= 10 && r.contact_email), {
    message: "Give the image id, or describe the image and leave an email.",
  });
export type ReportInput = z.infer<typeof reportSchema>;

/** Files a report against an image that has already appeared (never a future image). */
export async function createReport(input: ReportInput, ident: Identity, dbArg?: DB): Promise<{ id: string } | null> {
  const db = dbArg ?? (await getDb());
  if (!input.public_id) {
    const [row] = await db
      .insert(imageReports)
      .values({
        imageId: null,
        reason: input.reason,
        details: input.details || null,
        contactEmail: input.contact_email || null,
        reporterUserId: ident.userId,
        reporterAnonId: ident.anonId,
      })
      .returning({ id: imageReports.id });
    return row;
  }
  const [img] = await db
    .select({ id: images.id })
    .from(images)
    .innerJoin(puzzleItems, eq(puzzleItems.imageId, images.id))
    .innerJoin(dailyPuzzles, eq(dailyPuzzles.id, puzzleItems.puzzleId))
    .where(and(eq(images.publicId, input.public_id), lte(dailyPuzzles.puzzleDate, utcDate())))
    .limit(1);
  if (!img) return null;
  const [row] = await db
    .insert(imageReports)
    .values({
      imageId: img.id,
      reason: input.reason,
      details: input.details || null,
      contactEmail: input.contact_email || null,
      reporterUserId: ident.userId,
      reporterAnonId: ident.anonId,
    })
    .returning({ id: imageReports.id });
  return row;
}
