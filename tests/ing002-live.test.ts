import { spawnSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLocalStorage } from "../packages/storage/src/index.ts";
import {
  createGitHubClient,
  createGitRunner,
  fetchGitHubMetadata,
  ImportError,
} from "../packages/ingestion/src/index.ts";
import { RULES_VERSION } from "../packages/ingestion/src/discovery.ts";
import {
  runRepositoryImport,
  snapshotDirectory,
  type ImportJobDependencies,
} from "../packages/ingestion/src/import-job.ts";
import { createFakeImportStore } from "./helpers/fake-import-store.ts";

/**
 * ING-002 owner-operated live check (P20, Q7). Runs the production REST client, Git runner
 * and import job against github.com with the owner's own fine-grained token, and checks:
 * - identity and the token-expiry header (G10);
 * - access isolation: a private repository the token was NOT granted is invisible to
 *   discovery, refused by the REST API and refused by Git (G7). Discovery alone does not
 *   prove isolation, so every layer is checked against the denied repository;
 * - read-only access: GitHub refuses the push (receive-pack) endpoint;
 * - an authenticated import through the Git extraHeader (G2), and a re-import;
 * - no token or Basic value in process arguments, the clone, its config or job events.
 *
 * Skipped unless ING002_LIVE=1. The token is read from an owner-only file and never from
 * an environment variable or the command line. Assertions compare booleans, codes and
 * counts only, so a failure cannot print the token. See docs/reports/ING-002-testing.md,
 * section 9.
 */

const NAME_PATTERN = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const enabled =
  process.env.ING002_LIVE === "1" &&
  Boolean(process.env.GIT_BINARY) &&
  Boolean(process.env.ING002_LIVE_TOKEN_FILE) &&
  NAME_PATTERN.test(process.env.ING002_LIVE_REPOSITORY ?? "") &&
  NAME_PATTERN.test(process.env.ING002_LIVE_DENIED_REPOSITORY ?? "");
const [OWNER, NAME] = (process.env.ING002_LIVE_REPOSITORY ?? "/").split(
  "/",
) as [string, string];
const [DENIED_OWNER, DENIED_NAME] = (
  process.env.ING002_LIVE_DENIED_REPOSITORY ?? "/"
).split("/") as [string, string];
const EXPECTED_PRIVATE_COUNT = process.env.ING002_LIVE_EXPECTED_PRIVATE_COUNT;
const MAX_EXPIRY_DAYS = Number(process.env.ING002_LIVE_MAX_EXPIRY_DAYS ?? "0");
// A fixed, never-issued token-shaped value for the rejection checks.
const BOGUS_TOKEN = `github_pat_${"0".repeat(82)}`;
const report = (value: Record<string, unknown>) =>
  console.info(JSON.stringify(value));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function readTokenFile(path: string): Promise<string> {
  const info = await lstat(path);
  if (!info.isFile()) throw new Error("token file must be a regular file");
  if (process.getuid && info.uid !== process.getuid())
    throw new Error("token file must be owned by you");
  if ((info.mode & 0o077) !== 0)
    throw new Error("token file must have mode 0600");
  const token = (await readFile(path, "utf8")).trim();
  if (!/^github_pat_[A-Za-z0-9_]{20,244}$/.test(token))
    throw new Error("token file must hold one fine-grained token");
  return token;
}

