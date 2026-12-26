import type { Grammar } from "../../packages/indexing/src/index.ts";

/**
 * Hostile and degenerate source files for IDX-001 (plan S01), generated, never downloaded.
 * Each builds at most `size` bytes of text.
 */
export type HostileSource = {
  name: string;
  grammar: Grammar;
  build(size: number): Buffer;
};

const repeat = (unit: string) => (size: number) =>
  Buffer.from(unit.repeat(Math.floor(size / Buffer.byteLength(unit))));
/** `open` nested as deep as the size allows, then closed. */
const nested =
  (open: string, middle: string, close: string, prefix = "") =>
  (size: number) => {
    const depth = Math.floor(
      (size - prefix.length - middle.length) / (open.length + close.length),
    );
    return Buffer.from(
      prefix + open.repeat(depth) + middle + close.repeat(depth),
    );
  };
function noise(alphabet: string, seed: number) {
  return (size: number) => {
    let state = seed;
    let text = "";
    while (text.length < size) {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      text += alphabet[(state >>> 8) % alphabet.length];
    }
    return Buffer.from(text);
  };
}
const PRINTABLE = Array.from({ length: 95 }, (_, index) =>
  String.fromCharCode(32 + index),
).join("");

export const HOSTILE_SOURCES: HostileSource[] = [
  { name: "ts open parentheses", grammar: "typescript", build: repeat("(") },
  { name: "ts open brackets", grammar: "typescript", build: repeat("[") },
  { name: "ts open braces", grammar: "typescript", build: repeat("{") },
  {
    name: "ts nested arrays",
    grammar: "typescript",
    build: nested("[", "1", "]", "x="),
  },
  {
    name: "ts nested functions",
    grammar: "typescript",
    build: nested("function f(){", "", "}"),
  },
  {
    name: "ts nested classes",
    grammar: "typescript",
    build: nested("class A{m(){", "", "}}"),
  },
  {
    name: "ts nested namespaces",
    grammar: "typescript",
    build: nested("namespace n{", "", "}"),
  },
  { name: "ts open templates", grammar: "typescript", build: repeat("`${") },
  { name: "ts open generics", grammar: "typescript", build: repeat("a<") },
  {
    name: "ts arrow ambiguity",
    grammar: "typescript",
    build: repeat("(a,b)=>("),
  },
  { name: "ts ternary chain", grammar: "typescript", build: repeat("a?b:") },
  {
    name: "ts one line of statements",
    grammar: "typescript",
    build: repeat("a=1;"),
  },
  {
    name: "ts many functions",
    grammar: "typescript",
    build: repeat("function f(){}\n"),
  },
  {
    name: "ts many imports",
    grammar: "typescript",
    build: repeat('import{a}from"b";'),
  },
  {
    name: "ts one long string",
    grammar: "typescript",
    build: (size) => Buffer.from(`x="${"a".repeat(size - 4)}"`),
  },
  {
    name: "ts one long identifier",
    grammar: "typescript",
    build: (size) => Buffer.from(`class ${"a".repeat(size - 10)}{}`),
  },
  { name: "ts noise", grammar: "typescript", build: noise(PRINTABLE, 7) },
  {
    name: "ts brackets noise",
    grammar: "typescript",
    build: noise("(){}[]<>`'\"$,;=\n", 11),
  },
  { name: "tsx open tags", grammar: "tsx", build: repeat("<a>") },
  {
    name: "tsx nested tags",
    grammar: "tsx",
    build: nested("<a>", "x", "</a>", "x="),
  },
  { name: "js open regexes", grammar: "javascript", build: repeat("/[") },
  {
    name: "js object nesting",
    grammar: "javascript",
    build: nested("{a:", "1", "}", "x="),
  },
  { name: "js noise", grammar: "javascript", build: noise(PRINTABLE, 13) },
  { name: "py open parentheses", grammar: "python", build: repeat("(") },
  {
    name: "py deep indentation",
    grammar: "python",
    build: (size) => {
      let text = "";
      for (let depth = 0; ; depth = (depth + 1) % 1400) {
        const line = `${" ".repeat(depth)}if x:\n`;
        if (text.length + line.length > size) return Buffer.from(text);
        text += line;
      }
    },
  },
  {
    name: "py nested functions",
    grammar: "python",
    build: (size) => {
      let text = "";
      for (
        let depth = 0;
        text.length + depth + 9 < size && depth < 900;
        depth += 1
      )
        text += `${" ".repeat(depth)}def f():\n`;
      return Buffer.from(text);
    },
  },
  { name: "py open f-strings", grammar: "python", build: repeat('f"{') },
  { name: "py noise", grammar: "python", build: noise(`${PRINTABLE}\n\t`, 17) },
  { name: "go open brackets", grammar: "go", build: repeat("a[") },
  {
    name: "go nested blocks",
    grammar: "go",
    build: nested("if a{", "", "}", "package a\nfunc f()"),
  },
  {
    name: "go nested struct types",
    grammar: "go",
    build: nested("struct{a ", "int", "}", "package a\ntype T "),
  },
  { name: "go noise", grammar: "go", build: noise(`${PRINTABLE}\n`, 19) },
  { name: "java open generics", grammar: "java", build: repeat("a<") },
  {
    name: "java nested classes",
    grammar: "java",
    build: nested("class A{", "", "}"),
  },
  { name: "java open lambdas", grammar: "java", build: repeat("(a)->(") },
  { name: "java cast ambiguity", grammar: "java", build: repeat("(a)(") },
  { name: "java noise", grammar: "java", build: noise(`${PRINTABLE}\n`, 23) },
];
