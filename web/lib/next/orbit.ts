// Verified from orbit: a before and after satellite view of one real built site.
// Pure helpers and types for the site file written by scripts/fetch-next-orbit.ts.
// Every number shown to the planner comes from that file; nothing is computed from guesswork here.

import tengeh from "@/data/next/orbit/tengeh.json";

export interface OrbitImage {
  /** Web path under public/. */
  file: string;
  year: number;
  layer: string;
  attribution: string;
  requestUrl: string;
}

export interface OrbitRegion {
  areaHa: number;
  px: number;
  /** [x0, y0, x1, y1] in image pixels, inclusive. */
  bboxPx: [number, number, number, number];
}

export interface OrbitSite {
  id: string;
  name: string;
  place: string;
  bounds: { west: number; south: number; east: number; north: number };
  image: { widthPx: number; heightPx: number; pixelSizeM: number; projection: string };
  before: OrbitImage;
  after: OrbitImage;
  dateNote: string;
  source: { name: string; url: string; service: string };
  licence: { name: string; url: string; termsUrl: string; note: string };
  attribution: string;
  fetchedAt: string;
  facts: {
    statements: string[];
    basis: string;
    sourceTitle: string;
    sourceUrl: string;
    sourceLicence: string;
    accessedAt: string;
  };
  change: {
    basis: "modelled, from image difference";
    method: string;
    threshold: number;
    minRegionPx: number;
    brightnessGain: number;
    changedPx: number;
    changedAreaHa: number;
    imageAreaHa: number;
    maskFile: string;
    scope: string;
    regions: OrbitRegion[];
  };
}

export const ORBIT_SITES: Record<string, OrbitSite> = { tengeh: tengeh as OrbitSite };
export const DEFAULT_ORBIT_SITE = "tengeh";
export const orbitSite = (id: string = DEFAULT_ORBIT_SITE): OrbitSite | null => ORBIT_SITES[id] ?? null;

/** Changed area in hectares, recomputed from the pixel count and pixel size in the file. */
export function changedAreaHa(site: OrbitSite): number {
  const px = site.change.changedPx, size = site.image.pixelSizeM;
  if (!Number.isFinite(px) || !Number.isFinite(size) || px < 0 || size <= 0) return 0;
  return (px * size * size) / 10_000;
}

export const imageAreaHa = (site: OrbitSite): number =>
  (site.image.widthPx * site.image.heightPx * site.image.pixelSizeM * site.image.pixelSizeM) / 10_000;

const one = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

/** One plain sentence. Uses only numbers that are in the site file. */
export function summaryLine(site: OrbitSite): string {
  return `Between ${site.before.year} and ${site.after.year}, about ${one(changedAreaHa(site))} hectares of this ${one(imageAreaHa(site))} hectare view changed (${site.change.basis}).`;
}

export const ORBIT_LIMITS: string[] = [
  "Each pixel covers about 10 metres of ground. That suits a solar field, a park or a large roof. A single tree, a bus stop or a footpath is too small to see.",
  "Cloud, haze, water colour and season can differ between the two images and show up as change.",
  "The outline marks everything that changed in the view, not only the named site.",
  "This is a visual comparison, not a survey. Do not use the area as a measured quantity.",
];

/** What the file must contain before the panel shows it. Returns a list of problems, empty when fine. */
export function siteProblems(site: OrbitSite | null | undefined): string[] {
  if (!site) return ["The site file is missing."];
  const out: string[] = [];
  if (!site.source?.url) out.push("No image source.");
  if (!site.licence?.name) out.push("No licence.");
  if (!site.attribution) out.push("No attribution.");
  if (!Number.isInteger(site.before?.year) || !Number.isInteger(site.after?.year)) out.push("Image years are missing.");
  else if (site.before.year >= site.after.year) out.push("The before image is not older than the after image.");
  if (!site.before?.file || !site.after?.file) out.push("An image file is missing.");
  if (!(site.image?.widthPx > 0 && site.image?.heightPx > 0 && site.image?.pixelSizeM > 0)) out.push("Image size is missing.");
  if (!site.facts?.sourceUrl || !site.facts?.accessedAt) out.push("Site facts have no source or access date.");
  return out;
}