async function filesUnder(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

describe.runIf(enabled)("ING-002 live GitHub verification (opt-in)", () => {
  const client = createGitHubClient();
  const url = `https://github.com/${OWNER}/${NAME}.git`;
  const deniedUrl = `https://github.com/${DENIED_OWNER}/${DENIED_NAME}.git`;

  it("reports the token's identity and expiry", async () => {
    const token = await readTokenFile(process.env.ING002_LIVE_TOKEN_FILE!);
    const user = await client.getAuthenticatedUser(token);
    expect(user.ok).toBe(true);
    if (!user.ok) return;
    const expiresInDays =
      user.expiresAt === null
        ? null
        : Math.round((Date.parse(user.expiresAt) - Date.now()) / 86_400_000);
    report({
      check: "identity_and_expiry",
      loginIsRepositoryOwner: same(user.user.login, OWNER),
      expiryHeaderSent: user.expiresAt !== null,
      expiresInDays,
    });
    expect(same(user.user.login, OWNER)).toBe(true);
    // G10: GitHub sends the expiry of a token that has one.
    expect(user.expiresAt).not.toBeNull();
    expect(expiresInDays!).toBeGreaterThanOrEqual(0);
    if (MAX_EXPIRY_DAYS > 0)
      expect(expiresInDays!).toBeLessThanOrEqual(MAX_EXPIRY_DAYS);

    const rejected = await client.getAuthenticatedUser(BOGUS_TOKEN);
    expect(rejected.ok ? "ok" : rejected.code).toBe("credential_invalid");
  }, 60_000);

  it("isolates access through the REST API: discovery and direct lookup", async () => {
    const token = await readTokenFile(process.env.ING002_LIVE_TOKEN_FILE!);
    const discovered: { owner: string; name: string; private: boolean }[] = [];
    for (const visibility of ["private", "all"] as const) {
      let page: number | null = 1;
      let pages = 0;
      while (page !== null && pages < 50) {
        const result = await client.listRepositories(token, {
          page,
          visibility,
        });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        if (visibility === "private") discovered.push(...result.repositories);
        else
          expect(
            result.repositories.some(
              (r) => same(r.owner, DENIED_OWNER) && same(r.name, DENIED_NAME),
            ),
          ).toBe(false);
        page = result.nextPage;
        pages += 1;
      }
    }
    const grantedListed = discovered.some(
      (r) => same(r.owner, OWNER) && same(r.name, NAME),
    );
    const deniedListed = discovered.some(
      (r) => same(r.owner, DENIED_OWNER) && same(r.name, DENIED_NAME),
    );
    const granted = await client.getRepository(token, OWNER, NAME);
    const denied = await client.getRepository(token, DENIED_OWNER, DENIED_NAME);
    report({
      check: "rest_isolation",
      privateRepositoriesListed: discovered.length,
      grantedListed,
      deniedListed,
      grantedLookup: granted.ok ? "ok" : granted.code,
      deniedLookup: denied.ok ? "ok" : denied.code,
    });
    expect(grantedListed).toBe(true);
    expect(deniedListed).toBe(false);
    if (EXPECTED_PRIVATE_COUNT)
      expect(discovered.length).toBe(Number(EXPECTED_PRIVATE_COUNT));
    expect(granted.ok && granted.repository.private).toBe(true);
    expect(denied.ok ? "ok" : denied.code).toBe("not_found_or_no_access");
  }, 120_000);

  it("isolates access through Git and refuses writes", async () => {
    const token = await readTokenFile(process.env.ING002_LIVE_TOKEN_FILE!);
    const root = await mkdtemp(join(tmpdir(), "ei-ing002-live-git-"));
    try {
      const git = createGitRunner({
        binary: process.env.GIT_BINARY!,
        homeDirectory: root,
      });
      const code = (promise: Promise<unknown>) =>
        promise.then(
          () => "ok",
          (error) => (error instanceof ImportError ? error.code : "other"),
        );
      const results = {
        anonymousGranted: await code(git.lsRemoteHead(url)),
        bogusTokenGranted: await code(
          git.lsRemoteHead(url, { auth: { token: BOGUS_TOKEN } }),
        ),
        tokenDenied: await code(
          git.lsRemoteHead(deniedUrl, { auth: { token } }),
        ),
        tokenGranted: await code(git.lsRemoteHead(url, { auth: { token } })),
      };
      // Read-only: GitHub must refuse the push endpoint. This is the advertisement
      // request a push starts with; it sends nothing and changes nothing.
      const basic = Buffer.from(`revfolio:${token}`).toString("base64");
      const push = await fetch(
        `https://github.com/${OWNER}/${NAME}.git/info/refs?service=git-receive-pack`,
        {
          headers: { authorization: `Basic ${basic}` },
          redirect: "manual",
        },
      );
      await push.body?.cancel();
      report({ check: "git_isolation", ...results, pushStatus: push.status });
      expect(results).toEqual({
        anonymousGranted: "not_found_or_private",
        bogusTokenGranted: "credential_invalid",
        tokenDenied: "access_denied",
        tokenGranted: "ok",
      });
      expect([401, 403, 404]).toContain(push.status);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("imports and re-imports the private repository, leaving no trace", async () => {
    const token = await readTokenFile(process.env.ING002_LIVE_TOKEN_FILE!);
    const basic = Buffer.from(`revfolio:${token}`).toString("base64");
    const root = await mkdtemp(join(tmpdir(), "ei-ing002-live-"));
    try {
      const storage = await createLocalStorage(root);
      const gitHome = await storage.ensureDirectory("repositories/git-home");
      const git = createGitRunner({
        binary: process.env.GIT_BINARY!,
        homeDirectory: gitHome,
      });
      const events: string[] = [];
      let credentialRequests = 0;
      const dependencies = (
        store: ImportJobDependencies["store"],
      ): ImportJobDependencies => ({
        store,
        git,
        storage,
        verifyStorage: async () => true,
        workerId: "live",
        limits: {
          cloneTimeoutMs: 300_000,
          maxCloneBytes: 512 * 1024 * 1024,
          minFreeBytes: 0,
          maxTreeEntries: 200_000,
          maxTreePathBytes: 64 * 1024 * 1024,
          maxFileBytes: 1024 * 1024,
        },
        fetchMetadata: (owner, repo, signal, auth) =>
          fetchGitHubMetadata(owner, repo, { signal, token: auth?.token }),
        resolveCredential: async () => {
          credentialRequests += 1;
          return { token };
        },
        onEvent: (event) => events.push(JSON.stringify(event)),
      });
      const access = {
        mode: "connection" as const,
        connectionId: "live-connection",
      };

      let leakedToArguments = false;
      let sampling = true;
      const sampler = (async () => {
        while (sampling) {
          const table = spawnSync("ps", ["-ax", "-ww", "-o", "command="], {
            encoding: "utf8",
          }).stdout;
          leakedToArguments ||= table.includes(token) || table.includes(basic);
          await new Promise((done) => setTimeout(done, 20));
        }
      })();

      // First import: a full authenticated clone through the extraHeader (G2).
      const first = createFakeImportStore({
        owner: OWNER,
        name: NAME,
        canonicalUrl: url,
        access,
      });
      const imported = await runRepositoryImport(
        dependencies(first.store),
        first.importId,
      );
      const [snapshotId, snapshot] = [...first.state.snapshots.entries()][0]!;

      // Re-import: the repository now has a current snapshot at that commit, so the job
      // asks GitHub (with the token) for the head and finds it unchanged.
      const second = createFakeImportStore({
        owner: OWNER,
        name: NAME,
        canonicalUrl: url,
        access,
        currentSnapshot: {
          id: snapshotId,
          commitSha: snapshot.commitSha,
          rulesVersion: RULES_VERSION,
        },
      });
      const from = join(root, snapshotDirectory(first.storageId, snapshotId));
      const to = join(root, snapshotDirectory(second.storageId, snapshotId));
      await mkdir(dirname(to), { recursive: true });
      await rename(from, to);
      const reimported = await runRepositoryImport(
        dependencies(second.store),
        second.importId,
      );
      sampling = false;
      await sampler;

      report({
        check: "import_and_reimport",
        import: imported.outcome,
        files: snapshot.files.length,
        visibility: first.state.metadata.visibility,
        reimport: reimported.outcome,
        reimportUnchanged:
          reimported.outcome === "succeeded" && reimported.unchanged,
        credentialRequests,
      });
      expect(imported).toEqual({ outcome: "succeeded", unchanged: false });
      expect(snapshot.status).toBe("published");
      expect(first.state.metadata.visibility).toBe("private");
      expect(reimported).toEqual({ outcome: "succeeded", unchanged: true });
      expect(credentialRequests).toBeGreaterThanOrEqual(2);

      expect(leakedToArguments).toBe(false);
      const stateText =
        JSON.stringify(first.state) +
        JSON.stringify(second.state) +
        events.join("\n");
      expect(stateText.includes(token) || stateText.includes(basic)).toBe(
        false,
      );
      let leakedToDisk = false;
      let configMentionsHeader = false;
      for (const file of await filesUnder(join(root, "repositories"))) {
        const content = await readFile(file);
        leakedToDisk ||=
          content.includes(Buffer.from(token)) ||
          content.includes(Buffer.from(basic));
        if (file.endsWith("/config"))
          configMentionsHeader ||= /extraheader|authorization/i.test(
            content.toString("utf8"),
          );
      }
      report({
        check: "no_trace",
        processArguments: leakedToArguments,
        storage: leakedToDisk,
        gitConfigHeader: configMentionsHeader,
      });
      expect(leakedToDisk).toBe(false);
      expect(configMentionsHeader).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 600_000);
});
