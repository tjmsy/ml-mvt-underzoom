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

type SeamInterval = { index: number; min: number; max: number };

function seamIntervals(
  indices: number[],
  features: PolygonFeatureLike[],
  seam: number,
  axis: "x" | "y"
): SeamInterval[] {
  const span = axis === "x" ? verticalSeamSpan : horizontalSeamSpan;
  const intervals: SeamInterval[] = [];
  for (const index of indices) {
    for (const ring of features[index].geometry) {
      const range = span(ring, seam);
      if (range) intervals.push({ index, ...range });
    }
  }
  return intervals.sort((a, b) => a.min - b.min);
}

/** Compare only intervals that overlap along the same seam. */
function joinSeamIntervals(
  left: SeamInterval[],
  right: SeamInterval[],
  uf: UnionFind
): boolean {
  const active = new Set<SeamInterval>();
  let cursor = 0;
  let joined = false;
  for (const a of left) {
    while (cursor < right.length && right[cursor].min <= a.max) {
      active.add(right[cursor++]);
    }
    for (const b of active) {
      if (b.max < a.min) {
        active.delete(b);
      } else if (b.min <= a.max) {
        uf.union(a.index, b.index);
        joined = true;
      }
    }
  }
  return joined;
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

/** Balance unions so large groups do not repeatedly process the whole result. */
function unionGroup(
  features: PolygonFeatureLike[],
  indices: number[],
  start: number,
  end: number
): MultiPolygon {
  if (end - start === 1)
    return ringsToMultiPolygon(features[indices[start]].geometry);
  const middle = start + Math.floor((end - start) / 2);
  return polygonClipping.union(
    unionGroup(features, indices, start, middle),
    unionGroup(features, indices, middle, end)
  );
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

  const uf = new UnionFind(features.length);
  const cell = extent / scale;
  let hasOverlap = false;
  const buckets = {
    x: {
      before: new Map<string, number[]>(),
      after: new Map<string, number[]>(),
    },
    y: {
      before: new Map<string, number[]>(),
      after: new Map<string, number[]>(),
    },
  };
  for (let i = 0; i < features.length; i++) {
    const bbox = polygonBbox(features[i].geometry);
    let key: string | undefined;
    for (const axis of ["x", "y"] as const) {
      const position = axis === "x" ? features[i].relX : features[i].relY;
      const min = axis === "x" ? bbox.minX : bbox.minY;
      const max = axis === "x" ? bbox.maxX : bbox.maxY;
      if (position > 0 && min === position * cell) {
        key ??= propKey(features[i].properties);
        pushBucket(buckets[axis].after, JSON.stringify([position, key]), i);
      }
      if (position < scale - 1 && max === (position + 1) * cell) {
        key ??= propKey(features[i].properties);
        pushBucket(
          buckets[axis].before,
          JSON.stringify([position + 1, key]),
          i
        );
      }
    }
  }
  for (const axis of ["x", "y"] as const) {
    const { before, after } = buckets[axis];
    for (const [key, left] of before) {
      const right = after.get(key);
      if (!right) continue;
      const position =
        axis === "x" ? features[left[0]].relX : features[left[0]].relY;
      const seam = (position + 1) * cell;
      const leftIntervals = seamIntervals(left, features, seam, axis);
      const rightIntervals = seamIntervals(right, features, seam, axis);
      if (joinSeamIntervals(leftIntervals, rightIntervals, uf))
        hasOverlap = true;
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

    const merged = unionGroup(features, indices, 0, indices.length);
    const relX = features[indices[0]].relX;
    const relY = features[indices[0]].relY;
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
