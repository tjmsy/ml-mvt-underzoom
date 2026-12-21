import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import vtpbf from "vt-pbf";
import { describe, expect, it } from "vitest";
import { mergeChildMvtTiles } from "../src/merge-child-mvt.js";
import {
  registerMvtUnderzoomProtocol,
  resetMvtUnderzoomProtocolForTests,
  type MaplibreWithProtocol,
} from "../src/maplibre/protocol.js";

function fixture(
  type: number,
  geometry: { x: number; y: number }[][],
  extent: number
) {
  const feature = {
    id: 42,
    type,
    geometry,
    properties: { name: "example" },
    loadGeometry() {
      return this.geometry;
    },
  };
  return vtpbf({
    layers: {
      test: {
        name: "test",
        extent,
        version: 2,
        length: 1,
        feature: () => feature,
      },
    },
  });
}

function merge(buffer: Uint8Array) {
  return mergeChildMvtTiles(
    [{ coord: { z: 2, x: 0, y: 0 }, relX: 0, relY: 0, buffer }],
    { displayZ: 1, sourceZoom: 2 }
  );
}

describe("MVT merge regressions", () => {
  it("drops lines and polygons collapsed by coordinate rounding", () => {
    const line = fixture(
      2,
      [
        [
          { x: 1, y: 1 },
          { x: 2, y: 2 },
        ],
      ],
      4096
    );
    const polygon = fixture(
      3,
      [
        [
          { x: 1, y: 1 },
          { x: 2, y: 1 },
          { x: 2, y: 2 },
          { x: 1, y: 2 },
          { x: 1, y: 1 },
        ],
      ],
      4096
    );
    expect(merge(line).byteLength).toBe(0);
    expect(merge(polygon).byteLength).toBe(0);
  });

  it("normalizes source extent and preserves all points and feature IDs", () => {
    const data = merge(
      fixture(
        1,
        [
          [
            { x: 1024, y: 512 },
            { x: 2048, y: 1024 },
          ],
        ],
        2048
      )
    );
    const feature = new VectorTile(new PbfReader(data)).layers.test.feature(0);
    expect(feature.id).toBe(42);
    expect(feature.loadGeometry()).toMatchObject([
      [{ x: 1024, y: 512 }],
      [{ x: 2048, y: 1024 }],
    ]);
  });

  it("keeps multipart lines in one feature", () => {
    const data = merge(
      fixture(
        2,
        [
          [
            { x: 10, y: 10 },
            { x: 30, y: 30 },
          ],
          [
            { x: 50, y: 50 },
            { x: 70, y: 70 },
          ],
        ],
        4096
      )
    );
    const layer = new VectorTile(new PbfReader(data)).layers.test;
    expect(layer.length).toBe(1);
    expect(layer.feature(0).id).toBe(42);
    expect(layer.feature(0).loadGeometry()).toHaveLength(2);
  });
});

it("registers the same scheme independently on separate MapLibre instances", () => {
  resetMvtUnderzoomProtocolForTests();
  const calls: string[] = [];
  const makeMap = (): MaplibreWithProtocol => ({
    addProtocol: (scheme) => {
      calls.push(scheme);
    },
  });
  const options = { sourceZoom: 2, readTile: async () => null };
  const first = makeMap();
  registerMvtUnderzoomProtocol(first, options);
  registerMvtUnderzoomProtocol(first, options);
  registerMvtUnderzoomProtocol(makeMap(), options);
  expect(calls).toEqual(["mvt-underzoom", "mvt-underzoom"]);
  resetMvtUnderzoomProtocolForTests();
});
