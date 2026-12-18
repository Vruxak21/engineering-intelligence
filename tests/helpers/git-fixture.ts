import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Builds local bare Git repositories for ingestion tests. Trees are assembled with
 * plumbing (`hash-object`, `mktree -z`), so tests can create entries that a working tree
 * could not hold portably: non-UTF-8 names, gitlinks without a submodule, symlinks.
 * Git runs with an isolated environment so the developer's configuration never applies.
 */

export function findGitBinary(): string {
  const candidates = [
    process.env.TEST_GIT_BINARY,
    "/usr/bin/git",
    "/opt/homebrew/bin/git",
    "/usr/local/bin/git",
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // try next
    }
  }
  throw new Error("Git is required for ingestion fixture tests");
}

const GIT = findGitBinary();

function isolatedEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin",
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
    LC_ALL: "C",
  } as NodeJS.ProcessEnv;
}

export type FixtureEntry =
  | {
      kind: "blob";
      path: Buffer | string;
      content: Buffer | string;
      mode?: "100644" | "100755";
    }
  | { kind: "symlink"; path: Buffer | string; target: string }
  | { kind: "gitlink"; path: Buffer | string; commit: string };

export type GitFixture = {
  root: string;
  bareDirectory: string;
  remoteUrl: string;
  /** Replaces the branch tip with a new commit built from `entries`. */
  commit(entries: FixtureEntry[], branch?: string): string;
  git(args: string[], input?: Buffer): Buffer;
};

export async function createGitFixture(
  prefix = "ei-git-fixture-",
): Promise<GitFixture> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const home = join(root, "home");
  await mkdir(home);
  const bareDirectory = join(root, "source.git");
  const env = isolatedEnv(home);
  const git = (args: string[], input?: Buffer) =>
    execFileSync(GIT, args, {
      env,
      cwd: root,
      input,
      maxBuffer: 256 * 1024 * 1024,
    });
  git(["init", "--bare", "--quiet", "--initial-branch=main", bareDirectory]);
  const inRepo = (args: string[], input?: Buffer) =>
    git([`--git-dir=${bareDirectory}`, ...args], input);

  function writeTree(entries: FixtureEntry[]): string {
    // Group nested paths into subtrees, as Git trees are hierarchical.
    type Node = { files: Buffer[]; dirs: Map<string, FixtureEntry[]> };
    const node: Node = { files: [], dirs: new Map() };
    for (const entry of entries) {
      const pathBytes = Buffer.isBuffer(entry.path)
        ? entry.path
        : Buffer.from(entry.path, "utf8");
      const slash = pathBytes.indexOf(0x2f);
      if (slash !== -1) {
        const dir = pathBytes.subarray(0, slash).toString("latin1");
        const rest = Buffer.from(pathBytes.subarray(slash + 1));
        const list = node.dirs.get(dir) ?? [];
        list.push({ ...entry, path: rest } as FixtureEntry);
        node.dirs.set(dir, list);
        continue;
      }
      let line: string;
      if (entry.kind === "blob") {
        const content = Buffer.isBuffer(entry.content)
          ? entry.content
          : Buffer.from(entry.content);
        const sha = inRepo(["hash-object", "-w", "--stdin"], content)
          .toString()
          .trim();
        line = `${entry.mode ?? "100644"} blob ${sha}\t`;
      } else if (entry.kind === "symlink") {
        const sha = inRepo(
          ["hash-object", "-w", "--stdin"],
          Buffer.from(entry.target),
        )
          .toString()
          .trim();
        line = `120000 blob ${sha}\t`;
      } else {
        line = `160000 commit ${entry.commit}\t`;
      }
      node.files.push(
        Buffer.concat([
          Buffer.from(line, "latin1"),
          pathBytes,
          Buffer.from([0]),
        ]),
      );
    }
    for (const [dir, children] of node.dirs) {
      const sha = writeTree(children);
      node.files.push(
        Buffer.concat([
          Buffer.from(`040000 tree ${sha}\t`, "latin1"),
          Buffer.from(dir, "latin1"),
          Buffer.from([0]),
        ]),
      );
    }
    return inRepo(["mktree", "-z", "--missing"], Buffer.concat(node.files))
      .toString()
      .trim();
  }

  return {
    root,
    bareDirectory,
    remoteUrl: `file://${bareDirectory}`,
    git: inRepo,
    commit(entries, branch = "main") {
      const tree = writeTree(entries);
      const sha = inRepo(["commit-tree", tree, "-m", "fixture"])
        .toString()
        .trim();
      inRepo(["update-ref", `refs/heads/${branch}`, sha]);
      inRepo(["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
      return sha;
    },
  };
}
