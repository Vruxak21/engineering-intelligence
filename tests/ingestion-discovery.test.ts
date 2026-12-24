import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  classifyByContent,
  classifyByMetadata,
  classifySourceEntry,
  RULES_VERSION,
  truncateText,
  decodeTreePath,
  finalizeFile,
  languageForPath,
  parseLsTree,
  TooManyEntriesError,
  TreeParseError,
  type TreeEntry,
  TreeParser,
  MAX_STORED_PATH_BYTES,
  MAX_DISPLAY_PATH_LENGTH,
} from "../packages/ingestion/src/discovery.ts";
import {
  classifyGitFailure,
  isSafeBranchName,
} from "../packages/ingestion/src/git.ts";
import {
  createCloneProgressParser,
  overallPercent,
} from "../packages/ingestion/src/progress.ts";
import { fetchGitHubMetadata } from "../packages/ingestion/src/github-metadata.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";

function record(header: string, path: Buffer | string) {
  return Buffer.concat([
    Buffer.from(`${header}\t`, "latin1"),
    Buffer.isBuffer(path) ? path : Buffer.from(path),
    Buffer.from([0]),
  ]);
}

function entry(
  path: string | Buffer,
  overrides: Partial<TreeEntry> = {},
): TreeEntry {
  return {
    ordinal: 0,
    mode: "100644",
    objectType: "blob",
    objectSha: SHA,
    sizeBytes: 10,
    pathBytes: Buffer.isBuffer(path) ? path : Buffer.from(path),
    ...overrides,
  };
}

describe("ls-tree parsing", () => {
  it("parses blobs, executables, symlinks and gitlinks with raw path bytes", () => {
    const output = Buffer.concat([
      record(`100644 blob ${SHA}      12`, "a.ts"),
      record(`100755 blob ${SHA}       3`, "bin/run"),
      record(`120000 blob ${SHA}       9`, "link"),
      record(`160000 commit ${SHA}       -`, "sub"),
      record(`100644 blob ${SHA}       1`, Buffer.from([0x66, 0xff])),
    ]);
    const counts: number[] = [];
    const entries = parseLsTree(output, 10, (count) => counts.push(count));
    expect(
      entries.map((item) => [
        item.ordinal,
        item.mode,
        item.objectType,
        item.sizeBytes,
      ]),
    ).toEqual([
      [0, "100644", "blob", 12],
      [1, "100755", "blob", 3],
      [2, "120000", "blob", 9],
      [3, "160000", "commit", null],
      [4, "100644", "blob", 1],
    ]);
    expect(entries[4]!.pathBytes.equals(Buffer.from([0x66, 0xff]))).toBe(true);
    expect(counts).toEqual([1, 2, 3, 4, 5]);
  });

  it.each([
    ["missing terminator", Buffer.from(`100644 blob ${SHA} 1\ta`)],
    ["missing tab", Buffer.from(`100644 blob ${SHA} 1 a\0`)],
    [
      "tree entry (non-recursive output)",
      record(`040000 tree ${SHA}       -`, "dir"),
    ],
    ["gitlink typed as blob", record(`160000 blob ${SHA}       -`, "sub")],
    ["blob typed as commit", record(`100644 commit ${SHA}       -`, "x")],
    ["gitlink with a size", record(`160000 commit ${SHA}      10`, "sub")],
    ["blob without a size", record(`100644 blob ${SHA}       -`, "x")],
    ["short sha", record("100644 blob abc 1", "x")],
    ["empty path", record(`100644 blob ${SHA} 1`, "")],
  ])("rejects %s", (_label, output) => {
    expect(() => parseLsTree(output, 10)).toThrow(TreeParseError);
  });

  it("stops at the entry limit", () => {
    const output = Buffer.concat(
      [1, 2, 3].map((index) => record(`100644 blob ${SHA} 1`, `f${index}`)),
    );
    expect(() => parseLsTree(output, 2)).toThrow(TooManyEntriesError);
  });

  it("parses identically across any chunk boundaries (review A-4)", () => {
    const output = Buffer.concat([
      record(`100644 blob ${SHA}      12`, "src/a.ts"),
      record(`160000 commit ${SHA}       -`, "vendor/sub"),
      record(`100755 blob ${SHA} 3`, Buffer.from([0x62, 0xff, 0x2e])),
    ]);
    const whole = parseLsTree(output, 10);
    for (const size of [1, 2, 7, 33, output.length]) {
      const parser = new TreeParser({
        maxEntries: 10,
        maxPathBytes: 1024,
      });
      for (let start = 0; start < output.length; start += size)
        parser.push(output.subarray(start, start + size));
      expect(parser.finish()).toEqual(whole);
    }
  });

  it("stops at the cumulative path-byte limit and on unterminated or oversized records", () => {
    const parser = new TreeParser({ maxEntries: 100, maxPathBytes: 10 });
    parser.push(record(`100644 blob ${SHA} 1`, "abcde"));
    parser.push(record(`100644 blob ${SHA} 1`, "fghij"));
    expect(parser.pathBytes).toBe(10);
    expect(() => parser.push(record(`100644 blob ${SHA} 1`, "k"))).toThrow(
      TooManyEntriesError,
    );
    const open = new TreeParser({ maxEntries: 10, maxPathBytes: 1e9 });
    open.push(Buffer.from(`100644 blob ${SHA} 1\tno-terminator`));
    expect(() => open.finish()).toThrow(TreeParseError);
    // A record can never grow without a terminator beyond the longest storable path.
    const runaway = new TreeParser({ maxEntries: 10, maxPathBytes: 1e9 });
    expect(() =>
      runaway.push(Buffer.alloc(MAX_STORED_PATH_BYTES + 512, 0x61)),
    ).toThrow(TreeParseError);
  });

  it("copies each path so entries never pin the chunk they came from", () => {
    const chunk = Buffer.concat([
      record(`100644 blob ${SHA} 1`, "a.ts"),
      Buffer.alloc(64 * 1024, 0x61),
    ]);
    const parser = new TreeParser({ maxEntries: 10, maxPathBytes: 1e9 });
    try {
      parser.push(chunk);
    } catch {
      // The padding is not a valid record; only the first entry matters here.
    }
    const [entry] = parser.entries;
    expect(entry!.pathBytes.toString()).toBe("a.ts");
    expect(entry!.pathBytes.buffer.byteLength).toBeLessThan(chunk.length);
  });
});

