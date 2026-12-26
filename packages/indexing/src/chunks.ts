import { MAX_CHUNKS_PER_FILE } from "./limits.ts";

/**
 * Splitting a file into chunks (plan 5.6, refinement A5). Whatever the content:
 *
 * - chunks are consecutive and cover every byte exactly once;
 * - there are at most {@link MAX_CHUNKS_PER_FILE}. For a file so large that the usual size
 *   would need more, the chunks grow; nothing is ever dropped to meet the count.
 */

/** Characters a chunk aims to stay within. */
export const CHUNK_CHARACTERS = 2_000;

/**
 * The size limit for a file of this many characters. Every chunk but the last is longer than
 * a quarter of the limit, or is followed by one that makes up for it (see below), so this
 * keeps the count under the maximum.
 */
export function chunkLimit(characters: number): number {
  return Math.max(
    CHUNK_CHARACTERS,
    Math.ceil((4 * characters) / (MAX_CHUNKS_PER_FILE - 1)),
  );
}

/**
 * Ends of the chunks of a parsed text, in UTF-16 positions. A cut goes to the line whose
 * outermost node is shallowest, so between declarations before inside them, and the last
 * such line, so that small neighbours stay together.
 *
 * A cut in the first quarter of the window would make a tiny chunk. It is taken only when
 * what follows fits a chunk of its own but not together with it (a short function before a
 * long one). Two such neighbours therefore exceed the limit together, which bounds the count.
 */
export function structuralChunks(
  length: number,
  /** Position of each line's first character, ascending from 0. */
  lineStarts: Uint32Array,
  lineDepths: Float64Array,
  limit = chunkLimit(length),
  isBoundary: (position: number) => boolean = () => true,
): number[] {
  const ends: number[] = [];
  const quarter = Math.ceil(limit / 4);
  let start = 0;
  /** First line that starts after `start`. */
  let line = 1;
  while (length - start > limit) {
    let best = -1;
    let early = -1;
    let last = line;
    for (; last < lineStarts.length; last += 1) {
      const at = lineStarts[last]!;
      if (at - start > limit) break;
      const depth = lineDepths[last]!;
      if (at - start >= quarter) {
        if (best === -1 || depth <= lineDepths[best]!) best = last;
      } else if (early === -1 || depth <= lineDepths[early]!) early = last;
    }
    if (
      early !== -1 &&
      lineDepths[early]! < Infinity &&
      (best === -1 || lineDepths[early]! < lineDepths[best]!)
    ) {
      const next = nextUnit(early);
      if (next - lineStarts[early]! <= limit && next - start > limit)
        best = early;
    }
    let end: number;
    if (best !== -1) end = lineStarts[best]!;
    else {
      // One line longer than the limit: cut inside it, never inside a character.
      end = start + limit;
      while (!isBoundary(end)) end -= 1;
    }
    ends.push(end);
    start = end;
    while (line < lineStarts.length && lineStarts[line]! <= start) line += 1;
  }
  if (length > start) ends.push(length);
  return ends;

  /** Where the declaration that starts on `from` is over, or just past the limit. */
  function nextUnit(from: number) {
    const depth = lineDepths[from]!;
    for (let at = from + 1; at < lineStarts.length; at += 1) {
      if (lineDepths[at]! <= depth) return lineStarts[at]!;
      if (lineStarts[at]! - lineStarts[from]! > limit) return lineStarts[at]!;
    }
    return length;
  }
}

/**
 * Line-based chunks for content that is not parsed: unsupported, too large, malformed or
 * hostile. Works on the raw bytes as they stream in and keeps only a few counters, so its
 * memory does not depend on the file or on the length of its lines.
 */
export function createLineChunker(
  totalBytes: number,
  limit = chunkLimit(totalBytes),
) {
  // Bytes of one character: at most 4 in UTF-8. Content that is not UTF-8 can consist of
  // continuation bytes only, which are not counted as characters, so bytes are capped too.
  const byteLimit = limit * 4;
  const ends: number[] = [];
  let position = 0;
  let start = 0;
  let characters = 0;
  /** End of the last complete line in the current chunk, and the characters up to it. */
  let lineEnd = -1;
  let lineCharacters = 0;
  return {
    /** Returns every end found so far. */
    push(bytes: Uint8Array): readonly number[] {
      for (const byte of bytes) {
        const continuation = (byte & 0xc0) === 0x80;
        if (
          (!continuation && characters === limit) ||
          position - start === byteLimit
        ) {
          if (lineEnd > start) {
            ends.push(lineEnd);
            start = lineEnd;
            characters -= lineCharacters;
          } else {
            ends.push(position);
            start = position;
            characters = 0;
          }
          lineEnd = -1;
        }
        if (!continuation) characters += 1;
        position += 1;
        if (byte === 0x0a) {
          lineEnd = position;
          lineCharacters = characters;
        }
      }
      return ends;
    },
    finish(): readonly number[] {
      if (position > start) ends.push(position);
      return ends;
    },
  };
}
