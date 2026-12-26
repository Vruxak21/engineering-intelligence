import type { ParsedFile } from "./analysis.ts";
import { structuralChunks } from "./chunks.ts";
import type { Grammar } from "./grammars.ts";
import { ecmascriptRules } from "./languages/ecmascript.ts";
import { goRules } from "./languages/go.ts";
import { javaRules } from "./languages/java.ts";
import { pythonRules } from "./languages/python.ts";
import type { ParserRuntime } from "./runtime.ts";
import { DeadlineError, walkTree, type LanguageRules } from "./walk.ts";

export type AnalysisResult =
  | { ok: true; file: ParsedFile }
  | { ok: false; reason: "timeout" | "not_utf8" };

const RULES: Record<Grammar, () => LanguageRules> = {
  typescript: ecmascriptRules,
  tsx: ecmascriptRules,
  javascript: ecmascriptRules,
  python: pythonRules,
  go: goRules,
  java: javaRules,
};

const BOM = "\ufeff";
const BOM_BYTES = 3;

/** Parses one file inside the parser process. `deadline` is a `performance.now()` time. */
export function analyze(
  runtime: ParserRuntime,
  grammar: Grammar,
  content: Buffer,
  deadline: number,
): AnalysisResult {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      content,
    );
  } catch {
    return { ok: false, reason: "not_utf8" };
  }
  // Grammars take a byte order mark for an error; it is skipped, and counted in offsets.
  const skipped = text.startsWith(BOM) ? BOM_BYTES : 0;
  if (skipped) text = text.slice(BOM.length);
  const byteOf = byteOffsets(text, content.length - skipped, skipped);
  const lineStarts = findLineStarts(text);

  const { parser } = runtime;
  parser.setLanguage(runtime.language(grammar));
  parser.reset();
  const tree = parser.parse(text, null, {
    progressCallback: () => performance.now() > deadline,
  });
  if (!tree) return { ok: false, reason: "timeout" };
  try {
    const { lineDepths, ...found } = walkTree(
      tree,
      text,
      lineStarts.length,
      RULES[grammar](),
      deadline,
    );
    for (const item of [...found.symbols, ...found.moduleRefs]) {
      item.startByte = byteOf(item.startByte);
      item.endByte = byteOf(item.endByte);
    }
    const chunkEnds = structuralChunks(
      text.length,
      lineStarts,
      lineDepths,
      undefined,
      (position) => !isLowSurrogate(text.charCodeAt(position)),
    ).map(byteOf);
    if (chunkEnds.length === 0 && skipped) chunkEnds.push(skipped);
    return {
      ok: true,
      file: {
        grammar,
        ...found,
        chunkEnds,
      },
    };
  } catch (error) {
    if (error instanceof DeadlineError) return { ok: false, reason: "timeout" };
    throw error;
  } finally {
    tree.delete();
  }
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** Converts UTF-16 positions, which Tree-sitter reports, into byte offsets of the blob. */
function byteOffsets(text: string, bytes: number, skipped: number) {
  if (text.length === bytes) return (position: number) => position + skipped;
  const offsets = new Uint32Array(text.length + 1);
  let offset = skipped;
  for (let index = 0; index < text.length; index += 1) {
    offsets[index] = offset;
    const code = text.charCodeAt(index);
    // The two halves of a pair take four bytes together.
    offset +=
      code < 0x80
        ? 1
        : code < 0x800
          ? 2
          : code >= 0xd800 && code <= 0xdfff
            ? 2
            : 3;
  }
  offsets[text.length] = offset;
  return (position: number) => offsets[position]!;
}

/** Lines end at "\n", as Git and Tree-sitter count them. */
function findLineStarts(text: string): Uint32Array {
  let count = 1;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1))
    count += 1;
  const starts = new Uint32Array(count);
  let line = 1;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1))
    starts[line++] = at + 1;
  return starts;
}
