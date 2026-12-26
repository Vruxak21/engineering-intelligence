import type { Node } from "web-tree-sitter";
import type { ModuleRefName, ParsedSymbol, SymbolKind } from "../analysis.ts";
import type { LanguageRules, Walk } from "../walk.ts";

/** Rules for JavaScript, TypeScript and TSX, whose grammars share their node names. */

const MAX_MODIFIERS = 32;
const FUNCTION_VALUES = new Set([
  "arrow_function",
  "function_expression",
  "generator_function",
]);

/** A string literal's content, or a property name written as one. */
function unquoted(node: Node): string {
  const text = node.text;
  return node.type === "string" ? text.slice(1, -1) : text;
}

/** The value left on a declaration list for its declarators. */
type Declaration = {
  startIndex: number;
  endIndex: number;
  only: boolean;
  isConst: boolean;
  topLevel: boolean;
  exported: boolean | null;
};

/** The file's own top-level declarations, which `export { a }` can name. */
type TopLevel = Set<ParsedSymbol>;

/** Whether the current node is a statement of the file itself, `export` and `declare` aside. */
function isTopLevel(walk: Walk): boolean {
  let at = 1;
  if (walk.ancestor(at) === "ambient_declaration") at += 1;
  // A namespace without `export` is wrapped in an expression statement.
  if (
    walk.ancestor(at) === "export_statement" ||
    walk.ancestor(at) === "expression_statement"
  )
    at += 1;
  return walk.ancestor(at) === "program";
}

/** Whether a declaration `level` nodes below may be exported, and is. */
function exportedAt(walk: Walk, level = 1): boolean | null {
  let at = level;
  if (walk.ancestor(at) === "ambient_declaration") at += 1;
  if (walk.ancestor(at) === "export_statement") return true;
  const parent = walk.enclosing();
  // Members of classes and local functions are not exported on their own.
  return parent === null || parent.kind === "module" ? false : null;
}

function declare(topLevel: TopLevel, kind: SymbolKind) {
  return (node: Node, walk: Walk) => {
    const name = node.childForFieldName("name");
    if (!name) return;
    const body = node.childForFieldName(kind === "type" ? "value" : "body");
    const symbol = walk.symbol({
      kind,
      name: unquoted(name),
      range: node,
      signatureEnd: body?.startIndex,
      exported: exportedAt(walk),
    });
    if (symbol && isTopLevel(walk)) topLevel.add(symbol);
  };
}

/** `static`, `get` or `set` stand before the name, after decorators and other modifiers. */
function isSpecial(node: Node): boolean {
  for (let at = 0; at < MAX_MODIFIERS; at += 1)
    if (/^(?:static|get|set)$/u.test(node.child(at)?.type ?? "")) return true;
  return false;
}

/** `{ a: { m() {} } }`: `m` belongs to `a`. */
function pair(node: Node, walk: Walk) {
  const key = node.childForFieldName("key");
  const value = node.childForFieldName("value")?.type;
  if (key && (value === "object" || value === "class"))
    walk.scope({ name: unquoted(key) });
}

function member(node: Node, walk: Walk) {
  const name =
    node.childForFieldName("name") ?? node.childForFieldName("property");
  if (!name) return;
  const text = unquoted(name);
  walk.symbol({
    kind:
      // By position: a class expression has no name, so no symbol of its own.
      text === "constructor" &&
      walk.ancestor(1) === "class_body" &&
      !isSpecial(node)
        ? "constructor"
        : "method",
    name: text,
    range: node,
    signatureEnd: node.childForFieldName("body")?.startIndex,
    exported: null,
  });
}

/**
 * `handler = () => {}` in a class is a method in all but name. Methods of an object or class
 * held by a field belong to the field, not to the class.
 */
function field(node: Node, walk: Walk) {
  const value = node.childForFieldName("value");
  const name =
    node.childForFieldName("name") ?? node.childForFieldName("property");
  if (!value || !name) return;
  if (!FUNCTION_VALUES.has(value.type))
    return walk.scope({ name: unquoted(name) });
  walk.symbol({
    kind: "method",
    name: unquoted(name),
    range: node,
    signatureEnd: value.childForFieldName("body")?.startIndex,
    exported: null,
  });
}

function declarations(node: Node, walk: Walk) {
  let declarators = 0;
  // Comments are children too.
  for (const child of node.namedChildren)
    if (child?.type === "variable_declarator") declarators += 1;
  walk.mark({
    startIndex: node.startIndex,
    endIndex: node.endIndex,
    only: declarators === 1,
    isConst: node.childForFieldName("kind")?.type === "const",
    topLevel: isTopLevel(walk),
    exported: exportedAt(walk),
  } satisfies Declaration);
}

