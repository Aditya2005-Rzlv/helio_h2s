// Procedural block models for planned changes (true scale, metres; +Y is the object's long/forward
// axis, base at z = 0). Plain data: used by the deck.gl scene and by the AR (GLB) exporter.
// These are schematic massing models, not architectural designs.

import { MeshData, type V3 } from "./mesh";

export type MeshKey =
  | "tree" | "canopy" | "solarCanopy" | "panelRow" | "charger" | "battery" | "busShelter" | "hub"
  | "station" | "planter" | "bridge" | "gantry" | "marker" | "farmPlot";

const TRUNK: V3 = [0.36, 0.25, 0.16], LEAF: V3 = [0.2, 0.55, 0.27], LEAF2: V3 = [0.27, 0.66, 0.33];
const STEEL: V3 = [0.62, 0.66, 0.71], WHITE: V3 = [0.93, 0.94, 0.95], DARK: V3 = [0.13, 0.15, 0.18];
const GLASS: V3 = [0.42, 0.62, 0.72], PV: V3 = [0.08, 0.17, 0.36], PV_LINE: V3 = [0.55, 0.62, 0.72];
const GREEN: V3 = [0.14, 0.72, 0.52], AMBER: V3 = [0.96, 0.72, 0.24], RED: V3 = [0.82, 0.16, 0.16];
const CONCRETE: V3 = [0.7, 0.71, 0.72], SOIL: V3 = [0.33, 0.24, 0.17], BLUE: V3 = [0.16, 0.42, 0.85];

/** Rain tree-like shade tree, about 9 m tall with a 7 m crown. Scale it down for a young tree. */
function tree(): MeshData {
  const m = new MeshData();
  m.prism(0, 0, 0, 3.6, 0.28, 0.2, 6, TRUNK);
  m.prism(0, 0, 3.0, 5.4, 2.2, 3.5, 8, LEAF, false);
  m.prism(0, 0, 5.4, 7.4, 3.5, 2.9, 8, LEAF2, false);
  m.prism(0, 0, 7.4, 9.0, 2.9, 0.9, 8, LEAF);
  return m;
}

/** One 6 m module of covered walkway, 3 m wide, 2.8 m clear height. */
function canopy(): MeshData {
  const m = new MeshData();
  for (const x of [-1.35, 1.35]) for (const y of [-2.7, 2.7]) m.box(x, y, 0, 0.14, 0.14, 2.8, STEEL);
  m.box(0, 0, 2.8, 3.3, 6.0, 0.14, WHITE);
  m.box(0, 0, 2.94, 2.9, 6.0, 0.05, STEEL);
  m.box(0, 0, 0, 2.6, 6.0, 0.04, CONCRETE);
  return m;
}

/** PV panel plane with frame lines, tilted `tilt` m across its width. */
function pvPlane(m: MeshData, w: number, l: number, z: number, tilt: number) {
  const a: V3 = [-w / 2, -l / 2, z], b: V3 = [w / 2, -l / 2, z + tilt], c: V3 = [w / 2, l / 2, z + tilt], d: V3 = [-w / 2, l / 2, z];
  m.quad(a, b, c, d, PV);
  const rows = Math.max(1, Math.round(l / 2)), cols = Math.max(1, Math.round(w / 1.1));
  for (let i = 1; i < rows; i++) {
    const y = -l / 2 + (i * l) / rows;
    m.quad([-w / 2, y - 0.03, z + 0.012], [w / 2, y - 0.03, z + tilt + 0.012], [w / 2, y + 0.03, z + tilt + 0.012], [-w / 2, y + 0.03, z + 0.012], PV_LINE, false);
  }
  for (let i = 1; i < cols; i++) {
    const t = i / cols, x = -w / 2 + t * w, zz = z + tilt * t + 0.012;
    m.quad([x - 0.03, -l / 2, zz], [x + 0.03, -l / 2, zz], [x + 0.03, l / 2, zz], [x - 0.03, l / 2, zz], PV_LINE, false);
  }
}

