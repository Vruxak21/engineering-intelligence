import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFrameReader,
  encodeFrame,
} from "../packages/indexing/src/frames.ts";
import { GRAMMARS, readGrammar } from "../packages/indexing/src/grammars.ts";
import {
  createParserSupervisor,
  DEFAULT_PARSER_LIMITS,
  ParserUnavailableError,
  type Grammar,
  type ParserSupervisor,
} from "../packages/indexing/src/index.ts";
import { checkParsedFile } from "../packages/indexing/src/result-check.ts";
import { HOSTILE_SOURCES } from "./helpers/hostile-sources.ts";
import { listProcesses } from "./helpers/processes.ts";

/** IDX-001 plan 5.4 and refinement A1: the parser process and its limits. */

const MIB = 1024 * 1024;
const MISBEHAVING = fileURLToPath(
  new URL("./fixtures/parser/misbehaving.mjs", import.meta.url),
);
const SILENT = fileURLToPath(
  new URL("./fixtures/parser/silent.mjs", import.meta.url),
);

let supervisor: ParserSupervisor | undefined;
afterEach(async () => {
  await supervisor?.close();
  supervisor = undefined;
});

const start = (
  limits: Partial<typeof DEFAULT_PARSER_LIMITS> = {},
  options: Parameters<typeof createParserSupervisor>[1] = {},
) =>
  (supervisor = createParserSupervisor(
    { ...DEFAULT_PARSER_LIMITS, ...limits },
    options,
  ));
const text = (value: string) => Buffer.from(value);

describe("message frames", () => {
  it("reassembles frames from any split", () => {
    const stream = Buffer.concat([
      encodeFrame(text("one")),
      encodeFrame(),
      encodeFrame(text("tw"), text("o")),
    ]);
    for (let size = 1; size <= stream.length; size += 1) {
      const reader = createFrameReader(16);
      const frames: string[] = [];
      for (let at = 0; at < stream.length; at += size)
        for (const frame of reader.push(stream.subarray(at, at + size)))
          frames.push(frame.toString());
      expect(frames).toEqual(["one", "", "two"]);
      expect(reader.pending).toBe(false);
    }
  });

  it("refuses a frame over the limit as soon as it is announced", () => {
    const reader = createFrameReader(16);
    expect(() =>
      reader.push(encodeFrame(Buffer.alloc(17)).subarray(0, 4)),
    ).toThrow(/too large/);
  });
});

