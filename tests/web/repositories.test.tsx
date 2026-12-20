import * as React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoriesView } from "@/components/repositories/repositories-view";
import { RepositoryDetail } from "@/components/repositories/repository-detail";
import {
  CREDENTIAL_IN_TEXT_FIELD_MESSAGE,
  looksLikeGitHubCredential,
} from "@/lib/credential-text";
import type {
  ImportSummary,
  Repository,
  SnapshotFile,
} from "@/lib/repository-client";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/repositories",
  useRouter: () => ({ push }),
}));

const PROJECT = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Demo",
  repositoryCount: 1,
  createdAt: "2026-12-18T00:00:00Z",
};
const REPOSITORY_ID = "22222222-2222-4222-8222-222222222222";
const IMPORT_ID = "33333333-3333-4333-8333-333333333333";

function importSummary(overrides: Partial<ImportSummary> = {}): ImportSummary {
  return {
    id: IMPORT_ID,
    repositoryId: REPOSITORY_ID,
    status: "running",
    phase: "cloning",
    progressPercent: 42.4,
    receivedBytes: 1024,
    filesDiscovered: 0,
    attempt: 1,
    maxAttempts: 3,
    errorCode: null,
    errorMessage: null,
    commitSha: null,
    unchanged: false,
    requestedAt: "2026-12-18T00:00:00Z",
    startedAt: "2026-12-18T00:00:01Z",
    finishedAt: null,
    ...overrides,
  };
}

function repository(overrides: Partial<Repository> = {}): Repository {
  return {
    id: REPOSITORY_ID,
    projectId: PROJECT.id,
    provider: "github",
    owner: "octo",
    name: "fixture",
    webUrl: "https://github.com/octo/fixture",
    defaultBranch: "main",
    description: '<img src=x onerror="alert(1)">',
    archived: false,
    remoteSizeKb: 10,
    status: "importing",
    access: { state: "anonymous", connectionId: null, connectionLabel: null },
    visibility: "public",
    currentSnapshot: null,
    latestImport: importSummary(),
    createdAt: "2026-12-18T00:00:00Z",
    updatedAt: "2026-12-18T00:00:00Z",
    ...overrides,
  };
}

type RouteResult = { status: number; body?: unknown } | undefined;
type Route = (
  url: string,
  init: RequestInit,
) => RouteResult | Promise<RouteResult>;

/** A response the test releases explicitly, to order concurrent requests. */
function deferred() {
  let release!: (result: RouteResult) => void;
  const promise = new Promise<RouteResult>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function mockFetch(route: Route) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      const result = (await route(url, init)) ?? {
        status: 404,
        body: { error: { code: "not_found", message: "Not found." } },
      };
      return new Response(
        result.body === undefined ? null : JSON.stringify(result.body),
        {
          status: result.status,
          headers: { "content-type": "application/json" },
        },
      );
    }),
  );
  return calls;
}

