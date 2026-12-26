import { accessSync, constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

/**
 * Minimum Git client policy.
 *
 * The Git security release of 10 November 2026 (Git 2.56.1) fixed six vulnerabilities,
 * including CVE-2026-113408 (an unborn HEAD with path-traversal characters can make a
 * clone write outside the repository) and CVE-2026-111760 (code execution during
 * recursive clones). Fixes were backported to 2.50.2, 2.51.3, 2.52.1, 2.53.1, 2.54.1 and
 * 2.55.1. Releases before 2.50 received no backport.
 *
 * A version is accepted only if it contains those fixes. Vendor builds that backport fixes
 * without changing the upstream version number cannot be distinguished, so they are
 * rejected; install a patched upstream release and point GIT_BINARY at it.
 */
export const GIT_FIXED_PATCH_BY_MINOR: Readonly<Record<number, number>> = {
  50: 2,
  51: 3,
  52: 1,
  53: 1,
  54: 1,
  55: 1,
  56: 1,
};
export const GIT_MINIMUM_DESCRIPTION =
  "2.56.1 or a patched backport (2.50.2, 2.51.3, 2.52.1, 2.53.1, 2.54.1, 2.55.1)";

export type GitVersion = {
  major: number;
  minor: number;
  patch: number;
  raw: string;
};

export function parseGitVersion(output: string): GitVersion | null {
  const match = /^git version (\d+)\.(\d+)\.(\d+)/.exec(output.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: output.trim().slice(0, 120),
  };
}

export function isPatchedGitVersion(version: GitVersion) {
  if (version.major > 2) return true;
  if (version.major < 2) return false;
  const latestTracked = Math.max(
    ...Object.keys(GIT_FIXED_PATCH_BY_MINOR).map(Number),
  );
  if (version.minor > latestTracked) return true;
  const fixedPatch = GIT_FIXED_PATCH_BY_MINOR[version.minor];
  if (fixedPatch === undefined) return false;
  return version.patch >= fixedPatch;
}

/** Resolves the Git binary: explicit GIT_BINARY, else the first `git` on PATH. */
export function resolveGitBinary(
  configured: string | undefined,
  pathValue = process.env.PATH ?? "",
): string | undefined {
  if (configured) return configured;
  for (const directory of pathValue.split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    const candidate = join(directory, "git");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next PATH entry.
    }
  }
  return undefined;
}
