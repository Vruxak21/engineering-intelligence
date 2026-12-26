import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createParserSupervisor,
  DEFAULT_PARSER_LIMITS,
  detectGrammar,
  parsedFileIndex,
  type FileIndex,
  type Grammar,
  type ParserSupervisor,
} from "../packages/indexing/src/index.ts";

import { pythonOutline } from "../packages/indexing/src/languages/python-outline.ts";

/** IDX-001 plan P01 to P04 and refinement A2: what is extracted, for every language. */

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let parser: ParserSupervisor;
beforeAll(() => {
  parser = createParserSupervisor(DEFAULT_PARSER_LIMITS);
});
afterAll(() => parser.close());

async function index(grammar: Grammar, content: Buffer): Promise<FileIndex> {
  const outcome = await parser.parse(grammar, content);
  if (!outcome.ok) throw new Error(outcome.reason);
  return parsedFileIndex(content, outcome.file);
}

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/indexing/${name}.txt`, import.meta.url));

/** "kind qualified.name first-last", then + exported, - not exported, nothing if unknown. */
const symbolLines = (file: FileIndex) =>
  file.symbols.map(
    (item) =>
      `${item.kind} ${item.qualifiedName} ${item.startLine}-${item.endLine}` +
      (item.exported === null ? "" : item.exported ? " +" : " -"),
  );
/** "kind module line: names", with flags in brackets. */
const refLines = (file: FileIndex) =>
  file.moduleRefs.map((item) => {
    const flags = [
      item.isDefault && "default",
      item.isNamespace && "all",
      item.typeOnly && "type",
    ].filter(Boolean);
    const names = item.names.map(({ name, alias }) =>
      alias ? `${name}=${alias}` : name,
    );
    return [
      item.kind,
      item.module ?? "-",
      `${item.startLine}:`,
      ...names,
      ...(flags.length ? [`[${flags.join()}]`] : []),
    ].join(" ");
  });

const EXPECTED: Record<Grammar, { symbols: string[]; refs: string[] }> = {
  typescript: {
    symbols: [
      "function add 10-13 +",
      "function add.helper 11-11",
      "function ambient 14-14 -",
      "function later 15-15 -",
      "constant LIMIT 16-16 +",
      "function twice 17-17 +",
      "constant hidden 18-18 +",
      "class Shape 20-31 +",
      "method Shape.handler 22-22",
      "method Shape.#priv 23-23",
      "constructor Shape.constructor 24-26",
      "method Shape.area 27-29",
      "method Shape.quoted name 30-30",
      "class Partial2 32-34 -",
      "method Partial2.size 33-33",
      "interface Store 35-38 +",
      "method Store.get 36-36",
      "type Id 39-39 +",
      "enum Color 40-42 +",
      "module Outer.Inner 43-46 -",
      "function Outer.Inner.inside 45-45 +",
      "class Expr 47-47 -",
      "function lazy 48-48 -",
    ],
    refs: [
      "import node:fs 1: default=fs *=path [default,all]",
      "import ./types 2: A B=C [type]",
      "import ./side-effect 3:",
      "import legacy 4: *=legacy [all]",
      "reexport ./all 5: [all]",
      "reexport ./ns 6: *=ns [all]",
      "reexport ./pair 7: one two=second",
      "export - 10: add",
      "export - 16: LIMIT twice",
      "export - 20: default [default]",
      "export - 35: Store",
      "export - 39: Id",
      "export - 44: deep",
      "export - 45: inside",
      "import ./lazy 48: [all]",
      "export - 49: hidden Color=Colour",
    ],
  },
  javascript: {
    symbols: [
      "constant fs 1-1 -",
      "class Queue 3-9 -",
      "constructor Queue.constructor 4-6",
      "method Queue.of 7-7",
      "method Queue.push 8-8",
      "function old 10-10 -",
      "function default 11-11 +",
      "function make 12-15 -",
      "constructor make.constructor 13-13",
      "method make.run 14-14",
    ],
    refs: [
      "import fs 1: [all]",
      "import path 2: [all]",
      "export - 11: default [default]",
    ],
  },
  tsx: {
    symbols: [
      "type Props 2-2 -",
      "function Hello 3-7 +",
      "function Hello.click 5-5",
      "constant Memo 8-8 +",
      "function Row 9-9 +",
    ],
    refs: [
      "import react 1: useState",
      "export - 3: Hello",
      "export - 8: Memo",
      "export - 9: Row",
    ],
  },
  python: {
    symbols: [
      "constant MAX_ITEMS 7-7",
      "constant _INNER 8-8",
      "constant A 9-9",
      "constant B 9-9",
      "type Pair 11-11",
      "function fetch 15-19",
      "function fetch.inner 18-19",
      "class Model 22-33",
      "constructor Model.__init__ 25-26",
      "method Model.name 29-30",
      "class Model.Nested 32-33",
      "method Model.Nested.deep 33-33",
      "function conditional 37-37",
    ],
    refs: [
      "import __future__ 1: annotations",
      "import os 2: [all]",
      "import numpy.linalg 2: *=la [all]",
      "import . 3: sibling",
      "import ..pkg.mod 4: thing=other plain",
      "import star 5: [all]",
    ],
  },
  go: {
    symbols: [
      "constant Answer 10-10 +",
      "constant hidden 10-10 -",
      "constant First 13-13 +",
      "constant second 15-15 -",
      "struct Point 21-23 +",
      "interface Shape 25-28 +",
      "method Shape.Area 26-26 +",
      "type ID 31-31 +",
      "type Alias 32-32 +",
      "struct List 35-35 +",
      "function New 37-40 +",
      "struct New.local 38-38 -",
      "method Point.Move 42-42 +",
      "method List.len 43-43 -",
      "function Émile 44-44 +",
    ],
    refs: [
      "import fmt 4: [all]",
      "import strings 5: *=str [all]",
      "import math 6: [all]",
      "import embed 7: *=_ [all]",
    ],
  },
  java: {
    symbols: [
      "class Service 8-35 +",
      "constructor Service.Service 12-12 -",
      "method Service.run 14-19 +",
      "method Service.run.start 17-17 -",
      "method Service.map 21-21 -",
      "interface Service.Listener 23-26 -",
      "method Service.Listener.on 24-24 +",
      "method Service.Listener.helper 25-25 -",
      "enum Service.State 28-28 -",
      "method Service.State.ON.go 28-28 -",
      "method Service.State.next 28-28 -",
      "class Service.Pair 30-32 -",
      "constructor Service.Pair.Pair 31-31 -",
      "interface Service.Marker 34-34 -",
      "method Service.Marker.value 34-34 +",
    ],
    refs: [
      "import java.util.List 3:",
      "import java.io 4: [all]",
      "import java.lang.Math.max 5:",
    ],
  },
};
const GRAMMAR_LIST = Object.keys(EXPECTED) as Grammar[];

describe("labelled fixtures (plan P01)", () => {
  it.each(GRAMMAR_LIST)("%s", async (grammar) => {
    const file = await index(grammar, fixture(grammar));
    expect(symbolLines(file)).toEqual(EXPECTED[grammar].symbols);
    expect(refLines(file)).toEqual(EXPECTED[grammar].refs);
    expect(file.status).toBe("parsed");
  });

  it("does not take an assignment through type() for a type alias", async () => {
    const file = await index(
      "python",
      Buffer.from(
        "type(mock).name = 1\ntype Real = int\ntype Of[T] = list[T]\n",
      ),
    );
    expect(symbolLines(file)).toEqual(["type Real 2-2", "type Of 3-3"]);
  });

  it("records signatures without bodies or constant values", async () => {
    const { symbols } = await index("typescript", fixture("typescript"));
    const signature = (name: string) =>
      symbols.find((item) => item.name === name)!.signature;
    expect(signature("add")).toBe("function add(a: number, b = 1): number");
    expect(signature("hidden")).toBe("const hidden =");
    expect(signature("LIMIT")).toBe("LIMIT: number =");
    expect(JSON.stringify(symbols)).not.toContain("secret");
  });
});

describe("source ranges (plan P03)", () => {
  /** Every symbol and reference as the exact text of its byte range. */
  const texts = (content: Buffer, file: FileIndex) =>
    [...file.symbols, ...file.moduleRefs].map((item) =>
      content.toString("utf8", item.startByte, item.endByte),
    );

  it.each(GRAMMAR_LIST)(
    "%s ranges are exact with a BOM, CRLF, emoji and CJK text",
    async (grammar) => {
      const plain = fixture(grammar);
      const base = await index(grammar, plain);
      const comment = grammar === "python" ? "# 🎉 日本語 é" : "// 🎉 日本語 é";
      const bodies = {
        bom: plain.toString(),
        crlf: plain.toString().replaceAll("\n", "\r\n"),
        unicode: plain.toString(),
      };
      for (const [name, text] of Object.entries(bodies)) {
        const content = Buffer.from(
          (name === "bom" ? "\ufeff" : "") +
            (name === "unicode" ? `${comment}\n${text}` : text),
        );
        const file = await index(grammar, content);
        const shift = name === "unicode" ? 1 : 0;
        expect(
          texts(content, file).map((item) => item.replaceAll("\r\n", "\n")),
        ).toEqual(texts(plain, base));
        expect(file.symbols.map((item) => item.startLine - shift)).toEqual(
          base.symbols.map((item) => item.startLine),
        );
        expect(file.lineCount - shift).toBe(base.lineCount);
      }
    },
  );

  it("starts each range at the declaration and ends it with it", async () => {
    const content = fixture("go");
    const file = await index("go", content);
    const move = file.symbols.find((item) => item.name === "Move")!;
    expect(content.toString("utf8", move.startByte, move.endByte)).toBe(
      "func (p *Point) Move(dx int) {}",
    );
    const last = file.symbols.at(-1)!;
    expect(content.toString("utf8", last.startByte, last.endByte)).toBe(
      "func Émile() {}",
    );
  });
});

describe("damaged files (plan P04)", () => {
  /** A complete but wrong statement between declarations. */
  const WRONG: Array<[Grammar, string[]]> = [
    ["typescript", ["const x = = ;", ")))", "foo(;", "}", "if (a {\n}", "@#$"]],
    ["javascript", ["let = = ;", ")))", "}"]],
    ["tsx", ["const x = <a b=></a>;", "const x = = ;"]],
    ["python", ["x = = )", ")", "class :", "def (:"]],
    ["go", ["}", ")", "import 5"]],
    ["java", ["int x = = ;", ")", "void (;"]],
  ];
  const wrap = (grammar: Grammar, damage: string) => {
    if (grammar === "python")
      return `def before(): ...\n${damage}\ndef after(): ...\ndef later(): ...\n`;
    const [open, close, word] =
      grammar === "go"
        ? ["package a\n", "", "func"]
        : grammar === "java"
          ? ["class A {\n", "}\n", "void"]
          : ["", "", "function"];
    return `${open}${word} before() {}\n${damage}\n${word} after() {}\n${word} later() {}\n${close}`;
  };
  const names = (file: FileIndex) => file.symbols.map((item) => item.name);

  it.each(WRONG)(
    "%s keeps the declarations around an error and says so",
    async (grammar, damages) => {
      for (const damage of damages) {
        const file = await index(grammar, Buffer.from(wrap(grammar, damage)));
        expect(file.status, damage).toBe("partial");
        expect(names(file), damage).toEqual(
          expect.arrayContaining(["before", "after", "later"]),
        );
      }
    },
  );

  it("may lose the one declaration an unfinished statement runs into", async () => {
    for (const [grammar, damage] of [
      ["typescript", "const s = 'abc"],
      ["go", "var x ="],
      ["go", "func ("],
    ] as const) {
      const file = await index(grammar, Buffer.from(wrap(grammar, damage)));
      expect(file.status).toBe("partial");
      expect(names(file)).toEqual(expect.arrayContaining(["before", "later"]));
    }
  });
});

describe("ranges, export flags and comments (testing findings T-03 to T-05)", () => {
  const ranges = async (grammar: Grammar, source: string) => {
    const content = Buffer.from(source);
    const file = await index(grammar, content);
    expect(file.status).toBe("parsed");
    return Object.fromEntries(
      file.symbols.map((item) => [
        item.qualifiedName,
        content.toString("utf8", item.startByte, item.endByte),
      ]),
    );
  };

  it("marks only top-level declarations as exported by a later export", async () => {
    const { symbols } = await index(
      "javascript",
      Buffer.from(
        `const table = { decode() {}, encode: 1 };
