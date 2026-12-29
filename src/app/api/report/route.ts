import { error, handleError, json, readJson, tooMany } from "@/server/http";
import { getIdentity, requestMeta } from "@/server/identity";
import { rateLimit } from "@/server/ratelimit";
import { createReport, reportSchema } from "@/server/report";

export async function POST(req: Request) {
  try {
    const meta = await requestMeta();
    const rl = await rateLimit("reportIp", meta.ipHash ?? meta.ip);
    if (!rl.ok) return tooMany(rl.retryAfterSec);
    const parsed = reportSchema.safeParse(await readJson(req));
    if (!parsed.success) return error("invalid_report", 422, "Check the image id, reason and email.");
    const ident = await getIdentity();
    const r = await createReport(parsed.data, ident);
    if (!r) return error("unknown_image", 404, "We couldn't find that image.");
    return json({ ok: true, id: r.id });
  } catch (err) {
    return handleError(err, "report");
  }
}