describe("path decoding", () => {
  it.each([
    [Buffer.from("src/a.ts"), true, "src/a.ts"],
    [Buffer.from("ünï/ファイル.ts"), true, "ünï/ファイル.ts"],
    [Buffer.from([0x61, 0xff, 0x62]), false, "a\\xffb"],
    [Buffer.from([0xc3]), false, "\\xc3"],
    [Buffer.from([0xed, 0xa0, 0x80]), false, "\\xed\\xa0\\x80"],
    [Buffer.from([0x5c, 0xff]), false, "\\\\\\xff"],
    [Buffer.from("a\\xff"), true, "a\\\\xff"],
  ])("decodes %j", (bytes, utf8, text) => {
    expect(decodeTreePath(bytes)).toEqual({ utf8, text });
  });

  it("never produces replacement characters and keeps distinct paths distinct", () => {
    const samples = [
      Buffer.from([0x61, 0xff]),
      Buffer.from("a\\xff"),
      Buffer.from("a�"),
      Buffer.from([0x61, 0xef, 0xbf, 0xbd]),
    ];
    const displays = samples.map((sample) => decodeTreePath(sample).text);
    expect(new Set(displays).size).toBe(displays.length - 1); // the last two are the same bytes
    expect(decodeTreePath(Buffer.from([0x61, 0xff])).text).not.toContain("�");
  });
});

