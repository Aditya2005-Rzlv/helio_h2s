// fetch-next-orbit.ts: before and after satellite images of one real built site, plus a change mask.
//
// Run: npx tsx scripts/fetch-next-orbit.ts
//
// Imagery: EOxCloudless yearly Sentinel-2 mosaics, read over the public WMS at tiles.maps.eox.at
// (no key). The 2018 to 2025 layers are CC BY-NC-SA 4.0: non-commercial use only, attribution
// required, share alike. Licence terms read from https://cloudless.eox.at/license-non-commercial.
// Site facts are checked against the source page at fetch time and stored with its URL and date.
//
// Writes:
//   public/next/orbit/<site-id>/before.png, after.png, change.png
//   data/next/orbit/<site-id>.json   (format: OrbitSite in lib/next/orbit.ts)
//
// Not implemented: reading single-date scenes from the Element84 Earth Search STAC API. Its
// images are cloud-optimised GeoTIFFs, which need a GeoTIFF reader this project does not have.

import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import type { OrbitSite, OrbitRegion } from "../lib/next/orbit";

const USER_AGENT = "Mozilla/5.0 (compatible; data-fetch-script/1.0)";
const WMS = "https://tiles.maps.eox.at/wms";
const LICENCE_PAGE = "https://cloudless.eox.at/license-non-commercial";
const ROOT = path.join(__dirname, "..");

const SITE = {
  id: "tengeh",
  name: "Tengeh Reservoir floating solar farm",
  place: "Tengeh Reservoir, Tuas, Singapore",
  bounds: { west: 103.6325, south: 1.3385, east: 103.6577, north: 1.36 },
  beforeYear: 2019,
  afterYear: 2023,
  factsPage: {
    title: "Western Water Catchment (Wikipedia), section on Tengeh Reservoir",
    url: "https://en.wikipedia.org/wiki/Western_Water_Catchment",
    rawUrl: "https://en.wikipedia.org/w/index.php?title=Western_Water_Catchment&action=raw",
    licence: "CC BY-SA 4.0",
  },
  // Each statement is kept only if its pattern is found in the page text fetched today.
  facts: [
    { text: "Floating solar panels were installed on Tengeh Reservoir.", pattern: /floating solar\]*\s*panels at Tengeh Reservoir/i },
    { text: "The facility is 60 MW.", pattern: /The 60 MW facility/ },
    { text: "It became operational in July 2021.", pattern: /became operational in July 2021/ },
    { text: "The Straits Times reported the opening on 14 July 2021 as Singapore's first large-scale floating solar farm.", pattern: /date=2021-07-14\s*\|title=Singapore's first large-scale solar floating farm opens at Tengeh Reservoir/ },
  ],
};

/** Mosaic pixel size requested, in Web Mercator metres (Sentinel-2 visible bands are 10 m). */
const MERCATOR_PX_M = 10;
/** Colour distance (0 to 441) above which a pixel counts as changed, after brightness matching. */
const THRESHOLD = 40;
/** Connected patches smaller than this many pixels are treated as specks and dropped. */
const MIN_REGION_PX = 30;

const R = 6378137;
const mercX = (lng: number) => (lng * Math.PI * R) / 180;
const mercY = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

/** Attribution text EOX requires for each mosaic year (from the licence page). */
const attributionFor = (year: number) =>
  `EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data ${year === 2018 ? "2017 & 2018" : year})`;

async function get(url: string): Promise<Response> {
  const r = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!r.ok) throw new Error(`${r.status} from ${url}`);
  return r;
}

interface Raw { data: Buffer; width: number; height: number }

async function mosaic(year: number, bbox: number[], width: number, height: number): Promise<{ url: string; raw: Raw }> {
  const q = new URLSearchParams({
    service: "WMS", version: "1.1.1", request: "GetMap", layers: `s2cloudless-${year}_3857`, styles: "",
    srs: "EPSG:3857", bbox: bbox.join(","), width: String(width), height: String(height), format: "image/png",
  });
  const url = `${WMS}?${q}`;
  const r = await get(url);
  const type = r.headers.get("content-type") ?? "";
  if (!type.startsWith("image/")) throw new Error(`The map service did not return an image for ${year} (${type}).`);
  const { data, info } = await sharp(Buffer.from(await r.arrayBuffer())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== width || info.height !== height || info.channels !== 3) throw new Error(`Unexpected image shape for ${year}.`);
  return { url, raw: { data, width, height } };
}

