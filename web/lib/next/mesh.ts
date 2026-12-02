// Plain-data triangle meshes (metres; +X east, +Y north/forward, +Z up; base at z = 0).
// No WebGL types here on purpose: the same data feeds the deck.gl scene (wrapped in a luma
// Geometry on the client) and the GLB exporter for AR (Node).

export type V3 = [number, number, number];

export class MeshData {
  p: number[] = [];
  n: number[] = [];
  c: number[] = [];

  get triangles() {
    return this.p.length / 9;
  }

  face(points: V3[], color: V3) {
    const a = points[0], b = points[1], c = points[2];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(n[0], n[1], n[2]);
    if (len < 1e-9) return;
    for (let i = 1; i < points.length - 1; i++)
      for (const q of [points[0], points[i], points[i + 1]]) {
        this.p.push(q[0], q[1], q[2]);
        this.n.push(n[0] / len, n[1] / len, n[2] / len);
        this.c.push(color[0], color[1], color[2]);
      }
  }

  /** Axis-aligned box centred on (x, y), base at z, size w (x) × l (y) × h (z). */
  box(x: number, y: number, z: number, w: number, l: number, h: number, color: V3) {
    const a = x - w / 2, b = x + w / 2, c = y - l / 2, d = y + l / 2, e = z + h;
    this.face([[a, c, e], [b, c, e], [b, d, e], [a, d, e]], color);
    this.face([[a, d, z], [b, d, z], [b, c, z], [a, c, z]], color);
    this.face([[b, c, z], [b, d, z], [b, d, e], [b, c, e]], color);
    this.face([[a, d, z], [a, c, z], [a, c, e], [a, d, e]], color);
    this.face([[b, d, z], [a, d, z], [a, d, e], [b, d, e]], color);
    this.face([[a, c, z], [b, c, z], [b, c, e], [a, c, e]], color);
  }

  /** Vertical prism with `sides` sides: radius r0 at z0, r1 at z1 (r1 = 0 makes a cone). */
  prism(x: number, y: number, z0: number, z1: number, r0: number, r1: number, sides: number, color: V3, cap = true) {
    const ring = (r: number, z: number): V3[] =>
      Array.from({ length: sides }, (_, i) => {
        const t = (i / sides) * Math.PI * 2;
        return [x + Math.cos(t) * r, y + Math.sin(t) * r, z] as V3;
      });
    const lo = ring(r0, z0), hi = ring(Math.max(r1, 1e-4), z1);
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      this.face([lo[i], lo[j], hi[j], hi[i]], color);
    }
    if (cap && r1 > 1e-3) this.face(hi, color);
    if (cap) this.face([...lo].reverse(), color);
  }

  /** A sloped quad (e.g. a tilted solar panel or roof plane). */
  quad(a: V3, b: V3, c: V3, d: V3, color: V3, twoSided = true) {
    this.face([a, b, c, d], color);
    if (twoSided) this.face([d, c, b, a], color);
  }

  /** Append another mesh, rotated by `yawDeg` (clockwise from north), scaled and moved. */
  add(m: MeshData, dx = 0, dy = 0, dz = 0, yawDeg = 0, s: V3 = [1, 1, 1]) {
    const t = (-yawDeg * Math.PI) / 180;
    const cs = Math.cos(t), sn = Math.sin(t);
    for (let i = 0; i < m.p.length; i += 3) {
      const x = m.p[i] * s[0], y = m.p[i + 1] * s[1], z = m.p[i + 2] * s[2];
      this.p.push(x * cs - y * sn + dx, x * sn + y * cs + dy, z + dz);
      const nx = m.n[i], ny = m.n[i + 1];
      this.n.push(nx * cs - ny * sn, nx * sn + ny * cs, m.n[i + 2]);
      this.c.push(m.c[i], m.c[i + 1], m.c[i + 2]);
    }
  }

  bounds(): { min: V3; max: V3 } {
    const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.p.length; i += 3)
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], this.p[i + k]);
        max[k] = Math.max(max[k], this.p[i + k]);
      }
    return { min, max };
  }
}
