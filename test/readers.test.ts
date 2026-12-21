import { describe, expect, it, vi } from "vitest";
import { xyzTileReader, pmtilesTileReader } from "../src/readers/index.js";

describe("tile readers", () => {
  it("expands URL templates and returns bytes", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(new Uint8Array([1, 2])));
    const read = xyzTileReader({
      urlTemplate: "https://example.test/{z}/{x}/{y}?x={x}",
      fetch,
    });
    expect(new Uint8Array((await read(3, 4, 5)) as ArrayBuffer)).toEqual(
      new Uint8Array([1, 2])
    );
    expect(fetch).toHaveBeenCalledWith("https://example.test/3/4/5?x=4");
  });

  it("distinguishes missing tiles from server failures", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const read = xyzTileReader({
      urlTemplate: "https://example.test/{z}/{x}/{y}",
      fetch,
    });
    await expect(read(1, 0, 0)).resolves.toBeNull();
    await expect(read(1, 0, 0)).resolves.toBeNull();
    await expect(read(1, 0, 0)).rejects.toThrow("503");
  });

  it("copies PMTiles subarrays without including surrounding bytes", async () => {
    const bytes = new Uint8Array([9, 1, 2, 9]);
    const read = pmtilesTileReader({
      getZxy: async () => ({ data: bytes.subarray(1, 3) }),
    });
    expect(new Uint8Array((await read(1, 0, 0)) as ArrayBuffer)).toEqual(
      new Uint8Array([1, 2])
    );
  });

  it("forwards caller signals to fetch and PMTiles", async () => {
    const signal = new AbortController().signal;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const getZxy = vi.fn().mockResolvedValue(undefined);
    await xyzTileReader({
      urlTemplate: "https://example.test/{z}/{x}/{y}",
      fetch,
    })(1, 0, 0, signal);
    await pmtilesTileReader({ getZxy })(1, 0, 0, signal);
    expect(fetch).toHaveBeenCalledWith("https://example.test/1/0/0", {
      signal,
    });
    expect(getZxy).toHaveBeenCalledWith(1, 0, 0, signal);
  });

  it("skips already aborted XYZ and PMTiles reads", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const getZxy = vi.fn();
    const signal = AbortSignal.abort();
    const xyz = xyzTileReader({
      urlTemplate: "https://example.test/{z}/{x}/{y}",
      fetch,
    });
    await expect(xyz(1, 0, 0, signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(
      pmtilesTileReader({ getZxy })(1, 0, 0, signal)
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).not.toHaveBeenCalled();
    expect(getZxy).not.toHaveBeenCalled();
  });

  it("observes abort when the PMTiles adapter returns late bytes", async () => {
    const controller = new AbortController();
    const read = pmtilesTileReader({
      getZxy: async () => {
        controller.abort();
        return { data: Uint8Array.of(1) };
      },
    });
    await expect(read(1, 0, 0, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});