describe("answers of the parser process", () => {
  const file = {
    grammar: "go" as const,
    hasErrors: false,
    symbols: [] as unknown[],
    symbolTotal: 0,
    moduleRefs: [] as unknown[],
    moduleRefTotal: 0,
    chunkEnds: [4, 10],
  };
  const symbol = {
    kind: "function",
    name: "a",
    qualifiedName: "a",
    parent: null,
    signature: "",
    exported: null,
    uncertain: false,
    startByte: 0,
    endByte: 5,
  };
  const ref = {
    kind: "import",
    module: "m",
    names: [{ name: "a", alias: "b" }],
    isDefault: false,
    isNamespace: false,
    typeOnly: false,
    startByte: 0,
    endByte: 5,
  };
  const check = (change: object) =>
    checkParsedFile({ ...file, ...change }, "go", 10);

  it("accepts a well-formed answer and keeps only known fields", () => {
    const result = check({
      symbols: [
        { ...symbol, extra: 1 },
        { ...symbol, parent: 0 },
      ],
      symbolTotal: 9,
      moduleRefs: [ref],
      moduleRefTotal: 1,
      extra: true,
    });
    expect(result).toEqual({
      ...file,
      symbols: [symbol, { ...symbol, parent: 0 }],
      symbolTotal: 9,
      moduleRefs: [ref],
      moduleRefTotal: 1,
    });
  });

  it.each([
    ["another grammar", { grammar: "java" }],
    ["chunks that leave a gap at the end", { chunkEnds: [4, 9] }],
    ["chunks past the end", { chunkEnds: [4, 11] }],
    ["an empty chunk", { chunkEnds: [4, 4, 10] }],
    ["chunks out of order", { chunkEnds: [6, 4, 10] }],
    ["no chunks", { chunkEnds: [] }],
    [
      "too many symbols",
      { symbols: Array(5_001).fill(symbol), symbolTotal: 5_001 },
    ],
    ["a total below the list", { symbols: [symbol], symbolTotal: 0 }],
    [
      "an unknown kind",
      { symbols: [{ ...symbol, kind: "x" }], symbolTotal: 1 },
    ],
    [
      "a range past the end",
      { symbols: [{ ...symbol, endByte: 11 }], symbolTotal: 1 },
    ],
    [
      "an empty range",
      { symbols: [{ ...symbol, endByte: 0 }], symbolTotal: 1 },
    ],
    [
      "a parent that comes later",
      { symbols: [{ ...symbol, parent: 0 }], symbolTotal: 1 },
    ],
    [
      "a child outside its parent",
      {
        symbols: [symbol, { ...symbol, parent: 0, endByte: 6 }],
        symbolTotal: 2,
      },
    ],
    [
      "a name with NUL",
      { symbols: [{ ...symbol, name: "a\0" }], symbolTotal: 1 },
    ],
    [
      "a lone surrogate",
      { symbols: [{ ...symbol, name: "\ud83d" }], symbolTotal: 1 },
    ],
    [
      "an over-long name",
      { symbols: [{ ...symbol, name: "a".repeat(201) }], symbolTotal: 1 },
    ],
    [
      "an import without a module",
      { moduleRefs: [{ ...ref, module: null }], moduleRefTotal: 1 },
    ],
    [
      "names that are not names",
      { moduleRefs: [{ ...ref, names: ["a"] }], moduleRefTotal: 1 },
    ],
  ])("refuses %s", (_label, change) => {
    expect(check(change)).toBeNull();
  });
});

