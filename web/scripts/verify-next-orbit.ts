// verify-next-orbit.ts: checks for "Verified from orbit" (before and after satellite images).
//
// Run: npx tsx scripts/verify-next-orbit.ts
// No server, no browser and no network: reads the site file and images written by
// scripts/fetch-next-orbit.ts.

import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

const ROOT = path.join(__dirname, "..");
const publicFile = (web: string) => path.join(ROOT, "public", web);

async function main() {
  const orbit = await import("../lib/next/orbit");
  const id = orbit.DEFAULT_ORBIT_SITE;

  console.log("\nSite file");
  const raw = JSON.parse(await fs.readFile(path.join(ROOT, "data", "next", "orbit", `${id}.json`), "utf8"));
  const site = orbit.orbitSite(id)!;
  check("the site file loads and is the one the panel uses", !!site && site.id === id && JSON.stringify(site) === JSON.stringify(raw));
  check("an unknown site gives nothing rather than a guess", orbit.orbitSite("nowhere") === null && orbit.siteProblems(null).length > 0);
  check("the file passes the panel's own checks", orbit.siteProblems(site).length === 0, orbit.siteProblems(site).join("; "));
  check("it names its image source", /^https:\/\//.test(site.source.url) && /^https:\/\//.test(site.source.service) && site.source.name.length > 5);
  check("it names the licence and where the terms are", site.licence.name.length > 3 && /^https:\/\//.test(site.licence.url) && /^https:\/\//.test(site.licence.termsUrl) && site.licence.note.length > 10);
  check("the attribution names the provider and the licence", site.attribution.includes("EOX") && site.attribution.includes(site.licence.name) && site.attribution.includes(site.before.attribution) && site.attribution.includes(site.after.attribution));
  check("both images have a year, in order", Number.isInteger(site.before.year) && Number.isInteger(site.after.year) && site.before.year < site.after.year, `${site.before.year} to ${site.after.year}`);
  check("each image's attribution names its own year", site.before.attribution.includes(String(site.before.year)) && site.after.attribution.includes(String(site.after.year)));
  check("the fetch date is recorded", !Number.isNaN(Date.parse(site.fetchedAt)));
  check("both request URLs are stored and cover the same box", site.before.requestUrl.startsWith(site.source.service) && new URL(site.before.requestUrl).searchParams.get("bbox") === new URL(site.after.requestUrl).searchParams.get("bbox"));
  check("the box is a real place in Singapore", site.bounds.west < site.bounds.east && site.bounds.south < site.bounds.north && site.bounds.west > 103.6 && site.bounds.east < 104.1 && site.bounds.south > 1.15 && site.bounds.north < 1.48);
  check("site facts have a source link and an access date", site.facts.statements.length > 0 && /^https:\/\//.test(site.facts.sourceUrl) && /^\d{4}-\d{2}-\d{2}$/.test(site.facts.accessedAt) && site.facts.sourceTitle.length > 5);

  console.log("\nImages");
  const [b, a, m] = await Promise.all([site.before.file, site.after.file, site.change.maskFile].map((f) => sharp(publicFile(f)).metadata().catch(() => null)));
  check("both image files exist", !!b && !!a);
  check("the two images have equal dimensions", !!b && !!a && b.width === a.width && b.height === a.height, `${b?.width}x${b?.height} and ${a?.width}x${a?.height}`);
  check("the dimensions match the site file", !!b && b.width === site.image.widthPx && b.height === site.image.heightPx);
  check("the change outline has the same dimensions", !!m && m.width === site.image.widthPx && m.height === site.image.heightPx && m.hasAlpha === true);
  check("pixels are about 10 m", site.image.pixelSizeM > 9 && site.image.pixelSizeM < 11, `${site.image.pixelSizeM} m`);
  const stats = async (f: string) => (await sharp(publicFile(f)).stats()).channels.slice(0, 3).map((c) => c.stdev);
  const [sb, sa] = [await stats(site.before.file), await stats(site.after.file)];
  check("neither image is blank", sb.every((s) => s > 3) && sa.every((s) => s > 3), `${sb.map((s) => s.toFixed(1))} / ${sa.map((s) => s.toFixed(1))}`);
  const maskAlpha = await sharp(publicFile(site.change.maskFile)).ensureAlpha().extractChannel(3).raw().toBuffer();
  let maskPx = 0;
  for (const v of maskAlpha) if (v > 0) maskPx++;
  check("the outline image marks exactly the changed pixels in the file", maskPx === site.change.changedPx, `${maskPx} and ${site.change.changedPx}`);

  console.log("\nChanged area");
  const ha = orbit.changedAreaHa(site), total = orbit.imageAreaHa(site);
  check("changed area is positive", ha > 0, `${ha.toFixed(2)} ha`);
  check("changed area is smaller than the image", ha < total, `${ha.toFixed(2)} of ${total.toFixed(2)} ha`);
  check("the stored figure agrees with pixels times pixel size", Math.abs(ha - site.change.changedAreaHa) < 0.05 && Math.abs(total - site.change.imageAreaHa) < 0.05);
  check("it is labelled as modelled from the image difference", site.change.basis === "modelled, from image difference");
  check("patches add up to the total and none is a speck", site.change.regions.reduce((s, r) => s + r.px, 0) === site.change.changedPx && site.change.regions.every((r) => r.px >= site.change.minRegionPx));
  check("the method states its threshold and speck size", site.change.method.includes(String(site.change.threshold)) && site.change.method.includes(String(site.change.minRegionPx)));
  check("bad numbers give zero, not a made-up area", orbit.changedAreaHa({ ...site, change: { ...site.change, changedPx: NaN } }) === 0);

  console.log("\nWords");
  const line = orbit.summaryLine(site);
  const allowed = new Set([String(site.before.year), String(site.after.year), (Math.round(ha * 10) / 10).toFixed(1), (Math.round(total * 10) / 10).toFixed(1)]);
  const numbers = line.match(/\d+(?:\.\d+)?/g) ?? [];
  check("the summary line uses only numbers from the file", numbers.length === 4 && numbers.every((n) => allowed.has(n)), line);
  check("the summary line carries the basis label", line.includes(site.change.basis));
  check("the summary line is the same every time", orbit.summaryLine(site) === line);
  const limits = orbit.ORBIT_LIMITS.join(" ");
  check("limits cover pixel size, cloud and season, and not a survey", /10 metres/.test(limits) && /cloud/i.test(limits) && /season/i.test(limits) && /not a survey/.test(limits));
  check("plain wording: no em dashes", ![line, limits, JSON.stringify(site)].join(" ").includes("\u2014"));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
