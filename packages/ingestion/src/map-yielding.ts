import { setImmediate as nextTurn } from "node:timers/promises";

/** Longest run of synchronous work before other work (heartbeats, timers) gets a turn. */
const MAX_BLOCK_MS = 25;

/**
 * `items.map(map)` for lists whose length and content come from untrusted sources: gives the
 * event loop a turn every {@link MAX_BLOCK_MS}, so heartbeats, timeouts and a shutdown keep
 * working, and stops when the signal aborts.
 */
export async function mapYielding<T, R>(
  items: readonly T[],
  map: (item: T) => R,
  signal?: AbortSignal,
): Promise<R[]> {
  const results: R[] = [];
  let since = performance.now();
  for (const item of items) {
    results.push(map(item));
    if (performance.now() - since < MAX_BLOCK_MS) continue;
    await nextTurn();
    signal?.throwIfAborted();
    since = performance.now();
  }
  signal?.throwIfAborted();
  return results;
}