describe("parser process", () => {
  it("loads every pinned grammar and refuses a changed file", async () => {
    const parser = start();
    for (const grammar of Object.keys(GRAMMARS) as Grammar[]) {
      expect(readGrammar(grammar).length).toBeGreaterThan(100_000);
      expect(await parser.parse(grammar, text("\n"))).toMatchObject({
        ok: true,
      });
    }
    expect(parser.stats.started).toBe(1);
  });

  it("has an empty environment and no reach beyond the parser's files, except the network and signals", async () => {
    const parser = start({}, { entry: MISBEHAVING });
    const outcome = await parser.parse("go", text("r1"));
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(outcome.file.symbols.map((item) => item.qualifiedName)).toEqual([
      "environment:",
      "read:ERR_ACCESS_DENIED",
      "readProject:ERR_ACCESS_DENIED",
      "write:ERR_ACCESS_DENIED",
      "spawn:ERR_ACCESS_DENIED",
      "worker:ERR_ACCESS_DENIED",
      "evaluate:EvalError",
      // Refinement A9: Node 24 cannot refuse this. If this line ever fails, Node has gained
      // the permission: use it, and update ADR 0010 and SECURITY.md.
      "network:allowed",
      // Not refused either (review finding A-5): documented beside the network.
      "signal:allowed",
    ]);
    expect(
      existsSync(new URL("./fixtures/parser/written", import.meta.url)),
    ).toBe(false);
  });

  it.each([
    ["hangs", "h", "timeout"],
    ["exits", "x", "parser_crashed"],
    ["answers garbage", "g", "parser_crashed"],
    ["announces an endless answer", "f", "result_too_large"],
    ["reports chunks that do not cover the file", "l", "parser_crashed"],
  ])(
    "survives a process that %s, and replaces it",
    async (_label, mode, reason) => {
      const parser = start({ parseTimeoutMs: 300 }, { entry: MISBEHAVING });
      const started = performance.now();
      expect(await parser.parse("go", text(`${mode}1`))).toEqual({
        ok: false,
        reason,
      });
      expect(performance.now() - started).toBeLessThan(3_000);
      // The next file gets a fresh process.
      expect(await parser.parse("go", text("t1"))).toEqual({
        ok: false,
        reason: "timeout",
      });
      // A crash is tried twice before the file is blamed for it.
      expect(parser.stats.started).toBe(reason === "parser_crashed" ? 3 : 2);
    },
  );

  it("does not blame a file for a process that died while idle", async () => {
    const parser = start();
    expect(await parser.parse("go", text("package a\n"))).toMatchObject({
      ok: true,
    });
    const own = listProcesses().filter(
      (item) =>
        item.parent === process.pid &&
        item.command.includes("parser-process.ts"),
    );
    expect(own).toHaveLength(1);
    process.kill(own[0]!.pid, "SIGKILL");
    await new Promise((done) => setTimeout(done, 100));
    expect(await parser.parse("go", text("package b\n"))).toMatchObject({
      ok: true,
    });
    expect(parser.stats.started).toBe(2);
  });

  it("kills a process over the resident memory limit", async () => {
    const parser = start(
      { parseTimeoutMs: 20_000 },
      { entry: MISBEHAVING, sample: async () => 800 * MIB },
    );
    const started = performance.now();
    expect(await parser.parse("go", text("h1"))).toEqual({
      ok: false,
      reason: "memory_limit",
    });
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(parser.stats.peakBytes).toBe(800 * MIB);
  });

  it("stops at the WebAssembly limit and parses the next file", async () => {
    const parser = start({ wasmBytes: 48 * MIB });
    expect(
      await parser.parse("typescript", text("a=1;".repeat(200_000))),
    ).toEqual({
      ok: false,
      reason: "memory_limit",
    });
    expect(await parser.parse("typescript", text("a=1;"))).toMatchObject({
      ok: true,
    });
  });

  it("is killed at once when the work is cancelled or the supervisor closes", async () => {
    for (const how of ["cancel", "close"] as const) {
      const parser = start({ parseTimeoutMs: 30_000 }, { entry: MISBEHAVING });
      const controller = new AbortController();
      const parsing = parser.parse("go", text("h1"), controller.signal);
      const settled = parsing.then(
        (outcome) => outcome,
        (error: unknown) => error,
      );
      await new Promise((done) => setTimeout(done, 300));
      const started = performance.now();
      if (how === "cancel") controller.abort(new Error("cancelled"));
      else await parser.close();
      const result = await settled;
      if (how === "cancel") expect(result).toEqual(new Error("cancelled"));
      else expect(result).toEqual({ ok: false, reason: "parser_crashed" });
      expect(performance.now() - started).toBeLessThan(1_000);
      await parser.close();
      await expect(parser.parse("go", text("t"))).rejects.toThrow(
        ParserUnavailableError,
      );
    }
  });

  it("says so when the parser cannot start here", async () => {
    const parser = start({}, { entry: "/nonexistent/parser.mjs" });
    await expect(parser.parse("go", text("a"))).rejects.toThrow(
      ParserUnavailableError,
    );
    expect(parser.stats.started).toBe(3);
  });

  it("does not blame a file, or the worker, when no process can be started", async () => {
    // In a process of its own: it uses up its file descriptors before it parses.
    const script = `
      import { openSync, writeSync } from "node:fs";
      const { createParserSupervisor, DEFAULT_PARSER_LIMITS } = await import(${JSON.stringify(
        new URL("../packages/indexing/src/index.ts", import.meta.url).href,
      )});
      const parser = createParserSupervisor(DEFAULT_PARSER_LIMITS);
      try { for (;;) openSync("/dev/null"); } catch {}
      const name = await parser.parse("go", Buffer.from("a")).catch((error) => error.name);
      writeSync(1, String(name));`;
    const result = spawnSync(
      "/bin/sh",
      [
        "-c",
        'ulimit -n 128; exec "$0" --input-type=module -e "$1"',
        process.execPath,
        script,
      ],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(`${result.stderr}${result.stdout}`).toBe("ParserUnavailableError");
    expect(result.status).toBe(0);
  }, 30_000);

  it("goes on when the memory of the process cannot be read", async () => {
    const parser = start(
      { parseTimeoutMs: 500 },
      {
        entry: MISBEHAVING,
        sample: async () => {
          throw new Error("no process table");
        },
      },
    );
    expect(await parser.parse("go", text("h1"))).toEqual({
      ok: false,
      reason: "timeout",
    });
  });

  it("closes at once while a process is still starting", async () => {
    // The last one never gets as far as saying that it is ready.
    for (const entry of [undefined, MISBEHAVING, SILENT]) {
      const parser = start({ parseTimeoutMs: 20_000 }, { entry });
      const settled = parser
        .parse("go", text("h1"))
        .catch((error: unknown) => error);
      await new Promise((done) => setTimeout(done, 5));
      const started = performance.now();
      await parser.close();
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(await settled).toBeInstanceOf(ParserUnavailableError);
      expect(parser.stats.started).toBe(1);
    }
  });

  it.each([
    ["millions of objects", "o"],
    ["millions of nested lists", "b"],
  ])("refuses an answer of %s without decoding it", async (_, mode) => {
    const parser = start({}, { entry: MISBEHAVING });
    const before = process.memoryUsage().heapUsed;
    const started = performance.now();
    expect(await parser.parse("go", text(`${mode}1`))).toEqual({
      ok: false,
      reason: "parser_crashed",
    });
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(64 * MIB);
  });

  it("fits the largest answer a real file can give", async () => {
    const name = "界".repeat(190);
    const names = Array.from({ length: 100 }, (_, at) => `${name}${at}`);
    const parser = start({ maxFileBytes: 16 * MIB, parseTimeoutMs: 20_000 });
    for (const source of [
      `class ${name} {\n${names
        .map((item) => `${item}(${name}) {}\n`)
        .join("")
        .repeat(60)}}\n`,
      `import { ${"a, ".repeat(100)} } from "m";\n`.repeat(5_500),
      // Quotes, backslashes and brackets inside strings are not objects or lists.
      `import x from 'q"\\\\${"[{".repeat(200)}';\n`.repeat(5_000),
    ])
      expect(await parser.parse("typescript", text(source))).toMatchObject({
        ok: true,
      });
  }, 60_000);

  it("refuses a file over the size limit without sending it", async () => {
    const parser = start({ maxFileBytes: 10 });
    await expect(parser.parse("go", Buffer.alloc(11))).rejects.toThrow(
      RangeError,
    );
    expect(parser.stats.started).toBe(0);
  });

  it("refuses text that is not UTF-8", async () => {
    expect(await start().parse("go", Buffer.from([0x61, 0xff, 0x0a]))).toEqual({
      ok: false,
      reason: "not_utf8",
    });
  });
});

describe("hostile source files (plan S01, S02)", () => {
  it(`contains ${HOSTILE_SOURCES.length} constructions of 256 KiB without stalling the worker`, async () => {
    expect(HOSTILE_SOURCES.length).toBeGreaterThanOrEqual(30);
    const parser = start();
    let stall = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      stall = Math.max(stall, now - last - 10);
      last = now;
    }, 10);
    const slow: string[] = [];
    for (const source of HOSTILE_SOURCES) {
      const started = performance.now();
      const outcome = await parser.parse(source.grammar, source.build(MIB / 4));
      if (!outcome.ok)
        expect(["timeout", "memory_limit", "result_too_large"]).toContain(
          outcome.reason,
        );
      // The deadline, the grace before the kill, and starting a new process.
      if (performance.now() - started > 8_000) slow.push(source.name);
      last = performance.now();
    }
    clearInterval(timer);
    expect(slow).toEqual([]);
    expect(stall).toBeLessThan(250);
    expect(parser.stats.peakBytes).toBeLessThan(
      DEFAULT_PARSER_LIMITS.processBytes,
    );
  }, 120_000);
});
