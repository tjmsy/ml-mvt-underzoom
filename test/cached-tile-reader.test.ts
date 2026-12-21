import { describe, expect, it, vi } from "vitest";
import { cachedTileReader } from "../src/readers/index.js";
import type { TileReader } from "../src/types.js";

describe("cachedTileReader", () => {
  it("reuses the same promise for repeated z/x/y requests", async () => {
    const readTile = vi.fn<TileReader>(async () => new Uint8Array([1, 2, 3]));
    const cached = cachedTileReader(readTile);

    const [a, b] = await Promise.all([cached(16, 1, 2), cached(16, 1, 2)]);

    expect(readTile).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it("retries failed reads and evicts the least recently used entry", async () => {
    const readTile = vi
      .fn<TileReader>()
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValue(new Uint8Array([1]));
    const cached = cachedTileReader(readTile, 2);
    await expect(cached(1, 0, 0)).rejects.toThrow("temporary");
    await cached(1, 0, 0);
    await cached(1, 1, 0);
    await cached(1, 0, 0);
    await cached(1, 0, 1);
    await cached(1, 1, 0);
    expect(readTile).toHaveBeenCalledTimes(5);
  });

  it("rejects invalid cache sizes", () => {
    expect(() => cachedTileReader(async () => null, 0)).toThrow(RangeError);
  });

  it("ends an aborted caller's wait while preserving the cached read", async () => {
    let complete!: (value: Uint8Array) => void;
    const upstream = vi.fn<TileReader>().mockImplementation(
      () =>
        new Promise<Uint8Array>((resolve) => {
          complete = resolve;
        })
    );
    const read = cachedTileReader(upstream);
    const controller = new AbortController();
    const rejected = expect(
      read(1, 0, 0, controller.signal)
    ).rejects.toMatchObject({ name: "AbortError" });
    const live = read(1, 0, 0);
    controller.abort();
    await rejected;
    const bytes = Uint8Array.of(1);
    complete(bytes);
    await expect(live).resolves.toBe(bytes);
    await expect(read(1, 0, 0)).resolves.toBe(bytes);
    expect(upstream).toHaveBeenCalledExactlyOnceWith(1, 0, 0);
    const cacheHit = new AbortController();
    const hit = read(1, 0, 0, cacheHit.signal);
    cacheHit.abort();
    await expect(hit).rejects.toMatchObject({ name: "AbortError" });
  }, 1000);

  it("skips the upstream when the caller has already aborted", async () => {
    const upstream = vi.fn<TileReader>().mockResolvedValue(null);
    await expect(
      cachedTileReader(upstream)(1, 0, 0, AbortSignal.abort())
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(upstream).not.toHaveBeenCalled();
  });
});
