"use server";

import { refresh } from "next/cache";
import {
  adminEnsureScheduled,
  adminUnschedule,
  resolveReport,
  retireImage,
} from "@/server/admin";
import { getAdmin } from "@/server/identity";

async function actor(): Promise<string | null> {
  const admin = await getAdmin();
  return admin ? (admin.email ?? admin.id) : null;
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};

export async function resolveReportAction(form: FormData) {
  const who = await actor();
  if (!who) return;
  const id = str(form, "id");
  const action = str(form, "action") === "retire" ? "retire" : "keep";
  if (id) await resolveReport(id, action, who);
  refresh();
}

export async function retireImageAction(form: FormData) {
  const who = await actor();
  if (!who) return;
  const imageId = str(form, "imageId");
  if (imageId) await retireImage(imageId, who);
  refresh();
}

export async function ensureScheduledAction() {
  const who = await actor();
  if (!who) return;
  await adminEnsureScheduled(14, who);
  refresh();
}

export async function unscheduleAction(form: FormData) {
  const who = await actor();
  if (!who) return;
  const date = str(form, "date");
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) await adminUnschedule(date, who);
  refresh();
}
