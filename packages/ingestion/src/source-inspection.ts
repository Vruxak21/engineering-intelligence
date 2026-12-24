import { randomBytes } from "node:crypto";
import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { ArchiveRejection } from "./archive-reader.ts";
import { truncateText } from "./discovery.ts";
import {
  IMPORT_ERROR_MESSAGES,
  ImportError,
  importErrorCode,
  isTransientImportError,
  type ImportErrorCode,
} from "./errors.ts";
import {
  createExclusionMatcher,
  exclusionPatternsDigest,
} from "./exclusion-patterns.ts";
import { directorySize } from "./fs-utils.ts";
import type { GitRunner } from "./git.ts";
import {
  REPOSITORIES_DIRECTORY,
  snapshotDirectory,
  type RepositoryDirectoryStorage,
} from "./import-job.ts";
import { inspectLocalGitDirectory } from "./local-git.ts";
import type { LocalSourceAccess, PinnedGitFolder } from "./local-source.ts";
import {
  buildPreview,
  listArchive,
  listFolder,
  previewDigestOf,
  sha256OfFile,
  type SourceLimits,
  type SourcePreview,
} from "./source-import.ts";

/**
 * ING-003: inspection of an uploaded archive or a selected folder before import. Only
 * metadata is read (names, sizes, kinds; for archives the central directory and local
 * headers): no entry is inflated and no file content is opened for reading. The preview
 * and its digest are written to the source row; the import later recomputes the digest
 * from what it actually reads and records whether it changed.
 */

/** Uploaded archives live here, owner-only, and are never served. */
export const UPLOADS_DIRECTORY = `${REPOSITORIES_DIRECTORY}/uploads`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The archive file of a source: named only from its server-assigned id. */
export async function uploadPath(
  storage: Pick<RepositoryDirectoryStorage, "ensureDirectory">,
  sourceId: string,
): Promise<string> {
  if (!UUID.test(sourceId)) throw new ImportError("upload_missing");
  return join(
    await storage.ensureDirectory(UPLOADS_DIRECTORY),
    `${sourceId.toLowerCase()}.zip`,
  );
}

export type InspectionStore = {
  /** T3-13: active repositories whose current snapshot came from an identical archive. */
  duplicateRepositoryCount?(
    sha256: Buffer,
    exceptRepositoryId: string | null,
  ): Promise<number>;
  claimInspection(
    id: string,
    workerId: string,
  ): Promise<{
    id: string;
    kind: "archive" | "local";
    attempt: number;
    byteSize: number | null;
    sha256: Buffer | null;
    localPath: string | null;
    exclusionPatterns: string[];
  } | null>;
  heartbeatInspection(id: string, workerId: string): Promise<boolean>;
  completeInspection(
    id: string,
    workerId: string,
    result:
      | { status: "ready"; preview: unknown; previewDigest: Buffer }
      | { status: "rejected"; preview: unknown; errorCode: string },
  ): Promise<boolean>;
  requeueInspection(id: string, workerId: string): Promise<boolean>;
};

export type InspectionDependencies = {
  store: InspectionStore;
  storage: Pick<RepositoryDirectoryStorage, "ensureDirectory">;
  git?: Partial<Pick<GitRunner, "readConfigFile" | "listLocalBranches">>;
  localSources?: LocalSourceAccess;
  localGitSafe?: boolean;
  limits: SourceLimits;
  maxAttempts: number;
  timeoutMs: number;
  workerId: string;
  heartbeatIntervalMs?: number;
  shutdownSignal?: AbortSignal;
  onEvent?: (event: Record<string, string | number | boolean>) => void;
};

export type InspectionResult =
  | { outcome: "skipped" }
  | { outcome: "ready" }
  | { outcome: "rejected"; code: ImportErrorCode }
  | { outcome: "requeued"; code: ImportErrorCode }
  | { outcome: "lost" };