/** One 6 m module of solar canopy (5 m wide), panels on top. */
function solarCanopy(): MeshData {
  const m = new MeshData();
  for (const x of [-2.2, 2.2]) for (const y of [-2.7, 2.7]) m.box(x, y, 0, 0.16, 0.16, x < 0 ? 2.9 : 3.5, STEEL);
  pvPlane(m, 5.0, 6.0, 2.95, 0.6);
  return m;
}

/** A 6 × 2 m ground or roof-mounted panel row. */
function panelRow(): MeshData {
  const m = new MeshData();
  for (const y of [-2.4, 2.4]) {
    m.box(-0.7, y, 0, 0.08, 0.08, 0.5, STEEL);
    m.box(0.7, y, 0, 0.08, 0.08, 0.95, STEEL);
  }
  pvPlane(m, 2.0, 6.0, 0.5, 0.45);
  return m;
}

/** One charging bay: a pedestal charger and a marked 2.5 × 5 m bay. */
function charger(): MeshData {
  const m = new MeshData();
  m.box(0, 0, 0, 2.5, 5.0, 0.03, [0.08, 0.36, 0.42]);
  m.box(0, 0, 0.03, 2.2, 4.7, 0.01, [0.1, 0.46, 0.52]);
  m.box(0, 2.75, 0, 0.5, 0.32, 1.65, WHITE);
  m.box(0, 2.58, 0.95, 0.36, 0.03, 0.42, DARK);
  m.box(0, 2.75, 1.65, 0.54, 0.36, 0.08, GREEN);
  m.box(0.3, 2.6, 0.5, 0.06, 0.06, 0.7, DARK);
  return m;
}

/** A 20-foot battery container (about 6.1 × 2.4 × 2.6 m). */
function battery(): MeshData {
  const m = new MeshData();
  m.box(0, 0, 0, 2.7, 6.4, 0.15, CONCRETE);
  m.box(0, 0, 0.15, 2.44, 6.06, 2.6, WHITE);
  m.box(0, 0, 1.1, 2.46, 6.08, 0.25, GREEN);
  for (const y of [-2.2, -0.75, 0.75, 2.2]) m.box(1.23, y, 1.6, 0.03, 0.9, 0.8, DARK);
  m.box(0, 3.04, 0.4, 1.9, 0.03, 2.1, STEEL);
  return m;
}

/** A sheltered bus stop, about 9 × 2.4 m, with a pole sign. */
function busShelter(): MeshData {
  const m = new MeshData();
  m.box(0, 0, 0, 2.6, 9.4, 0.12, CONCRETE);
  for (const y of [-4.2, 0, 4.2]) m.box(-0.95, y, 0.12, 0.12, 0.12, 2.6, STEEL);
  m.box(-0.2, 0, 2.72, 2.4, 9.2, 0.12, [0.15, 0.5, 0.36]);
  m.box(-1.0, 0, 0.9, 0.04, 8.2, 1.5, GLASS);
  m.box(-0.55, 0, 0.5, 0.4, 5.0, 0.08, STEEL);
  m.box(1.0, 4.9, 0.12, 0.09, 0.09, 3.0, STEEL);
  m.box(1.0, 4.9, 2.5, 0.08, 0.6, 0.7, AMBER);
  return m;
}

