"use client";

import { Printer } from "lucide-react";

/** Opens the browser's print dialog for the tabletop sheet. */
export default function TabletopPrintButton({ label }: { label: string }) {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="inline-flex h-9 items-center gap-2 rounded-[4px] bg-black px-3 text-[13px] font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
    >
      <Printer size={15} aria-hidden /> {label}
    </button>
  );
}
