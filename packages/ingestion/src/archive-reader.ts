import { closeSync, constants, fstatSync, openSync } from "node:fs";
import type { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import * as yauzl from "yauzl";
import {
  exactPathText,
  MAX_SAFE_PATH_BYTES,
  MAX_SOURCE_DEPTH,
  MAX_STORED_PATH_BYTES,
  truncateText,
} from "./discovery.ts";
import { ImportError } from "./errors.ts";

/**
 * ING-003: a strict reading layer over yauzl (owner decision Q1). yauzl parses the central
 * directory, ZIP64 and Deflate and enforces declared uncompressed sizes. This layer adds what
 * it deliberately leaves to callers:
 *
 * - local headers are cross-checked against the central directory (name, method, flags,
 *   CRC and sizes), so the two views of an entry can never disagree;
 * - every entry's bytes must be accounted for: no prepended data, no overlapping entries
 *   (the "non-recursive" ZIP bomb), no unexplained gaps;
 * - paths are read as raw bytes and rejected when ambiguous (absolute, `..`, `.`, empty
 *   segments, backslashes, drive letters, NUL, duplicates, Unicode-normalisation
 *   and letter-case collisions, a file and a directory with the same name, a Unicode-path
 *   extra field that disagrees with the name);
 * - names over the length or depth limit are kept as entries (classification excludes them
 *   as invalid paths) but never compared or split further, so the work per archive is
 *   bounded by its total name bytes (review ZIP-1);
 * - size and ratio limits are applied to the declared sizes before anything is inflated,
 *   and inflated bytes are counted and CRC-checked while they stream.
 *
 * Nothing is ever extracted to the filesystem: callers read an entry as a stream.
 */

export type ArchiveLimits = {
  maxEntries: number;
  /** Cumulative bytes of all entry names. */
  maxPathBytes: number;
  /** Longer or deeper names are never stored, so they take no part in collision checks. */
  maxEntryPathBytes: number;
  maxDepth: number;
  maxCentralDirectoryBytes: number;
  /** Sum of the declared uncompressed sizes of all file entries. */
  maxExpandedBytes: number;
  /** Per-entry and whole-archive inflated ÷ compressed ratio above `ratioFloorBytes`. */
  maxRatio: number;
  ratioFloorBytes: number;
};

export const DEFAULT_ARCHIVE_LIMITS: Omit<
  ArchiveLimits,
  "maxEntries" | "maxPathBytes" | "maxExpandedBytes"
> = {
  maxEntryPathBytes: MAX_SAFE_PATH_BYTES,
  maxDepth: MAX_SOURCE_DEPTH,
  maxCentralDirectoryBytes: 128 * 1024 * 1024,
  maxRatio: 200,
  ratioFloorBytes: 1024 * 1024,
};

export type ArchiveEntryKind = "file" | "symlink" | "special";

export type ArchiveEntry = {
  /** Position in the central directory. */
  index: number;
  pathBytes: Buffer;
  kind: ArchiveEntryKind;
  executable: boolean;
  sizeBytes: number;
  compressedBytes: number;
  /** Set when the entry cannot be read: encrypted or an unsupported method. */
  sourceReason: "encrypted" | "unsupported_compression" | null;
  crc32: number;
};

export type ArchiveIndex = {
  /** File, symlink and special entries in central-directory order (no directories). */
  entries: ArchiveEntry[];
  entryCount: number;
  directoryCount: number;
  declaredBytes: number;
  archiveBytes: number;
  /** Names without the UTF-8 flag that were read as UTF-8 (common for macOS and Linux tools). */
  assumedUtf8Names: number;
  /** Streams one entry's inflated bytes, enforcing its declared size, a cap and its CRC. */
  read(
    entry: ArchiveEntry,
    options: { maxBytes: number; signal?: AbortSignal },
  ): AsyncGenerator<Buffer>;
  close(): void;
};

/** A rejection with a short, escaped example for the preview (never the raw name). */
export class ArchiveRejection extends ImportError {
  readonly detail: string;

  constructor(
    code:
      | "archive_invalid"
      | "archive_bomb"
      | "archive_ambiguous"
      | "too_many_files"
      | "too_large",
    detail: string,
  ) {
    super(code);
    this.name = "ArchiveRejection";
    this.detail = detail;
  }
}

const UNIX_HOSTS = new Set([3, 19]); // Unix, OS X
const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;
const FLAG_ENCRYPTED = 0x1;
const FLAG_DATA_DESCRIPTOR = 0x8;
const FLAG_UTF8 = 0x800;
const UNICODE_PATH_EXTRA = 0x7075;
const ZIP64_MARKER = 0xffffffff;
/** A data descriptor is at most 24 bytes (ZIP64 sizes with the optional signature). */
const MAX_DESCRIPTOR_GAP = 24;
const END_RECORDS_MAX = 65_535 + 22 + 20 + 56;

function isAscii(bytes: Buffer) {
  return bytes.every((byte) => byte < 0x80);
}

/** A bounded, quoted, ASCII-only form of a name for rejection details. */
function escapeForDetail(name: Buffer | string) {
  const text =
    typeof name === "string"
      ? name
      : (exactPathText(name) ?? name.toString("latin1"));
  return JSON.stringify(truncateText(text, 120)).replace(
    /[^\u0020-\u007e]/gu,
    (character) => {
      const hex = character.codePointAt(0)!.toString(16);
      return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
    },
  );
}

type NamedPath = {
  /** NFC, lower case, with a trailing "/" so that a folder is a prefix of its content. */
  key: string;
  /** The NFC path, without a trailing slash. */
  path: string;
  isFile: boolean;
};

/**
 * Refuses names that would land on one path when the snapshot is checked out on a
 * case-insensitive or normalising file system: equal files, a file and a folder with one
 * name, and a file that is also used as a folder. Folders that differ only by letter case
 * stay allowed (their content merges without overwriting anything).
 *
 * Sorted, every path that starts with a file's key directly follows that file, so comparing
 * neighbours finds every collision (review ZIP-1: the earlier parent lookup rebuilt every
 * prefix of every path, which was quadratic in the path's depth).
 */
function refuseCollisions(paths: NamedPath[]) {
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  paths.sort((a, b) => order(a.key, b.key) || order(a.path, b.path));
  for (let index = 1; index < paths.length; index += 1) {
    const previous = paths[index - 1]!;
    const current = paths[index]!;
    const ambiguous = (detail: string): never => {
      throw new ArchiveRejection(
        "archive_ambiguous",
        `${detail}: ${escapeForDetail(current.path)}`,
      );
    };
    if (previous.key === current.key) {
      const identical = previous.path === current.path;
      if (previous.isFile && current.isFile)
        ambiguous(
          identical
            ? "Two entries have the same name after Unicode normalisation"
            : "Two entries differ only by letter case",
        );
      if (previous.isFile || current.isFile)
        ambiguous("A file and a directory share a name");
      if (identical) ambiguous("Duplicate directory");
    } else if (previous.isFile && current.key.startsWith(previous.key))
      throw new ArchiveRejection(
        "archive_ambiguous",
        `A file is also used as a folder: ${escapeForDetail(previous.path)}`,
      );
  }
}

/**
 * The name exactly as stored, with how it was decoded. Names flagged UTF-8 must be valid
 * UTF-8. Unflagged ASCII is unambiguous; unflagged valid UTF-8 is read as UTF-8 (counted);
 * anything else stays raw bytes, which classification excludes as an invalid path.
 */
function readName(entry: yauzl.Entry): {
  bytes: Buffer;
  text: string | null;
  assumedUtf8: boolean;
} {
  const bytes = Buffer.from(entry.fileNameRaw);
  if (entry.generalPurposeBitFlag & FLAG_UTF8) {
    const text = exactPathText(bytes);
    if (text === null)
      throw new ArchiveRejection(
        "archive_invalid",
        `A name marked UTF-8 is not valid UTF-8: ${escapeForDetail(bytes)}`,
      );
    return { bytes, text, assumedUtf8: false };
  }
  if (isAscii(bytes))
    return { bytes, text: bytes.toString("ascii"), assumedUtf8: false };
  const text = exactPathText(bytes);
  return { bytes, text, assumedUtf8: text !== null };
}

function checkUnicodePathField(entry: yauzl.Entry, name: string | null) {
  for (const field of yauzl.parseExtraFields(entry.extraFieldRaw)) {
    if (field.id !== UNICODE_PATH_EXTRA) continue;
    // Version 1, CRC-32 of the header name, then the UTF-8 name.
    const unicode =
      field.data.length > 5 ? exactPathText(field.data.subarray(5)) : null;
    if (unicode === null || unicode !== name)
      throw new ArchiveRejection(
        "archive_ambiguous",
        `An entry's Unicode path field disagrees with its name: ${escapeForDetail(Buffer.from(entry.fileNameRaw))}`,
      );
  }
}

/** Absolute, parent, current, empty, backslash, drive-letter or NUL names are ambiguous. */
function ambiguousName(
  bytes: Buffer,
  text: string | null,
  isDirectory: boolean,
) {
  if (bytes.length === 0) return true;
  if (bytes.includes(0x00) || bytes.includes(0x5c)) return true; // NUL, backslash
  if (bytes[0] === 0x2f) return true; // absolute
  if (
    bytes.length >= 2 &&
    bytes[1] === 0x3a &&
    /[A-Za-z]/.test(String.fromCharCode(bytes[0]!))
  )
    return true; // drive letter
  const name = text ?? bytes.toString("latin1");
  const body = isDirectory ? name.slice(0, -1) : name;
  return body
    .split("/")
    .some((segment) => segment === "" || segment === "." || segment === "..");
}

function unixMode(entry: yauzl.Entry): number | null {
  if (!UNIX_HOSTS.has(entry.versionMadeBy >> 8)) return null;
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  return mode === 0 ? null : mode;
}

function withinPathLimits(
  bytes: Buffer,
  isDirectory: boolean,
  limits: ArchiveLimits,
) {
  const length = isDirectory ? bytes.length - 1 : bytes.length;
  if (length > limits.maxEntryPathBytes) return false;
  let depth = 1;
  for (let index = 0; index < length; index += 1)
    if (bytes[index] === 0x2f) depth += 1;
  return depth <= limits.maxDepth;
}

function invalid(detail: string): never {
  throw new ArchiveRejection("archive_invalid", detail);
}

export async function openArchive(
  path: string,
  limits: ArchiveLimits,
  signal?: AbortSignal,
): Promise<ArchiveIndex> {
  // The upload lives in owner-only storage; O_NOFOLLOW refuses a swapped-in symlink.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let zipfile: yauzl.ZipFile;
  try {
    if (!fstatSync(fd).isFile()) invalid("The upload is not a regular file.");
    zipfile = await yauzl.fromFdPromise(fd, {
      autoClose: false,
      lazyEntries: true,
      decodeStrings: false,
      validateEntrySizes: true,
      strictFileNames: true,
    });
  } catch (error) {
    closeSync(fd);
    if (error instanceof ArchiveRejection) throw error;
    throw new ArchiveRejection(
      "archive_invalid",
      "The file is not a readable ZIP archive (missing or corrupt end of central directory, multi-disk or encrypted central directory).",
    );
  }
  // From here yauzl owns the descriptor: close() releases it once open streams end. Closing
  // it ourselves as well could close an unrelated, reused descriptor number.
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    zipfile.close();
  };
  try {
    return await indexArchive(zipfile, limits, close, signal);
  } catch (error) {
    close();
    if (signal?.aborted) throw signal.reason;
    if (error instanceof ImportError) throw error;
    throw new ArchiveRejection(
      "archive_invalid",
      `The archive could not be read: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`,
    );
  }
}