function rejectionPreview(
  kind: "archive" | "local",
  code: ImportErrorCode,
  detail?: string,
) {
  return {
    version: 1,
    kind,
    rejected: true,
    code,
    message: IMPORT_ERROR_MESSAGES[code],
    ...(detail ? { detail: truncateText(detail, 500) } : {}),
  };
}

export async function runSourceInspection(
  deps: InspectionDependencies,
  sourceId: string,
): Promise<InspectionResult> {
  const workerId = `${deps.workerId}:${randomBytes(8).toString("hex")}`;
  const claimed = await deps.store.claimInspection(sourceId, workerId);
  if (!claimed) return { outcome: "skipped" };
  const emit = deps.onEvent ?? (() => undefined);
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new ImportError("timeout")),
    deps.timeoutMs,
  );
  const onShutdown = () => controller.abort(new ImportError("worker_lost"));
  if (deps.shutdownSignal?.aborted) onShutdown();
  deps.shutdownSignal?.addEventListener("abort", onShutdown, { once: true });
  const ticker = setInterval(() => {
    void deps.store
      .heartbeatInspection(sourceId, workerId)
      .then((owned) => {
        // Patterns changed or the source expired: this inspection is no longer wanted.
        if (!owned) controller.abort(new ImportError("worker_lost"));
      })
      .catch(() => undefined);
  }, deps.heartbeatIntervalMs ?? 2000);
  const signal = controller.signal;
  const patterns = claimed.exclusionPatterns;
  const matcher = patterns.length
    ? createExclusionMatcher(patterns)
    : undefined;
  const patternsDigest = exclusionPatternsDigest(patterns);

  try {
    let preview: SourcePreview;
    let digest: Buffer;
    if (claimed.kind === "archive") {
      const path = await uploadPath(deps.storage, sourceId);
      const actual = await sha256OfFile(path, signal).catch(() => {
        if (signal.aborted) throw signal.reason;
        throw new ImportError("upload_missing");
      });
      if (!claimed.sha256 || !claimed.sha256.equals(actual))
        throw new ImportError("upload_missing");
      const { entries, archive } = await listArchive(
        path,
        deps.limits,
        matcher,
        signal,
      );
      try {
        const warnings: string[] = [];
        if (archive.assumedUtf8Names > 0)
          warnings.push(`names_without_utf8_flag:${archive.assumedUtf8Names}`);
        if (entries.some((entry) => entry.reason === "vcs_metadata"))
          warnings.push("git_metadata_not_imported");
        // T3-13 (plan 5.7): the same archive already backs another repository.
        const duplicates =
          (await deps.store.duplicateRepositoryCount?.(actual, null)) ?? 0;
        if (duplicates > 0)
          warnings.push(`duplicate_of_repositories:${duplicates}`);
        preview = buildPreview("archive", entries, {
          archiveBytes: archive.archiveBytes,
          declaredBytes: archive.declaredBytes,
          warnings,
        });
        digest = previewDigestOf(entries, patternsDigest);
      } finally {
        archive.close();
      }
    } else {
      const access = deps.localSources;
      if (!access || !access.support.supported || access.roots.length === 0)
        throw new ImportError("source_unavailable");
      const realPath = claimed.localPath ?? "";
      const selection = await access.resolveSelection(realPath);
      if (!selection || selection.realPath !== realPath)
        throw new ImportError("source_missing");
      const walker = await access.openWalker(realPath);
      try {
        const entries = await listFolder(walker, deps.limits, matcher, {
          signal,
        });
        const hasGit = entries.some(
          (entry) =>
            entry.kind === "directory" &&
            entry.pathBytes.toString("latin1") === ".git",
        );
        let git: SourcePreview["git"] = {
          present: hasGit,
          usable: false,
          head: null,
          branches: [],
        };
        if (
          hasGit &&
          deps.localGitSafe &&
          deps.git?.readConfigFile &&
          deps.git.listLocalBranches
        ) {
          let pinned: PinnedGitFolder | undefined;
          try {
            // Review LOC-2: what is listed is the repository that was inspected.
            pinned = await access.pinGitFolder(realPath);
            await inspectLocalGitDirectory(
              realPath,
              { readConfigFile: deps.git.readConfigFile },
              signal,
            );
            await pinned.verify();
            const listed = await deps.git.listLocalBranches(realPath, {
              signal,
              maxBranches: 200,
            });
            await pinned.verify();
            git = {
              present: true,
              usable: listed.branches.length > 0,
              head: listed.head,
              branches: listed.branches.map((branch) => branch.name),
            };
          } catch (error) {
            if (signal.aborted) throw error;
            emit({ event: "local_git_unusable", code: importErrorCode(error) });
          } finally {
            await pinned?.close();
          }
        }
        preview = buildPreview("local", entries, {
          git,
          warnings: hasGit && !git.usable ? ["git_metadata_unusable"] : [],
        });
        digest = previewDigestOf(entries, patternsDigest);
        await walker.verifyRoot();
      } finally {
        await walker.close();
      }
    }
    const written = await deps.store.completeInspection(sourceId, workerId, {
      status: "ready",
      preview,
      previewDigest: digest,
    });
    return written ? { outcome: "ready" } : { outcome: "lost" };
  } catch (error) {
    const reason = signal.aborted ? signal.reason : error;
    const code = importErrorCode(reason);
    emit({ event: "source_inspection_failed", code });
    if (
      (code === "worker_lost" || isTransientImportError(code)) &&
      claimed.attempt < deps.maxAttempts
    ) {
      const requeued = await deps.store
        .requeueInspection(sourceId, workerId)
        .catch(() => false);
      return requeued ? { outcome: "requeued", code } : { outcome: "lost" };
    }
    const written = await deps.store.completeInspection(sourceId, workerId, {
      status: "rejected",
      preview: rejectionPreview(
        claimed.kind,
        code,
        reason instanceof ArchiveRejection ? reason.detail : undefined,
      ),
      errorCode: code,
    });
    return written ? { outcome: "rejected", code } : { outcome: "lost" };
  } finally {
    clearTimeout(timeout);
    clearInterval(ticker);
    deps.shutdownSignal?.removeEventListener("abort", onShutdown);
  }
}

