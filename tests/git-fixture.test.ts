import { readdir, rm } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { createGitFixture, type GitFixture } from "./helpers/git-fixture.ts";

/**
 * T2-03: the Git fixture helper must never block a test run. Input goes through a file
 * descriptor instead of a synchronous pipe write, and every command is bounded.
 */
describe("Git fixture helper", () => {
  let fixture: GitFixture | undefined;
  afterEach(async () => {
    if (fixture) await rm(fixture.root, { recursive: true, force: true });
    fixture = undefined;
  });

  it("writes large blob input and leaves no input files behind", async () => {
    fixture = await createGitFixture("ei-fixture-input-");
    const content = Buffer.alloc(8 * 1024 * 1024, 0x61);
    const sha = fixture
      .git(
        [`--git-dir=${fixture.bareDirectory}`, "hash-object", "-w", "--stdin"],
        content,
      )
      .toString()
      .trim();
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    const size = fixture
      .git([`--git-dir=${fixture.bareDirectory}`, "cat-file", "-s", sha])
      .toString()
      .trim();
    expect(Number(size)).toBe(content.length);
    fixture.commit([{ kind: "blob", path: "a.txt", content: "a\n" }]);
    expect(
      (await readdir(fixture.root)).filter((name) =>
        name.startsWith(".input-"),
      ),
    ).toEqual([]);
  });

  it("stops a command that does not finish within its bound", async () => {
    fixture = await createGitFixture("ei-fixture-bound-", { timeoutMs: 300 });
    const started = performance.now();
    // A Git builtin that waits for clients indefinitely and starts no child process.
    const socket = `${fixture.root}/cache.sock`;
    expect(() => fixture!.git(["credential-cache--daemon", socket])).toThrow(
      /timed out after 300 ms/,
    );
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