describe("exclusion rules", () => {
  it.each([
    ["src/index.ts", {}, null, "typescript"],
    ["Dockerfile", {}, null, "docker"],
    ["a/../b.ts", {}, "invalid_path", null],
    ["a/./b.ts", {}, "invalid_path", null],
    [".git/config", {}, "invalid_path", null],
    ["a/.GIT/hooks/x", {}, "invalid_path", null],
    ["a\\b.ts", {}, "invalid_path", null],
    ["tab\tname.ts", {}, "invalid_path", null],
    [`${"a/".repeat(2100)}x`, {}, "invalid_path", null],
    [
      "sub",
      { mode: "160000", objectType: "commit", sizeBytes: null },
      "submodule",
      null,
    ],
    ["link", { mode: "120000" }, "symlink", null],
    [".env", {}, "sensitive", null],
    ["config/.env.production", {}, "sensitive", null],
    [".env.example", {}, null, null],
    ["id_ed25519", {}, "sensitive", null],
    ["certs/server.key", {}, "sensitive", null],
    ["credentials-prod.json", {}, "sensitive", null],
    [".npmrc", {}, "sensitive", null],
    ["node_modules/x/index.js", {}, "vendored_or_generated", null],
    ["packages/a/dist/out.js", {}, "vendored_or_generated", null],
    ["yarn.lock", {}, "lockfile_or_minified", null],
    ["public/app.min.js", {}, "lockfile_or_minified", null],
    ["img/logo.PNG", {}, "binary_extension", null],
    ["model.safetensors", {}, "binary_extension", null],
    ["huge.ts", { sizeBytes: 2048 }, "too_large", null],
  ] as const)("%s → %s", (path, overrides, reason, language) => {
    const result = classifyByMetadata(
      entry(path, overrides as Partial<TreeEntry>),
      1024,
    );
    expect(result.reason).toBe(reason);
    expect(result.needsSniff).toBe(reason === null);
    if (reason === null) expect(languageForPath(path)).toBe(language);
  });

  it("classifies sniffed content", () => {
    expect(
      classifyByContent(
        Buffer.from("version https://git-lfs.github.com/spec/v1\noid"),
      ),
    ).toBe("lfs_pointer");
    expect(classifyByContent(Buffer.from([0x41, 0x00, 0x42]))).toBe(
      "binary_content",
    );
    expect(classifyByContent(Buffer.from("plain text"))).toBeNull();
    expect(classifyByContent(Buffer.alloc(0))).toBeNull();
  });

  it("produces exactly one reason per file and a language only for included files", () => {
    const included = finalizeFile(
      entry("a.py"),
      decodeTreePath(Buffer.from("a.py")),
      null,
    );
    expect(included).toMatchObject({
      included: true,
      exclusionReason: null,
      language: "python",
      pathUtf8: true,
    });
    const excluded = finalizeFile(
      entry(".env"),
      decodeTreePath(Buffer.from(".env")),
      "sensitive",
    );
    expect(excluded).toMatchObject({
      included: false,
      exclusionReason: "sensitive",
      language: null,
    });
    expect(excluded.pathSha256).toHaveLength(32);
  });
});

/**
 * Review ZIP-2: what RULES_VERSION 1 means for GitHub (`git`) and source imports. The `git`
 * column is what `main` returned before ING-003, so an existing snapshot stays valid. A
 * change to any row changes published snapshots: raise RULES_VERSION with it.
 */
