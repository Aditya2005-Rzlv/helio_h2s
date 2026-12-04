// A home-owner's next steps after a Bangkok roof is sized: what the state gives back, and what the
// roof costs once that is counted. Pure: the figures come from the roof result and the two
// published measures below. Nothing here is an offer; the panel links each measure to its source.

export interface RoofIncentive {
  id: "tax" | "buyback";
  name: string;
  what: string;
  conditions: string[];
  /** Where the terms were published. */
  source: { title: string; url: string };
}

/** Personal income tax deduction for a household rooftop system (Royal Gazette, 2 March 2026). */
export const TH_TAX_DEDUCTION = {
  capThb: 200_000,
  maxKwp: 10,
  until: "2028-12-31",
} as const;

/** Household rooftop purchase scheme run by MEA and PEA (applications from 1 July 2026). */
export const TH_BUYBACK = {
  thbPerKwh: 2.2,
  years: 10,
  maxKwPerMeter: 5,
} as const;

export const TH_INCENTIVES: RoofIncentive[] = [
  {
    id: "tax",
    name: "Income tax deduction for home solar",
    what: `The cost of one on-grid rooftop system, up to ฿${TH_TAX_DEDUCTION.capThb.toLocaleString("en-US")}, comes off your taxable income in the year it is connected.`,
    conditions: [`System of ${TH_TAX_DEDUCTION.maxKwp} kW or less on a home you own`, "Installed by a VAT-registered company, with a tax invoice", "Connected to the grid by 31 December 2028", "One system per person"],
    source: { title: "The Nation: Royal Gazette publishes tax relief for home solar", url: "https://www.nationthailand.com/news/policy/40063299" },
  },
  {
    id: "buyback",
    name: "Sell your surplus to the grid",
    what: `MEA (Bangkok) and PEA buy the power you do not use at ฿${TH_BUYBACK.thbPerKwh.toFixed(2)} a unit for ${TH_BUYBACK.years} years.`,
    conditions: [`Up to ${TH_BUYBACK.maxKwPerMeter} kW sold per meter`, "Apply through MEA's MyEnergy system", "The system must start supplying within 2027"],
    source: { title: "The Nation: 2026 household solar rooftop scheme at 2.20 baht per unit", url: "https://www.nationthailand.com/sustainability/40068182" },
  },
];

/** Thailand's personal income tax bands above the exempt amount, as rates. */
export const TH_TAX_BANDS = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35] as const;

export interface RoofMoneyInput {
  kwp: number;
  yearlyKwh: number;
  installCostUsd: number;
  yearlySavingsUsd: number;
  thbPerUsd: number;
  /** The owner's top income tax band, as a rate. */
  taxBand: number;
  /** Share of the year's generation that is not used at home and is sold. */
  soldShare: number;
}

export interface RoofMoney {
  installThb: number;
  /** Amount taken off taxable income. 0 when the system is too large to qualify. */
  deductionThb: number;
  taxSavedThb: number;
  costAfterTaxThb: number;
  paybackYears: number | null;
  paybackAfterTaxYears: number | null;
  soldKwh: number;
  buybackThbPerYear: number;
  taxEligible: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));

export function roofMoney(i: RoofMoneyInput): RoofMoney {
  const installThb = Math.max(0, i.installCostUsd) * i.thbPerUsd;
  const taxEligible = i.kwp > 0 && i.kwp <= TH_TAX_DEDUCTION.maxKwp;
  const deductionThb = taxEligible ? Math.min(installThb, TH_TAX_DEDUCTION.capThb) : 0;
  const taxSavedThb = deductionThb * clamp(i.taxBand, 0, 0.35);
  const costAfterTaxThb = installThb - taxSavedThb;
  const savingsThb = Math.max(0, i.yearlySavingsUsd) * i.thbPerUsd;
  // Only the first 5 kW of a larger system can be sold under the scheme.
  const sellable = i.kwp > 0 ? Math.min(1, TH_BUYBACK.maxKwPerMeter / i.kwp) : 0;
  const soldKwh = Math.max(0, i.yearlyKwh) * clamp(i.soldShare, 0, 1) * sellable;
  return {
    installThb, deductionThb, taxSavedThb, costAfterTaxThb,
    paybackYears: savingsThb > 0 ? installThb / savingsThb : null,
    paybackAfterTaxYears: savingsThb > 0 ? costAfterTaxThb / savingsThb : null,
    soldKwh,
    buybackThbPerYear: soldKwh * TH_BUYBACK.thbPerKwh,
    taxEligible,
  };
}
