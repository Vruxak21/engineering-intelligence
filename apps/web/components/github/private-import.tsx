"use client";

import * as React from "react";
import {
  CREDENTIAL_IN_TEXT_FIELD_MESSAGE,
  isCredentialInTextFieldError,
  looksLikeGitHubCredential,
} from "@/lib/credential-text";
import Link from "next/link";
import { Loader2, Lock, Unplug } from "lucide-react";
import {
  githubErrorMessage,
  rateLimitMessage,
} from "@/components/github/github-connections";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  githubClient,
  looksLikeGitHubRepositoryUrl,
  MAX_BATCH_IMPORT,
  RepositoryRequestError,
  type BatchResult,
  type DiscoveredRepository,
  type GitHubConnection,
  type Repository,
} from "@/lib/repository-client";

const inputClass =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Rate limits name the reset time GitHub reported (R-09). */
const messageOf = githubErrorMessage;

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

/** Loads the connections usable for private imports; `reload` retries after a failure. */
export function useConnections() {
  const [connections, setConnections] = React.useState<
    GitHubConnection[] | null
  >(null);
  const [error, setError] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    githubClient
      .listConnections(controller.signal)
      .then(({ connections: loaded }) => {
        setConnections(loaded);
        setError(null);
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        setConnections([]);
        setError(messageOf(caught));
      });
    return () => controller.abort();
  }, [attempt]);
  const reload = React.useCallback(() => {
    setConnections(null);
    setError(null);
    setAttempt((current) => current + 1);
  }, []);
  return { connections, error, reload };
}

/** Private / Disconnected badges; public repositories show nothing extra. */
export function AccessBadges({ repository }: { repository: Repository }) {
  if (repository.access.state === "anonymous") return null;
  return (
    <>
      <Badge variant="outline" className="gap-1">
        <Lock className="h-3 w-3" aria-hidden="true" />
        Private
      </Badge>
      {repository.access.state === "disconnected" ? (
        <Badge variant="warning" className="gap-1">
          <Unplug className="h-3 w-3" aria-hidden="true" />
          Disconnected
        </Badge>
      ) : null}
    </>
  );
}

const BATCH_STATUS_TEXT: Record<string, string> = {
  created: "Import queued",
  exists: "Already in this project",
  deleting: "Being deleted; try again later",
  access_denied: "The connection cannot access this repository",
  credential_invalid: "GitHub rejected the token",
  github_rate_limited: "GitHub rate limit reached; try again later",
  connection_unusable: "The connection's token is invalid or expired",
  github_unavailable: "GitHub could not be reached",
  github_unexpected: "GitHub returned an unexpected response",
  invalid: "Not a valid repository name",
  connection_changed:
    "The connection's token changed during the import; try again",
};

type BatchItem = BatchResult & { retryAt?: unknown };

function batchStatusText(result: BatchItem) {
  if (result.status === "github_rate_limited" && result.retryAt !== undefined)
    return rateLimitMessage(result.retryAt);
  return BATCH_STATUS_TEXT[result.status] ?? "Not imported";
}

/** R-16(a): one sentence announced when a batch import finishes. */
export function batchSummary(results: BatchResult[]) {
  const queued = results.filter((item) => item.status === "created").length;
  const existing = results.filter((item) => item.status === "exists").length;
  const failed = results.length - queued - existing;
  const parts = [
    queued ? `${queued} queued` : null,
    existing ? `${existing} already in the project` : null,
    failed ? `${failed} failed` : null,
  ].filter(Boolean);
  return parts.length ? `${parts.join(", ")}.` : "Nothing was imported.";
}