describe("classification table for RULES_VERSION 1 (review ZIP-2)", () => {
  const rows: Array<[path: string, git: string | null, source: string | null]> =
    [
      ["src/index.ts", null, null],
      ["caf\u00e9/r\u00e9sum\u00e9.md", null, null],
      ["docs/\u2764\ufe0f.md", null, null], // emoji with a variation selector
      ["docs/\u{1f469}\u200d\u{1f4bb}.md", null, null], // zero-width joiner sequence
      ["docs/\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645.md", null, null], // Persian ZWNJ
      ["docs/co\u00adoperate.md", null, null], // soft hyphen
      ["docs/\u202egnp.ts", null, null], // right-to-left override: shown escaped, not hidden
      ["docs/\u0085next.md", null, null], // C1 control
      ["\ufeff.env", "sensitive", "sensitive"], // a leading BOM cannot hide a secret
      ["\u{1f469}\u200d\u{1f4bb}/.env", "sensitive", "sensitive"],
      [
        "\u2764\ufe0f/node_modules/a.js",
        "vendored_or_generated",
        "vendored_or_generated",
      ],
      ["\u2764\ufe0f.png", "binary_extension", "binary_extension"],
      [
        "\u2764\ufe0f/yarn.lock",
        "lockfile_or_minified",
        "lockfile_or_minified",
      ],
      ["a\\b.ts", "invalid_path", "invalid_path"],
      ["a\u0001b.ts", "invalid_path", "invalid_path"],
      ["a\u007fb.ts", "invalid_path", "invalid_path"],
      ["a/../b.ts", "invalid_path", "invalid_path"],
      ["sub/.git/config", "invalid_path", "vcs_metadata"],
      ["sub/.g\u200cit/config", null, "vcs_metadata"],
      ["sub/git~1/config", null, "vcs_metadata"],
      ["d/".repeat(64) + "f.ts", null, "invalid_path"],
      ["d/".repeat(63) + "f.ts", null, null],
    ];

  it("belongs to the current rules version", () => {
    expect(RULES_VERSION).toBe(1);
  });

  it.each(rows)("%j", (path, git, source) => {
    expect(classifyByMetadata(entry(path), 1 << 20).reason).toBe(git);
    expect(
      classifySourceEntry(
        { pathBytes: Buffer.from(path), kind: "file", sizeBytes: 10 },
        1 << 20,
      ).reason,
    ).toBe(source);
  });

  it("matches user patterns against the real name and still shows it escaped", () => {
    const path = "docs/\u2764\ufe0f.md";
    const seen: string[] = [];
    const matcher = {
      matches: (value: string) => {
        seen.push(value);
        return true;
      },
    } as unknown as Parameters<typeof classifyByMetadata>[2];
    const classified = classifyByMetadata(entry(path), 1 << 20, matcher);
    expect(classified.reason).toBe("user_excluded");
    expect(seen).toEqual([path]);
    expect(classified.decoded.text).toBe("docs/\u2764\\u{fe0f}.md");
    expect(classified.language).toBe("markdown");
  });

  it("keeps a leading byte-order mark visible, so two names never look alike", () => {
    expect(decodeTreePath(Buffer.from("\ufeffa.ts")).text).toBe(
      "\\u{feff}a.ts",
    );
    expect(decodeTreePath(Buffer.from("a.ts")).text).toBe("a.ts");
  });
});

const LONE_SURROGATE = /\p{Surrogate}/u;
describe("Unicode-safe truncation (review ZIP-3)", () => {
  it("never splits a surrogate pair at any cut", () => {
    const text = "a\u{1f600}b\u{1f680}".repeat(3);
    for (let length = 1; length <= text.length + 1; length += 1) {
      const cut = truncateText(text, length);
      expect(cut, String(length)).not.toMatch(LONE_SURROGATE);
      expect(cut.length).toBeGreaterThanOrEqual(
        Math.min(length, text.length) - 1,
      );
      expect(cut.length).toBeLessThanOrEqual(length);
      expect(text.startsWith(cut)).toBe(true);
    }
  });

  it("stores a well-formed display path at the length limit", () => {
    for (const lead of [0, 1]) {
      const path = "x".repeat(lead) + "\u{1f600}".repeat(900);
      const classified = classifyByMetadata(entry(path), 1 << 20);
      const file = finalizeFile(entry(path), classified.decoded, null);
      expect(file.displayPath).not.toMatch(LONE_SURROGATE);
      expect(file.displayPath.length).toBeLessThanOrEqual(
        MAX_DISPLAY_PATH_LENGTH,
      );
      expect(file.displayPath.endsWith("\u2026")).toBe(true);
    }
  });
});

describe("clone progress", () => {
  it("maps receiving and resolving to a monotonic 0–100 scale across chunk boundaries", () => {
    const parser = createCloneProgressParser();
    const seen: number[] = [];
    for (const chunk of [
      "Receiving objects:  10% (1/10)\r",
      "Receiving objects:  50% (5/10), 1.50 Mi",
      "B | 1.00 MiB/s\r",
      "Receiving objects:  40% (4/10)\r", // out-of-order output never moves progress backwards
      "Receiving objects: 100% (10/10), 2.00 MiB | 1.00 MiB/s, done.\n",
      "Resolving deltas:  50% (1/2)\r",
      "Resolving deltas: 100% (2/2), done.\n",
    ])
      seen.push(parser.push(chunk).percent);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.at(-1)).toBe(100);
    expect(parser.current().receivedBytes).toBe(2 * 1024 * 1024);
  });

  it("ignores unrelated or hostile stderr", () => {
    const parser = createCloneProgressParser();
    parser.push(
      "remote: Receiving objects: 999% injected\nwarning: x\n" +
        "y".repeat(10_000),
    );
    expect(parser.current().percent).toBeLessThanOrEqual(85);
  });

  it("maps phases to an overall percentage", () => {
    expect(overallPercent("resolving", 0)).toBe(0);
    expect(overallPercent("cloning", 0)).toBe(5);
    expect(overallPercent("cloning", 100)).toBe(70);
    expect(overallPercent("discovering", 100)).toBe(95);
    expect(overallPercent("publishing", 100)).toBe(99);
    expect(overallPercent("done")).toBe(100);
    expect(overallPercent("cloning", 500)).toBe(70);
  });
});

