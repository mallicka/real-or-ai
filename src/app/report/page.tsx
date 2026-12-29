import type { Metadata } from "next";
import { Suspense } from "react";
import { ReportForm } from "./ReportForm";

export const metadata: Metadata = {
  title: "Report an image",
  description: "Ask us to remove or review a Real or AI portrait.",
  robots: { index: false },
};

export default function ReportPage() {
  return (
    <div className="page">
      <div className="page-head">
        <h1 className="display-lg">Report an image</h1>
        <p>
          See yourself, own a photo, or think something is wrong or inappropriate? Tell us and we&apos;ll review it.
          Removed images count as correct for everyone who played them.
        </p>
      </div>
      <Suspense fallback={<p className="muted">Loading form…</p>}>
        <ReportForm />
      </Suspense>
    </div>
  );
}