/** 3x3 mean, so a one-pixel shift between the two mosaics does not read as change. */
function smooth(img: Raw): Float32Array {
  const { data, width: w, height: h } = img, out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let s = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
      s += data[(yy * w + xx) * 3 + c];
      n++;
    }
    out[(y * w + x) * 3 + c] = s / n;
  }
  return out;
}

const meanBrightness = (px: Float32Array) => px.reduce((s, v) => s + v, 0) / px.length;

function changeMask(before: Raw, after: Raw) {
  const w = before.width, h = before.height;
  const a = smooth(before), b = smooth(after);
  const ma = meanBrightness(a), mb = meanBrightness(b);
  const gain = mb > 0 ? ma / mb : 1; // scale the later image to the earlier one's mean brightness
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const dr = a[i * 3] - b[i * 3] * gain, dg = a[i * 3 + 1] - b[i * 3 + 1] * gain, db = a[i * 3 + 2] - b[i * 3 + 2] * gain;
    if (Math.sqrt(dr * dr + dg * dg + db * db) > THRESHOLD) mask[i] = 1;
  }
  // Connected patches (4 neighbours); drop the small ones.
  const label = new Int32Array(w * h).fill(-1);
  const regions: { px: number; x0: number; y0: number; x1: number; y1: number }[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || label[start] !== -1) continue;
    const id = regions.length, members: number[] = [];
    const reg = { px: 0, x0: w, y0: h, x1: 0, y1: 0 };
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!, x = i % w, y = (i - x) / w;
      members.push(i);
      reg.px++;
      reg.x0 = Math.min(reg.x0, x); reg.x1 = Math.max(reg.x1, x);
      reg.y0 = Math.min(reg.y0, y); reg.y1 = Math.max(reg.y1, y);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j >= 0 && mask[j] && label[j] === -1) {
          label[j] = id;
          stack.push(j);
        }
      }
    }
    if (reg.px < MIN_REGION_PX) for (const i of members) mask[i] = 0;
    regions.push(reg);
  }
  const kept = regions.filter((r) => r.px >= MIN_REGION_PX).sort((p, q) => q.px - p.px);
  return { mask, regions: kept, gain };
}

/** Transparent image with the edge of each changed patch drawn in one colour. */
function outlinePng(mask: Uint8Array, w: number, h: number) {
  const rgba = Buffer.alloc(w * h * 4);
  const on = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h && mask[y * w + x] === 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!on(x, y)) continue;
    const edge = !on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1);
    const o = (y * w + x) * 4;
    rgba[o] = 255; rgba[o + 1] = 190; rgba[o + 2] = 30;
    rgba[o + 3] = edge ? 255 : 40;
  }
  return sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).png();
}

async function verifiedFacts() {
  const page = await (await get(SITE.factsPage.rawUrl)).text();
  const statements = SITE.facts.filter((f) => f.pattern.test(page)).map((f) => f.text);
  const missing = SITE.facts.filter((f) => !f.pattern.test(page)).map((f) => f.text);
  if (missing.length) console.warn(`Not found on the source page today, so left out:\n  ${missing.join("\n  ")}`);
  return statements;
}

async function licenceChecked(): Promise<boolean> {
  const text = (await (await get(LICENCE_PAGE)).text()).replace(/<[^>]*>/g, " ");
  return /2018 to 2025[\s\S]{0,200}Attribution-NonCommercial-ShareAlike 4\.0/.test(text);
}

