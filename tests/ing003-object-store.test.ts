import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createGitRunner, gitBlobSha } from "../packages/ingestion/src/git.ts";
import {
  planTrees,
  type StoredFile,
} from "../packages/ingestion/src/object-store.ts";

/**
 * ING-003: a source-only snapshot is blobs and trees in a bare repository, named by a ref
 * to the root tree. No commit is ever created. Uses the system Git (no network, no
 * remote): set TEST_GIT_BINARY to choose another.
 */
const GIT = process.env.TEST_GIT_BINARY || "/usr/bin/git";
const work = mkdtempSync(join(tmpdir(), "ing003-objects-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function runner() {
  return createGitRunner({
    binary: GIT,
    homeDirectory: work,
    allowFileRemotesForTests: true,
    allowUnpatchedGitForLocalFixtures: true,
  });
}

function git(gitDir: string, ...args: string[]) {
  return execFileSync(GIT, [`--git-dir=${gitDir}`, ...args], {
    env: {
      PATH: "/usr/bin:/bin",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  }).toString("utf8");
}

let counter = 0;
async function store(
  contents: Array<{ path: string; data: string; mode?: "100644" | "100755" }>,
) {
  const gitDir = join(work, `s${counter++}.git`);
  const git = runner();
  await git.initObjectStore(gitDir);
  const files: StoredFile[] = [];
  await git.writeBlobs(
    gitDir,
    async (writeBlob) => {
      for (const item of contents) {
        const blobSha = await writeBlob(Buffer.from(item.data));
        files.push({ path: item.path, mode: item.mode ?? "100644", blobSha });
      }
    },
    { timeoutMs: 30_000 },
  );
  const plan = planTrees(files);
  const shas = await git.makeTrees(gitDir, plan.records, { timeoutMs: 30_000 });
  await git.setSnapshotTreeRef(gitDir, plan.rootSha);
  return { gitDir, plan, shas };
}

describe("ING-003 source object store", () => {
  it("computes the same blob ids as Git", () => {
    expect(gitBlobSha(Buffer.from("hi\n"))).toBe(
      "45b983be36b73c0788dc9cbcb76cbb80fc7bb057",
    );
  });

  it("writes blobs and trees whose ids match the computed plan, with no commit", async () => {
    const { gitDir, plan, shas } = await store([
      { path: "src/a.ts", data: "export const a = 1;\n" },
      { path: "src/lib/b.ts", data: "b\n" },
      { path: "src-x.txt", data: "ordering: '-' sorts before '/'\n" },
      { path: "run.sh", data: "#!/bin/sh\n", mode: "100755" },
      { path: "README.md", data: "hello\n" },
    ]);
    expect(shas).toEqual(plan.expected);
    expect(git(gitDir, "rev-parse", "refs/revfolio/snapshot").trim()).toBe(
      plan.rootSha,
    );
    expect(git(gitDir, "cat-file", "-t", plan.rootSha).trim()).toBe("tree");
    const listing = git(gitDir, "ls-tree", "-r", "--full-tree", plan.rootSha);
    expect(listing).toContain("100755 blob");
    expect(listing).toContain("\tsrc/lib/b.ts");
    // No commit object exists anywhere in the store.
    const objects = git(
      gitDir,
      "cat-file",
      "--batch-all-objects",
      "--batch-check",
    );
    expect(objects).not.toMatch(/ commit /);
    expect(git(gitDir, "show", `${plan.rootSha}:src/lib/b.ts`)).toBe("b\n");
  });

  it("stores an empty snapshot as the empty tree", async () => {
    const { plan, shas } = await store([]);
    expect(plan.rootSha).toBe("4b825dc642cb6eb9a060e54bf8d69288fbee4904");
    expect(shas).toEqual([plan.rootSha]);
  });

  it("refuses paths a tree cannot hold", () => {
    const blobSha = gitBlobSha(Buffer.from("x"));
    expect(() =>
      planTrees([{ path: "a/../b", mode: "100644", blobSha }]),
    ).toThrow();
    expect(() =>
      planTrees([
        { path: "a", mode: "100644", blobSha },
        { path: "a/b", mode: "100644", blobSha },
      ]),
    ).toThrow();
  });
});
