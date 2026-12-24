import { createHash } from "node:crypto";
import type { ExclusionMatcher } from "./exclusion-patterns.ts";

/**
 * File discovery over `git ls-tree -r -z --full-tree -l <commit>` output.
 *
 * Paths are kept as raw bytes end to end. Git tree paths are arbitrary byte strings, so a
 * path that is not valid UTF-8 is stored losslessly (bytes plus a SHA-256 key) with an
 * escaped display form, instead of being decoded with replacement characters, which could
 * make two different paths collide.
 */

export const RULES_VERSION = 1;
export const MAX_SNIFF_BYTES = 8 * 1024;
export const MAX_DISPLAY_PATH_LENGTH = 1024;
/** Paths longer than this are recorded but classified as invalid. */
export const MAX_SAFE_PATH_BYTES = 4096;
/** Hard cap on a stored path, protecting the database from pathological trees. */
export const MAX_STORED_PATH_BYTES = 32768;
/** ING-003: deepest archive or folder path that can be included. */
export const MAX_SOURCE_DEPTH = 64;

export type TreeEntryMode = "100644" | "100755" | "120000" | "160000";
export type TreeObjectType = "blob" | "commit";

export type TreeEntry = {
  ordinal: number;
  mode: TreeEntryMode;
  objectType: TreeObjectType;
  objectSha: string;
  /** Blob size in bytes; null for gitlinks, which have no blob in this repository. */
  sizeBytes: number | null;
  pathBytes: Buffer;
};

export const EXCLUSION_REASONS = [
  "invalid_path",
  "submodule",
  "symlink",
  "sensitive",
  "vendored_or_generated",
  "lockfile_or_minified",
  "binary_extension",
  "too_large",
  "lfs_pointer",
  "binary_content",
  // ING-003: reasons used by archive and local-folder imports (and user patterns).
  "user_excluded",
  "vcs_metadata",
  "special_file",
  "encrypted",
  "unsupported_compression",
  "unreadable",
  "outside_root",
] as const;

export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

export type DiscoveredFile = TreeEntry & {
  pathSha256: Buffer;
  displayPath: string;
  pathUtf8: boolean;
  included: boolean;
  exclusionReason: ExclusionReason | null;
  language: string | null;
};

export class TreeParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TreeParseError";
  }
}

const HEADER_PATTERN =
  /^(100644|100755|120000|160000) (blob|commit) ([0-9a-f]{40}) +(\d+|-)$/;

/**
 * Incremental parser for NUL-terminated `ls-tree -r -z -l` output (ING-001 review A-4).
 * Chunks are parsed as they arrive, so the raw output is never buffered whole. Limits are
 * cumulative: the number of entries and the total bytes of all paths. Unsupported modes
 * (for example 040000, which never appears with -r) and malformed records are rejected
 * rather than skipped, so the snapshot is either complete or not produced at all.
 */
export class TreeParser {
  readonly entries: TreeEntry[] = [];
  private pending: Buffer = Buffer.alloc(0);
  private pathBytesTotal = 0;

  private readonly limits: { maxEntries: number; maxPathBytes: number };
  private readonly onEntry: ((count: number) => void) | undefined;

  constructor(
    limits: { maxEntries: number; maxPathBytes: number },
    onEntry?: (count: number) => void,
  ) {
    this.limits = limits;
    this.onEntry = onEntry;
  }

  /** Total bytes of all parsed paths so far. */
  get pathBytes() {
    return this.pathBytesTotal;
  }

  push(chunk: Buffer) {
    let buffer = this.pending.length
      ? Buffer.concat([this.pending, chunk])
      : chunk;
    let start = 0;
    for (;;) {
      const end = buffer.indexOf(0, start);
      if (end === -1) break;
      this.record(buffer.subarray(start, end));
      start = end + 1;
    }
    buffer = buffer.subarray(start);
    // A single record is at most a short header plus the longest storable path.
    if (buffer.length > MAX_STORED_PATH_BYTES + 128)
      throw new TreeParseError("Tree path exceeds the storable length");
    this.pending = Buffer.from(buffer);
  }

  /** Completes parsing; trailing bytes without a NUL terminator are rejected. */
  finish(): TreeEntry[] {
    if (this.pending.length > 0)
      throw new TreeParseError("Unterminated tree record");
    return this.entries;
  }

