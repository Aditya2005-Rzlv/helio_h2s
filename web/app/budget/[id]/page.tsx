// The page a resident opens from a budget game's QR code: one budget, split across the options.

import type { Metadata, Viewport } from "next";
import BudgetPlay from "./BudgetPlay";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "HELIOS: split the budget", description: "Decide how your neighbourhood's budget should be spent, then see how the room split it.", robots: { index: false, follow: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#06080b" };

export default function BudgetPage({ params }: { params: { id: string } }) {
  return (
    <main className="v2 min-h-full p-4">
      <div className="mx-auto max-w-md">
        <BudgetPlay id={params.id} />
      </div>
    </main>
  );
}
