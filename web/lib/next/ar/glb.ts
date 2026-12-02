// Dependency-free binary glTF 2.0 (GLB) writer for the AR export.
//
// Input: named MeshData parts (metres; +X east, +Y north, +Z up; flat per-face colours).
// Output: one GLB, Y-up right-handed as glTF requires: (x_east, y_north, z_up) -> (x, z_up, -y_north).
//
// Colour: phones turn the GLB into USDZ for iOS Quick Look, and that conversion does not reliably
// carry vertex colours (COLOR_0). So colours are baked into at most `maxMaterials` plain materials
// (baseColorFactor) and triangles are grouped by material. Similar colours are merged.
//
// Size: vertices are welded per face (same position + normal) and indexed with uint16, which is
// about 54 bytes per triangle for box-like geometry instead of 72 non-indexed.
//
// Deterministic: the same parts always give the same bytes (no timestamps, stable ordering).

import type { MeshData } from "../mesh";

export interface GlbPart {
  name: string;
  mesh: MeshData;
  /** Stored on the glTF node (for tools and tests). */
  extras?: Record<string, unknown>;
}

export interface GlbOptions {
  /** Uniform multiplier applied to every position (e.g. 1/500 for a 1:500 table model). */
  scale?: number;
  /** Upper bound on materials (default 12). */
  maxMaterials?: number;
}

export interface GlbResult {
  glb: Uint8Array;
  triangles: number;
  vertices: number;
  materials: number;
  /** Bounds in glTF axes and model units (after scaling). Infinity when there is no geometry. */
  min: [number, number, number];
  max: [number, number, number];
}

const MAX_CHUNK_VERTS = 65_535; // uint16 indices; 65535 itself is reserved (primitive restart)
const ARRAY_BUFFER = 34962, ELEMENT_ARRAY_BUFFER = 34963;
const FLOAT = 5126, UNSIGNED_SHORT = 5123;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const srgbToLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const round = (v: number, d = 4) => Number(v.toFixed(d));
const hex2 = (v: number) => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0");

/** Exact size of the geometry payload for a welded, uint16-indexed primitive. */
export function geometryBytes(vertices: number, triangles: number): number {
  return vertices * 24 + Math.ceil((triangles * 6) / 4) * 4;
}

interface Cluster {
  r: number; g: number; b: number; // weighted sums
  w: number;
  keys: number[];
}

/**
 * Reduce the colours in use to at most `max`, merging the most similar first. Weights are surface
 * areas, so a big surface keeps its colour when a small detail is merged into it.
 */
function buildPalette(weights: Map<number, number>, max: number): { colours: [number, number, number][]; lookup: Map<number, number> } {
  let keys = [...weights.keys()].sort((a, b) => a - b);
  let clusters: Cluster[];
  if (keys.length > 256) {
    // Far more colours than expected: coarsen to 4 bits per channel before merging.
    const coarse = new Map<number, Cluster>();
    for (const k of keys) {
      const ck = k & 0xf0f0f0;
      const w = Math.max(weights.get(k) ?? 0, 1e-9);
      const c = coarse.get(ck) ?? { r: 0, g: 0, b: 0, w: 0, keys: [] };
      c.r += ((k >> 16) & 255) * w; c.g += ((k >> 8) & 255) * w; c.b += (k & 255) * w; c.w += w; c.keys.push(k);
      coarse.set(ck, c);
    }
    keys = [...coarse.keys()].sort((a, b) => a - b);
    clusters = keys.map((k) => coarse.get(k)!);
  } else {
    clusters = keys.map((k) => {
      const w = Math.max(weights.get(k) ?? 0, 1e-9);
      return { r: ((k >> 16) & 255) * w, g: ((k >> 8) & 255) * w, b: (k & 255) * w, w, keys: [k] };
    });
  }
  while (clusters.length > Math.max(1, max)) {
    let bi = 0, bj = 1, best = Infinity;
    for (let i = 0; i < clusters.length; i++)
      for (let j = i + 1; j < clusters.length; j++) {
        const a = clusters[i], b = clusters[j];
        const d2 = (a.r / a.w - b.r / b.w) ** 2 + (a.g / a.w - b.g / b.w) ** 2 + (a.b / a.w - b.b / b.w) ** 2;
        const cost = d2 * Math.sqrt((a.w * b.w) / (a.w + b.w));
        if (cost < best) { best = cost; bi = i; bj = j; }
      }
    const a = clusters[bi], b = clusters[bj];
    clusters[bi] = { r: a.r + b.r, g: a.g + b.g, b: a.b + b.b, w: a.w + b.w, keys: [...a.keys, ...b.keys] };
    clusters.splice(bj, 1);
  }
  const lookup = new Map<number, number>();
  const colours = clusters.map((c, i) => {
    for (const k of c.keys) lookup.set(k, i);
    return [Math.round(c.r / c.w) / 255, Math.round(c.g / c.w) / 255, Math.round(c.b / c.w) / 255] as [number, number, number];
  });
  return { colours, lookup };
}

