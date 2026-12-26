"use client";

import * as React from "react";
import { RefreshCw, X } from "lucide-react";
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
  LiveAnnouncer,
  usePolling,
} from "@/components/repositories/live-updates";
import {
  FALLBACK_LABELS,
  GRAMMAR_LABELS,
  INDEX_ERROR_LABELS,
  indexClient,
  isIndexActive,
  OUTDATED_NOTICE,
  PARTIAL_NOTICE,
  RepositoryRequestError,
  type IndexSummary,
  type RepositoryIndex,
} from "@/lib/repository-client";

function errorMessage(error: unknown) {
  if (error instanceof RepositoryRequestError) return error.message;
  return "The request could not be completed.";
}

const STATE_LABELS: Record<IndexSummary["status"], string> = {
  queued: "Waiting",
  running: "Indexing",
  cancel_requested: "Cancelling",
  ready: "Ready",
  failed: "Failed",
  cancelled: "Cancelled",
  superseded: "Replaced",
};
const STATE_VARIANTS = {
  queued: "info",
  running: "info",
  cancel_requested: "warning",
  ready: "success",
  failed: "destructive",
  cancelled: "offline",
  superseded: "offline",
} as const;

const count = (value: number) => value.toLocaleString("en-US");

/** Loads and follows the index of a repository's current snapshot. */
export function useRepositoryIndex(repositoryId: string, snapshotId: string) {
  const [index, setIndex] = React.useState<RepositoryIndex | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const latest = React.useRef(0);
  const load = React.useCallback(
    async (signal?: AbortSignal) => {
      const request = ++latest.current;
      try {
        const loaded = await indexClient.getIndex(repositoryId, signal);
        if (signal?.aborted || request !== latest.current) return true;
        setIndex(loaded);
        setError(null);
        return true;
      } catch (caught) {
        if (signal?.aborted || request !== latest.current) return true;
        setError(errorMessage(caught));
        return false;
      }
    },
    [repositoryId],
  );
  React.useEffect(() => {
    // A new import has a new index.
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, snapshotId]);
  // Also polled while there is no run yet: one is queued with, or soon after, the import. And
  // after any request that failed, until one succeeds: what is shown may be out of date.
  usePolling(
    load,
    error !== null ||
      (index !== null &&
        (isIndexActive(index.latest?.status) || index.latest === null)),
  );
  return { index, error, load };
}

export function IndexCard({
  repositoryId,
  state,
}: {
  repositoryId: string;
  state: ReturnType<typeof useRepositoryIndex>;
}) {
  const { index, error, load } = state;
  const [busy, setBusy] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const latest = index?.latest ?? null;
  const ready = index?.ready ?? null;
  const active = isIndexActive(latest?.status);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (caught) {
      setActionError(errorMessage(caught));
    } finally {
      await load();
      setBusy(false);
    }
  }

  // Announced when the state changes, not for every step of the progress.
  const status = latest?.status;
  const previous = React.useRef<string | undefined>(undefined);
  const [announcement, setAnnouncement] = React.useState("");
  React.useEffect(() => {
    if (!status) return;
    if (previous.current && previous.current !== status)
      setAnnouncement(`Code index: ${STATE_LABELS[status]}.`);
    previous.current = status;
  }, [status]);

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2">
            Code index
            {latest ? (
              <Badge variant={STATE_VARIANTS[latest.status]}>
                {STATE_LABELS[latest.status]}
              </Badge>
            ) : null}
          </CardTitle>
          <CardDescription>
            Symbols and source of the current import. Code is read as text and
            never run.
          </CardDescription>
        </div>
        {active && latest ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy || latest.status === "cancel_requested"}
            onClick={() => void run(() => indexClient.cancelIndex(latest.id))}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Cancel indexing</span>
          </Button>
        ) : latest ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(() => indexClient.requestIndex(repositoryId))
            }
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {latest.status === "ready" ? "Index again" : "Try again"}
            </span>
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        <LiveAnnouncer message={announcement} />
        {(actionError ?? error) ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{actionError ?? error}</AlertDescription>
          </Alert>
        ) : null}
        {active && latest ? <Progress run={latest} /> : null}
        {index?.outdated ? (
          <Alert variant="warning" role="status">
            <AlertTitle>Outdated index</AlertTitle>
            <AlertDescription>
              {OUTDATED_NOTICE}{" "}
              {active && latest?.status !== "cancel_requested"
                ? "A new index is being made."
                : active
                  ? ""
                  : "Choose \u201c" +
                    (latest?.status === "ready" ? "Index again" : "Try again") +
                    "\u201d to replace them."}
            </AlertDescription>
          </Alert>
        ) : null}
        {latest?.status === "failed" ? (
          <Alert variant="destructive">
            <AlertTitle>Indexing failed</AlertTitle>
            <AlertDescription>
              {INDEX_ERROR_LABELS[latest.errorCode ?? ""] ??
                INDEX_ERROR_LABELS.internal}{" "}
              The imported files are not affected.
            </AlertDescription>
          </Alert>
        ) : null}
        {latest?.status === "cancelled" && !ready ? (
          <p className="text-[13px] text-muted-foreground">
            Indexing was cancelled. Files already read are kept for the next
            run.
          </p>
        ) : null}
        {index && !latest ? (
          <p className="text-[13px] text-muted-foreground">
            Not indexed yet. The worker starts this by itself.
          </p>
        ) : null}
        {ready ? <Summary index={index!} run={ready} /> : null}
      </CardContent>
    </Card>
  );
}

