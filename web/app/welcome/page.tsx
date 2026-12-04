"use client";

// Title page: what HELIOS is, in one screen, shown after sign-in. "Begin" switches every tool on,
// starts the guide and flies the globe into Singapore.

import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { rememberAllFlags } from "@/lib/next/flags";
import { DEFAULT_BRAND, readBrand, type Brand } from "@/lib/next/brand";
import { flightHref, WALK_KEY } from "@/lib/next/walkthrough";

const PILLARS: { title: string; line: string }[] = [
  { title: "A city that moves", line: "Real trips, real buildings and simulated residents, year by year to 2036." },
  { title: "Change it, then test it", line: "Place a change by hand, by typing or by voice. It is costed, stress-tested and checked against the rules." },
  { title: "Carry the decision through", line: "Residents vote, suppliers are checked, the brief is written and payment follows proof on site." },
];

const PLACES = ["Singapore: a district, street by street", "Thailand: one roof at a time", "India: the harvest in 753 districts", "Vietnam: charging a city of motorbikes"];

export default function Welcome() {
  const [brand, setBrand] = useState<Brand>(DEFAULT_BRAND);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => setBrand(readBrand(window.localStorage)), []);
  const accent = `#${brand.accent}`;

  const begin = () => {
    try {
      window.sessionStorage.setItem(WALK_KEY, JSON.stringify({ on: true, index: 0 }));
      // The guide visits every tool, so all of them are switched on for this browser.
      rememberAllFlags(window.localStorage);
    } catch {
      // the workspace still opens; the guide needs storage to follow
    }
    setLeaving(true);
    window.location.assign(flightHref("", "SG", "/sg"));
  };

  return (
    <main className="relative min-h-screen overflow-hidden bg-[#07080c] text-white">
      <div aria-hidden className="pointer-events-none absolute -right-40 -top-40 h-[70vmin] w-[70vmin] rounded-full opacity-25 blur-3xl" style={{ background: "radial-gradient(circle, #FFD24A, transparent 65%)" }} />
      <div className="relative mx-auto flex min-h-screen max-w-6xl flex-col justify-center px-8 py-12">
        <div className="flex items-center gap-3 text-[13px] text-white/60">
          {brand.logo && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={brand.logo} alt="" className="h-7 w-7" />
          )}
          {brand.id !== DEFAULT_BRAND.id && <span>Signed in as <b className="text-white">{brand.name}</b></span>}
        </div>
        <p className="mt-10 text-[12px] uppercase tracking-[0.45em] text-amber-300">The world engine</p>
        <h1 className="mt-3 font-display text-[clamp(64px,11vw,150px)] font-semibold leading-[0.95] tracking-tight">HELIOS</h1>
        <p className="mt-6 max-w-2xl text-[clamp(18px,2vw,24px)] leading-snug text-white/80">
          Change a street, a roof or a harvest, and see what happens to people, carbon and money <span className="text-white">before you spend.</span>
        </p>

        <div className="mt-12 grid gap-4 md:grid-cols-3">
          {PILLARS.map((p, i) => (
            <div key={p.title} className="rounded-2xl border border-white/12 bg-white/[0.03] p-5">
              <p className="font-mono text-[12px]" style={{ color: accent }}>0{i + 1}</p>
              <h2 className="mt-2 text-[19px] font-semibold">{p.title}</h2>
              <p className="mt-2 text-[14.5px] leading-relaxed text-white/65">{p.line}</p>
            </div>
          ))}
        </div>

        <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-[13.5px] text-white/55">
          {PLACES.map((p) => (
            <li key={p} className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: accent }} />
              {p}
            </li>
          ))}
        </ul>

        <div className="mt-12 flex flex-wrap items-center gap-4">
          <button type="button" onClick={begin} disabled={leaving} className="flex items-center gap-2 rounded-xl px-7 py-3.5 text-[16px] font-semibold text-black transition hover:brightness-110 disabled:opacity-60" style={{ background: accent }}>
            Begin in Singapore <ArrowRight size={17} />
          </button>
          <a href="/" className="text-[14px] text-white/55 underline underline-offset-4 hover:text-white/85">
            Explore on your own
          </a>
        </div>
      </div>
    </main>
  );
}
