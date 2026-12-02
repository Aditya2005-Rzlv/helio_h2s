// The printable sheet for Tabletop city: a plain map of one planning area with four registration
// marks in its corners, a legend of token colours and a scale bar. People lay it on a table, put
// coloured tokens on it, and the camera panel (components/next/TabletopPanel.tsx) reads them.
//
// The map is drawn in greys from data the repo already holds (the same layers the feasibility
// screen reads), as one SVG with no map tiles, so it prints on one page with nothing fetched.
// Grey matters: the camera finds marks and tokens by colour, so the map itself carries none.

import type { Metadata } from "next";
import TabletopPrintButton from "@/components/next/TabletopPrintButton";
import { KIND_META } from "@/lib/next/kinds";
import type { LngLat } from "@/lib/next/geo";
import { loadTabletopSheet, type TabletopSheet } from "@/lib/next/tabletopSheet";
import {
  GRID_COLS, GRID_ROWS, MARK_COLOUR, NOMINAL_TOKEN_MM, PAPERS, SHEET_VIEWS, TOKEN_COLOURS,
  isPaperId, isSheetView, lngLatToSheet, type PaperId, type SheetSpec, type SheetView,
} from "@/lib/next/tabletop";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "HELIOS — tabletop map sheet",
  description: "A printable map with corner marks. Place coloured tokens on it and a camera reads them as proposed changes.",
  robots: { index: false, follow: false },
};

const INK = { line: "#1a1a1a", road: "#6f6f6f", minor: "#a8a8a8", building: "#d2d2d2", nature: "#ececec", grid: "#dcdcdc", text: "#222", faint: "#666" };
/** Road stroke widths on paper, in millimetres at A3 (scaled down for A4). */
const ROAD_MM: Record<string, number> = { motorway: 1.3, trunk: 1.1, primary: 0.9, secondary: 0.65, tertiary: 0.45, residential: 0.25, unclassified: 0.25 };
const SCALE_STEPS_M = [50, 100, 200, 250, 500, 1000, 2000, 5000];

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Path data for lines or rings that touch the map rectangle; shapes smaller than `minMm` across are left out. */
function pathData(sheet: SheetSpec, lines: LngLat[][], close: boolean, minMm = 0): string {
  const { x, y, w, h } = sheet.map;
  const parts: string[] = [];
  for (const line of lines) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, d = "", last = "";
    for (const p of line) {
      const q = lngLatToSheet(sheet, p);
      if (q[0] < x0) x0 = q[0];
      if (q[0] > x1) x1 = q[0];
      if (q[1] < y0) y0 = q[1];
      if (q[1] > y1) y1 = q[1];
      const s = `${r1(q[0])} ${r1(q[1])}`;
      if (s === last) continue;
      d += `${d ? "L" : "M"}${s}`;
      last = s;
    }
    if (x1 < x || x0 > x + w || y1 < y || y0 > y + h) continue;
    if (Math.max(x1 - x0, y1 - y0) < minMm) continue;
    if (d.includes("L")) parts.push(close ? `${d}Z` : d);
  }
  return parts.join("");
}

interface TextLabel { x: number; y: number; text: string }

/** Keep labels that are on the map and at least `gapMm` from every label already kept. */
function spread(sheet: SheetSpec, places: { name?: string; pos: LngLat }[], gapMm: number, taken: TextLabel[], limit: number): TextLabel[] {
  const out: TextLabel[] = [];
  const pad = 6;
  for (const p of places) {
    if (!p.name || out.length >= limit) continue;
    const [x, y] = lngLatToSheet(sheet, p.pos);
    if (x < sheet.map.x + pad || x > sheet.map.x + sheet.map.w - pad * 4 || y < sheet.map.y + pad || y > sheet.map.y + sheet.map.h - pad) continue;
    if ([...taken, ...out].some((o) => Math.abs(o.x - x) < gapMm * 2 && Math.abs(o.y - y) < gapMm)) continue;
    out.push({ x, y, text: p.name.length > 26 ? `${p.name.slice(0, 25)}…` : p.name });
  }
  return out;
}

