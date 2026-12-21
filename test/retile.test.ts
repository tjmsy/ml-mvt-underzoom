import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { describe, expect, it, vi } from "vitest";
import { lineTileMvt } from "./helpers/mvt-fixture.js";
import { buildUnderzoomMvt } from "../src/retile.js";
import { mergeChildMvtTiles } from "../src/merge-child-mvt.js";
import { childTilesForParent } from "../src/tile-math.js";
import type { TileReader } from "../src/types.js";

function countLayerFeatures(data: Uint8Array, layerName: string): number {
  const vt = new VectorTile(new PbfReader(data));
  const layer = vt.layers[layerName];
  return layer ? layer.length : 0;
}

function horizontalLineTile(layerName: string): Uint8Array<ArrayBuffer> {
  return lineTileMvt(layerName, [
    { x: 400, y: 2048 },
    { x: 3696, y: 2048 },
  ]);
}

describe("buildUnderzoomMvt", () => {
  it("preserves tile order across prefetch window rotations", async () => {
    const coords = childTilesForParent(0, 0, 0, 2);
    const buffers = coords.map(({ x, y }) =>
      lineTileMvt(
        "roads",
        [
          { x: 100, y: 100 },
          { x: 500, y: 500 },
        ],
        { x, y }
      )
    );
    const expected = mergeChildMvtTiles(
      coords.map((coord, i) => ({
        coord,
        relX: coord.x,
        relY: coord.y,
        buffer: buffers[i],
      })),
      { displayZ: 0, sourceZoom: 2 }
    );
    const actual = await buildUnderzoomMvt({
      z: 0,
      x: 0,
      y: 0,
      sourceZoom: 2,
      maxConcurrentReads: 3,
      readTile: async (_z, x, y) => {
        for (let n = 0; n < 3 - y; n++) await Promise.resolve();
        return buffers[x * 4 + y];
      },
    });
    expect(actual).toEqual(expected);
  });

  it("observes an abort raised by the final tile error callback", async () => {
    const controller = new AbortController();
    await expect(
      buildUnderzoomMvt({
        z: 0,
        x: 0,
        y: 0,
        sourceZoom: 1,
        signal: controller.signal,
        readTile: async (_z, x, y) =>
          x === 1 && y === 1 ? new Uint8Array([0x1a, 0x01, 0xff]) : null,
        onTileError: () => controller.abort(),
      })
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("bounds concurrent reads and continues as tiles are consumed", async () => {
    const releases: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const result = buildUnderzoomMvt({
      z: 1,
      x: 0,
      y: 0,
      sourceZoom: 2,
      maxConcurrentReads: 2,
      readTile: async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => releases.push(resolve));
        active--;
        return null;
      },
    });
    expect(releases).toHaveLength(2);
    releases[0]();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(releases).toHaveLength(3);
    releases[1]();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(releases).toHaveLength(4);
    releases[2]();
    releases[3]();
    expect((await result).byteLength).toBe(0);
    expect(peak).toBe(2);
  });

  it("fails promptly if a later prefetched read fails", async () => {
    let pendingSignal: AbortSignal | undefined;
    const result = buildUnderzoomMvt({
      z: 1,
      x: 0,
      y: 0,
      sourceZoom: 2,
      maxConcurrentReads: 2,
      readTile: async (_z, _x, y, signal) => {
        if (y === 0) {
          pendingSignal = signal;
          return new Promise<null>(() => {});
        }
        throw new Error("read failed");
      },
    });
    await expect(result).rejects.toThrow("read failed");
    expect(pendingSignal?.aborted).toBe(true);
  });

  it("aborts without waiting for an unresponsive reader", async () => {
    for (const sourceZoom of [1, 2]) {
      const controller = new AbortController();
      const pendingSignals: Array<AbortSignal | undefined> = [];
      const result = buildUnderzoomMvt({
        z: 1,
        x: 0,
        y: 0,
        sourceZoom,
        signal: controller.signal,
        readTile: async (_z, _x, _y, signal) => {
          pendingSignals.push(signal);
          return new Promise<null>(() => {});
        },
      });
      controller.abort();
      await expect(result).rejects.toMatchObject({ name: "AbortError" });
      expect(pendingSignals).toHaveLength(sourceZoom === 1 ? 1 : 4);
      for (const signal of pendingSignals) expect(signal?.aborted).toBe(true);
    }
  });

  it("does not refill the read window after a prefetched read has failed", async () => {
    let complete!: (value: null) => void;
    let fail!: (error: Error) => void;
    const first = new Promise<null>((resolve) => {
      complete = resolve;
    });
    const second = new Promise<null>((_resolve, reject) => {
      fail = reject;
    });
    const readTile = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second)
      .mockResolvedValue(null);
    const result = buildUnderzoomMvt({
      z: 1,
      x: 0,
      y: 0,
      sourceZoom: 2,
      maxConcurrentReads: 2,
      readTile,
    });
    complete(null);
    fail(new Error("prefetch failed"));
    await expect(result).rejects.toThrow("prefetch failed");
    expect(readTile).toHaveBeenCalledTimes(2);
  });

  it("returns independent bytes for pass-through tiles", async () => {
    const source = new Uint8Array([1, 2, 3]);
    const result = await buildUnderzoomMvt({
      z: 2,
      x: 0,
      y: 0,
      sourceZoom: 2,
      readTile: async () => source,
    });
    structuredClone(result.buffer, { transfer: [result.buffer] });
    expect(source).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("rejects invalid coordinates before reading tiles", async () => {
    let reads = 0;
    await expect(
      buildUnderzoomMvt({
        z: 2,
        x: 4,
        y: 0,
        sourceZoom: 3,
        readTile: async () => {
          reads++;
          return null;
        },
      })
    ).rejects.toThrow(RangeError);
    expect(reads).toBe(0);
  });

  it("observes cancellation after a read completes", async () => {
    const controller = new AbortController();
    await expect(
      buildUnderzoomMvt({
        z: 2,
        x: 0,
        y: 0,
        sourceZoom: 2,
        signal: controller.signal,
        readTile: async () => {
          controller.abort();
          return new Uint8Array([1]);
        },
      })
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("passes through when display zoom equals source zoom", async () => {
    const z = 16;
    const x = 58246;
    const y = 25802;
    const tile = horizontalLineTile("RdEdg");

    const reader: TileReader = async (cz, cx, cy) => {
      if (cz === z && cx === x && cy === y) return tile;
      return null;
    };

    const out = await buildUnderzoomMvt({
      z,
      x,
      y,
      sourceZoom: 16,
      readTile: reader,
      sourceLayers: ["RdEdg"],
    });

    expect(out.byteLength).toBeGreaterThan(0);
    expect(countLayerFeatures(out, "RdEdg")).toBe(1);
  });

  it("merges four source tiles into one display tile", async () => {
    const z = 15;
    const x = 29123;
    const y = 12901;
    const children = [
      { z: 16, x: 58246, y: 25802 },
      { z: 16, x: 58247, y: 25802 },
      { z: 16, x: 58246, y: 25803 },
      { z: 16, x: 58247, y: 25803 },
    ];

    const tiles = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const child of children) {
      tiles.set(
        `${child.z}/${child.x}/${child.y}`,
        horizontalLineTile("RdEdg")
      );
    }

    const reader: TileReader = async (cz, cx, cy) =>
      tiles.get(`${cz}/${cx}/${cy}`) ?? null;

    const out = await buildUnderzoomMvt({
      z,
      x,
      y,
      sourceZoom: 16,
      readTile: reader,
      sourceLayers: ["RdEdg"],
    });

    expect(out.byteLength).toBeGreaterThan(0);
    expect(countLayerFeatures(out, "RdEdg")).toBeGreaterThan(0);
  });

  it("returns empty tile when all children are missing", async () => {
    const reader: TileReader = async () => null;
    const out = await buildUnderzoomMvt({
      z: 15,
      x: 0,
      y: 0,
      sourceZoom: 16,
      readTile: reader,
      sourceLayers: ["RdEdg"],
    });
    expect(out.byteLength).toBe(0);
  });

  it("throws AbortError when signal is aborted before fetch", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      buildUnderzoomMvt({
        z: 15,
        x: 0,
        y: 0,
        sourceZoom: 16,
        readTile: async () => new Uint8Array([1]),
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
