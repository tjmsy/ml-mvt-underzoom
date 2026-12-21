import { toOwnedUint8Array } from "./buffer.js";
import { DEFAULT_MVT_BUFFER, DEFAULT_MVT_EXTENT } from "./mvt-constants.js";
import { createMvtMerger, type ChildMvtTile } from "./merge-child-mvt.js";
import {
  iterateChildTilesForParent,
  validateTileCoord,
  validateZoom,
} from "./tile-math.js";
import type { BuildUnderzoomMvtOptions, TileCoord } from "./types.js";
import { waitForRead } from "./wait-for-read.js";

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

/**
 * Build an MVT for display zoom `z` by merging source tiles at `sourceZoom`.
 * At `z === sourceZoom` the source tile is passed through.
 */
export async function buildUnderzoomMvt(
  options: BuildUnderzoomMvtOptions
): Promise<Uint8Array<ArrayBuffer>> {
  const {
    z,
    x,
    y,
    sourceZoom,
    readTile,
    sourceLayers,
    extent = DEFAULT_MVT_EXTENT,
    buffer = DEFAULT_MVT_BUFFER,
    dissolveSeams,
    dissolveSeamsLayers,
    signal,
    onTileError,
    maxConcurrentReads = 8,
  } = options;

  throwIfAborted(signal);
  validateTileCoord({ z, x, y });
  validateZoom(sourceZoom);
  if (!Number.isSafeInteger(maxConcurrentReads) || maxConcurrentReads < 1) {
    throw new RangeError("maxConcurrentReads must be a positive safe integer");
  }

  if (z > sourceZoom) {
    throw new Error(
      `display zoom ${z} is above sourceZoom ${sourceZoom}; overzoom is handled by MapLibre`
    );
  }

  if (z === sourceZoom) {
    try {
      const passthrough = await waitForRead(readTile(z, x, y, signal), signal);
      throwIfAborted(signal);
      return passthrough == null
        ? new Uint8Array(0)
        : toOwnedUint8Array(passthrough);
    } catch (error) {
      throwIfAborted(signal);
      throw error;
    }
  }

  const scale = 2 ** (sourceZoom - z);
  const merger = createMvtMerger({
    displayZ: z,
    sourceZoom,
    sourceLayers,
    extent,
    buffer,
    dissolveSeams,
    dissolveSeamsLayers,
    onTileError,
  });

  const children = iterateChildTilesForParent(z, x, y, sourceZoom);
  const childReads = new AbortController();
  const pending: Array<Promise<ChildMvtTile> | undefined> = [];
  let nextToMerge = 0;
  let nextToRead = 0;
  let failure: { error: unknown } | undefined;

  function stopReads(error: unknown): void {
    if (failure) return;
    failure = { error };
    childReads.abort();
  }

  const onAbort = () => stopReads(new DOMException("Aborted", "AbortError"));
  signal?.addEventListener("abort", onAbort, { once: true });

  async function readChild(child: TileCoord): Promise<ChildMvtTile> {
    throwIfAborted(signal);
    const raw = await readTile(child.z, child.x, child.y, childReads.signal);
    throwIfAborted(signal);
    return {
      coord: child,
      relX: child.x - x * scale,
      relY: child.y - y * scale,
      buffer: raw,
    };
  }
  function prefetch(): boolean {
    if (failure) throw failure.error;
    const next = children.next();
    if (next.done) return false;
    const request = readChild(next.value);
    // A later read can fail while the merger waits on the first one.
    void request.catch(stopReads);
    pending[nextToRead % maxConcurrentReads] = request;
    nextToRead++;
    return true;
  }
  try {
    while (nextToRead < maxConcurrentReads && prefetch()) {
      // Fill the bounded prefetch window.
    }
    while (nextToMerge < nextToRead) {
      const slot = nextToMerge % maxConcurrentReads;
      const child = await waitForRead(pending[slot]!, childReads.signal);
      pending[slot] = undefined;
      nextToMerge++;
      throwIfAborted(signal);
      prefetch();
      merger.add(child);
    }
    throwIfAborted(signal);
    return merger.finish();
  } catch (error) {
    // The controller interrupts the wait, but callers receive the original failure.
    const originalError =
      failure && error === childReads.signal.reason ? failure.error : error;
    childReads.abort();
    throw originalError;
  } finally {
    pending.length = 0;
    signal?.removeEventListener("abort", onAbort);
  }
}