  private record(record: Buffer) {
    const tab = record.indexOf(0x09);
    if (tab <= 0) throw new TreeParseError("Malformed tree record");
    const header = record.subarray(0, tab).toString("latin1");
    const match = HEADER_PATTERN.exec(header);
    if (!match) throw new TreeParseError("Unsupported tree record");
    const mode = match[1] as TreeEntryMode;
    const objectType = match[2] as TreeObjectType;
    const isGitlink = mode === "160000";
    if (isGitlink !== (objectType === "commit"))
      throw new TreeParseError("Inconsistent tree record type");
    if (isGitlink !== (match[4] === "-"))
      throw new TreeParseError("Inconsistent tree record size");
    const pathLength = record.length - tab - 1;
    if (pathLength === 0) throw new TreeParseError("Empty tree path");
    if (pathLength > MAX_STORED_PATH_BYTES)
      throw new TreeParseError("Tree path exceeds the storable length");
    if (this.entries.length >= this.limits.maxEntries)
      throw new TooManyEntriesError();
    this.pathBytesTotal += pathLength;
    if (this.pathBytesTotal > this.limits.maxPathBytes)
      throw new TooManyEntriesError();
    this.entries.push({
      ordinal: this.entries.length,
      mode,
      objectType,
      objectSha: match[3]!,
      sizeBytes: isGitlink ? null : Number(match[4]),
      // A copy, so the entry never pins the larger chunk buffer in memory.
      pathBytes: Buffer.from(record.subarray(tab + 1)),
    });
    this.onEntry?.(this.entries.length);
  }
}

/** Parses complete ls-tree output (tests and small inputs). */
export function parseLsTree(
  output: Buffer,
  maxEntries: number,
  onEntry?: (count: number) => void,
  maxPathBytes = Number.MAX_SAFE_INTEGER,
): TreeEntry[] {
  const parser = new TreeParser({ maxEntries, maxPathBytes }, onEntry);
  parser.push(output);
  return parser.finish();
}

export class TooManyEntriesError extends Error {
  constructor() {
    super("Tree entry limit exceeded");
    this.name = "TooManyEntriesError";
  }
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
/** Keeps a leading U+FEFF, which the default decoder drops: two names would then look alike. */
const exactUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A path exactly as named, for storage and comparison; null when it is not valid UTF-8. */
export function exactPathText(pathBytes: Buffer): string | null {
  try {
    return exactUtf8.decode(pathBytes);
  } catch {
    return null;
  }
}

/**
 * The name that classification rules read: the decoded path, never its display form
 * (review ZIP-2: display escaping adds backslashes, which made ordinary names with emoji
 * modifiers or joiners look unsafe). As before ING-003 a leading U+FEFF is ignored, so it
 * cannot hide a sensitive name. Null when the path is not valid UTF-8.
 */
function ruleText(pathBytes: Buffer): string | null {
  try {
    return strictUtf8.decode(pathBytes);
  } catch {
    return null;
  }
}

/**
 * Cuts text to at most `maxLength` UTF-16 units without splitting a surrogate pair (review
 * ZIP-3): PostgreSQL refuses a lone surrogate in JSON, and it is stored as U+FFFD in text.
 */
export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const last = text.charCodeAt(maxLength - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splitsPair ? maxLength - 1 : maxLength);
}

/**
 * Decodes a path for display. Invalid UTF-8 bytes are escaped as \xNN and a literal
 * backslash is doubled, so the display form never contains replacement characters and
 * distinct byte strings map to distinct display strings.
 */
export function decodeTreePath(
  pathBytes: Buffer,
  /** Stop escaping once the text is longer than this (display only needs a prefix). */
  maxLength = Number.POSITIVE_INFINITY,
): {
  utf8: boolean;
  text: string;
} {
  let decoded: string | undefined;
  try {
    decoded = exactUtf8.decode(pathBytes);
  } catch {
    decoded = undefined;
  }
  if (decoded !== undefined)
    // Backslashes are doubled in every display path so that a valid path containing the
    // literal text "\xff" can never display the same as a path with a raw 0xff byte.
    return { utf8: true, text: escapeDisplayCharacters(decoded) };
  // Parts are joined once: appending per byte builds one string node per byte, which
  // multiplied path memory 30-50 times (follow-up review of A-4).
  const parts: string[] = [];
  let length = 0;
  let index = 0;
  while (index < pathBytes.length && length <= maxLength) {
    const size = utf8SequenceLength(pathBytes, index);
    let part: string;
    if (size === 0) {
      part = `\\x${pathBytes[index]!.toString(16).padStart(2, "0")}`;
      index += 1;
    } else {
      const chunk = exactUtf8.decode(pathBytes.subarray(index, index + size));
      part = escapeDisplayCharacters(chunk);
      index += size;
    }
    parts.push(part);
    length += part.length;
  }
  return { utf8: false, text: parts.join("") };
}

