import * as React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoriesView } from "@/components/repositories/repositories-view";
import { RepositoryDetail } from "@/components/repositories/repository-detail";
import {
  LocalImportPanel,
  PatternEditor,
  ZipImportPanel,
} from "@/components/repositories/source-import";
import type { ImportSource, Repository } from "@/lib/repository-client";

/** ING-003: ZIP and local-folder import UI. */

vi.mock("next/navigation", () => ({
  usePathname: () => "/repositories",
  useRouter: () => ({ push: vi.fn() }),
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const REPOSITORY_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_ID = "55555555-5555-4555-8555-555555555555";

type RouteResult = { status: number; body?: unknown } | undefined;

function mockFetch(route: (url: string, init: RequestInit) => RouteResult) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      const result = route(url, init) ?? {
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

/** An XMLHttpRequest whose upload stays in progress until `finish` or an abort. */
function heldXhr() {
  const state = { sends: 0, aborts: 0, finish: () => undefined as void };
  class HeldXhr {
    status = 0;
    responseText = "";
    responseType = "";
    timeout = 0;
    upload = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    open() {}
    setRequestHeader() {}
    send() {
      state.sends += 1;
      state.finish = () => {
        this.status = 201;
        this.responseText = JSON.stringify({ sourceId: SOURCE_ID });
        this.onload?.();
      };
    }
    abort() {
      state.aborts += 1;
      this.onabort?.();
    }
  }
  vi.stubGlobal("XMLHttpRequest", HeldXhr);
  return state;
}

/** A minimal XMLHttpRequest: records the upload and answers with `response`. */
function mockXhr(response: { status: number; body: unknown }) {
  const sent: {
    url: string;
    headers: Record<string, string>;
    body: unknown;
  }[] = [];
  class FakeXhr {
    status = 0;
    responseText = "";
    responseType = "";
    upload: {
      onprogress: ((event: { loaded: number; total: number }) => void) | null;
    } = {
      onprogress: null,
    };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    private url = "";
    private headers: Record<string, string> = {};
    open(_method: string, url: string) {
      this.url = url;
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
    send(body: unknown) {
      sent.push({ url: this.url, headers: this.headers, body });
      queueMicrotask(() => {
        this.upload.onprogress?.({ loaded: 7, total: 7 });
        this.status = response.status;
        this.responseText = JSON.stringify(response.body);
        this.onload?.();
      });
    }
    abort() {
      this.onabort?.();
    }
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  return sent;
}

function source(overrides: Partial<ImportSource> = {}): ImportSource {
  return {
    id: SOURCE_ID,
    projectId: PROJECT_ID,
    repositoryId: null,
    kind: "archive",
    status: "ready",
    byteSize: 7,
    originalName: "demo.zip",
    localPath: null,
    exclusionPatterns: [],
    preview: {
      version: 1,
      kind: "archive",
      entries: 4,
      candidates: 2,
      candidateBytes: 30,
      excluded: 2,
      reasons: { sensitive: 1, vcs_metadata: 1 },
      examples: [
        { path: ".env", reason: "sensitive", sizeBytes: 5 },
        {
          path: '<img src=x onerror="alert(1)">',
          reason: "vcs_metadata",
          sizeBytes: 1,
        },
      ],
      warnings: ["duplicate_of_repositories:2"],
      archiveBytes: 7,
      declaredBytes: 40,
    },
    error: null,
    createdAt: "2026-12-21T00:00:00Z",
    expiresAt: "2026-12-22T00:00:00Z",
    ...overrides,
  };
}

function archiveRepository(overrides: Partial<Repository> = {}): Repository {
  return {
    id: REPOSITORY_ID,
    projectId: PROJECT_ID,
    provider: "archive",
    owner: null,
    name: "demo",
    webUrl: null,
    local: null,
    exclusionPatterns: ["docs/"],
    defaultBranch: null,
    description: null,
    archived: null,
    remoteSizeKb: null,
    status: "ready",
    access: { state: "anonymous", connectionId: null, connectionLabel: null },
    visibility: null,
    currentSnapshot: {
      id: "44444444-4444-4444-8444-444444444444",
      history: "none",
      commitSha: null,
      refName: null,
      treeSha: "e".repeat(40),
      rulesVersion: 2,
      fileCount: 3,
      includedCount: 2,
      excludedCount: 1,
      includedBytes: 30,
      publishedAt: "2026-12-21T00:00:05Z",
    },
    latestImport: null,
    createdAt: "2026-12-21T00:00:00Z",
    updatedAt: "2026-12-21T00:00:00Z",
    ...overrides,
  };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("pattern editor (review UI-5)", () => {
  const field = () => screen.getByLabelText("Exclusion patterns");
  const type = (value: string) =>
    fireEvent.change(field(), { target: { value } });

  it("keeps unapplied edits when polling delivers the same or other patterns", () => {
    const onApply = vi.fn(async () => undefined);
    const editor = (patterns: string[]) => (
      <PatternEditor id="p" patterns={patterns} onApply={onApply} />
    );
    const view = render(editor(["docs/"]));
    type("docs/\n*.log");
    view.rerender(editor(["docs/"])); // A new array with equal content, as every poll makes.
    expect(field()).toHaveValue("docs/\n*.log");
    view.rerender(editor(["changed-elsewhere/"]));
    expect(field()).toHaveValue("docs/\n*.log");
    expect(screen.getByRole("button", { name: /Apply/ })).toBeEnabled();
  });

  it("does not eat a line break while the owner is typing", () => {
    const editor = (patterns: string[]) => (
      <PatternEditor
        id="p"
        patterns={patterns}
        onApply={async () => undefined}
      />
    );
    const view = render(editor(["docs/"]));
    type("docs/\n");
    view.rerender(editor(["docs/"]));
    expect(field()).toHaveValue("docs/\n");
  });

  it("follows the saved patterns when there are no edits, and after applying them", async () => {
    let applied: string[] = [];
    const editor = (patterns: string[]) => (
      <PatternEditor
        id="p"
        patterns={patterns}
        onApply={async (next) => {
          applied = next;
        }}
      />
    );
    const view = render(editor(["a/"]));
    view.rerender(editor(["b/"]));
    expect(field()).toHaveValue("b/");
    type("b/\nb/\nc/");
    fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
    await waitFor(() => expect(applied).toEqual(["b/", "b/", "c/"]));
    await waitFor(() => expect(field()).toBeEnabled());
    view.rerender(editor(["b/", "c/"])); // Normalised by the API.
    expect(field()).toHaveValue("b/\nc/");
    expect(screen.getByRole("button", { name: /Apply/ })).toBeDisabled();
  });
});

describe("ZIP import", () => {
  it("uploads, previews as text, and imports with the previewed source", async () => {
    const sent = mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    const calls = mockFetch((url, init) => {
      if (url === `/api/sources/${SOURCE_ID}`)
        return { status: 200, body: { source: source() } };
      if (
        url === `/api/projects/${PROJECT_ID}/repositories/archive` &&
        init.method === "POST"
      )
        return {
          status: 202,
          body: { repositoryId: REPOSITORY_ID, importId: SOURCE_ID },
        };
      return undefined;
    });
    const onImported = vi.fn();
    const { container } = render(
      <ZipImportPanel projectId={PROJECT_ID} onImported={onImported} />,
    );
    const file = new File([new Uint8Array([0x50, 0x4b, 3, 4])], "My Demo.zip", {
      type: "application/zip",
    });
    fireEvent.change(screen.getByLabelText("ZIP archive"), {
      target: { files: [file] },
    });

    expect(await screen.findByText("To import")).toBeInTheDocument();
    expect(sent[0]!.url).toBe(`/api/projects/${PROJECT_ID}/uploads`);
    expect(sent[0]!.headers["content-type"]).toBe("application/zip");
    expect(sent[0]!.headers["x-revfolio-filename"]).toBe("My%20Demo.zip");
    expect(sent[0]!.body).toBe(file);
    expect(
      screen.getByText(
        "An identical archive is already the current snapshot of other repositories (2)",
      ),
    ).toBeInTheDocument();
    // Untrusted names are text, never markup.
    expect(
      screen.getByText('<img src=x onerror="alert(1)">'),
    ).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByLabelText("Repository name")).toHaveValue("My Demo");

    fireEvent.click(screen.getByRole("button", { name: "Import archive" }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(REPOSITORY_ID));
    const post = calls.find((call) =>
      call.url.endsWith("/repositories/archive"),
    )!;
    expect(JSON.parse(post.init.body as string)).toEqual({
      sourceId: SOURCE_ID,
      name: "My Demo",
    });
  });

  it("blocks importing until pattern edits are applied and the new preview is ready", async () => {
    mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    let current = source();
    const calls = mockFetch((url, init) => {
      if (
        url === `/api/sources/${SOURCE_ID}/exclusions` &&
        init.method === "PUT"
      ) {
        current = source({
          status: "inspecting",
          preview: null,
          exclusionPatterns: ["docs/"],
        });
        return {
          status: 202,
          body: { sourceId: SOURCE_ID, status: "received" },
        };
      }
      if (url === `/api/sources/${SOURCE_ID}`)
        return { status: 200, body: { source: current } };
      return undefined;
    });
    render(<ZipImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />);
    const file = new File([new Uint8Array([0x50, 0x4b, 3, 4])], "demo.zip");
    fireEvent.change(screen.getByLabelText("ZIP archive"), {
      target: { files: [file] },
    });
    const importButton = await screen.findByRole("button", {
      name: "Import archive",
    });
    expect(importButton).toBeEnabled();

    fireEvent.change(screen.getByLabelText("Exclusion patterns"), {
      target: { value: "docs/" },
    });
    expect(importButton).toBeDisabled();
    expect(
      screen.getByText(/Apply your pattern changes first/),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Apply and preview again" }),
    );
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith("/exclusions"))).toBe(true),
    );
    const put = calls.find((call) => call.url.endsWith("/exclusions"))!;
    expect(JSON.parse(put.init.body as string)).toEqual({
      patterns: ["docs/"],
    });
    // While the new preview is computed the import stays unavailable.
    expect(
      await screen.findByText(/Preparing the preview/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Import archive" }),
    ).toBeDisabled();
  });

  it("explains a rejected archive and shows its detail as text", async () => {
    mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    mockFetch((url) =>
      url === `/api/sources/${SOURCE_ID}`
        ? {
            status: 200,
            body: {
              source: source({
                status: "rejected",
                preview: {
                  rejected: true,
                  code: "archive_ambiguous",
                  message: "x",
                  detail: "a/b and a/B",
                },
                error: {
                  code: "archive_ambiguous",
                  message: "The archive has ambiguous paths.",
                },
              }),
            },
          }
        : undefined,
    );
    render(<ZipImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("ZIP archive"), {
      target: { files: [new File(["PK"], "bad.zip")] },
    });
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/ambiguous paths/)).toBeInTheDocument();
    expect(within(alert).getByText("a/b and a/B")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Import archive" }),
    ).toBeDisabled();
  });

  const choose = (name = "demo.zip") =>
    fireEvent.change(screen.getByLabelText("ZIP archive"), {
      target: { files: [new File(["PK"], name)] },
    });
  const abandoned = (calls: { url: string; init: RequestInit }[]) =>
    calls
      .filter((call) => call.init.method === "DELETE")
      .map((call) => call.url);
  const flush = () =>
    act(async () => new Promise((done) => setTimeout(done, 20)));

  it("aborts the upload when the panel goes away (review UI-2)", async () => {
    const xhr = heldXhr();
    mockFetch(() => undefined);
    const view = render(
      <ZipImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />,
    );
    choose();
    await screen.findByText(/Uploading/);
    expect(xhr).toMatchObject({ sends: 1, aborts: 0 });
    expect(screen.getByLabelText("ZIP archive")).toBeDisabled();
    view.unmount();
    expect(xhr.aborts).toBe(1);
  });

  it("aborts the upload when another source is chosen with the arrow keys (review UI-2)", async () => {
    const xhr = heldXhr();
    mockFetch((url) =>
      url === "/api/projects"
        ? {
            status: 200,
            body: {
              projects: [
                {
                  id: PROJECT_ID,
                  name: "P",
                  repositoryCount: 0,
                  createdAt: "2026-12-21T00:00:00Z",
                },
              ],
            },
          }
        : { status: 200, body: { repositories: [], connections: [] } },
    );
    render(<RepositoriesView />);
    fireEvent.click(await screen.findByRole("radio", { name: /ZIP/ }));
    choose();
    await screen.findByText(/Uploading/);
    fireEvent.keyDown(screen.getByRole("radio", { name: /ZIP/ }), {
      key: "ArrowRight",
    });
    expect(xhr.aborts).toBe(1);
  });

  it("abandons a source that is replaced or left behind (review UI-3)", async () => {
    mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    const calls = mockFetch((url, init) =>
      init.method === "DELETE"
        ? { status: 204 }
        : url === `/api/sources/${SOURCE_ID}`
          ? { status: 200, body: { source: source() } }
          : undefined,
    );
    const view = render(
      <ZipImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />,
    );
    choose();
    await screen.findByRole("button", { name: "Import archive" });
    expect(abandoned(calls)).toEqual([]);
    choose("other.zip");
    await screen.findByRole("button", { name: "Import archive" });
    expect(abandoned(calls)).toEqual([`/api/sources/${SOURCE_ID}`]);
    view.unmount();
    await flush();
    expect(abandoned(calls)).toHaveLength(2);
  });

  it("abandons an upload that finishes after the panel went away (review UI-3)", async () => {
    const xhr = heldXhr();
    const calls = mockFetch(() => ({ status: 204 }));
    const view = render(
      <ZipImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />,
    );
    choose();
    await screen.findByText(/Uploading/);
    xhr.finish(); // Received by the API just before the abort.
    view.unmount();
    await flush();
    expect(abandoned(calls)).toEqual([`/api/sources/${SOURCE_ID}`]);
  });

  it("never abandons a source being imported, and takes it back if that fails (review UI-3)", async () => {
    mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    let accept = false;
    const calls = mockFetch((url, init) => {
      if (init.method === "DELETE") return { status: 204 };
      if (url.endsWith("/repositories/archive"))
        return accept
          ? {
              status: 202,
              body: { repositoryId: REPOSITORY_ID, importId: SOURCE_ID },
            }
          : {
              status: 507,
              body: { error: { code: "storage_quota", message: "Full." } },
            };
      return url === `/api/sources/${SOURCE_ID}`
        ? { status: 200, body: { source: source() } }
        : undefined;
    });
    const onImported = vi.fn();
    const first = render(
      <ZipImportPanel projectId={PROJECT_ID} onImported={onImported} />,
    );
    choose();
    fireEvent.click(
      await screen.findByRole("button", { name: "Import archive" }),
    );
    expect(await screen.findByText("Full.")).toBeInTheDocument();
    first.unmount();
    await flush();
    expect(abandoned(calls)).toHaveLength(1);

    accept = true;
    const second = render(
      <ZipImportPanel projectId={PROJECT_ID} onImported={onImported} />,
    );
    choose();
    fireEvent.click(
      await screen.findByRole("button", { name: "Import archive" }),
    );
    // Leaving while the request is under way must not undo it.
    second.unmount();
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(REPOSITORY_ID));
    await flush();
    expect(abandoned(calls)).toHaveLength(1);
  });

  it("accepts no other file while an import is being requested (review UI-3)", async () => {
    mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    let answer: () => void = () => undefined;
    const calls = mockFetch((url, init) =>
      init.method === "DELETE"
        ? { status: 204 }
        : url === `/api/sources/${SOURCE_ID}`
          ? { status: 200, body: { source: source() } }
          : undefined,
    );
    const answered = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith("/repositories/archive"))
        return answered(url, init);
      await new Promise<void>((done) => (answer = done));
      return new Response(
        JSON.stringify({ error: { code: "storage_quota", message: "Full." } }),
        { status: 507, headers: { "content-type": "application/json" } },
      );
    });
    render(<ZipImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />);
    choose();
    fireEvent.click(
      await screen.findByRole("button", { name: "Import archive" }),
    );
    expect(await screen.findByLabelText("ZIP archive")).toBeDisabled();
    choose("other.zip");
    await flush();
    answer();
    expect(await screen.findByText("Full.")).toBeInTheDocument();
    // The archive on screen is still there, and can be imported again.
    expect(abandoned(calls)).toEqual([]);
    expect(screen.getByLabelText("ZIP archive")).toBeEnabled();
  });

  it("shows why a re-import archive was rejected before its patterns arrived (review DB-1)", async () => {
    mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    const calls = mockFetch((url, init) =>
      init.method === "PUT"
        ? {
            status: 409,
            body: {
              error: {
                code: "source_not_editable",
                message: "This source can no longer be changed.",
              },
            },
          }
        : url === `/api/sources/${SOURCE_ID}`
          ? {
              status: 200,
              body: {
                source: source({
                  status: "rejected",
                  preview: null,
                  error: { code: "too_large", message: "Too large." },
                }),
              },
            }
          : undefined,
    );
    render(
      <ZipImportPanel
        projectId={PROJECT_ID}
        repository={archiveRepository()}
        onImported={vi.fn()}
      />,
    );
    choose();
    expect(await screen.findByText(/Too large\./)).toBeInTheDocument();
    expect(screen.queryByText(/no longer be changed/)).toBeNull();
    expect(abandoned(calls)).toEqual([]);
  });

  it("disables pattern edits for every rejected archive (review DB-1)", async () => {
    mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    mockFetch((url) =>
      url === `/api/sources/${SOURCE_ID}`
        ? {
            status: 200,
            body: {
              source: source({
                status: "rejected",
                preview: {
                  rejected: true,
                  code: "too_many_files",
                  message: "x",
                },
                error: { code: "too_many_files", message: "Too many files." },
              }),
            },
          }
        : undefined,
    );
    render(<ZipImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />);
    choose();
    expect(await screen.findByLabelText("Exclusion patterns")).toBeDisabled();
  });

  it("keeps a token-shaped file name in the browser (review API-1)", async () => {
    const sent = mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    mockFetch(() => undefined);
    render(<ZipImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />);
    const token = `ghp_${"a1B2".repeat(9)}`;
    choose(`${token}.zip`);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/looks like a GitHub token/);
    expect(alert).not.toHaveTextContent(token);
    expect(sent).toHaveLength(0);
  });

  it("refuses a file that is not a .zip without uploading", async () => {
    const sent = mockXhr({ status: 201, body: { sourceId: SOURCE_ID } });
    mockFetch(() => undefined);
    render(<ZipImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("ZIP archive"), {
      target: { files: [new File(["x"], "notes.txt")] },
    });
    expect(await screen.findByText("Choose a .zip file.")).toBeInTheDocument();
    expect(sent).toHaveLength(0);
  });
});