(function () { function encode() {} })();
{ function scoped() {} }
function decode() {}
const encode = () => {};
class Late { decode() {} }
export { decode, encode, scoped, Late as Other };
`,
      ),
    );
    expect(
      symbols.map((item) => `${item.startLine} ${item.name} ${item.exported}`),
    ).toEqual([
      "1 table false",
      "1 decode null",
      "2 encode false",
      "3 scoped false",
      "4 decode true",
      "5 encode true",
      "6 Late true",
      "6 decode null",
    ]);
    const typed = await index(
      "typescript",
      Buffer.from(
        `namespace N { function inner() {} }
declare function d(): void;
enum E { A }
export { N, d, E as F, inner };
`,
      ),
    );
    expect(symbolLines(typed)).toEqual([
      "module N 1-1 +",
      "function N.inner 1-1 -",
      "function d 2-2 +",
      "enum E 3-3 +",
    ]);
  });

  it("starts at the keyword when a comment stands inside the declaration", async () => {
    expect(
      await ranges(
        "typescript",
        `export const /* why */ A = 1;
const // 🎉
  b = () => {} /* after */;
let c = () => {}, /* between */ d = () => {};
`,
      ),
    ).toEqual({
      A: "const /* why */ A = 1;",
      b: "const // 🎉\n  b = () => {} /* after */;",
      c: "c = () => {}",
      d: "d = () => {}",
    });
  });

  it.each([
    [
      "typescript",
      "type A = string // 日本\n\nclass B {\n  m() {} // x\n}\n// end\n",
      {
        A: "type A = string",
        B: "class B {\n  m() {} // x\n}",
        "B.m": "m() {}",
      },
    ],
    [
      "python",
      "class A:\n    def f(self):\n        return 1  # one\n        # two\n\n    # three\n\n# four\nX = 1  # five\n",
      {
        A: "class A:\n    def f(self):\n        return 1",
        "A.f": "def f(self):\n        return 1",
        X: "X = 1",
      },
    ],
    [
      "python",
      "def f():\r\n    # only\r\n    pass\r\n    # é 🎉\r\n",
      { f: "def f():\r\n    # only\r\n    pass" },
    ],
    ["go", "package a\n\nfunc F() {} // x\n", { F: "func F() {}" }],
    [
      "java",
      "class A { void f() {} /* x */ // y\n}\n// z\n",
      { A: "class A { void f() {} /* x */ // y\n}", "A.f": "void f() {}" },
    ],
  ] as Array<[Grammar, string, Record<string, string>]>)(
    "ends %s ranges before a comment that follows",
    async (grammar, source, expected) => {
      expect(await ranges(grammar, source)).toEqual(expected);
    },
  );

  it("ends all nested functions before the many comments that follow them", async () => {
    const depth = 60;
    const pad = " ".repeat(depth);
    const source =
      Array.from(
        { length: depth },
        (_, at) => `${" ".repeat(at)}def f${at}():\n`,
      ).join("") + `${pad}pass\n${`${pad}# c\n`.repeat(800)}`;
    const { symbols } = await index("python", Buffer.from(source));
    expect(symbols).toHaveLength(depth);
    expect(new Set(symbols.map((item) => item.endLine))).toEqual(
      new Set([depth + 1]),
    );
  });
});

describe("Python around syntax errors (testing finding T-06)", () => {
  /** An attribute access split over a less indented line: valid, but unknown to the grammar. */
  const SPLIT = "        (a.\n    b(\n    ))\n";
  const lines = async (source: string) => {
    const file = await index("python", Buffer.from(source));
    expect(file.status).toBe("partial");
    return symbolLines(file);
  };

  it("keeps methods methods, with their class and their full extent", async () => {
    expect(
      await lines(
        `import os