/**
 * ING-003 (D01): characters that are valid UTF-8 but can make a name display as something
 * else: C0/C1 controls, DEL, bidirectional controls (for example U+202E RIGHT-TO-LEFT
 * OVERRIDE), zero-width and other invisible format characters. They are shown as
 * `\u{XXXX}`. Backslashes are doubled first, so an escape can never be confused with a
 * name that literally contains the text of one.
 */
const DISPLAY_UNSAFE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]/gu;

export function escapeDisplayCharacters(text: string): string {
  return text
    .replaceAll("\\", "\\\\")
    .replace(
      DISPLAY_UNSAFE,
      (character) =>
        `\\u{${character.codePointAt(0)!.toString(16).padStart(4, "0")}}`,
    );
}

function utf8SequenceLength(bytes: Buffer, index: number) {
  const first = bytes[index]!;
  let length = 0;
  if (first < 0x80) return 1;
  if (first >= 0xc2 && first <= 0xdf) length = 2;
  else if (first >= 0xe0 && first <= 0xef) length = 3;
  else if (first >= 0xf0 && first <= 0xf4) length = 4;
  else return 0;
  if (index + length > bytes.length) return 0;
  try {
    strictUtf8.decode(bytes.subarray(index, index + length));
    return length;
  } catch {
    return 0;
  }
}

function truncateDisplay(text: string) {
  return text.length > MAX_DISPLAY_PATH_LENGTH
    ? `${truncateText(text, MAX_DISPLAY_PATH_LENGTH - 1)}…`
    : text;
}

const SENSITIVE_EXACT = new Set([
  ".npmrc",
  ".pypirc",
  ".netrc",
  "_netrc",
  ".git-credentials",
  ".htpasswd",
]);
const SENSITIVE_ENV_ALLOWED = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist",
]);
const SENSITIVE_EXTENSIONS = [
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".keystore",
  ".jks",
  ".kdbx",
];
const VENDORED_DIRECTORIES = new Set([
  "node_modules",
  "vendor",
  "bower_components",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".gradle",
  ".terraform",
  "pods",
]);
const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "cargo.lock",
  "poetry.lock",
  "pipfile.lock",
  "composer.lock",
  "gemfile.lock",
  "go.sum",
]);
const MINIFIED_SUFFIXES = [".min.js", ".min.css", ".map"];
const BINARY_EXTENSIONS = new Set(
  [
    // Images
    "png jpg jpeg gif bmp ico icns webp tif tiff psd heic avif",
    // Audio and video
    "mp3 wav flac ogg m4a aac mp4 m4v mov avi mkv webm wmv",
    // Archives and packages
    "zip gz tgz bz2 xz 7z rar tar zst lz4 jar war ear apk ipa dmg iso deb rpm whl nupkg gem",
    // Fonts
    "ttf otf woff woff2 eot",
    // Documents
    "pdf doc docx xls xlsx ppt pptx odt ods odp",
    // Executables, libraries and bytecode
    "exe dll so dylib a lib o obj bin class pyc pyo wasm node",
    // Databases and data blobs
    "db sqlite sqlite3 mdb parquet pkl npy npz h5 onnx pt ckpt safetensors",
  ]
    .join(" ")
    .split(" "),
);

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  rb: "ruby",
  php: "php",
  cs: "csharp",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  scala: "scala",
  sql: "sql",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  md: "markdown",
  mdx: "markdown",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  xml: "xml",
  html: "html",
  css: "css",
  scss: "css",
  vue: "vue",
  svelte: "svelte",
  prisma: "prisma",
  proto: "protobuf",
  graphql: "graphql",
  dockerfile: "docker",
};

function extensionOf(name: string) {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1);
}

export function languageForPath(path: string): string | null {
  const name = (path.split("/").pop() ?? "").toLowerCase();
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "docker";
  if (name === "makefile") return "make";
  return LANGUAGE_BY_EXTENSION[extensionOf(name)] ?? null;
}

