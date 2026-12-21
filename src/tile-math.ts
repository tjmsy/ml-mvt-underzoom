import type { Bbox, TileCoord } from "./types.js";

/** Validate XYZ coordinates before allocating or requesting tiles. */
export function validateTileCoord({ z, x, y }: TileCoord): void {
  validateZoom(z);
  const size = 2 ** z;
  if (![x, y].every((v) => Number.isSafeInteger(v) && v >= 0 && v < size)) {
    throw new RangeError(`Invalid tile coordinate: ${z}/${x}/${y}`);
  }
}

export function validateZoom(z: number): void {
  if (!Number.isInteger(z) || z < 0 || z > 52) {
    throw new RangeError(`Zoom must be an integer between 0 and 52: ${z}`);
  }
}

function tileYToLat(yFraction: number): number {
  const n = Math.PI - 2 * Math.PI * yFraction;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/** XYZ tile to WGS84 bbox [west, south, east, north]. */
export function tileToBbox(z: number, x: number, y: number): Bbox {
  const n = 2 ** z;
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const north = tileYToLat(y / n);
  const south = tileYToLat((y + 1) / n);
  return [west, south, east, north];
}

/** Child tiles at `childZ` that cover parent tile `(parentZ, parentX, parentY)`. */
export function childTilesForParent(
  parentZ: number,
  parentX: number,
  parentY: number,
  childZ: number
): TileCoord[] {
  return Array.from(
    iterateChildTilesForParent(parentZ, parentX, parentY, childZ)
  );
}

/** Iterate without allocating an array of all child coordinates. */
export function* iterateChildTilesForParent(
  parentZ: number,
  parentX: number,
  parentY: number,
  childZ: number
): Generator<TileCoord, void> {
  validateTileCoord({ z: parentZ, x: parentX, y: parentY });
  validateZoom(childZ);
  if (childZ < parentZ) {
    throw new Error(`childZ (${childZ}) must be >= parentZ (${parentZ})`);
  }
  const delta = childZ - parentZ;
  const scale = 2 ** delta;
  if (scale * scale > 0xffffffff) {
    throw new RangeError("Too many child tiles for a JavaScript array");
  }
  const minX = parentX * scale;
  const minY = parentY * scale;
  for (let dx = 0; dx < scale; dx++) {
    for (let dy = 0; dy < scale; dy++) {
      yield { z: childZ, x: minX + dx, y: minY + dy };
    }
  }
}

export function tileKey(tile: TileCoord): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}
