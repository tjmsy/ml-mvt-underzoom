# ml-mvt-underzoom

MapLibre helper for **using third-party MVT tiles at a lower map zoom** than the provider stores.

A PMTiles or XYZ endpoint you link to may only serve geometry from z16 upward, while your map style needs lines at z15. MapLibre can **overzoom** (show a z16 tile when the map is at z17+), but it cannot **underzoom** — it will not merge finer tiles into a coarser one. This library fetches those source tiles at request time, merges geometry in tile coordinate space, and returns MVT bytes for the display zoom.

## How it works

```
MapLibre requests mvt-underzoom://15/x/y
  → buildUnderzoomMvt({ z: 15, sourceZoom: 16, readTile, … })
  → readTile fetches all source tiles that cover that parent (4 tiles for −1 step, 16 for −2, …)
  → loadGeometry on each child → scale/offset to parent tile space → vt-pbf
  → return MVT bytes for z15
```

When display `z === sourceZoom`, the source tile bytes are returned unchanged (pass-through). When display `z > sourceZoom`, use MapLibre overzoom instead — this library throws if asked to upzoom.

## Install

```bash
npm install ml-mvt-underzoom maplibre-gl pmtiles
```

| Package            | Role                                                                |
| ------------------ | ------------------------------------------------------------------- |
| `ml-mvt-underzoom` | Core retile logic + optional MapLibre protocol helper               |
| `maplibre-gl`      | **Peer** — only needed for `registerMvtUnderzoomProtocol`           |
| `pmtiles`          | **Peer** — only needed when reading PMTiles via `pmtilesTileReader` |

This package does **not** implement the PMTiles format. It takes a `TileReader` callback and ships adapters for the `[pmtiles](https://github.com/protomaps/PMTiles)` npm package and HTTP `{z}/{x}/{y}` URLs.

## Example: MapLibre + PMTiles

Illustrative only — replace URLs, layer names, and zoom levels for your data.

```ts
import maplibregl from "maplibre-gl";
import { PMTiles } from "pmtiles";
import {
  mvtUnderzoomTilesUrl,
  pmtilesTileReader,
  registerMvtUnderzoomProtocol,
} from "ml-mvt-underzoom";

// --- set for the third-party tile source you use ---
const SOURCE_ZOOM = 16; // highest zoom the provider stores
const DISPLAY_MIN_ZOOM = 15; // lowest zoom your style needs
const archive = new PMTiles("https://example.com/tiles/my-lines.pmtiles"); // provider URL
const SOURCE_LAYERS = ["roads"]; // source-layer names to keep; omit to keep all

registerMvtUnderzoomProtocol(maplibregl, {
  sourceZoom: SOURCE_ZOOM,
  readTile: pmtilesTileReader(archive),
  sourceLayers: SOURCE_LAYERS,
});

const map = new maplibregl.Map({
  container: "map", // your DOM element id
  style: {
    version: 8,
    sources: {
      lines: {
        type: "vector",
        tiles: [mvtUnderzoomTilesUrl()], // fixed — custom protocol URL
        minzoom: DISPLAY_MIN_ZOOM,
        maxzoom: SOURCE_ZOOM,
      },
    },
    layers: [
      {
        id: "roads",
        type: "line",
        source: "lines",
        "source-layer": "roads", // must match a name in SOURCE_LAYERS (or your source)
        minzoom: DISPLAY_MIN_ZOOM,
        paint: { "line-color": "#000", "line-width": 1 },
      },
    ],
  },
  center: [0, 0], // your map center
  zoom: DISPLAY_MIN_ZOOM,
});
```

Below `sourceZoom`, tiles are synthesized from child source tiles. At `sourceZoom`, tiles are read directly from the archive.

## API

### `buildUnderzoomMvt` (without MapLibre)

For Node, Deno, or a custom tile server — same logic as the MapLibre protocol, without `addProtocol`:

```ts
import { buildUnderzoomMvt, pmtilesTileReader } from "ml-mvt-underzoom";
import { PMTiles } from "pmtiles";

const archive = new PMTiles("https://example.com/tiles/my-lines.pmtiles");
const readTile = pmtilesTileReader(archive);

const mvtBytes = await buildUnderzoomMvt({
  z: 15, // display tile — set per request
  x: 12345,
  y: 6789,
  sourceZoom: 16, // must match the provider's highest zoom
  readTile,
  sourceLayers: ["roads"], // optional
});
// empty Uint8Array when all covering source tiles are missing
```

### Tile readers

```ts
import { pmtilesTileReader, xyzTileReader } from "ml-mvt-underzoom";

const fromPmtiles = pmtilesTileReader(archive); // PMTiles instance (peer dependency)

const fromXyz = xyzTileReader({
  urlTemplate: "https://example.com/tiles/{z}/{x}/{y}.pbf", // your URL template
});
```

