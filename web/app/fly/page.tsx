"use client";

// Tour hand-off between countries: the Google 3D globe settles on the city just toured, pulls up
// to orbit and dives into the next one, then opens that city's page (whose tour starts there).
// /fly?from=SG&to=TH&next=/bangkok

import { useEffect, useRef, useState } from "react";
import { Globe2 } from "lucide-react";
import MissionControlGlobe from "@/components/MissionControlGlobe";
import { CITIES } from "@/lib/cities";

const HOLD_MS = 1200; // let the arrival beacon land before the page changes
const FAILSAFE_MS = 15000; // never strand a viewer if the 3D globe can't load

export default function FlyBetweenCities() {
  const [params, setParams] = useState<{ from: number; to: number; next: string } | null>(null);
  const [index, setIndex] = useState(0);
  const leg = useRef<"settle" | "fly" | "done">("settle");

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const find = (code: string | null) => CITIES.findIndex((c) => c.code === code);
    const to = Math.max(0, find(q.get("to")));
    const from = find(q.get("from"));
    // Only same-origin paths, never an absolute URL.
    const raw = q.get("next") ?? CITIES[to].route;
    const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : CITIES[to].route;
    setParams({ from: from >= 0 ? from : to, to, next });
    setIndex(from >= 0 ? from : to);
    if (from < 0) leg.current = "fly";
  }, []);

  const go = () => {
    if (leg.current === "done" || !params) return;
    leg.current = "done";
    window.location.replace(params.next);
  };

  useEffect(() => {
    if (!params) return;
    const t = setTimeout(go, FAILSAFE_MS);
    return () => clearTimeout(t);
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const onArrive = () => {
    if (!params) return;
    if (leg.current === "settle") {
      leg.current = "fly";
      setIndex(params.to);
      return;
    }
    if (leg.current === "fly") setTimeout(go, HOLD_MS);
  };

  const dest = params ? CITIES[params.to] : null;

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-bg grain">
      {params && <MissionControlGlobe cities={CITIES} activeIndex={index} onArrive={onArrive} />}
      {dest && (
        <div className="absolute top-8 left-1/2 -translate-x-1/2 z-20 glass rounded-full px-5 py-2.5 flex items-center gap-2.5">
          <Globe2 size={16} className="text-solar-400" />
          <span className="text-sm text-white/85">
            Flying to <span className="text-white font-medium">{dest.flag} {dest.label}</span>
          </span>
        </div>
      )}
    </div>
  );
}
