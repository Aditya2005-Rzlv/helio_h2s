// HELIOS Food: how good the forecast is, and when. Pure code: no I/O beyond the bundled JSON.
//
// One row per point in time: the stored forecast with no satellite reading, then the forecast after
// a greenness reading at the end of June, July and August. Every figure is read from
// data/food/season_update.json (written by heliosv2/ml/satellite-update/update.py). Nothing is
// recomputed and nothing is filled in: a row the file cannot support is left out, with the reason.
//
// Two sets of held-out rows are used, as the file stores them:
//   error        the confirmation years, which played no part in choosing the correction
//   range width  the range-test years, at the 0.8 level (the range meant to hold 8 outcomes in 10)

import { SEASON_UPDATE, seasonUpdateMonths, seasonVerdict, type SeasonUpdateArtefact, type SeasonVerdict } from "./seasonUpdate";
import type { Basis } from "./types";

export const LEAD_TIME_LEVEL = 0.8;

export interface LeadTimeRow {
  id: "stored" | "month1" | "month2" | "month3";
  /** The point in time, in plain words. */
  when: string;
  /** Mean absolute error on the confirmation years, percentage points. */
  maePp: number;
  /** This row's error minus the row above's. Negative means closer. Null for the first row. */
  changePp: number | null;
  /** Mean width of the 0.8 range on the range-test years, percentage points. Null when not stored. */
  rangeWidthPp: number | null;
  /** Share of outcomes inside that range. Null when not stored. */
  rangeCoverage: number | null;
  /** Whether this update beat the stored forecast beyond chance. Null for the stored forecast itself. */
  verdict: SeasonVerdict | null;
  /** Plain words on whether the update helped. */
  verdictText: string;
  /** Years (of the confirmation years) in which this update was closer than the stored forecast. */
  yearsBetter: number | null;
  years: number | null;
}

