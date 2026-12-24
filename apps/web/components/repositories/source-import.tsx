"use client";

import * as React from "react";
import Link from "next/link";
import {
  Archive,
  FileArchive,
  Folder,
  FolderGit2,
  GitCommit,
  Loader2,
  Upload,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  EXCLUSION_LABELS,
  formatBytes,
  parsePatternText,
  repositoryClient,
  RepositoryRequestError,
  sourceClient,
  uploadArchive,
  warningLabel,
  type ImportSource,
  type Repository,
  type SourcePreview,
} from "@/lib/repository-client";
import {
  CREDENTIAL_IN_TEXT_FIELD_MESSAGE,
  looksLikeGitHubCredential,
} from "@/lib/credential-text";

/**
 * ING-003: ZIP and local-folder imports. Everything shown here (names, paths, previews) comes
 * from the API and is rendered as text only. A preview always reflects the exclusion
 * patterns it was computed with: editing patterns discards it and waits for a new one, so
 * an import is never requested against a stale preview.
 */

function message(error: unknown) {
  if (error instanceof RepositoryRequestError) return error.message;
  return "The request could not be completed.";
}

/** "owner/name" for GitHub; the repository name for ZIP and local repositories. */
export function repositoryDisplayName(
  repository: Pick<Repository, "provider" | "owner" | "name">,
) {
  return repository.provider === "github" && repository.owner
    ? `${repository.owner}/${repository.name}`
    : repository.name;
}

/** Where a repository comes from and whether its snapshot has Git history. */
export function SourceBadges({ repository }: { repository: Repository }) {
  const snapshot = repository.currentSnapshot;
  return (
    <>
      {repository.provider === "archive" ? (
        <Badge variant="outline" className="gap-1">
          <FileArchive className="h-3 w-3" aria-hidden="true" />
          ZIP archive
        </Badge>
      ) : repository.provider === "local" ? (
        <Badge variant="outline" className="gap-1">
          <Folder className="h-3 w-3" aria-hidden="true" />
          Local folder
        </Badge>
      ) : null}
      {snapshot?.history === "none" ? (
        <Badge variant="info">Source snapshot · no Git history</Badge>
      ) : snapshot?.commitSha && repository.provider !== "github" ? (
        <Badge variant="secondary" className="gap-1 font-mono">
          <GitCommit className="h-3 w-3" aria-hidden="true" />
          Git · {snapshot.commitSha.slice(0, 7)}
        </Badge>
      ) : null}
    </>
  );
}

const ACTIVE_STATUSES = new Set(["receiving", "received", "inspecting"]);

/** Polls a source until its inspection finishes (ready or rejected). */
export function useSource(sourceId: string | null) {
  const [source, setSource] = React.useState<ImportSource | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    setSource(null);
    setError(null);
  }, [sourceId]);
  React.useEffect(() => {
    if (!sourceId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const { source: next } = await sourceClient.getSource(
          sourceId,
          controller.signal,
        );
        setSource(next);
        setError(null);
        if (ACTIVE_STATUSES.has(next.status))
          timer = setTimeout(() => void load(), 1500);
      } catch (caught) {
        if (controller.signal.aborted) return;
        setError(message(caught));
        timer = setTimeout(() => void load(), 4000);
      }
    };
    void load();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [sourceId, tick]);
  return { source, error, refresh: () => setTick((value) => value + 1) };
}

/**
 * The one source a panel created and has not imported (review UI-3). A source that is
 * replaced, or left behind when the panel goes away, is abandoned: its archive is deleted
 * now instead of filling the storage quota until it expires. Best effort: the API refuses
 * to abandon a source that is being imported, and expiry removes whatever is missed.
 */
function useOwnedSource() {
  const owned = React.useRef<string | null>(null);
  const mounted = React.useRef(true);
  const own = React.useCallback((id: string | null) => {
    const previous = owned.current;
    // Created while the panel was closing: nobody will ever import it.
    const orphan = id !== null && !mounted.current ? id : null;
    owned.current = orphan ? null : id;
    for (const unused of [previous, orphan])
      if (unused && unused !== owned.current)
        void sourceClient.abandon(unused).catch(() => undefined);
  }, []);
  /** Hands the source to an import request; `own` takes it back if that fails. */
  const handOver = React.useCallback(() => {
    owned.current = null;
  }, []);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      own(null);
    };
  }, [own]);
  return { own, handOver, mounted };
}

