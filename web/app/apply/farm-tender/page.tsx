// A practice copy of an urban farm rooftop tender form. It belongs to no agency and sends nothing.
// The Application agent panel opens it and types a simulated farm's figures into it.

import type { Metadata, Viewport } from "next";
import FarmTenderPracticeForm from "@/components/next/FarmTenderPracticeForm";
import { TENDER_STATUS_NOTE } from "@/lib/next/apply/farmTender";

export const metadata: Metadata = {
  title: "HELIOS: practice tender form for a rooftop farm",
  description: "A practice copy of a rooftop urban farm tender form. Nothing on this page is sent to any agency.",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#06080b" };

export default function FarmTenderPracticePage() {
  return (
    <main className="v2 min-h-full">
      <div role="note" className="sticky top-0 z-10 border-b border-amber-200/40 bg-[#1d1708] px-4 py-2.5 text-center text-[13px] font-medium text-amber-100">
        Practice copy of a tender form. Nothing here is sent to any agency.
      </div>
      <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-5 sm:px-6 sm:py-7">
        <header>
          <div className="v2-label">HELIOS · Practice form</div>
          <h1 className="mt-2 text-[20px] font-semibold leading-tight text-white">Rooftop urban farm tender proposal</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-white/65">
            This page is made by HELIOS for practice. It is not an agency's form and it is not an official site. Each field says whether the item is named in the public tender announcements or is only typical for a farm proposal.
          </p>
          <p className="mt-2 text-[12.5px] leading-relaxed text-white/50">{TENDER_STATUS_NOTE}</p>
        </header>
        <FarmTenderPracticeForm />
      </div>
    </main>
  );
}
