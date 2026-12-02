// earcut 2.x ships no types. Flat coordinate array in, triangle vertex indices out.
declare module "earcut" {
  export default function earcut(data: ArrayLike<number>, holeIndices?: ArrayLike<number> | null, dim?: number): number[];
}
