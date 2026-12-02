"use client";

// HELIOS Food: the forecast against Google TimesFM and against "no change", in a few sentences,
// read from GET /api/benchmarks/food. The full table is on the evidence page.

import { useEffect, useState } from "react";
import Link from "next/link";
import { BENCHMARK_URL, EVIDENCE_LINK, benchmarkNote, type BenchmarkNote as Note } from "@/lib/food/benchmarkNote";

type Load = { state: "loading" } | { state: "failed" } | { state: "ready"; note: Note };

export default function BenchmarkNote() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  useEffect(() => {
    let live = true;
    fetch(BENCHMARK_URL)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("failed"))))
      .then((j) => {
        if (!live) return;
        const note = benchmarkNote(j);
        setLoad(note ? { state: "ready", note } : { state: "failed" });
      })
      .catch(() => live && setLoad({ state: "failed" }));
    return () => {
      live = false;
    };
  }, []);

  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3" aria-labelledby="benchmark-note-title">
      <h2 id="benchmark-note-title" className="text-[12.5px] font-semibold">
        Against Google&apos;s forecaster and against &quot;no change&quot;
        {load.state === "ready" && <span className="ml-1 inline-block rounded-[3px] border border-emerald-400/40 px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide text-emerald-300">measured</span>}
      </h2>
      <div aria-live="polite" aria-busy={load.state === "loading"}>
        {load.state === "loading" && <p className="mt-1 text-[12px] text-white/55">Loading the comparison…</p>}
        {load.state === "failed" && <p className="mt-1 text-[12px] leading-relaxed text-amber-100/90">The comparison could not be loaded, so no figures are shown here. The evidence page has the full table.</p>}
        {load.state === "ready" && (
          <>
            <p className="mt-1 text-[12px] leading-relaxed text-white/80">{load.note.sentences.join(" ")}</p>
            <p className="mt-1 text-[10.5px] leading-snug text-white/45">The miss is the average distance between forecast and real harvest, in percentage points. Smaller is better. {load.note.sourceText}</p>
          </>
        )}
      </div>
      <p className="mt-1 text-[11.5px]"><Link href={EVIDENCE_LINK} className="underline decoration-white/40 hover:text-white">See every year and every method on the evidence page</Link></p>
    </section>
  );
}
