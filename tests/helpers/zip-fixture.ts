import { crc32, deflateRawSync } from "node:zlib";

/**
 * ING-003 test helper: builds ZIP archives byte by byte, including hostile constructions
 * (overlapping entries, header mismatches, lying sizes, prepended data, special modes).
 * Archives are generated in tests and never downloaded.
 */
export type FixtureEntry = {
  name: string | Buffer;
  data?: Buffer | string;
  /** 0 stored, 8 deflate, or any other number for an unsupported method. */
  method?: number;
  /** Unix mode (type and permissions); written with "made by Unix". */
  mode?: number;
  /** Extra general-purpose flags (bit 0 encrypted, bit 3 data descriptor). */
  flags?: number;
  /** Sets the UTF-8 flag (default: true for non-ASCII string names). */
  utf8?: boolean;
  extra?: Buffer;
  // Hostile overrides.
  localName?: Buffer;
  localMethod?: number;
  localFlags?: number;
  centralUncompressedSize?: number;
  centralCompressedSize?: number;
  localUncompressedSize?: number;
  crcOverride?: number;
  /** Compressed bytes written instead of the real ones. */
  rawData?: Buffer;
  /** Writes no local record; the central record points at `offsetOverride`. */
  omitLocal?: boolean;
  offsetOverride?: number;
};

export type FixtureOptions = {
  prefix?: Buffer;
  /** Bytes inserted after each local record. */
  gap?: number;
  comment?: Buffer;
  /** Extra bytes after the end record. */
  trailer?: Buffer;
};

function nameBytes(entry: FixtureEntry) {
  return typeof entry.name === "string"
    ? Buffer.from(entry.name, "utf8")
    : entry.name;
}

function payload(entry: FixtureEntry) {
  const data =
    typeof entry.data === "string"
      ? Buffer.from(entry.data)
      : (entry.data ?? Buffer.alloc(0));
  const method = entry.method ?? 8;
  const compressed =
    entry.rawData ?? (method === 8 ? deflateRawSync(data) : data);
  return {
    data,
    method,
    compressed,
    crc: entry.crcOverride ?? crc32(data) >>> 0,
  };
}

function utf8Flag(entry: FixtureEntry) {
  if (entry.utf8 !== undefined) return entry.utf8 ? 0x800 : 0;
  return typeof entry.name === "string" && /[^\x00-\x7f]/.test(entry.name)
    ? 0x800
    : 0;
}

/** The local file header plus data of one entry (also usable inside another entry). */
export function localRecord(entry: FixtureEntry): Buffer {
  const { data, method, compressed, crc } = payload(entry);
  const name = entry.localName ?? nameBytes(entry);
  const extra = entry.extra ?? Buffer.alloc(0);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(
    entry.localFlags ?? (entry.flags ?? 0) | utf8Flag(entry),
    6,
  );
  header.writeUInt16LE(entry.localMethod ?? method, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(0x21, 12);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(entry.localUncompressedSize ?? data.length, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, name, extra, compressed]);
}

export function buildZip(
  entries: FixtureEntry[],
  options: FixtureOptions = {},
): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  const push = (buffer: Buffer) => {
    parts.push(buffer);
    offset += buffer.length;
  };
  if (options.prefix) push(options.prefix);
  const offsets: number[] = [];
  for (const entry of entries) {
    if (entry.omitLocal) {
      offsets.push(entry.offsetOverride ?? 0);
      continue;
    }
    offsets.push(entry.offsetOverride ?? offset);
    push(localRecord(entry));
    if (options.gap) push(Buffer.alloc(options.gap));
  }
  const centralStart = offset;
  entries.forEach((entry, index) => {
    const { data, method, compressed, crc } = payload(entry);
    const name = nameBytes(entry);
    const extra = entry.extra ?? Buffer.alloc(0);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(entry.mode !== undefined ? (3 << 8) | 20 : 20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE((entry.flags ?? 0) | utf8Flag(entry), 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt16LE(0x21, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(entry.centralCompressedSize ?? compressed.length, 20);
    header.writeUInt32LE(entry.centralUncompressedSize ?? data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt16LE(extra.length, 30);
    header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36);
    header.writeUInt32LE(
      entry.mode !== undefined ? (entry.mode << 16) >>> 0 : 0,
      38,
    );
    header.writeUInt32LE(offsets[index]!, 42);
    push(Buffer.concat([header, name, extra]));
  });
  const centralSize = offset - centralStart;
  const comment = options.comment ?? Buffer.alloc(0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(comment.length, 20);
  push(Buffer.concat([end, comment]));
  if (options.trailer) push(options.trailer);
  return Buffer.concat(parts);
}

/** Info-ZIP Unicode Path extra field (0x7075) carrying `unicodeName`. */
export function unicodePathExtra(
  headerName: Buffer,
  unicodeName: string,
): Buffer {
  const name = Buffer.from(unicodeName, "utf8");
  const field = Buffer.alloc(4 + 5);
  field.writeUInt16LE(0x7075, 0);
  field.writeUInt16LE(5 + name.length, 2);
  field.writeUInt8(1, 4);
  field.writeUInt32LE(crc32(headerName) >>> 0, 5);
  return Buffer.concat([field, name]);
}

export const S_IFREG = 0o100000;
export const S_IFDIR = 0o040000;
export const S_IFLNK = 0o120000;
export const S_IFIFO = 0o010000;
export const S_IFCHR = 0o020000;
export const S_IFSOCK = 0o140000;
