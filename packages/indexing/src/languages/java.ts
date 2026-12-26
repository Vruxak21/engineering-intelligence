import type { Node } from "web-tree-sitter";
import type { ParsedSymbol, SymbolKind } from "../analysis.ts";
import type { LanguageRules, Walk } from "../walk.ts";

/** "Exported" is Java's `public`, which members of an interface have without saying so. */
function isPublic(node: Node, walk: Walk): boolean {
  const modifiers = node.child(0);
  if (modifiers?.type === "modifiers")
    for (const modifier of modifiers.children) {
      if (modifier?.type === "public") return true;
      if (modifier?.type === "private") return false;
    }
  return walk.enclosing()?.kind === "interface";
}

/**
 * Where the declaration itself starts: after the annotations before it, which can be of any
 * length. One that follows a modifier (`public @Nullable String f()`) belongs to the type.
 */
function afterAnnotations(node: Node): number {
  const modifiers = node.child(0);
  if (modifiers?.type !== "modifiers") return node.startIndex;
  for (const child of modifiers.children)
    if (child && !/(?:annotation|comment)$/u.test(child.type))
      return child.startIndex;
  return node.child(1)?.startIndex ?? node.startIndex;
}

/** A field's or enum constant's name goes into the names of what its value declares. */
function fieldScope(node: Node, walk: Walk) {
  const parent = walk.ancestor(1);
  if (parent === "field_declaration" || parent === "constant_declaration")
    walk.scope({ name: node.childForFieldName("name")?.text });
}

function enumConstant(node: Node, walk: Walk) {
  if (node.childForFieldName("body"))
    walk.scope({
      name: node.childForFieldName("name")?.text,
      anonymous: true,
    });
}

/** `new Runnable() { … }`. */
function creation(node: Node, walk: Walk) {
  if (node.namedChildren.some((child) => child?.type === "class_body"))
    walk.scope({ anonymous: true });
}

const hiddenScope = (_node: Node, walk: Walk) =>
  walk.scope({ anonymous: true });

/** Inside a method or a nameless class, where nothing can be named from outside. */
type Local = Set<ParsedSymbol>;

function isLocal(walk: Walk, local: Local): boolean {
  const around = walk.enclosing();
  return (
    walk.anonymous() ||
    around?.kind === "method" ||
    around?.kind === "constructor" ||
    (around !== null && local.has(around))
  );
}

function declare(local: Local, kind: SymbolKind) {
  return (node: Node, walk: Walk) => {
    const name = node.childForFieldName("name")?.text;
    if (!name) return;
    const hidden = isLocal(walk, local);
    const symbol = walk.symbol({
      kind,
      name,
      range: node,
      signatureStart: afterAnnotations(node),
      signatureEnd: node.childForFieldName("body")?.startIndex,
      exported: !hidden && isPublic(node, walk),
    });
    if (symbol && hidden) local.add(symbol);
  };
}

function importDeclaration(node: Node, walk: Walk) {
  let module: string | undefined;
  let isNamespace = false;
  for (const child of node.namedChildren)
    if (child?.type === "asterisk") isNamespace = true;
    else if (
      child?.type === "identifier" ||
      child?.type === "scoped_identifier"
    )
      module = child.text;
  if (module)
    walk.moduleRef({ kind: "import", module, isNamespace, range: node });
}

export function javaRules(): LanguageRules {
  const local: Local = new Set();
  return {
    comments: new Set(["line_comment", "block_comment"]),
    visit: {
      class_declaration: declare(local, "class"),
      record_declaration: declare(local, "class"),
      interface_declaration: declare(local, "interface"),
      annotation_type_declaration: declare(local, "interface"),
      enum_declaration: declare(local, "enum"),
      method_declaration: declare(local, "method"),
      annotation_type_element_declaration: declare(local, "method"),
      constructor_declaration: declare(local, "constructor"),
      compact_constructor_declaration: declare(local, "constructor"),
      variable_declarator: fieldScope,
      enum_constant: enumConstant,
      object_creation_expression: creation,
      // Code that runs, with nothing inside that can be named from outside.
      lambda_expression: hiddenScope,
      static_initializer: hiddenScope,
      block: (node, walk) => {
        if (walk.ancestor(1) === "class_body") hiddenScope(node, walk);
      },
      import_declaration: importDeclaration,
    },
  };
}
