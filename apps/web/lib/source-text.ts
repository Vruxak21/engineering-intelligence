/**
 * Source text for display (IDX-001 refinement A8). It is untrusted: it is only ever rendered
 * as text, and characters that are invisible or change the reading direction are shown as
 * escapes ("Trojan Source"). Text of a right-to-left script is still drawn in its own direction,
 * as everywhere, except in very long lines (see {@link directionPieces}).
 */

/**
 * Unicode's own list of characters that are not to be shown (zero-width, direction controls,
 * variation selectors, tags, fillers), and those it leaves out: control and separator
 * characters, annotation and object marks, Egyptian format controls, the blank Braille pattern, and
 * spaces that look like the ordinary one. The ideographic space is visible by its width, and
 * a variation selector after an emoji only says how to draw it.
 */
const HIDDEN =
  /(?<!\p{Extended_Pictographic})\ufe0f|(?!\ufe0f)\p{Default_Ignorable_Code_Point}|(?!\t)\p{Cc}|\p{Zl}|\p{Zp}|(?![ \u3000])\p{Zs}|[\u2800\ufff9-\ufffc\u{13430}-\u{1345f}\u{16fe4}\u{1d159}]/gu;

/** Hidden characters in a row that are written out; of more, the number is given. */
const MAX_RUN = 16;
/** Marked places in one line. With more, the line is one piece of text, still with escapes. */
const MAX_PARTS = 200;
/** Characters shown of one line. */
export const MAX_LINE_CHARACTERS = 600_000;

export type TextPart = { text: string; hidden: boolean };

const escaped = (character: string) =>
  `\\u{${character.codePointAt(0)!.toString(16)}}`;

/**
 * Splits a line into plain parts and escaped hidden characters. Tabs stay tabs. The result is
 * small enough to show for any line: hostile ones hold little but hidden characters. `cut`
 * says that the end of the line is not in it.
 */
export function visibleLine(line: string): { parts: TextPart[]; cut: boolean } {
  const parts: TextPart[] = [];
  const shown = line.slice(0, MAX_LINE_CHARACTERS);
  let end = 0;
  let run: string[] = [];
  let skipped = 0;
  const closeRun = () => {
    if (run.length === 0) return;
    parts.push({
      text:
        run.join("") +
        (skipped
          ? `\u2026(${skipped.toLocaleString("en-US")} more hidden characters)`
          : ""),
      hidden: true,
    });
    run = [];
    skipped = 0;
  };
  for (const match of shown.matchAll(HIDDEN)) {
    if (match.index > end) {
      closeRun();
      parts.push({ text: shown.slice(end, match.index), hidden: false });
    }
    if (run.length < MAX_RUN) run.push(escaped(match[0]));
    else skipped += 1;
    end = match.index + match[0].length;
  }
  closeRun();
  if (end < shown.length || parts.length === 0)
    parts.push({ text: shown.slice(end), hidden: false });
  let cut = shown.length < line.length;
  if (parts.length <= MAX_PARTS) return { parts, cut };
  // Escapes are longer than what they stand for: whole parts, as far as there is room.
  let text = "";
  for (const part of parts) {
    if (text.length + part.text.length > MAX_LINE_CHARACTERS) {
      cut = true;
      break;
    }
    text += part.text;
  }
  return { parts: [{ text, hidden: false }], cut };
}

const RIGHT_TO_LEFT =
  /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefe\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const DIRECTION_LINE = 2_000;
const DIRECTION_PIECE = 1_000;

/**
 * Whether a line is to be drawn in pieces (see {@link directionPieces}). Asked for the whole
 * line, never for its parts: the browser lays a line out as one text, however it is split.
 */
export function needsDirectionPieces(parts: readonly TextPart[]): boolean {
  let length = 0;
  for (const part of parts) length += part.text.length;
  return (
    length > DIRECTION_LINE &&
    parts.some((part) => RIGHT_TO_LEFT.test(part.text))
  );
}

/**
 * Pieces of the text of a long line with right-to-left characters. Browsers take quadratic
 * time to lay out many changes of direction in one line, so every piece is to be shown apart
 * from its neighbours, and left to right whatever it contains.
 */
export function directionPieces(text: string): string[] {
  const pieces: string[] = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(at + DIRECTION_PIECE, text.length);
    const next = text.charCodeAt(end);
    if (next >= 0xdc00 && next <= 0xdfff) end += 1;
    pieces.push(text.slice(at, end));
    at = end;
  }
  return pieces;
}

/** The same as one string, for names and signatures. */
export function visibleText(text: string): string {
  return visibleLine(text)
    .parts.map((part) => part.text)
    .join("");
}

export type LineRange = { from: number; to: number };

/** `#L10` or `#L10-L20`; null for anything else. */
export function parseLineHash(hash: string): LineRange | null {
  const match = /^#L([1-9]\d{0,8})(?:-L([1-9]\d{0,8}))?$/.exec(hash);
  if (!match) return null;
  const from = Number(match[1]);
  const to = match[2] ? Number(match[2]) : from;
  return to < from ? { from: to, to: from } : { from, to };
}

export function lineHash({ from, to }: LineRange) {
  return to > from ? `#L${from}-L${to}` : `#L${from}`;
}

/** A link to lines of one file in one snapshot. It never means another revision. */
export function sourceHref(target: {
  repositoryId: string;
  snapshotId: string;
  ordinal: number;
  lines?: LineRange;
}) {
  return (
    `/repositories/${target.repositoryId}/files/${target.snapshotId}/${target.ordinal}` +
    (target.lines ? lineHash(target.lines) : "")
  );
}
