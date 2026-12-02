// The page a checker opens from a paid site-check link: the job, the pay, and the in-app camera.

import type { Metadata, Viewport } from "next";
import CheckCapture from "./CheckCapture";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "HELIOS — site check", description: "Photograph a planned change on site and get paid when the photo passes.", robots: { index: false, follow: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#06080b" };

export default function CheckPage({ params }: { params: { id: string } }) {
  return (
    <main className="v2 min-h-full p-4">
      <div className="mx-auto max-w-md">
        <CheckCapture id={params.id} />
      </div>
    </main>
  );
}
