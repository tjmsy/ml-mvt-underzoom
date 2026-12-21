import polygonClipping from "polygon-clipping";
import type { MultiPolygon } from "polygon-clipping";
import { normalizeRing, type TilePoint } from "./tile-clip.js";

export type InternalSeams = {
  x: number[];
  y: number[];
};

/** Internal merge seam coordinates in parent tile space (not parent exterior). */
export function internalSeamLines(
  scale: number,
  extent: number
): InternalSeams {
  const x: number[] = [];
  const y: number[] = [];
  if (scale <= 1) return { x, y };

  const cell = extent / scale;
  for (let k = 1; k < scale; k++) {
    const seam = k * cell;
    x.push(seam);
    y.push(seam);
  }
  return { x, y };
}

export type PolygonFeatureLike = {
  id?: number;
  geometry: TilePoint[][];
  properties: Record<string, unknown>;
  /** Child quadrant X in parent tile (0 .. scale-1). */
  relX: number;
  /** Child quadrant Y in parent tile (0 .. scale-1). */
  relY: number;
};

type Bbox = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

function signedArea(ring: TilePoint[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area;
}

/** MVT stores exterior rings and their holes consecutively. */
function ringsToMultiPolygon(rings: TilePoint[][]): MultiPolygon {
  const polygons: MultiPolygon = [];
  let exteriorSign = 0;
  for (const input of rings) {
    const ring = normalizeRing(input);
    const sign = Math.sign(signedArea(ring));
    if (!sign || ring.length < 3) continue;
    if (!exteriorSign) exteriorSign = sign;
    const coordinates = ring.map((p): [number, number] => [p.x, p.y]);
    if (sign === exteriorSign || polygons.length === 0) {
      polygons.push([coordinates]);
    } else {
      polygons[polygons.length - 1].push(coordinates);
    }
  }
  return polygons;
}

function multiPolygonToFeatures(
  multi: MultiPolygon,
  properties: Record<string, unknown>,
  relX: number,
  relY: number
): PolygonFeatureLike[] {
  const features: PolygonFeatureLike[] = [];
  for (const polygon of multi) {
    const rings = polygon.map((ring) =>
      ring.map((p) => ({ x: Math.round(p[0]), y: Math.round(p[1]) }))
    );
    if (rings.length > 0 && rings[0].length >= 3) {
      features.push({ geometry: rings, properties, relX, relY });
    }
  }
  return features;
}

function polygonBbox(geometry: TilePoint[][]): Bbox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const ring of geometry) {
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }

  return { minX, minY, maxX, maxY };
}

function propKey(properties: Record<string, unknown>): string {
  const keys = Object.keys(properties).sort();
  return JSON.stringify(keys.map((key) => [key, properties[key]]));
}

function spansOverlap(
  a: { min: number; max: number },
  b: { min: number; max: number }
): boolean {
  return a.min <= b.max && b.min <= a.max;
}

function verticalSeamSpan(
  ring: TilePoint[],
  seamX: number
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  let found = false;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a.x === seamX && b.x === seamX) {
      found = true;
      min = Math.min(min, a.y, b.y);
      max = Math.max(max, a.y, b.y);
    }
  }
  return found ? { min, max } : null;
}

function horizontalSeamSpan(
  ring: TilePoint[],
  seamY: number
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  let found = false;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a.y === seamY && b.y === seamY) {
      found = true;
      min = Math.min(min, a.x, b.x);
      max = Math.max(max, a.x, b.x);
    }
  }
  return found ? { min, max } : null;
}

function ringsOverlapOnVerticalSeam(
  geomA: TilePoint[][],
  geomB: TilePoint[][],
  seamX: number
): boolean {
  for (const ringA of geomA) {
    const spanA = verticalSeamSpan(ringA, seamX);
    if (!spanA) continue;
    for (const ringB of geomB) {
      const spanB = verticalSeamSpan(ringB, seamX);
      if (spanB && spansOverlap(spanA, spanB)) return true;
    }
  }
  return false;
}

