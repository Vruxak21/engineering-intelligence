import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHUNK_CHARACTERS,
  createFallbackIndexer,
  createParserSupervisor,
  DEFAULT_PARSER_LIMITS,
  fallbackFileIndex,
  MAX_CHUNKS_PER_FILE,
  parsedFileIndex,
  type FileIndex,
  type Grammar,
  type ParserSupervisor,
} from "../packages/indexing/src/index.ts";
import { HOSTILE_SOURCES } from "./helpers/hostile-sources.ts";

/** IDX-001 plan C01, C02 and refinements A4, A5: every byte in exactly one chunk. */

let parser: ParserSupervisor;
beforeAll(() => {
  parser = createParserSupervisor(DEFAULT_PARSER_LIMITS);
});
afterAll(() => parser.close());

function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % below;
  };
}

function expectCovered(
  content: Buffer,
  file: FileIndex,
  limit = CHUNK_CHARACTERS,
) {
  let at = 0;
  let line = 1;
  for (const chunk of file.chunks) {
    // Compared first: an assertion per field for a million chunks would dominate the test.
    const bytes = content.subarray(chunk.startByte, chunk.endByte);
    const text = bytes.toString("utf8");
    const breaks = text.split("\n").length - 1;
    const problems = [
      chunk.startByte !== at && "gap or overlap",
      chunk.endByte <= chunk.startByte && "empty",
      text.length > limit && "too long",
      !createHash("sha256").update(bytes).digest().equals(chunk.sha256) &&
        "hash",
      chunk.startLine !== line && "first line",
      chunk.endLine !== line + breaks - (text.endsWith("\n") ? 1 : 0) &&
        "last line",
    ].filter(Boolean);
    if (problems.length)
      throw new Error(
        `${problems.join()} at ${chunk.startByte}-${chunk.endByte}`,
      );
    at = chunk.endByte;
    line += breaks;
  }
  expect(at).toBe(content.length);
  expect(file.byteSize).toBe(content.length);
  expect(file.chunks.length).toBeLessThanOrEqual(MAX_CHUNKS_PER_FILE);
}

async function parsed(grammar: Grammar, text: string) {
  const content = Buffer.from(text);
  const outcome = await parser.parse(grammar, content);
  if (!outcome.ok) throw new Error(outcome.reason);
  return { content, file: parsedFileIndex(content, outcome.file) };
}

describe("structure-aware chunks", () => {
  it("covers 1,000 generated files exactly, never inside a character", async () => {
    const next = random(1);
    const pieces = [
      "function f%() {\n  return 1;\n}\n",
      "class C% {\n  m() {\n    // 日本語 🎉\n    return `${1}`;\n  }\n}\n",
      "// 🎉🎉🎉\n",
      "\n\n",
      "const s% = 'é日🎉';\n",
      "x(((\r\n",
      "}\n",
      "a=1;",
      "🎉",
      "\t",
    ];
    for (let round = 0; round < 1_000; round += 1) {
      let text = "";
      const target = next(4) === 0 ? 9_000 : 2_500;
      while (text.length < next(target) + 1) {
        const piece = pieces[next(pieces.length)]!.replace("%", String(round));
        text += next(12) === 0 ? piece.repeat(next(600)) : piece;
      }
      const { content, file } = await parsed("typescript", text);
      expectCovered(content, file);
      for (const chunk of file.chunks)
        expect(content[chunk.startByte]! & 0xc0).not.toBe(0x80);
    }
  }, 120_000);

  it("keeps whole declarations together and names them", async () => {
    const body = (lines: number) => "  work();\n".repeat(lines);
    const { content, file } = await parsed(
      "typescript",
      `import a from "a";\n\n` +
        `/** About small. */\nfunction small() {\n${body(20)}}\n\n` +
        `// About large.\nfunction large() {\n${body(180)}}\n\n` +
        `class Big {\n  one() {\n${body(120)}  }\n  two() {\n${body(120)}  }\n}\n`,
    );
    expectCovered(content, file);
    const chunks = file.chunks.map((chunk) => ({
      symbol:
        chunk.symbol === null
          ? null
          : file.symbols[chunk.symbol]!.qualifiedName,
      text: content.toString("utf8", chunk.startByte, chunk.endByte),
    }));
    expect(chunks.map((chunk) => chunk.symbol)).toEqual([
      "small",
      "large",
      "Big",
      "Big",
    ]);
    // Cuts fall between declarations, and a comment stays with what it describes.
    expect(
      chunks[1]!.text.startsWith("// About large.\nfunction large()"),
    ).toBe(true);
    expect(chunks[2]!.text.startsWith("class Big {\n  one()")).toBe(true);
    expect(chunks[3]!.text.startsWith("  two() {")).toBe(true);
  });

  it("names a chunk after what covers most of it, or nothing (review finding A-1)", async () => {
    const body = (lines: number) => "  work();\n".repeat(lines);
    const labels = async (source: string) => {
      const { content, file } = await parsed("typescript", source);
      expectCovered(content, file);
      for (const chunk of file.chunks) {
        const symbol =
          chunk.symbol === null ? null : file.symbols[chunk.symbol]!;
        if (!symbol) continue;
        const text = (from: number, to: number) =>
          content.toString("utf8", from, to).trim().length;
        const covered = text(
          Math.max(symbol.startByte, chunk.startByte),
          Math.min(symbol.endByte, chunk.endByte),
        );
        expect(covered * 2).toBeGreaterThan(
          text(chunk.startByte, chunk.endByte) - 2,
        );
      }
      return file.chunks.map((chunk) =>
        chunk.symbol === null ? null : file.symbols[chunk.symbol]!.name,
      );
    };
    // The last chunk begins inside the long function and holds the start of a short one.
    const long = await labels(
      `function long() {\n${body(330)}}\nfunction tiny() {}\n`,
    );
    expect(long.at(-1)).not.toBe("tiny");
    // The same with one inside the other, and a statement after both.
    const nested = await labels(
      `function Form() {\n${body(230)}  function submit() {}\n${body(60)}}\nrun();\n`,
    );
    expect(nested).not.toContain("submit");
    // Short ones that end before a long one starts do not hide it.
    const many = await labels(
      `${"function s() {}\n".repeat(3)}function long() {\n${body(330)}}\n${"x();\n".repeat(20)}`,
    );
    expect(many).not.toContain(null);
    // White space before a symbol is not part of it.
    const blank = await labels(`${"\n".repeat(2_000)}function b() {}\n`);
    expect(blank[0]).toBeNull();
    // This whole repository's own code: never a label for less than half.
    for (const path of [
      "packages/ingestion/src/errors.ts",
      "packages/ingestion/src/git.ts",
      "apps/web/components/repositories/source-import.tsx",
    ])
      await labels(
        readFileSync(new URL(`../${path}`, import.meta.url), "utf8"),
      );
  });

  it("splits a declaration that is longer than a chunk", async () => {
    const { content, file } = await parsed(
      "python",
      `def long():\n${"    call(1)\n".repeat(1_000)}`,
    );
    expectCovered(content, file);
    expect(file.chunks.length).toBeGreaterThan(5);
    expect(file.chunks.every((chunk) => chunk.symbol === 0)).toBe(true);
  });

  it("covers every hostile file the parser accepts", async () => {
    let checked = 0;
    for (const source of HOSTILE_SOURCES) {
      const content = source.build(64 * 1024);
      const outcome = await parser.parse(source.grammar, content);
      if (!outcome.ok) continue;
      checked += 1;
      expectCovered(content, parsedFileIndex(content, outcome.file));
    }
    expect(checked).toBeGreaterThan(25);
  }, 60_000);

  it("handles an empty file and a lone byte order mark", async () => {
    expect((await parsed("go", "")).file).toMatchObject({
      chunks: [],
      lineCount: 0,
    });
    const bom = await parsed("go", "\ufeff");
    expectCovered(bom.content, bom.file);
  });
});