function DiscoveryDialog({
  open,
  onOpenChange,
  projectId,
  connection,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  connection: GitHubConnection | null;
  onImported: () => void;
}) {
  const [visibility, setVisibility] = React.useState<"private" | "all">(
    "private",
  );
  const [pages, setPages] = React.useState<DiscoveredRepository[]>([]);
  const [nextPage, setNextPage] = React.useState<number | null>(1);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [results, setResults] = React.useState<BatchResult[] | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  // R-10: only the latest request may change the list. Each request aborts the one
  // before it, and a response from an older generation is dropped.
  const generation = React.useRef(0);
  const summaryRef = React.useRef<HTMLParagraphElement>(null);
  const inFlight = React.useRef<AbortController | null>(null);

  const loadPage = React.useCallback(
    async (page: number, reset: boolean) => {
      if (!connection) return;
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const current = ++generation.current;
      setLoading(true);
      if (reset) setError(null);
      try {
        const loaded = await githubClient.discover(
          connection.id,
          { page, visibility, projectId },
          controller.signal,
        );
        if (current !== generation.current) return;
        setPages((existing) =>
          reset ? loaded.repositories : [...existing, ...loaded.repositories],
        );
        setNextPage(loaded.nextPage);
        setError(null);
      } catch (caught) {
        if (current !== generation.current || isAbortError(caught)) return;
        setError(messageOf(caught));
      } finally {
        if (current === generation.current) setLoading(false);
      }
    },
    [connection, visibility, projectId],
  );

  React.useEffect(() => {
    if (!open) return;
    setPages([]);
    setSelected(new Set());
    setResults(null);
    setNextPage(1);
    void loadPage(1, true);
    return () => {
      generation.current += 1;
      inFlight.current?.abort();
      inFlight.current = null;
      setLoading(false);
    };
  }, [open, loadPage]);

  const firstLoad = pages.length === 0;

  const key = (repository: { owner: string; name: string }) =>
    `${repository.owner}/${repository.name}`;

  function toggle(repository: DiscoveredRepository) {
    setSelected((current) => {
      const next = new Set(current);
      const id = key(repository);
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX_BATCH_IMPORT) next.add(id);
      return next;
    });
  }

  async function importSelected() {
    if (!connection || selected.size === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const chosen = pages.filter((repository) =>
        selected.has(key(repository)),
      );
      const { results: outcome } = await githubClient.importBatch(
        projectId,
        connection.id,
        chosen.map(({ owner, name }) => ({ owner, name })),
      );
      setResults(outcome);
      // R-16(a): the Import button disappears with the results, so move focus to the
      // summary instead of letting it fall back to the dialog.
      requestAnimationFrame(() => summaryRef.current?.focus());
      setSelected(new Set());
      onImported();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Browse repositories</DialogTitle>
          <DialogDescription>
            Repositories that {connection?.label ?? "this connection"} can read.
            Select up to {MAX_BATCH_IMPORT} to import.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <label
            htmlFor="discovery-visibility"
            className="text-[13px] font-medium"
          >
            Show
          </label>
          <select
            id="discovery-visibility"
            value={visibility}
            onChange={(event) =>
              setVisibility(event.target.value as "private" | "all")
            }
            className="h-8 rounded-md border border-input bg-card px-2 text-[13px]"
          >
            <option value="private">Private repositories</option>
            <option value="all">All repositories</option>
          </select>
          <span className="ml-auto text-xs text-muted-foreground" role="status">
            {selected.size} of {MAX_BATCH_IMPORT} selected
          </span>
        </div>
        {error ? (
          <p role="alert" className="text-[13px] text-destructive-text">
            {error}
          </p>
        ) : null}
        {/* R-16(a): a live region rendered before its message, so screen readers announce it. */}
        <p
          ref={summaryRef}
          role="status"
          tabIndex={-1}
          className={
            results ? "text-[13px] font-medium focus:outline-none" : "sr-only"
          }
        >
          {results ? batchSummary(results) : ""}
        </p>
        {results ? (
          <ul
            className="max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border text-[13px]"
            aria-label="Import results"
          >
            {(results as BatchItem[]).map((result) => (
              <li
                key={key(result)}
                className="flex items-center justify-between gap-3 px-3 py-2"
              >
                <span className="font-mono">{key(result)}</span>
                <span
                  className={
                    result.status === "created"
                      ? "text-success-foreground"
                      : "text-muted-foreground"
                  }
                >
                  {batchStatusText(result)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <ul
            className="max-h-80 divide-y divide-border overflow-y-auto rounded-md border border-border"
            aria-label="Repositories available through the connection"
            aria-busy={loading || undefined}
          >
            {pages.map((repository) => {
              const id = key(repository);
              const checked = selected.has(id);
              const disabled =
                repository.inProject ||
                (!checked && selected.size >= MAX_BATCH_IMPORT);
              return (
                <li key={id} className="flex items-start gap-3 px-3 py-2">
                  <input
                    id={`discover-${id}`}
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggle(repository)}
                    className="mt-1"
                  />
                  <label htmlFor={`discover-${id}`} className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px]">{id}</span>
                      {repository.private ? (
                        <Badge variant="outline">Private</Badge>
                      ) : null}
                      {repository.archived ? (
                        <Badge variant="secondary">Archived</Badge>
                      ) : null}
                      {repository.inProject ? (
                        <Badge variant="secondary">In project</Badge>
                      ) : null}
                    </span>
                    {repository.description ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {repository.description}
                      </span>
                    ) : null}
                  </label>
                </li>
              );
            })}
            {loading && firstLoad ? (
              <li className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Loading repositories…
              </li>
            ) : null}
            {!loading && pages.length === 0 && !error ? (
              <li className="px-3 py-4 text-sm text-muted-foreground">
                No repositories found for this connection.
              </li>
            ) : null}
          </ul>
        )}
        <DialogFooter>
          {!results &&
          (firstLoad ? !loading && error !== null : nextPage !== null) ? (
            <Button
              variant="outline"
              disabled={loading}
              onClick={() =>
                void (firstLoad
                  ? loadPage(1, true)
                  : loadPage(nextPage ?? 1, false))
              }
            >
              {loading ? (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              {firstLoad ? "Retry" : "Load more"}
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          {!results ? (
            <Button
              disabled={submitting || selected.size === 0}
              onClick={() => void importSelected()}
            >
              {submitting
                ? "Importing…"
                : `Import ${selected.size || ""} selected`.replace("  ", " ")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Private source of the import card: connection picker, URL entry and discovery. */
export function PrivateImportPanel({
  projectId,
  onImported,
}: {
  projectId: string;
  onImported: () => void;
}) {
  const { connections, error: loadError, reload } = useConnections();
  const usable = (connections ?? []).filter(
    (connection) => connection.status === "active",
  );
  const [connectionId, setConnectionId] = React.useState<string>("");
  const [url, setUrl] = React.useState("");
  const [error, setError] = React.useState<{
    message: string;
    repositoryId?: string;
  } | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [browsing, setBrowsing] = React.useState(false);

  React.useEffect(() => {
    if (!connectionId && usable[0]) setConnectionId(usable[0].id);
  }, [connectionId, usable]);

  const connection = usable.find((item) => item.id === connectionId) ?? null;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!connection) return;
    if (looksLikeGitHubCredential(url)) {
      setUrl("");
      setError({ message: CREDENTIAL_IN_TEXT_FIELD_MESSAGE });
      return;
    }
    if (!looksLikeGitHubRepositoryUrl(url)) {
      setError({
        message:
          "Enter a GitHub repository URL, for example https://github.com/owner/name.",
      });
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await githubClient.importPrivate(projectId, url.trim(), connection.id);
      setUrl("");
      setError(null);
      onImported();
    } catch (caught) {
      if (isCredentialInTextFieldError(caught)) setUrl("");
      const repositoryId =
        caught instanceof RepositoryRequestError &&
        typeof caught.body.repositoryId === "string"
          ? caught.body.repositoryId
          : undefined;
      setError({ message: messageOf(caught), repositoryId });
    } finally {
      setSubmitting(false);
    }
  }

  if (connections === null)
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading
        connections…
      </p>
    );
  if (usable.length === 0)
    return (
      <Alert variant="info">
        <AlertTitle>
          {loadError
            ? "Connections could not be loaded"
            : "No usable GitHub connection"}
        </AlertTitle>
        <AlertDescription>
          {loadError ??
            "Private repositories need a fine-grained token with read access."}{" "}
          {loadError ? (
            <Button size="sm" variant="outline" onClick={reload}>
              Retry
            </Button>
          ) : (
            <Link
              href="/settings"
              className="font-medium underline underline-offset-2"
            >
              Add a connection in Settings
            </Link>
          )}
        </AlertDescription>
      </Alert>
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1.5">
          <label
            htmlFor="import-connection"
            className="block text-[13px] font-medium"
          >
            Connection
          </label>
          <select
            id="import-connection"
            value={connectionId}
            onChange={(event) => setConnectionId(event.target.value)}
            className="h-9 min-w-48 rounded-md border border-input bg-card px-3 text-sm"
          >
            {usable.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} (@{item.githubLogin})
              </option>
            ))}
          </select>
        </div>
        <Button variant="outline" onClick={() => setBrowsing(true)}>
          Browse repositories
        </Button>
      </div>
      <form
        onSubmit={submit}
        className="flex flex-col gap-2 sm:flex-row sm:items-start"
        noValidate
      >
        <div className="flex-1 space-y-1.5">
          <label htmlFor="private-repository-url" className="sr-only">
            GitHub repository URL
          </label>
          <input
            id="private-repository-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://github.com/owner/private-repository"
            value={url}
            maxLength={2048}
            onChange={(event) => setUrl(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "private-url-error" : undefined}
            className={`${inputClass} font-mono`}
          />
          {error ? (
            <p
              id="private-url-error"
              role="alert"
              className="text-[13px] text-destructive-text"
            >
              {error.message}{" "}
              {error.repositoryId ? (
                <Link
                  href={`/repositories/${error.repositoryId}`}
                  className="font-medium underline underline-offset-2"
                >
                  Open repository
                </Link>
              ) : null}
            </p>
          ) : null}
        </div>
        <Button type="submit" disabled={submitting}>
          {submitting ? "Checking access…" : "Import"}
        </Button>
      </form>
      <DiscoveryDialog
        open={browsing}
        onOpenChange={setBrowsing}
        projectId={projectId}
        connection={connection}
        onImported={onImported}
      />
    </div>
  );
}

/**
 * Rebinding a private repository to a connection (Q4): the API checks the connection can
 * read the repository before saving the change.
 */
export function RebindPanel({
  repository,
  onRebound,
}: {
  repository: Repository;
  onRebound: () => void;
}) {
  const { connections, error: loadError, reload } = useConnections();
  const usable = (connections ?? []).filter(
    (connection) => connection.status === "active",
  );
  const [connectionId, setConnectionId] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!connectionId && usable[0]) setConnectionId(usable[0].id);
  }, [connectionId, usable]);

  if (repository.access.state === "anonymous") return null;

  async function rebind() {
    setSubmitting(true);
    setError(null);
    try {
      await githubClient.rebind(repository.id, connectionId);
      onRebound();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setSubmitting(false);
    }
  }

  const disconnected = repository.access.state === "disconnected";
  return (
    <Alert variant={disconnected ? "warning" : "neutral"}>
      <AlertTitle>
        {disconnected
          ? "This private repository has no connection"
          : `Imported through ${repository.access.connectionLabel ?? "a connection"}`}
      </AlertTitle>
      <AlertDescription className="space-y-2">
        <p>
          {disconnected
            ? "Its imported files are kept, but it cannot be re-imported until a connection that can read it is chosen."
            : "Choose another connection if this one no longer has access."}
        </p>
        {loadError ? (
          // R-13: a failed load is reported, not mistaken for "no connections".
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-destructive-text">
              Connections could not be loaded. {loadError}
            </p>
            <Button size="sm" variant="outline" onClick={reload}>
              Retry
            </Button>
          </div>
        ) : connections !== null && usable.length === 0 ? (
          <Link
            href="/settings"
            className="font-medium underline underline-offset-2"
          >
            Add a connection in Settings
          </Link>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="rebind-connection" className="sr-only">
              Connection
            </label>
            <select
              id="rebind-connection"
              value={connectionId}
              onChange={(event) => setConnectionId(event.target.value)}
              className="h-8 rounded-md border border-input bg-card px-2 text-[13px]"
            >
              {usable.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label} (@{item.githubLogin})
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="outline"
              disabled={
                submitting ||
                !connectionId ||
                connectionId === repository.access.connectionId
              }
              onClick={() => void rebind()}
            >
              {submitting ? "Checking access…" : "Use this connection"}
            </Button>
          </div>
        )}
        {error ? (
          <p role="alert" className="text-destructive-text">
            {error}
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
