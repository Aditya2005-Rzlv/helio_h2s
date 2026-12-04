// Live flood feed checks, on saved responses from each feed (data/flood/fixtures).
// The last alert in sachet_alerts.json is a constructed flood alert, added because the saved day held none.
// Run: npx tsx scripts/verify-flood-live.ts
import thaiwater from "../data/flood/fixtures/thaiwater_x44.json";
import sachet from "../data/flood/fixtures/sachet_alerts.json";
import gdacs from "../data/flood/fixtures/gdacs_thailand.json";
import { LIVE_PLACES, liveFlood, livePlace, liveUrls, readGdacs, readOpenMeteoRain, readSachet, readThaiWater } from "../lib/flood/live";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};
const hatYai = livePlace("hat_yai")!;
const periyar = livePlace("periyar")!;

async function main() {
  const r = readThaiWater(thaiwater, "X.44")!;
  ok("river reading takes the last row that has a value", r.levelM === 9.97 && r.at === "2025-11-25T03:00:00.000Z", JSON.stringify(r));
  ok("over-bank height is level minus bank", r.bankM === 7.15 && r.overBankM === 2.82 && r.state === "over bank");
  ok("empty readings give no river value", readThaiWater({ data: { graph_data: [{ datetime: "2025-11-19 00:00", value: null }] } }, "x") === null && readThaiWater({}, "x") === null);
  const calm = readThaiWater({ data: { min_bank: 7.15, graph_data: [{ datetime: "2026-11-30 06:00", value: 1.0 }, { datetime: "2026-11-30 09:00", value: 1.3 }] } }, "x")!;
  ok("rise over three hours", calm.change3hM === 0.3 && calm.state === "below bank");
  ok("near bank within half a metre", readThaiWater({ data: { min_bank: 7.15, graph_data: [{ datetime: "2026-11-30 09:00", value: 6.9 }] } }, "x")!.state === "near bank");

  const hours = Array.from({ length: 48 }, (_, i) => `2026-11-30T${String(i % 24).padStart(2, "0")}:00`);
  const rain = readOpenMeteoRain({ hourly: { time: hours, precipitation: hours.map((_, i) => (i === 5 ? 22.5 : i < 24 ? 1 : 0.5)) } })!;
  ok("rain totals for 24 and 48 hours", rain.next24hMm === 45.5 && rain.next48hMm === 57.5 && rain.peakHourMm === 22.5 && rain.peakAt === hours[5]);
  ok("a malformed forecast gives no value", readOpenMeteoRain({ hourly: { time: ["a"], precipitation: [] } }) === null);
  ok("missing hours count as no rain, not as an error", readOpenMeteoRain({ hourly: { time: ["a", "b"], precipitation: [null, 2] } })!.next24hMm === 2);

  const alerts = readSachet(sachet, periyar);
  ok("alerts for other states are left out", alerts.length === 1 && alerts[0].type === "Flood", JSON.stringify(alerts.map((a) => a.area)));
  ok("a water alert is marked", alerts[0].waterRelated);
  ok("alerts never match a place with no area words or box hit", readSachet(sachet, hatYai).length === 0);
  ok("a non-list answer gives no alerts", readSachet({ error: 1 }, periyar).length === 0);

  const events = readGdacs(gdacs);
  ok("declared events newest first", events.length === 3 && events[0].id === 1103663 && events[2].name === "Flood in Thailand" && events[2].level === "Orange");
  ok("report links stay on the feed's own site", events.every((e) => e.report === null || e.report.startsWith("https://www.gdacs.org/")));

  const u = liveUrls(hatYai, Date.UTC(2026, 10, 30));
  ok("urls carry the gauge and dates", !!u.river?.includes("station_id=2591") && u.river.includes("start_date=2026-11-28") && u.alerts === null && u.events.includes("country=Thailand"));
  ok("India has alerts and no gauge feed", liveUrls(periyar).river === null && !!liveUrls(periyar).alerts);
  ok("two places in two countries", LIVE_PLACES.length === 2 && new Set(LIVE_PLACES.map((p) => p.country)).size === 2);

  const fake = (async (url: any) => {
    const s = String(url);
    if (s.includes("thaiwater")) return new Response(JSON.stringify(thaiwater));
    if (s.includes("open-meteo")) return new Response("nope", { status: 502 });
    if (s.includes("gdacs")) return new Response(JSON.stringify(gdacs));
    throw new Error("unexpected url");
  }) as typeof fetch;
  const live = await liveFlood(hatYai, { fetchImpl: fake, now: Date.UTC(2026, 10, 30) });
  ok("each feed is reported on its own", live.river.ok && live.events.ok && !live.rain.ok && !live.alerts.ok);
  ok("a failed feed says why and invents nothing", "reason" in live.rain && live.rain.reason === "HTTP 502" && !("value" in live.rain));
  ok("a feed that does not exist for the country says so", "reason" in live.alerts && live.alerts.reason === "not offered for this country");

  console.log(`flood live: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main();