/** A mobility hub: canopy, bike racks with shared bikes and an information totem (10 × 8 m). */
function hub(): MeshData {
  const m = new MeshData();
  m.box(0, 0, 0, 8, 10, 0.1, [0.78, 0.8, 0.8]);
  for (const x of [-3.6, 3.6]) for (const y of [-4.6, 4.6]) m.box(x, y, 0.1, 0.16, 0.16, 3.1, STEEL);
  m.box(0, 0, 3.2, 8.4, 10.4, 0.16, [0.2, 0.72, 0.64]);
  const bikes: V3[] = [[0.92, 0.3, 0.2], [0.2, 0.6, 0.9], [0.95, 0.75, 0.2]];
  for (let i = 0; i < 8; i++) {
    const y = -3.5 + i;
    m.box(-2.0, y, 0.1, 1.5, 0.06, 0.55, bikes[i % 3]);
    m.box(-2.55, y, 0.1, 0.5, 0.05, 0.62, DARK);
    m.box(-1.45, y, 0.1, 0.5, 0.05, 0.62, DARK);
    m.box(-2.0, y, 0.65, 0.3, 0.14, 0.3, bikes[i % 3]);
  }
  m.box(2.2, -2.5, 0.1, 0.6, 2.4, 0.45, STEEL);
  m.box(2.2, 1.2, 0.1, 0.6, 2.4, 0.45, STEEL);
  m.box(3.0, 4.2, 0.1, 0.5, 0.25, 2.4, DARK);
  m.box(3.0, 4.06, 1.3, 0.4, 0.03, 0.9, [0.3, 0.85, 0.75]);
  return m;
}

/** A schematic MRT station box: 80 × 24 m concourse with a curved roof and entrances. */
function station(): MeshData {
  const m = new MeshData();
  m.box(0, 0, 0, 24, 80, 6.5, [0.8, 0.81, 0.83]);
  m.box(12.02, 0, 2.6, 0.06, 74, 2.6, GLASS);
  m.box(-12.02, 0, 2.6, 0.06, 74, 2.6, GLASS);
  const n = 8;
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI, a1 = ((i + 1) / n) * Math.PI;
    const p = (a: number): [number, number] => [-Math.cos(a) * 13, 6.5 + Math.sin(a) * 4.5];
    const [x0, z0] = p(a0), [x1, z1] = p(a1);
    m.quad([x0, -41, z0], [x0, 41, z0], [x1, 41, z1], [x1, -41, z1], [0.86, 0.87, 0.89]);
  }
  m.box(0, 0, 6.5, 24.4, 80.4, 0.3, RED);
  for (const y of [-30, 30])
    for (const x of [-15.5, 15.5]) {
      m.box(x, y, 0, 6, 9, 3.4, [0.74, 0.76, 0.78]);
      m.box(x, y, 3.4, 6.6, 9.6, 0.25, RED);
    }
  m.box(17, 42, 0, 0.5, 0.5, 9, DARK);
  m.box(17, 42, 9, 2.6, 0.5, 2.6, RED);
  return m;
}

/** A street planter with a shrub (1.4 m square) — marks car-light streets. */
function planter(): MeshData {
  const m = new MeshData();
  m.box(0, 0, 0, 1.4, 1.4, 0.7, CONCRETE);
  m.box(0, 0, 0.7, 1.2, 1.2, 0.05, SOIL);
  m.prism(0, 0, 0.75, 1.7, 0.6, 0.35, 6, LEAF2);
  return m;
}

/** One 6 m module of an elevated link bridge: 3.2 m deck at 5.5 m, railings and a pier. */
function bridge(): MeshData {
  const m = new MeshData();
  m.box(0, 0, 5.2, 3.2, 6.0, 0.35, CONCRETE);
  for (const x of [-1.55, 1.55]) {
    m.box(x, 0, 5.55, 0.06, 6.0, 1.15, STEEL);
    m.box(x, 0, 6.7, 0.1, 6.0, 0.06, DARK);
  }
  m.box(0, 0, 0, 0.7, 0.7, 5.2, [0.62, 0.63, 0.65]);
  m.box(0, 0, 4.8, 2.4, 0.9, 0.4, [0.62, 0.63, 0.65]);
  return m;
}

/** A road-pricing gantry spanning about 14 m. */
function gantry(): MeshData {
  const m = new MeshData();
  for (const x of [-7, 7]) m.box(x, 0, 0, 0.5, 0.5, 6.4, STEEL);
  m.box(0, 0, 6.0, 14.5, 0.6, 0.6, STEEL);
  m.box(0, 0.05, 4.9, 6.5, 0.2, 1.1, BLUE);
  for (const x of [-4.5, -1.5, 1.5, 4.5]) m.box(x, 0, 6.6, 0.5, 0.7, 0.35, DARK);
  return m;
}

