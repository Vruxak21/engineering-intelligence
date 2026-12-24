import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  DEFAULT_ARCHIVE_LIMITS,
  openArchive,
  type ArchiveEntry,
  type ArchiveIndex,
} from "./archive-reader.ts";
import {
  classifyByContent,
  classifySourceEntry,
  decodeTreePath,
  exactPathText,
  EXCLUSION_REASONS,
  MAX_DISPLAY_PATH_LENGTH,
  MAX_SNIFF_BYTES,
  MAX_SOURCE_DEPTH,
  truncateText,
  type ExclusionReason,
} from "./discovery.ts";
import { ImportError } from "./errors.ts";
import type { ExclusionMatcher } from "./exclusion-patterns.ts";
import type { GitRunner } from "./git.ts";
import {
  folderPruneReason,
  type FolderEntry,
  type FolderWalker,
} from "./local-source.ts";
import { mapYielding } from "./map-yielding.ts";
import {
  createContentDigest,
  createPreviewDigest,
  planTrees,
  type StoredFile,
} from "./object-store.ts";

/**
 * ING-003: reading an uploaded archive or a folder without Git into a source-only snapshot.
 * One listing step (metadata only: used for the preview and its digest) and one storing
 * step (content of included entries only: excluded content is never read into the store,
 * owner decision Q5).
 */

export type SourceLimits = {
  maxEntries: number;
  maxPathBytes: number;
  maxDepth: number;
  maxFileBytes: number;
  /** Total bytes of included content that may be read (and, for archives, declared). */
  maxSourceBytes: number;
  maxArchiveRatio?: number;
};

/** A listed entry and its metadata classification, in path-byte order. */
export type ListedEntry = {
  pathBytes: Buffer;
  displayPath: string;
  pathUtf8: boolean;
  kind: "file" | "symlink" | "special" | "directory";
  executable: boolean;
  sizeBytes: number | null;
  reason: ExclusionReason | null;
  language: string | null;
  archiveEntry?: ArchiveEntry;
  folderEntry?: FolderEntry;
};

export type SourcePreview = {
  version: 1;
  kind: "archive" | "local";
  entries: number;
  /** Entries metadata rules include; content checks at import may still exclude binaries. */
  candidates: number;
  candidateBytes: number;
  excluded: number;
  reasons: Partial<Record<ExclusionReason, number>>;
  examples: Array<{
    path: string;
    reason: ExclusionReason | null;
    sizeBytes: number | null;
  }>;
  warnings: string[];
  archiveBytes?: number;
  declaredBytes?: number;
  git?: {
    present: boolean;
    usable: boolean;
    head: string | null;
    branches: string[];
  };
};

const MAX_PREVIEW_JSON_BYTES = 60_000;
const MAX_EXAMPLES_PER_REASON = 5;
const MAX_INCLUDED_EXAMPLES = 40;
const MAX_EXAMPLE_LENGTH = 300;

function display(pathBytes: Buffer) {
  const decoded = decodeTreePath(pathBytes, MAX_DISPLAY_PATH_LENGTH);
  return {
    utf8: decoded.utf8,
    text: truncateText(decoded.text, MAX_DISPLAY_PATH_LENGTH),
  };
}

export async function sha256OfFile(
  path: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, {
    highWaterMark: 1 << 20,
    signal,
  }))
    hash.update(chunk as Buffer);
  return hash.digest();
}

/** Lists and classifies an archive. The caller closes the returned index. */
export async function listArchive(
  path: string,
  limits: SourceLimits,
  matcher: ExclusionMatcher | undefined,
  signal?: AbortSignal,
): Promise<{ entries: ListedEntry[]; archive: ArchiveIndex }> {
  const archive = await openArchive(
    path,
    {
      ...DEFAULT_ARCHIVE_LIMITS,
      maxEntries: limits.maxEntries,
      maxPathBytes: limits.maxPathBytes,
      maxDepth: Math.min(limits.maxDepth, MAX_SOURCE_DEPTH),
      maxExpandedBytes: limits.maxSourceBytes,
      maxRatio: limits.maxArchiveRatio ?? DEFAULT_ARCHIVE_LIMITS.maxRatio,
    },
    signal,
  );
  try {
    const classify = (entry: (typeof archive.entries)[number]): ListedEntry => {
      const classified = classifySourceEntry(
        {
          pathBytes: entry.pathBytes,
          kind: entry.kind,
          sizeBytes: entry.sizeBytes,
          sourceReason: entry.sourceReason ?? undefined,
        },
        limits.maxFileBytes,
        matcher,
      );
      return {
        pathBytes: entry.pathBytes,
        displayPath: classified.decoded.text,
        pathUtf8: classified.decoded.utf8,
        kind: entry.kind,
        executable: entry.executable,
        sizeBytes: entry.sizeBytes,
        reason: classified.reason,
        language: classified.language,
        archiveEntry: entry,
      };
    };
    const entries = await mapYielding(archive.entries, classify, signal);
    entries.sort((a, b) => Buffer.compare(a.pathBytes, b.pathBytes));
    return { entries, archive };
  } catch (error) {
    archive.close();
    throw error;
  }
}