function declarator(topLevel: TopLevel, node: Node, walk: Walk) {
  const list = walk.marked(1) as Declaration | undefined;
  const name = node.childForFieldName("name");
  if (!list || name?.type !== "identifier") return;
  const value = node.childForFieldName("value");
  const range = list.only ? list : node;
  const common = {
    name: name.text,
    range,
    signatureStart: range.startIndex,
    exported: list.exported,
  };
  let symbol: ParsedSymbol | undefined;
  if (value && FUNCTION_VALUES.has(value.type))
    symbol = walk.symbol({
      ...common,
      kind: "function",
      signatureEnd: value.childForFieldName("body")?.startIndex,
    });
  else if (value?.type === "class")
    symbol = walk.symbol({
      ...common,
      kind: "class",
      signatureEnd: value.childForFieldName("body")?.startIndex,
    });
  else if (list.isConst && list.topLevel)
    symbol = walk.symbol({
      ...common,
      kind: "constant",
      // Never the value: it can hold anything, and the name is what is looked up.
      signatureEnd:
        (value ?? node).startIndex > name.endIndex
          ? value!.startIndex
          : node.endIndex,
    });
  if (symbol && list.topLevel) topLevel.add(symbol);
}

function specifiers(list: Node, type: string): ModuleRefName[] {
  const names: ModuleRefName[] = [];
  for (const item of list.namedChildren) {
    if (item?.type !== type) continue;
    const name = item.childForFieldName("name");
    if (!name) continue;
    const alias = item.childForFieldName("alias");
    names.push({
      name: unquoted(name),
      ...(alias ? { alias: unquoted(alias) } : {}),
    });
  }
  return names;
}

const hasToken = (node: Node, token: string) => {
  // The keyword follows `import` or `export`, so only the first children matter.
  for (let index = 1; index < 3; index += 1)
    if (node.child(index)?.type === token) return true;
  return false;
};

function importStatement(node: Node, walk: Walk) {
  const names: ModuleRefName[] = [];
  let source = node.childForFieldName("source");
  let isDefault = false;
  let isNamespace = false;
  for (const child of node.namedChildren) {
    if (child?.type === "import_require_clause") {
      source = child.childForFieldName("source");
      const local = child.namedChild(0);
      if (local) names.push({ name: "*", alias: local.text });
      isNamespace = true;
    }
    if (child?.type !== "import_clause") continue;
    for (const part of child.namedChildren)
      if (part?.type === "identifier") {
        isDefault = true;
        names.push({ name: "default", alias: part.text });
      } else if (part?.type === "namespace_import") {
        isNamespace = true;
        names.push({ name: "*", alias: part.namedChild(0)?.text });
      } else if (part?.type === "named_imports")
        names.push(...specifiers(part, "import_specifier"));
  }
  if (!source) return;
  walk.moduleRef({
    kind: "import",
    module: unquoted(source),
    names,
    // `import { default as x }` is the same import.
    isDefault: isDefault || names.some(({ name }) => name === "default"),
    isNamespace,
    typeOnly: hasToken(node, "type"),
    range: node,
  });
}

/** Names a pattern or declaration introduces, such as `a` and `b` in `{ a, x: b }`. */
function boundNames(node: Node): string[] {
  if (node.type === "identifier") return [node.text];
  const names: string[] = [];
  for (const item of node.namedChildren) {
    if (names.length >= 100) break;
    if (!item) continue;
    if (
      item.type === "shorthand_property_identifier_pattern" ||
      item.type === "identifier"
    )
      names.push(item.text);
    else if (item.type === "pair_pattern") {
      const value = item.childForFieldName("value");
      if (value?.type === "identifier") names.push(value.text);
    }
  }
  return names;
}

/** `export { a as default }`, and `export { default } from "x"`. */
const isDefaultExport = ({ name, alias }: ModuleRefName) =>
  (alias ?? name) === "default";

/** Left on an `export default` statement for the class below it. */
const DEFAULT_EXPORT = Symbol("default export");

const defaultExport = (kind: SymbolKind) => (value: Node, walk: Walk) => {
  walk.symbol({
    kind,
    name: value.childForFieldName("name")?.text ?? "default",
    range: value,
    signatureEnd: value.childForFieldName("body")?.startIndex,
    exported: true,
  });
};

