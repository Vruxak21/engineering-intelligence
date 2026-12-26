/**
 * Compares IDX-001's extraction with a language's own parser (plan P02, refinement A2).
 *
 *   node verification/idx-001/compare.ts <go|java|python> <source folder> <reference.jsonl>
 *
 * The reference files are written by reference.go, Reference.java and reference.py, one JSON
 * object per source file. Run the first two in throw-away containers over the standard
 * library sources: see docs/reports/IDX-001-implementation.md, section 4. Declarations are
 * compared by kind, name and first line (and, for Go and Java, whether they are exported).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createParserSupervisor,
  DEFAULT_PARSER_LIMITS,
  isGrammar,
  parsedFileIndex,
} from "../../packages/indexing/src/index.ts";

type Reference = {
  File: string;
  /** kind, name, qualified name, first line, last line, exported */
  Syms: Array<[string, string, string, number, number, boolean?]>;
  /** module, …, line */
  Imps: Array<Array<string | number>>;
};

const [grammar, root, reference] = process.argv.slice(2);
if (!isGrammar(grammar) || !root || !reference)
  throw new Error("usage: compare.ts <go|java|python> <folder> <reference>");

const parser = createParserSupervisor({
  ...DEFAULT_PARSER_LIMITS,
  maxFileBytes: 4 * 1024 * 1024,
});
const totals = { files: 0, partial: 0, fallback: 0, truncated: 0 };
const score = {
  declarations: { reference: 0, found: 0, extra: 0 },
  imports: { reference: 0, found: 0, extra: 0 },
};
const examples: string[] = [];

function compare(
  kind: keyof typeof score,
  file: string,
  wanted: string[],
  got: string[],
) {
  const left = new Map<string, number>();
  for (const item of got) left.set(item, (left.get(item) ?? 0) + 1);
  for (const item of wanted) {
    score[kind].reference += 1;
    const count = left.get(item) ?? 0;
    if (count > 0) {
      score[kind].found += 1;
      left.set(item, count - 1);
    } else if (examples.length < 20) examples.push(`- ${file} ${item}`);
  }
  for (const [item, count] of left)
    if (count > 0) {
      score[kind].extra += count;
      if (examples.length < 20) examples.push(`+ ${file} ${item}`);
    }
}

for (const line of readFileSync(reference, "utf8").split("\n")) {
  if (!line) continue;
  const entry = JSON.parse(line) as Reference;
  const content = readFileSync(join(root, entry.File));
  if (content.length > 4 * 1024 * 1024) continue;
  totals.files += 1;
  const outcome = await parser.parse(grammar, content);
  if (!outcome.ok) {
    totals.fallback += 1;
    continue;
  }
  const file = parsedFileIndex(content, outcome.file);
  if (file.status === "partial") totals.partial += 1;
  if (file.symbolTotal > file.symbols.length) {
    totals.truncated += 1;
    continue;
  }
  compare(
    "declarations",
    entry.File,
    entry.Syms.map(([kind, name, , first, , exported]) =>
      [kind, name.slice(0, 200), first, exported].join(":"),
    ),
    file.symbols.map((symbol) =>
      [
        symbol.kind,
        symbol.name,
        symbol.startLine,
        symbol.exported ?? undefined,
      ].join(":"),
    ),
  );
  compare(
    "imports",
    entry.File,
    entry.Imps.map(
      (item) => `${String(item[0]).replace(/\.\*$/u, "")}:${item.at(-1)}`,
    ),
    file.moduleRefs.map((ref) => `${ref.module}:${ref.startLine}`),
  );
}
await parser.close();
console.log(JSON.stringify({ grammar, ...totals, ...score }, null, 2));
console.log(examples.join("\n"));