Both accept an optional fourth `AbortSignal` argument. The built-in readers
forward it to `getZxy` or `fetch`. `buildUnderzoomMvt` supplies a signal to
cancel active reads when the build is aborted or a child read fails.
Existing three-argument readers remain compatible.

The XYZ reader treats HTTP 404 and 204 as missing tiles. Other unsuccessful
responses reject so that transient server errors can be retried.

Use one `sharedTileReader(readTile)` instance across builds to share pending
reads of the same coordinates. Aborting one caller ends its wait. The last
caller to abort also cancels the upstream read. The wrapper releases each
entry when the read settles. Treat returned bytes as read-only when using
the wrapper directly. `buildUnderzoomMvt` returns independently owned bytes.

Wrap a reader with `cachedTileReader(readTile, maxEntries)` to reuse requests
and results. The default capacity is 256 entries. The cache evicts the least
recently used entry when full and removes rejected requests so they can be
retried. Pending requests also count toward the capacity. Caller cancellation
ends that caller's wait and leaves the upstream read running for the cache.

### MapLibre protocol

```ts
import {
  mvtUnderzoomTilesUrl,
  registerMvtUnderzoomProtocol,
} from "ml-mvt-underzoom";

const scheme = registerMvtUnderzoomProtocol(maplibregl, {
  sourceZoom: 16,
  readTile,
  sourceLayers: ["roads"],
  protocol: "mvt-underzoom", // optional; default shown
});

// vector source tiles: [mvtUnderzoomTilesUrl(scheme)]
```

### Other exports

| Export                                     | Description                                                    |
| ------------------------------------------ | -------------------------------------------------------------- |
| `buildUnderzoomMvt`                        | Synthesize MVT for display `(z, x, y)` from `sourceZoom` tiles |
| `mergeChildMvtTiles`                       | Low-level MVT-native child tile merge                          |
| `pmtilesTileReader`                        | `TileReader` from a PMTiles `getZxy` instance                  |
| `xyzTileReader`                            | `TileReader` from an HTTP `{z}/{x}/{y}` template               |
| `cachedTileReader`                         | In-memory `TileReader` cache wrapper                           |
| `sharedTileReader`                         | Share pending reads with independent caller cancellation       |
| `registerMvtUnderzoomProtocol`             | Register a MapLibre custom tile protocol                       |
| `mvtUnderzoomTilesUrl`                     | URL template for vector source `tiles` array                   |
| `childTilesForParent`, `tileToBbox`        | Tile math helpers                                              |
| `DEFAULT_MVT_EXTENT`, `DEFAULT_MVT_BUFFER` | MVT extent/buffer defaults                                     |

## Display zoom vs source zoom

| Request            | Behavior                                                            |
| ------------------ | ------------------------------------------------------------------- |
| `z === sourceZoom` | Pass-through: return raw source tile                                |
| `z < sourceZoom`   | Merge all source tiles covering the parent, re-encode in tile space |
| `z > sourceZoom`   | Error — use MapLibre overzoom on `sourceZoom` tiles                 |

Any `z` below `sourceZoom` is supported (one step, two steps, etc.). Each parent tile reads `4^(sourceZoom − z)` source tiles. Wider gaps cost more I/O per request.

Source tiles are prefetched in a bounded window and decoded incrementally.
Set `maxConcurrentReads` in either `buildUnderzoomMvt` or
`registerMvtUnderzoomProtocol` to adjust the window. The default is 8.
The limit applies per output tile. The underlying reader can have its own
cache and concurrency limits.

### Local performance benchmark

Run `npm run bench:local` for an offline comparison of eager and incremental
loading. The benchmark checks that both produce identical output. The
`BENCH_ZOOM_GAP`, `BENCH_FEATURES`, and `BENCH_ITERATIONS` environment
variables control the workload. To compare process peak RSS, run
`scripts/bench-local.mjs` in separate Node processes with `BENCH_STRATEGY`
set to `eager` and `incremental` after building. Peak RSS includes the
runtime and is affected by garbage collection.

### Polygon layers

When underzooming **polygon** layers (buildings, land use, etc.), child tiles are clipped at internal merge seams so quadrant halves do not overlap. For cleaner outlines across those seams, opt in to seam dissolve:

```ts
registerMvtUnderzoomProtocol(maplibregl, {
  sourceZoom: 16,
  readTile,
  sourceLayers: ["BldA"],
  dissolveSeams: true,
  dissolveSeamsLayers: ["BldA"], // only these layers; omit dissolveSeams to skip union
});
```

`dissolveSeams` defaults to `false` — enable only for layers that need it, since union work runs on the main thread. Line-only sources (roads) do not need this.

Merged polygons retain the feature ID of the first contributing polygon.
At the source zoom, tiles are returned unchanged, including all source layers.
An abort signal stops waiting and processing promptly. The reader is not
passed the signal, so already-started requests may continue. Custom readers
can implement their own request cancellation if needed.

## License

MIT