function Progress({ run }: { run: IndexSummary }) {
  const percent = run.filesTotal
    ? Math.min(100, Math.floor((run.filesDone / run.filesTotal) * 100))
    : 0;
  const label =
    run.status === "queued"
      ? "Waiting for the worker"
      : run.status === "cancel_requested"
        ? "Cancelling…"
        : run.phase === "preparing"
          ? "Looking for changed files"
          : run.phase === "publishing"
            ? "Finishing"
            : "Reading source files";
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <span className="text-foreground">{label}</span>
        {run.filesTotal ? (
          <span className="tabular-nums text-muted-foreground">
            {count(run.filesDone)} of {count(run.filesTotal)} files
          </span>
        ) : null}
      </div>
      <div
        role="progressbar"
        aria-label={`Index progress: ${label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-300"
          style={{ width: `${percent}%` }}
        />
      </div>
      {run.attempt > 1 ? (
        <p className="text-xs text-muted-foreground">
          Attempt {run.attempt} of {run.maxAttempts}
        </p>
      ) : null}
    </div>
  );
}

function Summary({
  index,
  run,
}: {
  index: RepositoryIndex;
  run: IndexSummary;
}) {
  const languages = new Map<string, { files: number; symbols: number }>();
  const skipped = new Map<string, number>();
  for (const row of index.languages) {
    if (row.status === "fallback") {
      const reason = row.reason ?? "unsupported_language";
      skipped.set(reason, (skipped.get(reason) ?? 0) + row.files);
      continue;
    }
    const name = GRAMMAR_LABELS[row.grammar ?? ""] ?? row.grammar ?? "Other";
    const known = languages.get(name) ?? { files: 0, symbols: 0 };
    languages.set(name, {
      files: known.files + row.files,
      symbols: known.symbols + row.symbols,
    });
  }
  return (
    <div className="space-y-3 text-[13px]">
      <p className="text-foreground">
        {count(run.symbolCount)} symbols in{" "}
        {count(run.filesParsed + run.filesPartial)} of {count(run.filesTotal)}{" "}
        files.
        {!index.latest || index.latest.id === run.id
          ? ""
          : isIndexActive(index.latest.status)
            ? " These results stay in use until the new index is ready."
            : " These results are of an earlier run and stay in use."}
      </p>
      {languages.size ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
          {[...languages].map(([name, value]) => (
            <li key={name}>
              <span className="font-medium text-foreground">{name}</span>:{" "}
              {count(value.files)} {value.files === 1 ? "file" : "files"},{" "}
              {count(value.symbols)} symbols
            </li>
          ))}
        </ul>
      ) : null}
      {run.filesPartial ? (
        <p className="text-muted-foreground">
          {count(run.filesPartial)}{" "}
          {run.filesPartial === 1 ? "file has" : "files have"} parts the parser
          did not understand. {PARTIAL_NOTICE}
        </p>
      ) : null}
      {skipped.size ? (
        <details>
          <summary className="cursor-pointer font-medium text-foreground">
            {count(run.filesFallback)}{" "}
            {run.filesFallback === 1 ? "file" : "files"} without symbols
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
            {[...skipped].map(([reason, files]) => (
              <li key={reason}>
                {count(files)}: {FALLBACK_LABELS[reason] ?? reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
