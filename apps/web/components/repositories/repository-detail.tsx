"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ExternalLink,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ImportProgress,
  RepositoryStatusBadge,
} from "@/components/repositories/repository-status";
import { AccessBadges, RebindPanel } from "@/components/github/private-import";
import {
  PatternEditor,
  repositoryDisplayName,
  SourceBadges,
  ZipImportPanel,
} from "@/components/repositories/source-import";
import {
  LiveAnnouncer,
  usePolling,
  useStatusAnnouncement,
} from "@/components/repositories/live-updates";
import {
  IndexCard,
  useRepositoryIndex,
} from "@/components/repositories/index-status";
import { SymbolBrowser } from "@/components/repositories/symbol-browser";
import { sourceHref } from "@/lib/source-text";
import {
  EXCLUSION_LABELS,
  formatBytes,
  formatFileCount,
  isImportActive,
  repositoryClient,
  RepositoryRequestError,
  type FileFilter,
  type ImportSummary,
  type Repository,
  type SnapshotFile,
  type SnapshotSummary,
} from "@/lib/repository-client";

const IMPORT_STATUS_LABELS: Record<ImportSummary["status"], string> = {
  queued: "Queued",
  running: "Running",
  cancel_requested: "Cancelling",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
};

function errorMessage(error: unknown) {
  if (error instanceof RepositoryRequestError) return error.message;
  return "The request could not be completed.";
}

function snapshotDescription(snapshot: SnapshotSummary | null) {
  if (!snapshot) return "No snapshot has been published yet.";
  const published = formatDate(snapshot.publishedAt);
  if (snapshot.history === "none" || !snapshot.commitSha)
    return `Source snapshot without Git history, published ${published}.`;
  return `Snapshot of ${snapshot.refName ?? "the selected branch"} at ${snapshot.commitSha.slice(0, 12)}, published ${published}.`;
}

