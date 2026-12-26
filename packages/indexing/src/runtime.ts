import { Language, Parser } from "web-tree-sitter";
import { readGrammar, readRuntime, type Grammar } from "./grammars.ts";

const PAGE_BYTES = 64 * 1024;

export type ParserRuntime = {
  parser: Parser;
  memory: WebAssembly.Memory;
  language(grammar: Grammar): Language;
};

/**
 * Tree-sitter with its own memory. The maximum is enforced by the WebAssembly engine: a
 * parse that needs more aborts, whatever V8's heap limits say (they do not cover it).
 */
export async function createParserRuntime(
  wasmBytes: number,
): Promise<ParserRuntime> {
  const maximum = Math.floor(wasmBytes / PAGE_BYTES);
  if (!Number.isSafeInteger(maximum) || maximum < 512)
    throw new Error("The parser needs at least 32 MiB of memory");
  const memory = new WebAssembly.Memory({ initial: 512, maximum });
  await Parser.init({
    wasmMemory: memory,
    wasmBinary: readRuntime(),
  } as object);
  const languages = new Map<Grammar, Language>();
  return {
    parser: new Parser(),
    memory,
    language(grammar) {
      let language = languages.get(grammar);
      if (!language) {
        language = Language.loadSync(
          new WebAssembly.Module(new Uint8Array(readGrammar(grammar))),
        );
        languages.set(grammar, language);
      }
      return language;
    },
  };
}
