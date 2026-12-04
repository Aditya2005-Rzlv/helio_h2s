// Checks the words for the flood, food, travel and charging maps (lib/next/mapWords.ts).
import { capped, chargingWords, floodWords, foodWords, mapAnnouncement, travelWords } from "../lib/next/mapWords";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) pass++;
  else {
    fail++;
    console.log(`FAIL ${name} ${detail}`);
  }
};

check("capped keeps the first items and counts the rest", capped([1, 2, 3, 4, 5], 3).shown.length === 3 && capped([1, 2, 3, 4, 5], 3).more === 2 && capped([1], 3).more === 0);
check("nothing is announced on first render", mapAnnouncement(null, "a") === null);
check("an unchanged summary is not announced", mapAnnouncement("a", "a") === null);
check("a changed summary is announced once", mapAnnouncement("a", "b") === "Map updated. b");

const fl = floodWords({ summary: "Map of Hat Yai.", points: Array.from({ length: 30 }, (_, i) => ({ id: `g${i}`, tooltip: `River gauge ${i}` })), floodedKm2: 12.345 });
check("flood: summary passed through", fl.summary === "Map of Hat Yai.");
check("flood: points listed up to the cap, rest counted", fl.items.length === 24 && fl.more === 6 && fl.items[0].label === "River gauge 0");
check("flood: flooded area to two places", fl.facts?.[0].value === "12.35 square kilometres");
check("flood: points are not buttons", fl.items.every((i) => !i.selectable));
check("flood: no time step, no area fact", floodWords({ summary: "x", points: [], floodedKm2: null }).facts === undefined);
check("flood: says it is not a forecast", /not a forecast/.test(fl.note ?? ""));

const fd = foodWords({ districts: 640, colourBy: "harvest change", scenario: "El Niño year", totalCutting: 1234567, top: [{ lgd: 7, name: "Kalahandi", state: "Odisha", cutting: 54321 }, { lgd: 9, name: "Banda", state: "Uttar Pradesh", cutting: 1000 }], selectedLgd: 9, selectedName: "Banda, Uttar Pradesh" });
check("food: summary names count, colouring, case and district", /640 districts/.test(fd.summary) && /harvest change/.test(fd.summary) && /El Niño year/.test(fd.summary) && /Chosen district: Banda, Uttar Pradesh/.test(fd.summary));
check("food: districts are ranked buttons with the figure", fd.items[0].label === "1. Kalahandi, Odisha" && fd.items[0].detail === "About 54,321 people cutting meals." && fd.items[0].selectable === true && fd.items[0].id === "7");
check("food: the chosen district is marked", fd.items[1].selected === true && fd.items[0].selected === false);
check("food: total formatted", fd.facts?.[0].value === "1,234,567");
check("food: no district chosen is said", /No district is chosen/.test(foodWords({ districts: 1, colourBy: "x", scenario: "y", top: [], selectedLgd: null }).summary));
check("food: one district is singular", /1 district,/.test(foodWords({ districts: 1, colourBy: "x", scenario: "y", top: [], selectedLgd: null }).summary));

const tr = travelWords({ city: "Bangkok", modes: [{ label: "Car", beforeTrips: 1000, afterTrips: 900 }, { label: "Rail", beforeTrips: 500, afterTrips: 600 }, { label: "Walk", beforeTrips: 200, afterTrips: 200 }], tripsLeavingPrivate: 100, co2Tonnes: -40 });
check("travel: counts the modes that move", /2 modes gain or lose trips/.test(tr.summary));
check("travel: each mode says today, with the change and direction", tr.items[0].detail === "900 with the change, 1,000 today (down 100)." && tr.items[1].detail === "600 with the change, 500 today (up 100)." && tr.items[2].detail === "200 with the change, 200 today (no change).");
check("travel: fewer private trips reads as down, more CO2 as up", tr.facts?.[0].value === "down 100" && tr.facts?.[1].value === "up 40 tonnes");
check("travel: no change set is said", /No change is set/.test(travelWords({ city: "Hanoi", modes: [{ label: "Car", beforeTrips: 10, afterTrips: 10 }] }).summary));

const sites = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, name: `Site ${i}`, district: "Ba Dinh", capexUsd: 120000, dailyEvs: 300 }));
const ch = chargingWords({ existing: 87, candidates: sites, chosenIds: new Set(["s39", "s5"]), selectedId: "s5", remainingBudgetUsd: 1260000 });
check("charging: summary counts sites, chosen and budget", /87 existing charging sites and 40 candidate sites\. 2 candidates chosen\. US\$1,260,000/.test(ch.summary));
check("charging: chosen sites come first", ch.items[0].id === "s5" && ch.items[1].id === "s39" && ch.items[0].detail!.startsWith("Chosen. "));
check("charging: capped with the rest counted", ch.items.length === 30 && ch.more === 10);
check("charging: selected marked, all selectable", ch.items[0].selected === true && ch.items.every((i) => i.selectable));
check("charging: one existing site is singular", /1 existing charging site and/.test(chargingWords({ existing: 1, candidates: [], chosenIds: new Set(), selectedId: null, remainingBudgetUsd: 0 }).summary));

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
