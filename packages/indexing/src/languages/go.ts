import type { Node } from "web-tree-sitter";
import type { ParsedSymbol } from "../analysis.ts";
import type { LanguageRules, Walk } from "../walk.ts";

/** In Go a name is exported when it starts with an upper-case letter. */
const isExported = (name: string) => /^\p{Lu}/u.test(name);

/** Declared inside a function, where nothing outside can name it, or in such a type. */
type Local = Set<ParsedSymbol>;

function isLocal(walk: Walk, local: Local): boolean {
  const around = walk.enclosing();
  return (
    walk.anonymous() ||
    around?.kind === "function" ||
    around?.kind === "method" ||
    (around !== null && local.has(around))
  );
}

function declareFunction(node: Node, walk: Walk) {
  const name = node.childForFieldName("name")?.text;
  if (!name) return;
  walk.symbol({
    kind: "function",
    name,
    range: node,
    signatureEnd: node.childForFieldName("body")?.startIndex,
    exported: isExported(name),
  });
}

/** `T` for the receivers `(t T)`, `(*T)`, `(t *T[K])`. */
function receiverType(node: Node): string | undefined {
  let type = node
    .childForFieldName("receiver")
    ?.namedChildren.find((child) => child?.type === "parameter_declaration")
    ?.childForFieldName("type");
  for (let step = 0; type && step < 8; step += 1) {
    if (type.type === "type_identifier") return type.text;
    type =
      type.type === "generic_type"
        ? type.childForFieldName("type")
        : type.namedChild(0);
  }
  return undefined;
}

function method(node: Node, walk: Walk) {
  const name = node.childForFieldName("name")?.text;
  if (!name) return;
  walk.symbol({
    kind: "method",
    name,
    range: node,
    signatureEnd: node.childForFieldName("body")?.startIndex,
    exported: isExported(name),
    owner: receiverType(node),
  });
}

function interfaceMethod(local: Local, node: Node, walk: Walk) {
  const name = node.childForFieldName("name")?.text;
  if (!name) return;
  const hidden = isLocal(walk, local);
  walk.symbol({
    kind: "method",
    name,
    range: node,
    exported: isExported(name) && !hidden,
  });
}

function typeSpec(local: Local, node: Node, walk: Walk) {
  const name = node.childForFieldName("name")?.text;
  if (!name) return;
  const type = node.childForFieldName("type");
  const hidden = isLocal(walk, local);
  const symbol = walk.symbol({
    kind:
      type?.type === "struct_type"
        ? "struct"
        : type?.type === "interface_type"
          ? "interface"
          : "type",
    name,
    range: node,
    // Fields and methods are the body; any other type is short, and says what the name is.
    signatureEnd:
      type?.type === "struct_type" || type?.type === "interface_type"
        ? type.namedChild(0)?.startIndex
        : undefined,
    exported: isExported(name) && !hidden,
  });
  if (symbol && hidden) local.add(symbol);
}

function constSpec(node: Node, walk: Walk) {
  if (walk.ancestor(2) !== "source_file") return;
  const value = node.childForFieldName("value");
  for (const item of node.childrenForFieldName("name")) {
    // Separators share the field name; `_` declares nothing.
    if (item?.type !== "identifier" || item.text === "_") continue;
    walk.symbol({
      kind: "constant",
      leaf: true,
      name: item.text,
      range: node,
      signatureEnd: value?.startIndex,
      exported: isExported(item.text),
    });
  }
}

function importSpec(node: Node, walk: Walk) {
  const path = node.childForFieldName("path")?.text;
  if (!path) return;
  const alias = node.childForFieldName("name")?.text;
  walk.moduleRef({
    kind: "import",
    module: path.slice(1, -1),
    names: alias && alias !== "." ? [{ name: "*", alias }] : [],
    isNamespace: true,
    range: node,
  });
}

export function goRules(): LanguageRules {
  const local: Local = new Set();
  return {
    comments: new Set(["comment"]),
    visit: {
      function_declaration: declareFunction,
      method_declaration: method,
      method_elem: (node, walk) => interfaceMethod(local, node, walk),
      type_spec: (node, walk) => typeSpec(local, node, walk),
      type_alias: (node, walk) => typeSpec(local, node, walk),
      const_spec: constSpec,
      import_spec: importSpec,
      func_literal: (_node, walk) => walk.scope({ anonymous: true }),
    },
  };
}
