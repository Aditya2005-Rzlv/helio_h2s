"use client";

// My block: look up one building, see what the plan means for it, save the card as a picture.
// Figures for the building say "your block"; figures the simulation gives for the whole planning
// area say "your area". The lookup uses the building listing the workspace already holds (name,
// address, postal code). No outside address lookup is called.

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Search } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import {
  blockCard, footprintFor, formatBlockLine, postalOf, searchBlocks,
  type BlockBuilding, type BlockCard as BlockCardData, type BlockFootprint, type BlockLine,
} from "@/lib/next/blockCard";

export interface BlockCardProps {
  /** The buildings the workspace holds for this area (DistrictBuilding[] fits). */
  buildings: BlockBuilding[];
  areaName: string;
  /** The run with no plan. */
  baseline: ScenarioResult | null;
  /** The run with the plan. */
  result: ScenarioResult | null;
  modifiers: WorldModifier[];
  year: number;
}

type Tag = BlockLine["basis"];
const TAG_HEX: Record<Tag, string> = { measured: "#5eead4", modelled: "#7dd3fc", assumed: "#fcd34d" };
function BasisTag({ kind }: { kind: Tag }) {
  return <span className="mono inline-flex shrink-0 items-center rounded-[3px] border px-1 py-[1px] text-[8.5px] uppercase tracking-wider" style={{ color: TAG_HEX[kind], borderColor: `${TAG_HEX[kind]}55` }}>{kind}</span>;
}

const BLOCK_ORDER = ["block_nearest_change", "block_solar_in_plan", "block_solar_potential", "block_farm_people", "block_eui"];
const AREA_ORDER = ["area_car_share", "area_walk_cycle_share", "area_heat", "area_transit_share", "area_co2"];
/** The lines that fit on the tile: up to four for the block and three for the area. The rest are listed under it. */
function tileLines(card: BlockCardData): { block: BlockLine[]; area: BlockLine[] } {
  const take = (order: string[], n: number) => order.map((id) => card.lines.find((l) => l.id === id)).filter((l): l is BlockLine => !!l).slice(0, n);
  return { block: take(BLOCK_ORDER, 4), area: take(AREA_ORDER, 3) };
}

// ── Picture ──────────────────────────────────────────────────────────────────────────────────

const PNG_W = 1080, PNG_H = 1350, PAD = 72;
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

function fit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/), out: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width <= maxWidth) cur = next;
    else { if (cur) out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  if (out.length <= maxLines) return out;
  const kept = out.slice(0, maxLines);
  kept[maxLines - 1] = fit(ctx, `${kept[maxLines - 1]} ${out.slice(maxLines).join(" ")}`, maxWidth);
  return kept;
}

/** Draw the card on a 1080 by 1350 canvas (4:5). Mirrors the tile on screen. */
function drawCard(canvas: HTMLCanvasElement, card: BlockCardData, dateText: string) {
  canvas.width = PNG_W;
  canvas.height = PNG_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const inner = PNG_W - PAD * 2;
  ctx.fillStyle = "#0b0e13";
  ctx.fillRect(0, 0, PNG_W, PNG_H);
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 24, PNG_W - 48, PNG_H - 48);
  ctx.textBaseline = "alphabetic";

  ctx.font = `500 24px ${MONO}`;
  ctx.fillStyle = "#5eead4";
  ctx.fillText("HELIOS  ·  MY BLOCK", PAD, 104);
  ctx.textAlign = "right";
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.fillText(dateText, PNG_W - PAD, 104);
  ctx.textAlign = "left";

  ctx.font = `600 58px ${SANS}`;
  ctx.fillStyle = "#ffffff";
  ctx.fillText(fit(ctx, card.title, inner), PAD, 186);
  ctx.font = `400 26px ${SANS}`;
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  if (card.address) ctx.fillText(fit(ctx, card.address, inner), PAD, 230);
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  ctx.fillText(fit(ctx, `${card.areaName}  ·  ${card.year}  ·  ${card.hasPlan ? "with the plan" : "no plan yet"}`, inner), PAD, 270);

  let y = 318;
  const section = (text: string) => {
    ctx.fillStyle = "rgba(255,255,255,0.10)";
    ctx.fillRect(PAD, y - 22, inner, 1);
    ctx.font = `500 22px ${MONO}`;
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.fillText(text.toUpperCase(), PAD, y + 12);
    y += 40;
  };
  const row = (l: BlockLine) => {
    ctx.font = `500 20px ${MONO}`;
    const tag = l.basis.toUpperCase(), tagW = ctx.measureText(tag).width + 20;
    ctx.strokeStyle = `${TAG_HEX[l.basis]}88`;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(PNG_W - PAD - tagW, y + 2, tagW, 30);
    ctx.fillStyle = TAG_HEX[l.basis];
    ctx.fillText(tag, PNG_W - PAD - tagW + 10, y + 24);
    ctx.font = `400 25px ${SANS}`;
    ctx.fillStyle = "rgba(255,255,255,0.65)";
    ctx.fillText(fit(ctx, l.label, inner - tagW - 20), PAD, y + 24);
    ctx.font = `600 50px ${MONO}`;
    ctx.fillStyle = "#ffffff";
    const value = fit(ctx, formatBlockLine(l), inner - 40);
    ctx.fillText(value, PAD, y + 78);
    const vw = ctx.measureText(value).width;
    ctx.font = `400 24px ${SANS}`;
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.fillText(fit(ctx, l.unit, Math.max(60, inner - vw - 16)), PAD + vw + 16, y + 78);
    y += 104;
  };
  const { block, area } = tileLines(card);
  if (block.length) { section("Your block"); block.forEach(row); }
  if (area.length) { section(`Your area: whole of ${card.areaName}`); area.forEach(row); }
  if (!block.length && !area.length) {
    ctx.font = `400 28px ${SANS}`;
    ctx.fillStyle = "rgba(255,255,255,0.6)";
    wrap(ctx, card.missing.join(" "), inner, 6).forEach((t, i) => ctx.fillText(t, PAD, y + 20 + i * 38));
  }

  ctx.font = `400 26px ${SANS}`;
  ctx.fillStyle = "rgba(255,255,255,0.8)";
  const summary = wrap(ctx, card.summary, inner, 3);
  const top = Math.max(y + 16, PNG_H - 92 - summary.length * 36);
  summary.forEach((t, i) => ctx.fillText(t, PAD, top + i * 36));
  ctx.font = `400 19px ${SANS}`;
  ctx.fillStyle = "rgba(255,255,255,0.4)";
  ctx.fillText(fit(ctx, "Area figures are for the whole planning area, not this building. Modelled and assumed figures are estimates.", inner), PAD, PNG_H - 56);
  return true;
}