function Sheet({ data }: { data: TabletopSheet }) {
  const { sheet, input } = data;
  const u = sheet.markMm / 16; // every size below is in A3 millimetres, scaled for the paper
  const { map, strip } = sheet;
  const half = sheet.markMm / 2;
  const roads = (classes: string[]) => pathData(sheet, input.roads.filter((r) => classes.includes(r.cls)).map((r) => r.path), false);
  const stations = spread(sheet, input.stations, 7 * u, [], 40);
  const named = spread(sheet, input.namedBuildings ?? [], 9 * u, stations, sheet.view === "centre" ? 28 : 18);
  const barM = [...SCALE_STEPS_M].reverse().find((m) => m / sheet.metresPerMm <= strip.w * 0.2) ?? SCALE_STEPS_M[0];
  const barMm = barM / sheet.metresPerMm;
  const tokenM = Math.round((NOMINAL_TOKEN_MM * sheet.metresPerMm) / 10) * 10;
  const halo = { stroke: "#fff", strokeWidth: 0.9 * u, paintOrder: "stroke" as const, strokeLinejoin: "round" as const };
  const legendX = strip.x + strip.w * 0.36, scaleX = strip.x + strip.w * 0.76;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${sheet.widthMm} ${sheet.heightMm}`}
      role="img"
      aria-label={`Map sheet of ${data.areaName} with four ${MARK_COLOUR.colour.toLowerCase()} corner marks, a legend of token colours and a scale bar.`}
      fontFamily="Helvetica, Arial, sans-serif"
    >
      <rect width={sheet.widthMm} height={sheet.heightMm} fill="#fff" />
      <defs>
        <clipPath id="tt-map"><rect x={map.x} y={map.y} width={map.w} height={map.h} /></clipPath>
      </defs>

      <g clipPath="url(#tt-map)">
        <path d={pathData(sheet, input.nature.map((z) => z.ring), true)} fill={INK.nature} />
        <path d={pathData(sheet, input.buildings.map((b) => b.ring), true, 0.5)} fill={INK.building} />
        <path d={roads(["residential", "unclassified"])} fill="none" stroke={INK.minor} strokeWidth={ROAD_MM.residential * u} />
        {["tertiary", "secondary", "primary", "trunk", "motorway"].map((c) => (
          <path key={c} d={roads([c])} fill="none" stroke={INK.road} strokeWidth={ROAD_MM[c] * u} strokeLinecap="round" strokeLinejoin="round" />
        ))}
        <path d={pathData(sheet, input.rail.map((l) => l.path), false)} fill="none" stroke={INK.line} strokeWidth={0.5 * u} strokeDasharray={`${2 * u} ${1 * u}`} />
        {input.boundary && <path d={pathData(sheet, input.boundary, true)} fill="none" stroke={INK.line} strokeWidth={0.35 * u} strokeDasharray={`${3 * u} ${1.5 * u} ${0.6 * u} ${1.5 * u}`} />}

        {/* Reference grid: the panel names a token's square (for example C4) next to its position. */}
        {Array.from({ length: GRID_COLS - 1 }, (_, i) => <line key={`c${i}`} x1={map.x + ((i + 1) * map.w) / GRID_COLS} x2={map.x + ((i + 1) * map.w) / GRID_COLS} y1={map.y} y2={map.y + map.h} stroke={INK.grid} strokeWidth={0.2 * u} />)}
        {Array.from({ length: GRID_ROWS - 1 }, (_, i) => <line key={`r${i}`} y1={map.y + ((i + 1) * map.h) / GRID_ROWS} y2={map.y + ((i + 1) * map.h) / GRID_ROWS} x1={map.x} x2={map.x + map.w} stroke={INK.grid} strokeWidth={0.2 * u} />)}
        {Array.from({ length: GRID_COLS }, (_, i) => <text key={`cl${i}`} x={map.x + ((i + 0.5) * map.w) / GRID_COLS} y={map.y + 4 * u} fontSize={2.8 * u} textAnchor="middle" fill={INK.faint} {...halo}>{String.fromCharCode(65 + i)}</text>)}
        {Array.from({ length: GRID_ROWS }, (_, i) => <text key={`rl${i}`} x={map.x + 2 * u} y={map.y + ((i + 0.5) * map.h) / GRID_ROWS + 1 * u} fontSize={2.8 * u} fill={INK.faint} {...halo}>{i + 1}</text>)}

        {named.map((l, i) => <text key={`n${i}`} x={l.x} y={l.y} fontSize={2.1 * u} fill={INK.faint} {...halo}>{l.text}</text>)}
        {stations.map((l, i) => (
          <g key={`s${i}`}>
            <circle cx={l.x} cy={l.y} r={1.5 * u} fill="#fff" stroke={INK.line} strokeWidth={0.5 * u} />
            <text x={l.x + 2.4 * u} y={l.y + 1 * u} fontSize={2.9 * u} fontWeight={700} fill={INK.text} {...halo}>{l.text}</text>
          </g>
        ))}
      </g>
      <rect x={map.x} y={map.y} width={map.w} height={map.h} fill="none" stroke={INK.line} strokeWidth={0.35 * u} />

      {/* Registration marks: solid squares in a colour no token uses. */}
      {sheet.marks.map((m, i) => <rect key={i} x={m[0] - half} y={m[1] - half} width={sheet.markMm} height={sheet.markMm} fill={MARK_COLOUR.print} />)}

      {/* Title */}
      <text x={strip.x} y={strip.y + 7 * u} fontSize={6 * u} fontWeight={700} fill={INK.text}>{data.areaName}</text>
      <text x={strip.x} y={strip.y + 12.5 * u} fontSize={2.9 * u} fill={INK.text}>HELIOS tabletop map · {SHEET_VIEWS[sheet.view]} · {PAPERS[sheet.paper].label} · north is up</text>
      <text x={strip.x} y={strip.y + 18 * u} fontSize={2.5 * u} fill={INK.faint}>Keep all four {MARK_COLOUR.colour.toLowerCase()} corner squares uncovered and in the camera&apos;s view,</text>
      <text x={strip.x} y={strip.y + 21.5 * u} fontSize={2.5 * u} fill={INK.faint}>with this title along the lower edge of the picture.</text>
      <text x={strip.x} y={strip.y + 27 * u} fontSize={2.1 * u} fill={INK.faint}>Roads, buildings and rail: OpenStreetMap contributors. Planning area: URA Master Plan 2019.</text>
      <text x={strip.x} y={strip.y + 30 * u} fontSize={2.1 * u} fill={INK.faint}>Dashed line: rail. Dash-dot line: planning area boundary. Circles: stations.</text>

      {/* Legend: colour name and meaning in words, so it does not rest on colour alone. */}
      <text x={legendX} y={strip.y + 4 * u} fontSize={2.9 * u} fontWeight={700} fill={INK.text}>One token = one proposed change</text>
      {TOKEN_COLOURS.map((t, i) => {
        const x = legendX + (i % 2) * strip.w * 0.19, y = strip.y + 8 * u + Math.floor(i / 2) * 11 * u;
        return (
          <g key={t.kind}>
            <rect x={x} y={y} width={8 * u} height={8 * u} fill={t.print} stroke={INK.line} strokeWidth={0.2 * u} />
            <text x={x + 10 * u} y={y + 3.4 * u} fontSize={2.9 * u} fontWeight={700} fill={INK.text}>{t.colour}</text>
            <text x={x + 10 * u} y={y + 7.2 * u} fontSize={2.7 * u} fill={INK.text}>{KIND_META[t.kind].label}</text>
          </g>
        );
      })}
      <text x={legendX} y={strip.y + 33 * u} fontSize={2.1 * u} fill={INK.faint}>Tokens on this strip are not read; only tokens on the map are.</text>

      {/* Scale bar and north arrow */}
      <g transform={`translate(${scaleX} ${strip.y + 6 * u})`}>
        <rect x={0} y={0} width={barMm} height={1.6 * u} fill={INK.line} />
        <rect x={barMm / 2} y={0.3 * u} width={barMm / 2 - 0.3 * u} height={1 * u} fill="#fff" />
        <text x={0} y={5.5 * u} fontSize={2.7 * u} fill={INK.text}>0</text>
        <text x={barMm} y={5.5 * u} fontSize={2.7 * u} textAnchor="end" fill={INK.text}>{barM >= 1000 ? `${barM / 1000} km` : `${barM} m`}</text>
        <text x={0} y={11 * u} fontSize={2.5 * u} fill={INK.faint}>A {NOMINAL_TOKEN_MM} mm token covers</text>
        <text x={0} y={14.5 * u} fontSize={2.5 * u} fill={INK.faint}>about {tokenM} m on the ground.</text>
        <text x={0} y={18 * u} fontSize={2.5 * u} fill={INK.faint}>Positions are approximate.</text>
      </g>
      <g transform={`translate(${strip.x + strip.w - 6 * u} ${strip.y + 4 * u})`}>
        <path d={`M0 ${-3 * u}L${2.4 * u} ${5 * u}L0 ${3.4 * u}L${-2.4 * u} ${5 * u}Z`} fill={INK.line} />
        <text x={0} y={9.5 * u} fontSize={3 * u} fontWeight={700} textAnchor="middle" fill={INK.text}>N</text>
      </g>
    </svg>
  );
}

export default async function TabletopPrintPage({ params, searchParams }: { params: { area: string }; searchParams: { paper?: string; view?: string } }) {
  const paper: PaperId = isPaperId(searchParams.paper) ? searchParams.paper : "a3";
  const view: SheetView = isSheetView(searchParams.view) ? searchParams.view : "district";
  let data: TabletopSheet | null = null;
  try {
    data = await loadTabletopSheet(params.area, paper, view);
  } catch {
    data = null;
  }

  if (!data)
    return (
      <main className="min-h-full bg-white p-8 text-black">
        <h1 className="text-[20px] font-semibold">No tabletop sheet for this area</h1>
        <p className="mt-2 max-w-xl text-[14px] leading-relaxed">
          A sheet can be drawn only for a Singapore planning area whose roads and building outlines are held, for example{" "}
          <a className="underline" href="/tabletop/print/jurong_east">Jurong East</a>. Check the area in the address.
        </p>
      </main>
    );

  const P = PAPERS[paper];
  const tokenM = Math.round((NOMINAL_TOKEN_MM * data.sheet.metresPerMm) / 10) * 10;
  const option = (href: string, label: string, on: boolean) => (
    <a key={href} href={href} aria-current={on ? "true" : undefined} className={`rounded-[4px] border px-2.5 py-1 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black ${on ? "border-black bg-black text-white" : "border-neutral-400 text-black hover:bg-neutral-100"}`}>
      {label}
    </a>
  );

  return (
    <main className="tt-page min-h-full bg-neutral-200 text-black">
      <style>{`
        @page { size: ${P.label} landscape; margin: 0; }
        .tt-sheet svg { display: block; width: 100%; height: auto; }
        @media print {
          html, body { height: auto !important; background: #fff !important; }
          .tt-screen { display: none !important; }
          .tt-page { background: #fff !important; min-height: 0 !important; }
          .tt-sheet { margin: 0 !important; padding: 0 !important; max-width: none !important; box-shadow: none !important; width: ${P.widthMm}mm; height: ${P.heightMm}mm; overflow: hidden; break-inside: avoid; }
          .tt-sheet svg { width: ${P.widthMm}mm; height: ${P.heightMm}mm; }
        }
      `}</style>

      <div className="tt-screen mx-auto max-w-[1100px] space-y-3 px-4 pt-5">
        <h1 className="text-[20px] font-semibold">Tabletop map sheet: {data.areaName}</h1>
        <p className="max-w-3xl text-[14px] leading-relaxed">
          Print this page in landscape on {P.label} paper, in colour. Either &ldquo;actual size&rdquo; or &ldquo;fit to page&rdquo; works: the camera reads the sheet by its four corner marks, not by its size.
          Lay it flat, place coloured tokens about {NOMINAL_TOKEN_MM} mm across on the map, and open Tabletop in the HELIOS workspace for {data.areaName} with the same paper and view chosen there.
        </p>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex items-center gap-1.5" role="group" aria-label="Paper size">
            <span className="text-[13px]">Paper</span>
            {(Object.keys(PAPERS) as PaperId[]).map((p) => option(`?paper=${p}&view=${view}`, PAPERS[p].label, p === paper))}
          </div>
          <div className="flex items-center gap-1.5" role="group" aria-label="Map view">
            <span className="text-[13px]">View</span>
            {(Object.keys(SHEET_VIEWS) as SheetView[]).map((v) => option(`?paper=${paper}&view=${v}`, SHEET_VIEWS[v], v === view))}
          </div>
          <TabletopPrintButton label={`Print (${P.label}, landscape)`} />
        </div>
        <ul className="max-w-3xl list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-neutral-700">
          <li>At this view a {NOMINAL_TOKEN_MM} mm token covers about {tokenM} m on the ground, so a token marks a neighbourhood or a block, not an exact spot.</li>
          <li>The map is drawn in grey on purpose. The camera tells marks and tokens apart by colour, so avoid tokens in the corner marks&apos; {MARK_COLOUR.colour.toLowerCase()}.</li>
          <li>
            {data.extentFrom === "district" ? "The whole-district view covers the extent the simulation covers, which is not the same as the planning area boundary (the dash-dot line)." : "This area has no simulated district on file, so the sheet covers the planning area."}
            {" "}The map shows roads, building outlines, rail, stations and nature areas; it has no water layer and no street names.
          </li>
        </ul>
      </div>

      <div className="tt-sheet mx-auto my-5 max-w-[1100px] bg-white shadow-lg">
        <Sheet data={data} />
      </div>
    </main>
  );
}
