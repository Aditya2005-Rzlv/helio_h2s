// The page a resident opens from a shared plan's QR code: each change, and a vote on it.

import type { Metadata, Viewport } from "next";
import ConsultVote from "./ConsultVote";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "HELIOS: your neighbourhood plan", description: "See the changes planned for your neighbourhood and vote on each one.", robots: { index: false, follow: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#06080b" };

export default function ConsultPage({ params }: { params: { id: string } }) {
  return (
    <main className="v2 min-h-full p-4">
      <div className="mx-auto max-w-md">
        <ConsultVote id={params.id} />
      </div>
    </main>
  );
}
