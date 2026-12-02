// The page a phone opens from a "Plan versus reality" link: the plan's changes drawn over the
// live camera view at the site, with a plain list that works without camera, compass or location.

import type { Metadata, Viewport } from "next";
import type { PlanRealityShare } from "@/lib/next/planReality";
import { loadShare } from "@/lib/next/planRealityStore";
import PlanRealityView from "@/components/next/PlanRealityView";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "HELIOS — plan versus reality",
  description: "See where a plan's changes are meant to go, from where you are standing. Markers show direction, not exact outlines.",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#06080b" };

export default async function RealityPage({ params }: { params: { id: string } }) {
  let share: PlanRealityShare | null = null;
  let failed = false;
  try {
    share = await loadShare(params.id);
  } catch {
    failed = true;
  }

  if (!share)
    return (
      <main className="v2 min-h-full flex items-center justify-center p-6">
        <div className="v2-panel max-w-sm p-5 text-center">
          <div className="v2-label">HELIOS · plan versus reality</div>
          <h1 className="mt-2 text-[17px] font-semibold text-white">{failed ? "This plan could not be loaded" : "This link is no longer available"}</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-white/60">
            {failed
              ? "Something went wrong on our side while reading it. Please try again in a moment."
              : "The link is wrong, or it has expired. Links are kept for 7 days. Ask the planner to make a new one and scan the new code."}
          </p>
        </div>
      </main>
    );

  return <PlanRealityView share={share} />;
}
