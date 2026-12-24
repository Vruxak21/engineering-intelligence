import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/**
 * ING-003 (T3-04): a young-generation garbage collection the upload route runs every few
 * MiB, so the buffers of a large upload are freed promptly instead of after about 64 MiB
 * has built up. It is enabled here rather than by a start flag, so every launcher (dev,
 * start, the orchestrator) behaves the same. Returns undefined when the runtime refuses;
 * uploads then still work, with the larger memory growth.
 */
export function youngGenerationCollector(): (() => void) | undefined {
  try {
    const existing = (globalThis as { gc?: unknown }).gc;
    if (typeof existing === "function")
      return () => (existing as (options: object) => void)({ type: "minor" });
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as unknown;
    if (typeof gc !== "function") return undefined;
    return () => (gc as (options: object) => void)({ type: "minor" });
  } catch {
    return undefined;
  }
}
