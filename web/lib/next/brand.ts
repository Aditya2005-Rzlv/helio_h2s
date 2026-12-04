// The organisation HELIOS is being used by. Signing in as an organisation puts its name, mark and
// colour on the sign-in page, the guided run and the PowerPoint the decision brief exports, so the
// deck a planner leaves with carries their own identity. Pure data and storage helpers.

export interface Brand {
  id: string;
  /** Name as the organisation writes it. */
  name: string;
  /** Path of the mark under /public, or null for the product's own lettering. */
  logo: string | null;
  /** Accent colour, six hex digits without "#". */
  accent: string;
  /** One line under the name on the sign-in page. */
  line: string;
}

export const DEFAULT_BRAND: Brand = { id: "helios", name: "HELIOS", logo: null, accent: "FFD24A", line: "Planning and early warning for cities and districts" };

export const BRANDS: Brand[] = [
  { id: "forge", name: "Forge", logo: "/brands/forge.png", accent: "F97216", line: "Urban strategy team" },
  DEFAULT_BRAND,
];

export const BRAND_KEY = "helios-brand";

export const brandById = (id: unknown): Brand => BRANDS.find((b) => b.id === id) ?? DEFAULT_BRAND;

/** The organisation saved in this browser, or the product's own identity. */
export function readBrand(storage: Pick<Storage, "getItem"> | null | undefined): Brand {
  try {
    return brandById(storage?.getItem(BRAND_KEY));
  } catch {
    return DEFAULT_BRAND;
  }
}

export function saveBrand(storage: Pick<Storage, "setItem"> | null | undefined, id: string): Brand {
  const brand = brandById(id);
  try {
    storage?.setItem(BRAND_KEY, brand.id);
  } catch {
    // storage blocked: the page still shows the brand for this visit
  }
  return brand;
}
