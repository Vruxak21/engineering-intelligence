import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { createLocalStorage } from "../packages/storage/src/index.ts";

describe("local storage temporary directory ownership and cleanup", () => {
  it("creates 0700 temporary directories and cleans them up even after operation failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "ei-storage-test-"));
    try {
      const storage = await createLocalStorage(root, 1024);
      const tempDir = await storage.temporaryDirectory();
      expect(tempDir.startsWith(join(storage.root, "tmp"))).toBe(true);
      const info = await stat(tempDir);
      expect(info.isDirectory()).toBe(true);
      expect(info.mode & 0o777).toBe(0o700);

      await writeFile(join(tempDir, "scratch.txt"), "synthetic");

      await expect(
        (async () => {
          try {
            throw new Error("controlled failure");
          } finally {
            await storage.cleanupTemporaryDirectory(tempDir);
          }
        })(),
      ).rejects.toThrow("controlled failure");

      await expect(stat(tempDir)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects deleting another instance directory, storage root, tmp root, or unrelated directories", async () => {
    const root = await mkdtemp(join(tmpdir(), "ei-storage-owner-"));
    const unrelated = await mkdtemp(join(tmpdir(), "ei-storage-unrelated-"));
    try {
      const first = await createLocalStorage(root, 1024);
      const second = await createLocalStorage(root, 1024);
      const tempDir = await first.temporaryDirectory();

      await expect(second.cleanupTemporaryDirectory(tempDir)).rejects.toThrow(
        /not owned/i,
      );
      await expect(first.cleanupTemporaryDirectory(first.root)).rejects.toThrow(
        /not owned/i,
      );
      await expect(
        first.cleanupTemporaryDirectory(join(first.root, "tmp")),
      ).rejects.toThrow(/not owned/i);
      await expect(first.cleanupTemporaryDirectory(unrelated)).rejects.toThrow(
        /not owned/i,
      );

      await first.cleanupTemporaryDirectory(tempDir);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(unrelated, { recursive: true, force: true });
    }
  });

  it("rejects root '.' for file operations without writing temp files outside storage root", async () => {
    const parent = await mkdtemp(join(tmpdir(), "ei-storage-parent-"));
    const root = join(parent, "root");
    try {
      const storage = await createLocalStorage(root, 1024);
      await expect(storage.write(".", "bad")).rejects.toThrow(
        /file within the root/i,
      );
      await expect(storage.create(".")).rejects.toThrow(
        /file within the root/i,
      );
      await expect(storage.read(".")).rejects.toThrow(/file within the root/i);
      await expect(storage.delete(".")).rejects.toThrow(
        /file within the root/i,
      );
      expect(await storage.list(".")).toStrictEqual(["tmp"]);
      expect(await readdir(dirname(storage.root))).toStrictEqual(["root"]);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