async function indexArchive(
  zipfile: yauzl.ZipFile,
  limits: ArchiveLimits,
  close: () => void,
  signal?: AbortSignal,
): Promise<ArchiveIndex> {
  const archiveBytes = zipfile.fileSize;
  const centralDirectoryStart = zipfile.readEntryCursor as unknown as number;
  if (zipfile.entryCount > limits.maxEntries)
    throw new ArchiveRejection(
      "too_many_files",
      `The archive has ${zipfile.entryCount} entries; the limit is ${limits.maxEntries}.`,
    );
  if (
    centralDirectoryStart > archiveBytes ||
    archiveBytes - centralDirectoryStart >
      limits.maxCentralDirectoryBytes + END_RECORDS_MAX
  )
    invalid("The central directory is larger than the configured limit.");

  const entries: ArchiveEntry[] = [];
  // yauzl entries by index, for reading; local to this archive.
  const entryRefs = new Map<number, yauzl.Entry>();
  const extents: Array<{ start: number; end: number; descriptor: boolean }> =
    [];
  const namedPaths: NamedPath[] = [];
  const rawNames = new Set<string>();
  let assumedUtf8Names = 0;
  let pathBytesTotal = 0;
  let declaredBytes = 0;
  let directoryCount = 0;
  let index = 0;

  for await (const entry of zipfile.eachEntry()) {
    signal?.throwIfAborted();
    const { bytes, text, assumedUtf8 } = readName(entry);
    if (assumedUtf8) assumedUtf8Names += 1;
    pathBytesTotal += bytes.length;
    if (pathBytesTotal > limits.maxPathBytes)
      throw new ArchiveRejection(
        "too_many_files",
        "The archive's names exceed the configured total path size.",
      );
    // ZIP allows 65,535-byte names; the snapshot tables store at most this much.
    if (bytes.length > MAX_STORED_PATH_BYTES)
      invalid(`An entry's name is longer than ${MAX_STORED_PATH_BYTES} bytes.`);
    checkUnicodePathField(entry, text);
    const mode = unixMode(entry);
    const type = mode === null ? null : mode & S_IFMT;
    const nameIsDirectory = bytes[bytes.length - 1] === 0x2f;
    if (type === S_IFDIR && !nameIsDirectory)
      throw new ArchiveRejection(
        "archive_ambiguous",
        `A directory entry has no trailing slash: ${escapeForDetail(bytes)}`,
      );
    const isDirectory = nameIsDirectory;
    if (ambiguousName(bytes, text, isDirectory))
      throw new ArchiveRejection(
        "archive_ambiguous",
        `Absolute, parent-directory or otherwise ambiguous path: ${escapeForDetail(bytes)}`,
      );
    const rawKey = bytes.toString("latin1");
    if (rawNames.has(rawKey))
      throw new ArchiveRejection(
        "archive_ambiguous",
        `Duplicate entry: ${escapeForDetail(bytes)}`,
      );
    rawNames.add(rawKey);

    // Local header: must agree with the central directory.
    const local = await zipfile.readLocalFileHeaderPromise(entry);
    if (!Buffer.from(local.fileName).equals(bytes))
      invalid(`Local and central names differ for ${escapeForDetail(bytes)}.`);
    if (local.compressionMethod !== entry.compressionMethod)
      invalid(
        `Local and central compression methods differ for ${escapeForDetail(bytes)}.`,
      );
    if (local.generalPurposeBitFlag !== entry.generalPurposeBitFlag)
      invalid(`Local and central flags differ for ${escapeForDetail(bytes)}.`);
    const descriptor =
      (entry.generalPurposeBitFlag & FLAG_DATA_DESCRIPTOR) !== 0;
    if (
      !descriptor &&
      local.compressedSize !== ZIP64_MARKER &&
      local.uncompressedSize !== ZIP64_MARKER &&
      (local.crc32 !== entry.crc32 ||
        local.compressedSize !== entry.compressedSize ||
        local.uncompressedSize !== entry.uncompressedSize)
    )
      invalid(
        `Local and central sizes or CRC differ for ${escapeForDetail(bytes)}.`,
      );
    const start = entry.relativeOffsetOfLocalHeader;
    const end = local.fileDataStart + entry.compressedSize;
    if (end > centralDirectoryStart)
      invalid(
        `Entry data runs into the central directory: ${escapeForDetail(bytes)}`,
      );
    extents.push({ start, end, descriptor });

    // Too long or too deep is not ambiguous: classification keeps it as an invalid path.
    // Raw names are compared as bytes, under a prefix (NUL) that no accepted name contains.
    if (withinPathLimits(bytes, isDirectory, limits)) {
      const name = text === null ? `\0${rawKey}` : text.normalize("NFC");
      const path = isDirectory ? name.slice(0, -1) : name;
      const folded = text === null ? path : path.toLowerCase().normalize("NFC");
      namedPaths.push({ key: `${folded}/`, path, isFile: !isDirectory });
    }
    if (isDirectory) {
      if (entry.uncompressedSize !== 0 || entry.compressedSize > 2)
        invalid(`A directory entry has data: ${escapeForDetail(bytes)}`);
      directoryCount += 1;
      index += 1;
      continue;
    }
    let kind: ArchiveEntryKind = "file";
    if (type === S_IFLNK) kind = "symlink";
    else if (type !== null && type !== S_IFREG && type !== 0) kind = "special";
    const encrypted = (entry.generalPurposeBitFlag & FLAG_ENCRYPTED) !== 0;
    const supported =
      entry.compressionMethod === 0 || entry.compressionMethod === 8;
    if (kind === "file") {
      declaredBytes += entry.uncompressedSize;
      if (
        entry.uncompressedSize > limits.ratioFloorBytes &&
        entry.uncompressedSize > entry.compressedSize * limits.maxRatio
      )
        throw new ArchiveRejection(
          "archive_bomb",
          `An entry expands more than ${limits.maxRatio}:1: ${escapeForDetail(bytes)}`,
        );
      if (
        entry.compressionMethod === 0 &&
        !encrypted &&
        entry.compressedSize !== entry.uncompressedSize
      )
        invalid(`A stored entry's sizes differ: ${escapeForDetail(bytes)}`);
    }
    entries.push({
      index,
      pathBytes: bytes,
      kind,
      executable: mode !== null && (mode & 0o111) !== 0,
      sizeBytes: entry.uncompressedSize,
      compressedBytes: entry.compressedSize,
      sourceReason: encrypted
        ? "encrypted"
        : supported
          ? null
          : "unsupported_compression",
      crc32: entry.crc32,
    });
    entryRefs.set(index, entry);
    index += 1;
  }

  refuseCollisions(namedPaths);

  // Byte accounting: entries start at 0, never overlap and leave no unexplained gaps.
  extents.sort((a, b) => a.start - b.start);
  let cursor = 0;
  let previousDescriptor = false;
  for (const extent of extents) {
    if (extent.start < cursor)
      throw new ArchiveRejection("archive_bomb", "Archive entries overlap.");
    const gap = extent.start - cursor;
    if (gap > (previousDescriptor ? MAX_DESCRIPTOR_GAP : 0))
      invalid(
        cursor === 0
          ? "The archive has data before its first entry."
          : "The archive has unaccounted data between entries.",
      );
    cursor = extent.end;
    previousDescriptor = extent.descriptor;
  }
  const tail = centralDirectoryStart - cursor;
  if (tail < 0 || tail > (previousDescriptor ? MAX_DESCRIPTOR_GAP : 0))
    invalid("The archive has unaccounted data before its central directory.");

  if (declaredBytes > limits.maxExpandedBytes)
    throw new ArchiveRejection(
      declaredBytes > archiveBytes * limits.maxRatio
        ? "archive_bomb"
        : "too_large",
      `The archive expands to ${declaredBytes} bytes; the limit is ${limits.maxExpandedBytes}.`,
    );

  async function* read(
    item: ArchiveEntry,
    options: { maxBytes: number; signal?: AbortSignal },
  ): AsyncGenerator<Buffer> {
    const entry = entryRefs.get(item.index);
    if (!entry || item.sourceReason || item.kind !== "file")
      throw new Error("This entry cannot be read.");
    if (item.sizeBytes > options.maxBytes)
      throw new ArchiveRejection(
        "archive_bomb",
        "An entry exceeds the read cap.",
      );
    let stream: Readable;
    try {
      stream = await zipfile.openReadStreamPromise(entry);
    } catch {
      invalid("An entry could not be opened.");
    }
    let total = 0;
    let checksum = 0;
    try {
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        options.signal?.throwIfAborted();
        total += chunk.length;
        if (total > item.sizeBytes || total > options.maxBytes)
          throw new ArchiveRejection(
            "archive_bomb",
            "An entry inflated beyond its declared size.",
          );
        checksum = crc32(chunk, checksum);
        yield chunk;
      }
    } catch (error) {
      stream.destroy();
      if (error instanceof ImportError) throw error;
      if (options.signal?.aborted) throw options.signal.reason;
      // T3-10: yauzl's size validation reports an entry that inflates past its declared
      // size ("too many bytes in the stream"): that is a bomb, not mere corruption.
      if (error instanceof Error && /too many bytes/iu.test(error.message))
        throw new ArchiveRejection(
          "archive_bomb",
          "An entry inflated beyond its declared size.",
        );
      throw new ArchiveRejection(
        "archive_invalid",
        "An entry's data is corrupt or does not match its declared size.",
      );
    }
    if (total !== item.sizeBytes)
      throw new ArchiveRejection(
        "archive_invalid",
        "An entry is shorter than its declared size.",
      );
    if (checksum >>> 0 !== item.crc32 >>> 0)
      throw new ArchiveRejection(
        "archive_invalid",
        "An entry failed its CRC-32 check.",
      );
  }

  return {
    entries,
    entryCount: zipfile.entryCount,
    directoryCount,
    declaredBytes,
    archiveBytes,
    assumedUtf8Names,
    read,
    close,
  };
}
