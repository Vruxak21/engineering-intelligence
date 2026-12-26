import type { Grammar } from "./grammars.ts";

/** What the parser process reports for one file. Offsets are bytes into the Git blob. */

export const SYMBOL_KINDS = [
  "function",
  "method",
  "constructor",
  "class",
  "interface",
  "type",
  "enum",
  "struct",
  "module",
  "constant",
] as const;
export type SymbolKind = (typeof SYMBOL_KINDS)[number];

export type ParsedSymbol = {
  kind: SymbolKind;
  name: string;
  qualifiedName: string;
  /** Index of the enclosing symbol in the same list, always smaller than its own. */
  parent: number | null;
  signature: string;
  /** Null where the language has no such notion: never guessed. */
  exported: boolean | null;
  /**
   * A syntax error lies inside the range, or its place in the file is a guess, so range,
   * parent, kind and flags may be wrong. Always false in a file without errors. In a file
   * with errors, false means only that nothing points to this symbol: a missing brace can
   * also cut one short that ends before it. Only chunks are exact there.
   */
  uncertain: boolean;
  startByte: number;
  endByte: number;
};

export const MODULE_REF_KINDS = ["import", "export", "reexport"] as const;
export type ModuleRefKind = (typeof MODULE_REF_KINDS)[number];

/** One imported or exported name; `alias` is the other name where they differ. */
export type ModuleRefName = { name: string; alias?: string };

export type ParsedModuleRef = {
  kind: ModuleRefKind;
  /** The module as written; null for an export of this file's own names. */
  module: string | null;
  names: ModuleRefName[];
  /** Default import or export. */
  isDefault: boolean;
  /** `* as x`, `from m import *`, and their equivalents. */
  isNamespace: boolean;
  typeOnly: boolean;
  startByte: number;
  endByte: number;
};

export type ParsedFile = {
  grammar: Grammar;
  /** The parser skipped or invented something: declarations may be missing there. */
  hasErrors: boolean;
  symbols: ParsedSymbol[];
  /** Declarations found, also past the limit: a cut list is never presented as whole. */
  symbolTotal: number;
  moduleRefs: ParsedModuleRef[];
  moduleRefTotal: number;
  /** End offset of each chunk, ascending; the last one is the file's length. */
  chunkEnds: number[];
};

/** Why a file has line chunks and no symbols. */
export const FALLBACK_REASONS = [
  "unsupported_language",
  "too_large",
  "not_utf8",
  "timeout",
  "memory_limit",
  "parser_crashed",
  "result_too_large",
  "symbol_quota",
] as const;
export type FallbackReason = (typeof FALLBACK_REASONS)[number];
