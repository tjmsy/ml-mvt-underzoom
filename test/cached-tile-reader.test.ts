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
});