/** Walks and classifies a folder (files mode). */
export async function listFolder(
  walker: FolderWalker,
  limits: SourceLimits,
  matcher: ExclusionMatcher | undefined,
  options: { signal?: AbortSignal; onCount?: (count: number) => void } = {},
): Promise<ListedEntry[]> {
  const walked = await walker.walk(
    {
      maxEntries: limits.maxEntries,
      maxPathBytes: limits.maxPathBytes,
      maxDepth: limits.maxDepth,
      signal: options.signal,
      onCount: options.onCount,
    },
    folderPruneReason(matcher),
  );
  const classify = (entry: (typeof walked)[number]): ListedEntry => {
    if (entry.kind === "directory") {
      const shown = display(entry.pathBytes);
      return {
        pathBytes: entry.pathBytes,
        displayPath: shown.text,
        pathUtf8: shown.utf8,
        kind: "directory",
        executable: false,
        sizeBytes: null,
        reason: entry.walkReason ?? "invalid_path",
        language: null,
        folderEntry: entry,
      };
    }
    const classified = classifySourceEntry(
      {
        pathBytes: entry.pathBytes,
        kind: entry.kind,
        sizeBytes: entry.sizeBytes,
        sourceReason: entry.walkReason ?? undefined,
      },
      limits.maxFileBytes,
      matcher,
    );
    return {
      pathBytes: entry.pathBytes,
      displayPath: classified.decoded.text,
      pathUtf8: classified.decoded.utf8,
      kind: entry.kind,
      executable: entry.executable,
      sizeBytes: entry.sizeBytes,
      reason: classified.reason,
      language: classified.language,
      folderEntry: entry,
    };
  };
  return mapYielding(walked, classify, options.signal);
}

/** The metadata-level digest a preview shows and an import re-computes. */
export function previewDigestOf(
  entries: readonly ListedEntry[],
  patternsDigest: Buffer,
) {
  const digest = createPreviewDigest(patternsDigest);
  for (const entry of entries)
    digest.add({
      pathBytes: entry.pathBytes,
      sizeBytes: entry.sizeBytes,
      reason: entry.reason,
    });
  return digest.digest();
}

/** A bounded, display-safe summary of a listing (never any content). */
export function buildPreview(
  kind: "archive" | "local",
  entries: readonly ListedEntry[],
  extra: Pick<SourcePreview, "archiveBytes" | "declaredBytes" | "git"> & {
    warnings?: string[];
  } = {},
): SourcePreview {
  const reasons: Partial<Record<ExclusionReason, number>> = {};
  const examples: SourcePreview["examples"] = [];
  const perReason = new Map<ExclusionReason, number>();
  let candidates = 0;
  let candidateBytes = 0;
  let includedExamples = 0;
  for (const entry of entries) {
    if (entry.reason === null) {
      candidates += 1;
      candidateBytes += entry.sizeBytes ?? 0;
      if (includedExamples < MAX_INCLUDED_EXAMPLES) {
        examples.push({
          path: truncateText(entry.displayPath, MAX_EXAMPLE_LENGTH),
          reason: null,
          sizeBytes: entry.sizeBytes,
        });
        includedExamples += 1;
      }
      continue;
    }
    reasons[entry.reason] = (reasons[entry.reason] ?? 0) + 1;
    const shown = perReason.get(entry.reason) ?? 0;
    if (shown < MAX_EXAMPLES_PER_REASON) {
      examples.push({
        path: truncateText(entry.displayPath, MAX_EXAMPLE_LENGTH),
        reason: entry.reason,
        sizeBytes: entry.sizeBytes,
      });
      perReason.set(entry.reason, shown + 1);
    }
  }
  const preview: SourcePreview = {
    version: 1,
    kind,
    entries: entries.length,
    candidates,
    candidateBytes,
    excluded: entries.length - candidates,
    reasons,
    examples,
    warnings: extra.warnings ?? [],
    ...(extra.archiveBytes !== undefined
      ? { archiveBytes: extra.archiveBytes }
      : {}),
    ...(extra.declaredBytes !== undefined
      ? { declaredBytes: extra.declaredBytes }
      : {}),
    ...(extra.git ? { git: extra.git } : {}),
  };
  // Stay within the column bound whatever the paths look like.
  while (
    Buffer.byteLength(JSON.stringify(preview)) > MAX_PREVIEW_JSON_BYTES &&
    preview.examples.length > 0
  )
    preview.examples.pop();
  return preview;
}