LIMIT = 1
class A(Base):
    FIELD = 1
    def __init__(self):
${SPLIT}        return 1  # c
    @property
    async def m(self) -> dict[str, int]:
        def inner(): pass
${SPLIT}
    class Nested:
        def deep(self): ...
    type T = int
def after(): ...
OTHER = 2
`,
      ),
    ).toEqual([
      "constant LIMIT 2-2",
      "class A 3-19",
      "constructor A.__init__ 5-9",
      "method A.m 11-15",
      "function A.m.inner 12-12",
      "class A.Nested 17-18",
      "method A.Nested.deep 18-18",
      "type A.T 19-19",
      "function after 20-20",
      "constant OTHER 21-21",
    ]);
  });

  it("is not misled by strings, comments and brackets", async () => {
    expect(
      await lines(String.raw`class A:
    def m(self, a="def x():", b=':', c={"k": lambda: 1}):
        """
def in_docstring(): pass
class Also: pass
        """
        # def in_comment(): pass
        x = '''
def in_text(): ''' + "it's" + 'a\'b' \
+ "joined"
        y = [
    1, "]",
        ]
        (a.
    b)
def z():
    if x: pass
`),
    ).toEqual(["class A 1-15", "method A.m 2-15", "function z 16-17"]);
  });

  it("goes on after an unclosed bracket or string", async () => {
    for (const damage of ["x = foo(", "x = {'a': [", 'x = "abc', 'x = """abc'])
      expect(
        await lines(
          `class A:\n    def a(self): pass\n${damage}\ndef b(): pass\nclass C:\n    def d(self): pass\n`,
        ),
        damage,
      ).toEqual([
        "class A 1-2",
        "method A.a 2-2",
        "function b 4-4",
        "class C 5-6",
        "method C.d 6-6",
      ]);
  });

  it.each([
    ["conflict markers", "<<<<<<< HEAD", ">>>>>>> it's a branch"],
    ["template tags", "{% if x %}", "{% endif %}"],
    ["other text", "garbage here !", "more garbage"],
  ])(
    "keeps a class open over %s at the start of a line",
    async (_, first, second) => {
      expect(
        await lines(`class A:
    def a(self):
        x = 1
