/** Offline comparison of eager and incremental tile loading. Build first. */
import { performance } from "node:perf_hooks";
import vtpbf from "vt-pbf";
import { buildUnderzoomMvt } from "../dist/retile.js";
import { mergeChildMvtTiles } from "../dist/merge-child-mvt.js";
import { childTilesForParent } from "../dist/tile-math.js";

const gap = Number(process.env.BENCH_ZOOM_GAP ?? 3);
const featureCount = Number(process.env.BENCH_FEATURES ?? 100);
const iterations = Number(process.env.BENCH_ITERATIONS ?? 5);
if (
  !Number.isInteger(gap) ||
  gap < 1 ||
  gap > 5 ||
  !Number.isSafeInteger(featureCount) ||
  featureCount < 1 ||
  !Number.isSafeInteger(iterations) ||
  iterations < 1
) {
  throw new Error(
    "Use a zoom gap of 1–5 and positive feature/iteration counts"
  );
}
const features = Array.from({ length: featureCount }, (_, i) => ({
  type: 2,
  properties: { road: i % 10 },
  loadGeometry: () => [
    [
      { x: i % 4000, y: 10 },
      { x: (i % 4000) + 20, y: 100 },
    ],
  ],
}));
const tile = vtpbf({
  layers: {
    roads: {
      name: "roads",
      version: 2,
      extent: 4096,
      length: features.length,
      feature: (i) => features[i],
    },
  },
});
// Model independent response bodies, as returned by a network reader.
const readTile = async () => new Uint8Array(tile);
const sourceZoom = gap;

async function eager() {
  const coords = childTilesForParent(0, 0, 0, sourceZoom);
  const children = await Promise.all(
    coords.map(async (coord) => ({
      coord,
      relX: coord.x,
      relY: coord.y,
      buffer: await readTile(coord.z, coord.x, coord.y),
    }))
  );
  return mergeChildMvtTiles(children, { displayZ: 0, sourceZoom });
}
async function incremental() {
  return buildUnderzoomMvt({ z: 0, x: 0, y: 0, sourceZoom, readTile });
}
const strategy = process.env.BENCH_STRATEGY;
if (strategy && strategy !== "eager" && strategy !== "incremental") {
  throw new Error("BENCH_STRATEGY must be eager or incremental");
}
if (!strategy) {
  const expected = await eager();
  const actual = await incremental();
  if (!Buffer.from(expected).equals(Buffer.from(actual))) {
    throw new Error("Output differs between loading strategies");
  }
}
for (const [name, run] of [
  ["eager", eager],
  ["incremental", incremental],
]) {
  if (strategy && name !== strategy) continue;
  const times = [];
  let outputBytes = 0;
  for (let i = 0; i < iterations; i++) {
    globalThis.gc?.();
    const start = performance.now();
    outputBytes = (await run()).byteLength;
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      strategy: name,
      tiles: 4 ** gap,
      featuresPerTile: featureCount,
      iterations,
      medianMs: Math.round(times[Math.floor(times.length / 2)] * 100) / 100,
      outputBytes,
      // maxRSS is a process-wide high-water mark. Select one strategy per
      // process with BENCH_STRATEGY to compare this value.
      peakRssKiB: strategy ? process.resourceUsage().maxRSS : undefined,
    })
  );
}
