import { describe, expect, it } from "vitest";
import { createExclusionMatcher } from "../packages/ingestion/src/exclusion-patterns.ts";
import { mapYielding } from "../packages/ingestion/src/map-yielding.ts";

/** Review ZIP-1: names come from hostile archives and repositories; patterns are the owner's. */

/** The definition the matcher must agree with: the path, or any folder that contains it. */
function expected(pattern: string, path: string, isDirectory: boolean) {
  const directoryOnly = pattern.endsWith("/");
  const body = pattern.replace(/\/$/u, "").replace(/^\//u, "");
  const anchored = pattern.startsWith("/") || body.includes("/");
  const one = (segment: string) =>
    segment
      .replace(/[.]/gu, "\\.")
      .replace(/\*/gu, "[^/]*")
      .replace(/\?/gu, "[^/]");
  const source = body
    .split("/")
    .map((segment) => (segment === "**" ? "(?:[^/]+/)*" : `${one(segment)}/`))
    .join("");
  const expression = new RegExp(`^${source}$`, "u");
  const segments = path.split("/");
  return segments.some((segment, index) => {
    const folder = index < segments.length - 1 || isDirectory;
    if (directoryOnly && !folder) return false;
    const candidate = anchored
      ? segments.slice(0, index + 1).join("/")
      : segment;
    return expression.test(`${candidate}/`);
  });
}

describe("exclusion patterns against hostile names (review ZIP-1)", () => {
  it("agrees with the definition on generated patterns and paths", () => {
    let seed = 20261224;
    const next = (below: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >>> 8) % below;
    };
    const pick = (values: string[]) => values[next(values.length)]!;
    let matched = 0;
    for (let round = 0; round < 4_000; round += 1) {
      const pattern =
        (next(5) === 0 ? "/" : "") +
        Array.from({ length: 1 + next(4) }, () =>
          pick(["**", "*", "a", "b", "*.log", "?b", "a*", "ab"]),
        ).join("/") +
        (next(3) === 0 ? "/" : "");
      const matcher = createExclusionMatcher([pattern]);
      for (let path = 0; path < 5; path += 1) {
        const name = Array.from({ length: 1 + next(6) }, () =>
          pick(["a", "b", "ab", "a.log", "aab"]),
        ).join("/");
        const isDirectory = next(2) === 0;
        const result = matcher.matches(name, isDirectory);
        if (result) matched += 1;
        expect(
          result,
          `${pattern} on ${name} (directory: ${isDirectory})`,
        ).toBe(expected(pattern, name, isDirectory));
      }
    }
    expect(matched).toBeGreaterThan(1_000);
  });

  it("costs time proportional to depth, not to its square", () => {
    const matcher = createExclusionMatcher(["**/*.log"]);
    const deep = `${Array(2_000).fill("a").join("/")}/f`;
    const started = performance.now();
    for (let file = 0; file < 200; file += 1)
      expect(matcher.matches(`${deep}${file}`)).toBe(false);
    // Took about 30 s before the fix; about 15 ms now.
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("lets timers run during long classification, and stops when aborted", async () => {
    const items = Array.from({ length: 200 }, (_, index) => index);
    const slow = (item: number) => {
      const until = performance.now() + 2;
      while (performance.now() < until);
      return item * 2;
    };
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 10);
    const results = await mapYielding(items, slow);
    clearInterval(timer);
    expect(results).toEqual(items.map((item) => item * 2));
    expect(ticks).toBeGreaterThan(3);

    let seen = 0;
    const running = mapYielding(
      items,
      (item) => {
        seen += 1;
        return slow(item);
      },
      AbortSignal.timeout(60),
    );
    await expect(running).rejects.toMatchObject({ name: "TimeoutError" });
    expect(seen).toBeLessThan(items.length);
  });
});