export type SourceReleaseStore = {
  listReleasableSources(
    receivingStaleMs: number,
  ): Promise<Array<{ id: string; kind: "archive" | "local"; status: string }>>;
  /** Takes a source out of use for good; false when it is needed again (keep its file). */
  claimRelease(
    id: string,
    status: string,
    receivingStaleMs: number,
  ): Promise<boolean>;
  /** Which of the given ids are archives whose file is still needed. */
  liveUploadIds(ids: string[]): Promise<Set<string>>;
};

const UPLOAD_FILE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.zip(\.part)?$/;
/** A file younger than this is never swept: its row may be in the middle of being written. */
export const UPLOAD_SWEEP_GRACE_MS = 60_000;

/**
 * Removes archive files that are no longer needed (owner decision Q8, review T3-01):
 * - releasable sources: expired, rejected, abandoned while receiving, and consumed ones
 *   whose import reached a terminal state;
 * - orphaned files: an `<id>.zip` or `<id>.zip.part` in the uploads directory whose row is
 *   gone or no longer needs it. Rows disappear without passing through release when a
 *   repository or project is deleted (cascade), or when a process stops between deleting a
 *   row and its file. Files with any other name are never touched.
 * The caller must have verified storage ownership (F-03).
 */
export async function releaseSourceArchives(
  deps: {
    store: SourceReleaseStore;
    storage: Pick<RepositoryDirectoryStorage, "ensureDirectory">;
    now?: () => number;
  },
  options: { receivingStaleMs: number; graceMs?: number },
): Promise<{ released: number; swept: number }> {
  const report = { released: 0, swept: 0 };
  for (const source of await deps.store.listReleasableSources(
    options.receivingStaleMs,
  )) {
    // Review DB-2: claimed first, deleted second. A failure in between leaves an orphaned
    // file, which the sweep below removes; the other order could delete a file in use.
    if (
      !(await deps.store.claimRelease(
        source.id,
        source.status,
        options.receivingStaleMs,
      ))
    )
      continue;
    if (source.kind === "archive") {
      const path = await uploadPath(deps.storage, source.id);
      await rm(path, { force: true });
      // A partial upload is written under a private temporary name first.
      await rm(`${path}.part`, { force: true });
    }
    report.released += 1;
  }
  const directory = await deps.storage.ensureDirectory(UPLOADS_DIRECTORY);
  const candidates = new Map<string, string[]>();
  for (const name of await readdir(directory)) {
    const match = UPLOAD_FILE.exec(name);
    if (!match) continue;
    const names = candidates.get(match[1]!) ?? [];
    names.push(name);
    candidates.set(match[1]!, names);
  }
  if (candidates.size === 0) return report;
  const live = await deps.store.liveUploadIds([...candidates.keys()]);
  const now = (deps.now ?? Date.now)();
  const grace = options.graceMs ?? UPLOAD_SWEEP_GRACE_MS;
  for (const [id, names] of candidates) {
    if (live.has(id)) continue;
    for (const name of names) {
      const path = join(directory, name);
      const stats = await lstat(path).catch(() => null);
      // Only regular files and links (a link is removed, never followed); never directories.
      if (!stats || stats.isDirectory()) continue;
      if (now - stats.mtimeMs < grace) continue;
      await rm(path, { force: true });
      report.swept += 1;
    }
  }
  return report;
}

