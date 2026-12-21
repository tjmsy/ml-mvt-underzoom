import { toOwnedUint8Array } from "./buffer.js";
import { DEFAULT_MVT_BUFFER, DEFAULT_MVT_EXTENT } from "./mvt-constants.js";
import { createMvtMerger, type ChildMvtTile } from "./merge-child-mvt.js";
import {
  iterateChildTilesForParent,
  validateTileCoord,
  validateZoom,
} from "./tile-math.js";
import type { BuildUnderzoomMvtOptions, TileCoord } from "./types.js";

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

async function readWithAbort<T>(
  request: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return request;
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    return await Promise.race([request, aborted]);
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Build an MVT for display zoom `z` by merging source tiles at `sourceZoom`.
 * When `z >= sourceZoom`, returns the source tile unchanged (pass-through).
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
    const passthrough = await readWithAbort(readTile(z, x, y, signal), signal);
    throwIfAborted(signal);
    if (passthrough == null) return new Uint8Array(0);
    return toOwnedUint8Array(passthrough);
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
  let head = 0;
  let tail = 0;
  let pendingCount = 0;
  let failure: { error: unknown } | undefined;
  let rejectWaiting: ((error: unknown) => void) | undefined;
  function fail(error: unknown): void {
    failure ??= { error };
    rejectWaiting?.(error);
  }
  function waitForChild(request: Promise<ChildMvtTile>): Promise<ChildMvtTile> {
    return new Promise((resolve, reject) => {
      if (failure) {
        reject(failure.error);
        return;
      }
      rejectWaiting = reject;
      void request.then(resolve, reject);
    });
  }
  const onAbort = () => {
    fail(new DOMException("Aborted", "AbortError"));
    childReads.abort();
  };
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
    const next = children.next();
    if (next.done) return false;
    const request = readChild(next.value);
    // A later request can fail before its turn in the ordered queue.
    void request.catch(fail);
    pending[tail] = request;
    tail = (tail + 1) % maxConcurrentReads;
    pendingCount++;
    return true;
  }
  try {
    while (pendingCount < maxConcurrentReads && prefetch()) {
      // Fill the bounded prefetch window.
    }
    while (pendingCount > 0) {
      const request = pending[head]!;
      pending[head] = undefined;
      head = (head + 1) % maxConcurrentReads;
      pendingCount--;
      const child = await waitForChild(request);
      rejectWaiting = undefined;
      throwIfAborted(signal);
      prefetch();
      merger.add(child);
    }
    throwIfAborted(signal);
    return merger.finish();
  } catch (error) {
    childReads.abort();
    throw error;
  } finally {
    rejectWaiting = undefined;
    pending.length = 0;
    signal?.removeEventListener("abort", onAbort);
  }
}
