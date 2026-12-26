import type { SymbolKind } from "../analysis.ts";
import { DeadlineError, type Span, type SymbolInput } from "../walk.ts";

/**
 * The classes and functions of a Python file, read from its lines instead of its syntax tree.
 *
 * Used for files with errors. After an error the grammar can drop a
 * `class` line and keep its methods, which then look like functions, or end a declaration too
 * early. Python's own rules need no grammar for this: a declaration starts a logical line, and
 * its body lasts until a line that is indented no deeper. So only strings, comments, brackets
 * and joined lines have to be told apart.
 *
 * It also finds the one error the grammar never reports: a line that is indented deeper than
 * the line before it although that one opens no block. Python refuses such a file; the grammar
 * ends the block at the line before, and gives what follows the wrong parent.
 */

type Header = {
  kind: SymbolKind;
  name: string;
  indent: number;
  startIndex: number;
  endIndex: number;
  signatureEnd: number | undefined;
  /** Its place is a guess: the lines around it do not explain its indentation. */
  uncertain: boolean;
};

/** The logical line before the current one, as far as it explains the current one's indent. */
type Previous = {
  indent: number;
  /** Where it starts. */
  start: number;
  /** It ends with a colon, so a deeper line may follow. */
  opensBlock: boolean;
};

const HEADER =
  /(?:(?:async[ \t\f]+)?(def)|class)[ \t\f]+([\p{ID_Start}_][\p{ID_Continue}]*)[ \t\f]*(?=[([:])/uy;
/** These start a statement and never stand inside brackets: an open bracket before is damage. */
const STATEMENT =
  /(?:async[ \t\f]+def|def|class|return|import|while|try|raise|pass|break|continue|global|nonlocal|del|assert|with|except|finally|elif)(?![\p{ID_Continue}=])/uy;
/** Statements that open a block; without a colon at the end they are damaged, but still do. */
const BLOCK =
  /(?:class|def|async|if|for|while|with|try|else|elif|except|finally|match|case)(?![\p{ID_Continue}=.,)])/uy;
const INDENT = /[ \t\f]*/uy;
const LINES_PER_CHECK = 1_024;
const TAB = 8;
/**
 * So many lines at a lower indentation can be damage inside a block: conflict markers, or
 * template tags. After more of them, the block really ended.
 */
const MAX_STRAY_LINES = 3;
/** Strings inside the fields of strings; Python's own limit is far above real code too. */
const MAX_STRING_DEPTH = 32;

function matchAt(pattern: RegExp, text: string, at: number) {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

const delimiterAt = (text: string, at: number) => {
  const quote = text[at]!;
  return text.startsWith(quote.repeat(3), at) ? quote.repeat(3) : quote;
};

/** Whether the letters right before a quote make it an f-string or t-string. */
function isFormatted(text: string, at: number): boolean {
  let start = at;
  while (at - start < 2 && /[A-Za-z]/u.test(text[start - 1] ?? "")) start -= 1;
  return (
    /^(?:[ft]r?|r[ft])$/iu.test(text.slice(start, at)) &&
    !/[\p{ID_Continue}]/u.test(text[start - 1] ?? "")
  );
}

/**
 * Position after a plain string that starts at `at`; when it has no end, the complement (`~`)
 * of the position where that became clear.
 */
function plainStringEnd(text: string, at: number): number {
  const delimiter = delimiterAt(text, at);
  for (let end = at + delimiter.length; end < text.length; end += 1)
    if (text[end] === "\\") {
      if (text[end + 1] === "\r" && text[end + 2] === "\n") end += 1;
      end += 1;
    } else if (text.startsWith(delimiter, end)) return end + delimiter.length;
    else if (delimiter.length === 1 && text[end] === "\n") return ~end;
  return ~text.length;
}

/**
 * Position after an f-string that starts at `at`; when it has no end, the complement (`~`) of
 * the position where that became clear. Its fields hold expressions, and these can hold
 * strings with the same quotes, brackets and comments (Python 3.12).
 */
function formattedStringEnd(text: string, start: number): number {
  type Level = {
    in: "text" | "field" | "format";
    /** The quotes of the string this belongs to. */
    delimiter: string;
    brackets: number;
  };
  const enter = (kind: Level["in"], delimiter: string): Level => ({
    in: kind,
    delimiter,
    brackets: 0,
  });
  const levels = [enter("text", delimiterAt(text, start))];
  let at = start + levels[0]!.delimiter.length;
  while (at < text.length) {
    const level = levels.at(-1)!;
    const { delimiter } = level;
    const char = text[at]!;
    if (level.in === "field") {
      if (char === '"' || char === "'") {
        if (levels.length > MAX_STRING_DEPTH) return ~at;
        if (isFormatted(text, at)) {
          levels.push(enter("text", delimiterAt(text, at)));
          at += levels.at(-1)!.delimiter.length;
          continue;
        }
        const end = plainStringEnd(text, at);
        if (end < 0) return end;
        at = end;
        continue;
      }
      if (char === "#") {
        const end = text.indexOf("\n", at);
        if (end === -1) return ~text.length;
        at = end;
        continue;
      }
      at += 1;
      if (char === "\n") {
        // Real code after an open field: the string was never finished.
        INDENT.lastIndex = at;
        INDENT.exec(text);
        if (matchAt(STATEMENT, text, INDENT.lastIndex)) return ~at;
      } else if (char === "(" || char === "[" || char === "{")
        level.brackets += 1;
      else if (char === ")" || char === "]" || char === "}") {
        if (level.brackets > 0) level.brackets -= 1;
        else if (char === "}") levels.pop();
        else return ~at;
      } else if (char === ":" && level.brackets === 0)
        levels[levels.length - 1] = enter("format", delimiter);
      continue;
    }
    if (char === "\n" && delimiter.length === 1) return ~at;
    if (text.startsWith(delimiter, at)) {
      if (level.in === "format") return ~at;
      at += delimiter.length;
      levels.pop();
      if (levels.length === 0) return at;
    } else if (level.in === "format") {
      if (char === "}") levels.pop();
      else if (char === "{") levels.push(enter("field", delimiter));
      at += 1;
    } else if (char === "\\")
      at += /[{}]/u.test(text[at + 1] ?? "")
        ? 1
        : text.startsWith("\r\n", at + 1)
          ? 3
          : 2;
    else if (char === "{" && text[at + 1] === "{") at += 2;
    else {
      if (char === "{") levels.push(enter("field", delimiter));
      at += 1;
    }
  }
  return ~text.length;
}

/** In source order, nested declarations after the one around them. Takes linear time. */
export function pythonOutline(
  text: string,
  deadline: number,
): { symbols: SymbolInput[]; errors: Span[] } {
  const errors: Span[] = [];
  const headers: Header[] = [];
  const open: Header[] = [];
  /** Kinds of triple quote known to have no end after this point: looked for only once. */
  const unclosed = new Set<string>();
  /** Characters read for f-strings that had no end; past the file's length, no more tries. */
  let wasted = 0;
  let depth = 0;
  let joined = false;
  /** Where the last token ended, which is where a block ends, and whether it was a colon. */
  let lastEnd = 0;
  let lastColon = false;
  /** The declaration whose closing colon has not come yet, and where its first line ends. */
  let pending: Header | undefined;
  let pendingLineEnd: number | undefined;
  let previous: Previous | undefined;
  /** Declarations closed by the last few lines, outermost first, in case those are damage. */
  let closed: Header[] = [];
  let strayLines = 0;
  /** The last ones closed by a line that is no declaration, however long ago. */
  let cutShort: Header[] = [];
  /** Lines deeper than this follow an indentation that nothing explains. */
  let unexplained = Infinity;
  let at = 0;

  const close = (indent: number) => {
    let from = open.length;
    while (from > 0 && open[from - 1]!.indent >= indent) from -= 1;
    const ended = open.splice(from);
    for (const header of ended) header.endIndex = lastEnd;
    return ended;
  };
  /** Without a colon there is no telling where the body begins: the header's line it is. */
  const endPending = () => {
    if (pending) pending.signatureEnd = pendingLineEnd ?? lastEnd;
    pending = undefined;
  };

  /** Moves over a string from its opening quote. An unfinished one ends with its line. */
  const skipString = () => {
    const delimiter = delimiterAt(text, at);
    if (isFormatted(text, at) && wasted <= text.length) {
      const end = formattedStringEnd(text, at);
      if (end >= 0) return void (at = end);
      wasted += ~end - at;
    }
    if (!unclosed.has(delimiter)) {
      const end = plainStringEnd(text, at);
      if (end >= 0) return void (at = end);
      if (delimiter.length === 3) unclosed.add(delimiter);
    }
    if (delimiter.length === 3) at += 3;
    else {
      // An escaped line end goes on in the next line.
      for (at += 1; at < text.length && text[at] !== "\n"; at += 1)
        if (text[at] === "\\") {
          if (text[at + 1] === "\r" && text[at + 2] === "\n") at += 1;
          at += 1;
        }
      at = Math.min(at, text.length);
    }
  };

  for (let line = 1; at < text.length; line += 1) {
    if (line % LINES_PER_CHECK === 0 && performance.now() > deadline)
      throw new DeadlineError();
    let indent = 0;
    /** Of a line that holds only a backslash, which counts for the line it is joined with. */
    let joinedIndent = 0;
    for (; ; at += 1)
      if (text[at] === " ") indent += 1;
      else if (text[at] === "\t") indent += TAB - (indent % TAB);
      else if (text[at] === "\f") indent = 0;
      else if (
        text[at] === "\\" &&
        /^\r?\n/u.test(text.slice(at + 1, at + 3))
      ) {
        joinedIndent ||= indent;
        indent = 0;
        if (text[at + 1] === "\r") at += 1;
        at += 1;
      } else break;
    indent = joinedIndent || indent;
    const first = text[at];
    const blank =
      first === undefined || first === "\n" || first === "\r" || first === "#";
    if (!blank && !joined) {
      if (depth > 0 && matchAt(STATEMENT, text, at)) depth = 0;
      if (depth === 0) {
        endPending();
        if (previous) previous.opensBlock = lastColon;
        // Python cannot indent without a block before: the lines in between were damage.
        if (previous && indent > previous.indent && !previous.opensBlock) {
          errors.push({ start: previous.start, end: lastEnd });
          // After `if x` without its colon the block is that statement's own.
          if (!matchAt(BLOCK, text, previous.start)) {
            open.push(...closed.filter((header) => header.indent < indent));
            for (const header of cutShort)
              if (header.indent < indent) header.uncertain = true;
          }
          unexplained = Math.min(unexplained, previous.indent);
        }
        if (indent <= unexplained) unexplained = Infinity;
        const match = matchAt(HEADER, text, at);
        // `def` needs its parameters; only a class can go without.
        const isHeader =
          match !== null && !(match[1] && text[at + match[0].length] === ":");
        const deeper = previous !== undefined && indent > previous.indent;
        const ended = close(indent);
        strayLines += 1;
        if (isHeader || deeper || previous?.opensBlock) {
          closed = cutShort = [];
          strayLines = 0;
        }
        if (!isHeader && ended.length > 0) {
          cutShort = [...ended, ...cutShort];
          closed = [...ended, ...closed];
          strayLines = 1;
        }
        if (strayLines > MAX_STRAY_LINES) closed = [];
        previous = { indent, start: at, opensBlock: false };
        if (isHeader) {
          const name = match[2]!;
          pending = {
            kind: !match[1]
              ? "class"
              : open.at(-1)?.kind !== "class"
                ? "function"
                : name === "__init__"
                  ? "constructor"
                  : "method",
            name,
            indent,
            startIndex: at,
            endIndex: at,
            signatureEnd: undefined,
            uncertain: indent > unexplained,
          };
          pendingLineEnd = undefined;
          headers.push(pending);
          open.push(pending);
        }
      }
    }
    joined = false;
    for (; at < text.length && text[at] !== "\n";) {
      const char = text[at]!;
      if (char === "#") {
        const end = text.indexOf("\n", at);
        at = end === -1 ? text.length : end;
        break;
      }
      if (char === '"' || char === "'") {
        skipString();
        lastEnd = at;
        lastColon = false;
        continue;
      }
      at += 1;
      if (char === " " || char === "\t" || char === "\r" || char === "\f")
        continue;
      if (char === "\\" && /^\r?\n/u.test(text.slice(at, at + 2))) {
        joined = true;
        continue;
      }
      lastEnd = at;
      lastColon = char === ":" && depth === 0;
      if (char === "(" || char === "[" || char === "{") depth += 1;
      else if (char === ")" || char === "]" || char === "}")
        depth = Math.max(0, depth - 1);
      else if (lastColon && pending) {
        pending.signatureEnd = at;
        pending = undefined;
      }
    }
    if (pending) pendingLineEnd ??= lastEnd;
    at += 1;
  }
  endPending();
  close(0);
  const symbols = headers.map(
    ({ kind, name, startIndex, endIndex, signatureEnd, uncertain }) => ({
      kind,
      name,
      range: { startIndex, endIndex },
      signatureEnd,
      exported: null,
      uncertain,
    }),
  );
  return { symbols, errors };
}
