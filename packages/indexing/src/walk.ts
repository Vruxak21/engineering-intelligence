import type { Node, Tree } from "web-tree-sitter";
import type {
  ModuleRefKind,
  ModuleRefName,
  ParsedModuleRef,
  ParsedSymbol,
  SymbolKind,
} from "./analysis.ts";
import {
  MAX_MODULE_LENGTH,
  MAX_MODULE_REFS_PER_FILE,
  MAX_NAME_LENGTH,
  MAX_NAMES_PER_MODULE_REF,
  MAX_QUALIFIED_NAME_LENGTH,
  MAX_RESULT_TEXT,
  MAX_SIGNATURE_LENGTH,
  MAX_SYMBOL_DEPTH,
  MAX_SYMBOLS_PER_FILE,
  NAME_OVERHEAD,
} from "./limits.ts";

/**
 * One pass over a syntax tree, in source order, without recursion. Offsets here are UTF-16
 * positions in the parsed text; analyze.ts turns them into byte offsets.
 *
 * `Node.parent` is never used: Tree-sitter finds a parent by walking down from the root, so
 * asking at every node of a deeply nested file would take quadratic time. Rules look at the
 * walker's own stack of ancestors instead.
 */

export class DeadlineError extends Error {}

/** Scopes that are looked at for one symbol; deeper ones only occur in hostile files. */
const MAX_SCOPES = 8;
const NODES_PER_CHECK = 512;

export type LanguageRules = {
  /** Called for these node types only. */
  visit: Readonly<Record<string, (node: Node, walk: Walk) => void>>;
  /** Node types that are comments. */
  comments: ReadonlySet<string>;
  /**
   * Finds the declarations of the `replaces` node types without the tree, in source order.
   * They are used instead of the tree's in a file with errors, whose structure cannot be
   * trusted. `errors` are places the language forbids but the grammar lets pass.
   */
  outline?: {
    replaces: ReadonlySet<string>;
    read: (
      text: string,
      deadline: number,
    ) => { symbols: SymbolInput[]; errors: Span[] };
  };
  /** After the walk: adjustments that need the whole file. */
  finish?: (walk: Walk) => void;
};

export type SymbolInput = {
  kind: SymbolKind;
  name: string;
  /** The declaration's full extent. */
  range: { startIndex: number; endIndex: number };
  /** Where the signature stops: the body, or the value of a constant. */
  signatureEnd?: number;
  signatureStart?: number;
  exported: boolean | null;
  /** Known to be a guess, whether or not an error lies inside. */
  uncertain?: boolean;
  /** Never the parent of what follows inside its range (names declared side by side). */
  leaf?: boolean;
  /** Qualifies the name when the owner is not an enclosing node (a Go receiver). */
  owner?: string;
};

export type ModuleRefInput = {
  kind: ModuleRefKind;
  module: string | null;
  names?: ModuleRefName[];
  isDefault?: boolean;
  isNamespace?: boolean;
  typeOnly?: boolean;
  range: { startIndex: number; endIndex: number };
};

export type Walk = {
  readonly text: string;
  readonly symbols: ParsedSymbol[];
  /** Type of the nth node above the current one; 1 is the direct parent. */
  ancestor(level: number): string | undefined;
  /** Remembers a value on the current node for the nodes below it. */
  mark(value: unknown): void;
  /** The value a node above left with {@link mark}. */
  marked(level: number): unknown;
  /** The innermost recorded symbol around the current node. */
  enclosing(): ParsedSymbol | null;
  /**
   * The current node is not a symbol, but what it contains does not belong to the symbol
   * around it directly: a field with an object, or the body of a nameless class. `name` goes
   * into the qualified names below; `anonymous` says that nothing there can be reached from
   * outside.
   */
  scope(input: { name?: string; anonymous?: boolean }): void;
  /** Whether an anonymous scope lies between the current node and {@link enclosing}. */
  anonymous(): boolean;
  /** The recorded symbol, or undefined when a limit left it out. */
  symbol(input: SymbolInput): ParsedSymbol | undefined;
  moduleRef(input: ModuleRefInput): void;
};

export type WalkResult = {
  /** The file has syntax errors, found by the grammar or by the outline. */
  hasErrors: boolean;
  symbols: ParsedSymbol[];
  symbolTotal: number;
  moduleRefs: ParsedModuleRef[];
  moduleRefTotal: number;
  /** For each line, the depth of the outermost node starting it, or Infinity. */
  lineDepths: Float64Array;
};

/** Cuts a string without leaving half a surrogate pair. */
export function cut(value: string, length: number): string {
  if (value.length <= length) return value;
  const last = value.charCodeAt(length - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? length - 1 : length);
}

/** One line of printable text: control characters and runs of white space become a space. */
export function oneLine(value: string): string {
  return value.replace(/[\s\p{Cc}\p{Surrogate}]+/gu, " ").trim();
}

