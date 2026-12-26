import { createHash } from "node:crypto";
import type {
  FallbackReason,
  ParsedFile,
  ParsedModuleRef,
  ParsedSymbol,
} from "./analysis.ts";
import { createLineChunker } from "./chunks.ts";
import type { Grammar } from "./grammars.ts";

/** What is stored for one content (a Git blob under one grammar). Lines count from 1. */

type Lines = { startLine: number; endLine: number };
export type SymbolRow = ParsedSymbol & Lines;
export type ModuleRefRow = ParsedModuleRef & Lines;
export type ChunkRow = Lines & {
  startByte: number;
  endByte: number;
  /** SHA-256 of the chunk's bytes; the text itself stays in the Git object only. */
  sha256: Buffer;
  /** The innermost symbol around the chunk, or the one that covers most of it; else null. */
  symbol: number | null;
};

export type FileIndex = {
  /** Null for content that has line chunks only. */
  grammar: Grammar | null;
  status: "parsed" | "partial" | "fallback";
  reason: FallbackReason | null;
  byteSize: number;
  lineCount: number;
  symbols: SymbolRow[];
  symbolTotal: number;
  moduleRefs: ModuleRefRow[];
  moduleRefTotal: number;
  chunks: ChunkRow[];
};

const NEWLINE = 0x0a;

function newlines(content: Uint8Array): number {
  let count = 0;
  for (
    let at = content.indexOf(NEWLINE);
    at !== -1;
    at = content.indexOf(NEWLINE, at + 1)
  )
    count += 1;
  return count;
}

/** Line lookup for offsets of a buffer. */
function lineFinder(content: Buffer) {
  const starts = new Uint32Array(newlines(content) + 1);
  let line = 1;
  for (
    let at = content.indexOf(NEWLINE);
    at !== -1;
    at = content.indexOf(NEWLINE, at + 1)
  )
    starts[line++] = at + 1;
  return (offset: number) => {
    let low = 0;
    let high = starts.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (starts[middle]! <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };
}

/** Lines of a text file: a final line without its newline counts, an empty file has none. */
function countLines(content: Buffer) {
  return content.length === 0
    ? 0
    : newlines(content) + (content.at(-1) === NEWLINE ? 0 : 1);
}

export function parsedFileIndex(content: Buffer, file: ParsedFile): FileIndex {
  const lineOf = lineFinder(content);
  const withLines = <T extends { startByte: number; endByte: number }>(
    item: T,
  ) => ({
    ...item,
    startLine: lineOf(item.startByte),
    endLine: lineOf(item.endByte - 1),
  });
  const symbols = file.symbols.map(withLines);
  const owner = symbolFinder(content, symbols);
  let start = 0;
  const chunks = file.chunkEnds.map((end) => {
    const chunk = withLines({
      startByte: start,
      endByte: end,
      sha256: createHash("sha256")
        .update(content.subarray(start, end))
        .digest(),
      symbol: owner(start, end),
    });
    start = end;
    return chunk;
  });
  return {
    grammar: file.grammar,
    status: file.hasErrors ? "partial" : "parsed",
    reason: null,
    byteSize: content.length,
    lineCount: countLines(content),
    symbols,
    symbolTotal: file.symbolTotal,
    moduleRefs: file.moduleRefs.map(withLines),
    moduleRefTotal: file.moduleRefTotal,
    chunks,
  };
}

const isSpace = (byte: number) =>
  byte === 0x20 || (byte >= 0x09 && byte <= 0x0d);

/** Finds a chunk's symbol. Chunks must be asked for in order; the whole pass is linear. */
function symbolFinder(content: Buffer, symbols: readonly SymbolRow[]) {
  const open: number[] = [];
  let next = 0;
  return (start: number, end: number): number | null => {
    let from = start;
    let to = end;
    while (from < to && isSpace(content[from]!)) from += 1;
    while (to > from && isSpace(content[to - 1]!)) to -= 1;
    // Nothing but white space: only a symbol around all of it counts.
    if (from === to) [from, to] = [start, end];
    while (next < symbols.length && symbols[next]!.startByte <= from) {
      // Only what is around the new one stays, so the first entry is the outermost.
      while (
        open.length &&
        symbols[open.at(-1)!]!.endByte <= symbols[next]!.startByte
      )
        open.pop();
      open.push(next++);
    }
    while (open.length && symbols[open.at(-1)!]!.endByte <= from) open.pop();
    for (let at = open.length - 1; at >= 0; at -= 1)
      if (symbols[open[at]!]!.endByte >= to) return open[at]!;
    // Not inside one symbol: an outermost one, open already or starting here, that covers
    // more than half of the chunk. Any other label would name the wrong code.
    const covers = (symbol: SymbolRow) =>
      2 * (Math.min(symbol.endByte, to) - Math.max(symbol.startByte, from)) >
      to - from;
    let outer = open[0];
    if (outer !== undefined && covers(symbols[outer]!)) return outer;
    for (let at = next; at < symbols.length; at += 1) {
      const symbol = symbols[at]!;
      if (symbol.startByte >= to) break;
      if (outer !== undefined && symbol.startByte < symbols[outer]!.endByte)
        continue;
      if (covers(symbol)) return at;
      outer = at;
    }
    return null;
  };
}

/**
 * Indexes content by lines only, as it streams in, in memory that does not depend on its
 * size: for files that are unsupported, too large, malformed, or that defeated the parser
 * (refinement A4).
 */
export function createFallbackIndexer(
  totalBytes: number,
  reason: FallbackReason,
) {
  const chunker = createLineChunker(totalBytes);
  const chunks: ChunkRow[] = [];
  /** Bytes of the chunk being filled: at most the chunker's byte limit and one push. */
  let tail = Buffer.alloc(0);
  let tailStart = 0;
  let received = 0;
  let line = 1;
  let endsWithNewline = false;
  let used = 0;

  function emit(ends: readonly number[]) {
    for (; used < ends.length; used += 1) {
      const end = ends[used]!;
      const bytes = tail.subarray(0, end - tailStart);
      const breaks = newlines(bytes);
      const closed = bytes.at(-1) === NEWLINE;
      chunks.push({
        startByte: tailStart,
        endByte: end,
        startLine: line,
        endLine: line + breaks - (closed ? 1 : 0),
        sha256: createHash("sha256").update(bytes).digest(),
        symbol: null,
      });
      line += breaks;
      endsWithNewline = closed;
      tail = tail.subarray(bytes.length);
      tailStart = end;
    }
  }

  return {
    push(bytes: Buffer) {
      received += bytes.length;
      // A copy, so a caller's large buffer is not kept alive by the remainder.
      tail = Buffer.concat([tail, bytes]);
      emit(chunker.push(bytes));
    },
    finish(): FileIndex {
      emit(chunker.finish());
      return {
        grammar: null,
        status: "fallback",
        reason,
        byteSize: received,
        lineCount: received === 0 ? 0 : line - (endsWithNewline ? 1 : 0),
        symbols: [],
        symbolTotal: 0,
        moduleRefs: [],
        moduleRefTotal: 0,
        chunks,
      };
    },
  };
}

/** {@link createFallbackIndexer} for content already in memory. */
export function fallbackFileIndex(content: Buffer, reason: FallbackReason) {
  const indexer = createFallbackIndexer(content.length, reason);
  indexer.push(content);
  return indexer.finish();
}
