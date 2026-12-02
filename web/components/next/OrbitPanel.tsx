"use client";

// Verified from orbit: a wipe between two satellite images of one real built site, with the
// detected change outlined. Images, dates, area and facts all come from the site file written by
// scripts/fetch-next-orbit.ts; nothing is fetched from an outside service when this panel opens.

import { useId, useState } from "react";
import { ExternalLink, ScanSearch } from "lucide-react";
import { DEFAULT_ORBIT_SITE, ORBIT_LIMITS, changedAreaHa, imageAreaHa, orbitSite, siteProblems, summaryLine } from "@/lib/next/orbit";

export interface OrbitPanelProps {
  siteId?: string;
}

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-300";
const one = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
const day = (iso: string) => iso.slice(0, 10);

export default function OrbitPanel({ siteId = DEFAULT_ORBIT_SITE }: OrbitPanelProps) {
  const site = orbitSite(siteId);
  const problems = siteProblems(site);
  const [wipe, setWipe] = useState(50);
  const [outline, setOutline] = useState(false);
  const sliderId = useId();

  if (!site || problems.length) {
    return (
      <section className="space-y-1.5 text-[12px] leading-snug text-white/70" aria-label="Verified from orbit">
        <h3 className="text-[13px] font-semibold text-white">Verified from orbit</h3>
        <p>No satellite comparison is available for this site yet.</p>
        {problems.map((p) => <p key={p} className="text-white/50">{p}</p>)}
      </section>
    );
  }

  const { before, after, image, change, facts } = site;
  const viewWidthM = Math.round((image.widthPx * image.pixelSizeM) / 10) * 10;

  return (
    <section className="space-y-3 text-[12px] leading-snug text-white/80" aria-label="Verified from orbit">
      <div>
        <h3 className="text-[13px] font-semibold text-white">Verified from orbit</h3>
        <p className="mt-0.5 text-white/60">{site.name}. {site.place}.</p>
      </div>

      <div>
        <div
          className="relative w-full overflow-hidden rounded-[4px] border border-line bg-black focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-signal-300"
          style={{ aspectRatio: `${image.widthPx} / ${image.heightPx}` }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={after.file} alt={`Satellite view from ${after.year}: ${site.name}`} className="absolute inset-0 h-full w-full" draggable={false} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={before.file}
            alt={`Satellite view from ${before.year}, before the site was built`}
            className="absolute inset-0 h-full w-full"
            style={{ clipPath: `inset(0 ${100 - wipe}% 0 0)` }}
            draggable={false}
          />
          {outline && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={change.maskFile} alt="" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" style={{ imageRendering: "pixelated" }} draggable={false} />
          )}
          <div className="pointer-events-none absolute bottom-0 top-0 -translate-x-1/2 bg-white" style={{ left: `${wipe}%`, width: 2, boxShadow: "0 0 0 1px rgba(0,0,0,0.5)" }} aria-hidden="true">
            <span className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-black/60" />
          </div>
          <span className="mono pointer-events-none absolute left-1.5 top-1.5 rounded-[3px] bg-black/65 px-1.5 py-[1px] text-[10.5px] text-white" aria-hidden="true">{before.year}</span>
          <span className="mono pointer-events-none absolute right-1.5 top-1.5 rounded-[3px] bg-black/65 px-1.5 py-[1px] text-[10.5px] text-white" aria-hidden="true">{after.year}</span>
          <input
            id={sliderId}
            type="range"
            min={0}
            max={100}
            step={1}
            value={wipe}
            onChange={(e) => setWipe(Number(e.target.value))}
            aria-label={`Wipe between the ${before.year} and ${after.year} images`}
            aria-valuetext={`${wipe}% of the view shows ${before.year}, the rest shows ${after.year}`}
            className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
            style={{ touchAction: "pan-y" }}
          />
        </div>
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={sliderId} className="text-[11px] text-white/55">Drag across the image, or use the arrow keys, to wipe between {before.year} and {after.year}.</label>
          <button type="button" className={`v2-btn ${FOCUS}`} aria-pressed={outline} data-active={outline} onClick={() => setOutline((v) => !v)}>
            <ScanSearch size={12} aria-hidden="true" />
            {outline ? "Hide detected change" : "Outline detected change"}
          </button>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
        <div>
          <dt className="v2-label">Before</dt>
          <dd className="mono text-[13px] text-white">{before.year}</dd>
        </div>
        <div>
          <dt className="v2-label">After</dt>
          <dd className="mono text-[13px] text-white">{after.year}</dd>
        </div>
        <div className="col-span-2">
          <dt className="v2-label">Changed area in this view</dt>
          <dd>
            <span className="mono text-[13px] text-white">{one(changedAreaHa(site))} ha</span>
            <span className="text-white/55"> of {one(imageAreaHa(site))} ha</span>
            <span className="mono ml-1.5 rounded-[3px] border border-line px-1 py-[1px] text-[9.5px] uppercase tracking-wider text-white/60">{change.basis}</span>
          </dd>
        </div>
      </dl>
      <p className="text-white/70">{summaryLine(site)}</p>
      <p className="text-[11px] text-white/55">{site.dateNote} The view is about {viewWidthM.toLocaleString("en-SG")} m wide. {change.scope}</p>
      <details className="text-[11px] text-white/55">
        <summary className={`cursor-pointer text-white/70 ${FOCUS}`}>How the change was detected</summary>
        <p className="mt-1">{change.method}</p>
      </details>

      <div>
        <div className="v2-label mb-1.5">What was built here</div>
        <ul className="space-y-0.5 text-white/75">
          {facts.statements.map((s) => <li key={s}>{s}</li>)}
        </ul>
        <p className="mt-1 text-[11px] text-white/55">
          {facts.basis} Source:{" "}
          <a href={facts.sourceUrl} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-1 text-signal-300 underline ${FOCUS}`}>
            {facts.sourceTitle}
            <ExternalLink size={10} aria-hidden="true" />
          </a>
          , {facts.sourceLicence}, read on {facts.accessedAt}.
        </p>
      </div>

      <div>
        <div className="v2-label mb-1.5">Limits</div>
        <ul className="space-y-0.5 text-[11.5px] text-white/65">
          {ORBIT_LIMITS.map((l) => <li key={l}>{l}</li>)}
        </ul>
      </div>

      <p className="border-t border-line pt-2 text-[10.5px] text-white/50">
        Imagery: {site.attribution} Source:{" "}
        <a href={site.source.url} target="_blank" rel="noreferrer" className={`text-signal-300 underline ${FOCUS}`}>{site.source.name}</a>. Licence:{" "}
        <a href={site.licence.url} target="_blank" rel="noreferrer" className={`text-signal-300 underline ${FOCUS}`}>{site.licence.name}</a>
        {" "}(<a href={site.licence.termsUrl} target="_blank" rel="noreferrer" className={`text-signal-300 underline ${FOCUS}`}>terms</a>). {site.licence.note} Fetched on {day(site.fetchedAt)}.
      </p>
    </section>
  );
}
