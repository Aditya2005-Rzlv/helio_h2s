"use client";

// Farm simulator: what a roof (or a whole new building) could grow, and what it costs in money,
// water, electricity and carbon, next to solar panels on the same roof.
//
// Every number shown is computed by lib/food/farm.ts. Nothing here is measured: figures are
// tagged "modelled" (computed from assumptions) or "assumed" (an input chosen by us), and the
// Assumptions list at the bottom shows every parameter with its value and range.
//
// Layout uses auto-fitting grids rather than viewport breakpoints, so it works both in a narrow
// side panel (360 px) and across a full page.

import { useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Building2, CheckCircle2, Droplets, HardHat, Leaf, Sprout, Sun, XCircle, Zap } from "lucide-react";
import {
  CROP_MIXES, CROP_MIX_IDS, FARM_DEFAULTS, FARM_PARAMS, FARM_SYSTEMS, FARM_SYSTEM_IDS,
  compareRoofUses, estimateResidents, explainFarm, farmAssumptions, fmt, fmtUsd, simulateDevelopment, simulateFarm,
  type AssumptionRow, type Climate, type CropMixId, type DevelopmentResult, type FarmResult, type FarmSystemId, type RoofComparison, type StructuralCheck,
} from "@/lib/food/farm";

export type FarmSimulatorMode = "building" | "development";

export interface FarmSimulatorProps {
  /** Which tab is open first. Default: "building" when a building is given, otherwise "development". */
  mode?: FarmSimulatorMode;
  /** A clicked building: prefills the roof area and the floor count used to guess residents. */
  building?: { footprintM2: number; height: number; name?: string };
  /** Hide the tab switch and show only `mode`. */
  lockMode?: boolean;
  className?: string;
}

/** Storey height used only to turn a clicked building's height into floors (same as Ask a building for non-HDB blocks). */
const STOREY_M = 3.6;

const INPUT = "w-full min-w-0 rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/25";
const num = (s: string): number => {
  const v = parseFloat(s);
  return Number.isFinite(v) && v > 0 ? v : 0;
};
const pct = (x: number) => `${fmt(x * 100, x > 0 && x < 0.1 ? 1 : 0)}%`;
const tonnes = (kg: number) => `${kg < 0 ? "-" : ""}${fmt(Math.abs(kg) / 1000, Math.abs(kg) < 10_000 ? 2 : 1)} t`;
const years = (y: number | null) => (y == null ? "never" : y > 99 ? "99+ yr" : `${fmt(y, y < 10 ? 1 : 0)} yr`);

function Tag({ kind }: { kind: "modelled" | "assumed" | "published" | "mirrored" }) {
  const tone = kind === "modelled" ? "text-sky-300 border-sky-400/30" : kind === "assumed" ? "text-warn-300 border-warn-400/30" : "text-white/55 border-white/20";
  return <span className={`mono inline-flex shrink-0 items-center rounded-[3px] border px-1 py-[1px] text-[8.5px] uppercase tracking-wider ${tone}`}>{kind === "mirrored" ? "same as solar tool" : kind}</span>;
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="v2-label block">{label}</span>
      <span className="mt-1 block">{children}</span>
      {hint && <span className="mt-0.5 block text-[10.5px] leading-snug text-white/40">{hint}</span>}
    </label>
  );
}

