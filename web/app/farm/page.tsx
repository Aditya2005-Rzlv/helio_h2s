// A standalone page for architects: how much of its residents' vegetables could a new building
// grow, on the roof, on a podium deck or on indoor floors, and at what cost.

import type { Metadata, Viewport } from "next";
import FarmSimulator from "@/components/food/FarmSimulator";

export const metadata: Metadata = {
  title: "HELIOS — building farm simulator",
  description: "A screening estimate of how much food a building could grow on its roof, podium or indoor floors, next to solar on the same roof. Assumed ranges, not a design.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#06080b" };

export default function FarmPage() {
  return (
    <main className="v2 min-h-full px-4 py-6 sm:px-6 sm:py-8">
      <div className="mx-auto w-full max-w-6xl space-y-4">
        <header className="max-w-3xl">
          <div className="v2-label">HELIOS · Food</div>
          <h1 className="mt-2 text-[22px] font-semibold leading-tight text-white">Could this building grow its own vegetables?</h1>
          <p className="mt-2 text-[13.5px] leading-relaxed text-white/65">
            Enter the size of a planned building and who will live in it. The simulator works out how much of the residents' vegetables it could grow on the roof, on a podium deck and on indoor floors, what that would cost to build and run, how much water and electricity it would use, and whether it helps or hurts on carbon. It also shows the same roof used for solar panels instead, or split between the two.
          </p>
          <p className="mt-2 text-[12.5px] leading-relaxed text-white/45">
            These are screening figures to start a conversation. Every yield, cost and load is an assumed range listed at the bottom of the page: replace them with figures from a grower, a supplier and a structural engineer before any decision.
          </p>
        </header>
        <FarmSimulator mode="development" />
      </div>
    </main>
  );
}