export interface LeadTimeTable {
  rows: LeadTimeRow[];
  /** Rows left out and why, then what the first row is and is not. */
  notes: string[];
  /** Plain-language summary of where the update did and did not help. */
  summary: string;
  errorYears: [number, number] | null;
  errorN: number | null;
  rangeYears: [number, number] | null;
  rangeN: number | null;
  basis: Basis;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const pts = (x: number) => `${Math.abs(x).toFixed(2)} points`;

export function leadTimeTable(artefact: SeasonUpdateArtefact = SEASON_UPDATE): LeadTimeTable {
  const notes: string[] = [];
  const rows: LeadTimeRow[] = [];
  const months = seasonUpdateMonths(artefact).filter((m) => [1, 2, 3].includes(m.month));
  const usable = months.filter((m) => {
    const c = m.error?.confirmation;
    return !!c && isNum(c.baselineMae) && isNum(c.updateMae) && c.n > 0;
  });
  for (const want of [1, 2, 3]) {
    if (!usable.some((m) => m.month === want)) {
      const name = ["June", "July", "August"][want - 1];
      notes.push(`End of ${name}: left out. The file holds no measured error for that update on the confirmation years.`);
    }
  }

  // The stored forecast's error must be the same whichever month it is compared with: same rows, same forecast.
  const base = usable.map((m) => m.error.confirmation.baselineMae);
  const baseOk = base.length > 0 && base.every((v) => v === base[0]);
  const lvKey = String(LEAD_TIME_LEVEL);
  const held = usable.map((m) => m.levels?.[lvKey]?.heldOut).filter((h) => !!h && h.n > 0 && isNum(h.baseline?.meanWidthPp) && isNum(h.update?.meanWidthPp));
  const baseWidths = held.map((h) => h.baseline.meanWidthPp);
  const baseWidthOk = baseWidths.length > 0 && baseWidths.every((v) => v === baseWidths[0]);

  if (baseOk) {
    rows.push({
      id: "stored", when: "Stored forecast, no satellite reading", maePp: base[0], changePp: null,
      rangeWidthPp: baseWidthOk ? baseWidths[0] : null, rangeCoverage: baseWidthOk ? held[0].baseline.coverage : null,
      verdict: null, verdictText: "The starting point the updates are compared with.", yearsBetter: null, years: null,
    });
  } else if (usable.length > 0) {
    notes.push("Stored forecast: left out. The file gives different errors for it in different months, so no single figure can be shown.");
  }

  for (const m of usable) {
    const c = m.error.confirmation;
    const prev = rows[rows.length - 1];
    const h = m.levels?.[lvKey]?.heldOut;
    const hasRange = !!h && h.n > 0 && isNum(h.update?.meanWidthPp);
    const verdict = seasonVerdict(m.month, artefact);
    const verdictText =
      verdict === "improved" ? `Helped: ${pts(c.gainPp)} closer than the stored forecast, beyond chance.`
      : verdict === "worse" ? `Did not help: ${pts(c.gainPp)} further off than the stored forecast.`
      : `Did not measurably help: ${pts(c.gainPp)} ${c.gainPp >= 0 ? "closer" : "further off"} than the stored forecast, too small to tell from chance.`;
    rows.push({
      id: `month${m.month}` as LeadTimeRow["id"], when: `End of ${m.name}, with satellite greenness`, maePp: c.updateMae,
      changePp: prev ? r3(c.updateMae - prev.maePp) : null,
      rangeWidthPp: hasRange ? h.update.meanWidthPp : null, rangeCoverage: hasRange ? h.update.coverage : null,
      verdict, verdictText, yearsBetter: c.yearsBetter, years: c.years,
    });
    if (!hasRange) notes.push(`End of ${m.name}: no range width is stored at the ${Math.round(LEAD_TIME_LEVEL * 100)}% level, so that cell is empty.`);
  }

  const first = usable[0]?.error.confirmation, firstHeld = held[0];
  const rainCaveat = (artefact?.caveats ?? []).find((c) => /rain/.test(c));
  if (rows.some((r) => r.id === "stored")) {
    notes.push(
      rainCaveat
        ? "There is no true before-the-season row. The stored forecast was given the whole season's rain as it turned out, so its error is lower than a forecast made before the rain was known. The file holds no error for a forecast made without that rain, so none is shown."
        : "The first row is the stored forecast before any satellite reading.",
    );
  }
  if (rows.some((r) => r.rangeWidthPp !== null) && artefact?.rangeYears && artefact?.confirmationYears && String(artefact.rangeYears) !== String(artefact.confirmationYears)) {
    notes.push(`The range width was measured on ${artefact.rangeYears[0]} to ${artefact.rangeYears[1]}, the error on ${artefact.confirmationYears[0]} to ${artefact.confirmationYears[1]}. That is how the file stores them.`);
  }

  const updates = rows.filter((r) => r.id !== "stored");
  const helped = updates.filter((r) => r.verdict === "improved");
  const worseStep = updates.filter((r) => r.changePp !== null && r.changePp > 0);
  let summary: string;
  if (updates.length === 0) summary = "The file holds no measured satellite update, so there is nothing to compare.";
  else if (helped.length === 0) {
    const sizes = updates.map((r) => Math.abs(r.maePp - (rows[0].id === "stored" ? rows[0].maePp : r.maePp)));
    summary = `The satellite update did not measurably help at any point. The forecast's average miss moved by at most ${pts(Math.max(...sizes))}, which is too small to tell from chance.`;
  } else summary = `The satellite update helped at ${helped.map((r) => r.when.replace(", with satellite greenness", "").replace("End", "the end")).join(" and ")}, and not at the other points.`;
  if (worseStep.length > 0) summary += ` Waiting longer did not always help: the miss was larger at ${worseStep.map((r) => r.when.replace(", with satellite greenness", "").replace("End", "the end")).join(" and ")} than at the row above.`;

  return {
    rows, notes, summary,
    errorYears: first ? artefact.confirmationYears : null, errorN: first ? first.n : null,
    rangeYears: firstHeld ? firstHeld.years : null, rangeN: firstHeld ? firstHeld.n : null,
    basis: "measured",
  };
}