function isUnsafePath(path: string, pathBytes: Buffer, gitIsUnsafe = true) {
  if (pathBytes.length > MAX_SAFE_PATH_BYTES) return true;

  // Raw bytes, not the display text: display escaping (D01) removes control characters
  // from the text, and classification must not depend on how a name is displayed.
  if (pathBytes.some((byte) => byte < 0x20 || byte === 0x7f)) return true;
  if (path.startsWith("/") || path.includes("\\")) return true;
  return path
    .split("/")
    .some(
      (component) =>
        component === "" ||
        component === "." ||
        component === ".." ||
        (gitIsUnsafe && component.toLowerCase() === ".git"),
    );
}

/**
 * ING-003: code points HFS+ ignores in names, which Git's own `.git` check strips too
 * (fsck `hasDotgit`): a name such as ".g\u200cit" is ".git" on macOS.
 */
const HFS_IGNORABLE = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/gu;

/**
 * True for a component Git would treat as its own directory on some filesystem: ".git"
 * in any letter case, with HFS-ignorable code points, NTFS trailing dots or spaces, an
 * NTFS stream suffix (".git::$INDEX_ALLOCATION") or the 8.3 short name "git~1". Such a
 * name never enters a source snapshot's tree.
 */
export function isGitMetadataComponent(component: string) {
  const folded = component
    .replace(HFS_IGNORABLE, "")
    .toLowerCase()
    .replace(/:.*$/u, "")
    .replace(/[ .]+$/u, "");
  return (
    folded === ".git" ||
    folded === "git~1" ||
    component.toLowerCase() === ".git"
  );
}

function isGitMetadataPath(path: string) {
  return path.split("/").some(isGitMetadataComponent);
}

function isSensitive(name: string) {
  if (SENSITIVE_EXACT.has(name)) return true;
  if (name === ".env") return true;
  if (name.startsWith(".env.") && !SENSITIVE_ENV_ALLOWED.has(name)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/.test(name)) return true;
  if (/^credentials.*\.json$/.test(name)) return true;
  if (/^secrets?\.[a-z0-9]+$/.test(name)) return true;
  return SENSITIVE_EXTENSIONS.some((extension) => name.endsWith(extension));
}

/**
 * Applies rules 1–8, which depend only on metadata. Returns null when the entry needs a
 * content sniff (rules 9–10) before it can be included.
 */
export function classifyByMetadata(
  entry: TreeEntry,
  maxFileBytes: number,
  /** ING-003: add-only user patterns; a match excludes an otherwise included entry. */
  matcher?: ExclusionMatcher,
): {
  /** The display text only (at most {@link MAX_DISPLAY_PATH_LENGTH} characters). */
  decoded: { utf8: boolean; text: string };
  reason: ExclusionReason | null;
  needsSniff: boolean;
  /** The language of the full path, used if the file ends up included. */
  language: string | null;
} {
  // A non-UTF-8 path is excluded whatever it contains, so only its display prefix is
  // decoded. The result keeps no full-length string: discovery holds one of these per
  // entry until the whole tree is classified (follow-up review of A-4).
  const decoded = decodeTreePath(entry.pathBytes, MAX_DISPLAY_PATH_LENGTH);
  const raw = ruleText(entry.pathBytes);
  let reason = metadataReason(entry, raw, maxFileBytes);
  if (reason === null && raw !== null && matcher?.matches(raw))
    reason = "user_excluded";
  return {
    decoded: { utf8: decoded.utf8, text: compactDisplay(decoded.text) },
    reason,
    needsSniff: reason === null,
    language: raw === null ? null : languageForPath(raw),
  };
}

/**
 * The display form as an independent string. A plain `slice` of a long string would keep
 * the whole original alive in V8, so a truncated display is copied.
 */
function compactDisplay(text: string) {
  if (text.length <= MAX_DISPLAY_PATH_LENGTH) return text;
  return JSON.parse(JSON.stringify(truncateDisplay(text))) as string;
}

function metadataReason(
  entry: TreeEntry,
  /** The real name (see {@link ruleText}), never the display text. */
  raw: string | null,
  maxFileBytes: number,
): ExclusionReason | null {
  if (raw === null || isUnsafePath(raw, entry.pathBytes)) return "invalid_path";
  if (entry.mode === "160000") return "submodule";
  if (entry.mode === "120000") return "symlink";
  const components = raw.split("/");
  const name = components[components.length - 1]!.toLowerCase();
  if (isSensitive(name)) return "sensitive";
  if (
    components
      .slice(0, -1)
      .some((component) => VENDORED_DIRECTORIES.has(component.toLowerCase()))
  )
    return "vendored_or_generated";
  if (
    LOCKFILES.has(name) ||
    MINIFIED_SUFFIXES.some((suffix) => name.endsWith(suffix))
  )
    return "lockfile_or_minified";
  if (BINARY_EXTENSIONS.has(extensionOf(name))) return "binary_extension";
  if ((entry.sizeBytes ?? 0) > maxFileBytes) return "too_large";
  return null;
}

