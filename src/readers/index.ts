import { toArrayBuffer } from "../buffer.js";
import type {
  PmtilesArchive,
  TileReader,
  XyzTileReaderOptions,
} from "../types.js";
import { waitForRead } from "../wait-for-read.js";

export { sharedTileReader } from "./shared-tile-reader.js";

/** Build a TileReader from an XYZ URL template with `{z}` `{x}` `{y}` placeholders. */
export function xyzTileReader(options: XyzTileReaderOptions): TileReader {
  const fetchFn = options.fetch ?? globalThis.fetch;
  if (!fetchFn) {
    throw new Error(
      "xyzTileReader requires fetch (pass options.fetch in Node)"
    );
  }

  return async (z, x, y, signal) => {
    signal?.throwIfAborted();
    const url = options.urlTemplate
      .replaceAll("{z}", String(z))
      .replaceAll("{x}", String(x))
      .replaceAll("{y}", String(y));
    const response = await (signal ? fetchFn(url, { signal }) : fetchFn(url));
    signal?.throwIfAborted();
    if (response.status === 404 || response.status === 204) return null;
    if (!response.ok) {
      throw new Error(`Tile request failed (${response.status}): ${url}`);
    }
    const data = await response.arrayBuffer();
    signal?.throwIfAborted();
    return data;
  };
}

/** Build a TileReader from a PMTiles archive (`getZxy`). */
export function pmtilesTileReader(archive: PmtilesArchive): TileReader {
  return async (z, x, y, signal) => {
    signal?.throwIfAborted();
    const response = await (signal
      ? archive.getZxy(z, x, y, signal)
      : archive.getZxy(z, x, y));
    signal?.throwIfAborted();
    if (!response?.data) return null;
    return toArrayBuffer(response.data);
  };
}

/**
 * Wrap a TileReader with a per-instance in-memory cache keyed by `z/x/y`.
 * The cache owns the shared reads and leaves them running if a caller aborts.
 * Use `sharedTileReader` for cancellable sharing without retaining results.
 */
export function cachedTileReader(
  readTile: TileReader,
  maxEntries = 256
): TileReader {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError("maxEntries must be a positive safe integer");
  }
  const cache = new Map<string, ReturnType<TileReader>>();

  return (z, x, y, signal) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const key = `${z}/${x}/${y}`;
    let pending = cache.get(key);
    if (pending) {
      cache.delete(key);
      cache.set(key, pending);
      return waitForRead(pending, signal);
    }
    pending = readTile(z, x, y).catch((error: unknown) => {
      if (cache.get(key) === pending) cache.delete(key);
      throw error;
    });
    cache.set(key, pending);
    if (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return waitForRead(pending, signal);
  };
}
