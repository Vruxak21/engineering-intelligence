/** Bounds that hold for every file, whatever its content (plan section 5.4). */

const MIB = 1024 * 1024;

export const MAX_SYMBOLS_PER_FILE = 5_000;
export const MAX_MODULE_REFS_PER_FILE = 5_000;
export const MAX_CHUNKS_PER_FILE = 5_000;
/** Deeper declarations attach to the deepest recorded parent. */
export const MAX_SYMBOL_DEPTH = 64;
export const MAX_NAME_LENGTH = 200;
export const MAX_QUALIFIED_NAME_LENGTH = 500;
export const MAX_SIGNATURE_LENGTH = 300;
export const MAX_MODULE_LENGTH = 500;
export const MAX_NAMES_PER_MODULE_REF = 100;

/**
 * Characters of names and signatures one answer may hold, with NAME_OVERHEAD for every
 * imported name. Declarations past it are counted, not listed.
 */
export const MAX_RESULT_TEXT = MIB;
export const NAME_OVERHEAD = 16;
/**
 * Largest answer the worker accepts from the parser process: MAX_RESULT_TEXT in three-byte
 * characters, and the rest of 10,000 rows.
 */
export const MAX_RESULT_BYTES = 6 * MIB;
/**
 * Objects and lists in one answer. A real one has at most 5,000 symbols, 5,000 imports with a
 * list each, and a name per NAME_OVERHEAD characters. Counted before an answer is decoded,
 * because empty ones take far more memory than bytes.
 */
export const MAX_RESULT_NODES = 100_000;
/** Largest file the parser process accepts, however the setting is raised. */
export const MAX_PARSE_BYTES = 16 * MIB;
/** The request's small JSON header. */
export const MAX_REQUEST_HEADER_BYTES = 1024;

export type ParserLimits = {
  /** Time one file may take before it falls back. */
  parseTimeoutMs: number;
  /** WebAssembly memory of the parser: a hard limit set by the engine. */
  wasmBytes: number;
  /** Resident memory of the parser process before the worker kills it. */
  processBytes: number;
  /** Largest file that is parsed. */
  maxFileBytes: number;
};

export const DEFAULT_PARSER_LIMITS: ParserLimits = {
  parseTimeoutMs: 5_000,
  wasmBytes: 256 * MIB,
  processBytes: 768 * MIB,
  maxFileBytes: MIB,
};