function formatDate(value: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function RepositoryDetail({ repositoryId }: { repositoryId: string }) {
  const router = useRouter();
  const [repository, setRepository] = React.useState<Repository | null>(null);
  const [imports, setImports] = React.useState<ImportSummary[]>([]);
  const [loadError, setLoadError] = React.useState<{
    notFound: boolean;
    message: string;
  } | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [reimportOpen, setReimportOpen] = React.useState(false);

  // Shown while polling fails after the page has loaded (review C-3).
  const [pollError, setPollError] = React.useState<string | null>(null);
  // True once the loaded repository disappears (deleted here or elsewhere; review C-3/C-7).
  const [gone, setGone] = React.useState(false);

  // Only the newest request may update the page (review C-1 applied here too).
  const latestRequest = React.useRef(0);
  const load = React.useCallback(
    async (signal?: AbortSignal, fromPoll = false): Promise<boolean> => {
      const request = ++latestRequest.current;
      const current = () =>
        !signal?.aborted && request === latestRequest.current;
      try {
        const [{ repository: loaded }, { imports: history }] =
          await Promise.all([
            repositoryClient.getRepository(repositoryId, signal),
            repositoryClient.listImports(repositoryId, signal),
          ]);
        if (!current()) return true;
        setRepository(loaded);
        setImports(history);
        setLoadError(null);
        setPollError(null);
        return true;
      } catch (error) {
        if (!current()) return true;
        const notFound =
          error instanceof RepositoryRequestError && error.status === 404;
        if (notFound) setGone(true);
        setLoadError({ notFound, message: errorMessage(error) });
        // Only a failed poll is retried automatically, so only a poll shows this warning
        // (review N-2). Failed actions report their own error.
        if (fromPoll) setPollError(notFound ? null : errorMessage(error));
        return notFound;
      }
    },
    [repositoryId],
  );

  React.useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const latest = repository?.latestImport ?? null;
  const active = isImportActive(latest?.status);
  // Poll during imports and deletions, never once the repository is gone (review C-7).
  const poll = React.useCallback(
    (signal: AbortSignal) => load(signal, true),
    [load],
  );
  usePolling(poll, !gone && (active || repository?.status === "deleting"));
  const announcement = useStatusAnnouncement(
    React.useMemo(() => (repository ? [repository] : null), [repository]),
  );

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      // Refresh after failures too (for example import_active from another tab), so the
      // buttons and progress match the server (review C-6).
      await load();
      setBusy(false);
    }
  }

  if (gone && repository)
    return (
      <div className="space-y-4">
        <BackLink />
        <Alert variant="neutral" role="alert">
          <AlertTitle>Repository deleted</AlertTitle>
          <AlertDescription>
            {repository.owner}/{repository.name} no longer exists.
          </AlertDescription>
        </Alert>
      </div>
    );

  if (loadError && !repository)
    return (
      <div className="space-y-4">
        <BackLink />
        <Alert
          variant={loadError.notFound ? "neutral" : "destructive"}
          role="alert"
        >
          <AlertTitle>
            {loadError.notFound
              ? "Repository not found"
              : "Repository could not be loaded"}
          </AlertTitle>
          <AlertDescription>
            {loadError.notFound
              ? "It may have been deleted."
              : loadError.message}
          </AlertDescription>
        </Alert>
      </div>
    );

  if (!repository)
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading
        repository…
      </p>
    );

  const fullName = repositoryDisplayName(repository);
  const snapshot = repository.currentSnapshot;

  return (
    <div className="space-y-6">
      <BackLink />
      <LiveAnnouncer message={announcement} />
      <section aria-labelledby="repository-heading" className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1
            id="repository-heading"
            className="font-mono text-[20px] font-semibold tracking-tight text-foreground"
          >
            {fullName}
          </h1>
          <RepositoryStatusBadge status={repository.status} />
          <SourceBadges repository={repository} />
          <AccessBadges repository={repository} />
          {repository.archived ? (
            <Badge variant="warning">Archived</Badge>
          ) : null}
        </div>
        {repository.description ? (
          <p className="max-w-3xl text-sm text-muted-foreground">
            {repository.description}
          </p>
        ) : null}
        {repository.provider === "github" && repository.webUrl ? (
          <a
            href={repository.webUrl}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="inline-flex items-center gap-1 text-[13px] font-medium text-primary-text hover:underline"
          >
            View on GitHub{" "}
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        ) : repository.local ? (
          <p className="font-mono text-[13px] text-muted-foreground">
            {repository.local.path}
            {repository.local.mode === "git"
              ? ` · Git${repository.local.branch ? ` (${repository.local.branch})` : ""}`
              : " · files only"}
          </p>
        ) : null}
      </section>

      {actionError ? (
        <Alert variant="destructive" role="alert">
          <AlertTitle>Action failed</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}
      {repository.status !== "deleting" ? (
        <RebindPanel repository={repository} onRebound={() => void load()} />
      ) : null}
      {pollError ? (
        <Alert variant="warning" role="status">
          <AlertTitle>Live updates paused</AlertTitle>
          <AlertDescription>
            The latest status could not be loaded: {pollError} Retrying
            automatically.
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle>Import</CardTitle>
            <CardDescription>{snapshotDescription(snapshot)}</CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            {active && latest ? (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || latest.status === "cancel_requested"}
                onClick={() =>
                  void run(() => repositoryClient.cancelImport(latest.id))
                }
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Cancel import</span>
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || repository.status === "deleting"}
                onClick={() =>
                  repository.provider === "archive"
                    ? setReimportOpen((open) => !open)
                    : void run(() => repositoryClient.reimport(repository.id))
                }
                aria-expanded={
                  repository.provider === "archive" ? reimportOpen : undefined
                }
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Re-import</span>
              </Button>
            )}
            <Button
              variant="destructive"
              size="sm"
              disabled={busy || repository.status === "deleting"}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Delete</span>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {reimportOpen && repository.provider === "archive" && !active ? (
            <section
              aria-label="Re-import from a new archive"
              className="space-y-2 rounded-md border border-border p-3"
            >
              <p className="text-[13px]">
                Choose the new ZIP archive. The current snapshot stays until the
                new one is published.
              </p>
              <ZipImportPanel
                projectId={repository.projectId}
                repository={repository}
                onImported={() => {
                  setReimportOpen(false);
                  void load();
                }}
              />
            </section>
          ) : null}
          {repository.provider !== "github" &&
          repository.status !== "deleting" ? (
            <PatternEditor
              id="repository-patterns"
              patterns={repository.exclusionPatterns ?? []}
              applyLabel="Save for the next import"
              onApply={async (patterns) => {
                await repositoryClient.setExclusions(repository.id, patterns);
                await load();
              }}
            />
          ) : null}
          {latest?.status === "succeeded" && latest.previewChanged ? (
            <Alert variant="info" role="status">
              <AlertTitle>The source changed after its preview</AlertTitle>
              <AlertDescription>
                The published snapshot reflects the files as they were read,
                which differ from the preview you saw.
              </AlertDescription>
            </Alert>
          ) : null}
          {active && latest ? <ImportProgress importSummary={latest} /> : null}
          {latest?.status === "failed" && latest.errorMessage ? (
            <Alert variant="destructive">
              <AlertTitle>Last import failed</AlertTitle>
              <AlertDescription>{latest.errorMessage}</AlertDescription>
            </Alert>
          ) : null}
          {snapshot ? (
            <dl className="grid grid-cols-2 gap-4 text-[13px] sm:grid-cols-4">
              <Stat
                label={
                  snapshot.history === "none" ? "History" : "Default branch"
                }
                value={
                  snapshot.history === "none"
                    ? "None (source snapshot)"
                    : (repository.defaultBranch ?? snapshot.refName ?? "—")
                }
              />
              <Stat
                label="Files"
                value={snapshot.fileCount.toLocaleString("en-US")}
              />
              <Stat
                label="Included"
                value={snapshot.includedCount.toLocaleString("en-US")}
              />
              <Stat
                label="Included size"
                value={formatBytes(snapshot.includedBytes)}
              />
            </dl>
          ) : null}
          <ImportHistory imports={imports} />
        </CardContent>
      </Card>

      {snapshot && repository.status !== "deleting" ? (
        <CodeIndex
          key={snapshot.id}
          repositoryId={repository.id}
          snapshotId={snapshot.id}
        />
      ) : null}
      {snapshot ? (
        <FileTable
          repositoryId={repository.id}
          snapshotId={snapshot.id}
          onSnapshotChanged={() => load()}
        />
      ) : null}

      <DeleteRepositoryDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        fullName={fullName}
        onConfirm={async () => {
          await repositoryClient.deleteRepository(repository.id);
          router.push("/repositories");
        }}
      />
    </div>
  );
}