export function isExclusionReason(value: unknown): value is ExclusionReason {
  return (
    typeof value === "string" &&
    (EXCLUSION_REASONS as readonly string[]).includes(value)
  );
}

/** One snapshot row produced from a listed entry. */
export type SourceSnapshotRow = {
  ordinal: number;
  pathBytes: Buffer;
  pathSha256: Buffer;
  displayPath: string;
  pathUtf8: boolean;
  objectType: "blob" | "tree";
  objectSha: string | null;
  mode: "100644" | "100755" | "120000" | "040000";
  sizeBytes: number | null;
  included: boolean;
  exclusionReason: ExclusionReason | null;
  language: string | null;
  contentSha256: Buffer | null;
};

export type StoredSource = {
  rows: SourceSnapshotRow[];
  treeSha: string;
  contentDigest: Buffer;
  includedBytes: number;
};

/**
 * Reads the content of every metadata-included entry, sniffs it, and stores what stays
 * included as blobs and trees in `gitDir` (an empty object store). Content that turns out
 * to be binary or an LFS pointer is discarded, never written.
 */
export async function storeSource(input: {
  git: Pick<GitRunner, "writeBlobs" | "makeTrees" | "setSnapshotTreeRef">;
  gitDir: string;
  entries: readonly ListedEntry[];
  read: (entry: ListedEntry) => Promise<Buffer>;
  limits: SourceLimits;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, bytes: number) => void;
}): Promise<StoredSource> {
  const rows: SourceSnapshotRow[] = new Array(input.entries.length);
  const stored: StoredFile[] = [];
  const total = input.entries.filter((entry) => entry.reason === null).length;
  let done = 0;
  let bytesRead = 0;
  let includedBytes = 0;
  await input.git.writeBlobs(
    input.gitDir,
    async (writeBlob) => {
      for (let index = 0; index < input.entries.length; index += 1) {
        input.signal?.throwIfAborted();
        const entry = input.entries[index]!;
        let reason = entry.reason;
        let objectSha: string | null = null;
        let contentSha256: Buffer | null = null;
        const sizeBytes = entry.sizeBytes;
        if (reason === null) {
          const content = await input.read(entry);
          bytesRead += content.length;
          if (bytesRead > input.limits.maxSourceBytes)
            throw new ImportError("too_large");
          if (content.length !== entry.sizeBytes)
            throw new ImportError("source_changed");
          reason = classifyByContent(content.subarray(0, MAX_SNIFF_BYTES));
          if (reason === null) {
            contentSha256 = createHash("sha256").update(content).digest();
            objectSha = await writeBlob(content);
            const text = exactPathText(entry.pathBytes);
            if (text === null) throw new ImportError("internal");
            stored.push({
              path: text,
              mode: entry.executable ? "100755" : "100644",
              blobSha: objectSha,
            });
            includedBytes += content.length;
          }
          done += 1;
          input.onProgress?.(done, total, bytesRead);
        }
        const directory = entry.kind === "directory";
        rows[index] = {
          ordinal: index,
          pathBytes: entry.pathBytes,
          pathSha256: createHash("sha256").update(entry.pathBytes).digest(),
          displayPath: entry.displayPath,
          pathUtf8: entry.pathUtf8,
          objectType: directory ? "tree" : "blob",
          objectSha,
          mode: directory
            ? "040000"
            : entry.kind === "symlink"
              ? "120000"
              : entry.executable
                ? "100755"
                : "100644",
          sizeBytes: directory ? null : (sizeBytes ?? 0),
          included: reason === null,
          exclusionReason: reason,
          language: reason === null ? entry.language : null,
          contentSha256,
        };
      }
    },
    { signal: input.signal, timeoutMs: 600_000 },
  );
  const plan = planTrees(stored);
  const written = await input.git.makeTrees(input.gitDir, plan.records, {
    signal: input.signal,
    timeoutMs: 300_000,
  });
  if (
    written.length !== plan.expected.length ||
    written.some((sha, i) => sha !== plan.expected[i])
  )
    throw new ImportError("integrity_failed");
  await input.git.setSnapshotTreeRef(input.gitDir, plan.rootSha, input.signal);
  const digest = createContentDigest();
  for (const row of rows)
    digest.add({
      pathBytes: row.pathBytes,
      mode: row.mode,
      sizeBytes: row.sizeBytes,
      reason: row.exclusionReason,
      contentSha256: row.contentSha256,
    });
  return {
    rows,
    treeSha: plan.rootSha,
    contentDigest: digest.digest(),
    includedBytes,
  };
}

/** Reads one archive entry's inflated content (bounded by the per-file limit). */
export async function readArchiveEntry(
  archive: ArchiveIndex,
  entry: ArchiveEntry,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of archive.read(entry, { maxBytes, signal }))
    chunks.push(chunk);
  return Buffer.concat(chunks);
}
