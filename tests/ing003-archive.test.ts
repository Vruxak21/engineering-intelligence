import { deflateRawSync } from "node:zlib";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  ArchiveRejection,
  DEFAULT_ARCHIVE_LIMITS,
  openArchive,
  type ArchiveLimits,
} from "../packages/ingestion/src/archive-reader.ts";
import { classifySourceEntry } from "../packages/ingestion/src/discovery.ts";
import {
  createExclusionMatcher,
  ExclusionPatternError,
  exclusionPatternsDigest,
  normalizeExclusionPatterns,
} from "../packages/ingestion/src/exclusion-patterns.ts";
import {
  buildZip,
  localRecord,
  S_IFCHR,
  S_IFDIR,
  S_IFIFO,
  S_IFLNK,
  S_IFREG,
  unicodePathExtra,
  type FixtureEntry,
  type FixtureOptions,
} from "./helpers/zip-fixture.ts";

describe("archive path limits (review ZIP-1)", () => {
  const reason = (entry: {
    pathBytes: Buffer;
    kind: "file" | "symlink" | "special";
    sizeBytes: number;
  }) => classifySourceEntry(entry, 1 << 20).reason;

  it("records names over the length or depth limit as invalid paths", async () => {
    const archive = await open([
      { name: "d/".repeat(63) + "ok.ts", data: "1" },
      { name: "e/".repeat(64) + "deep.ts", data: "2" },
      { name: "l".repeat(4096), data: "3" },
      { name: "m".repeat(4097), data: "4" },
      // Never stored, so an over-deep name does not make the archive ambiguous.
      { name: "f", data: "5" },
      { name: "f/" + "g/".repeat(64) + "x", data: "6" },
    ]);
    expect(archive.entries.map(reason)).toEqual([
      null,
      "invalid_path",
      null,
      "invalid_path",
      null,
      "invalid_path",
    ]);
    archive.close();
  });

  it("refuses a name longer than a snapshot can store", async () => {
    const kept = await open([{ name: "n".repeat(32_768), data: "1" }]);
    expect(reason(kept.entries[0]!)).toBe("invalid_path");
    kept.close();
    const error = await rejection([{ name: "n".repeat(32_769), data: "1" }]);
    expect(error.code).toBe("archive_invalid");
    expect(error.detail).toContain("32768");
  });

  it("does work proportional to the archive's name bytes, not to depth squared", async () => {
    const limits = { ...LIMITS, maxPathBytes: 64 * 1024 * 1024 };
    const time = async (segments: number, entries: number) => {
      const path = write(
        buildZip(
          Array.from({ length: entries }, (_, i) => ({
            name: `${"a/".repeat(segments)}${i}`,
            method: 0,
          })),
        ),
      );
      let best = Number.POSITIVE_INFINITY;
      for (let run = 0; run < 3; run += 1) {
        const started = performance.now();
        (await openArchive(path, limits)).close();
        best = Math.min(best, performance.now() - started);
      }
      return best;
    };
    // Equal name bytes, 32 times the depth: the old parent lookup took over 100 times longer.
    const shallow = await time(500, 640);
    const deep = await time(16_000, 20);
    expect(deep).toBeLessThan(shallow * 4 + 50);
  });

  it("stops indexing when it is aborted, with the caller's reason", async () => {
    const path = write(
      buildZip(
        Array.from({ length: 200 }, (_, i) => ({ name: `f${i}`, data: "x" })),
      ),
    );
    const controller = new AbortController();
    const reason = new Error("inspection timed out");
    const opening = openArchive(path, LIMITS, controller.signal);
    controller.abort(reason);
    await expect(opening).rejects.toBe(reason);
  });
});

