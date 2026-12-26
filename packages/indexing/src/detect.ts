import type { Grammar } from "./grammars.ts";

/** Bytes of a file's start that are enough for {@link detectGrammar}. */
export const DETECTION_BYTES = 256;

const BY_EXTENSION: Readonly<Record<string, Grammar>> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  py: "python",
  pyi: "python",
  pyw: "python",
  go: "go",
  java: "java",
};

/** Whether {@link detectGrammar} needs the start of the file, or the name is enough. */
export function needsContent(path: string): boolean {
  return path.lastIndexOf(".") <= path.lastIndexOf("/") + 1;
}

/**
 * The grammar for a file, or null when no supported language is certain (plan 5.3). The name
 * decides first. A name without an extension is looked up by its `#!` line. Nothing else in
 * the content is guessed from.
 */
export function detectGrammar(path: string, start: Buffer): Grammar | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const extension = name.slice(dot + 1);
    return Object.hasOwn(BY_EXTENSION, extension)
      ? BY_EXTENSION[extension]!
      : null;
  }
  if (start[0] !== 0x23 || start[1] !== 0x21) return null;
  const line = start
    .toString("latin1", 2, DETECTION_BYTES)
    .split("\n", 1)[0]!
    .trim();
  // `#!/usr/bin/env -S node --flag` names the program after env's own options.
  const words = line.split(/\s+/u).filter((word) => !word.startsWith("-"));
  const program = (words[0]?.endsWith("/env") ? words[1] : words[0])
    ?.split("/")
    .pop();
  if (!program) return null;
  if (/^python[\d.]*$/u.test(program)) return "python";
  return program === "node" || program === "nodejs" ? "javascript" : null;
}
