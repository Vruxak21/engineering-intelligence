import type { Node } from "web-tree-sitter";
import type { ModuleRefName } from "../analysis.ts";
import type { LanguageRules, Walk } from "../walk.ts";
import { pythonOutline } from "./python-outline.ts";

/** Python has no export notion the language defines, so `exported` is always unknown. */

function functionDefinition(node: Node, walk: Walk) {
  const name = node.childForFieldName("name")?.text;
  if (!name) return;
  const inClass = walk.enclosing()?.kind === "class";
  walk.symbol({
    kind: inClass
      ? name === "__init__"
        ? "constructor"
        : "method"
      : "function",
    name,
    range: node,
    signatureEnd: node.childForFieldName("body")?.startIndex,
    exported: null,
  });
}

function classDefinition(node: Node, walk: Walk) {
  const name = node.childForFieldName("name")?.text;
  if (!name) return;
  walk.symbol({
    kind: "class",
    name,
    range: node,
    signatureEnd: node.childForFieldName("body")?.startIndex,
    exported: null,
  });
}

/** Whether only white space, and at least some, stands before this position on its line. */
function isIndented(text: string, position: number): boolean {
  let at = position;
  while (text[at - 1] === " " || text[at - 1] === "\t") at -= 1;
  return at < position && (at === 0 || text[at - 1] === "\n");
}

/** Module-level names in capitals: the language's convention for constants (PEP 8). */
function assignment(node: Node, walk: Walk) {
  // `A = B = 1` nests one assignment in the other.
  let level = 1;
  while (walk.ancestor(level) === "assignment") level += 1;
  if (
    walk.ancestor(level) !== "expression_statement" ||
    walk.ancestor(level + 1) !== "module" ||
    // After a syntax error the tree can lift statements out of their block.
    walk.enclosing() !== null ||
    isIndented(walk.text, node.startIndex)
  )
    return;
  const left = node.childForFieldName("left");
  if (left?.type !== "identifier" || !/^_*[A-Z][A-Z0-9_]*$/u.test(left.text))
    return;
  walk.symbol({
    kind: "constant",
    leaf: true,
    name: left.text,
    range: node,
    signatureEnd: node.childForFieldName("right")?.startIndex,
    exported: null,
  });
}

function typeAlias(node: Node, walk: Walk) {
  // `type Pair[T] = …`: the name ends where the parameters begin. The grammar also takes the
  // ordinary assignment `type(x).y = z` for an alias; there is no name then.
  const name = /^[\p{ID_Start}_][\p{ID_Continue}]*(?=\[|$)/u.exec(
    node.childForFieldName("left")?.text ?? "",
  )?.[0];
  if (!name) return;
  walk.symbol({
    kind: "type",
    name,
    range: node,
    signatureEnd: node.childForFieldName("right")?.startIndex,
    exported: null,
  });
}

function names(node: Node): ModuleRefName[] {
  const result: ModuleRefName[] = [];
  for (const item of node.childrenForFieldName("name")) {
    if (!item) continue;
    if (item.type !== "aliased_import") result.push({ name: item.text });
    else {
      const name = item.childForFieldName("name")?.text;
      if (name)
        result.push({ name, alias: item.childForFieldName("alias")?.text });
    }
  }
  return result;
}

function importStatement(node: Node, walk: Walk) {
  // `import a, b.c as d` names modules, not members.
  for (const { name, alias } of names(node))
    walk.moduleRef({
      kind: "import",
      module: name,
      names: alias ? [{ name: "*", alias }] : [],
      isNamespace: true,
      range: node,
    });
}

function importFrom(node: Node, walk: Walk) {
  walk.moduleRef({
    kind: "import",
    module: node.childForFieldName("module_name")?.text ?? "__future__",
    names: names(node),
    isNamespace: node.namedChildren.some(
      (child) => child?.type === "wildcard_import",
    ),
    range: node,
  });
}

export function pythonRules(): LanguageRules {
  return {
    comments: new Set(["comment"]),
    outline: {
      replaces: new Set(["function_definition", "class_definition"]),
      read: pythonOutline,
    },
    visit: {
      function_definition: functionDefinition,
      class_definition: classDefinition,
      assignment,
      type_alias_statement: typeAlias,
      import_statement: importStatement,
      import_from_statement: importFrom,
      future_import_statement: importFrom,
    },
  };
}