describe("line chunks for content that is not parsed", () => {
  it("gives the same result however the content is split, and covers it", () => {
    const next = random(2);
    for (let round = 0; round < 200; round += 1) {
      const content = Buffer.from(
        Array.from({ length: next(20_000) }, () =>
          next(60) === 0 ? 10 : round % 2 ? next(256) : 97 + next(26),
        ),
      );
      const whole = fallbackFileIndex(content, "not_utf8");
      const streamed = createFallbackIndexer(content.length, "not_utf8");
      for (let at = 0; at < content.length;) {
        const size = 1 + next(5_000);
        streamed.push(content.subarray(at, at + size));
        at += size;
      }
      expect(streamed.finish()).toEqual(whole);
      expectCovered(content, whole, 4 * CHUNK_CHARACTERS);
    }
  });

  it("ends chunks at line breaks when it can, and never inside a character", () => {
    const content = Buffer.from(
      `${"short line é\n".repeat(400)}${"🎉".repeat(3_000)}\nend`,
    );
    const file = fallbackFileIndex(content, "unsupported_language");
    expectCovered(content, file, 2 * CHUNK_CHARACTERS);
    for (const chunk of file.chunks)
      expect(content[chunk.startByte]! & 0xc0).not.toBe(0x80);
    expect(
      content.toString(
        "utf8",
        file.chunks[0]!.startByte,
        file.chunks[0]!.endByte,
      ),
    ).toMatch(/\n$/u);
  });

  it.each([
    ["short lines", (at: number) => (at % 7 === 6 ? 10 : 97)],
    ["one line", () => 97],
    ["continuation bytes only", () => 0x80],
    ["newlines only", () => 10],
  ])(
    "covers 24 MiB of %s within the chunk limit, in bounded memory",
    (_label, byte) => {
      const piece = Buffer.from(
        Array.from({ length: 64 * 1024 - 1 }, (_, at) => byte(at)),
      );
      const pieces = 384;
      const total = piece.length * pieces;
      const indexer = createFallbackIndexer(total, "too_large");
      const before = process.memoryUsage();
      for (let at = 0; at < pieces; at += 1) indexer.push(piece);
      const file = indexer.finish();
      const after = process.memoryUsage();
      expect(file.chunks.length).toBeLessThanOrEqual(MAX_CHUNKS_PER_FILE);
      expect(file.chunks[0]!.startByte).toBe(0);
      expect(
        file.chunks.every(
          (chunk, at) =>
            at === 0 || chunk.startByte === file.chunks[at - 1]!.endByte,
        ),
      ).toBe(true);
      expect(file.chunks.at(-1)!.endByte).toBe(total);
      expect(after.heapUsed - before.heapUsed).toBeLessThan(64 * 1024 * 1024);
    },
    30_000,
  );
});
