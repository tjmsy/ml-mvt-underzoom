import { expect, it, vi } from "vitest";
import {
  buildUnderzoomMvt,
  sharedTileReader,
  type TileReader,
} from "../src/index.js";

it("shares source reads across builds and drops results after completion", async () => {
  const upstream = vi.fn<TileReader>().mockResolvedValue(null);
  const options = {
    z: 1,
    x: 0,
    y: 0,
    sourceZoom: 2,
    readTile: sharedTileReader(upstream),
  };
  await Promise.all([buildUnderzoomMvt(options), buildUnderzoomMvt(options)]);
  expect(upstream).toHaveBeenCalledTimes(4);
  await buildUnderzoomMvt(options);
  expect(upstream).toHaveBeenCalledTimes(8);
});

it("lets one caller abort while another receives bytes from the same read", async () => {
  const bytes = new Uint8Array([1, 2]);
  const upstream = vi.fn<TileReader>().mockResolvedValue(bytes);
  const read = sharedTileReader(upstream);
  const caller = new AbortController();
  const first = read(1, 0, 0, caller.signal);
  const second = read(1, 0, 0);
  caller.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  await expect(second).resolves.toBe(bytes);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstream.mock.calls[0][3]?.aborted).toBe(false);
});

it("cancels the upstream on the last abort and accepts a replacement read", async () => {
  const upstream = vi
    .fn<TileReader>()
    .mockImplementationOnce(() => new Promise<null>(() => {}))
    .mockResolvedValueOnce(null);
  const read = sharedTileReader(upstream);
  const caller = new AbortController();
  const result = read(1, 0, 0, caller.signal);
  await Promise.resolve();
  caller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(upstream.mock.calls[0][3]?.aborted).toBe(true);
  await expect(read(1, 0, 0)).resolves.toBeNull();
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("retries a failed read and ignores a pre-aborted request", async () => {
  const upstream = vi
    .fn<TileReader>()
    .mockRejectedValueOnce(new Error("network failure"))
    .mockResolvedValueOnce(null);
  const read = sharedTileReader(upstream);
  await expect(read(1, 0, 0, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(upstream).not.toHaveBeenCalled();
  await expect(read(1, 0, 0)).rejects.toThrow("network failure");
  await expect(read(1, 0, 0)).resolves.toBeNull();
});

it("keeps the replacement read registered when an aborted read settles late", async () => {
  let finishOld!: (bytes: null) => void;
  let finishReplacement!: (bytes: Uint8Array) => void;
  const upstream = vi
    .fn<TileReader>()
    .mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          finishOld = resolve;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise<Uint8Array>((resolve) => {
          finishReplacement = resolve;
        })
    );
  const read = sharedTileReader(upstream);
  const caller = new AbortController();
  const old = read(1, 0, 0, caller.signal);
  await Promise.resolve();
  caller.abort();
  await expect(old).rejects.toMatchObject({ name: "AbortError" });
  const replacement = read(1, 0, 0);
  finishOld(null);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const joined = read(1, 0, 0);
  const bytes = Uint8Array.of(1);
  finishReplacement(bytes);
  await expect(Promise.all([replacement, joined])).resolves.toEqual([
    bytes,
    bytes,
  ]);
  expect(upstream).toHaveBeenCalledTimes(2);
});
