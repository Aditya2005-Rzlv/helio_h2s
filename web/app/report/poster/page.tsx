// A printable poster with a QR code that opens the resident report form.
// ?place=<name> sets the heading; ?kind=flood|heat preselects what is reported.

import QRCode from "qrcode";
import { headers } from "next/headers";

export const dynamic = "force-dynamic";

export default async function Poster({ searchParams }: { searchParams: { place?: string; kind?: string } }) {
  const place = (searchParams.place ?? "").replace(/[^\p{L}\p{N} ,.'-]/gu, "").slice(0, 60);
  const kind = searchParams.kind === "heat" ? "heat" : "flood";
  const h = headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const url = `${proto}://${host}/report?kind=${kind}`;
  const svg = await QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 1, width: 360 });
  return (
    <main className="min-h-screen bg-white px-6 py-10 text-black">
      <div className="mx-auto max-w-lg text-center">
        <h1 className="text-[34px] font-bold leading-tight">{kind === "flood" ? "See flooding?" : "Too hot here?"} Tell the city.</h1>
        {place && <p className="mt-1 text-[20px]">{place}</p>}
        <div className="mx-auto mt-6 w-[360px] max-w-full" role="img" aria-label={`QR code that opens ${url}`} dangerouslySetInnerHTML={{ __html: svg }} />
        <p className="mt-4 text-[18px]">Point your phone camera at the square. No app and no sign-up.</p>
        <p className="mt-2 break-all text-[14px] text-black/60">{url}</p>
        <p className="mt-6 text-[14px] text-black/60">For an emergency, call the emergency number first. No name or phone number is collected.</p>
      </div>
    </main>
  );
}