export type Span = { start: number; end: number };
type Scope = {
  /** How deep the node is; the scope ends with it. */
  depth: number;
  within: number | undefined;
  name: string | undefined;
  anonymous: boolean;
};

/** Two ordered lists of places as one, without those that lie inside an earlier one. */
function merged(a: readonly Span[], b: readonly Span[]): Span[] {
  const spans: Span[] = [];
  for (const span of [...a, ...b].sort((x, y) => x.start - y.start))
    if (span.end > (spans.at(-1)?.end ?? -1)) spans.push(span);
  return spans;
}

/** Marks symbols that contain, or touch, a syntax error. Errors are in order and disjoint. */
function markUncertain(errors: readonly Span[], symbols: ParsedSymbol[]) {
  if (errors.length === 0) return;
  for (const symbol of symbols) {
    let low = 0;
    let high = errors.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (errors[middle]!.end < symbol.startByte) low = middle + 1;
      else high = middle;
    }
    if (low < errors.length && errors[low]!.start <= symbol.endByte)
      symbol.uncertain = true;
  }
}

/**
 * Ends ranges at their last token. Grammars attach comments that follow a declaration to it,
 * such as `type A = B // why` or a comment after a Python function's last statement.
 *
 * Linear: each comment's answer builds on that of the comment before it.
 */
function trimComments(
  text: string,
  comments: readonly Span[],
  items: ReadonlyArray<{ startByte: number; endByte: number }>,
) {
  /** Where a range that ends with this comment ends without it, by the comment's end. */
  const endBefore = new Map<number, number>();
  for (const { start, end } of comments) {
    let at = start;
    while (at > 0 && /\s/u.test(text[at - 1]!)) at -= 1;
    endBefore.set(end, endBefore.get(at) ?? at);
  }
  for (const item of items) {
    const end = endBefore.get(item.endByte);
    if (end !== undefined && end > item.startByte) item.endByte = end;
  }
}

