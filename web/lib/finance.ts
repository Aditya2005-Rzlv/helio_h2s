import tariffsData from "@/data/tariffs.json";

export const TARIFFS: Record<string, TariffEntry> = tariffsData as any;

export interface TariffEntry {
  country: string;
  utility: string;
  currency: string;
  tariff_per_kwh: number;
  tariff_year: number;
  tariff_source: string;
  tariff_tier: string;
  grid_carbon_kg_per_kwh: number;
  co2_source: string;
  irradiance_kwh_m2_year: number;
  panel_wattage: number;
  panel_area_m2: number;
  install_cost_per_kwp: number;
  performance_ratio: number;
  om_usd_per_kwp_year: number;
  climate: string;
  verified_policy: string;
  /** Yearly fall in the grid's carbon intensity, as a fraction. Assumed except where labelled. */
  grid_decline_per_year?: number;
  grid_decline_label?: string;
}

export const DEGRADATION_RATE = 0.007;
export const TARIFF_ESCALATION = 0.03;
export const DISCOUNT_RATE = 0.08;
export const SYSTEM_LIFETIME_YEARS = 20;

export function getTariff(countryCode: string): TariffEntry {
  return TARIFFS[countryCode] ?? TARIFFS.DEFAULT;
}

// Vietnam's sun differs too much from north to south for one national figure: the utility's
// rooftop output is 912 kWh per kWp a year in Hanoi (21.03 N) and 1,426 in Ho Chi Minh City
// (10.8 N). Between the two the yield is taken in proportion to latitude.
const VN_YIELD = { south: { lat: 10.8, kwhPerKwp: 1426 }, north: { lat: 21.03, kwhPerKwp: 912 } };

/** Sun on a panel in a year at a place, kWh per m2, such that irradiance x performance ratio is the local yield. */
export function irradianceAt(countryCode: string, lat: number): number {
  const t = getTariff(countryCode);
  if (countryCode !== "VN" || !Number.isFinite(lat)) return t.irradiance_kwh_m2_year;
  const f = Math.min(1, Math.max(0, (lat - VN_YIELD.south.lat) / (VN_YIELD.north.lat - VN_YIELD.south.lat)));
  const kwhPerKwp = VN_YIELD.south.kwhPerKwp + (VN_YIELD.north.kwhPerKwp - VN_YIELD.south.kwhPerKwp) * f;
  return kwhPerKwp / (t.performance_ratio ?? 0.77);
}

export interface FinancialsOutput {
  tariff_per_kwh_usd: number;
  tariff_year: number;
  tariff_source: string;
  tariff_tier: string;
  om_usd_per_kwp_year: number;
  om_usd_per_year: number;
  yearly_savings_usd: number;
  yearly_gross_revenue_y1_usd: number;
  install_cost_usd: number;
  payback_years: number | null;
  co2_offset_tonnes_per_year: number;
  /** Over the system's life, with output degrading and the grid getting cleaner each year. */
  co2_offset_tonnes_lifetime: number;
  grid_decline_per_year: number;
  co2_source: string;
  lifetime_savings_20y_usd: number;
  npv_usd: number;
  lcoe_usd_per_mwh: number | null;
  degradation_rate: number;
  tariff_escalation: number;
  discount_rate: number;
  performance_ratio: number;
  utility: string;
  country: string;
  grid_carbon_kg_per_kwh: number;
}

export function computeFinancials(
  yearlyKwh: number,
  kwp: number,
  countryCode: string
): FinancialsOutput {
  // Output or size that is not a number is treated as none, so the page shows zeros rather than blanks.
  if (!Number.isFinite(yearlyKwh)) yearlyKwh = 0;
  if (!Number.isFinite(kwp)) kwp = 0;
  const t = getTariff(countryCode);
  const tariffY1 = t.tariff_per_kwh;
  const omPerKwp = t.om_usd_per_kwp_year ?? 18;
  const installCost = kwp * t.install_cost_per_kwp;
  const annualOm = kwp * omPerKwp;

  const cashflows: number[] = [];
  const discounted: number[] = [];
  let cumUndiscounted = -installCost;
  let simplePayback: number | null = null;
  let totalEnergy = 0;
  let lifetimeCo2Kg = 0;
  const gridDecline = t.grid_decline_per_year ?? 0;

  for (let y = 1; y <= SYSTEM_LIFETIME_YEARS; y++) {
    const energyY = yearlyKwh * Math.pow(1 - DEGRADATION_RATE, y - 1);
    const tariffY = tariffY1 * Math.pow(1 + TARIFF_ESCALATION, y - 1);
    const revenueY = energyY * tariffY;
    const cashflowY = revenueY - annualOm;
    cashflows.push(cashflowY);
    discounted.push(cashflowY / Math.pow(1 + DISCOUNT_RATE, y));
    totalEnergy += energyY;
    lifetimeCo2Kg += energyY * t.grid_carbon_kg_per_kwh * Math.pow(1 - gridDecline, y - 1);
    cumUndiscounted += cashflowY;
    // No system, no payback: a roof that carries nothing has nothing to pay back.
    if (simplePayback === null && installCost > 0 && cumUndiscounted >= 0) {
      const prev = cumUndiscounted - cashflowY;
      simplePayback =
        cashflowY > 0 ? y - 1 + -prev / cashflowY : y;
    }
  }

  const yearlySavingsY1 = yearlyKwh * tariffY1 - annualOm;
  const lifetimeSavings = cashflows.reduce((a, b) => a + b, 0) - installCost;
  const npv = discounted.reduce((a, b) => a + b, 0) - installCost;
  const co2Tonnes = (yearlyKwh * t.grid_carbon_kg_per_kwh) / 1000;
  const lcoe =
    totalEnergy > 0
      ? ((installCost + annualOm * SYSTEM_LIFETIME_YEARS) / totalEnergy) * 1000
      : null;

  return {
    tariff_per_kwh_usd: tariffY1,
    tariff_year: t.tariff_year,
    tariff_source: t.tariff_source,
    tariff_tier: t.tariff_tier,
    om_usd_per_kwp_year: omPerKwp,
    om_usd_per_year: Math.round(annualOm),
    yearly_savings_usd: Math.round(yearlySavingsY1),
    yearly_gross_revenue_y1_usd: Math.round(yearlyKwh * tariffY1),
    install_cost_usd: Math.round(installCost),
    payback_years: simplePayback !== null ? Math.round(simplePayback * 10) / 10 : null,
    co2_offset_tonnes_per_year: Math.round(co2Tonnes * 10) / 10,
    co2_offset_tonnes_lifetime: Math.round(lifetimeCo2Kg / 100) / 10,
    grid_decline_per_year: gridDecline,
    co2_source: t.co2_source,
    lifetime_savings_20y_usd: Math.round(lifetimeSavings),
    npv_usd: Math.round(npv),
    lcoe_usd_per_mwh: lcoe !== null ? Math.round(lcoe * 10) / 10 : null,
    degradation_rate: DEGRADATION_RATE,
    tariff_escalation: TARIFF_ESCALATION,
    discount_rate: DISCOUNT_RATE,
    performance_ratio: t.performance_ratio ?? 0.77,
    utility: t.utility,
    country: t.country,
    grid_carbon_kg_per_kwh: t.grid_carbon_kg_per_kwh,
  };
}