describe("Git failure classification", () => {
  it.each([
    [
      "remote: Repository not found.\nfatal: repository 'x' not found",
      "not_found_or_private",
    ],
    [
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      "not_found_or_private",
    ],
    [
      "error: RPC failed; HTTP 301 curl 22 The requested URL returned error: 301",
      "repository_moved",
    ],
    ["warning: Remote branch main not found in upstream origin", "ref_changed"],
    ["fatal: unable to access: Could not resolve host: github.com", "network"],
    [
      "error: RPC failed; curl 92 HTTP/2 stream 5 was not closed cleanly",
      "network",
    ],
    ["The requested URL returned error: 503", "network"],
    [
      "error: object abc: badFilemode: contains bad file modes\nfatal: fsck error in packed object",
      "integrity_failed",
    ],
    ["something unexpected", "internal"],
  ])("%s → %s", (stderr, code) => {
    expect(classifyGitFailure(stderr)).toBe(code);
  });

  it.each([
    ["main", true],
    ["release/2026.12", true],
    ["feature-x_y", true],
    ["-n", false],
    ["--upload-pack=x", false],
    ["a..b", false],
    ["a b", false],
    ["a~1", false],
    ["@{-1}", false],
    ["x.lock", false],
    ["/abs", false],
    ["", false],
  ])("branch name %j safe=%s", (name, safe) => {
    expect(isSafeBranchName(name)).toBe(safe);
  });
});

describe("GitHub REST metadata", () => {
  const respond = (
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    (async () =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers,
      })) as unknown as typeof fetch;

  it("returns sanitized metadata and requests only the fixed API origin without redirects", async () => {
    const calls: [string, RequestInit][] = [];
    const result = await fetchGitHubMetadata("octo", "repo", {
      fetchImpl: async (url, init) => {
        calls.push([url, init]);
        return new Response(
          JSON.stringify({
            description: "Hi\u0007 there",
            archived: true,
            size: 12,
            default_branch: "main",
          }),
          { status: 200 },
        );
      },
    });
    expect(result).toEqual({
      status: "ok",
      metadata: {
        description: "Hi there",
        archived: true,
        sizeKb: 12,
        defaultBranch: "main",
        visibility: null,
      },
    });
    expect(calls[0]![0]).toBe("https://api.github.com/repos/octo/repo");
    expect(calls[0]![1].redirect).toBe("manual");
    expect(JSON.stringify(calls[0]![1].headers)).not.toMatch(/authorization/i);
  });

  it("maps not found, moved, private and rate-limited responses", async () => {
    await expect(
      fetchGitHubMetadata("o", "r", { fetchImpl: respond(404, {}) }),
    ).rejects.toMatchObject({
      code: "not_found_or_private",
    });
    await expect(
      fetchGitHubMetadata("o", "r", { fetchImpl: respond(301, "") }),
    ).rejects.toMatchObject({
      code: "repository_moved",
    });
    await expect(
      fetchGitHubMetadata("o", "r", {
        fetchImpl: respond(200, { private: true }),
      }),
    ).rejects.toMatchObject({ code: "not_found_or_private" });
    expect(
      await fetchGitHubMetadata("o", "r", { fetchImpl: respond(403, {}) }),
    ).toEqual({
      status: "unavailable",
      reason: "rate_limited",
    });
  });

  it("treats oversized or malformed bodies and network errors as unavailable, not fatal", async () => {
    expect(
      await fetchGitHubMetadata("o", "r", {
        fetchImpl: respond(200, "x".repeat(300 * 1024)),
      }),
    ).toMatchObject({ status: "unavailable" });
    expect(
      await fetchGitHubMetadata("o", "r", {
        fetchImpl: respond(200, "{not json"),
      }),
    ).toMatchObject({
      status: "unavailable",
    });
    expect(
      await fetchGitHubMetadata("o", "r", {
        fetchImpl: async () => {
          throw new TypeError("network down");
        },
      }),
    ).toEqual({ status: "unavailable", reason: "network" });
  });
});

