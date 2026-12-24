import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createLocalStorage,
  type LocalStorage,
} from "../packages/storage/src/index.ts";
import { sealReadOnly } from "../packages/ingestion/src/fs-utils.ts";
import {
  OWNERSHIP_MARKER_NAME,
  verifyStorageOwnership,
  type StorageIdentity,
} from "../packages/ingestion/src/storage-ownership.ts";
import {
  commandReferencesPath,
  createProcessGuard,
  createProcessTable,
  parseProcessTable,
  probeVerbatim,
  unverifiedCharacters,
  type ProcessEntry,
} from "../packages/ingestion/src/process-guard.ts";

let root: string;
let storage: LocalStorage;
const children: ChildProcess[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ei-guards-"));
  storage = await createLocalStorage(root);
});
afterEach(async () => {
  for (const child of children.splice(0))
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  await rm(root, { recursive: true, force: true });
});

const marker = () => join(root, "repositories", OWNERSHIP_MARKER_NAME);

function identity(overrides: Partial<StorageIdentity> = {}): StorageIdentity {
  return {
    installationId: randomUUID(),
    databaseOid: "16384",
    clusterId: "7451234567890123456",
    ...overrides,
  };
}

function markerFor(id: StorageIdentity) {
  return JSON.stringify({ version: 2, ...id });
}

describe("storage ownership (F-03, review A-1)", () => {
  it("claims empty storage once and then verifies it", async () => {
    const id = identity();
    await storage.ensureDirectory("repositories/git-home");
    await storage.ensureDirectory("repositories/tmp");
    expect(await verifyStorageOwnership(storage, id)).toEqual({
      state: "claimed",
      installationId: id.installationId,
    });
    expect(JSON.parse(await readFile(marker(), "utf8"))).toEqual({
      version: 2,
      ...id,
    });
    expect((await stat(marker())).mode & 0o077).toBe(0);
    expect(await verifyStorageOwnership(storage, id)).toEqual({
      state: "verified",
      installationId: id.installationId,
    });
    // No temporary marker files are left behind.
    expect((await readdir(join(root, "repositories"))).sort()).toEqual(
      [OWNERSHIP_MARKER_NAME, "git-home", "tmp"].sort(),
    );
  });

  it("never claims storage that already holds repository data", async () => {
    for (const plant of [
      () =>
        storage.ensureDirectory(
          `repositories/${randomUUID()}/${randomUUID()}.git`,
        ),
      () => storage.ensureDirectory(`repositories/tmp/${randomUUID()}.abcd`),
      () => writeFile(join(root, "repositories", "notes.txt"), "x"),
      () => storage.ensureDirectory("repositories/unknown"),
    ]) {
      await rm(join(root, "repositories"), { recursive: true, force: true });
      await storage.ensureDirectory("repositories");
      await plant();
      expect(await verifyStorageOwnership(storage, identity())).toEqual({
        state: "unverified",
        reason: "storage_not_empty",
      });
      await expect(stat(marker())).rejects.toThrow();
    }
  });

  it("refuses a copied or restored database: same installation id, different database or cluster", async () => {
    const original = identity();
    await storage.ensureDirectory("repositories");
    await writeFile(marker(), markerFor(original));
    for (const copy of [
      // A dump restored into another database, or CREATE DATABASE … TEMPLATE.
      { ...original, databaseOid: "16999" },
      // A restore into a fresh cluster whose first database got the same OID.
      { ...original, clusterId: "7450000000000000001" },
      // Another installation altogether.
      identity(),
    ]) {
      expect(await verifyStorageOwnership(storage, copy)).toEqual({
        state: "unverified",
        reason: "marker_mismatch",
      });
    }
    expect(await verifyStorageOwnership(storage, original)).toEqual({
      state: "verified",
      installationId: original.installationId,
    });
  });

  it("never upgrades a version 1 marker automatically", async () => {
    const id = identity();
    await storage.ensureDirectory("repositories");
    const v1 = JSON.stringify({
      version: 1,
      installationId: id.installationId,
    });
    await writeFile(marker(), v1);
    expect(await verifyStorageOwnership(storage, id)).toEqual({
      state: "unverified",
      reason: "marker_outdated",
    });
    expect(await readFile(marker(), "utf8")).toBe(v1);
  });

  it("refuses an invalid, oversized or symlinked marker", async () => {
    const id = identity();
    await storage.ensureDirectory("repositories");
    for (const content of [
      "not json",
      JSON.stringify({ version: 2, installationId: id.installationId }),
      JSON.stringify({ version: 2, ...id, databaseOid: "16384; DROP" }),
      JSON.stringify({ version: 3, ...id }),
      "x".repeat(5000),
    ]) {
      await writeFile(marker(), content);
      expect(await verifyStorageOwnership(storage, id)).toEqual({
        state: "unverified",
        reason: "marker_invalid",
      });
    }
    await rm(marker());
    const outside = join(root, "outside.json");
    await writeFile(outside, markerFor(id));
    await symlink(outside, marker());
    expect(await verifyStorageOwnership(storage, id)).toEqual({
      state: "unverified",
      reason: "marker_invalid",
    });
  });

  it("does nothing without a complete database identity", async () => {
    for (const missing of [
      null,
      { ...identity(), installationId: "not-a-uuid" },
      { ...identity(), clusterId: "" },
    ])
      expect(await verifyStorageOwnership(storage, missing)).toEqual({
        state: "unverified",
        reason: "database_unavailable",
      });
    await expect(stat(marker())).rejects.toThrow();
  });

  it("lets exactly one of two concurrent claims win", async () => {
    await storage.ensureDirectory("repositories");
    const [a, b] = [identity(), identity()];
    const results = await Promise.all([
      verifyStorageOwnership(storage, a),
      verifyStorageOwnership(storage, b),
    ]);
    const owner = JSON.parse(await readFile(marker(), "utf8")).installationId;
    expect([a.installationId, b.installationId]).toContain(owner);
    expect(results.filter((result) => result.state === "claimed")).toHaveLength(
      1,
    );
    expect(results.filter((result) => result.state === "unverified")).toEqual([
      { state: "unverified", reason: "marker_mismatch" },
    ]);
  });
});