function ringsOverlapOnHorizontalSeam(
  geomA: TilePoint[][],
  geomB: TilePoint[][],
  seamY: number
): boolean {
  for (const ringA of geomA) {
    const spanA = horizontalSeamSpan(ringA, seamY);
    if (!spanA) continue;
    for (const ringB of geomB) {
      const spanB = horizontalSeamSpan(ringB, seamY);
      if (spanB && spansOverlap(spanA, spanB)) return true;
    }
  }
  return false;
}

class UnionFind {
  private parent: number[];
  private size: number[];

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
    this.size = Array(size).fill(1);
  }

  find(i: number): number {
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]];
      i = this.parent[i];
    }
    return i;
  }

  union(i: number, j: number): void {
    const rootI = this.find(i);
    const rootJ = this.find(j);
    if (rootI === rootJ) return;
    const [larger, smaller] =
      this.size[rootI] >= this.size[rootJ] ? [rootI, rootJ] : [rootJ, rootI];
    this.parent[smaller] = larger;
    this.size[larger] += this.size[smaller];
  }
}

function pushBucket(
  buckets: Map<string, number[]>,
  key: string,
  index: number
): void {
  const bucket = buckets.get(key);
  if (bucket) bucket.push(index);
  else buckets.set(key, [index]);
}

/**
 * Union polygon halves that meet on an internal merge seam (same properties).
 * Only compares polygons on opposite sides of each seam — not O(n^2) over the layer.
 */
export function dissolvePolygonsAtSeams(
  features: PolygonFeatureLike[],
  scale: number,
  extent: number
): PolygonFeatureLike[] {
  if (features.length <= 1 || scale <= 1) return features;

  const bboxes = features.map((feature) => polygonBbox(feature.geometry));
  const keys = features.map((feature) => propKey(feature.properties));
  const uf = new UnionFind(features.length);
  const cell = extent / scale;
  let hasOverlap = false;

  for (const axis of ["x", "y"] as const) {
    const before = new Map<string, number[]>();
    const after = new Map<string, number[]>();
    for (let i = 0; i < features.length; i++) {
      const position = axis === "x" ? features[i].relX : features[i].relY;
      const min = axis === "x" ? bboxes[i].minX : bboxes[i].minY;
      const max = axis === "x" ? bboxes[i].maxX : bboxes[i].maxY;
      if (position > 0 && min === position * cell) {
        pushBucket(after, JSON.stringify([position, keys[i]]), i);
      }
      if (position < scale - 1 && max === (position + 1) * cell) {
        pushBucket(before, JSON.stringify([position + 1, keys[i]]), i);
      }
    }
    for (const [key, left] of before) {
      const right = after.get(key);
      if (!right) continue;
      const position =
        axis === "x" ? features[left[0]].relX : features[left[0]].relY;
      const seam = (position + 1) * cell;
      const overlaps =
        axis === "x"
          ? ringsOverlapOnVerticalSeam
          : ringsOverlapOnHorizontalSeam;
      for (const a of left) {
        for (const b of right) {
          if (overlaps(features[a].geometry, features[b].geometry, seam)) {
            uf.union(a, b);
            hasOverlap = true;
          }
        }
      }
    }
  }

  if (!hasOverlap) return features;

  const groups = new Map<number, number[]>();
  for (let i = 0; i < features.length; i++) {
    const root = uf.find(i);
    let group = groups.get(root);
    if (!group) {
      group = [];
      groups.set(root, group);
    }
    group.push(i);
  }

  const out: PolygonFeatureLike[] = [];
  for (const indices of groups.values()) {
    if (indices.length === 1) {
      out.push(features[indices[0]]);
      continue;
    }

    let merged = ringsToMultiPolygon(features[indices[0]].geometry);
    const relX = features[indices[0]].relX;
    const relY = features[indices[0]].relY;
    for (let k = 1; k < indices.length; k++) {
      merged = polygonClipping.union(
        merged,
        ringsToMultiPolygon(features[indices[k]].geometry)
      );
    }
    out.push(
      ...multiPolygonToFeatures(
        merged,
        features[indices[0]].properties,
        relX,
        relY
      ).map((feature) => ({ ...feature, id: features[indices[0]].id }))
    );
  }

  return out;
}
