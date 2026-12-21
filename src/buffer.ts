/** Copy subarrays/views into a standalone ArrayBuffer for Pbf/VectorTile parsers. */
export function toArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}

/** Return a Uint8Array with its own buffer, independent of the source. */
export function toOwnedUint8Array(
  data: ArrayBuffer | Uint8Array
): Uint8Array<ArrayBuffer> {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data.slice(0));
  }
  return new Uint8Array(data);
}