describe("read-only snapshots (plan 5.7)", () => {
  it("seals a snapshot (directories 0500, files 0400) and still removes it, never following links", async () => {
    const snapshot = await storage.ensureDirectory("repositories/s1/snap.git");
    await mkdir(join(snapshot, "objects", "ab"), { recursive: true });
    await writeFile(join(snapshot, "HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(snapshot, "objects", "ab", "cdef"), "blob");
    // A link to a directory outside the tree must keep its target's mode.
    const outside = await mkdtemp(join(tmpdir(), "ei-outside-"));
    const { chmod } = await import("node:fs/promises");
    await chmod(outside, 0o555);
    await symlink(outside, join(snapshot, "link"));
    try {
      await sealReadOnly(snapshot);
      const mode = async (path: string) => (await stat(path)).mode & 0o777;
      expect(await mode(snapshot)).toBe(0o500);
      expect(await mode(join(snapshot, "objects", "ab"))).toBe(0o500);
      expect(await mode(join(snapshot, "HEAD"))).toBe(0o400);
      expect(await mode(join(snapshot, "objects", "ab", "cdef"))).toBe(0o400);
      await expect(
        writeFile(join(snapshot, "objects", "ab", "new"), "x"),
      ).rejects.toMatchObject({ code: "EACCES" });
      await storage.removeDirectoryTree("repositories/s1/snap.git");
      await expect(stat(snapshot)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await mode(outside)).toBe(0o555);
    } finally {
      await chmod(outside, 0o700);
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("process guard (F-02)", () => {
  it("parses the process table and matches directory paths exactly", () => {
    expect(
      parseProcessTable(
        "  12  12 /usr/bin/git clone x /d/a.b/repo.git\n7 1 tail -f\n",
      ),
    ).toEqual([
      { pid: 12, pgid: 12, command: "/usr/bin/git clone x /d/a.b/repo.git" },
      { pid: 7, pgid: 1, command: "tail -f" },
    ]);
    expect(commandReferencesPath("git clone x /d/a.b/repo.git", "/d/a.b")).toBe(
      true,
    );
    expect(
      commandReferencesPath("git --git-dir=/d/a.b cat-file", "/d/a.b"),
    ).toBe(true);
    expect(
      commandReferencesPath("git clone x /d/a.bc/repo.git", "/d/a.b"),
    ).toBe(false);
    expect(commandReferencesPath("git clone x /x/d/a.b", "/d/a.b")).toBe(false);
    expect(commandReferencesPath("anything", "relative")).toBe(false);
  });

  it("signals only Git process groups seen in fresh snapshots, never stored PIDs", async () => {
    const path = "/data/repositories/tmp/abc.123456789012";
    const snapshots: ProcessEntry[][] = [
      [
        {
          pid: 100,
          pgid: 100,
          command: `/opt/git clone -- url ${path}/repo.git`,
        },
        { pid: 101, pgid: 100, command: "/opt/git-core/index-pack --stdin" },
        { pid: 200, pgid: 200, command: `/usr/bin/tail -f ${path}/log` },
        { pid: 300, pgid: 300, command: "/opt/git clone other" },
      ],
      // After SIGTERM the leader's PID was recycled by an unrelated process.
      [
        { pid: 100, pgid: 100, command: "/usr/bin/vim notes" },
        { pid: 200, pgid: 200, command: `/usr/bin/tail -f ${path}/log` },
      ],
      [{ pid: 200, pgid: 200, command: `/usr/bin/tail -f ${path}/log` }],
    ];
    const signals: string[] = [];
    const guard = createProcessGuard({
      table: async () => snapshots.shift() ?? [],
      signal: (pid, signal) => {
        signals.push(`${signal}:${pid}`);
      },
      sleep: async () => undefined,
    });
    // The non-Git process naming the directory is never signalled, and keeps it busy.
    expect(await guard.stopGitProcesses(path)).toBe("busy");
    expect(signals).toEqual(["SIGTERM:100", "SIGTERM:101"]);
  });

  it("fails closed for paths ps may not print verbatim (review A-2)", async () => {
    const path = "/Users/José/Équipe/data/repositories/tmp/abc.123456789012";
    // ps under LC_ALL=C prints the path vis-encoded, so a raw match can never succeed.
    const encoded = [
      {
        pid: 100,
        pgid: 100,
        command: `/opt/git clone -- url /Users/JosM-CM-)/M-CM^Iquipe/data/repositories/tmp/abc.123456789012/repo.git`,
      },
    ];
    const probed: string[] = [];
    const signals: string[] = [];
    const refuse = createProcessGuard({
      table: async () => encoded,
      signal: (pid, signal) => signals.push(`${signal}:${pid}`),
      sleep: async () => undefined,
      probe: async (characters) => {
        probed.push(characters);
        return false;
      },
    });
    expect(await refuse.status(path)).toBe("unknown");
    expect(await refuse.stopGitProcesses(path)).toBe("unknown");
    expect(await refuse.diagnose(path)).toBe("path_not_representable");
    expect(signals).toEqual([]);
    expect(probed[0]).toBe(unverifiedCharacters(path));
    expect(unverifiedCharacters(path)).toBe("Éé");

    // When the probe shows ps prints these characters verbatim, matching works again,
    // and one probe serves every path under the same root.
    let probes = 0;
    const verbatim = createProcessGuard({
      table: async () => [
        { pid: 7, pgid: 7, command: `/usr/bin/tail -f ${path}/log` },
      ],
      probe: async () => {
        probes += 1;
        return true;
      },
    });
    expect(await verbatim.status(path)).toBe("busy");
    expect(await verbatim.status(`${path}x`)).toBe("idle");
    expect(probes).toBe(1);
    expect(await verbatim.diagnose(path)).toBe("ok");
  });

  it("treats control characters and backslashes as needing proof", async () => {
    expect(unverifiedCharacters("/a b/c-d_e.f")).toBe("");
    expect(unverifiedCharacters("/a\\b")).toBe("\\");
    const guard = createProcessGuard({
      table: async () => [{ pid: 1, pgid: 1, command: "/sbin/launchd" }],
      probe: async () => true,
    });
    // Control characters are never trusted, even if a probe claimed otherwise.
    expect(await guard.status("/data/new\nline")).toBe("unknown");
    expect(await guard.status("/data/back\\slash")).toBe("idle");
  });

  it("probes the real process table for a non-ASCII directory", async () => {
    const directory = join(root, "Équipe-données.0123456789ab");
    await mkdir(directory);
    await writeFile(join(directory, "log"), "x\n");
    const table = createProcessTable();
    const verbatim = await probeVerbatim(
      table,
      "Équipe-données",
      (ms) => new Promise((done) => setTimeout(done, ms)),
    );
    const tail = spawn("/usr/bin/tail", ["-f", join(directory, "log")], {
      stdio: "ignore",
    });
    children.push(tail);
    await new Promise((done) => setTimeout(done, 300));
    const guard = createProcessGuard({ graceMs: 100 });
    // Either ps shows the path verbatim (so the reader is found) or the check is
    // unknown; it is never "idle" while the reader runs.
    const state = await guard.status(directory);
    expect(state).toBe(verbatim ? "busy" : "unknown");
    tail.kill("SIGKILL");
    await new Promise((done) => tail.once("exit", done));
    expect(await guard.status(directory)).toBe(verbatim ? "idle" : "unknown");
    // No probe process is left running.
    const leftovers = ((await table()) ?? []).filter((entry) =>
      /ei-ps-probe-[0-9a-f]{12}-/.test(entry.command),
    );
    expect(leftovers).toEqual([]);
  });

  it("fails closed when the process table cannot be read", async () => {
    const guard = createProcessGuard({ table: async () => null });
    expect(await guard.status("/x/y")).toBe("unknown");
    expect(await guard.stopGitProcesses("/x/y")).toBe("unknown");
    expect(await createProcessTable("/nonexistent/ps")()).toBeNull();
  });

  it("finds and stops a real detached Git-named process, and leaves other programs alone", async () => {
    const directory = join(root, "tmp-dir.0123456789ab");
    await mkdir(directory);
    await writeFile(join(directory, "log"), "x\n");
    const bin = join(root, "bin");
    await mkdir(bin);
    // A Git-named executable (symlink to tail) so the command line looks like Git's.
    await symlink("/usr/bin/tail", join(bin, "git"));
    const gitLike = spawn(join(bin, "git"), ["-f", join(directory, "log")], {
      detached: true,
      stdio: "ignore",
    });
    const other = spawn("/usr/bin/tail", ["-f", join(directory, "log")], {
      stdio: "ignore",
    });
    children.push(gitLike, other);
    const guard = createProcessGuard({ graceMs: 300 });
    let ready = false;
    for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
      const table = await createProcessTable()();
      ready =
        (table ?? []).filter((entry) =>
          commandReferencesPath(entry.command, directory),
        ).length === 2;
      if (!ready) await new Promise((done) => setTimeout(done, 50));
    }
    expect(ready).toBe(true);
    expect(await guard.status(directory)).toBe("busy");
    expect(await guard.stopGitProcesses(directory)).toBe("busy");
    await new Promise((done) => setTimeout(done, 100));
    expect(gitLike.signalCode ?? gitLike.exitCode).not.toBeNull();
    expect(other.exitCode).toBeNull();
    expect(other.signalCode).toBeNull();
    other.kill("SIGKILL");
    await new Promise((done) => other.once("exit", done));
    expect(await guard.status(directory)).toBe("idle");
  });
});
