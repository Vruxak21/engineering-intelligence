import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLocalStorage } from "../packages/storage/src/index.ts";
import { createGitRunner } from "../packages/ingestion/src/git.ts";
import { runRepositoryImport } from "../packages/ingestion/src/import-job.ts";
import { fetchGitHubMetadata } from "../packages/ingestion/src/github-metadata.ts";
import { createFakeImportStore } from "./helpers/fake-import-store.ts";
import { removeTree } from "./helpers/remove-tree.ts";

/**
 * Opt-in live check (acceptance I18): imports one tiny public GitHub repository over the
 * network with the production Git runner (no test seams). Runs only when
 * ING_LIVE_GITHUB=1 and GIT_BINARY points to a Git release with the November 2026
 * security fixes; it is skipped otherwise and never runs in the ordinary suites.
 */
const enabled =
  process.env.ING_LIVE_GITHUB === "1" && Boolean(process.env.GIT_BINARY);
const REPOSITORY = { owner: "octocat", name: "Hello-World" };

describe.runIf(enabled)("live public GitHub import (opt-in)", () => {
  it(`imports ${REPOSITORY.owner}/${REPOSITORY.name}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "ei-live-"));
    try {
      const storage = await createLocalStorage(root);
      const gitHome = await storage.ensureDirectory("repositories/git-home");
      const fake = createFakeImportStore({
        owner: REPOSITORY.owner,
        name: REPOSITORY.name,
        canonicalUrl: `https://github.com/${REPOSITORY.owner}/${REPOSITORY.name}.git`,
      });
      const result = await runRepositoryImport(
        {
          store: fake.store,
          git: createGitRunner({
            binary: process.env.GIT_BINARY!,
            homeDirectory: gitHome,
          }),
          storage,
          // A fresh private temporary root: ownership is trivially this test's.
          verifyStorage: async () => true,
          workerId: "live",
          limits: {
            cloneTimeoutMs: 120_000,
            maxCloneBytes: 64 * 1024 * 1024,
            minFreeBytes: 0,
            maxTreeEntries: 10_000,
            maxTreePathBytes: 64 * 1024 * 1024,
            maxFileBytes: 1024 * 1024,
          },
          fetchMetadata: (owner, repo, signal) =>
            fetchGitHubMetadata(owner, repo, { signal }),
        },
        fake.importId,
      );
      expect(result).toEqual({ outcome: "succeeded", unchanged: false });
      const snapshot = [...fake.state.snapshots.values()][0]!;
      expect(snapshot.status).toBe("published");
      expect(snapshot.commitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(snapshot.files.length).toBeGreaterThan(0);
    } finally {
      await removeTree(root);
    }
  }, 180_000);
});