// ── Component ────────────────────────────────────────────────────────────────────────────────

function TileRow({ l }: { l: BlockLine }) {
  return (
    <div title={l.note}>
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 text-[10.5px] leading-snug text-white/60">{l.label}</span>
        <BasisTag kind={l.basis} />
      </div>
      <div className="mono mt-0.5 text-[19px] leading-tight text-white">{formatBlockLine(l)} <span className="font-sans text-[10.5px] text-white/45">{l.unit}</span></div>
    </div>
  );
}

export default function BlockCard({ buildings, areaName, baseline, result, modifiers, year }: BlockCardProps) {
  const [query, setQuery] = useState("");
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [footprints, setFootprints] = useState<Record<string, BlockFootprint[]>>({});
  const [dateText, setDateText] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const loading = useRef<Set<string>>(new Set());

  useEffect(() => { setDateText(new Date().toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric" })); }, []);
  // A new area or a new search clears the choice made from the list.
  useEffect(() => { setChosenId(null); }, [query, buildings]);

  const matches = useMemo(() => searchBlocks(query, buildings ?? [], 5), [query, buildings]);
  const match = matches.find((m) => m.building.id === chosenId) ?? matches[0] ?? null;
  const building = match?.building ?? null;

  // Roof outlines come from the area's map data, matched by the building's listed position.
  const areaId = building?.area ?? null;
  useEffect(() => {
    if (!areaId || footprints[areaId] || loading.current.has(areaId)) return;
    loading.current.add(areaId);
    fetch(`/api/district/${areaId}/vector`)
      .then((r) => (r.ok ? r.json() : { buildings: [] }))
      .then((d) => setFootprints((f) => ({ ...f, [areaId]: Array.isArray(d?.buildings) ? d.buildings : [] })))
      .catch(() => setFootprints((f) => ({ ...f, [areaId]: [] })))
      .finally(() => loading.current.delete(areaId));
  }, [areaId, footprints]);

  const footprint = useMemo(() => (building && areaId && footprints[areaId] ? footprintFor(building, footprints[areaId]) : null), [building, areaId, footprints]);
  const card = useMemo(() => (building ? blockCard({ building, areaName, baseline, result, modifiers, year, footprint }) : null), [building, areaName, baseline, result, modifiers, year, footprint]);
  const tile = card ? tileLines(card) : null;
  const withPostal = useMemo(() => (buildings ?? []).filter((b) => postalOf(b)).length, [buildings]);
  const withAddress = useMemo(() => (buildings ?? []).filter((b) => b.address).length, [buildings]);

  const save = () => {
    if (!card) return;
    setSaveError(null);
    try {
      const canvas = document.createElement("canvas");
      if (!drawCard(canvas, card, dateText)) throw new Error("no canvas");
      canvas.toBlob((blob) => {
        if (!blob) { setSaveError("The picture could not be made in this browser."); return; }
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `my-block-${card.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "card"}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, "image/png");
    } catch {
      setSaveError("The picture could not be made in this browser.");
    }
  };

  const typed = query.trim().length > 0;
  return (
    <div className="space-y-3 text-[12px] text-white/80">
      <div>
        <Label>My block</Label>
        <div className="mt-0.5 text-[11px] leading-snug text-white/50">Find a building and see what the plan means for it and for the area around it.</div>
      </div>

      <div>
        <label className="flex items-center gap-2 rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 focus-within:border-white/25">
          <Search size={13} className="shrink-0 text-white/40" aria-hidden />
          <input
            type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" spellCheck={false}
            placeholder="Postal code, block number and street, or building name"
            aria-label="Find a building by postal code, block number and street, or building name"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 placeholder:text-white/35"
          />
        </label>
        <div className="mt-1 text-[10.5px] leading-snug text-white/45">
          Searches the {(buildings ?? []).length.toLocaleString("en-SG")} buildings held for {areaName} from BCA&apos;s energy listing. {withPostal.toLocaleString("en-SG")} have a postal code and {withAddress.toLocaleString("en-SG")} a street address; the rest are found by name, which is often the number and street. These are mostly offices, shops, schools and the like: most HDB housing blocks are not in the listing. No outside address lookup is used.
        </div>
        {typed && matches.length === 0 && <div className="mt-1.5 rounded-[4px] border border-line bg-black/30 p-2 text-[11px] text-white/65">No building in the list matches. Try the 6-digit postal code, or the number and street as written on the building.</div>}
        {matches.length > 1 && (
          <div className="mt-1.5 flex flex-wrap gap-1" role="group" aria-label="Matching buildings">
            {matches.map((m) => (
              <button key={m.building.id} type="button" className="v2-btn" data-active={m.building.id === building?.id} aria-pressed={m.building.id === building?.id} onClick={() => setChosenId(m.building.id)} title={m.building.address ?? m.building.name}>{m.building.name}</button>
            ))}
          </div>
        )}
      </div>

      {card && tile && match && (
        <>
          <div className="mx-auto flex w-full max-w-[340px] flex-col rounded-[6px] border border-white/10 bg-[#0b0e13] p-4" style={{ aspectRatio: "4 / 5" }}>
            <div className="mono flex items-center justify-between text-[9px] uppercase tracking-wider"><span className="text-signal-300">HELIOS · My block</span><span className="text-white/45">{dateText}</span></div>
            <div className="mt-1.5 truncate text-[19px] font-semibold leading-tight text-white" title={card.title}>{card.title}</div>
            {card.address && <div className="truncate text-[10.5px] text-white/50" title={card.address}>{card.address}</div>}
            <div className="text-[10.5px] text-white/70">{card.areaName} · {card.year} · {card.hasPlan ? "with the plan" : "no plan yet"}</div>

            <div className="mt-2 flex min-h-0 flex-1 flex-col justify-between gap-1.5 overflow-hidden">
              {tile.block.length > 0 && (
                <div className="space-y-1.5 border-t border-white/10 pt-1.5">
                  <div className="mono text-[8.5px] uppercase tracking-wider text-white/45">Your block</div>
                  {tile.block.map((l) => <TileRow key={l.id} l={l} />)}
                </div>
              )}
              {tile.area.length > 0 && (
                <div className="space-y-1.5 border-t border-white/10 pt-1.5">
                  <div className="mono text-[8.5px] uppercase tracking-wider text-white/45">Your area: whole of {card.areaName}</div>
                  {tile.area.map((l) => <TileRow key={l.id} l={l} />)}
                </div>
              )}
              {tile.block.length + tile.area.length === 0 && <div className="text-[11px] leading-snug text-white/60">{card.missing.join(" ")}</div>}
              <div className="text-[10.5px] leading-snug text-white/75">{card.summary}</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="v2-btn-primary" onClick={save}><Download size={12} aria-hidden /> Save as image</button>
            <span className="text-[10.5px] text-white/45">Found by {match.matchedOn}. Saves a 1080 by 1350 picture to your device.</span>
          </div>
          {saveError && <div className="text-[11px] text-red-300" role="alert">{saveError}</div>}

          <div>
            <Label>Where each figure comes from</Label>
            <ul className="mt-1 space-y-1 text-[10.5px] leading-snug text-white/60">
              {card.lines.map((l) => (
                <li key={l.id} className="flex items-start gap-1.5">
                  <BasisTag kind={l.basis} />
                  <span className="min-w-0"><span className="text-white/45">{l.scopeLabel}:</span> <span className="text-white/80">{l.label}:</span> <span className="mono text-white/85">{formatBlockLine(l)} {l.unit}</span>. {l.note}</span>
                </li>
              ))}
              {card.missing.map((t, i) => <li key={i} className="text-white/45">{t}</li>)}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
