"use client";

import * as React from "react";
import {
  CREDENTIAL_IN_TEXT_FIELD_MESSAGE,
  isCredentialInTextFieldError,
  looksLikeGitHubCredential,
} from "@/lib/credential-text";
import Link from "next/link";
import { FolderGit2, FolderPlus, Loader2, Plus } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { EmptyState } from "@/components/ui/empty-state";
import {
  ImportProgress,
  RepositoryStatusBadge,
} from "@/components/repositories/repository-status";
import {
  LiveAnnouncer,
  usePolling,
  useStatusAnnouncement,
} from "@/components/repositories/live-updates";
import {
  AccessBadges,
  PrivateImportPanel,
} from "@/components/github/private-import";
import {
  LocalImportPanel,
  repositoryDisplayName,
  SourceBadges,
  ZipImportPanel,
} from "@/components/repositories/source-import";
import {
  formatFileCount,
  isImportActive,
  looksLikeGitHubRepositoryUrl,
  repositoryClient,
  RepositoryRequestError,
  type Project,
  type Repository,
} from "@/lib/repository-client";

const SELECTED_PROJECT_KEY = "revfolio.selectedProject";

function errorMessage(error: unknown) {
  if (error instanceof RepositoryRequestError) return error.message;
  return "The request could not be completed.";
}

export function RepositoriesView() {
  const [projects, setProjects] = React.useState<Project[] | null>(null);
  const [projectsError, setProjectsError] = React.useState<string | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [repositories, setRepositories] = React.useState<Repository[] | null>(
    null,
  );
  const [listError, setListError] = React.useState<string | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);

  const loadProjects = React.useCallback(async (preferId?: string) => {
    try {
      const { projects: loaded } = await repositoryClient.listProjects();
      setProjects(loaded);
      setProjectsError(null);
      const stored =
        preferId ?? window.localStorage.getItem(SELECTED_PROJECT_KEY);
      const next =
        loaded.find((project) => project.id === stored) ?? loaded[0] ?? null;
      setSelectedId(next?.id ?? null);
    } catch (error) {
      setProjects([]);
      setProjectsError(errorMessage(error));
    }
  }, []);

  React.useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  React.useEffect(() => {
    if (selectedId)
      window.localStorage.setItem(SELECTED_PROJECT_KEY, selectedId);
  }, [selectedId]);

  // Review C-1: only the newest request may update the list, so a late response for a
  // previously selected project (or an older poll) can never replace the current one.
  // A callback bound to an earlier project (for example the import form of a project the
  // user has since left) must neither load nor take over the request sequence.
  const latestRequest = React.useRef(0);
  const selectedRef = React.useRef(selectedId);
  React.useLayoutEffect(() => {
    selectedRef.current = selectedId;
  }, [selectedId]);
  const loadRepositories = React.useCallback(
    async (signal?: AbortSignal): Promise<boolean> => {
      if (!selectedId || selectedRef.current !== selectedId) return true;
      const request = ++latestRequest.current;
      const current = () =>
        !signal?.aborted &&
        request === latestRequest.current &&
        selectedRef.current === selectedId;
      try {
        const { repositories: loaded } =
          await repositoryClient.listRepositories(selectedId, signal);
        if (!current()) return true;
        setRepositories(loaded);
        setListError(null);
        return true;
      } catch (error) {
        if (!current()) return true;
        setListError(errorMessage(error));
        return false;
      }
    },
    [selectedId],
  );

  React.useEffect(() => {
    setRepositories(null);
    setListError(null);
    const controller = new AbortController();
    void loadRepositories(controller.signal);
    return () => controller.abort();
  }, [loadRepositories]);

  const anyActive = Boolean(
    repositories?.some(
      (repository) =>
        repository.status === "deleting" ||
        isImportActive(repository.latestImport?.status),
    ),
  );
  usePolling(loadRepositories, anyActive);
  const announcement = useStatusAnnouncement(repositories);

  if (projects === null)
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading
        projects…
      </p>
    );

  return (
    <div className="space-y-6">
      <section aria-labelledby="repositories-heading" className="space-y-1.5">
        <h1
          id="repositories-heading"
          className="text-[22px] font-semibold tracking-tight text-foreground"
        >
          Repositories
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          Import public or private GitHub repositories into a project. Revfolio
          stores a read-only copy of the default branch on this machine and
          lists its files. Imported code is never run.
        </p>
      </section>

      {projectsError ? (
        <Alert variant="destructive" role="alert">
          <AlertTitle>Projects could not be loaded</AlertTitle>
          <AlertDescription>{projectsError}</AlertDescription>
        </Alert>
      ) : null}

      {projects.length === 0 && !projectsError ? (
        <EmptyState
          icon={<FolderPlus className="h-5 w-5" aria-hidden="true" />}
          title="Create a project to get started"
          description="Projects group related repositories. Create one, then import a GitHub repository into it."
          actions={
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New project</span>
            </Button>
          }
        />
      ) : null}

      {projects.length > 0 ? (
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <label
              htmlFor="project-select"
              className="block text-[13px] font-medium text-foreground"
            >
              Project
            </label>
            <select
              id="project-select"
              value={selectedId ?? ""}
              onChange={(event) => setSelectedId(event.target.value)}
              className="h-9 min-w-56 rounded-md border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </div>
          <Button
            variant="outline"
            size="md"
            onClick={() => setCreateOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New project</span>
          </Button>
        </div>
      ) : null}

      <CreateProjectDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(project) => void loadProjects(project.id)}
      />

      {selectedId ? (
        <>
          <ImportForm
            key={selectedId}
            projectId={selectedId}
            onImported={() => void loadRepositories()}
          />
          {listError ? (
            <Alert variant="destructive" role="alert">
              <AlertTitle>Repositories could not be loaded</AlertTitle>
              <AlertDescription>{listError}</AlertDescription>
            </Alert>
          ) : null}
          <RepositoryList repositories={repositories} />
        </>
      ) : null}
      <LiveAnnouncer message={announcement} />
    </div>
  );
}

function CreateProjectDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (project: Project) => void;
}) {
  const [name, setName] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setName("");
      setError(null);
    }
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError("Enter a project name.");
      return;
    }
    // T2-05: a token pasted here never leaves the browser.
    if (looksLikeGitHubCredential(name)) {
      setName("");
      setError(CREDENTIAL_IN_TEXT_FIELD_MESSAGE);
      return;
    }
    setSubmitting(true);
    try {
      const { project } = await repositoryClient.createProject(name);
      onOpenChange(false);
      onCreated(project);
    } catch (caught) {
      if (isCredentialInTextFieldError(caught)) setName("");
      setError(errorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>
              Projects group related repositories.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="project-name" className="text-[13px] font-medium">
              Project name
            </label>
            <input
              id="project-name"
              value={name}
              maxLength={80}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "project-name-error" : undefined}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {error ? (
              <p
                id="project-name-error"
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
            <Button type="submit" disabled={submitting}>
              {submitting ? "Creating…" : "Create project"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const SOURCES = ["public", "private", "zip", "local"] as const;
type Source = (typeof SOURCES)[number];
const SOURCE_LABELS: Record<Source, string> = {
  public: "Public",
  private: "Private",
  zip: "ZIP",
  local: "Local",
};
const SOURCE_DESCRIPTIONS: Record<Source, string> = {
  public:
    "Public GitHub repositories, imported without credentials. The default branch is cloned at depth 1.",
  private:
    "Private repositories, read through a GitHub connection from Settings. The default branch is cloned at depth 1.",
  zip: "A ZIP archive from this computer. Its files become a source snapshot without Git history; nothing in it is extracted or run.",
  local:
    "A folder inside one of the folders you allowed. Import its latest Git commit, or its files as they are now.",
};

function ImportForm({
  projectId,
  onImported,
}: {
  projectId: string;
  onImported: () => void;
}) {
  const [url, setUrl] = React.useState("");
  const [error, setError] = React.useState<{
    message: string;
    repositoryId?: string;
  } | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [source, setSource] = React.useState<Source>("public");
  const sourceGroupRef = React.useRef<HTMLDivElement>(null);

  // R-14: radio-group keyboard pattern (as ThemeRadioCards): one Tab stop on the
  // checked radio; arrow keys move and select with wrap-around; Home and End jump.
  function onSourceKeyDown(event: React.KeyboardEvent, index: number) {
    const last = SOURCES.length - 1;
    const target =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (index + 1) % SOURCES.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (index - 1 + SOURCES.length) % SOURCES.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (target === null) return;
    event.preventDefault();
    setSource(SOURCES[target]);
    sourceGroupRef.current
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
      [target]?.focus();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (looksLikeGitHubCredential(url)) {
      setUrl("");
      setError({ message: CREDENTIAL_IN_TEXT_FIELD_MESSAGE });
      return;
    }
    if (!looksLikeGitHubRepositoryUrl(url)) {
      setError({
        message:
          "Enter a public GitHub repository URL, for example https://github.com/owner/name.",
      });
      return;
    }
    setSubmitting(true);
    try {
      await repositoryClient.importRepository(projectId, url.trim());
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
      setError({ message: errorMessage(caught), repositoryId });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Import a repository</CardTitle>
          <div
            ref={sourceGroupRef}
            role="radiogroup"
            aria-label="Repository source"
            className="inline-flex rounded-md border border-border p-0.5"
          >
            {SOURCES.map((value, index) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={source === value}
                tabIndex={source === value ? 0 : -1}
                onKeyDown={(event) => onSourceKeyDown(event, index)}
                onClick={() => setSource(value)}
                className={
                  source === value
                    ? "rounded px-2.5 py-1 text-[13px] font-medium bg-secondary text-foreground"
                    : "rounded px-2.5 py-1 text-[13px] text-muted-foreground hover:text-foreground"
                }
              >
                {SOURCE_LABELS[value]}
              </button>
            ))}
          </div>
        </div>
        <CardDescription>{SOURCE_DESCRIPTIONS[source]}</CardDescription>
      </CardHeader>
      <CardContent>
        {source === "private" ? (
          <PrivateImportPanel projectId={projectId} onImported={onImported} />
        ) : source === "zip" ? (
          <ZipImportPanel
            projectId={projectId}
            onImported={() => onImported()}
          />
        ) : source === "local" ? (
          <LocalImportPanel
            projectId={projectId}
            onImported={() => onImported()}
          />
        ) : (
          <form
            onSubmit={submit}
            className="flex flex-col gap-2 sm:flex-row sm:items-start"
            noValidate
          >
            <div className="flex-1 space-y-1.5">
              <label htmlFor="repository-url" className="sr-only">
                GitHub repository URL
              </label>
              <input
                id="repository-url"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://github.com/owner/repository"
                value={url}
                maxLength={2048}
                onChange={(event) => setUrl(event.target.value)}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "repository-url-error" : undefined}
                className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              {error ? (
                <p
                  id="repository-url-error"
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
              {submitting ? "Importing…" : "Import"}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function RepositoryList({
  repositories,
}: {
  repositories: Repository[] | null;
}) {
  if (repositories === null)
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading
        repositories…
      </p>
    );
  if (repositories.length === 0)
    return (
      <EmptyState
        icon={<FolderGit2 className="h-5 w-5" aria-hidden="true" />}
        title="No repositories in this project"
        description="Import a GitHub repository, a ZIP archive or a local folder above. Its files appear here once the import finishes."
      />
    );
  return (
    <section aria-label="Repositories in project">
      <ul className="divide-y divide-border rounded-lg border border-border bg-card shadow-xs">
        {repositories.map((repository) => {
          const active = isImportActive(repository.latestImport?.status);
          return (
            <li key={repository.id} className="space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <Link
                    href={`/repositories/${repository.id}`}
                    className="font-mono text-sm font-medium text-foreground hover:underline"
                  >
                    {repositoryDisplayName(repository)}
                  </Link>
                  {repository.description ? (
                    <p className="truncate text-[13px] text-muted-foreground">
                      {repository.description}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <SourceBadges repository={repository} />
                  <AccessBadges repository={repository} />
                  {repository.currentSnapshot ? (
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {formatFileCount(repository.currentSnapshot.fileCount)}
                    </span>
                  ) : null}
                  <RepositoryStatusBadge status={repository.status} />
                </div>
              </div>
              {active && repository.latestImport ? (
                <ImportProgress importSummary={repository.latestImport} />
              ) : null}
              {repository.status === "failed" &&
              repository.latestImport?.errorMessage ? (
                <p className="text-[13px] text-destructive-text">
                  {repository.latestImport.errorMessage}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
