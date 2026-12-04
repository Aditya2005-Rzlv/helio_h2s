// HELIOS Food — fetch food outlets for each India city from OpenStreetMap ONCE and save them.
//   npx tsx scripts/fetch-food-india-shops.ts            (all cities still missing)
//   npx tsx scripts/fetch-food-india-shops.ts pune       (one city, refetched)
//   npx tsx scripts/fetch-food-india-shops.ts --all      (every city, refetched)
// Why a saved file: the public Overpass API is a shared, rate-limited service and a city query takes
// several seconds, so it cannot be called on a page load. The result is read from
// data/food/india_shops.json by lib/food/cityAccess.ts callers.
//
// What is fetched, inside each city's screening extent (lib/india/cities.ts, the same box the early
// warning grid uses): amenity=marketplace, shop=supermarket|convenience|greengrocer|grocery|general,
// and anything that looks like a ration / fair price shop (see RATION_NOTE).
// Coordinates are stored as returned (rounded to 5 decimals, about 1 m). Nothing is added or guessed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { INDIA_CITIES } from "../lib/india/cities";

const FILE = join(__dirname, "..", "data", "food", "india_shops.json");
const ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const UA = "HELIOS/2 (sustainability planning)";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Order matters: the index of a type in this list is what is stored per shop. */
export const SHOP_TYPES = ["marketplace", "supermarket", "convenience", "greengrocer", "grocery", "general", "ration"] as const;
const SHOP_VALUES = "supermarket|convenience|greengrocer|grocery|general";
const RATION_NAME = "ration shop|ration depot|fair price shop|public distribution";
const RATION_NOTE =
  "OpenStreetMap has no settled tag for India's ration (fair price) shops. This query looks for shop=ration, shop=fair_price_shop, " +
  "amenity=ration_shop, government=public_distribution and names containing 'ration shop', 'ration depot', 'fair price shop' or " +
  "'public distribution'. It finds very few. Their absence here says nothing about where ration shops really are.";

function query(b: { south: number; west: number; north: number; east: number }): string {
  const box = `${b.south},${b.west},${b.north},${b.east}`;
  return `[out:json][timeout:180];(` +
    `nwr["amenity"="marketplace"](${box});` +
    `nwr["shop"~"^(${SHOP_VALUES})$"](${box});` +
    `nwr["shop"~"^(ration|fair_price_shop)$"](${box});` +
    `nwr["amenity"="ration_shop"](${box});` +
    `nwr["government"="public_distribution"](${box});` +
    `nwr["name"~"${RATION_NAME}",i](${box});` +
    `);out center tags qt;`;
}

function classify(tags: Record<string, string>): number {
  const name = String(tags.name ?? "");
  const isRation = /^(ration|fair_price_shop)$/.test(tags.shop ?? "") || tags.amenity === "ration_shop" || tags.government === "public_distribution" || new RegExp(RATION_NAME, "i").test(name);
  if (isRation) return SHOP_TYPES.indexOf("ration");
  if (tags.amenity === "marketplace") return SHOP_TYPES.indexOf("marketplace");
  return (SHOP_TYPES as readonly string[]).indexOf(tags.shop ?? "");
}

async function overpass(q: string): Promise<{ json: any; endpoint: string }> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const endpoint = ENDPOINTS[attempt % ENDPOINTS.length];
    const r = await fetch(endpoint, {
      method: "POST", body: "data=" + encodeURIComponent(q), signal: AbortSignal.timeout(200000),
      headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    }).catch((e) => e as Error);
    if (r instanceof Error) { console.log(`    ${new URL(endpoint).host}: network error (${r.message}); retrying in 20 s`); await sleep(20000); continue; }
    if (r.ok) {
      const text = await r.text();
      try {
        const json = JSON.parse(text);
        if (Array.isArray(json?.elements) && !json.remark) return { json, endpoint };
        console.log(`    ${new URL(endpoint).host}: incomplete answer (${String(json?.remark ?? "no elements").slice(0, 120)}); retrying in 30 s`);
      } catch { console.log(`    ${new URL(endpoint).host}: answer was not JSON; retrying in 30 s`); }
      await sleep(30000); continue;
    }
    const wait = r.status === 429 || r.status === 504 ? 45000 : 20000;
    console.log(`    ${new URL(endpoint).host}: HTTP ${r.status}; waiting ${wait / 1000} s, then trying the other endpoint`);
    await sleep(wait);
  }
  throw new Error("Overpass gave no usable answer after 10 attempts.");
}

(async () => {
  const arg = process.argv[2];
  const all = arg === "--all";
  const only = all ? undefined : arg;
  if (!existsSync(dirname(FILE))) mkdirSync(dirname(FILE), { recursive: true });
  const file: any = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
  file.source = "OpenStreetMap, through the Overpass API";
  file.endpoints = ENDPOINTS;
  file.attribution = "© OpenStreetMap contributors";
  file.licence = "Open Database License (ODbL) 1.0, https://www.openstreetmap.org/copyright";
  file.types = SHOP_TYPES;
  file.format = "cities[slug].shops is a list of [lon, lat, typeIndex]; typeIndex points into `types`. Ways and relations are stored at their centre point.";
  file.queryTemplate = query({ south: "{south}" as any, west: "{west}" as any, north: "{north}" as any, east: "{east}" as any });
  file.caveats = [
    "OpenStreetMap is mapped by volunteers. Food shops in Indian cities are mapped unevenly: well in some central and wealthier areas, thinly or not at all in many others. Small kirana shops, street vendors and weekly markets are mostly missing.",
    RATION_NOTE,
    "So a place with no shop in this file may still have shops on the ground. Counts built on this file show where the MAPPED shops are, and are a lower bound on real access.",
    "The area covered for each city is the HELIOS screening box, not the municipal boundary.",
  ];
  file.cities ??= {};
  for (const city of INDIA_CITIES) {
    if (only && city.slug !== only) continue;
    if (!only && !all && file.cities[city.slug]?.shops?.length) { console.log(`${city.slug}: already saved (${file.cities[city.slug].fetchedAt})`); continue; }
    const q = query(city.bounds);
    console.log(`${city.slug}: asking Overpass`);
    const { json, endpoint } = await overpass(q);
    const seen = new Set<string>();
    const shops: [number, number, number][] = [];
    const byType: Record<string, number> = Object.fromEntries(SHOP_TYPES.map((t) => [t, 0]));
    let skipped = 0;
    for (const el of json.elements as any[]) {
      const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
      const t = classify(el.tags ?? {});
      if (typeof lat !== "number" || typeof lon !== "number" || t < 0) { skipped++; continue; }
      const key = `${el.type}/${el.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      shops.push([Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5, t]);
      byType[SHOP_TYPES[t]]++;
    }
    file.cities[city.slug] = {
      name: city.name, bounds: city.bounds, fetchedAt: new Date().toISOString(), endpoint,
      osmDataTimestamp: json.osm3s?.timestamp_osm_base ?? null, query: q, count: shops.length, byType, skipped, shops,
    };
    writeFileSync(FILE, JSON.stringify(file) + "\n");
    console.log(`${city.slug}: ${shops.length} outlets saved ${JSON.stringify(byType)}`);
    await sleep(8000);
  }
  console.log("done");
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