function exportStatement(node: Node, walk: Walk) {
  const source = node.childForFieldName("source");
  const names: ModuleRefName[] = [];
  let isNamespace = false;
  let hasClause = false;
  for (const child of node.namedChildren)
    if (child?.type === "export_clause") {
      hasClause = true;
      names.push(...specifiers(child, "export_specifier"));
    } else if (child?.type === "namespace_export") {
      hasClause = true;
      isNamespace = true;
      names.push({ name: "*", alias: child.namedChild(0)?.text });
    }
  if (source) {
    walk.moduleRef({
      kind: "reexport",
      module: unquoted(source),
      names,
      isDefault: names.some(isDefaultExport),
      isNamespace: isNamespace || !hasClause,
      typeOnly: hasToken(node, "type"),
      range: node,
    });
    return;
  }
  const isDefault = hasToken(node, "default") || hasToken(node, "=");
  const declaration = node.childForFieldName("declaration");
  const value = node.childForFieldName("value");
  if (isDefault) {
    names.push({ name: "default" });
    const named = declaration ?? value;
    // A class waits for its own turn: decorators with symbols of their own come before it.
    if (hasToken(node, "default")) walk.mark(DEFAULT_EXPORT);
    if (value && FUNCTION_VALUES.has(value.type))
      defaultExport("function")(value, walk);
    else if (named?.type === "identifier")
      names[0] = { name: named.text, alias: "default" };
  } else if (declaration) {
    const target =
      declaration.type === "ambient_declaration"
        ? (declaration.namedChild(0) ?? declaration)
        : declaration;
    const name = target.childForFieldName("name");
    if (name) names.push({ name: unquoted(name) });
    else
      for (const item of target.namedChildren) {
        const bound = item?.childForFieldName("name");
        if (item?.type === "variable_declarator" && bound)
          names.push(...boundNames(bound).map((text) => ({ name: text })));
      }
  }
  if (names.length === 0) return;
  walk.moduleRef({
    kind: "export",
    module: null,
    names,
    isDefault: isDefault || names.some(isDefaultExport),
    typeOnly: hasToken(node, "type"),
    range: node,
  });
}

/** `require("x")` and `import("x")` with a literal name. */
function call(node: Node, walk: Walk) {
  const callee = node.childForFieldName("function");
  if (
    !callee ||
    !(
      callee.type === "import" ||
      (callee.type === "identifier" &&
        callee.endIndex - callee.startIndex === 7 &&
        callee.text === "require")
    )
  )
    return;
  const argument = node.childForFieldName("arguments")?.namedChild(0);
  if (argument?.type !== "string") return;
  walk.moduleRef({
    kind: "import",
    module: unquoted(argument),
    isNamespace: true,
    range: node,
  });
}

/**
 * `export { a }` after the fact marks this file's own top-level `a`. A method of the same name
 * in an object literal, or a function in a block, is something else.
 */
function finish(topLevel: TopLevel, exports: ReadonlySet<string>) {
  if (exports.size === 0) return;
  for (const symbol of topLevel)
    if (exports.has(symbol.name)) symbol.exported = true;
}

export function ecmascriptRules(): LanguageRules {
  const exported = new Set<string>();
  const topLevel: TopLevel = new Set();
  return {
    comments: new Set(["comment"]),
    visit: {
      function_declaration: declare(topLevel, "function"),
      generator_function_declaration: declare(topLevel, "function"),
      function_signature: declare(topLevel, "function"),
      class_declaration: declare(topLevel, "class"),
      abstract_class_declaration: declare(topLevel, "class"),
      interface_declaration: declare(topLevel, "interface"),
      type_alias_declaration: declare(topLevel, "type"),
      enum_declaration: declare(topLevel, "enum"),
      internal_module: declare(topLevel, "module"),
      module: declare(topLevel, "module"),
      method_definition: member,
      method_signature: member,
      abstract_method_signature: member,
      public_field_definition: field,
      field_definition: field,
      pair,
      lexical_declaration: declarations,
      variable_declaration: declarations,
      variable_declarator: (node, walk) => declarator(topLevel, node, walk),
      import_statement: importStatement,
      export_statement: (node, walk) => {
        if (!node.childForFieldName("source") && walk.ancestor(1) === "program")
          for (const child of node.namedChildren)
            if (child?.type === "export_clause")
              for (const { name } of specifiers(child, "export_specifier"))
                exported.add(name);
            else if (child?.type === "identifier") exported.add(child.text);
        exportStatement(node, walk);
      },
      class: (node, walk) => {
        if (node.isNamed && walk.marked(1) === DEFAULT_EXPORT)
          defaultExport("class")(node, walk);
      },
      call_expression: call,
    },
    finish: () => finish(topLevel, exported),
  };
}
