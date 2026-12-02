// The page a phone opens after scanning the AR Scan QR code: the plan as a 3D block model,
// with a button to place it on a table in AR.

import type { Metadata, Viewport } from "next";
import { loadSnapshotMeta, type ArMeta } from "@/lib/next/ar/store";
import ArViewer from "./ArViewer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "HELIOS — plan in AR",
  description: "A table-sized 3D block model of a planning proposal. For discussion; not photoreal or survey-accurate.",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#06080b" };

export default async function ArPage({ params }: { params: { id: string } }) {
  let meta: ArMeta | null = null;
  let failed = false;
  try {
    meta = await loadSnapshotMeta(params.id);
  } catch {
    failed = true;
  }

  if (!meta)
    return (
      <main className="v2 min-h-full flex items-center justify-center p-6">
        <div className="v2-panel max-w-sm p-5 text-center">
          <div className="v2-label">HELIOS · AR Scan</div>
          <h1 className="mt-2 text-[17px] font-semibold text-white">{failed ? "This model could not be loaded" : "This AR model is no longer available"}</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-white/60">
            {failed
              ? "Something went wrong on our side while reading it. Please try again in a moment."
              : "The link is wrong, or the model has expired. AR models are kept for 7 days. Ask the planner to press AR Scan again and scan the new code."}
          </p>
        </div>
      </main>
    );

  return <ArViewer meta={meta} />;
}
