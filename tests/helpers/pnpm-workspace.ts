import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Gives a temporary workspace the part of the lockfile that pins pnpm itself.
 *
 * `package.json` names a pnpm version. In a workspace without a lockfile, pnpm asks the npm
 * registry for that version's checksums before it runs any script. With an empty cache this
 * took up to 7.6 s, and without a network it never ended (IDX1-R-03). The first document of
 * the lockfile answers the question locally. The second one lists the dependencies; copying
 * it would make pnpm install them all.
 */
export function pinPackageManager(workspace: string): { unchanged(): boolean } {
  const [, pins, dependencies] = readFileSync(
    resolve("pnpm-lock.yaml"),
    "utf8",
  ).split(/^---\n/mu);
  if (!pins?.includes("packageManagerDependencies:") || !dependencies)
    throw new Error("pnpm-lock.yaml no longer starts with pnpm's own versions");
  const content = `---\n${pins}---\n`;
  const path = join(workspace, "pnpm-lock.yaml");
  writeFileSync(path, content);
  return { unchanged: () => readFileSync(path, "utf8") === content };
}

/** Temporary: must fail the type check. */
export const trial: number = "not a number";
