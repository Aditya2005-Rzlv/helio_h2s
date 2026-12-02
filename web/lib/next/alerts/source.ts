// HELIOS alerts: rebuild an alert's context on the server from the server's own data.
// Server only (it loads the district and backtest files). The browser names a district, a rule and
// a season, or a set of import cuts; it never supplies a forecast, a gap or a verdict.

import districtsJson from "@/data/food/districts.json";
import backtestJson from "@/data/food/backtest.json";
import type { BacktestYear, FoodDistrict } from "@/lib/food/types";
import { districtSeries, normaliseRule, replayTrigger } from "@/lib/food/triggers";
import { SG_CATEGORY_IDS, SG_PARAMS, simulateSgShock, type SgCategoryId, type SgCut } from "@/lib/food/sgImports";
import { AlertError, indiaAlertContext, sgAlertContext, type AlertContext, type AlertSource } from "./draft";

const DISTRICTS = districtsJson as unknown as FoodDistrict[];
const BACKTEST = backtestJson as unknown as BacktestYear[];

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** Read an alert source from untrusted input, keeping only known fields inside their limits. */
export function cleanSource(input: unknown): AlertSource {
  const s = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  if (s.kind === "india_trigger") {
    const lgd = Number(s.lgd), year = Number(s.year);
    if (!Number.isInteger(lgd) || !Number.isInteger(year)) throw new AlertError("source needs a district (lgd) and a season (year)");
    return { kind: "india_trigger", lgd, year, rule: normaliseRule(s.rule) };
  }
  if (s.kind === "sg_import") {
    if (!Array.isArray(s.cuts) || s.cuts.length === 0 || s.cuts.length > 12) throw new AlertError("source needs between 1 and 12 import cuts");
    const maxWeeks = SG_PARAMS.maxWeeks.value;
    const cuts: SgCut[] = s.cuts.map((c: any) => {
      if (!SG_CATEGORY_IDS.includes(c?.category) || typeof c?.source !== "string" || !/^[a-z0-9_]{1,40}$/.test(c.source) || !isNum(c?.cutShare) || !isNum(c?.weeks)) throw new AlertError("an import cut is not valid");
      return { category: c.category as SgCategoryId, source: c.source, cutShare: Math.max(0, Math.min(1, c.cutShare)), weeks: Math.max(0, Math.min(maxWeeks, c.weeks)) };
    });
    const extra = isNum(s.extraLocalVegT) ? Math.max(0, Math.min(1e7, s.extraLocalVegT)) : 0;
    const category = SG_CATEGORY_IDS.includes(s.category) ? (s.category as SgCategoryId) : undefined;
    return { kind: "sg_import", cuts, extraLocalVegT: extra, category };
  }
  throw new AlertError("unknown alert source");
}

/** Run the trigger replay or the stress test again and return the context the facts are built from. */
export function contextFromSource(source: AlertSource): AlertContext {
  if (source.kind === "india_trigger") {
    const district = DISTRICTS.find((d) => d.lgd === source.lgd);
    if (!district) throw new AlertError("unknown district", 404);
    const ctx = indiaAlertContext(replayTrigger(district, districtSeries(BACKTEST, source.lgd), source.rule), source.year);
    if (!ctx) throw new AlertError("there is no forecast for that district in that season", 404);
    return ctx;
  }
  const ctx = sgAlertContext(simulateSgShock({ cuts: source.cuts, extraLocalVegT: source.extraLocalVegT ?? 0 }), source.category);
  if (!ctx) throw new AlertError("these cuts leave no supply gap, so there is nothing to warn about", 409);
  return ctx;
}