${first}
        y = 2
${second}
    def b(self): pass
${first}
${second}
    def __init__(self): pass
x = 1
def after(): pass
`),
      ).toEqual([
        "class A 1-10",
        "method A.a 2-5",
        "method A.b 7-7",
        "constructor A.__init__ 10-10",
        "function after 12-12",
      ]);
    },
  );

  it("sees damage that the grammar takes for ordinary code", async () => {
    // Python refuses all of these: a deeper line needs a block before it.
    for (const stray of ["{{ macro(1) }}", "x = 1", "call()"]) {
      const file = await index(
        "python",
        Buffer.from(
          `class A:\n    def a(self): pass\n${stray}\n    def b(self): pass\n\ndef c(): pass\n`,
        ),
      );
      expect(file.status, stray).toBe("partial");
      expect(symbolLines(file), stray).toEqual([
        "class A 1-4",
        "method A.a 2-2",
        "method A.b 4-4",
        "function c 6-6",
      ]);
      expect(file.symbols.map((item) => item.uncertain)).toEqual([
        true,
        false,
        // Its class is a guess: the lines before it do not explain its indentation.
        true,
        false,
      ]);
    }
  });

  it("accepts lines that hold only a backslash, as Python does", async () => {
    for (const source of [
      "class A:\n    x = 1\n\\\n    y = 2\n    def b(self): pass\n",
      "class A:\n\\\n    x = 1\n    def b(self): pass\n",
      "class A:\r\n    x = 1\r\n    \\\r\ny = 2\r\n    def b(self): pass\r\n",
    ]) {
      const file = await index("python", Buffer.from(source));
      expect(file.status, source).toBe("parsed");
      expect(
        file.symbols.map((item) => `${item.qualifiedName} ${item.uncertain}`),
      ).toEqual(["A false", "A.b false"]);
    }
  });

  it("marks what holds an error that only the lines show", async () => {
    const file = await index(
      "python",
      Buffer.from("def f():\n    a = 1\n        b = 2\n\ndef g(): pass\n"),
    );
    expect(file.status).toBe("partial");
    expect(
      file.symbols.map((item) => `${item.name} ${item.uncertain}`),
    ).toEqual(["f true", "g false"]);
  });

  it("follows a string over an escaped line end, also with CRLF", async () => {
    for (const end of ["\n", "\r\n"])
      expect(
        await lines(
          [
            "class A:",
            "    def a(self):",
            "        x = 'it \\",
            'def no(): (\' + "b"',
            "    def b(self): pass",
            "y = = 1",
            "",
          ].join(end),
        ),
      ).toEqual(["class A 1-5", "method A.a 2-4", "method A.b 5-5"]);
  });

  it("gives a block without its colon its own content, not the class before", async () => {
    for (const header of [
      "if sys.platform != 'win32'",
      "for x in y",
      "class Broken",
      "with a as b",
    ])
      expect(
        (
          await lines(
            `class Old:\n    def a(self): pass\n\n${header}\n    class Fork:\n        def run(self): pass\n    class Spawn: pass\nx = = 1\ndef after(): pass\n`,
          )
        ).filter((line) => !line.includes("Broken")),
        header,
      ).toEqual([
        "class Old 1-2",
        "method Old.a 2-2",
        "class Fork 5-6",
        "method Fork.run 6-6",
        "class Spawn 7-7",
        "function after 9-9",
      ]);
  });

  it("marks what it cannot place after many stray lines", async () => {
    const file = await index(
      "python",
      Buffer.from(
        "class A:\n    def a(self): pass\n<<<<<<< HEAD\n=======\n>>>>>>> b\n{% endif %}\n    def b(self): pass\n    def c(self): pass\n\ndef d(): pass\n",
      ),
    );
    expect(
      file.symbols.map((item) => `${item.name} ${item.uncertain}`),
    ).toEqual(["A true", "a false", "b true", "c true", "d false"]);
  });

  it("does not reopen a class that really ended", async () => {
    expect(
      await lines(
        "class A:\n    def a(self): pass\nw = 1\nx = 2\ny = 3\nz = 4\n    def odd(): pass\nq = = 1\n",
      ),
    ).toEqual(["class A 1-2", "method A.a 2-2", "function odd 7-7"]);
  });

  it("reads f-strings with quotes, brackets and comments in their fields", async () => {
    for (const string of [
      'f"{sep.join("(" for _ in x)}"',
      `f"{"#"}" + rf'{x["("]!r:>{width["["]}}'`,
      `f"{f"{f"{'('}"}"}{{("`,
      'f"""{\n"(" # it\'s (\n}\ndef quoted(): pass\n"""',
      'F"\\{x}" + fr"\\{x}" + f"\\N{DASH}("',
    ])
      expect(
        (
          await lines(
            `class A:\n    async def g(self):\n        q = ${string}\n    LIMIT = 3\n    def h(self): pass\n\nitems = 2\nx = = 1\n`,
          )
        ).map((line) => line.replace(/ \d+-\d+$/u, "")),
        string,
      ).toEqual(["class A", "method A.g", "method A.h"]);
    // Nothing after the string would close a bracket that was counted by mistake.
    for (const string of [
      'f"{sep.join("(" for _ in x)}"',
      'print(f"{"#"}")',
      `(f"{x['k]}", f"{y['k]}") or f"{z("[")}"`,
      'f"a\\\r\n{x["("]}"',
    ])
      expect(
        await lines(
          `class A:\n    def g(self):\n        q = ${string}\n\nitems = 2\nmore = 3\nx = = 1\n`,
        ),
        string,
      ).toEqual([
        `class A 1-${string.includes("\n") ? 4 : 3}`,
        `method A.g 2-${string.includes("\n") ? 4 : 3}`,
      ]);
  });

  it("goes on after an f-string whose field is never closed", async () => {
    expect(
      await lines(
        'class A:\n    def a(self):\n        x = f"{y\n        z = 1\n    def b(self): pass\n',
      ),
    ).toEqual(["class A 1-5", "method A.a 2-4", "method A.b 5-5"]);
  });

  it("ends a signature without a colon at its line (review finding A-4)", async () => {
    for (const header of ["def f(x)", "def f(x"]) {
      const file = await index(
        "python",
        Buffer.from(
          `${header}\n    password = "hunter2"\n    return password\n`,
        ),
      );
      expect(file.symbols.map((item) => item.signature)).toEqual([header]);
    }
  });

  it("does not take unfinished lines for declarations", async () => {
    expect(
      await lines("class :\ndef (:\ndef f:\nclass\ndefine(x)\nclassy = 1\n"),
    ).toEqual([]);
  });

  it.each([
    ["triple quotes", "\"\"\"a\n'''b\n"],
    ["open brackets", "f((((\n"],
    ["joined lines", "\\\n"],
    ["headers", "class A(\n"],
    ["f-string starts", 'f"{'],
    ["f-strings over lines", 'f"{(\n'],
    ["triple f-strings", 'f"""{"\n'],
    ["nested f-strings", `f"{f'{`],
    ["stray lines", "class A:\n def f(): pass\nx\n"],
    ["deep blocks", null],
  ])("reads hostile %s in linear time", (_, unit) => {
    const source = unit
      ? unit.repeat(Math.floor(900_000 / unit.length))
      : Array.from(
          { length: 1_300 },
          (_, at) => `${" ".repeat(at)}def f():\n`,
        ).join("");
    const started = performance.now();
    pythonOutline(source, Infinity);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("stops at the deadline", () => {
    expect(() => pythonOutline("x\n".repeat(5_000), 0)).toThrow();
  });
});