/**
 * ING-003 maintenance (owner decision Q8): removes archive files that are no longer needed
 * (see {@link releaseSourceArchives}), re-sends lost inspections, and measures snapshots
 * published before stored sizes were recorded. Archive files are removed only when storage
 * ownership is verified (F-03).
 */
export async function runSourceMaintenance(
  deps: {
    store: SourceReleaseStore & {
      reconcileInspections(
        staleMs: number,
        maxAttempts: number,
      ): Promise<string[]>;
      purgeExpired(retainMs: number): Promise<number>;
      listSnapshotsWithoutStoredBytes(): Promise<
        Array<{ snapshotId: string; storageId: string }>
      >;
      setStoredBytes(snapshotId: string, bytes: number): Promise<void>;
    };
    storage: Pick<
      RepositoryDirectoryStorage,
      "ensureDirectory" | "resolveDirectory"
    >;
    sendInspect(sourceId: string): Promise<void>;
    storageVerified(): Promise<boolean>;
    now?: () => number;
  },
  options: {
    staleMs: number;
    maxAttempts: number;
    receivingStaleMs: number;
    retainExpiredMs: number;
    sweepGraceMs?: number;
  },
) {
  const report = {
    inspectionsSent: 0,
    released: 0,
    swept: 0,
    purged: 0,
    measured: 0,
  };
  for (const id of await deps.store.reconcileInspections(
    options.staleMs,
    options.maxAttempts,
  )) {
    try {
      await deps.sendInspect(id);
      report.inspectionsSent += 1;
    } catch {
      // Retried on the next pass.
    }
  }
  if (!(await deps.storageVerified())) return report;
  const released = await releaseSourceArchives(
    { store: deps.store, storage: deps.storage, now: deps.now },
    {
      receivingStaleMs: options.receivingStaleMs,
      graceMs: options.sweepGraceMs,
    },
  );
  report.released = released.released;
  report.swept = released.swept;
  report.purged = await deps.store.purgeExpired(options.retainExpiredMs);
  for (const snapshot of await deps.store.listSnapshotsWithoutStoredBytes()) {
    try {
      const directory = await deps.storage.resolveDirectory(
        snapshotDirectory(snapshot.storageId, snapshot.snapshotId),
      );
      await deps.store.setStoredBytes(
        snapshot.snapshotId,
        await directorySize(directory),
      );
      report.measured += 1;
    } catch {
      // Missing storage is reported by repository maintenance; measured later.
    }
  }
  return report;
}