const directory = mkdtempSync(join(tmpdir(), "ing003-archive-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const LIMITS: ArchiveLimits = {
  ...DEFAULT_ARCHIVE_LIMITS,
  maxEntries: 1000,
  maxPathBytes: 1024 * 1024,
  maxExpandedBytes: 64 * 1024 * 1024,
};

let counter = 0;
function write(buffer: Buffer) {
  const path = join(directory, `a${counter++}.zip`);
  writeFileSync(path, buffer);
  return path;
}

async function open(
  entries: FixtureEntry[],
  options?: FixtureOptions,
  limits = LIMITS,
) {
  return openArchive(write(buildZip(entries, options)), limits);
}

async function rejection(
  entries: FixtureEntry[],
  options?: FixtureOptions,
  limits = LIMITS,
): Promise<ArchiveRejection> {
  try {
    const archive = await open(entries, options, limits);
    archive.close();
  } catch (error) {
    expect(error).toBeInstanceOf(ArchiveRejection);
    return error as ArchiveRejection;
  }
  throw new Error("expected a rejection");
}

async function readAll(
  archive: Awaited<ReturnType<typeof open>>,
  index: number,
) {
  const chunks: Buffer[] = [];
  for await (const chunk of archive.read(archive.entries[index]!, {
    maxBytes: 1 << 26,
  }))
    chunks.push(chunk);
  return Buffer.concat(chunks);
}

describe("ING-003 strict archive reader", () => {
  it("indexes and streams a well-formed archive", async () => {
    const archive = await open([
      { name: "src/", mode: S_IFDIR | 0o755 },
      { name: "src/a.ts", data: "export const a = 1;\n" },
      { name: "src/b.txt", data: "stored", method: 0 },
      { name: "run.sh", data: "#!/bin/sh\n", mode: S_IFREG | 0o755 },
    ]);
    try {
      expect(archive.entries.map((e) => e.pathBytes.toString())).toEqual([
        "src/a.ts",
        "src/b.txt",
        "run.sh",
      ]);
      expect(archive.directoryCount).toBe(1);
      expect(archive.entries[2]!.executable).toBe(true);
      expect((await readAll(archive, 0)).toString()).toBe(
        "export const a = 1;\n",
      );
      expect((await readAll(archive, 1)).toString()).toBe("stored");
    } finally {
      archive.close();
    }
  });

  it("rejects files that are not ZIP archives", async () => {
    const error = await openArchive(
      write(Buffer.from("not a zip")),
      LIMITS,
    ).catch((e) => e);
    expect(error).toBeInstanceOf(ArchiveRejection);
    expect(error.code).toBe("archive_invalid");
  });

  it.each([
    ["absolute", "/etc/passwd"],
    ["parent", "../evil.txt"],
    ["nested parent", "a/../../evil.txt"],
    ["current", "./a.txt"],
    ["empty segment", "a//b.txt"],
    ["backslash", "a\\b.txt"],
    ["drive letter", "C:evil.txt"],
  ])("rejects an ambiguous %s path", async (_label, name) => {
    const error = await rejection([{ name, data: "x" }]);
    expect(error.code).toBe("archive_ambiguous");
  });

  it("rejects a NUL byte in a name", async () => {
    const error = await rejection([
      { name: Buffer.from("a\0b.txt"), data: "x" },
    ]);
    expect(["archive_ambiguous", "archive_invalid"]).toContain(error.code);
  });

  it("rejects duplicate entries and normalisation collisions", async () => {
    expect(
      (
        await rejection([
          { name: "a.txt", data: "1" },
          { name: "a.txt", data: "2" },
        ])
      ).code,
    ).toBe("archive_ambiguous");
    const nfc = "caf\u00e9.txt";
    const nfd = "cafe\u0301.txt";
    expect(
      (
        await rejection([
          { name: nfc, data: "1" },
          { name: nfd, data: "2" },
        ])
      ).code,
    ).toBe("archive_ambiguous");
  });

  it("rejects file/directory conflicts, explicit and implicit", async () => {
    expect(
      (
        await rejection([
          { name: "a", data: "1" },
          { name: "a/", mode: S_IFDIR | 0o755 },
        ])
      ).code,
    ).toBe("archive_ambiguous");
    expect(
      (
        await rejection([
          { name: "a", data: "1" },
          { name: "a/b.txt", data: "2" },
        ])
      ).code,
    ).toBe("archive_ambiguous");
  });

  it("rejects names that differ only by letter case (owner decision)", async () => {
    for (const names of [
      ["README.md", "readme.md"],
      ["src/Main.ts", "src/main.ts"],
      ["Docs/a.md", "docs/a.md"],
    ])
      expect(
        (await rejection(names.map((name, i) => ({ name, data: String(i) }))))
          .code,
      ).toBe("archive_ambiguous");
    // Distinct paths that only share a case-folded directory prefix are not collisions.
    const archive = await open([
      { name: "Docs/a.md", data: "1" },
      { name: "docs/b.md", data: "2" },
    ]);
    expect(
      archive.entries.filter((entry) => entry.kind === "file"),
    ).toHaveLength(2);
    archive.close();
  });

  it("rejects case and normalisation collisions between files and folders (review ZIP-6)", async () => {
    for (const names of [
      ["A", "a/b.txt"],
      ["a/b.txt", "A"],
      ["src/Lib", "SRC/lib/x/y.ts"],
      ["cafe\u0301", "caf\u00e9/menu.md"],
      ["Docs", "docs/"],
      // A name that sorts between the file and its content must not hide the collision.
      ["a", "a!", "a-b", "a.txt", "A/c"],
    ]) {
      const error = await rejection(
        names.map((name, i) =>
          name.endsWith("/")
            ? { name, mode: S_IFDIR | 0o755 }
            : { name, data: String(i) },
        ),
      );
      expect(error.code, names.join(" ")).toBe("archive_ambiguous");
    }
    // Neighbouring names that are not collisions, and folders that differ only by case.
    const archive = await open([
      { name: "a", data: "1" },
      { name: "a.txt", data: "2" },
      { name: "ab/c", data: "3" },
      { name: "Docs/", mode: S_IFDIR | 0o755 },
      { name: "docs/", mode: S_IFDIR | 0o755 },
      { name: "Docs/x.md", data: "4" },
      { name: "docs/y.md", data: "5" },
    ]);
    expect(archive.entries).toHaveLength(5);
    archive.close();
  });

  it("keeps a byte-order mark as part of a name instead of merging two names", async () => {
    const archive = await open([
      { name: "\ufeffa.txt", data: "1" },
      { name: "a.txt", data: "2" },
    ]);
    expect(archive.entries).toHaveLength(2);
    archive.close();
  });

  it("shows only printable ASCII in every collision detail (review ZIP-7)", async () => {
    const hostile = "x\u202e\u200b\u{e0041}\u007f\u{1f600}";
    for (const names of [
      [hostile, `${hostile}/b`],
      [hostile, `${hostile}/`],
      [`${hostile}A`, `${hostile}a`],
      [hostile, hostile],
    ]) {
      const error = await rejection(
        names.map((name) =>
          name.endsWith("/")
            ? { name, mode: S_IFDIR | 0o755 }
            : { name, data: "1" },
        ),
      );
      expect(error.code).toBe("archive_ambiguous");
      expect(error.detail).toMatch(/^[\x20-\x7e]+$/);
      expect(error.detail).toContain("\\u202e");
      expect(error.detail).toContain("\\u{e0041}");
    }
    // The bound never splits a surrogate pair.
    const long = `${"y".repeat(119)}\u{1f600}`;
    expect(
      (await rejection([{ name: long }, { name: long }])).detail,
    ).not.toMatch(/\\ud[89ab]/i);
  });

  it("rejects a Unicode path field that disagrees with the name", async () => {
    const name = Buffer.from("safe.txt");
    const error = await rejection([
      { name, data: "x", extra: unicodePathExtra(name, "../evil.txt") },
    ]);
    expect(error.code).toBe("archive_ambiguous");
  });

  it("rejects names flagged UTF-8 that are not UTF-8", async () => {
    const error = await rejection([
      { name: Buffer.from([0x61, 0xff, 0x62]), data: "x", utf8: true },
    ]);
    expect(error.code).toBe("archive_invalid");
  });

  it("keeps unflagged non-UTF-8 names for classification as invalid paths", async () => {
    const archive = await open([
      { name: Buffer.from([0x61, 0xe9, 0x2e, 0x74]), data: "x", utf8: false },
    ]);
    const entry = archive.entries[0]!;
    expect(
      classifySourceEntry(
        {
          pathBytes: entry.pathBytes,
          kind: entry.kind,
          sizeBytes: entry.sizeBytes,
        },
        1 << 20,
      ).reason,
    ).toBe("invalid_path");
    archive.close();
  });

  it("detects symlink, device and FIFO entries without reading them", async () => {
    const archive = await open([
      { name: "link", data: "/etc/passwd", mode: S_IFLNK | 0o777 },
      { name: "fifo", mode: S_IFIFO | 0o644 },
      { name: "dev", mode: S_IFCHR | 0o644 },
    ]);
    expect(archive.entries.map((e) => e.kind)).toEqual([
      "symlink",
      "special",
      "special",
    ]);
    await expect(async () => {
      for await (const _ of archive.read(archive.entries[0]!, {
        maxBytes: 100,
      }))
        void _;
    }).rejects.toThrow();
    archive.close();
  });

  it("marks encrypted and unsupported-method entries", async () => {
    const archive = await open([
      // Traditional PKWARE encryption: a 12-byte header precedes the stored data.
      {
        name: "secret.txt",
        data: "x",
        method: 0,
        flags: 0x1,
        rawData: Buffer.alloc(13, 7),
      },
      { name: "bz.txt", data: "x", method: 12 },
    ]);
    expect(archive.entries.map((e) => e.sourceReason)).toEqual([
      "encrypted",
      "unsupported_compression",
    ]);
    archive.close();
  });

  it("rejects local/central header mismatches", async () => {
    expect(
      (
        await rejection([
          { name: "a.txt", data: "x", localName: Buffer.from("b.txt") },
        ])
      ).code,
    ).toBe("archive_invalid");
    expect(
      (
        await rejection([
          { name: "a.txt", data: "xx", method: 0, localMethod: 8 },
        ])
      ).code,
    ).toBe("archive_invalid");
    expect(
      (await rejection([{ name: "a.txt", data: "x", localFlags: 0x1 }])).code,
    ).toBe("archive_invalid");
  });

  it("rejects prepended data and gaps", async () => {
    expect(
      (
        await rejection([{ name: "a.txt", data: "x" }], {
          prefix: Buffer.from("MZ stub"),
        })
      ).code,
    ).toBe("archive_invalid");
    expect(
      (
        await rejection(
          [
            { name: "a.txt", data: "x" },
            { name: "b.txt", data: "y" },
          ],
          { gap: 40 },
        )
      ).code,
    ).toBe("archive_invalid");
  });

  it("rejects overlapping entries (non-recursive bomb)", async () => {
    const error = await rejection([
      { name: "a.txt", data: "hello" },
      { name: "b.txt", data: "hello", omitLocal: true, offsetOverride: 0 },
    ]);
    expect(["archive_bomb", "archive_invalid", "archive_ambiguous"]).toContain(
      error.code,
    );
  });

  it("rejects an entry whose name in the local record of an overlap differs", async () => {
    // A second central record pointing inside the first entry's data.
    const inner = localRecord({ name: "b.txt", data: "inner", method: 0 });
    const error = await rejection([
      { name: "a.bin", data: inner, method: 0 },
      {
        name: "b.txt",
        data: "inner",
        method: 0,
        omitLocal: true,
        offsetOverride: 30 + 5,
      },
    ]);
    expect(["archive_bomb", "archive_invalid"]).toContain(error.code);
  });

  it("rejects high compression ratios before inflating", async () => {
    const data = Buffer.alloc(8 * 1024 * 1024);
    const error = await rejection([{ name: "zeros.bin", data }]);
    expect(error.code).toBe("archive_bomb");
  });

  it("rejects too many entries and too much expanded data", async () => {
    const entries = Array.from({ length: 5 }, (_, i) => ({
      name: `f${i}.txt`,
      data: "x",
    }));
    expect(
      (await rejection(entries, undefined, { ...LIMITS, maxEntries: 4 })).code,
    ).toBe("too_many_files");
    expect(
      (
        await rejection(
          [{ name: "a.txt", data: "abcdefgh", method: 0 }],
          undefined,
          {
            ...LIMITS,
            maxExpandedBytes: 4,
          },
        )
      ).code,
    ).toBe("too_large");
  });

  it("T3-10: an entry inflating past its declared size is a bomb", async () => {
    // 4 MiB of zeros declared as 64 KiB: yauzl's size check stops it.
    const raw = deflateRawSync(Buffer.alloc(4 * 1024 * 1024));
    const lying = await openArchive(
      write(
        buildZip([
          {
            name: "zeros.txt",
            method: 8,
            rawData: raw,
            data: Buffer.alloc(0),
            crcOverride: 0,
            centralUncompressedSize: 64 * 1024,
            localUncompressedSize: 64 * 1024,
          },
        ]),
      ),
      LIMITS,
    );
    await expect(readAll(lying, 0)).rejects.toMatchObject({
      code: "archive_bomb",
    });
    lying.close();
  });

  it("detects lying sizes and CRC mismatches while streaming", async () => {
    const lying = await openArchive(
      write(
        buildZip([{ name: "a.txt", data: "hello world", crcOverride: 1234 }]),
      ),
      LIMITS,
    );
    await expect(readAll(lying, 0)).rejects.toMatchObject({
      code: "archive_invalid",
    });
    lying.close();
  });
});

describe("ING-003 exclusion patterns", () => {
  it("normalises, deduplicates and digests", () => {
    expect(normalizeExclusionPatterns(["docs/", "docs/", "*.log"])).toEqual([
      "docs/",
      "*.log",
    ]);
    expect(exclusionPatternsDigest([])).toHaveLength(32);
    expect(
      exclusionPatternsDigest(["a"]).equals(exclusionPatternsDigest(["b"])),
    ).toBe(false);
  });

  it.each([
    " docs/",
    "../x",
    "a/./b",
    "!keep",
    "[ab]",
    "a\\b",
    "",
    "a//b",
    "a\u202eb",
  ])("rejects %j", (pattern) => {
    expect(() => normalizeExclusionPatterns([pattern])).toThrow(
      ExclusionPatternError,
    );
  });

  it("matches names, anchored paths, directories and double stars", () => {
    const matcher = createExclusionMatcher([
      "*.log",
      "/build/",
      "docs/**/*.png",
      "fixtures/",
    ]);
    expect(matcher.matches("a/b/c.log", false)).toBe(true);
    expect(matcher.matches("build/out.js", false)).toBe(true);
    expect(matcher.matches("src/build/out.js", false)).toBe(false);
    expect(matcher.matches("docs/img/x/y.png", false)).toBe(true);
    expect(matcher.matches("docs/y.png", false)).toBe(true);
    expect(matcher.matches("test/fixtures/a.ts", false)).toBe(true);
    expect(matcher.matches("src/fixtures.ts", false)).toBe(false);
  });

  it("stays bounded on pathological patterns", () => {
    const matcher = createExclusionMatcher([
      "*a*a*a*a*a*a*a*a*b",
      "**/**/**/**/**/x",
    ]);
    const started = performance.now();
    expect(matcher.matches(`${"a".repeat(180)}.txt`, false)).toBe(false);
    expect(matcher.matches(`${"d/".repeat(31)}y`, false)).toBe(false);
    expect(performance.now() - started).toBeLessThan(250);
  });
});