describe("local import", () => {
  it("explains how to allow folders when none are configured", async () => {
    mockFetch((url) =>
      url === "/api/local/roots"
        ? { status: 200, body: { enabled: false, supported: null, roots: [] } }
        : undefined,
    );
    render(<LocalImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />);
    expect(
      await screen.findByText("Local folders are turned off"),
    ).toBeInTheDocument();
    expect(screen.getByText("IMPORT_LOCAL_ROOTS")).toBeInTheDocument();
  });

  it("keeps the chosen import mode and branch across a new preview of the folder (review UI-4)", async () => {
    const git = (branches: string[]) => ({
      version: 1 as const,
      kind: "local" as const,
      entries: 3,
      candidates: 3,
      candidateBytes: 12,
      excluded: 0,
      reasons: {},
      examples: [],
      warnings: [],
      git: { present: true, usable: true, head: "main", branches },
    });
    const base = {
      kind: "local" as const,
      localPath: "/work/app",
      originalName: null,
    };
    let current = source({ ...base, preview: git(["dev", "main"]) });
    const calls = mockFetch((url, init) => {
      if (url === "/api/local/roots")
        return {
          status: 200,
          body: { enabled: true, supported: true, roots: ["/work"] },
        };
      if (url.endsWith("/local-sources"))
        return { status: 201, body: { sourceId: SOURCE_ID } };
      if (url.endsWith("/exclusions")) {
        const { patterns } = JSON.parse(init.body as string) as {
          patterns: string[];
        };
        current = source({
          ...base,
          preview: git(["dev", "main"]),
          exclusionPatterns: patterns,
        });
        return { status: 202, body: { sourceId: SOURCE_ID } };
      }
      if (url === `/api/sources/${SOURCE_ID}`)
        return { status: 200, body: { source: current } };
      if (url.endsWith("/repositories/local"))
        return {
          status: 409,
          body: { error: { code: "x", message: "Later." } },
        };
      return undefined;
    });
    render(<LocalImportPanel projectId={PROJECT_ID} onImported={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText("Folder"), {
      target: { value: "/work/app" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview folder" }));
    const repreview = async (pattern: string) => {
      fireEvent.change(screen.getByLabelText("Exclusion patterns"), {
        target: { value: pattern },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Apply and preview again" }),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Import folder" }),
        ).toBeEnabled(),
      );
    };
    // The branch survives a new preview…
    fireEvent.change(await screen.findByLabelText("Branch"), {
      target: { value: "dev" },
    });
    await repreview("a/");
    expect(screen.getByLabelText("Branch")).toHaveValue("dev");
    // …and so does "Files only", which is also what is requested.
    fireEvent.click(screen.getByRole("radio", { name: /Files only/ }));
    await repreview("b/");
    expect(screen.getByRole("radio", { name: /Files only/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Import folder" }));
    await screen.findByText("Later.");
    const post = calls.find((call) =>
      call.url.endsWith("/repositories/local"),
    )!;
    expect(JSON.parse(post.init.body as string)).toEqual({
      sourceId: SOURCE_ID,
      name: "app",
      mode: "files",
    });
  });

  it("previews a folder and imports the chosen Git branch", async () => {
    const local = source({
      kind: "local",
      localPath: "/work/app",
      originalName: null,
      preview: {
        version: 1,
        kind: "local",
        entries: 3,
        candidates: 3,
        candidateBytes: 12,
        excluded: 0,
        reasons: {},
        examples: [],
        warnings: [],
        git: {
          present: true,
          usable: true,
          head: "main",
          branches: ["dev", "main"],
        },
      },
    });
    const calls = mockFetch((url, init) => {
      if (url === "/api/local/roots")
        return {
          status: 200,
          body: { enabled: true, supported: true, roots: ["/work"] },
        };
      if (
        url === `/api/projects/${PROJECT_ID}/local-sources` &&
        init.method === "POST"
      )
        return { status: 201, body: { sourceId: SOURCE_ID } };
      if (url === `/api/sources/${SOURCE_ID}`)
        return { status: 200, body: { source: local } };
      if (url === `/api/projects/${PROJECT_ID}/repositories/local`)
        return {
          status: 202,
          body: { repositoryId: REPOSITORY_ID, importId: SOURCE_ID },
        };
      return undefined;
    });
    const onImported = vi.fn();
    render(<LocalImportPanel projectId={PROJECT_ID} onImported={onImported} />);
    fireEvent.change(await screen.findByLabelText("Folder"), {
      target: { value: "/work/app" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview folder" }));
    expect(await screen.findByLabelText("Branch")).toHaveValue("main");
    expect(screen.getByRole("radio", { name: /Git-backed/ })).toBeChecked();
    fireEvent.change(screen.getByLabelText("Branch"), {
      target: { value: "dev" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import folder" }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(REPOSITORY_ID));
    const post = calls.find((call) =>
      call.url.endsWith("/repositories/local"),
    )!;
    expect(JSON.parse(post.init.body as string)).toEqual({
      sourceId: SOURCE_ID,
      name: "app",
      mode: "git",
      branch: "dev",
    });
  });
});

describe("source repositories in lists and details", () => {
  it("offers the four sources in the import form", async () => {
    mockFetch((url) => {
      if (url === "/api/projects")
        return {
          status: 200,
          body: {
            projects: [
              {
                id: PROJECT_ID,
                name: "Demo",
                repositoryCount: 1,
                createdAt: "2026-12-21T00:00:00Z",
              },
            ],
          },
        };
      if (url === `/api/projects/${PROJECT_ID}/repositories`)
        return { status: 200, body: { repositories: [archiveRepository()] } };
      return undefined;
    });
    render(<RepositoriesView />);
    const link = await screen.findByRole("link", { name: "demo" });
    expect(link).toHaveAttribute("href", `/repositories/${REPOSITORY_ID}`);
    expect(
      screen.getByText("Source snapshot · no Git history"),
    ).toBeInTheDocument();
    const group = screen.getByRole("radiogroup", { name: "Repository source" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((radio) => radio.textContent),
    ).toEqual(["Public", "Private", "ZIP", "Local"]);
  });

  it("shows an archive repository without GitHub links or commit ids", async () => {
    mockFetch((url) => {
      if (url === `/api/repositories/${REPOSITORY_ID}`)
        return { status: 200, body: { repository: archiveRepository() } };
      if (url.startsWith(`/api/repositories/${REPOSITORY_ID}/imports`))
        return { status: 200, body: { imports: [] } };
      if (url.startsWith(`/api/repositories/${REPOSITORY_ID}/files`))
        return {
          status: 200,
          body: {
            snapshot: archiveRepository().currentSnapshot,
            files: [],
            nextCursor: null,
          },
        };
      return undefined;
    });
    render(<RepositoryDetail repositoryId={REPOSITORY_ID} />);
    expect(
      await screen.findByRole("heading", { name: "demo" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/View on GitHub/)).toBeNull();
    expect(
      screen.getByText(/Source snapshot without Git history/),
    ).toBeInTheDocument();
    expect(screen.getByText("None (source snapshot)")).toBeInTheDocument();
    expect(screen.getByLabelText("Exclusion patterns")).toHaveValue("docs/");
    fireEvent.click(screen.getByRole("button", { name: "Re-import" }));
    expect(screen.getByLabelText("ZIP archive")).toBeInTheDocument();
  });
});
