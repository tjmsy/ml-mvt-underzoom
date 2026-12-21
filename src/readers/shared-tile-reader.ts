import type { TileReader } from "../types.js";

type ReadResult =
  { value: Awaited<ReturnType<TileReader>> } | { error: unknown };
type Listener = (result: ReadResult) => void;

type PendingRead = {
  controller: AbortController;
  listeners: Set<Listener>;
};

/**
 * Share reads of the same coordinate through this reader while they are pending.
 * Resolved buffers are shared and callers should treat them as read-only.
 */
export function sharedTileReader(readTile: TileReader): TileReader {
  const pending = new Map<string, PendingRead>();

  function startRead(
    key: string,
    z: number,
    x: number,
    y: number
  ): PendingRead {
    const controller = new AbortController();
    const entry: PendingRead = { controller, listeners: new Set() };
    pending.set(key, entry);

    const finish = (result: ReadResult) => {
      // A reader that ignored cancellation may finish after a replacement starts.
      if (pending.get(key) === entry) pending.delete(key);
      for (const listener of entry.listeners) listener(result);
      entry.listeners.clear();
    };
    void Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return readTile(z, x, y, controller.signal);
      })
      .then(
        (value) => finish({ value }),
        (error: unknown) => finish({ error })
      );
    return entry;
  }

  return async (z, x, y, signal) => {
    signal?.throwIfAborted();
    const key = `${z}/${x}/${y}`;
    const entry = pending.get(key) ?? startRead(key, z, x, y);
    return new Promise((resolve, reject) => {
      const listener: Listener = (result) => {
        signal?.removeEventListener("abort", onAbort);
        if ("error" in result) reject(result.error);
        else resolve(result.value);
      };
      const onAbort = () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0 && pending.get(key) === entry) {
          pending.delete(key);
          entry.controller.abort();
        }
        reject(signal?.reason);
      };
      entry.listeners.add(listener);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };
}
