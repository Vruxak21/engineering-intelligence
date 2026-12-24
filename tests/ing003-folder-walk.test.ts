import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import {
  link,
  mkdir,
  open as openFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createExclusionMatcher } from "../packages/ingestion/src/exclusion-patterns.ts";
import {
  createLocalSourceAccess,
  folderPruneReason,
  parseLocalRoots,
  probeLocalSupport,
  type LocalSourceAccess,
} from "../packages/ingestion/src/local-source.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "ing003-walk-")));
const root = join(base, "root");
const project = join(root, "project");
const outside = join(base, "outside");
const dataDir = join(project, "revfolio-data");
let access: LocalSourceAccess;

beforeAll(async () => {
  await mkdir(join(project, "src", "lib"), { recursive: true });
  await mkdir(join(project, "node_modules", "pkg"), { recursive: true });
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(join(project, "docs"), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(project, "src", "a.ts"), "export const a = 1;\n");
  await writeFile(join(project, "src", "lib", "b.ts"), "b\n");
  await writeFile(join(project, "node_modules", "pkg", "index.js"), "x\n");
  await writeFile(join(project, ".git", "HEAD"), "ref: refs/heads/main\n");
  await writeFile(join(project, "docs", "guide.md"), "# guide\n");
  await writeFile(join(dataDir, "secret.key"), "nope\n");
  await writeFile(join(outside, "private.txt"), "outside the root\n");
  await symlink(join(outside, "private.txt"), join(project, "link.txt"));
  await symlink(outside, join(project, "linked-dir"));
  await writeFile(join(project, "original.txt"), "hard\n");
  await link(join(project, "original.txt"), join(project, "hardlink.txt"));
  execFileSync("/usr/bin/mkfifo", [join(project, "pipe")]);
  await writeFile(
    join(project, Buffer.from([0x62, 0x61, 0x64, 0xff]).toString("latin1")),
    "x",
  ).catch(() => undefined);
  access = await createLocalSourceAccess({
    roots: [root],
    protectedPaths: [dataDir],
  });
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("ING-003 local folder walking", () => {
  it("parses configured roots", () => {
    expect(parseLocalRoots("")).toEqual([]);
    expect(parseLocalRoots("/a:/b\n/a")).toEqual(["/a", "/b"]);
    expect(() => parseLocalRoots("relative/path")).toThrow();
  });

  it("refuses symlinked parents on this platform (start-up probe)", async () => {
    const support = await probeLocalSupport();
    if (process.platform === "darwin" || process.platform === "linux")
      expect(support).toMatchObject({ supported: true });
  });

  it("only resolves selections inside a configured root", async () => {
    expect(await access.resolveSelection(project)).toMatchObject({
      realPath: project,
    });
    expect(await access.resolveSelection(outside)).toBeNull();
    expect(await access.resolveSelection("relative")).toBeNull();
    // A link inside the root that points outside resolves outside and is refused.
    expect(
      await access.resolveSelection(join(project, "linked-dir")),
    ).toBeNull();
    expect(await access.resolveSelection(dataDir)).toBeNull();
  });

  it("walks without following links and classifies what it cannot read", async () => {
    const walker = await access.openWalker(project);
    try {
      const matcher = createExclusionMatcher(["docs/"]);
      const entries = await walker.walk(
        { maxEntries: 1000, maxPathBytes: 1 << 20, maxDepth: 32 },
        folderPruneReason(matcher),
      );
      const byPath = new Map(
        entries.map((entry) => [entry.pathBytes.toString("latin1"), entry]),
      );
      expect(byPath.get("src/a.ts")).toMatchObject({
        kind: "file",
        walkReason: null,
      });
      expect(byPath.get("src/lib/b.ts")).toMatchObject({ kind: "file" });
      expect(byPath.get("node_modules")).toMatchObject({
        kind: "directory",
        walkReason: "vendored_or_generated",
      });
      expect(byPath.has("node_modules/pkg/index.js")).toBe(false);
      expect(byPath.get(".git")).toMatchObject({
        kind: "directory",
        walkReason: "vcs_metadata",
      });
      expect(byPath.get("docs")).toMatchObject({
        kind: "directory",
        walkReason: "user_excluded",
      });
      expect(byPath.get("link.txt")).toMatchObject({ kind: "symlink" });
      expect(byPath.get("linked-dir")).toMatchObject({ kind: "symlink" });
      expect(byPath.get("hardlink.txt")).toMatchObject({
        walkReason: "special_file",
      });
      expect(byPath.get("original.txt")).toMatchObject({
        walkReason: "special_file",
      });
      expect(byPath.get("pipe")).toMatchObject({ kind: "special" });
      expect(byPath.get("revfolio-data")).toMatchObject({
        kind: "directory",
        walkReason: "outside_root",
      });
      expect(
        [...byPath.keys()].some((path) => path.includes("private.txt")),
      ).toBe(false);
      const content = await walker.readFile(byPath.get("src/a.ts")!, 1 << 20);
      expect(content.toString()).toBe("export const a = 1;\n");
    } finally {
      await walker.close();
    }
  });

  it("stops with source_changed when a file changes after it was listed", async () => {
    const walker = await access.openWalker(project);
    try {
      const entries = await walker.walk(
        { maxEntries: 1000, maxPathBytes: 1 << 20, maxDepth: 32 },
        folderPruneReason(undefined),
      );
      const entry = entries.find(
        (item) => item.pathBytes.toString() === "src/lib/b.ts",
      )!;
      await writeFile(join(project, "src", "lib", "b.ts"), "changed content\n");
      await expect(walker.readFile(entry, 1 << 20)).rejects.toMatchObject({
        code: "source_changed",
      });
      await writeFile(join(project, "src", "lib", "b.ts"), "b\n");
      const later = new Date(Date.now() + 5000);
      await utimes(join(project, "src", "lib", "b.ts"), later, later);
      await expect(walker.readFile(entry, 1 << 20)).rejects.toMatchObject({
        code: "source_changed",
      });
    } finally {
      await walker.close();
    }
  });

  it("never selects a folder inside a protected one, however deep (review LOC-1)", async () => {
    const nested = join(dataDir, "repositories", "uploads");
    await mkdir(nested, { recursive: true });
    for (const path of [dataDir, join(dataDir, "repositories"), nested]) {
      expect(await access.resolveSelection(path), path).toBeNull();
      await expect(access.openWalker(path)).rejects.toMatchObject({
        code: "source_missing",
      });
      await expect(access.listDirectories(path, 10)).rejects.toMatchObject({
        code: "source_missing",
      });
      await expect(access.pinGitFolder(path)).rejects.toMatchObject({
        code: "source_missing",
      });
    }
    // A link to it from an allowed folder resolves into it, and is refused as well.
    await symlink(nested, join(project, "src", "to-uploads"));
    expect(
      await access.resolveSelection(join(project, "src", "to-uploads")),
    ).toBeNull();
    await rm(join(project, "src", "to-uploads"));
    // Its neighbours stay selectable.
    expect(await access.resolveSelection(join(project, "src"))).not.toBeNull();
  });

  it("protects a folder that is created after start-up (review LOC-1)", async () => {
    const late = join(root, "late", "secrets");
    const other = await createLocalSourceAccess({
      roots: [root],
      protectedPaths: [late],
    });
    await mkdir(join(late, "inner"), { recursive: true });
    expect(await other.resolveSelection(late)).toBeNull();
    expect(await other.resolveSelection(join(late, "inner"))).toBeNull();
    expect(await other.resolveSelection(join(root, "late"))).not.toBeNull();
    const walker = await other.openWalker(join(root, "late"));
    try {
      const entries = await walker.walk(
        { maxEntries: 100, maxPathBytes: 1 << 20, maxDepth: 32 },
        folderPruneReason(undefined),
      );
      expect(
        entries.map((entry) => [entry.pathBytes.toString(), entry.walkReason]),
      ).toEqual([["secrets", "outside_root"]]);
    } finally {
      await walker.close();
    }
    await rm(join(root, "late"), { recursive: true });
  });

  it("refuses prohibited roots: the file system, homes and protected folders (review LOC-1, LOC-8)", async () => {
    const home = join(base, "homes", "owner");
    const code = join(home, "code");
    await mkdir(join(dataDir, "nested-root"), { recursive: true });
    await mkdir(code, { recursive: true });
    await symlink(home, join(base, "home-link"));
    const configured = await createLocalSourceAccess({
      roots: [
        "/",
        home,
        join(base, "home-link"),
        join(base, "homes"),
        dataDir,
        join(dataDir, "nested-root"),
        join(base, "does-not-exist"),
        code,
      ],
      protectedPaths: [dataDir],
      homeDirectories: [home],
    });
    expect(configured.roots.map((item) => item.path)).toEqual([code]);
    expect(configured.refusedRoots).toEqual([
      "filesystem_root",
      "home_directory",
      "home_directory",
      "home_directory",
      "protected",
      "protected",
      "missing",
    ]);
    expect(await configured.resolveSelection(home)).toBeNull();
    // By default the homes are this user's real ones.
    const defaults = await createLocalSourceAccess({
      roots: [homedir()],
      protectedPaths: [],
    });
    expect(defaults.roots).toEqual([]);
    expect(defaults.refusedRoots).toEqual(["home_directory"]);
  });

  it.runIf(
    process.platform === "darwin" &&
      existsSync(`/System/Volumes/Data${homedir()}`),
  )(
    "refuses the macOS data volume, which contains the same homes (review LOC-8)",
    async () => {
      const access = await createLocalSourceAccess({
        roots: [
          "/System/Volumes/Data",
          "/System/Volumes",
          `/System/Volumes/Data${homedir()}`,
        ],
        protectedPaths: [],
      });
      expect(access.roots).toEqual([]);
      expect(access.refusedRoots).toEqual([
        "home_directory",
        "home_directory",
        "home_directory",
      ]);
    },
  );

  it("detects a rewrite in place during the read that keeps the size (review LOC-4)", async () => {
    const path = join(project, "torn.txt");
    const size = 4 * 1024 * 1024;
    await writeFile(path, Buffer.alloc(size, 0x61));
    const walker = await access.openWalker(project);
    try {
      const entries = await walker.walk(
        { maxEntries: 1000, maxPathBytes: 1 << 20, maxDepth: 32 },
        folderPruneReason(undefined),
      );
      const entry = entries.find(
        (item) => item.pathBytes.toString() === "torn.txt",
      )!;
      expect((await walker.readFile(entry, size)).length).toBe(size);
      // Deterministic: the rewrite happens between the read's first check and its end.
      const probe = await openFile(path, "r");
      const prototype = Object.getPrototypeOf(probe) as {
        read: (...args: unknown[]) => Promise<{ bytesRead: number }>;
      };
      await probe.close();
      const original = prototype.read;
      let rewritten = false;
      prototype.read = async function (this: unknown, ...args: unknown[]) {
        const result = await original.apply(this, args);
        if (!rewritten) {
          rewritten = true;
          const writer = await openFile(path, "r+");
          await writer.write(Buffer.alloc(1024, 0x62), 0, 1024, size - 1024);
          await writer.close();
          // Even with its modification time put back, the change time gives it away.
          const walked = new Date(entry.identity!.mtimeMs);
          await utimes(path, walked, walked);
        }
        return result;
      };
      try {
        await expect(walker.readFile(entry, size)).rejects.toMatchObject({
          code: "source_changed",
        });
        expect(rewritten).toBe(true);
      } finally {
        prototype.read = original;
      }
    } finally {
      await walker.close();
      await rm(path);
    }
  });

  it("notices a repository or its .git that was replaced after it was pinned (review LOC-2)", async () => {
    const repo = join(root, "pinned");
    await mkdir(join(repo, ".git"), { recursive: true });
    const pin = async (swap: () => Promise<void>) => {
      const pinned = await access.pinGitFolder(repo);
      try {
        await pinned.verify();
        await swap();
        await expect(pinned.verify()).rejects.toMatchObject({
          code: "source_changed",
        });
      } finally {
        await pinned.close();
      }
    };
    await pin(async () => {
      await rename(join(repo, ".git"), join(repo, "old-git"));
      await mkdir(join(repo, ".git"));
    });
    await pin(async () => {
      await rename(repo, join(root, "moved"));
      await symlink(outside, repo);
    });
    await rm(repo);
    await rename(join(root, "moved"), repo);
    await pin(async () => {
      await rm(repo, { recursive: true });
      await mkdir(join(repo, ".git"), { recursive: true });
    });
    await rm(join(repo, ".git"), { recursive: true });
    await writeFile(join(repo, ".git"), "gitdir: /elsewhere\n");
    await expect(access.pinGitFolder(repo)).rejects.toMatchObject({
      code: "local_git_unsafe",
    });
    await rm(repo, { recursive: true });
  });

  it("refuses protected paths and never lists what is inside them", async () => {
    expect(await access.resolveSelection(dataDir)).toBeNull();
    const walker = await access.openWalker(project);
    try {
      const entries = await walker.walk(
        { maxEntries: 1000, maxPathBytes: 1 << 20, maxDepth: 32 },
        folderPruneReason(undefined),
      );
      const paths = entries.map((entry) => entry.pathBytes.toString());
      expect(paths).toContain("revfolio-data");
      expect(paths.some((path) => path.startsWith("revfolio-data/"))).toBe(
        false,
      );
      const row = entries.find(
        (entry) => entry.pathBytes.toString() === "revfolio-data",
      )!;
      expect(row.walkReason).toBe("outside_root");
    } finally {
      await walker.close();
    }
  });

  it("refuses a read after a parent directory is swapped for a link (TOCTOU)", async () => {
    const swap = join(root, "swap");
    await mkdir(join(swap, "dir"), { recursive: true });
    await writeFile(join(swap, "dir", "file.txt"), "inside\n");
    await mkdir(join(outside, "dir"), { recursive: true });
    await writeFile(join(outside, "dir", "file.txt"), "inside\n");
    const walker = await access.openWalker(swap);
    try {
      const entries = await walker.walk(
        { maxEntries: 100, maxPathBytes: 1 << 20, maxDepth: 32 },
        folderPruneReason(undefined),
      );
      const entry = entries.find(
        (item) => item.pathBytes.toString() === "dir/file.txt",
      )!;
      expect(entry).toBeDefined();
      // Replace the parent with a link to an identical tree outside the root.
      await rename(join(swap, "dir"), join(swap, "dir-moved"));
      await symlink(join(outside, "dir"), join(swap, "dir"));
      await expect(walker.readFile(entry, 1 << 20)).rejects.toMatchObject({
        code: "source_changed",
      });
    } finally {
      await walker.close();
    }
  });

  it("enforces entry limits", async () => {
    const walker = await access.openWalker(project);
    try {
      await expect(
        walker.walk(
          { maxEntries: 2, maxPathBytes: 1 << 20, maxDepth: 32 },
          folderPruneReason(undefined),
        ),
      ).rejects.toMatchObject({ code: "too_many_files" });
    } finally {
      await walker.close();
    }
  });

  it("lists subdirectories for the picker without links", async () => {
    const listing = await access.listDirectories(project, 50);
    expect(listing.hasGit).toBe(true);
    expect(listing.directories).toContain("src");
    expect(listing.directories).not.toContain("linked-dir");
    expect(listing.directories).not.toContain(".git");
  });
});