/** A slim marker post for a change with no specific object. */
function marker(): MeshData {
  const m = new MeshData();
  m.prism(0, 0, 0, 0.3, 1.2, 1.2, 8, DARK);
  m.prism(0, 0, 0.3, 7.0, 0.22, 0.14, 8, AMBER);
  m.prism(0, 0, 7.0, 8.2, 0.8, 0.0, 8, AMBER);
  return m;
}

/** One 10 × 12 m rooftop-farm module: three raised planter beds with crops, a small greenhouse and a water tank. */
function farmPlot(): MeshData {
  const m = new MeshData();
  const TIMBER: V3 = [0.55, 0.41, 0.27], GLAZE: V3 = [0.72, 0.86, 0.88];
  m.box(0, 0, 0, 10, 12, 0.06, [0.36, 0.38, 0.4]);
  // Raised beds, 1.2 m wide with 0.4 m paths, crops in alternating greens.
  [-4.0, -2.4, -0.8].forEach((x, bed) => {
    m.box(x, -1.2, 0.06, 1.2, 8.8, 0.5, TIMBER);
    m.box(x, -1.2, 0.56, 1.04, 8.64, 0.04, SOIL);
    for (let i = 0; i < 4; i++) m.box(x, -4.5 + i * 2.2, 0.6, 0.86, 1.8, 0.26, (i + bed) % 2 ? LEAF : LEAF2);
  });
  // Greenhouse: 3.8 × 9 m, 2.2 m to the eaves, 3.2 m ridge.
  const gx = 2.7, gy = -1.0, w = 1.9, l = 4.5, eave = 2.26, ridge = 3.26;
  m.box(gx, gy, 0.06, 3.8, 9.0, 2.2, GLASS);
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) m.box(gx + sx * w, gy + sy * l, 0.06, 0.1, 0.1, 2.2, STEEL);
  m.quad([gx - w, gy - l, eave], [gx, gy - l, ridge], [gx, gy + l, ridge], [gx - w, gy + l, eave], GLAZE);
  m.quad([gx, gy - l, ridge], [gx + w, gy - l, eave], [gx + w, gy + l, eave], [gx, gy + l, ridge], GLAZE);
  for (const sy of [-1, 1]) {
    const y = gy + sy * l;
    m.face([[gx - w, y, eave], [gx + w, y, eave], [gx, y, ridge]], GLASS);
    m.face([[gx, y, ridge], [gx + w, y, eave], [gx - w, y, eave]], GLASS);
  }
  m.box(gx, gy, ridge - 0.04, 0.1, 9.0, 0.08, STEEL);
  // Water tank and a packing bench.
  m.prism(-3.4, 4.9, 0.06, 1.7, 0.75, 0.75, 8, BLUE);
  m.box(2.7, 4.9, 0.06, 3.0, 1.0, 0.9, WHITE);
  return m;
}

const BUILDERS: Record<MeshKey, () => MeshData> = { tree, canopy, solarCanopy, panelRow, charger, battery, busShelter, hub, station, planter, bridge, gantry, marker, farmPlot };

const cache = new Map<MeshKey, MeshData>();

export function objectMesh(key: MeshKey): MeshData {
  let m = cache.get(key);
  if (!m) {
    m = BUILDERS[key]();
    cache.set(key, m);
  }
  return m;
}

export const MESH_KEYS = Object.keys(BUILDERS) as MeshKey[];

/** Footprint and height of each object in metres, measured from its mesh (for labels and tests). */
export function objectSize(key: MeshKey): { widthM: number; lengthM: number; heightM: number } {
  const { min, max } = objectMesh(key).bounds();
  return { widthM: +(max[0] - min[0]).toFixed(2), lengthM: +(max[1] - min[1]).toFixed(2), heightM: +(max[2] - min[2]).toFixed(2) };
}