export function walkTree(
  tree: Tree,
  text: string,
  lineCount: number,
  rules: LanguageRules,
  deadline: number,
): WalkResult {
  const symbols: ParsedSymbol[] = [];
  const moduleRefs: ParsedModuleRef[] = [];
  const lineDepths = new Float64Array(lineCount).fill(Infinity);
  /** Recorded symbols around the current position, innermost last. */
  const open: number[] = [];
  const types: string[] = [];
  const marks: unknown[] = [];
  const scopes: Scope[] = [];
  let symbolTotal = 0;
  let moduleRefTotal = 0;
  let textLeft = MAX_RESULT_TEXT;
  let position = 0;

  const enclosingIndex = () => {
    while (open.length && symbols[open.at(-1)!]!.endByte <= position)
      open.pop();
    return open.at(-1);
  };
  /** The scopes directly inside a symbol around the current node, outermost first. */
  const scopesOf = (symbol: number | undefined) => {
    let from = scopes.length;
    while (
      from > 0 &&
      scopes.length - from < MAX_SCOPES &&
      scopes[from - 1]!.within === symbol
    )
      from -= 1;
    return scopes.slice(from);
  };
  const leave = () => {
    types.pop();
    while (scopes.length && scopes.at(-1)!.depth > types.length) scopes.pop();
  };
  const walk: Walk = {
    text,
    symbols,
    ancestor: (level) => types[types.length - 1 - level],
    mark: (value) => {
      marks[types.length - 1] = value;
    },
    marked: (level) => marks[types.length - 1 - level],
    enclosing: () => {
      const index = enclosingIndex();
      return index === undefined ? null : symbols[index]!;
    },
    scope({ name, anonymous = false }) {
      scopes.push({
        depth: types.length,
        within: enclosingIndex(),
        name: name && cut(oneLine(name), MAX_NAME_LENGTH),
        anonymous,
      });
    },
    anonymous: () =>
      scopesOf(enclosingIndex()).some((scope) => scope.anonymous),
    symbol(input) {
      symbolTotal += 1;
      const name = cut(oneLine(input.name), MAX_NAME_LENGTH);
      if (!name) return void (symbolTotal -= 1);
      if (symbols.length >= MAX_SYMBOLS_PER_FILE || textLeft <= 0)
        return undefined;
      let parent = enclosingIndex();
      // A symbol can start before the current node (`const f = …`), never outside its parent.
      while (
        parent !== undefined &&
        (symbols[parent]!.startByte > input.range.startIndex ||
          symbols[parent]!.endByte < input.range.endIndex)
      )
        parent = symbols[parent]!.parent ?? undefined;
      const owner =
        input.owner ??
        [
          parent === undefined ? "" : symbols[parent]!.qualifiedName,
          ...scopesOf(parent).map((scope) => scope.name),
        ]
          .filter(Boolean)
          .join(".");
      const signature = cut(
        oneLine(
          text.slice(
            input.signatureStart ?? input.range.startIndex,
            Math.min(
              input.signatureEnd ?? input.range.endIndex,
              (input.signatureStart ?? input.range.startIndex) +
                4 * MAX_SIGNATURE_LENGTH,
            ),
          ),
        ),
        MAX_SIGNATURE_LENGTH,
      );
      const symbol: ParsedSymbol = {
        kind: input.kind,
        name,
        qualifiedName: cut(
          owner ? `${owner}.${name}` : name,
          MAX_QUALIFIED_NAME_LENGTH,
        ),
        parent: parent ?? null,
        signature,
        exported: input.exported,
        // Completed at the end, when every error is known.
        uncertain: input.uncertain ?? false,
        startByte: input.range.startIndex,
        endByte: input.range.endIndex,
      };
      textLeft -= name.length + symbol.qualifiedName.length + signature.length;
      symbols.push(symbol);
      if (!input.leaf && open.length < MAX_SYMBOL_DEPTH)
        open.push(symbols.length - 1);
      return symbol;
    },
    moduleRef(input) {
      moduleRefTotal += 1;
      if (moduleRefs.length >= MAX_MODULE_REFS_PER_FILE || textLeft <= 0)
        return;
      const module =
        input.module === null
          ? null
          : cut(oneLine(input.module), MAX_MODULE_LENGTH);
      if (module === "") return void (moduleRefTotal -= 1);
      const names = [];
      for (const { name, alias } of input.names ?? []) {
        if (names.length === MAX_NAMES_PER_MODULE_REF) break;
        const first = cut(oneLine(name), MAX_NAME_LENGTH);
        const second = alias && cut(oneLine(alias), MAX_NAME_LENGTH);
        if (!first) continue;
        names.push(
          second && second !== first
            ? { name: first, alias: second }
            : { name: first },
        );
        textLeft -= NAME_OVERHEAD + first.length + (second?.length ?? 0);
      }
      textLeft -= module?.length ?? 0;
      moduleRefs.push({
        kind: input.kind,
        module,
        names,
        isDefault: input.isDefault ?? false,
        isNamespace: input.isNamespace ?? false,
        typeOnly: input.typeOnly ?? false,
        startByte: input.range.startIndex,
        endByte: input.range.endIndex,
      });
    },
  };

  const damaged = tree.rootNode.hasError;
  const read = rules.outline?.read(text, deadline);
  const hasErrors = damaged || (read !== undefined && read.errors.length > 0);
  const outline = hasErrors ? rules.outline : undefined;
  const outlined = outline ? read!.symbols : [];
  let nextOutlined = 0;
  /** Records the outlined declarations that start up to here, in source order. */
  const recordOutlined = (until: number) => {
    for (; nextOutlined < outlined.length; nextOutlined += 1) {
      const input = outlined[nextOutlined]!;
      if (input.range.startIndex > until) return;
      position = input.range.startIndex;
      walk.symbol(input);
    }
  };
  const comments: Span[] = [];
  /** Where the parser skipped or invented something; the outermost places only. */
  const errors: Span[] = [];

  const cursor = tree.walk();
  try {
    let previousComment = -2;
    for (let visited = 1; ; visited += 1) {
      if (visited % NODES_PER_CHECK === 0 && performance.now() > deadline)
        throw new DeadlineError();
      const type = cursor.nodeType;
      types.push(type);
      marks[types.length - 1] = undefined;
      if (types.length > 1 && cursor.nodeIsNamed) {
        const { row } = cursor.startPosition;
        // The first node seen on a line is the outermost one that starts there.
        if (lineDepths[row] === Infinity) {
          const comment = rules.comments.has(type);
          // A comment stays with what follows it: no good place to cut in between.
          if (row !== previousComment + 1) lineDepths[row] = types.length;
          else lineDepths[row] = types.length + 1_000;
          if (comment) previousComment = cursor.endPosition.row;
        }
      }
      if (
        damaged &&
        (type === "ERROR" || cursor.nodeIsMissing) &&
        cursor.endIndex > (errors.at(-1)?.end ?? -1)
      )
        errors.push({ start: cursor.startIndex, end: cursor.endIndex });
      if (rules.comments.has(type) && cursor.nodeIsNamed)
        comments.push({ start: cursor.startIndex, end: cursor.endIndex });
      const visit = outline?.replaces.has(type) ? undefined : rules.visit[type];
      if (visit) {
        const node = cursor.currentNode;
        recordOutlined(node.startIndex);
        position = node.startIndex;
        visit(node, walk);
      }
      if (cursor.gotoFirstChild()) continue;
      leave();
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) {
          recordOutlined(Infinity);
          rules.finish?.(walk);
          trimComments(text, comments, [...symbols, ...moduleRefs]);
          markUncertain(merged(errors, read?.errors ?? []), symbols);
          return {
            hasErrors,
            symbols,
            symbolTotal,
            moduleRefs,
            moduleRefTotal,
            lineDepths,
          };
        }
        leave();
      }
    }
  } finally {
    cursor.delete();
  }
}
