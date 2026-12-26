import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/**
 * The parser runtime and grammars IDX-001 may load (ADR 0010).
 *
 * Every file is pinned by the lockfile and, independently, by the SHA-256 below: the parser
 * process hashes the bytes it is about to compile and refuses anything else (plan S9). The
 * bundle's grammars were compared with the official grammar packages before adoption.
 */

export const GRAMMARS = {
  typescript:
    "778025db5a8be0e70f8ccc3671e486dfeddd048c25d9e8a70c26de2e1bf6f97d",
  tsx: "79e5da75ea62855a0cd67177685f0164eac87d5f630b3cbe1e0a099751ad30f8",
  javascript:
    "5fb488d0cabb4775a594bab85682de5ad6ce83c0d6ac997a9f82dd084d571240",
  python: "16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47",
  go: "9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7",
  java: "4fdeac4ca6ca089f06c6f7e562abcac1733cd465728cc7031ebb73c2019122c4",
} as const;

export type Grammar = keyof typeof GRAMMARS;

const RUNTIME_SHA256 =
  "b64cf74c14a04c90fd4fc8a343632fd25a29ef9d91ae0ada0fe3eaf80cdcd658";

export function isGrammar(value: unknown): value is Grammar {
  return typeof value === "string" && Object.hasOwn(GRAMMARS, value);
}

const require = createRequire(import.meta.url);

/** Real folders of the two packages, the only third-party files the parser process reads. */
export function parserPackageFolders() {
  return {
    runtime: realpathSync(dirname(require.resolve("web-tree-sitter"))),
    grammars: realpathSync(
      dirname(require.resolve("@vscode/tree-sitter-wasm")),
    ),
  };
}

function readVerified(path: string, sha256: string): Buffer {
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    throw new Error("A parser file does not match its recorded hash");
  return bytes;
}

export function readRuntime(): Buffer {
  return readVerified(
    join(parserPackageFolders().runtime, "web-tree-sitter.wasm"),
    RUNTIME_SHA256,
  );
}

export function readGrammar(grammar: Grammar): Buffer {
  return readVerified(
    join(parserPackageFolders().grammars, `tree-sitter-${grammar}.wasm`),
    GRAMMARS[grammar],
  );
}