describe("owners, flags and signatures (review finding A-8)", () => {
  const signatures = (file: FileIndex) =>
    file.symbols.map((item) => `${item.qualifiedName}: ${item.signature}`);

  it("does not give a Java class the members of nameless classes", async () => {
    const file = await index(
      "java",
      Buffer.from(`class A {
  Runnable r = new Runnable() { public void run() {} };
  void f() { new Thread() { public void run() {} }; }
  enum E { X { public int g() { return 1; } }, Y; public int g() { return 0; } }
}
class B { Object o = new Object() { class In { public void m() {} } }; void f() { class L { public void n() {} } } }
class C { static { class S { public void m() {} } } { class T { public void m() {} } } Runnable r = () -> { class Q { public void n() {} } }; }
interface I { Runnable r2 = new Runnable() { public void run() {} }; }
`),
    );
    expect(symbolLines(file)).toEqual([
      "class A 1-5 -",
      "method A.r.run 2-2 -",
      "method A.f 3-3 -",
      "method A.f.run 3-3 -",
      "enum A.E 4-4 -",
      "method A.E.X.g 4-4 -",
      "method A.E.g 4-4 +",
      "class B 6-6 -",
      "class B.o.In 6-6 -",
      "method B.o.In.m 6-6 -",
      "method B.f 6-6 -",
      "class B.f.L 6-6 -",
      "method B.f.L.n 6-6 -",
      "class C 7-7 -",
      "class C.S 7-7 -",
      "method C.S.m 7-7 -",
      "class C.T 7-7 -",
      "method C.T.m 7-7 -",
      "class C.r.Q 7-7 -",
      "method C.r.Q.n 7-7 -",
      "interface I 8-8 -",
      "method I.r2.run 8-8 -",
    ]);
  });

  it("starts Java signatures after annotations of any length", async () => {
    const long = `@Doc(text = "${"x".repeat(400)}")`;
    const file = await index(
      "java",
      Buffer.from(
        `${long}\npublic final class Real {\n  ${long} @Override public String name() { return ""; }\n  @Bean void plain() {}\n  public @Nullable String foo() { return null; }\n  public static @Nullable @Other A of() { return null; }\n  @Bean /* c */ final @X(a = 1) int q() { return 1; }\n}\n`,
      ),
    );
    expect(signatures(file)).toEqual([
      "Real: public final class Real",
      "Real.name: public String name()",
      "Real.plain: void plain()",
      "Real.foo: public @Nullable String foo()",
      "Real.of: public static @Nullable @Other A of()",
      "Real.q: final @X(a = 1) int q()",
    ]);
  });

  it("does not give a class the methods of an object its field holds", async () => {
    const file = await index(
      "typescript",
      Buffer.from(
        "class A { handlers = { click() {} }; static constructor() {} constructor() {} run = () => {}; static B = class { m() {} }; n() {} get constructor() { return 1; } }\nconst o = { a: { m() {} }, 'b c': { d: { e() {} } } };\n",
      ),
    );
    expect(symbolLines(file)).toEqual([
      "class A 1-1 -",
      "method A.handlers.click 1-1",
      "method A.constructor 1-1",
      "constructor A.constructor 1-1",
      "method A.run 1-1",
      "method A.B.m 1-1",
      "method A.n 1-1",
      "method A.constructor 1-1",
      "constant o 2-2 -",
      "method o.a.m 2-2",
      "method o.b c.d.e 2-2",
    ]);
  });

  it("keeps the order of symbols when decorators stand before a nameless class", async () => {
    const file = await index(
      "typescript",
      Buffer.from(
        "@Component({ data() {} }) export default class extends B { render() {} }\n",
      ),
    );
    expect(symbolLines(file)).toEqual([
      "method data 1-1",
      "class default 1-1 +",
      "method default.render 1-1",
    ]);
    // In JavaScript every decorator stands before the modifiers of its method.
    const decorated = await index(
      "javascript",
      Buffer.from("class D { @a @b @c @d @e @f static constructor() {} }\n"),
    );
    expect(symbolLines(decorated)).toEqual([
      "class D 1-1 -",
      "method D.constructor 1-1",
    ]);
    // CommonJS exports stay as they are: only the methods are listed.
    const old = await index(
      "typescript",
      Buffer.from("export = class { m() {} };\n"),
    );
    expect(symbolLines(old)).toEqual(["method m 1-1"]);
  });

  it("recognises a default import or export by any spelling", async () => {
    const file = await index(
      "typescript",
      Buffer.from(
        `export { a as default };
export { default } from "x";
export { default as b } from "x";
import { default as z } from "x";
import { c } from "x";
`,
      ),
    );
    expect(file.moduleRefs.map((item) => item.isDefault)).toEqual([
      true,
      true,
      false,
      true,
      false,
    ]);
  });

  it("keeps Go types whole, and what is local unexported", async () => {
    const file = await index(
      "go",
      Buffer.from(`package a
type M map[string]int
type F func(a int) error
type Q pkg.Name
func Get(x interface{ Close() }) { type Local struct{ A int } }
type T interface{ Do() }
var V = func() { type W interface{ M() } }
`),
    );
    expect(signatures(file)).toEqual([
      "M: M map[string]int",
      "F: F func(a int) error",
      "Q: Q pkg.Name",
      "Get: func Get(x interface{ Close() })",
      "Get.Close: Close()",
      "Get.Local: Local struct",
      "T: T interface{",
      "T.Do: Do()",
      "W: W interface{",
      "W.M: M()",
    ]);
    expect(file.symbols.map((item) => item.exported)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      true,
      true,
      false,
      false,
    ]);
  });
});