const colourKey = (c: number[], i: number) =>
  (Math.round(clamp01(c[i]) * 255) << 16) | (Math.round(clamp01(c[i + 1]) * 255) << 8) | Math.round(clamp01(c[i + 2]) * 255);

interface Chunk {
  material: number;
  pos: Float32Array;
  nrm: Float32Array;
  idx: Uint16Array;
  min: [number, number, number];
  max: [number, number, number];
}

export function writeGlb(parts: GlbPart[], opts: GlbOptions = {}): GlbResult {
  const scale = opts.scale ?? 1;
  const live = parts.filter((p) => p.mesh.p.length >= 9);

  // 1. Palette, weighted by surface area.
  const weights = new Map<number, number>();
  for (const { mesh } of live) {
    const p = mesh.p;
    for (let t = 0; t < p.length; t += 9) {
      const ux = p[t + 3] - p[t], uy = p[t + 4] - p[t + 1], uz = p[t + 5] - p[t + 2];
      const vx = p[t + 6] - p[t], vy = p[t + 7] - p[t + 1], vz = p[t + 8] - p[t + 2];
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
      const k = colourKey(mesh.c, t);
      weights.set(k, (weights.get(k) ?? 0) + area);
    }
  }
  const { colours, lookup } = buildPalette(weights, opts.maxMaterials ?? 12);

  // 2. Per part and material: weld vertices, split into uint16-indexable chunks.
  const f32 = new Float32Array(6), i32 = new Int32Array(f32.buffer);
  const gMin: [number, number, number] = [Infinity, Infinity, Infinity], gMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let triangles = 0, vertices = 0;

  const partChunks = live.map(({ mesh }) => {
    const byMat: number[][] = colours.map(() => []);
    for (let t = 0; t < mesh.p.length; t += 9) byMat[lookup.get(colourKey(mesh.c, t)) ?? 0].push(t);
    const chunks: Chunk[] = [];
    byMat.forEach((tris, material) => {
      if (!tris.length) return;
      let pos: number[] = [], nrm: number[] = [], idx: number[] = [];
      let seen = new Map<string, number>();
      const flush = () => {
        if (!idx.length) return;
        const P = new Float32Array(pos);
        const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < P.length; i += 3)
          for (let k = 0; k < 3; k++) {
            if (P[i + k] < min[k]) min[k] = P[i + k];
            if (P[i + k] > max[k]) max[k] = P[i + k];
          }
        for (let k = 0; k < 3; k++) {
          gMin[k] = Math.min(gMin[k], min[k]);
          gMax[k] = Math.max(gMax[k], max[k]);
        }
        chunks.push({ material, pos: P, nrm: new Float32Array(nrm), idx: new Uint16Array(idx), min, max });
        triangles += idx.length / 3;
        vertices += P.length / 3;
        pos = []; nrm = []; idx = []; seen = new Map();
      };
      for (const t of tris) {
        if (seen.size + 3 > MAX_CHUNK_VERTS) flush();
        for (let v = 0; v < 3; v++) {
          const o = t + v * 3;
          // Z-up -> Y-up: (x, y, z) -> (x, z, -y).
          let nx = mesh.n[o], ny = mesh.n[o + 2], nz = -mesh.n[o + 1];
          const len = Math.hypot(nx, ny, nz);
          if (len > 1e-9) { nx /= len; ny /= len; nz /= len; } else { nx = 0; ny = 1; nz = 0; }
          f32[0] = mesh.p[o] * scale; f32[1] = mesh.p[o + 2] * scale; f32[2] = -mesh.p[o + 1] * scale;
          f32[3] = nx; f32[4] = ny; f32[5] = nz;
          for (let k = 0; k < 6; k++) if (f32[k] === 0) f32[k] = 0; // -0 -> +0
          const key = `${i32[0]},${i32[1]},${i32[2]},${i32[3]},${i32[4]},${i32[5]}`;
          let at = seen.get(key);
          if (at === undefined) {
            at = seen.size;
            seen.set(key, at);
            pos.push(f32[0], f32[1], f32[2]);
            nrm.push(f32[3], f32[4], f32[5]);
          }
          idx.push(at);
        }
      }
      flush();
    });
    return chunks;
  });

  // 3. Lay out the binary buffer and the JSON that describes it.
  const bufferViews: Record<string, unknown>[] = [], accessors: Record<string, unknown>[] = [];
  const blocks: { at: number; data: Uint8Array }[] = [];
  let offset = 0;
  const view = (data: Float32Array | Uint16Array, target: number) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    blocks.push({ at: offset, data: bytes });
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, target });
    offset += Math.ceil(bytes.byteLength / 4) * 4;
    return bufferViews.length - 1;
  };
  const usedMaterial = new Map<number, number>();
  const materialOrder: number[] = [];
  const materialIndex = (m: number) => {
    let at = usedMaterial.get(m);
    if (at === undefined) {
      at = materialOrder.length;
      usedMaterial.set(m, at);
      materialOrder.push(m);
    }
    return at;
  };

  const meshes = partChunks.map((chunks, i) => ({
    name: live[i].name,
    primitives: chunks.map((c) => {
      const count = c.pos.length / 3;
      accessors.push({ bufferView: view(c.pos, ARRAY_BUFFER), componentType: FLOAT, count, type: "VEC3", min: c.min, max: c.max });
      const POSITION = accessors.length - 1;
      accessors.push({ bufferView: view(c.nrm, ARRAY_BUFFER), componentType: FLOAT, count, type: "VEC3" });
      const NORMAL = accessors.length - 1;
      accessors.push({ bufferView: view(c.idx, ELEMENT_ARRAY_BUFFER), componentType: UNSIGNED_SHORT, count: c.idx.length, type: "SCALAR" });
      return { attributes: { POSITION, NORMAL }, indices: accessors.length - 1, material: materialIndex(c.material), mode: 4 };
    }),
  }));

  const materials = materialOrder.map((m) => {
    const [r, g, b] = colours[m];
    return {
      name: `colour_${hex2(r)}${hex2(g)}${hex2(b)}`,
      pbrMetallicRoughness: { baseColorFactor: [round(srgbToLinear(r)), round(srgbToLinear(g)), round(srgbToLinear(b)), 1], metallicFactor: 0, roughnessFactor: 0.9 },
      doubleSided: true,
    };
  });

  const gltf: Record<string, unknown> = {
    asset: { version: "2.0", generator: "HELIOS AR Scan (block model)" },
    scene: 0,
    scenes: [{ name: "HELIOS plan", nodes: live.map((_, i) => i) }],
    nodes: live.map((p, i) => ({ name: p.name, mesh: i, ...(p.extras ? { extras: p.extras } : {}) })),
  };
  if (live.length) {
    gltf.meshes = meshes;
    gltf.materials = materials;
    gltf.accessors = accessors;
    gltf.bufferViews = bufferViews;
    gltf.buffers = [{ byteLength: offset }];
  }

  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonLen = Math.ceil(jsonRaw.byteLength / 4) * 4;
  const hasBin = offset > 0;
  const total = 12 + 8 + jsonLen + (hasBin ? 8 + offset : 0);
  const glb = new Uint8Array(total);
  const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  glb.set(jsonRaw, 20);
  glb.fill(0x20, 20 + jsonRaw.byteLength, 20 + jsonLen); // pad JSON with spaces
  if (hasBin) {
    const b0 = 20 + jsonLen;
    dv.setUint32(b0, offset, true);
    dv.setUint32(b0 + 4, 0x004e4942, true); // "BIN\0"
    for (const blk of blocks) glb.set(blk.data, b0 + 8 + blk.at); // gaps stay zero
  }

  return { glb, triangles, vertices, materials: materials.length, min: gMin, max: gMax };
}
