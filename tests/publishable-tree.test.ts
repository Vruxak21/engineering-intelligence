import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ING-001 T-01 regression: no project source file may be hidden from Git by an ignore rule.
 * An unanchored `imports/` rule once ignored three route handlers; every working-tree check
 * still passed because the files existed locally. Build output, dependencies, generated
 * clients and local data are skipped by directory name, never by reading their contents.
 */

const root = fileURLToPath(new URL("../", import.meta.url));
const SOURCE_ROOTS = [
  "apps",
  "packages",
  "scripts",
  "tests",
  "docs",
  "tasks",
  "verification",
  "infrastructure",
  "templates",
];
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".next",
  "dist",
  "generated",
  ".local",
  "test-results",
  "playwright-report",
  ".turbo",
  "coverage",
  "__pycache__",
]);
const SKIPPED_FILES = /(^\.DS_Store$|^next-env\.d\.ts$|\.tsbuildinfo$|\.log$)/;

function listSourceFiles(): string[] {
  const files: string[] = [];
  const walk = (directory: string) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(path);
      } else if (entry.isFile() && !SKIPPED_FILES.test(entry.name)) {
        files.push(relative(root, path));
      }
    }
  };
  for (const source of SOURCE_ROOTS) walk(join(root, source));
  return files;
}

const insideWorkTree =
  spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: root,
    encoding: "utf8",
  }).stdout.trim() === "true";

describe("publishable Git tree", () => {
  it.skipIf(!insideWorkTree)(
    "ignores no project source file (run outside a Git work tree: skipped)",
    () => {
      const files = listSourceFiles();
      expect(files.length).toBeGreaterThan(100);
      const result = spawnSync(
        "git",
        [
          "check-ignore",
          "--no-index",
          "--verbose",
          "--non-matching",
          "-z",
          "--stdin",
        ],
        { cwd: root, input: files.join("\0"), encoding: "utf8" },
      );
      // Exit 0 or 1 are both normal for --non-matching; anything else is a Git error.
      expect([0, 1]).toContain(result.status);
      const fields = result.stdout.split("\0");
      const ignored: string[] = [];
      for (let index = 0; index + 3 < fields.length; index += 4) {
        const [source, line, pattern, path] = fields.slice(index, index + 4);
        if (source) ignored.push(`${path} (${source}:${line}: ${pattern})`);
      }
      expect(ignored).toEqual([]);
    },
  );
});
