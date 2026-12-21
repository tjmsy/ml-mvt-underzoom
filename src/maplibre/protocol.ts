import { buildUnderzoomMvt } from "../retile.js";
import type { RegisterMvtUnderzoomProtocolOptions } from "../types.js";

export type MaplibreWithProtocol = {
  addProtocol: (
    scheme: string,
    loadFn: (
      params: { url: string },
      abortController?: AbortController
    ) => Promise<{ data: ArrayBuffer }>
  ) => void;
};

let registeredProtocols = new WeakMap<MaplibreWithProtocol, Set<string>>();

function parseProtocolUrl(
  protocol: string,
  url: string
): { z: number; x: number; y: number } {
  const prefix = `${protocol}://`;
  const match = url.startsWith(prefix)
    ? /^(\d+)\/(\d+)\/(\d+)(?:[?#].*)?$/.exec(url.slice(prefix.length))
    : null;
  if (!match) {
    throw new Error(`invalid ${protocol} url: ${url}`);
  }
  return {
    z: Number(match[1]),
    x: Number(match[2]),
    y: Number(match[3]),
  };
}

/**
 * Register a MapLibre custom protocol that serves underzoomed MVT tiles.
 *
 * Source example:
 * `{ "type": "vector", "tiles": ["mvt-underzoom://{z}/{x}/{y}"], "minzoom": 15, "maxzoom": 16 }`
 */
export function registerMvtUnderzoomProtocol(
  maplibregl: MaplibreWithProtocol,
  options: RegisterMvtUnderzoomProtocolOptions
): string {
  const protocol = options.protocol ?? "mvt-underzoom";
  if (!/^[a-z][a-z0-9+.-]*$/i.test(protocol)) {
    throw new Error(`Invalid protocol scheme: ${protocol}`);
  }
  let protocols = registeredProtocols.get(maplibregl);
  if (!protocols) {
    protocols = new Set();
    registeredProtocols.set(maplibregl, protocols);
  }
  if (!protocols.has(protocol)) {
    maplibregl.addProtocol(protocol, async (params, abortController) => {
      if (abortController?.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      const { z, x, y } = parseProtocolUrl(protocol, params.url);
      const data = await buildUnderzoomMvt({
        z,
        x,
        y,
        sourceZoom: options.sourceZoom,
        readTile: options.readTile,
        maxConcurrentReads: options.maxConcurrentReads,
        sourceLayers: options.sourceLayers,
        extent: options.extent,
        buffer: options.buffer,
        dissolveSeams: options.dissolveSeams,
        dissolveSeamsLayers: options.dissolveSeamsLayers,
        signal: abortController?.signal,
        onTileError: options.onTileError,
      });
      // buildUnderzoomMvt returns owned bytes, which MapLibre may transfer.
      return { data: data.buffer };
    });
    protocols.add(protocol);
  }
  return protocol;
}

/** Test helper: clear protocol registration guard. */
export function resetMvtUnderzoomProtocolForTests(): void {
  registeredProtocols = new WeakMap();
}

export function mvtUnderzoomTilesUrl(protocol = "mvt-underzoom"): string {
  return `${protocol}://{z}/{x}/{y}`;
}