describe("symbols that contain a syntax error", () => {
  it("are marked uncertain, and no others are", async () => {
    for (const [grammar, source, expected] of [
      [
        "typescript",
        "class A {\n  a() {}\n  b() { return <out T>(x) => { ; }\n  c() {}\n}\nfunction d() {}\n",
        ["a", "d"],
      ],
      [
        "python",
        "class A:\n    def a(self): pass\n    def b(self):\n        x = = 1\n    def c(self): pass\ndef d(): pass\n",
        ["a", "c", "d"],
      ],
      [
        "go",
        "package a\nfunc a() {}\nfunc b() { x := = 1 }\nfunc d() {}\n",
        ["a", "d"],
      ],
    ] as Array<[Grammar, string, string[]]>) {
      const file = await index(grammar, Buffer.from(source));
      expect(file.status).toBe("partial");
      const certain = file.symbols.filter((item) => !item.uncertain);
      expect(certain.map((item) => item.name)).toEqual(expected);
    }
  });

  it("do not exist in a file without errors", async () => {
    for (const grammar of GRAMMAR_LIST) {
      const file = await index(grammar, fixture(grammar));
      expect(file.symbols.some((item) => item.uncertain)).toBe(false);
    }
  });
});

describe("limits per file", () => {
  it("cuts a list at its limit and reports the full count", async () => {
    const file = await index(
      "typescript",
      Buffer.from(
        "function f(){}\n".repeat(6_000) + 'import "a";\n'.repeat(5_500),
      ),
    );
    expect(file.symbols).toHaveLength(5_000);
    expect(file.symbolTotal).toBe(6_000);
    expect(file.moduleRefs).toHaveLength(5_000);
    expect(file.moduleRefTotal).toBe(5_500);
  });

  it("keeps recording declarations below the nesting limit", async () => {
    const depth = 200;
    const file = await index(
      "typescript",
      Buffer.from("function f(){".repeat(depth) + "}".repeat(depth)),
    );
    expect(file.symbols).toHaveLength(depth);
    const chain = (at: number): number =>
      file.symbols[at]!.parent === null
        ? 1
        : 1 + chain(file.symbols[at]!.parent!);
    expect(Math.max(...file.symbols.map((_, at) => chain(at)))).toBe(65);
    expect(file.symbols.every((item) => item.qualifiedName.length <= 500)).toBe(
      true,
    );
  });

  it("bounds names, signatures and imported names", async () => {
    const long = "a".repeat(100_000);
    const names = Array.from({ length: 500 }, (_, at) => `n${at}`).join();
    const file = await index(
      "typescript",
      Buffer.from(`class ${long} {}\nimport { ${names} } from "${long}";\n`),
    );
    expect(file.symbols[0]!.name).toHaveLength(200);
    expect(file.symbols[0]!.signature).toHaveLength(300);
    expect(file.moduleRefs[0]!.module).toHaveLength(500);
    expect(file.moduleRefs[0]!.names).toHaveLength(100);
  });
});

