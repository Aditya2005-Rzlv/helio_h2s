// Checks on the borrowed-behaviour city travel model (lib/compass/world/cityChoice.ts).
// Run: npx tsx scripts/verify-city-travel.ts
import { CITY_MODES, TRAVEL_CITY_IDS, cityEffect, solveConstants, travelCity, type CityChange, type CityResult } from "../lib/compass/world/cityChoice";
import file from "../data/assumptions/city_travel.json";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) pass++;
  else {
    fail++;
    console.log(`FAIL ${name} ${detail}`);
  }
};
const run = (id: string, ch: CityChange, people = 100_000, country?: string) => cityEffect(id, country, ch, people) as CityResult;
const pp = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;

check("the trip-length mix adds up to 1", Math.abs(file.trip_km_bins.share.reduce((a, b) => a + b, 0) - 1) < 1e-9);
check("Bangkok, Hanoi and the eight Indian cities have their own rows", ["bangkok", "hanoi", "bengaluru", "delhi-ncr", "mumbai", "chennai", "hyderabad", "kolkata", "pune", "ahmedabad"].every((id) => TRAVEL_CITY_IDS.includes(id)));
check("an Indian city without a row uses the Indian default", travelCity("lucknow", "India")?.usesDefault === true && travelCity("lucknow") === null);
check("an unknown city is refused", "error" in cityEffect("atlantis", undefined, {}, 1000));
check("a change outside its limits is refused", "error" in cityEffect("hanoi", undefined, { busWaitMinutesSaved: 500 }, 1000) && "error" in cityEffect("hanoi", undefined, { reach: 2 }, 1000));

for (const id of [...TRAVEL_CITY_IDS, "lucknow"]) {
  const country = id === "lucknow" ? "India" : undefined;
  const city = travelCity(id, country)!;
  const share = Object.values(city.mode_share).reduce((a, b) => a + b, 0);
  check(`${id}: mode shares add up to 1`, Math.abs(share - 1) < 1e-6, String(share));
  const solved = solveConstants(city);
  check(`${id}: the constants reproduce today's shares to 0.01 points`, solved.worstMissPp < 0.01, String(solved.worstMissPp));
  const none = run(id, {}, 100_000, country);
  check(`${id}: no change moves nobody`, CITY_MODES.every((m) => Math.abs(none.changePp[m]) < 1e-9) && Math.abs(none.co2AvoidedTonnesPerYear) < 1e-6);

  const station = run(id, { railAccessMinutesSaved: 8 }, 100_000, country);
  check(`${id}: a closer station raises rail and lowers every other mode`, station.changePp.rail > 0 && CITY_MODES.every((m) => m === "rail" || station.before[m] === 0 || station.changePp[m] < 0));
  check(`${id}: rail takes more from the bus than its share of other travel (the public transport nest)`, station.changePp.bus / station.before.bus < station.changePp.car / station.before.car);
  const bus = run(id, { busWaitMinutesSaved: 4 }, 100_000, country);
  check(`${id}: a more frequent bus raises bus use`, bus.changePp.bus > 0 && bus.changePp.motorcycle < 0);
  const charge = run(id, { carChargeUsd: 1, motorcycleChargeUsd: 0.3 }, 100_000, country);
  check(`${id}: a charge on driving cuts car trips and private trips in total, raises money and cuts CO2`, charge.changePp.car < 0 && charge.changePp.car + charge.changePp.motorcycle < 0 && charge.chargeRevenueUsdPerYear > 0 && charge.co2AvoidedTonnesPerYear > 0);
  const dearer = run(id, { farePct: 50 }, 100_000, country), cheaper = run(id, { farePct: -50 }, 100_000, country);
  check(`${id}: fares up lose riders, fares down gain them`, dearer.changePp.bus + dearer.changePp.rail < 0 && cheaper.changePp.bus + cheaper.changePp.rail > 0);
  const half = run(id, { railAccessMinutesSaved: 8, reach: 0.5 }, 100_000, country);
  check(`${id}: reaching half the people gives half the shift`, Math.abs(half.changePp.rail - station.changePp.rail / 2) < 1e-9);
  check(`${id}: shares stay shares`, [station, bus, charge, dearer].every((r) => Math.abs(CITY_MODES.reduce((s, m) => s + r.after[m], 0) - 1) < 1e-9 && CITY_MODES.every((m) => r.after[m] >= 0)));
  // Fare elasticity of public transport demand: published values are mostly between -0.1 and -0.6.
  const up10 = run(id, { farePct: 10 }, 100_000, country);
  const el = ((up10.after.bus + up10.after.rail) / (up10.before.bus + up10.before.rail) - 1) / 0.1;
  check(`${id}: fare elasticity is negative and under 1 in size`, el < 0 && el > -1, el.toFixed(2));
  // Bus use against frequency: published elasticities run from about 0.3 to 0.7. Doubling the
  // frequency halves the wait (8 minutes to 4).
  const freqEl = Math.log(bus.after.bus / bus.before.bus) / Math.log(2);
  check(`${id}: bus use rises with frequency at an elasticity between 0.2 and 0.9`, freqEl > 0.2 && freqEl < 0.9, freqEl.toFixed(2));
  console.log(`${id.padEnd(10)} station 8 min closer: rail ${pp(station.changePp.rail)} pp, ${Math.round(station.tripsLeavingPrivateDaily)} private trips/day fewer per 100,000 people, ${Math.round(station.co2AvoidedTonnesPerYear)} t CO2/yr; bus wait -4 min: bus ${pp(bus.changePp.bus)} pp; fare elasticity ${el.toFixed(2)}, frequency elasticity ${freqEl.toFixed(2)}`);
}

{
  const none = run("delhi-ncr", {}), ev = run("delhi-ncr", { motorcycleElectricPct: 50, autoElectricPct: 50 }), all = run("delhi-ncr", { motorcycleElectricPct: 100, autoElectricPct: 100 });
  check("electric motorcycles and autos cut CO2 without moving anyone between modes", ev.co2AvoidedTonnesPerYear > 0 && CITY_MODES.every((m) => Math.abs(ev.changePp[m]) < 1e-9));
  check("twice the electric share avoids twice the CO2", Math.abs(all.co2AvoidedTonnesPerYear / ev.co2AvoidedTonnesPerYear - 2) < 1e-6 && Math.abs(none.co2AvoidedTonnesPerYear) < 1e-9);
  check("electric autos do nothing in a city with no autos", Math.abs(run("hanoi", { autoElectricPct: 100 }).co2AvoidedTonnesPerYear) < 1e-9);
  check("an electric share above 100% is refused", "error" in cityEffect("delhi-ncr", undefined, { motorcycleElectricPct: 150 }, 1000));
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
