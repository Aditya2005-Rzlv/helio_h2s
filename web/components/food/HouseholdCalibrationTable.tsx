"use client";

// HELIOS Food: the household model's assumptions set beside published survey figures.
// One row per parameter: the assumed value, what the survey says, where that comes from, and
// whether the engine uses the survey value. Every figure carries a label: measured, modelled or assumed.

import type { Basis } from "@/lib/food/types";
import { HOUSEHOLD_CALIBRATION, calibrationRows, type HouseholdCalibrationArtefact } from "@/lib/food/householdCalibration";

function Tag({ basis }: { basis: Basis }) {
  const c = basis === "measured" ? "border-emerald-400/40 text-emerald-300" : basis === "modelled" ? "border-sky-400/40 text-sky-300" : "border-amber-400/40 text-amber-300";
  return <span className={`ml-1 inline-block rounded-[3px] border px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide ${c}`}>{basis}</span>;
}

export interface HouseholdCalibrationTableProps {
  /** State of the district on screen; rows show its own survey figures where the survey gives them. */
  state?: string | null;
  /** The calibration file. Defaults to the bundled one. */
  artefact?: HouseholdCalibrationArtefact | null;
}

function Lines({ items, className = "" }: { items: string[]; className?: string }) {
  if (items.length === 0) return <span className="text-white/35">none</span>;
  return <>{items.map((t, i) => <div key={i} className={className}>{t}</div>)}</>;
}

export default function HouseholdCalibrationTable({ state = null, artefact = HOUSEHOLD_CALIBRATION }: HouseholdCalibrationTableProps) {
  const rows = calibrationRows(state, artefact);
  if (rows.length === 0) {
    return (
      <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
        <h2 className="text-[12.5px] font-semibold">Household assumptions against surveys</h2>
        <p className="mt-1 text-[11.5px] leading-snug text-white/60">No survey comparison is available. Every household value shown below is assumed.</p>
      </section>
    );
  }
  const offered = rows.filter((r) => r.calibrated.length > 0).length;
  const inUse = rows.filter((r) => r.usedByEngine).length;
  const fit = artefact?.thresholdFit;
  const side = fit?.withCalibratedParameters;
  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
      <h2 className="text-[12.5px] font-semibold">Household assumptions against published surveys</h2>
      <p className="mt-1 text-[11.5px] leading-snug text-white/60">
        {rows.length} household values were compared with official survey tables. A survey figure exists for {offered}; the engine uses {inUse} of them today.
        {state ? ` Survey figures are for ${state} where the survey reports the State, otherwise for India.` : " Survey figures are for India."}
      </p>
      <div className="mt-2 max-h-[520px] overflow-auto">
        <table className="w-full text-[11px]">
          <caption className="sr-only">Household parameters: assumed value, survey value, source, and whether the engine uses the survey value</caption>
          <thead>
            <tr className="text-left text-[10.5px] text-white/50">
              <th scope="col" className="py-1 pr-2 font-normal">Parameter</th>
              <th scope="col" className="py-1 pr-2 font-normal">Assumed value</th>
              <th scope="col" className="py-1 pr-2 font-normal">Survey value</th>
              <th scope="col" className="py-1 pr-2 font-normal">Source</th>
              <th scope="col" className="py-1 font-normal">Used by the engine</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-white/5 align-top">
                <th scope="row" className="py-1.5 pr-2 text-left font-normal text-white/80">
                  {r.label}
                  <div className="text-[10px] text-white/40">{r.unit}</div>
                </th>
                <td className="mono py-1.5 pr-2 text-white/75">
                  <Lines items={r.assumed} />
                  <Tag basis="assumed" />
                </td>
                <td className="py-1.5 pr-2 text-white/75">
                  {r.calibrated.length > 0 ? (
                    <>
                      <Lines items={r.calibrated} className="mono" />
                      <Tag basis={r.basis} />
                      <span className="ml-1 text-[10px] text-white/40">{r.calibratedFor === "state" && state ? state : "India"}</span>
                    </>
                  ) : r.survey.length > 0 ? (
                    <>
                      <Lines items={r.survey} />
                      {r.status === "checked" && <Tag basis="measured" />}
                    </>
                  ) : (
                    <span className="text-white/45">No survey counterpart</span>
                  )}
                  {r.calibrated.length > 0 && r.survey.length > 0 && <div className="mt-1 text-[10px] leading-snug text-white/45"><Lines items={r.survey} /></div>}
                  <div className="mt-1 text-[10px] leading-snug text-white/45">{r.note}</div>
                </td>
                <td className="py-1.5 pr-2 text-[10.5px] leading-snug text-white/50">
                  <Lines items={r.sources} />
                </td>
                <td className="py-1.5 text-[10.5px] leading-snug">
                  {r.usedByEngine ? (
                    <span className="text-emerald-300">Yes, survey value</span>
                  ) : r.recommended ? (
                    <span className="text-amber-300">No, still the assumed value. The survey value is ready to use.</span>
                  ) : r.calibrated.length > 0 ? (
                    <span className="text-white/55">No, assumed value. The survey-based figure needs review first.</span>
                  ) : r.status === "checked" ? (
                    <span className="text-white/55">Assumed value, kept: it agrees with the survey.</span>
                  ) : (
                    <span className="text-white/55">Assumed value.</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {fit && side && (
        <p className="mt-2 text-[11px] leading-snug text-white/60">
          Cut-meals threshold: {fit.adopted ? "fitted to" : "tested against"} the {fit.shockYear}-{String(fit.shockYear + 1).slice(2)} food adequacy survey, fitting on {fit.split.train.length} States and checking on {fit.split.heldOut.length} others.
          On the held-out States the model missed by {side.heldOut.maePp.toFixed(2)} points on average; guessing the average of the other States missed by {side.heldOut.baselineMaePp.toFixed(2)}.
          {fit.adopted ? " The fitted value passed this check." : " The fit did not pass, so the threshold stays assumed."} <Tag basis={fit.adopted ? "modelled" : "assumed"} />
        </p>
      )}
      {artefact?.caveats && artefact.caveats.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[10.5px] leading-snug text-white/50">{artefact.caveats.map((c, i) => <li key={i}>{c}</li>)}</ul>
      )}
      {artefact?.builtAt && <div className="mt-2 text-[10.5px] text-white/40">Survey comparison built {artefact.builtAt}.</div>}
    </section>
  );
}