function samePatterns(a: string, b: string) {
  return parsePatternText(a).join("\n") === parsePatternText(b).join("\n");
}

export function PatternEditor({
  id,
  patterns,
  disabled,
  onApply,
  applyLabel = "Apply and preview again",
  onDirtyChange,
}: {
  id: string;
  patterns: string[];
  disabled?: boolean;
  onApply: (patterns: string[]) => Promise<void>;
  applyLabel?: string;
  /** Reports unapplied edits, so an import is never requested while they are pending. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const saved = patterns.join("\n");
  const [text, setText] = React.useState(saved);
  const latest = React.useRef({ text: saved, base: saved, applied: false });
  const show = (value: string) => {
    latest.current.text = value;
    setText(value);
  };
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  // Review UI-5: polling delivers a new array every time. The text follows the saved
  // patterns only while the owner has no unapplied edits, or has just applied them (the API
  // may have normalised them); otherwise what they typed stays.
  React.useEffect(() => {
    const state = latest.current;
    const clean = state.applied || samePatterns(state.text, state.base);
    state.base = saved;
    if (!clean) return;
    state.applied = false;
    if (samePatterns(state.text, saved)) return;
    state.text = saved;
    setText(saved);
  }, [patterns, saved]);
  const changed = !samePatterns(text, saved);
  React.useEffect(() => onDirtyChange?.(changed), [changed, onDirtyChange]);
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        Exclusion patterns
      </label>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        One per line. <code>*.log</code> matches names anywhere,{" "}
        <code>docs/</code> a folder, <code>/build/</code> only at the top,{" "}
        <code>**</code> any depth. Patterns only exclude: secrets, links and Git
        metadata are never imported, whatever you enter.
      </p>
      <textarea
        id={id}
        rows={3}
        spellCheck={false}
        value={text}
        disabled={disabled || saving}
        onChange={(event) => {
          latest.current.applied = false;
          show(event.target.value);
        }}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`}
        aria-invalid={error ? true : undefined}
        className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {error ? (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-[13px] text-destructive-text"
        >
          {error}
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled || saving || !changed}
        onClick={async () => {
          setSaving(true);
          setError(null);
          try {
            await onApply(parsePatternText(text));
            latest.current.applied = latest.current.text === text;
          } catch (caught) {
            setError(message(caught));
          } finally {
            setSaving(false);
          }
        }}
      >
        {saving ? "Saving…" : applyLabel}
      </Button>
    </div>
  );
}

function Count({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}

export function SourcePreviewCard({ source }: { source: ImportSource }) {
  if (ACTIVE_STATUSES.has(source.status))
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {source.status === "receiving"
          ? "Receiving…"
          : "Preparing the preview (names and sizes only)…"}
      </p>
    );
  if (
    source.status === "rejected" ||
    (source.preview && "rejected" in source.preview && source.preview.rejected)
  ) {
    const detail =
      source.preview && "detail" in source.preview
        ? source.preview.detail
        : undefined;
    return (
      <Alert variant="destructive" role="alert">
        <AlertTitle>This source cannot be imported</AlertTitle>
        <AlertDescription>
          {source.error?.message ?? "The source could not be read."}
          {detail ? (
            <span className="mt-1 block font-mono text-xs">{detail}</span>
          ) : null}
        </AlertDescription>
      </Alert>
    );
  }
  if (source.status !== "ready" || !source.preview) return null;
  const preview = source.preview as SourcePreview;
  const reasons = Object.entries(preview.reasons).sort((a, b) => b[1] - a[1]);
  return (
    <section
      aria-label="Preview"
      className="space-y-3 rounded-md border border-border p-3"
    >
      <dl className="grid grid-cols-2 gap-3 text-[13px] sm:grid-cols-4">
        <Count
          label="Entries"
          value={preview.entries.toLocaleString("en-US")}
        />
        <Count
          label="To import"
          value={preview.candidates.toLocaleString("en-US")}
        />
        <Count
          label="Excluded"
          value={preview.excluded.toLocaleString("en-US")}
        />
        <Count
          label="Size to import"
          value={formatBytes(preview.candidateBytes)}
        />
        {preview.archiveBytes !== undefined ? (
          <Count
            label="Archive size"
            value={formatBytes(preview.archiveBytes)}
          />
        ) : null}
        {preview.declaredBytes !== undefined ? (
          <Count
            label="Expanded size"
            value={formatBytes(preview.declaredBytes)}
          />
        ) : null}
      </dl>
      <p className="text-xs text-muted-foreground">
        Counts come from names and sizes. Files found to be binary while
        importing are also excluded, and their content is never stored.
      </p>
      {preview.warnings.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-[13px] text-warning-foreground">
          {preview.warnings.map((warning) => (
            <li key={warning}>{warningLabel(warning)}</li>
          ))}
        </ul>
      ) : null}
      {reasons.length ? (
        <details>
          <summary className="cursor-pointer text-[13px] font-medium">
            Excluded by reason
          </summary>
          <ul className="mt-2 space-y-1 text-[13px]">
            {reasons.map(([reason, count]) => (
              <li key={reason}>
                <span className="font-medium">
                  {EXCLUSION_LABELS[reason] ?? reason}
                </span>
                : {count.toLocaleString("en-US")}
                <ul className="pl-4 font-mono text-xs text-muted-foreground">
                  {preview.examples
                    .filter((example) => example.reason === reason)
                    .map((example) => (
                      <li key={example.path} className="truncate">
                        {example.path}
                      </li>
                    ))}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function defaultName(fileName: string) {
  return fileName.replace(/\.zip$/iu, "").slice(0, 100);
}

/** Upload, preview and import a ZIP archive (or re-import one into `repository`). */
export function ZipImportPanel({
  projectId,
  repository,
  onImported,
}: {
  projectId: string;
  repository?: Repository;
  onImported: (repositoryId: string) => void;
}) {
  const [progress, setProgress] = React.useState<{
    sent: number;
    total: number;
  } | null>(null);
  const [sourceId, setSourceId] = React.useState<string | null>(null);
  const [name, setName] = React.useState(repository?.name ?? "");
  const [error, setError] = React.useState<{
    message: string;
    repositoryId?: string;
  } | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const cancelRef = React.useRef<(() => void) | null>(null);
  const [patternsDirty, setPatternsDirty] = React.useState(false);
  const { source, error: pollError, refresh } = useSource(sourceId);
  const { own, handOver, mounted } = useOwnedSource();
  const fileRef = React.useRef<HTMLInputElement>(null);
  // Review UI-2: an upload nobody can see any more would keep the only upload slot.
  React.useEffect(() => () => cancelRef.current?.(), []);

  function refuseFile(reason: string) {
    setError({ message: reason });
    if (fileRef.current) fileRef.current.value = "";
  }

  async function choose(file: File) {
    // One upload at a time, and none while an import of the current archive is being asked
    // for: if that fails, the current archive is still the one on screen.
    if (cancelRef.current || submitting) return;
    setError(null);
    setSourceId(null);
    own(null);
    if (!/\.zip$/iu.test(file.name)) return refuseFile("Choose a .zip file.");
    // Review API-1: the name is sent and stored, so a token in it stays in the browser.
    if (looksLikeGitHubCredential(file.name))
      return refuseFile(CREDENTIAL_IN_TEXT_FIELD_MESSAGE);
    setProgress({ sent: 0, total: file.size });
    if (!repository) setName((current) => current || defaultName(file.name));
    const upload = uploadArchive(projectId, file, (sent, total) =>
      setProgress({ sent, total }),
    );
    cancelRef.current = upload.cancel;
    try {
      const { sourceId: id } = await upload.promise;
      own(id);
      if (!mounted.current) return;
      // A re-import keeps the repository's patterns: the preview is computed with them.
      if (repository?.exclusionPatterns?.length)
        await sourceClient
          .setPatterns(id, repository.exclusionPatterns)
          .catch((caught: unknown) => {
            // Already rejected: the preview shows why, which is the more useful message.
            if (
              !(caught instanceof RepositoryRequestError) ||
              caught.code !== "source_not_editable"
            )
              throw caught;
          });
      setSourceId(id);
    } catch (caught) {
      own(null);
      if (!(caught instanceof DOMException && caught.name === "AbortError"))
        setError({ message: message(caught) });
    } finally {
      cancelRef.current = null;
      setProgress(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function submit() {
    if (!source || source.status !== "ready") return;
    setSubmitting(true);
    setError(null);
    handOver();
    try {
      if (repository) {
        await repositoryClient.reimport(repository.id, source.id);
        onImported(repository.id);
      } else {
        const result = await sourceClient.importArchive(
          projectId,
          source.id,
          name,
        );
        onImported(result.repositoryId);
      }
      setSourceId(null);
      setName("");
    } catch (caught) {
      const repositoryId =
        caught instanceof RepositoryRequestError &&
        typeof caught.body.repositoryId === "string"
          ? caught.body.repositoryId
          : undefined;
      own(source.id);
      setError({ message: message(caught), repositoryId });
      refresh();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label
          htmlFor={repository ? "zip-reimport-file" : "zip-file"}
          className="sr-only"
        >
          ZIP archive
        </label>
        <input
          ref={fileRef}
          id={repository ? "zip-reimport-file" : "zip-file"}
          type="file"
          accept=".zip,application/zip"
          disabled={progress !== null || submitting}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void choose(file);
          }}
          className="text-[13px] file:mr-3 file:rounded-md file:border file:border-border file:bg-secondary file:px-3 file:py-1.5 file:text-[13px]"
        />
        {progress ? (
          <>
            <span
              role="status"
              className="text-[13px] tabular-nums text-muted-foreground"
            >
              <Upload className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
              Uploading{" "}
              {Math.round((progress.sent / Math.max(1, progress.total)) * 100)}%
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => cancelRef.current?.()}
            >
              Cancel upload
            </Button>
          </>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        The archive is kept privately on this computer until the import finishes
        (or for 24 hours if you do not import it), then deleted. It is never
        extracted or run.
      </p>
      {pollError ? (
        <p className="text-[13px] text-destructive-text">{pollError}</p>
      ) : null}
      {source ? (
        <>
          <SourcePreviewCard source={source} />
          {source.status === "ready" ||
          source.status === "rejected" ||
          ACTIVE_STATUSES.has(source.status) ? (
            <PatternEditor
              key={source.id}
              id={repository ? "zip-reimport-patterns" : "zip-patterns"}
              patterns={source.exclusionPatterns}
              onDirtyChange={setPatternsDirty}
              // Review DB-1: a rejected archive's file is deleted at once, so there is
              // nothing left to preview again.
              disabled={source.status === "rejected"}
              onApply={async (patterns) => {
                await sourceClient.setPatterns(source.id, patterns);
                refresh();
              }}
            />
          ) : null}
          {!repository ? (
            <div className="space-y-1.5">
              <label htmlFor="zip-name" className="text-[13px] font-medium">
                Repository name
              </label>
              <input
                id="zip-name"
                value={name}
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
                className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
          ) : null}
          <Button
            type="button"
            disabled={
              submitting ||
              patternsDirty ||
              source.status !== "ready" ||
              (!repository && !name.trim())
            }
            aria-describedby={
              patternsDirty ? "zip-patterns-pending" : undefined
            }
            onClick={() => void submit()}
          >
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            {submitting
              ? "Importing…"
              : repository
                ? "Re-import from this archive"
                : "Import archive"}
          </Button>
          {patternsDirty ? (
            <p
              id="zip-patterns-pending"
              className="text-[13px] text-muted-foreground"
            >
              Apply your pattern changes first, so the preview matches what will
              be imported.
            </p>
          ) : null}
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-[13px] text-destructive-text">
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
  );
}

/** Choose a folder under a configured root, preview it, and import it. */
export function LocalImportPanel({
  projectId,
  onImported,
}: {
  projectId: string;
  onImported: (repositoryId: string) => void;
}) {
  const [roots, setRoots] = React.useState<{
    enabled: boolean;
    roots: string[];
  } | null>(null);
  const [listing, setListing] = React.useState<Awaited<
    ReturnType<typeof sourceClient.browse>
  > | null>(null);
  const [path, setPath] = React.useState("");
  const [sourceId, setSourceId] = React.useState<string | null>(null);
  const [name, setName] = React.useState("");
  // Review UI-4: what the owner chose for this folder. It outlives a new preview of the same
  // folder (changed patterns), and is ignored where it does not apply.
  const [choice, setChoice] = React.useState<{
    path: string | null;
    mode?: "git" | "files";
    branch?: string;
  }>({ path: null });
  const [error, setError] = React.useState<{
    message: string;
    repositoryId?: string;
  } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [patternsDirty, setPatternsDirty] = React.useState(false);
  const { source, error: pollError, refresh } = useSource(sourceId);
  const preview =
    source?.status === "ready" ? (source.preview as SourcePreview) : null;
  const { own, handOver } = useOwnedSource();
  const chosen = source && choice.path === source.localPath ? choice : null;
  const git = preview?.git?.usable ? preview.git : null;
  const mode = git ? (chosen?.mode ?? "git") : "files";
  const branch =
    chosen?.branch && git?.branches.includes(chosen.branch)
      ? chosen.branch
      : (git?.head ?? git?.branches[0] ?? "");
  const choose = (next: { mode?: "git" | "files"; branch?: string }) =>
    setChoice({ ...chosen, ...next, path: source?.localPath ?? null });

  React.useEffect(() => {
    const controller = new AbortController();
    sourceClient
      .localRoots(controller.signal)
      .then((result) => setRoots(result))
      .catch(() => {
        if (!controller.signal.aborted) setRoots({ enabled: false, roots: [] });
      });
    return () => controller.abort();
  }, []);

  async function browse(target: string) {
    setError(null);
    try {
      const result = await sourceClient.browse(target);
      setListing(result);
      setPath(result.path);
    } catch (caught) {
      setError({ message: message(caught) });
    }
  }

  async function inspect() {
    setBusy(true);
    setError(null);
    setSourceId(null);
    own(null);
    try {
      const { sourceId: id } = await sourceClient.createLocalSource(
        projectId,
        path,
        [],
      );
      own(id);
      setSourceId(id);
      setName(
        (current) => current || path.split("/").filter(Boolean).pop() || "",
      );
    } catch (caught) {
      setError({ message: message(caught) });
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!source) return;
    setBusy(true);
    setError(null);
    handOver();
    try {
      const result = await sourceClient.importLocal(projectId, {
        sourceId: source.id,
        name,
        mode,
        ...(mode === "git" && branch ? { branch } : {}),
      });
      onImported(result.repositoryId);
      setSourceId(null);
      setName("");
    } catch (caught) {
      const repositoryId =
        caught instanceof RepositoryRequestError &&
        typeof caught.body.repositoryId === "string"
          ? caught.body.repositoryId
          : undefined;
      own(source.id);
      setError({ message: message(caught), repositoryId });
    } finally {
      setBusy(false);
    }
  }

  if (roots === null)
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Checking
        local folders…
      </p>
    );
  if (!roots.enabled)
    return (
      <Alert variant="info">
        <AlertTitle>Local folders are turned off</AlertTitle>
        <AlertDescription>
          Revfolio reads only folders you allow. Add one or more absolute paths
          to <code>IMPORT_LOCAL_ROOTS</code> in <code>.env</code> (separated by{" "}
          <code>:</code>), then restart Revfolio. Your files are only read,
          never changed.
        </AlertDescription>
      </Alert>
    );

  return (
    <div className="space-y-3">
      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-label="Allowed folders"
      >
        {roots.roots.map((root) => (
          <Button
            key={root}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void browse(root)}
          >
            <Folder className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="font-mono">{root}</span>
          </Button>
        ))}
      </div>
      {listing ? (
        <nav
          aria-label="Folders"
          className="space-y-1 rounded-md border border-border p-2"
        >
          <p className="truncate font-mono text-xs text-muted-foreground">
            {listing.path}
          </p>
          <ul className="max-h-56 overflow-auto text-[13px]">
            {listing.parent ? (
              <li>
                <button
                  type="button"
                  className="hover:underline"
                  onClick={() => void browse(listing.parent!)}
                >
                  ..
                </button>
              </li>
            ) : null}
            {listing.directories.map((directory) => (
              <li key={directory}>
                <button
                  type="button"
                  className="font-mono hover:underline"
                  onClick={() => void browse(`${listing.path}/${directory}`)}
                >
                  {directory}/
                </button>
              </li>
            ))}
          </ul>
          {listing.truncated ? (
            <p className="text-xs text-muted-foreground">
              Only the first 500 folders are shown.
            </p>
          ) : null}
          {listing.hasGit ? (
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <FolderGit2 className="h-3 w-3" aria-hidden="true" /> This folder
              is a Git repository.
            </p>
          ) : null}
        </nav>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-1.5">
          <label htmlFor="local-path" className="text-[13px] font-medium">
            Folder
          </label>
          <input
            id="local-path"
            value={path}
            spellCheck={false}
            maxLength={4096}
            onChange={(event) => setPath(event.target.value)}
            placeholder={
              roots.roots[0] ? `${roots.roots[0]}/project` : "/path/to/project"
            }
            className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <Button
          type="button"
          disabled={busy || !path.trim()}
          onClick={() => void inspect()}
        >
          Preview folder
        </Button>
      </div>
      {pollError ? (
        <p className="text-[13px] text-destructive-text">{pollError}</p>
      ) : null}
      {source ? (
        <>
          <SourcePreviewCard source={source} />
          {preview ? (
            <fieldset className="space-y-2">
              <legend className="text-[13px] font-medium">How to import</legend>
              <label className="flex items-start gap-2 text-[13px]">
                <input
                  type="radio"
                  name="local-mode"
                  checked={mode === "git"}
                  disabled={!preview.git?.usable}
                  onChange={() => choose({ mode: "git" })}
                />
                <span>
                  Git-backed: the latest commit of a branch, with its real
                  commit id. Uncommitted changes are not included.
                  {!preview.git?.present
                    ? " (No Git repository here.)"
                    : !preview.git.usable
                      ? " (Not available for this folder.)"
                      : ""}
                </span>
              </label>
              <label className="flex items-start gap-2 text-[13px]">
                <input
                  type="radio"
                  name="local-mode"
                  checked={mode === "files"}
                  onChange={() => choose({ mode: "files" })}
                />
                <span>
                  Files only: the folder as it is now, as a source snapshot with
                  no Git history.
                </span>
              </label>
              {mode === "git" && preview.git?.usable ? (
                <div className="space-y-1">
                  <label
                    htmlFor="local-branch"
                    className="text-[13px] font-medium"
                  >
                    Branch
                  </label>
                  <select
                    id="local-branch"
                    value={branch}
                    onChange={(event) => choose({ branch: event.target.value })}
                    className="h-9 rounded-md border border-input bg-background px-2 font-mono text-sm"
                  >
                    {preview.git.branches.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </fieldset>
          ) : null}
          {source.status !== "consumed" ? (
            <PatternEditor
              key={source.id}
              id="local-patterns"
              patterns={source.exclusionPatterns}
              onDirtyChange={setPatternsDirty}
              onApply={async (patterns) => {
                await sourceClient.setPatterns(source.id, patterns);
                refresh();
              }}
            />
          ) : null}
          <div className="space-y-1.5">
            <label htmlFor="local-name" className="text-[13px] font-medium">
              Repository name
            </label>
            <input
              id="local-name"
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
              className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          <Button
            type="button"
            disabled={
              busy || patternsDirty || source.status !== "ready" || !name.trim()
            }
            aria-describedby={
              patternsDirty ? "local-patterns-pending" : undefined
            }
            onClick={() => void submit()}
          >
            {busy ? "Importing…" : "Import folder"}
          </Button>
          {patternsDirty ? (
            <p
              id="local-patterns-pending"
              className="text-[13px] text-muted-foreground"
            >
              Apply your pattern changes first, so the preview matches what will
              be imported.
            </p>
          ) : null}
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-[13px] text-destructive-text">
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
  );
}
