// HELIOS Food — the data contract.
//
// The files under data/food/ are written by heliosv2/food-pipeline (Python). Everything in the app
// reads them through these types. Sources and licences are in data/food/model_card.json.
//
// Basis labels used everywhere in the food layer:
//   measured  — a published statistic (census, crop statistics, ration offtake, survey)
//   modelled  — output of the HELIOS yield model or the food engine
//   assumed   — a parameter chosen by us, stated with its value, to be replaced by local data

export type Basis = "measured" | "modelled" | "assumed";

/** Climate scenario for the coming main season. */
export type FoodScenario = "neutral" | "lanina" | "elnino" | "elnino_strong";
export const FOOD_SCENARIOS: FoodScenario[] = ["neutral", "lanina", "elnino", "elnino_strong"];
export const SCENARIO_LABEL: Record<FoodScenario, string> = {
  neutral: "Normal year",
  lanina: "La Niña (wetter)",
  elnino: "El Niño (drier)",
  elnino_strong: "Strong El Niño (2015-like)",
};

/** A forecast with its range: p10 and p90 bound the middle 80% of outcomes. */
export interface Range {
  p10: number;
  p50: number;
  p90: number;
}

/** One Indian district. Tonnes are per year; shares are 0–1; percentages are 0–100. */
export interface FoodDistrict {
  /** Local Government Directory code. */
  lgd: number;
  name: string;
  state: string;
  lon: number;
  lat: number;
  /** Projected 2026 population (measured census 2011, projected). */
  pop: number;
  /** Children under five, estimated. */
  u5: number;
  /** Share of people living in rural areas (census 2011). */
  rural: number | null;
  /** Cereals + pulses needed per year: pop × 0.18 t (ICMR-NIN ≈ 180 kg per person). */
  needT: number;
  /** Edible foodgrain produced in the latest complete crop year (production × 0.875). */
  prodT: number | null;
  /** Foodgrain area, latest complete crop year (hectares). */
  areaHa: number | null;
  /** Rice + wheat distributed through ration shops in the latest 12 months. */
  pdsT: number | null;
  /** Share of cropped area that is irrigated / rain-fed. */
  irrigated: number | null;
  rainfed: number | null;
  /** Share of farm holdings that are small or marginal. */
  smallMarginal: number | null;
  /** Share of foodgrain area under millets / pulses (district median). */
  milletsShare: number | null;
  pulsesShare: number | null;
  /** Child nutrition, latest survey round available (percent of children under five). */
  stunting: number | null;
  underweight: number | null;
  wasting: number | null;
  nutritionRound: string | null;
  /** Main-season rainfall anomaly (%) assumed under each scenario (district's own history). */
  rain: Record<FoodScenario, number | null>;
  /** Modelled foodgrain yield change (%) versus trend under each scenario. Null: not enough history to model. */
  shock: Record<FoodScenario, Range | null>;
  /** How many crop years of history the model had for this district. */
  years: number;
}

/** One district in one past year: what the model would have said (trained only on earlier years) and what happened. */
export interface BacktestRow {
  lgd: number;
  /** Forecast yield change (%), made without seeing this year or any later one. Null before the first forecastable year. */
  pred: number | null;
  lo: number | null;
  hi: number | null;
  /** What actually happened: yield change (%) versus trend. */
  actual: number;
  /** Main-season rainfall anomaly that year (%). */
  rain: number | null;
}

export interface BacktestYear {
  year: number;
  /** ENSO phase and index for the monsoon months. */
  phase: "El Niño" | "La Niña" | "Neutral";
  oni: number;
  /** Rank correlation between forecast and outcome across districts that year. */
  rho: number | null;
  /** Share of districts with a real loss (worse than −10%) that the forecast flagged (forecast worse than −5%). */
  lossesFlagged: number | null;
  /** Share of flagged districts that did have a loss. */
  flagsCorrect: number | null;
  rows: BacktestRow[];
}

export interface ModelScore {
  n: number;
  /** Mean absolute error in percentage points. */
  mae: number;
  /** Spearman rank correlation, forecast versus outcome. Higher is better. */
  rho: number;
  /** Mean outcome of the worst-forecast third minus the best-forecast third. More negative is better. */
  tercile_gap: number;
}

export interface ModelCard {
  builtAt: string;
  target: string;
  panel: { districtYears: number; districts: number; firstYear: number; lastYear: number };
  /** Leave-one-year-out, identical rows for both models. Not a forecasting test: it trains on future years. */
  leaveOneYearOut: { helios: ModelScore; reference: ModelScore; sameFeaturesAsReference: ModelScore; predictZeroMae: number; rhoGainCi90: [number, number]; yearsHeliosBetter: number; years: number };
  /** Train on the past only, predict the next year. The honest test of a season-ahead tool. */
  forward: { helios: ModelScore; predictZeroMae: number; firstYear: number; lastYear: number; perYear: { year: number; rho: number; mae: number; n: number }[] };
  /** Share of outcomes that fell inside the p10–p90 range (should be near 0.80). */
  rangeCoverage: { forward: number; beforeCalibration: number; wideningPp: number; target: number };
  features: { fromReference: string[]; addedByHelios: string[]; perFold: string[] };
  caveats: string[];
  sources: { name: string; what: string; licence: string }[];
}

/** Central-pool grain stock, latest month (FCI / DFPD). */
export interface BufferStock {
  asOf: string;
  riceMt: number | null;
  wheatMt: number | null;
  totalMt: number | null;
  normMt: number | null;
}