async function main() {
  const b = SITE.bounds;
  const bbox = [mercX(b.west), mercY(b.south), mercX(b.east), mercY(b.north)].map((v) => Math.round(v));
  const width = Math.round((bbox[2] - bbox[0]) / MERCATOR_PX_M), height = Math.round((bbox[3] - bbox[1]) / MERCATOR_PX_M);
  // Web Mercator stretches distances by 1 / cos(latitude); undo that for ground size.
  const groundPxM = MERCATOR_PX_M * Math.cos((((b.south + b.north) / 2) * Math.PI) / 180);

  const licenceOk = await licenceChecked();
  if (!licenceOk) throw new Error(`The licence wording on ${LICENCE_PAGE} has changed. Read it again before using these images.`);

  const [before, after] = [await mosaic(SITE.beforeYear, bbox, width, height), await mosaic(SITE.afterYear, bbox, width, height)];
  const { mask, regions, gain } = changeMask(before.raw, after.raw);
  const changedPx = regions.reduce((s, r) => s + r.px, 0);
  const pxHa = (groundPxM * groundPxM) / 10_000;
  const statements = await verifiedFacts();

  const imgDir = path.join(ROOT, "public", "next", "orbit", SITE.id);
  const dataDir = path.join(ROOT, "data", "next", "orbit");
  await fs.mkdir(imgDir, { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  const png = (raw: Raw) => sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 3 } }).png();
  await png(before.raw).toFile(path.join(imgDir, "before.png"));
  await png(after.raw).toFile(path.join(imgDir, "after.png"));
  await outlinePng(mask, width, height).toFile(path.join(imgDir, "change.png"));

  const now = new Date().toISOString();
  const web = (f: string) => `/next/orbit/${SITE.id}/${f}`;
  const site: OrbitSite = {
    id: SITE.id,
    name: SITE.name,
    place: SITE.place,
    bounds: SITE.bounds,
    image: { widthPx: width, heightPx: height, pixelSizeM: +groundPxM.toFixed(3), projection: "EPSG:3857" },
    before: { file: web("before.png"), year: SITE.beforeYear, layer: `s2cloudless-${SITE.beforeYear}_3857`, attribution: attributionFor(SITE.beforeYear), requestUrl: before.url },
    after: { file: web("after.png"), year: SITE.afterYear, layer: `s2cloudless-${SITE.afterYear}_3857`, attribution: attributionFor(SITE.afterYear), requestUrl: after.url },
    dateNote: "Each image is a cloud-free mosaic built from many Sentinel-2 passes in that calendar year, so it has a year, not a single date.",
    source: { name: "EOxCloudless Sentinel-2 yearly mosaics (EOX IT Services GmbH)", url: "https://cloudless.eox.at", service: WMS },
    licence: {
      name: "CC BY-NC-SA 4.0",
      url: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
      termsUrl: LICENCE_PAGE,
      note: "Non-commercial use only, with attribution, shared under the same licence. Commercial use needs a paid licence from EOX.",
    },
    attribution: `Sentinel-2 cloudless by EOX, CC BY-NC-SA 4.0. ${attributionFor(SITE.beforeYear)}. ${attributionFor(SITE.afterYear)}.`,
    fetchedAt: now,
    facts: {
      statements,
      basis: "Each statement was found in the source page text when the images were fetched.",
      sourceTitle: SITE.factsPage.title,
      sourceUrl: SITE.factsPage.url,
      sourceLicence: SITE.factsPage.licence,
      accessedAt: now.slice(0, 10),
    },
    change: {
      basis: "modelled, from image difference",
      method: `Both images are smoothed over 3 by 3 pixels, the later one is scaled to the earlier one's mean brightness, and a pixel counts as changed when its colour distance is above ${THRESHOLD} on a 0 to 441 scale. Patches under ${MIN_REGION_PX} pixels are dropped.`,
      threshold: THRESHOLD,
      minRegionPx: MIN_REGION_PX,
      brightnessGain: +gain.toFixed(4),
      changedPx,
      changedAreaHa: +(changedPx * pxHa).toFixed(2),
      imageAreaHa: +(width * height * pxHa).toFixed(2),
      maskFile: web("change.png"),
      scope: "Everything that changed inside the frame is counted, not only the named site.",
      regions: regions.map((r): OrbitRegion => ({ areaHa: +(r.px * pxHa).toFixed(2), px: r.px, bboxPx: [r.x0, r.y0, r.x1, r.y1] })),
    },
  };
  await fs.writeFile(path.join(dataDir, `${SITE.id}.json`), JSON.stringify(site, null, 2) + "\n");
  console.log(`${SITE.name}: ${width} x ${height} px at ${site.image.pixelSizeM} m, ${SITE.beforeYear} and ${SITE.afterYear}.`);
  console.log(`Changed area ${site.change.changedAreaHa} ha of ${site.change.imageAreaHa} ha (${site.change.basis}), ${regions.length} patches.`);
  console.log(`Facts kept: ${statements.length} of ${SITE.facts.length}.`);
}

main().catch((e) => {
  console.error(`Could not fetch the satellite images: ${e instanceof Error ? e.message : e}`);
  console.error("Nothing was changed if the files above were not written. The panel reads data/next/orbit/<site-id>.json (see OrbitSite in lib/next/orbit.ts).");
  process.exitCode = 1;
});