describe("bounded memory for hostile paths (follow-up review of A-4)", () => {
  const entry = (pathBytes: Buffer): TreeEntry => ({
    ordinal: 0,
    mode: "100644",
    objectType: "blob",
    objectSha: "a".repeat(40),
    sizeBytes: 1,
    pathBytes,
  });

  it("decodes only the display prefix of a non-UTF-8 path", () => {
    const bytes = Buffer.alloc(4096, 0xff);
    const full = decodeTreePath(bytes);
    expect(full.text).toHaveLength(4 * 4096);
    const prefix = decodeTreePath(bytes, MAX_DISPLAY_PATH_LENGTH);
    expect(prefix.utf8).toBe(false);
    expect(full.text.startsWith(prefix.text)).toBe(true);
    expect(prefix.text.length).toBeGreaterThan(MAX_DISPLAY_PATH_LENGTH);
    expect(prefix.text.length).toBeLessThanOrEqual(MAX_DISPLAY_PATH_LENGTH + 4);
    const classified = classifyByMetadata(entry(bytes), 1024);
    expect(classified.reason).toBe("invalid_path");
    expect(classified.decoded.text).toHaveLength(MAX_DISPLAY_PATH_LENGTH);
    expect(classified.decoded.text.endsWith("…")).toBe(true);
  });

  it("keeps the language of a long valid path while storing a short display", () => {
    const path = `${"d/".repeat(1000)}main.ts`;
    const classified = classifyByMetadata(entry(Buffer.from(path)), 1024);
    expect(classified.decoded.text).toHaveLength(MAX_DISPLAY_PATH_LENGTH);
    expect(classified.language).toBe(languageForPath(path));
    const file = finalizeFile(
      entry(Buffer.from(path)),
      classified.decoded,
      null,
      classified.language,
    );
    expect(file.language).toBe(languageForPath(path));
    expect(file.displayPath).toBe(classified.decoded.text);
  });

  it("retains little more heap than the path bytes themselves", () => {
    // Measured in a separate Node process with an explicit GC. Before the fix, 8 MiB of
    // invalid paths retained about 448 MiB.
    const directory = mkdtempSync(join(tmpdir(), "ei-heap-"));
    try {
      const script = join(directory, "measure.mjs");
      const module = pathToFileURL(
        join(import.meta.dirname, "../packages/ingestion/src/discovery.ts"),
      ).href;
      writeFileSync(
        script,
        `const { classifyByMetadata } = await import(${JSON.stringify(module)});
const results = {};
for (const kind of ["invalid", "one"]) {
  const entries = [];
  for (let i = 0; i < 2048; i++) {
    const bytes = Buffer.alloc(4096, kind === "invalid" ? 0xff : 0x61);
    if (kind === "one") bytes[0] = 0xff;
    entries.push({ mode: "100644", objectType: "blob", objectSha: "a".repeat(40), sizeBytes: 1, pathBytes: bytes });
  }
  globalThis.gc();
  const before = process.memoryUsage().heapUsed;
  const kept = entries.map((e) => classifyByMetadata(e, 1024));
  globalThis.gc();
  results[kind] = (process.memoryUsage().heapUsed - before) / 1048576;
  if (kept.length !== entries.length) throw new Error("count");
}
console.log(JSON.stringify(results));
`,
      );
      const output = execFileSync(
        process.execPath,
        ["--expose-gc", "--no-warnings", script],
        { encoding: "utf8", timeout: 60_000 },
      );
      const retained = JSON.parse(output) as Record<string, number>;
      // 8 MiB of path bytes per case; the display strings alone are at most ~2 KiB each.
      expect(retained.invalid).toBeLessThan(16);
      expect(retained.one).toBeLessThan(16);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