describe("language detection", () => {
  const detect = (path: string, start = "") =>
    detectGrammar(path, Buffer.from(start));

  it.each([
    ["src/a.ts", "typescript"],
    ["a.d.mts", "typescript"],
    ["A.CTS", "typescript"],
    ["a.tsx", "tsx"],
    ["a.jsx", "javascript"],
    ["a.cjs", "javascript"],
    ["dir.go/a.py", "python"],
    ["a.pyi", "python"],
    ["a.go", "go"],
    ["A.java", "java"],
    ["a.rs", null],
    ["a.py.txt", null],
    ["Makefile", null],
    [".ts", null],
    ["constructor", null],
    ["a.constructor", null],
  ])("%s is %s", (path, grammar) => {
    expect(detect(path)).toBe(grammar);
  });

  it("reads a #! line only when the name says nothing", () => {
    expect(detect("bin/tool", "#!/usr/bin/env python3\n")).toBe("python");
    expect(detect("bin/tool", "#!/usr/bin/python3.12 -u\n")).toBe("python");
    expect(detect("bin/tool", "#!/usr/bin/env -S node --x\n")).toBe(
      "javascript",
    );
    expect(detect("bin/tool", "#!/bin/sh\n# python\n")).toBeNull();
    expect(detect("bin/tool", "#!\n")).toBeNull();
    expect(detect("tool.txt", "#!/usr/bin/env node\n")).toBeNull();
    expect(detect("bin/tool", "import os\n")).toBeNull();
  });
});