beforeEach(() => {
  window.localStorage.clear();
  push.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RepositoriesView", () => {
  it("guides first use: create a project before importing", async () => {
    const calls = mockFetch((url, init) => {
      if (url === "/api/projects" && init.method === "GET")
        return { status: 200, body: { projects: [] } };
      if (url === "/api/projects" && init.method === "POST")
        return { status: 201, body: { project: PROJECT } };
      if (url.endsWith("/repositories"))
        return { status: 200, body: { repositories: [] } };
      return undefined;
    });
    render(<RepositoriesView />);
    expect(
      await screen.findByText("Create a project to get started"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New project" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(screen.getByLabelText("Project name"), {
      target: { value: "Demo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    const post = calls.find((call) => call.init.method === "POST")!;
    expect(post.init.headers).toMatchObject({
      "content-type": "application/json",
    });
    expect(post.init.body).toBe('{"name":"Demo"}');
  });

  it("shows import progress accessibly and renders untrusted text as text", async () => {
    mockFetch((url) => {
      if (url === "/api/projects")
        return { status: 200, body: { projects: [PROJECT] } };
      if (url === `/api/projects/${PROJECT.id}/repositories`)
        return { status: 200, body: { repositories: [repository()] } };
      return undefined;
    });
    const { container } = render(<RepositoriesView />);
    const link = await screen.findByRole("link", { name: "octo/fixture" });
    expect(link).toHaveAttribute("href", `/repositories/${REPOSITORY_ID}`);
    const progress = screen.getByRole("progressbar");
    expect(progress).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByText("Cloning repository")).toBeInTheDocument();
    expect(
      screen.getByText('<img src=x onerror="alert(1)">'),
    ).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("validates the URL shape before sending and shows server errors with a link to the existing repository", async () => {
    const calls = mockFetch((url, init) => {
      if (url === "/api/projects")
        return { status: 200, body: { projects: [PROJECT] } };
      if (url.endsWith("/repositories") && init.method === "POST")
        return {
          status: 409,
          body: {
            error: {
              code: "repository_exists",
              message: "This repository is already in the project.",
            },
            repositoryId: REPOSITORY_ID,
          },
        };
      if (url.endsWith("/repositories"))
        return { status: 200, body: { repositories: [] } };
      return undefined;
    });
    render(<RepositoriesView />);
    const input = await screen.findByLabelText("GitHub repository URL");
    fireEvent.change(input, {
      target: { value: "git@github.com:octo/fixture.git" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "public GitHub repository URL",
    );
    expect(calls.some((call) => call.init.method === "POST")).toBe(false);
    expect(input).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(input, {
      target: { value: "https://github.com/octo/fixture" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(
      await screen.findByText(/already in the project/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open repository" }),
    ).toHaveAttribute("href", `/repositories/${REPOSITORY_ID}`);
  });
});

describe("RepositoryDetail", () => {
  const files: SnapshotFile[] = [
    {
      ordinal: 0,
      path: "src/index.ts",
      pathUtf8: true,
      objectType: "blob",
      objectSha: "a".repeat(40),
      mode: "100644",
      sizeBytes: 26,
      included: true,
      exclusionReason: null,
      language: "typescript",
    },
    {
      ordinal: 1,
      path: "bad\\xff.ts",
      pathUtf8: false,
      objectType: "blob",
      objectSha: "b".repeat(40),
      mode: "100644",
      sizeBytes: 3,
      included: false,
      exclusionReason: "invalid_path",
      language: null,
    },
    {
      ordinal: 2,
      path: "vendor-sub",
      pathUtf8: true,
      objectType: "commit",
      objectSha: "c".repeat(40),
      mode: "160000",
      sizeBytes: null,
      included: false,
      exclusionReason: "submodule",
      language: null,
    },
  ];
  const ready = repository({
    status: "ready",
    latestImport: importSummary({
      status: "succeeded",
      phase: "done",
      progressPercent: 100,
      commitSha: "d".repeat(40),
    }),
    currentSnapshot: {
      id: "44444444-4444-4444-8444-444444444444",
      commitSha: "d".repeat(40),
      refName: "main",
      rulesVersion: 1,
      fileCount: 3,
      includedCount: 1,
      excludedCount: 2,
      includedBytes: 26,
      publishedAt: "2026-12-18T00:00:05Z",
    },
  });

  it("lists files with exclusion reasons, non-UTF-8 notes and gitlinks without sizes", async () => {
    mockFetch((url) => {
      if (url === `/api/repositories/${REPOSITORY_ID}`)
        return { status: 200, body: { repository: ready } };
      if (url === `/api/repositories/${REPOSITORY_ID}/imports`)
        return { status: 200, body: { imports: [ready.latestImport] } };
      if (url.startsWith(`/api/repositories/${REPOSITORY_ID}/files`))
        return {
          status: 200,
          body: { snapshot: ready.currentSnapshot, files, nextCursor: null },
        };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    expect(await screen.findByText("src/index.ts")).toBeInTheDocument();
    expect(screen.getByText("Unsafe or non-UTF-8 path")).toBeInTheDocument();
    expect(screen.getByText(/non-UTF-8 bytes shown as/)).toBeInTheDocument();
    expect(screen.getByText("Submodule")).toBeInTheDocument();
    const gitlinkRow = screen.getByText("vendor-sub").closest("tr")!;
    expect(gitlinkRow).toHaveTextContent("—");
    expect(
      screen.getByRole("link", { name: /View on GitHub/ }),
    ).toHaveAttribute("rel", "noopener noreferrer nofollow");
  });

  it("requires typing the full repository name before deleting", async () => {
    const calls = mockFetch((url, init) => {
      if (
        url === `/api/repositories/${REPOSITORY_ID}` &&
        init.method === "DELETE"
      )
        return { status: 202, body: { status: "deleting" } };
      if (url === `/api/repositories/${REPOSITORY_ID}`)
        return { status: 200, body: { repository: ready } };
      if (url === `/api/repositories/${REPOSITORY_ID}/imports`)
        return { status: 200, body: { imports: [] } };
      if (url.startsWith(`/api/repositories/${REPOSITORY_ID}/files`))
        return {
          status: 200,
          body: {
            snapshot: ready.currentSnapshot,
            files: [],
            nextCursor: null,
          },
        };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const confirm = await screen.findByRole("button", {
      name: "Delete repository",
    });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/to confirm/), {
      target: { value: "octo/fixtur" },
    });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/to confirm/), {
      target: { value: "octo/fixture" },
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/repositories"));
    expect(calls.filter((call) => call.init.method === "DELETE")).toHaveLength(
      1,
    );
  });

  it("offers cancellation while an import runs", async () => {
    const calls = mockFetch((url, init) => {
      if (url === `/api/imports/${IMPORT_ID}/cancel` && init.method === "POST")
        return { status: 202, body: { status: "cancel_requested" } };
      if (url === `/api/repositories/${REPOSITORY_ID}`)
        return { status: 200, body: { repository: repository() } };
      if (url === `/api/repositories/${REPOSITORY_ID}/imports`)
        return { status: 200, body: { imports: [] } };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel import" }),
    );
    await waitFor(() =>
      expect(
        calls.some((call) => call.url === `/api/imports/${IMPORT_ID}/cancel`),
      ).toBe(true),
    );
  });

  it("counts files in the singular and plural", async () => {
    const { formatFileCount } = await import("@/lib/repository-client");
    expect(formatFileCount(0)).toBe("0 files");
    expect(formatFileCount(1)).toBe("1 file");
    expect(formatFileCount(1205)).toBe("1,205 files");
  });

  it("explains a missing repository", async () => {
    mockFetch(() => undefined);
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    expect(await screen.findByText("Repository not found")).toBeInTheDocument();
  });
});

describe("live updates and races (ING-001 review C-1 to C-10)", () => {
  const OTHER = {
    ...PROJECT,
    id: "55555555-5555-4555-8555-555555555555",
    name: "Other",
  };
  const OTHER_REPOSITORY_ID = "66666666-6666-4666-8666-666666666666";
  const SNAPSHOT = {
    id: "44444444-4444-4444-8444-444444444444",
    commitSha: "d".repeat(40),
    refName: "main",
    rulesVersion: 1,
    fileCount: 2,
    includedCount: 1,
    excludedCount: 1,
    includedBytes: 26,
    publishedAt: "2026-12-18T00:00:05Z",
  };
  const ready = (snapshot = SNAPSHOT) =>
    repository({
      status: "ready",
      currentSnapshot: snapshot,
      latestImport: importSummary({
        status: "succeeded",
        phase: "done",
        progressPercent: 100,
      }),
    });
  function file(ordinal: number, path: string, included = true): SnapshotFile {
    return {
      ordinal,
      path,
      pathUtf8: true,
      objectType: "blob",
      objectSha: "a".repeat(40),
      mode: "100644",
      sizeBytes: 1,
      included,
      exclusionReason: included ? null : "binary",
      language: null,
    };
  }
  const repositoryUrl = `/api/repositories/${REPOSITORY_ID}`;
  const importsUrl = `${repositoryUrl}/imports`;
  const filesUrl = `${repositoryUrl}/files`;
  const countOf = (calls: { url: string }[], url: string) =>
    calls.filter((call) => call.url === url).length;

  afterEach(() => {
    vi.useRealTimers();
  });

  function useControlledTimers() {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout"],
    });
  }
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("never shows a late response for the previously selected project (C-1)", async () => {
    const slow = deferred();
    mockFetch((url) => {
      if (url === "/api/projects")
        return { status: 200, body: { projects: [PROJECT, OTHER] } };
      if (url === `/api/projects/${PROJECT.id}/repositories`)
        return slow.promise;
      if (url === `/api/projects/${OTHER.id}/repositories`)
        return {
          status: 200,
          body: {
            repositories: [
              repository({
                id: OTHER_REPOSITORY_ID,
                projectId: OTHER.id,
                name: "second",
                status: "ready",
                latestImport: null,
              }),
            ],
          },
        };
      return undefined;
    });
    render(<RepositoriesView />);
    fireEvent.change(await screen.findByLabelText("Project"), {
      target: { value: OTHER.id },
    });
    expect(await screen.findByText(/octo\/second/)).toBeInTheDocument();
    await act(async () => {
      slow.release({
        status: 200,
        body: { repositories: [repository({ name: "stale" })] },
      });
    });
    expect(screen.queryByText(/octo\/stale/)).not.toBeInTheDocument();
    expect(screen.getByText(/octo\/second/)).toBeInTheDocument();
  });

  it("resets the import form when the project changes (C-8)", async () => {
    mockFetch((url) => {
      if (url === "/api/projects")
        return { status: 200, body: { projects: [PROJECT, OTHER] } };
      if (url.endsWith("/repositories"))
        return { status: 200, body: { repositories: [] } };
      return undefined;
    });
    render(<RepositoriesView />);
    const input = await screen.findByPlaceholderText(
      "https://github.com/owner/repository",
    );
    fireEvent.change(input, { target: { value: "https://github.com/a/b" } });
    fireEvent.change(screen.getByLabelText("Project"), {
      target: { value: OTHER.id },
    });
    await waitFor(() =>
      expect(
        screen.getByPlaceholderText("https://github.com/owner/repository"),
      ).toHaveValue(""),
    );
  });

  it("never appends a late page after the filter changed (C-2)", async () => {
    const slowPage = deferred();
    mockFetch((url) => {
      if (url === repositoryUrl)
        return { status: 200, body: { repository: ready() } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      if (url.startsWith(filesUrl)) {
        if (url.includes("cursor=")) return slowPage.promise;
        if (url.includes("filter=excluded"))
          return {
            status: 200,
            body: {
              snapshot: SNAPSHOT,
              files: [file(1, "excluded.bin", false)],
              nextCursor: null,
            },
          };
        return {
          status: 200,
          body: {
            snapshot: SNAPSHOT,
            files: [file(0, "first.ts")],
            nextCursor: "next-page",
          },
        };
      }
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "excluded" },
    });
    expect(await screen.findByText("excluded.bin")).toBeInTheDocument();
    await act(async () => {
      slowPage.release({
        status: 200,
        body: {
          snapshot: SNAPSHOT,
          files: [file(5, "late-page.ts")],
          nextCursor: null,
        },
      });
    });
    expect(screen.queryByText("late-page.ts")).not.toBeInTheDocument();
    expect(screen.queryByText("first.ts")).not.toBeInTheDocument();
  });

  it("reloads the repository when the snapshot changed during paging (C-5)", async () => {
    const replaced = {
      ...SNAPSHOT,
      id: "77777777-7777-4777-8777-777777777777",
    };
    let current = SNAPSHOT;
    mockFetch((url) => {
      if (url === repositoryUrl)
        return { status: 200, body: { repository: ready(current) } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      if (url.startsWith(filesUrl)) {
        if (url.includes("cursor=")) {
          current = replaced;
          return {
            status: 409,
            body: {
              error: {
                code: "snapshot_changed",
                message: "The snapshot changed.",
              },
            },
          };
        }
        return {
          status: 200,
          body: {
            snapshot: current,
            files: [file(0, current === SNAPSHOT ? "old.ts" : "new.ts")],
            nextCursor: current === SNAPSHOT ? "next-page" : null,
          },
        };
      }
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("new.ts")).toBeInTheDocument();
    expect(screen.queryByText("old.ts")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Load more" }),
    ).not.toBeInTheDocument();
  });

  it("refreshes after a failed action so the controls match the server (C-6)", async () => {
    const calls = mockFetch((url, init) => {
      if (url === `/api/imports/${IMPORT_ID}/cancel` && init.method === "POST")
        return {
          status: 409,
          body: { error: { code: "conflict", message: "Already finished." } },
        };
      if (url === repositoryUrl)
        return { status: 200, body: { repository: repository() } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel import" }),
    );
    expect(await screen.findByText("Already finished.")).toBeInTheDocument();
    await waitFor(() => expect(countOf(calls, repositoryUrl)).toBe(2));
  });

  it("links the delete confirmation input to its error (C-9)", async () => {
    mockFetch((url, init) => {
      if (url === repositoryUrl && init.method === "DELETE")
        return {
          status: 500,
          body: { error: { code: "internal", message: "Try again later." } },
        };
      if (url === repositoryUrl)
        return { status: 200, body: { repository: ready() } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      if (url.startsWith(filesUrl))
        return {
          status: 200,
          body: { snapshot: SNAPSHOT, files: [], nextCursor: null },
        };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const input = await screen.findByLabelText(/to confirm/);
    expect(input).not.toHaveAttribute("aria-invalid");
    fireEvent.change(input, { target: { value: "octo/fixture" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete repository" }));
    expect(await screen.findByText("Try again later.")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", "delete-confirm-error");
    expect(document.getElementById("delete-confirm-error")).toHaveTextContent(
      "Try again later.",
    );
  });

  it("shows when live updates fail, backs off, and recovers (C-3, C-10)", async () => {
    useControlledTimers();
    let failing = true;
    const calls = mockFetch((url) => {
      if (url === repositoryUrl)
        return failing && calls.length > 2
          ? {
              status: 503,
              body: { error: { code: "unavailable", message: "Down." } },
            }
          : { status: 200, body: { repository: repository() } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    await screen.findByRole("button", { name: "Cancel import" });
    await advance(2000);
    expect(await screen.findByText("Live updates paused")).toBeInTheDocument();
    // After one failure the next poll waits 4 s, not 2 s.
    const afterFailure = countOf(calls, repositoryUrl);
    await advance(2500);
    expect(countOf(calls, repositoryUrl)).toBe(afterFailure);
    failing = false;
    await advance(2000);
    await waitFor(() =>
      expect(screen.queryByText("Live updates paused")).not.toBeInTheDocument(),
    );
  });

  it("pauses polling while the tab is hidden and polls at once when shown (C-10)", async () => {
    useControlledTimers();
    const calls = mockFetch((url) => {
      if (url === repositoryUrl)
        return { status: 200, body: { repository: repository() } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      return undefined;
    });
    let visibility: DocumentVisibilityState = "hidden";
    const spy = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility);
    try {
      render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
      await screen.findByRole("button", { name: "Cancel import" });
      const before = countOf(calls, repositoryUrl);
      await advance(10_000);
      expect(countOf(calls, repositoryUrl)).toBe(before);
      visibility = "visible";
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await waitFor(() =>
        expect(countOf(calls, repositoryUrl)).toBe(before + 1),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("stops polling and explains when the repository was deleted elsewhere (C-3, C-7)", async () => {
    useControlledTimers();
    let deleted = false;
    const calls = mockFetch((url) => {
      if (url === repositoryUrl && !deleted)
        return {
          status: 200,
          body: { repository: repository({ status: "deleting" }) },
        };
      if (url === importsUrl && !deleted)
        return { status: 200, body: { imports: [] } };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    await screen.findByText(/octo\/fixture/);
    deleted = true;
    await advance(2000);
    expect(await screen.findByText("Repository deleted")).toBeInTheDocument();
    const after = countOf(calls, repositoryUrl);
    await advance(10_000);
    expect(countOf(calls, repositoryUrl)).toBe(after);
  });

  it("ignores an import that finishes after the user switched projects (review N-1)", async () => {
    const slowImport = deferred();
    const slowOther = deferred();
    mockFetch((url, init) => {
      if (url === "/api/projects")
        return { status: 200, body: { projects: [PROJECT, OTHER] } };
      if (
        url === `/api/projects/${PROJECT.id}/repositories` &&
        init.method === "POST"
      )
        return slowImport.promise;
      if (url === `/api/projects/${PROJECT.id}/repositories`)
        return {
          status: 200,
          body: { repositories: [repository({ name: "from-first" })] },
        };
      if (url === `/api/projects/${OTHER.id}/repositories`)
        return slowOther.promise;
      return undefined;
    });
    render(<RepositoriesView />);
    await screen.findByText(/octo\/from-first/);
    fireEvent.change(
      screen.getByPlaceholderText("https://github.com/owner/repository"),
      { target: { value: "https://github.com/octo/new" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /^Import/ }));
    fireEvent.change(screen.getByLabelText("Project"), {
      target: { value: OTHER.id },
    });
    await act(async () => {
      slowImport.release({
        status: 201,
        body: { repositoryId: REPOSITORY_ID, importId: IMPORT_ID },
      });
    });
    await act(async () => {
      slowOther.release({
        status: 200,
        body: {
          repositories: [
            repository({
              id: OTHER_REPOSITORY_ID,
              projectId: OTHER.id,
              name: "second",
              status: "ready",
              latestImport: null,
            }),
          ],
        },
      });
    });
    expect(await screen.findByText(/octo\/second/)).toBeInTheDocument();
    expect(screen.queryByText(/octo\/from-first/)).not.toBeInTheDocument();
  });

  it("announces a failed re-import of a repository that keeps its snapshot (review C-4)", async () => {
    useControlledTimers();
    let current = repository({ currentSnapshot: SNAPSHOT, status: "ready" });
    mockFetch((url) => {
      if (url === repositoryUrl)
        return { status: 200, body: { repository: current } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      if (url.startsWith(filesUrl))
        return {
          status: 200,
          body: { snapshot: SNAPSHOT, files: [], nextCursor: null },
        };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    await screen.findByRole("button", { name: "Cancel import" });
    const region = document.querySelector('[aria-live="polite"]')!;
    current = repository({
      currentSnapshot: SNAPSHOT,
      status: "ready",
      latestImport: importSummary({
        status: "failed",
        phase: "done",
        errorCode: "clone_failed",
        errorMessage: "The clone failed.",
      }),
    });
    await advance(2000);
    await waitFor(() =>
      expect(region).toHaveTextContent("octo/fixture: Import failed."),
    );
  });

  it("does not promise automatic retries after a failed action when nothing polls (review N-2)", async () => {
    let down = false;
    mockFetch((url, init) => {
      if (down)
        return {
          status: 503,
          body: { error: { code: "unavailable", message: "Down." } },
        };
      if (url === importsUrl && init.method === "POST") return undefined;
      if (url === repositoryUrl)
        return { status: 200, body: { repository: ready() } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      if (url.startsWith(filesUrl))
        return {
          status: 200,
          body: { snapshot: SNAPSHOT, files: [], nextCursor: null },
        };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    const reimport = await screen.findByRole("button", { name: /Re-import/ });
    down = true;
    fireEvent.click(reimport);
    expect(await screen.findByText("Action failed")).toBeInTheDocument();
    await waitFor(() => expect(reimport).toBeEnabled());
    expect(screen.queryByText("Live updates paused")).not.toBeInTheDocument();
  });

  it("restarts the file list when a snapshot change leaves the snapshot id as it was (review N-3)", async () => {
    let pagedOnce = false;
    mockFetch((url) => {
      if (url === repositoryUrl)
        return { status: 200, body: { repository: ready() } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      if (url.startsWith(filesUrl)) {
        if (url.includes("cursor=") && !pagedOnce) {
          pagedOnce = true;
          return {
            status: 409,
            body: {
              error: { code: "snapshot_changed", message: "Changed." },
            },
          };
        }
        return {
          status: 200,
          body: {
            snapshot: SNAPSHOT,
            files: [file(0, pagedOnce ? "restarted.ts" : "first.ts")],
            nextCursor: pagedOnce ? null : "next-page",
          },
        };
      }
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("restarted.ts")).toBeInTheDocument();
    expect(screen.queryByText(/Reloading/)).not.toBeInTheDocument();
  });

  it("announces status changes politely, but not the first load (C-4)", async () => {
    useControlledTimers();
    let current = repository();
    mockFetch((url) => {
      if (url === repositoryUrl)
        return { status: 200, body: { repository: current } };
      if (url === importsUrl) return { status: 200, body: { imports: [] } };
      if (url.startsWith(filesUrl))
        return {
          status: 200,
          body: { snapshot: SNAPSHOT, files: [], nextCursor: null },
        };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    await screen.findByRole("button", { name: "Cancel import" });
    const region = document.querySelector('[aria-live="polite"]')!;
    expect(region).toHaveAttribute("role", "status");
    expect(region).toHaveTextContent("");
    current = repository({
      latestImport: importSummary({ phase: "discovering" }),
    });
    await advance(2000);
    await waitFor(() =>
      expect(region).toHaveTextContent("octo/fixture: Discovering files."),
    );
    current = ready();
    await advance(2000);
    await waitFor(() =>
      expect(region).toHaveTextContent("octo/fixture: Ready."),
    );
  });
});

describe("credentials in text fields (T2-05)", () => {
  // Built at run time; neither is a real credential.
  const FINE_GRAINED = `github_pat_11${"Ui7_".repeat(15)}`;
  const CLASSIC = `ghp_${"Ui7".repeat(12)}`;

  function projects(created: unknown[] = []) {
    return mockFetch((url, init) => {
      if (url === "/api/projects" && init.method === "POST") {
        created.push(init.body);
        return {
          status: 400,
          body: {
            error: {
              code: "credential_in_text_field",
              message: CREDENTIAL_IN_TEXT_FIELD_MESSAGE,
            },
          },
        };
      }
      if (url === "/api/projects")
        return { status: 200, body: { projects: [PROJECT] } };
      if (url.endsWith("/repositories") && init.method === "POST") {
        created.push(init.body);
        return undefined;
      }
      if (url.endsWith("/repositories"))
        return { status: 200, body: { repositories: [] } };
      return undefined;
    });
  }

  it("refuses a token typed as a project name in the browser and clears the field", async () => {
    const created: unknown[] = [];
    projects(created);
    render(<RepositoriesView />);
    fireEvent.click(await screen.findByRole("button", { name: "New project" }));
    await screen.findByRole("dialog");
    const name = screen.getByLabelText("Project name");
    fireEvent.change(name, { target: { value: `Team ${FINE_GRAINED}` } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    expect(
      await screen.findByText(/This looks like a GitHub token/),
    ).toBeInTheDocument();
    expect(name).toHaveValue("");
    expect(created).toEqual([]);
  });

  it("clears the project name when the server refuses it as a credential", async () => {
    const created: unknown[] = [];
    projects(created);
    render(<RepositoriesView />);
    fireEvent.click(await screen.findByRole("button", { name: "New project" }));
    await screen.findByRole("dialog");
    const name = screen.getByLabelText("Project name");
    fireEvent.change(name, { target: { value: "Ordinary name" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    expect(
      await screen.findByText(/This looks like a GitHub token/),
    ).toBeInTheDocument();
    expect(name).toHaveValue("");
    expect(created).toHaveLength(1);
  });

  it("refuses a token inside a repository URL in the browser and clears the field", async () => {
    const created: unknown[] = [];
    projects(created);
    render(<RepositoriesView />);
    const input = await screen.findByLabelText("GitHub repository URL");
    fireEvent.change(input, {
      target: { value: `https://github.com/octo/${CLASSIC}` },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This looks like a GitHub token",
    );
    expect(input).toHaveValue("");
    expect(created).toEqual([]);
    expect(document.body.innerHTML).not.toContain(CLASSIC.slice(4));
  });

  it("recognizes the same values as the API", async () => {
    const { containsGitHubCredential } =
      await import("../../packages/ingestion/src/credentials.ts");
    for (const value of [
      FINE_GRAINED,
      CLASSIC,
      `gho_${"Ui7".repeat(12)}`,
      `ghu_${"Ui7".repeat(12)}`,
      `ghs_${"Ui7".repeat(12)}`,
      `ghr_${"Ui7".repeat(12)}`,
      "ghp_test",
      "github_pat_short",
      "https://github.com/octo/hello",
    ])
      expect(looksLikeGitHubCredential(value), value).toBe(
        containsGitHubCredential(value),
      );
  });
});
