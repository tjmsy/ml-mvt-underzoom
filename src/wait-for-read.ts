/** End one caller's wait even when the reader keeps running. */
export function waitForRead<T>(
  request: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return request;
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  return Promise.race([request, aborted])
    .then(
      (value) => {
        signal.throwIfAborted();
        return value;
      },
      (error: unknown) => {
        signal.throwIfAborted();
        throw error;
      }
    )
    .finally(() => signal.removeEventListener("abort", onAbort));
}