describe("this repository against the TypeScript compiler (plan P02)", () => {
  const KINDS: Partial<Record<ts.SyntaxKind, string>> = {
    [ts.SyntaxKind.FunctionDeclaration]: "function",
    [ts.SyntaxKind.ClassDeclaration]: "class",
    [ts.SyntaxKind.MethodDeclaration]: "method",
    [ts.SyntaxKind.MethodSignature]: "method",
    [ts.SyntaxKind.GetAccessor]: "method",
    [ts.SyntaxKind.SetAccessor]: "method",
    [ts.SyntaxKind.Constructor]: "constructor",
    [ts.SyntaxKind.InterfaceDeclaration]: "interface",
    [ts.SyntaxKind.TypeAliasDeclaration]: "type",
    [ts.SyntaxKind.EnumDeclaration]: "enum",
  };
  function reference(path: string, text: string) {
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const found: string[] = [];
    const visit = (node: ts.Node) => {
      const kind = KINDS[node.kind];
      if (kind) {
        const name = (node as ts.NamedDeclaration).name;
        found.push(
          `${kind} ${kind === "constructor" ? kind : (name?.getText(source).replace(/^(["'])(.*)\1$/u, "$2") ?? "default")} ${
            source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
          }`,
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found.sort();
  }

  it("finds the same declarations in every source file", async () => {
    const files = execFileSync(
      "git",
      ["ls-files", "-co", "--exclude-standard"],
      {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 1 << 24,
      },
    )
      .split("\n")
      .filter((path) => [".ts", ".tsx"].includes(extname(path)));
    expect(files.length).toBeGreaterThan(150);
    let total = 0;
    const different: string[] = [];
    for (const path of files) {
      const content = readFileSync(join(ROOT, path));
      const file = await index(detectGrammar(path, content)!, content);
      const wanted = reference(path, content.toString("utf8"));
      const named = file.symbols.filter(
        (item) =>
          Object.values(KINDS).includes(item.kind) &&
          // The compiler lists functions and classes held by a constant as variables.
          !/^(export )?(const|let|var)\b/u.test(item.signature) &&
          !/^[\w$#]+\s*(:[^=]*)?=/u.test(item.signature) &&
          !(item.kind === "method" && /=/u.test(item.signature.split("(")[0]!)),
      );
      const got = named
        .map((item) => `${item.kind} ${item.name} ${item.startLine}`)
        .sort();
      total += wanted.length;
      const missing = wanted.filter((item) => !got.includes(item));
      const extra = got.filter((item) => !wanted.includes(item));
      if (missing.length || extra.length)
        different.push(`${path}: -${missing.join()} +${extra.join()}`);
    }
    expect(different).toEqual([]);
    expect(total).toBeGreaterThan(1_000);
  }, 60_000);

  it("covers every fixture file", () => {
    expect(
      readdirSync(new URL("./fixtures/indexing", import.meta.url)).sort(),
    ).toEqual(GRAMMAR_LIST.map((name) => `${name}.txt`).sort());
  });
});