/** ING-003: what an archive entry or a walked folder entry is. */
export type SourceEntryKind = "file" | "symlink" | "special";

export type SourceEntry = {
  pathBytes: Buffer;
  kind: SourceEntryKind;
  /** Bytes of a regular file; null for symlinks and special files. */
  sizeBytes: number | null;
  /**
   * A reason the source layer already established (an encrypted or unsupported archive
   * entry, an unreadable file, a mount point outside the root).
   */
  sourceReason?: ExclusionReason | null;
};

/**
 * ING-003: metadata rules for archive and folder entries. Protected reasons come first and
 * user patterns can only add exclusions: nothing re-includes an invalid, VCS, link, special,
 * unreadable or sensitive entry. Unlike Git imports, a `.git` component means VCS metadata
 * (never interpreted), not an invalid path.
 */
export function classifySourceEntry(
  entry: SourceEntry,
  maxFileBytes: number,
  matcher?: ExclusionMatcher,
): {
  decoded: { utf8: boolean; text: string };
  reason: ExclusionReason | null;
  language: string | null;
} {
  const decoded = decodeTreePath(entry.pathBytes, MAX_DISPLAY_PATH_LENGTH);
  const display = { utf8: decoded.utf8, text: compactDisplay(decoded.text) };
  const raw = ruleText(entry.pathBytes);
  const result = (reason: ExclusionReason | null) => ({
    decoded: display,
    reason,
    language: reason === null && raw !== null ? languageForPath(raw) : null,
  });
  if (
    raw === null ||
    isUnsafePath(raw, entry.pathBytes, false) ||
    raw.split("/").length > MAX_SOURCE_DEPTH
  )
    return result("invalid_path");
  if (isGitMetadataPath(raw)) return result("vcs_metadata");
  if (entry.kind === "symlink") return result("symlink");
  if (entry.kind === "special") return result("special_file");
  if (entry.sourceReason) return result(entry.sourceReason);
  const components = raw.split("/");
  const name = components[components.length - 1]!.toLowerCase();
  if (isSensitive(name)) return result("sensitive");
  if (matcher && matcher.matches(raw)) return result("user_excluded");
  if (
    components
      .slice(0, -1)
      .some((component) => VENDORED_DIRECTORIES.has(component.toLowerCase()))
  )
    return result("vendored_or_generated");
  if (
    LOCKFILES.has(name) ||
    MINIFIED_SUFFIXES.some((suffix) => name.endsWith(suffix))
  )
    return result("lockfile_or_minified");
  if (BINARY_EXTENSIONS.has(extensionOf(name)))
    return result("binary_extension");
  if ((entry.sizeBytes ?? 0) > maxFileBytes) return result("too_large");
  return result(null);
}

/** ING-003: true for directory names a folder walk prunes without listing (rule 5). */
export function isVendoredDirectoryName(name: string) {
  return VENDORED_DIRECTORIES.has(name.toLowerCase());
}

const LFS_POINTER_PREFIX = Buffer.from(
  "version https://git-lfs.github.com/spec/v1",
);

/** Rules 9–10, applied to at most the first {@link MAX_SNIFF_BYTES} of a blob. */
export function classifyByContent(prefix: Buffer): ExclusionReason | null {
  if (
    prefix.length >= LFS_POINTER_PREFIX.length &&
    prefix.subarray(0, LFS_POINTER_PREFIX.length).equals(LFS_POINTER_PREFIX)
  )
    return "lfs_pointer";
  if (prefix.subarray(0, MAX_SNIFF_BYTES).includes(0)) return "binary_content";
  return null;
}

export function finalizeFile(
  entry: TreeEntry,
  decoded: { utf8: boolean; text: string },
  reason: ExclusionReason | null,
  /** Precomputed by classifyByMetadata, whose display text may be truncated. */
  language: string | null = languageForPath(decoded.text),
): DiscoveredFile {
  return {
    ...entry,
    pathSha256: createHash("sha256").update(entry.pathBytes).digest(),
    displayPath: truncateDisplay(decoded.text),
    pathUtf8: decoded.utf8,
    included: reason === null,
    exclusionReason: reason,
    language: reason === null ? language : null,
  };
}
