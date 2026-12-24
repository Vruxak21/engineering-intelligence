import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, symlink, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createGitRunner } from "../packages/ingestion/src/git.ts";
import {
  dangerousGitConfigKeys,
  inspectLocalGitDirectory,
  probeLocalGitIsolation,
} from "../packages/ingestion/src/local-git.ts";

/** ING-003: hostile local repositories. Set TEST_GIT_BINARY to a patched Git. */
const GIT = process.env.TEST_GIT_BINARY || "/usr/bin/git";
// Real path: macOS temp directories sit behind a /var symlink, which O_NOFOLLOW_ANY refuses.
const work = realpathSync(mkdtempSync(join(tmpdir(), "ing003-local-git-")));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function runner() {
  return createGitRunner({
    binary: GIT,
    homeDirectory: work,
    allowFileRemotesForTests: true,
    allowUnpatchedGitForLocalFixtures: true,
  });
}

let counter = 0;
async function repository() {
  const path = join(work, `repo${counter++}`);
  await runner().buildProbeRepository(path);
  return path;
}

describe("ING-003 local Git safety", () => {
  it("flags configuration that can include files or name programs", () => {
    expect(
      dangerousGitConfigKeys([
        { key: "core.bare", value: "false" },
        { key: "remote.origin.url", value: "https://example.invalid/x.git" },
        { key: "include.path", value: "/etc/other" },
        { key: "core.fsmonitor", value: "/tmp/x" },
        { key: "filter.lfs.smudge", value: "git-lfs smudge" },
        { key: "diff.x.textconv", value: "cat" },
        { key: "extensions.objectformat", value: "sha256" },
        { key: "foo.somecommand", value: "x" },
      ]),
    ).toEqual([
      "core.fsmonitor",
      "diff.x.textconv",
      "extensions.objectformat",
      "filter.lfs.smudge",
      "foo.somecommand",
      "include.path",
    ]);
  });

  it("accepts an ordinary repository", async () => {
    await expect(
      inspectLocalGitDirectory(await repository(), runner()),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["an include", "[include]\n\tpath = /etc/hosts\n"],
    ["fsmonitor", "[core]\n\tfsmonitor = /bin/echo\n"],
    ["a hooks path", "[core]\n\thooksPath = /tmp\n"],
    ["a filter", '[filter "x"]\n\tsmudge = cat\n'],
  ])("refuses %s", async (_label, config) => {
    const path = await repository();
    await appendFile(join(path, ".git", "config"), config);
    await expect(
      inspectLocalGitDirectory(path, runner()),
    ).rejects.toMatchObject({
      code: "local_git_unsafe",
    });
  });

  it("refuses alternates, commondir, links and gitfiles", async () => {
    const alternates = await repository();
    await mkdir(join(alternates, ".git", "objects", "info"), {
      recursive: true,
    });
    await writeFile(
      join(alternates, ".git", "objects", "info", "alternates"),
      "/elsewhere\n",
    );
    await expect(
      inspectLocalGitDirectory(alternates, runner()),
    ).rejects.toMatchObject({ code: "local_git_unsafe" });

    const common = await repository();
    await writeFile(join(common, ".git", "commondir"), "/elsewhere\n");
    await expect(
      inspectLocalGitDirectory(common, runner()),
    ).rejects.toMatchObject({ code: "local_git_unsafe" });

    const linked = await repository();
    await symlink("/etc", join(linked, ".git", "outside"));
    await expect(
      inspectLocalGitDirectory(linked, runner()),
    ).rejects.toMatchObject({ code: "local_git_unsafe" });

    const gitfile = join(work, `gitfile${counter++}`);
    await mkdir(gitfile);
    await writeFile(join(gitfile, ".git"), "gitdir: /elsewhere\n");
    await expect(
      inspectLocalGitDirectory(gitfile, runner()),
    ).rejects.toMatchObject({ code: "local_git_unsafe" });
  });

  it("clones a hostile repository without running any of its programs", async () => {
    const result = await probeLocalGitIsolation(runner());
    expect(result).toEqual({ safe: true });
  });
});