function Figure({ icon, label, value, sub, tone = "default", tag = "modelled" }: { icon?: ReactNode; label: string; value: ReactNode; sub?: ReactNode; tone?: "default" | "good" | "warn" | "bad"; tag?: "modelled" | "assumed" }) {
  const color = tone === "good" ? "text-signal-300" : tone === "warn" ? "text-warn-300" : tone === "bad" ? "text-risk-300" : "text-white";
  return (
    <div className="min-w-0 rounded-[4px] border border-line bg-white/[0.02] p-2">
      <div className="flex items-center justify-between gap-1.5">
        <span className="v2-label flex min-w-0 items-center gap-1 truncate">{icon}{label}</span>
        <Tag kind={tag} />
      </div>
      <div className={`mono mt-1 break-words text-[16px] leading-tight ${color}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[10.5px] leading-snug text-white/45">{sub}</div>}
    </div>
  );
}

const STRUCT_TONE: Record<StructuralCheck["status"], { cls: string; Icon: typeof CheckCircle2 }> = {
  ok: { cls: "text-signal-300 border-signal-400/30 bg-signal-400/[0.06]", Icon: CheckCircle2 },
  "check with an engineer": { cls: "text-warn-300 border-warn-400/30 bg-warn-400/[0.06]", Icon: AlertTriangle },
  "too heavy": { cls: "text-risk-300 border-risk-400/30 bg-risk-400/[0.06]", Icon: XCircle },
};

function Structure({ s, title = "Can the roof carry it?" }: { s: StructuralCheck; title?: string }) {
  const { cls, Icon } = STRUCT_TONE[s.status];
  return (
    <div className={`rounded-[4px] border p-2.5 ${cls}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Icon size={14} aria-hidden className="shrink-0" />
        <span className="text-[12px] font-medium">{title} On paper: {s.status}</span>
        <Tag kind="assumed" />
      </div>
      <div className="mt-1 text-[11px] leading-snug text-white/70">{s.note}</div>
    </div>
  );
}

/** The same roof three ways. A plain table: it stays readable at 360 px. */
function Comparison({ c }: { c: RoofComparison }) {
  const rows: { label: string; unit?: string; cell: (o: RoofComparison["options"][number]) => ReactNode }[] = [
    { label: "Vegetables", unit: "kg / yr", cell: (o) => fmt(o.kgPerYear.typical) },
    { label: "People covered", cell: (o) => fmt(o.peopleFed.typical) },
    { label: "Solar made", unit: "kWh / yr", cell: (o) => fmt(o.solarKWhPerYear) },
    { label: "Farm uses", unit: "kWh / yr", cell: (o) => fmt(o.farmKWhPerYear) },
    { label: "Build cost", cell: (o) => fmtUsd(o.capexUsd) },
    { label: "Yearly net", cell: (o) => <span className={o.netUsdPerYear < 0 ? "text-risk-300" : ""}>{fmtUsd(o.netUsdPerYear)}</span> },
    { label: "Pays back", cell: (o) => years(o.paybackYears) },
    { label: "Net CO₂", unit: "avoided / yr", cell: (o) => <span className={o.co2NetSavedKgPerYear < 0 ? "text-risk-300" : "text-signal-300"}>{tonnes(o.co2NetSavedKgPerYear)}</span> },
    { label: "Roof load", cell: (o) => (o.growingAreaM2 > 0 ? <span className={o.structure === "ok" ? "text-signal-300" : o.structure === "too heavy" ? "text-risk-300" : "text-warn-300"}>{o.structure === "check with an engineer" ? "check" : o.structure}</span> : "none") },
  ];
  const pctSolar = Math.round(c.splitSolarShare * 100);
  const heads = ["Farm only", "Solar only", `${100 - pctSolar}% farm / ${pctSolar}% solar`];
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-[11px]">
        <thead>
          <tr className="border-b border-line">
            <th className="py-1 pr-1.5 font-normal text-white/40" scope="col"><span className="sr-only">Measure</span></th>
            {heads.map((h) => (
              <th key={h} scope="col" className="px-1 py-1 text-right text-[10.5px] font-medium leading-tight text-white/80">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-b border-line/60 last:border-0">
              <th scope="row" className="py-1 pr-1.5 font-normal leading-tight text-white/60">
                {r.label}
                {r.unit && <span className="block text-[9.5px] text-white/35">{r.unit}</span>}
              </th>
              {c.options.map((o) => (
                <td key={o.use} className="mono px-1 py-1 text-right align-top text-white">{r.cell(o)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-white/40">
        <Tag kind="modelled" /> All three columns use the same roof, the same usable share and the same solar factors as the building inspector. Negative net CO₂ means emissions are added.
      </div>
    </div>
  );
}

function Assumptions({ rows }: { rows: AssumptionRow[] }) {
  return (
    <details className="rounded-[4px] border border-line bg-white/[0.02]">
      <summary className="cursor-pointer select-none px-2.5 py-2 text-[12px] text-white/80">Assumptions ({rows.length}): every parameter behind these figures</summary>
      <ul className="divide-y divide-white/[0.06] border-t border-line">
        {rows.map((r) => (
          <li key={r.id} className="px-2.5 py-1.5">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-[11.5px] text-white/85">{r.label}</span>
              <span className="mono text-[11.5px] text-white">
                {fmt(r.value, Number.isInteger(r.value) ? 0 : r.value < 1 ? 3 : 2).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")} <span className="text-white/45">{r.unit}</span>
              </span>
              {r.low != null && r.high != null && r.low !== r.high && <span className="mono text-[10.5px] text-white/45">range {r.low}–{r.high}</span>}
              <Tag kind={r.basis} />
            </div>
            <div className="mt-0.5 text-[10.5px] leading-snug text-white/45">{r.note}</div>
          </li>
        ))}
      </ul>
    </details>
  );
}

const GRID = { display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(148px, 1fr))" } as const;
const FORM_GRID = { display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" } as const;

export default function FarmSimulator({ mode, building, lockMode = false, className = "" }: FarmSimulatorProps) {
  const [tab, setTab] = useState<FarmSimulatorMode>(mode ?? (building ? "building" : "development"));

  // Shared controls
  const [system, setSystem] = useState<FarmSystemId>(FARM_DEFAULTS.system);
  const [cropMix, setCropMix] = useState<CropMixId>(FARM_DEFAULTS.cropMix);
  const [usablePct, setUsablePct] = useState(Math.round(FARM_DEFAULTS.usableShare * 100));
  const [solarPct, setSolarPct] = useState(0);
  const [climate, setClimate] = useState<Climate>(FARM_DEFAULTS.climate);
  const [allowance, setAllowance] = useState("");

  // This building
  const buildingFloors = building ? Math.max(1, Math.round(building.height / STOREY_M)) : 0;
  const [roofArea, setRoofArea] = useState(building ? String(Math.round(building.footprintM2)) : "1000");
  const [bResidents, setBResidents] = useState("");

  // New development
  const [footprint, setFootprint] = useState("1200");
  const [floors, setFloors] = useState("20");
  const [peopleBy, setPeopleBy] = useState<"residents" | "units">("units");
  const [residents, setResidents] = useState("");
  const [units, setUnits] = useState("160");
  const [perUnit, setPerUnit] = useState("3");
  const [podium, setPodium] = useState("0");
  const [indoorFloors, setIndoorFloors] = useState("0");

  const usableShare = usablePct / 100, solarShare = solarPct / 100;
  const roofAllowanceKgM2 = num(allowance) || undefined;

  const farm: FarmResult = useMemo(
    () => simulateFarm({ roofAreaM2: num(roofArea), usableShare, system, cropMix, solarShare, residents: num(bResidents) || undefined, climate, roofAllowanceKgM2 }),
    [roofArea, usableShare, system, cropMix, solarShare, bResidents, climate, roofAllowanceKgM2],
  );
  const dev: DevelopmentResult = useMemo(
    () =>
      simulateDevelopment({
        footprintM2: num(footprint), floors: num(floors),
        residents: peopleBy === "residents" ? num(residents) || undefined : undefined,
        units: peopleBy === "units" ? num(units) || undefined : undefined,
        peoplePerUnit: peopleBy === "units" ? num(perUnit) || undefined : undefined,
        roofUsableShare: usableShare, system, cropMix, solarShare, podiumAreaM2: num(podium), indoorFarmFloors: num(indoorFloors), climate, roofAllowanceKgM2,
      }),
    [footprint, floors, peopleBy, residents, units, perUnit, usableShare, system, cropMix, solarShare, podium, indoorFloors, climate, roofAllowanceKgM2],
  );
  const isDev = tab === "development";
  const comparison = useMemo(
    () => compareRoofUses({ roofAreaM2: isDev ? num(footprint) : num(roofArea), usableShare, system, cropMix, solarShare, residents: isDev ? dev.residents || undefined : num(bResidents) || undefined, climate, roofAllowanceKgM2 }),
    [isDev, footprint, roofArea, usableShare, system, cropMix, solarShare, dev.residents, bResidents, climate, roofAllowanceKgM2],
  );

  const r: FarmResult | DevelopmentResult = isDev ? dev : farm;
  const resCount = isDev ? dev.residents : farm.input.residents;
  const sentences = useMemo(() => explainFarm(r), [r]);
  const assumptionRows = useMemo(() => {
    const rows = farmAssumptions(system, cropMix);
    if (isDev && dev.parts.some((p) => p.key === "indoor") && system !== "indoor_vertical") {
      const extra = farmAssumptions("indoor_vertical", cropMix).filter((x) => x.id.startsWith("indoor_vertical."));
      return [...extra, ...rows];
    }
    return rows;
  }, [system, cropMix, isDev, dev.parts]);

  const sys = FARM_SYSTEMS[system], mix = CROP_MIXES[cropMix];
  const hasFarm = r.growingAreaM2 > 0;
  const co2 = r.co2.netSavedKgPerYear;

  return (
    <div className={`v2-panel min-w-0 space-y-3 p-3 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-white">
          <Sprout size={14} className="shrink-0 text-signal-300" aria-hidden />
          <span className="truncate">Farm simulator{!isDev && building?.name ? ` · ${building.name}` : ""}</span>
        </div>
        {!lockMode && (
          <div className="flex gap-1.5" role="tablist" aria-label="What to simulate">
            <button type="button" role="tab" aria-selected={!isDev} data-active={!isDev} className="v2-btn" onClick={() => setTab("building")}><Leaf size={12} aria-hidden /> This building</button>
            <button type="button" role="tab" aria-selected={isDev} data-active={isDev} className="v2-btn" onClick={() => setTab("development")}><Building2 size={12} aria-hidden /> New development</button>
          </div>
        )}
      </div>

      <div className="flex items-start gap-1.5 rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11px] leading-snug text-white/75">
        <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn-300" aria-hidden />
        <span>
          <strong className="font-semibold text-white">A screening estimate, not a design.</strong> Nothing here is measured. Yields, costs and loads are assumed ranges to replace with supplier and site data, and the structural line is never a guarantee.
        </span>
      </div>

      {/* Inputs */}
      <div style={FORM_GRID}>
        {!isDev ? (
          <>
            <Field label="Roof area (m²)" hint={building ? `From the building footprint${buildingFloors ? `; about ${buildingFloors} floors at ${STOREY_M} m each` : ""}.` : "The whole roof, before setbacks."}>
              <input className={INPUT} inputMode="decimal" value={roofArea} onChange={(e) => setRoofArea(e.target.value)} aria-label="Roof area in square metres" />
            </Field>
            <Field label="Residents (optional)" hint="Needed for the share of residents' vegetables.">
              <span className="flex gap-1.5">
                <input className={INPUT} inputMode="numeric" value={bResidents} onChange={(e) => setBResidents(e.target.value)} placeholder="not given" aria-label="Number of residents" />
                {building && buildingFloors > 0 && (
                  <button type="button" className="v2-btn shrink-0" title={`Guess at ${FARM_PARAMS.gfaPerResidentM2.value} m² of floor area per person (assumed)`} onClick={() => setBResidents(String(estimateResidents(num(roofArea), buildingFloors)))}>
                    Guess
                  </button>
                )}
              </span>
            </Field>
          </>
        ) : (
          <>
            <Field label="Footprint (m²)" hint="Area of one floor, and of the roof.">
              <input className={INPUT} inputMode="decimal" value={footprint} onChange={(e) => setFootprint(e.target.value)} aria-label="Footprint in square metres" />
            </Field>
            <Field label="Floors">
              <input className={INPUT} inputMode="numeric" value={floors} onChange={(e) => setFloors(e.target.value)} aria-label="Number of floors" />
            </Field>
            <Field label="People" hint={dev.residentsBasis === "guessed from floor area" ? `Not given: guessing ${fmt(dev.residents)} at ${FARM_PARAMS.gfaPerResidentM2.value} m² per person (assumed).` : `${fmt(dev.residents)} residents (${dev.residentsBasis}).`}>
              <span className="flex gap-1.5">
                <select className={INPUT} value={peopleBy} onChange={(e) => setPeopleBy(e.target.value as "residents" | "units")} aria-label="How to give the number of people">
                  <option value="units">Homes × people</option>
                  <option value="residents">Residents</option>
                </select>
              </span>
            </Field>
            {peopleBy === "residents" ? (
              <Field label="Residents">
                <input className={INPUT} inputMode="numeric" value={residents} onChange={(e) => setResidents(e.target.value)} placeholder="not given" aria-label="Number of residents" />
              </Field>
            ) : (
              <Field label="Homes × people per home">
                <span className="flex items-center gap-1.5">
                  <input className={INPUT} inputMode="numeric" value={units} onChange={(e) => setUnits(e.target.value)} aria-label="Number of homes" />
                  <span className="text-white/40">×</span>
                  <input className={INPUT} inputMode="decimal" value={perUnit} onChange={(e) => setPerUnit(e.target.value)} aria-label="People per home" />
                </span>
              </Field>
            )}
            <Field label="Podium deck (m²)" hint={`Open deck that could be farmed; ${FARM_PARAMS.podiumUsableShare.value * 100}% of it is used (assumed).`}>
              <input className={INPUT} inputMode="decimal" value={podium} onChange={(e) => setPodium(e.target.value)} aria-label="Podium deck area in square metres" />
            </Field>
            <Field label="Indoor farm floors" hint={`Whole floors of LED racks; ${FARM_PARAMS.indoorUsableShare.value * 100}% of each is used (assumed).`}>
              <input className={INPUT} inputMode="numeric" value={indoorFloors} onChange={(e) => setIndoorFloors(e.target.value)} aria-label="Number of indoor farm floors" />
            </Field>
          </>
        )}

        <Field label={isDev ? "Growing system (roof, podium)" : "Growing system"} hint={sys.plain}>
          <select className={INPUT} value={system} onChange={(e) => setSystem(e.target.value as FarmSystemId)} aria-label="Growing system">
            {FARM_SYSTEM_IDS.map((id) => <option key={id} value={id}>{FARM_SYSTEMS[id].label}</option>)}
          </select>
        </Field>
        <Field label="Crop mix" hint={`${mix.plain} Typical here: ${sys.typicalCrops.slice(0, 4).join(", ")}.`}>
          <select className={INPUT} value={cropMix} onChange={(e) => setCropMix(e.target.value as CropMixId)} aria-label="Crop mix">
            {CROP_MIX_IDS.map((id) => <option key={id} value={id}>{CROP_MIXES[id].label}</option>)}
          </select>
        </Field>
        <Field label={`Usable roof: ${usablePct}%`} hint="After plant, setbacks and access. Farm and solar share this area.">
          <input type="range" min={10} max={90} step={5} value={usablePct} onChange={(e) => setUsablePct(Number(e.target.value))} className="w-full accent-teal-300" aria-label="Usable share of the roof, percent" />
        </Field>
        <Field label={`Roof split: ${100 - solarPct}% farm · ${solarPct}% solar`} hint="Slide right to give more of the usable roof to solar panels.">
          <input type="range" min={0} max={100} step={5} value={solarPct} onChange={(e) => setSolarPct(Number(e.target.value))} className="w-full accent-teal-300" aria-label="Share of the usable roof given to solar, percent" />
        </Field>
        <Field label="Climate" hint="Temperate scales outdoor yields down for the cold months.">
          <select className={INPUT} value={climate} onChange={(e) => setClimate(e.target.value as Climate)} aria-label="Climate">
            <option value="tropical">Tropical (year-round)</option>
            <option value="temperate">Temperate (seasonal)</option>
          </select>
        </Field>
        <Field label="Roof load allowance (kg/m²)" hint={`If the engineer has given one. Otherwise ${FARM_PARAMS.roofAllowanceKgM2.value} kg/m² is assumed.`}>
          <input className={INPUT} inputMode="decimal" value={allowance} onChange={(e) => setAllowance(e.target.value)} placeholder={`${FARM_PARAMS.roofAllowanceKgM2.value} (assumed)`} aria-label="Roof load allowance in kilograms per square metre" />
        </Field>
      </div>

      {/* Headline figures */}
      <div aria-live="polite" className="space-y-3">
        <div style={GRID}>
          <Figure icon={<Sprout size={11} aria-hidden />} label="Vegetables" value={<>{fmt(r.kgPerYear.typical)} <span className="text-[11px] text-white/45">kg / yr</span></>} sub={`Range ${fmt(r.kgPerYear.low)} to ${fmt(r.kgPerYear.high)} on ${fmt(r.growingAreaM2)} m² of growing area.`} />
          <Figure label="People covered" value={fmt(r.peopleFed.typical)} sub={`At ${FARM_PARAMS.vegNeedGPerDay.value} g a day each (${fmt(r.needKgPerPersonYear)} kg a year; WHO recommendation). Range ${fmt(r.peopleFed.low)} to ${fmt(r.peopleFed.high)}.`} />
          <Figure
            label="Residents' vegetables"
            tone={r.residentsShare ? (r.residentsShare.typical >= 1 ? "good" : "default") : "default"}
            value={r.residentsShare ? (r.surplus ? "100%+" : pct(r.residentsShare.typical)) : "n/a"}
            sub={r.residentsShare && resCount ? `Of ${fmt(resCount)} residents. Range ${pct(r.residentsShare.low)} to ${pct(r.residentsShare.high)}; capped at 100%.` : "Enter the number of residents to see this."}
          />
          <Figure icon={<Droplets size={11} aria-hidden />} label="Water" value={<>{fmt(r.waterM3PerYear)} <span className="text-[11px] text-white/45">m³ / yr</span></>} sub={hasFarm ? `About ${fmt((r.waterM3PerYear * 1000) / 365)} litres a day.` : "No farm area."} />
          <Figure icon={<Zap size={11} aria-hidden />} label="Electricity used" value={<>{fmt(r.electricityKWhPerYear)} <span className="text-[11px] text-white/45">kWh / yr</span></>} sub={r.solar.kwp > 0 ? `Solar makes ${fmt(r.solar.kwhPerYear)} kWh: net ${r.netElectricityKWhPerYear >= 0 ? "+" : ""}${fmt(r.netElectricityKWhPerYear)}.` : "Pumps, fans and (indoors) lights."} />
          <Figure icon={<Sun size={11} aria-hidden />} label="Solar on the roof" value={<>{fmt(r.solar.kwp)} <span className="text-[11px] text-white/45">kWp</span></>} sub={r.solar.kwp > 0 ? `${fmt(r.solar.kwhPerYear)} kWh a year on ${fmt(r.solar.areaM2)} m².` : "None: the whole usable roof is farm."} />
          <Figure label="Build cost" value={fmtUsd(r.cost.capexUsd)} sub={`Farm ${fmtUsd(r.cost.farmCapexUsd)}${r.cost.solarCapexUsd > 0 ? `, solar ${fmtUsd(r.cost.solarCapexUsd)}` : ""}.`} />
          <Figure
            label="Yearly net"
            tone={r.cost.netUsdPerYear.typical < 0 ? "bad" : "default"}
            value={fmtUsd(r.cost.netUsdPerYear.typical)}
            sub={`Sales ${fmtUsd(r.cost.revenueUsdPerYear)} at US$${fmt(r.cost.farmGateUsdPerKg, 2)} per kg (assumed), running costs ${fmtUsd(r.cost.opex.totalUsd)}${r.cost.solarSavingUsdPerYear > 0 ? `, solar saves ${fmtUsd(r.cost.solarSavingUsdPerYear)}` : ""}.`}
          />
          <Figure
            label="Pays back in"
            tone={r.cost.paybackYears == null && r.cost.capexUsd > 0 ? "bad" : "default"}
            value={r.cost.capexUsd > 0 ? years(r.cost.paybackYears) : "n/a"}
            sub={r.cost.capexUsd <= 0 ? "Nothing to build." : r.cost.paybackYears == null ? `Costs exceed sales at the typical yield${r.cost.paybackYearsBest != null ? `; ${years(r.cost.paybackYearsBest)} at the high yield` : ""}.` : `Simple payback, no financing${r.cost.paybackYearsBest != null ? `; ${years(r.cost.paybackYearsBest)} at the high yield` : ""}.`}
          />
          <Figure icon={<HardHat size={11} aria-hidden />} label="Work" value={<>{fmt(r.jobsFte, 1)} <span className="text-[11px] text-white/45">full-time jobs</span></>} sub={`${fmt(r.labourHoursPerYear)} hours a year.`} />
          <Figure
            label="Net CO₂ per year"
            tone={co2 < 0 ? "bad" : co2 > 0 ? "good" : "default"}
            value={co2 < 0 ? `${tonnes(Math.abs(co2))} added` : `${tonnes(co2)} avoided`}
            sub={`Transport saved ${tonnes(r.co2.transportSavedKgPerYear)} (small); farm electricity emits ${tonnes(r.co2.farmElectricityKgPerYear)}${r.co2.solarAvoidedKgPerYear > 0 ? `; solar avoids ${tonnes(r.co2.solarAvoidedKgPerYear)}` : ""}.`}
          />
        </div>

        {hasFarm && <Structure s={r.structure} title={isDev ? "Can the structure carry it?" : "Can the roof carry it?"} />}

        {/* New development: where the food comes from */}
        {isDev && dev.parts.length > 0 && (
          <div>
            <div className="v2-label mb-1">Where the food would come from</div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-b border-line text-[10.5px] text-white/60">
                    <th scope="col" className="py-1 pr-1.5 font-normal">Part</th>
                    <th scope="col" className="px-1 py-1 text-right font-normal">Growing m²</th>
                    <th scope="col" className="px-1 py-1 text-right font-normal">kg / yr</th>
                    <th scope="col" className="px-1 py-1 text-right font-normal">Of residents' veg</th>
                    <th scope="col" className="px-1 py-1 text-right font-normal">Load</th>
                  </tr>
                </thead>
                <tbody>
                  {dev.parts.map((p) => (
                    <tr key={p.key} className="border-b border-line/60 last:border-0">
                      <th scope="row" className="py-1 pr-1.5 font-normal text-white/80">{p.label}</th>
                      <td className="mono px-1 py-1 text-right text-white">{fmt(p.farm.growingAreaM2)}</td>
                      <td className="mono px-1 py-1 text-right text-white">{fmt(p.farm.kgPerYear.typical)}</td>
                      <td className="mono px-1 py-1 text-right text-white">{dev.residents > 0 ? pct(p.shareOfResidentsNeed) : "n/a"}</td>
                      <td className={`mono px-1 py-1 text-right ${p.farm.growingAreaM2 <= 0 ? "text-white/40" : p.farm.structure.status === "ok" ? "text-signal-300" : p.farm.structure.status === "too heavy" ? "text-risk-300" : "text-warn-300"}`}>
                        {p.farm.growingAreaM2 <= 0 ? "none" : p.farm.structure.status === "check with an engineer" ? "check" : p.farm.structure.status}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {dev.notes.length > 0 && (
              <ul className="mt-2 space-y-1 text-[11px] leading-snug text-white/65">
                {dev.notes.map((n) => <li key={n} className="flex gap-1.5"><span className="text-white/30">·</span><span>{n}</span></li>)}
              </ul>
            )}
          </div>
        )}

        {/* Farm, solar or both */}
        <div>
          <div className="v2-label mb-1">{isDev ? "The roof three ways: farm, solar or both" : "This roof three ways: farm, solar or both"}</div>
          <Comparison c={comparison} />
        </div>

        {/* In words */}
        <div>
          <div className="v2-label mb-1 flex items-center gap-1.5">In plain words <Tag kind="modelled" /></div>
          <ul className="space-y-1 text-[11.5px] leading-snug text-white/75">
            {sentences.map((s) => <li key={s}>{s}</li>)}
            {!isDev && farm.notes.map((n) => <li key={n} className="text-white/55">{n}</li>)}
          </ul>
        </div>

        <Assumptions rows={assumptionRows} />
        <div className="text-[10.5px] leading-snug text-white/40">
          Money is in US dollars. Not counted: financing, rent for the roof, licences, crop losses, fertiliser and equipment manufacture emissions, and any cooling benefit of a planted roof.
        </div>
      </div>
    </div>
  );
}
