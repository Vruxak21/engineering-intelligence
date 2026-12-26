import {
  MODULE_REF_KINDS,
  SYMBOL_KINDS,
  type ParsedFile,
  type ParsedModuleRef,
  type ParsedSymbol,
} from "./analysis.ts";
import type { Grammar } from "./grammars.ts";
import {
  MAX_CHUNKS_PER_FILE,
  MAX_MODULE_LENGTH,
  MAX_MODULE_REFS_PER_FILE,
  MAX_NAME_LENGTH,
  MAX_NAMES_PER_MODULE_REF,
  MAX_QUALIFIED_NAME_LENGTH,
  MAX_SIGNATURE_LENGTH,
  MAX_SYMBOLS_PER_FILE,
} from "./limits.ts";

/**
 * Checks an answer of the parser process, which handles hostile input and is not trusted:
 * types, lengths, counts, ranges inside the file, parents that come first and contain their
 * children, and chunks that cover every byte once. Returns a copy with known fields only,
 * or null.
 */
export function checkParsedFile(
  value: unknown,
  grammar: Grammar,
  length: number,
): ParsedFile | null {
  const file = value as Partial<ParsedFile> | null;
  if (
    typeof file !== "object" ||
    file === null ||
    file.grammar !== grammar ||
    typeof file.hasErrors !== "boolean" ||
    !Array.isArray(file.symbols) ||
    file.symbols.length > MAX_SYMBOLS_PER_FILE ||
    !Array.isArray(file.moduleRefs) ||
    file.moduleRefs.length > MAX_MODULE_REFS_PER_FILE ||
    !count(file.symbolTotal, file.symbols.length) ||
    !count(file.moduleRefTotal, file.moduleRefs.length) ||
    !Array.isArray(file.chunkEnds) ||
    !coversAll(file.chunkEnds, length)
  )
    return null;
  const symbols: ParsedSymbol[] = [];
  for (const item of file.symbols) {
    const symbol = checkSymbol(item, symbols, length);
    if (!symbol) return null;
    symbols.push(symbol);
  }
  const moduleRefs: ParsedModuleRef[] = [];
  for (const item of file.moduleRefs) {
    const ref = checkModuleRef(item, length);
    if (!ref) return null;
    moduleRefs.push(ref);
  }
  return {
    grammar,
    hasErrors: file.hasErrors,
    symbols,
    symbolTotal: file.symbolTotal!,
    moduleRefs,
    moduleRefTotal: file.moduleRefTotal!,
    chunkEnds: [...file.chunkEnds],
  };
}

function count(value: unknown, atLeast: number): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= atLeast &&
    (value as number) <= 0x7fffffff
  );
}

function coversAll(ends: unknown[], length: number) {
  if (ends.length > MAX_CHUNKS_PER_FILE) return false;
  let previous = 0;
  for (const end of ends) {
    if (!Number.isSafeInteger(end) || (end as number) <= previous) return false;
    previous = end as number;
  }
  return previous === length;
}

const LONE_SURROGATE = /\p{Surrogate}/u;

function text(value: unknown, max: number, min = 1): value is string {
  return (
    typeof value === "string" &&
    value.length >= min &&
    value.length <= max &&
    // PostgreSQL refuses NUL, and lone surrogates have no UTF-8 form.
    !value.includes("\0") &&
    !LONE_SURROGATE.test(value)
  );
}

function range(
  value: { startByte?: unknown; endByte?: unknown },
  length: number,
) {
  const { startByte, endByte } = value;
  return (
    Number.isSafeInteger(startByte) &&
    Number.isSafeInteger(endByte) &&
    (startByte as number) >= 0 &&
    (startByte as number) < (endByte as number) &&
    (endByte as number) <= length
  );
}

function checkSymbol(
  value: unknown,
  earlier: readonly ParsedSymbol[],
  length: number,
): ParsedSymbol | null {
  const item = value as Partial<ParsedSymbol> | null;
  if (
    typeof item !== "object" ||
    item === null ||
    !SYMBOL_KINDS.includes(item.kind!) ||
    !text(item.name, MAX_NAME_LENGTH) ||
    !text(item.qualifiedName, MAX_QUALIFIED_NAME_LENGTH) ||
    !text(item.signature, MAX_SIGNATURE_LENGTH, 0) ||
    !(item.exported === null || typeof item.exported === "boolean") ||
    typeof item.uncertain !== "boolean" ||
    !range(item, length)
  )
    return null;
  if (item.parent !== null) {
    const parent = Number.isSafeInteger(item.parent)
      ? earlier[item.parent!]
      : undefined;
    if (
      !parent ||
      parent.startByte > item.startByte! ||
      parent.endByte < item.endByte!
    )
      return null;
  }
  return {
    kind: item.kind!,
    name: item.name,
    qualifiedName: item.qualifiedName,
    parent: item.parent!,
    signature: item.signature,
    exported: item.exported,
    uncertain: item.uncertain,
    startByte: item.startByte!,
    endByte: item.endByte!,
  };
}

function checkModuleRef(
  value: unknown,
  length: number,
): ParsedModuleRef | null {
  const item = value as Partial<ParsedModuleRef> | null;
  if (
    typeof item !== "object" ||
    item === null ||
    !MODULE_REF_KINDS.includes(item.kind!) ||
    !(item.module === null || text(item.module, MAX_MODULE_LENGTH)) ||
    (item.module === null) !== (item.kind === "export") ||
    !Array.isArray(item.names) ||
    item.names.length > MAX_NAMES_PER_MODULE_REF ||
    typeof item.isDefault !== "boolean" ||
    typeof item.isNamespace !== "boolean" ||
    typeof item.typeOnly !== "boolean" ||
    !range(item, length)
  )
    return null;
  const names = [];
  for (const entry of item.names) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !text(entry.name, MAX_NAME_LENGTH) ||
      !(entry.alias === undefined || text(entry.alias, MAX_NAME_LENGTH))
    )
      return null;
    names.push(
      entry.alias === undefined
        ? { name: entry.name }
        : { name: entry.name, alias: entry.alias },
    );
  }
  return {
    kind: item.kind!,
    module: item.module,
    names,
    isDefault: item.isDefault,
    isNamespace: item.isNamespace,
    typeOnly: item.typeOnly,
    startByte: item.startByte!,
    endByte: item.endByte!,
  };
}