/** IDX-001: the index of the current snapshot, and the symbols once there are any. */
function CodeIndex(props: { repositoryId: string; snapshotId: string }) {
  const state = useRepositoryIndex(props.repositoryId, props.snapshotId);
  const ready = state.index?.ready;
  return (
    <>
      <IndexCard repositoryId={props.repositoryId} state={state} />
      {ready ? (
        <SymbolBrowser repositoryId={props.repositoryId} indexId={ready.id} />
      ) : null}
    </>
  );
}

function BackLink() {
  return (
    <Link
      href="/repositories"
      className="inline-flex items-center gap-1 text-[13px] font-medium text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> All repositories
    </Link>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

function ImportHistory({ imports }: { imports: ImportSummary[] }) {
  if (imports.length === 0) return null;
  return (
    <details className="text-[13px]">
      <summary className="cursor-pointer font-medium text-foreground">
        Import history
      </summary>
      <ul className="mt-2 space-y-1.5">
        {imports.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1"
          >
            <span className="tabular-nums text-muted-foreground">
              {formatDate(item.requestedAt)}
            </span>
            <span className="text-foreground">
              {IMPORT_STATUS_LABELS[item.status]}
            </span>
            {item.unchanged ? (
              <span className="text-muted-foreground">
                No changes since last snapshot
              </span>
            ) : null}
            {item.commitSha ? (
              <span className="font-mono text-muted-foreground">
                {item.commitSha.slice(0, 12)}
              </span>
            ) : null}
            {item.status === "failed" && item.errorMessage ? (
              <span className="text-destructive-text">{item.errorMessage}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function FileTable({
  repositoryId,
  snapshotId,
  onSnapshotChanged,
}: {
  repositoryId: string;
  snapshotId: string;
  onSnapshotChanged: () => Promise<unknown>;
}) {
  const [filter, setFilter] = React.useState<FileFilter>("all");
  const [files, setFiles] = React.useState<SnapshotFile[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [reloadToken, setReloadToken] = React.useState(0);

  // Review C-2: one request at a time. A reset (filter or snapshot change) or a new page
  // aborts the previous request, whose late result is then never applied.
  const inFlight = React.useRef<AbortController | null>(null);
  const snapshotChanged = React.useRef(onSnapshotChanged);
  React.useEffect(() => {
    snapshotChanged.current = onSnapshotChanged;
  }, [onSnapshotChanged]);
  const loadPage = React.useCallback(
    async (options: { reset: boolean; cursor?: string }) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      setLoading(true);
      try {
        const page = await repositoryClient.listFiles(
          repositoryId,
          { filter, cursor: options.cursor },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setFiles((current) =>
          options.reset ? page.files : [...current, ...page.files],
        );
        setCursor(page.nextCursor);
        setError(null);
      } catch (caught) {
        if (controller.signal.aborted) return;
        if (
          caught instanceof RepositoryRequestError &&
          caught.code === "snapshot_changed"
        ) {
          // Review C-5: a re-import replaced the snapshot; reload it rather than retrying
          // a cursor that can never work again.
          setCursor(null);
          setError("The files changed after a new import. Reloading…");
          await snapshotChanged.current();
          // A new snapshot id re-runs the effect below, which aborts this request. If the
          // id did not change (or the reload failed), start again from the first page
          // rather than staying on "Reloading…" (review N-3).
          if (!controller.signal.aborted) setReloadToken((token) => token + 1);
          return;
        }
        setError(errorMessage(caught));
      } finally {
        if (inFlight.current === controller) {
          inFlight.current = null;
          setLoading(false);
        }
      }
    },
    [repositoryId, filter],
  );

  React.useEffect(() => {
    setFiles([]);
    setCursor(null);
    setError(null);
    void loadPage({ reset: true });
    return () => inFlight.current?.abort();
  }, [loadPage, snapshotId, reloadToken]);

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-end justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle>Files</CardTitle>
          <CardDescription>
            Paths as stored in the snapshot. Excluded files are listed with the
            reason.
          </CardDescription>
        </div>
        <div className="space-y-1.5">
          <label
            htmlFor="file-filter"
            className="text-xs font-medium text-muted-foreground"
          >
            Show
          </label>
          <select
            id="file-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value as FileFilter)}
            className="block h-8 rounded-md border border-input bg-card px-2 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="all">All files</option>
            <option value="included">Included</option>
            <option value="excluded">Excluded</option>
          </select>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-left text-[13px]">
            <caption className="sr-only">Files in the current snapshot</caption>
            <thead className="bg-muted/60 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Path
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Language
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Size
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {files.map((file) => (
                <tr key={file.ordinal}>
                  <td className="max-w-[32rem] px-3 py-1.5 font-mono break-all text-foreground">
                    {file.included ? (
                      <Link
                        href={sourceHref({
                          repositoryId,
                          snapshotId,
                          ordinal: file.ordinal,
                        })}
                        className="text-primary-text hover:underline"
                      >
                        {file.path}
                      </Link>
                    ) : (
                      file.path
                    )}
                    {!file.pathUtf8 ? (
                      <span className="ml-2 font-sans text-xs text-muted-foreground">
                        (non-UTF-8 bytes shown as \xNN)
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-1.5 text-muted-foreground">
                    {file.language ?? "—"}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">
                    {file.objectType === "commit"
                      ? "—"
                      : formatBytes(file.sizeBytes)}
                  </td>
                  <td className="px-3 py-1.5">
                    {file.included ? (
                      <span className="text-success-foreground">Included</span>
                    ) : (
                      <span className="text-muted-foreground">
                        {EXCLUSION_LABELS[file.exclusionReason ?? ""] ??
                          "Excluded"}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && files.length === 0 ? (
            <p className="p-4 text-[13px] text-muted-foreground">
              No files match this filter.
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          {cursor ? (
            <Button
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void loadPage({ reset: false, cursor })}
            >
              Load more
            </Button>
          ) : null}
          {loading ? (
            <span
              className="flex items-center gap-2 text-[13px] text-muted-foreground"
              role="status"
            >
              <Loader2
                className="h-3.5 w-3.5 animate-spin"
                aria-hidden="true"
              />{" "}
              Loading files…
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">
              Showing {formatFileCount(files.length)}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function DeleteRepositoryDialog({
  open,
  onOpenChange,
  fullName,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fullName: string;
  onConfirm: () => Promise<void>;
}) {
  const [typed, setTyped] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setTyped("");
      setError(null);
    }
  }, [open]);

  const matches = typed.trim() === fullName;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!matches) return;
            setSubmitting(true);
            try {
              await onConfirm();
              onOpenChange(false);
            } catch (caught) {
              setError(errorMessage(caught));
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Delete repository</DialogTitle>
            <DialogDescription>
              This removes Revfolio&apos;s copy, its snapshots and file lists.
              The original repository, archive or folder is not affected.
              Running imports are cancelled first.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="delete-confirm" className="text-[13px]">
              Type <span className="font-mono font-medium">{fullName}</span> to
              confirm
            </label>
            <input
              id="delete-confirm"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "delete-confirm-error" : undefined}
              value={typed}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setTyped(event.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {error ? (
              <p
                id="delete-confirm-error"
                role="alert"
                className="text-[13px] text-destructive-text"
              >
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={!matches || submitting}
            >
              {submitting ? "Deleting…" : "Delete repository"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
