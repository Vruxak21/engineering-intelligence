import * as React from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GitHubConnectionsCard,
  formatRetryAt,
  useRetained,
} from "@/components/github/github-connections";
import {
  PrivateImportPanel,
  RebindPanel,
} from "@/components/github/private-import";
import { RepositoriesView } from "@/components/repositories/repositories-view";
import { CREDENTIAL_IN_TEXT_FIELD_MESSAGE } from "@/lib/credential-text";
import { getPageTitle } from "@/lib/navigation";
import type { GitHubConnection, Repository } from "@/lib/repository-client";

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings",
  useRouter: () => ({ push: vi.fn() }),
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const CONNECTIONS = "/api/github/connections";
const FINE_GRAINED = `github_pat_11${"Ui7_".repeat(15)}`;

function connection(
  overrides: Partial<GitHubConnection> = {},
): GitHubConnection {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    label: "Work",
    githubLogin: "octo",
    status: "active",
    expiresAt: null,
    expiresSource: "unknown",
    lastValidatedAt: null,
    lastErrorCode: null,
    repositoryCount: 0,
    activeImportCount: 0,
    createdAt: "2026-12-18T00:00:00Z",
    updatedAt: "2026-12-18T00:00:00Z",
    ...overrides,
  };
}
const SECOND = connection({
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  label: "Personal",
  githubLogin: "octo-home",
});

type RouteResult = { status: number; body?: unknown } | undefined;
type Route = (
  url: string,
  init: RequestInit,
) => RouteResult | Promise<RouteResult>;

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

const listing = (...items: GitHubConnection[]) => ({
  status: 200,
  body: { connections: items },
});

function rateLimited(retryAt?: string) {
  return {
    status: 429,
    body: {
      error: {
        code: "github_rate_limited",
        message: "GitHub rate-limited the request. Try again later.",
      },
      ...(retryAt ? { retryAt } : {}),
    },
  };
}

const originalTz = process.env.TZ;
beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  process.env.TZ = originalTz;
});

async function openAddDialog() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Add connection" }),
  );
  return screen.findByRole("dialog");
}

describe("GitHub connection dialogs", () => {
  it("R-02: gives password managers no save or generate hint for the token or the label", async () => {
    mockFetch((url) =>
      url === CONNECTIONS ? listing(connection()) : undefined,
    );
    render(<GitHubConnectionsCard />);
    const dialog = await openAddDialog();
    const token = within(dialog).getByLabelText(
      "Fine-grained personal access token",
    );
    expect(token).toHaveAttribute("type", "password");
    expect(token).toHaveAttribute("autocomplete", "off");
    const label = within(dialog).getByLabelText("Label");
    expect(label).toHaveAttribute("autocomplete", "off");
    for (const field of [token, label]) {
      expect(field).toHaveAttribute("data-1p-ignore");
      expect(field).toHaveAttribute("data-lpignore", "true");
      expect(field).toHaveAttribute("data-bwignore");
      expect(field).toHaveAttribute("data-form-type", "other");
    }
    const hint = within(dialog).getByText(
      /Revfolio never stores this token in the browser\. If your browser offers to save it, choose Never\./,
    );
    expect(token.getAttribute("aria-describedby")).toContain(hint.id);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Replace token" }));
    const replace = await screen.findByRole("dialog");
    const replaceToken = within(replace).getByLabelText(
      "Fine-grained personal access token",
    );
    expect(replaceToken).toHaveAttribute("autocomplete", "off");
    expect(replaceToken).toHaveAttribute("data-1p-ignore");
    expect(replaceToken).toHaveAttribute("data-lpignore", "true");
    expect(within(replace).getByText(/choose Never/)).toBeInTheDocument();
  });

  it("R-11: an unsubmitted token is cleared on Cancel and absent on reopening", async () => {
    mockFetch((url) => (url === CONNECTIONS ? listing() : undefined));
    render(<GitHubConnectionsCard />);
    let dialog = await openAddDialog();
    fireEvent.change(within(dialog).getByLabelText("Label"), {
      target: { value: "Draft" },
    });
    fireEvent.change(
      within(dialog).getByLabelText("Fine-grained personal access token"),
      { target: { value: FINE_GRAINED } },
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    dialog = await openAddDialog();
    expect(
      within(dialog).getByLabelText("Fine-grained personal access token"),
    ).toHaveValue("");
    expect(within(dialog).getByLabelText("Label")).toHaveValue("");
    expect(document.body.innerHTML).not.toContain(FINE_GRAINED);
  });

  it("R-12/R-15: empty fields are refused in the browser, linked to the field and focused", async () => {
    const calls = mockFetch((url) =>
      url === CONNECTIONS ? listing(connection()) : undefined,
    );
    render(<GitHubConnectionsCard />);
    const dialog = await openAddDialog();
    const label = within(dialog).getByLabelText("Label");
    const token = within(dialog).getByLabelText(
      "Fine-grained personal access token",
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add connection" }),
    );
    const labelError = await within(dialog).findByRole("alert");
    expect(labelError).toHaveTextContent("Enter a label.");
    expect(label).toHaveAttribute("aria-invalid", "true");
    expect(label).toHaveAttribute("aria-describedby", labelError.id);
    expect(label).toHaveFocus();
    expect(token).not.toHaveAttribute("aria-invalid");

    fireEvent.change(label, { target: { value: "Work 2" } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add connection" }),
    );
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        "Paste a fine-grained personal access token.",
      ),
    );
    const tokenError = within(dialog).getByRole("alert");
    expect(token).toHaveAttribute("aria-invalid", "true");
    expect(token.getAttribute("aria-describedby")).toContain(tokenError.id);
    expect(token).toHaveFocus();
    expect(label).not.toHaveAttribute("aria-invalid");
    expect(calls.some((call) => call.init.method === "POST")).toBe(false);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    // Replace token: only the token is required.
    fireEvent.click(screen.getByRole("button", { name: "Replace token" }));
    const replace = await screen.findByRole("dialog");
    fireEvent.click(
      within(replace).getByRole("button", { name: "Replace token" }),
    );
    expect(await within(replace).findByRole("alert")).toHaveTextContent(
      "Paste a fine-grained personal access token.",
    );
    expect(
      within(replace).getByLabelText("Fine-grained personal access token"),
    ).toHaveFocus();
    fireEvent.click(within(replace).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(replace).not.toBeInTheDocument());

    // Edit: an emptied label is refused.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const edit = await screen.findByRole("dialog");
    const editLabel = within(edit).getByLabelText("Label");
    fireEvent.change(editLabel, { target: { value: "  " } });
    fireEvent.click(within(edit).getByRole("button", { name: "Save" }));
    const editError = await within(edit).findByRole("alert");
    expect(editError).toHaveTextContent("Enter a label.");
    expect(editLabel).toHaveAttribute("aria-invalid", "true");
    expect(editLabel).toHaveAttribute("aria-describedby", editError.id);
    expect(editLabel).toHaveFocus();
    expect(calls.some((call) => call.init.method !== "GET")).toBe(false);
  });

  it("R-15: a credential in the label is cleared, linked to the label and focused", async () => {
    const calls = mockFetch((url) =>
      url === CONNECTIONS ? listing() : undefined,
    );
    render(<GitHubConnectionsCard />);
    const dialog = await openAddDialog();
    const label = within(dialog).getByLabelText("Label");
    fireEvent.change(label, { target: { value: FINE_GRAINED } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add connection" }),
    );
    const error = await within(dialog).findByRole("alert");
    expect(error).toHaveTextContent(CREDENTIAL_IN_TEXT_FIELD_MESSAGE);
    expect(label).toHaveValue("");
    expect(label).toHaveAttribute("aria-invalid", "true");
    expect(label).toHaveAttribute("aria-describedby", error.id);
    expect(label).toHaveFocus();
    expect(calls.some((call) => call.init.method === "POST")).toBe(false);
  });

  it("R-15: the disconnect confirmation field carries its error", async () => {
    const calls = mockFetch((url) =>
      url === CONNECTIONS ? listing(connection()) : undefined,
    );
    render(<GitHubConnectionsCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Disconnect Work" }),
    ).toBeInTheDocument();
    const confirm = within(dialog).getByLabelText(/to confirm/);
    fireEvent.change(confirm, { target: { value: "Wor" } });
    fireEvent.submit(confirm.closest("form")!);
    const error = await within(dialog).findByRole("alert");
    expect(error).toHaveTextContent("Type the connection label exactly");
    expect(confirm).toHaveAttribute("aria-invalid", "true");
    expect(confirm).toHaveAttribute("aria-describedby", error.id);
    expect(confirm).toHaveFocus();
    expect(calls.some((call) => call.init.method === "DELETE")).toBe(false);
  });

  it("R-16(c): a new Edit submit clears the previous error", async () => {
    const slow = deferred();
    let attempt = 0;
    mockFetch((url, init) => {
      if (url === CONNECTIONS) return listing(connection());
      if (init.method === "PUT") {
        attempt += 1;
        if (attempt === 1)
          return {
            status: 503,
            body: { error: { code: "unavailable", message: "Try once more." } },
          };
        return slow.promise;
      }
      return undefined;
    });
    render(<GitHubConnectionsCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Try once more.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(
      await within(dialog).findByRole("button", { name: "Saving…" }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => {
      slow.release({ status: 200, body: { connection: connection() } });
    });
  });

  it.each([
    ["connection_label_exists", "Label"],
    ["invalid_label", "Label"],
    ["invalid_expiry", "Expiry date"],
  ])(
    "R-15: a server %s error is tied to the %s field and focuses it",
    async (code, fieldName) => {
      mockFetch((url, init) => {
        if (url === CONNECTIONS) return listing(connection());
        if (init.method === "PUT")
          return {
            status: code === "connection_label_exists" ? 409 : 400,
            body: { error: { code, message: "Server refused this field." } },
          };
        return undefined;
      });
      render(<GitHubConnectionsCard />);
      fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      const error = await within(dialog).findByRole("alert");
      const field = within(dialog).getByLabelText(fieldName);
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(field).toHaveAttribute("aria-describedby", error.id);
      expect(field).toHaveFocus();
    },
  );

  it("R-15: a server token or expiry error in the add dialog focuses its field", async () => {
    mockFetch((url, init) => {
      if (url === CONNECTIONS && init.method === "POST")
        return {
          status: 400,
          body: {
            error: { code: "invalid_expiry", message: "Enter a valid date." },
          },
        };
      if (url === CONNECTIONS) return listing();
      return undefined;
    });
    render(<GitHubConnectionsCard />);
    const dialog = await openAddDialog();
    fireEvent.change(within(dialog).getByLabelText("Label"), {
      target: { value: "Work" },
    });
    fireEvent.change(
      within(dialog).getByLabelText("Fine-grained personal access token"),
      { target: { value: "not-a-real-token-value" } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add connection" }),
    );
    const error = await within(dialog).findByRole("alert");
    const expiry = within(dialog).getByLabelText("Expiry date (optional)");
    expect(expiry).toHaveAttribute("aria-invalid", "true");
    expect(expiry).toHaveAttribute("aria-describedby", error.id);
    expect(expiry).toHaveFocus();
  });

  it("R-16(e): dialogs keep the last connection while closing", () => {
    const { result, rerender } = renderHook(
      ({ value }: { value: GitHubConnection | null }) => useRetained(value),
      { initialProps: { value: connection() as GitHubConnection | null } },
    );
    expect(result.current?.label).toBe("Work");
    rerender({ value: null });
    expect(result.current?.label).toBe("Work");
    rerender({ value: SECOND });
    expect(result.current?.label).toBe("Personal");
  });
});

describe("GitHub connection list", () => {
  it("R-03: an owner-entered expiry shows the date entered, west of UTC too", async () => {
    process.env.TZ = "America/Los_Angeles";
    const owner = connection({
      expiresAt: "2027-01-15T00:00:00.000Z",
      expiresSource: "owner",
    });
    mockFetch((url) => (url === CONNECTIONS ? listing(owner) : undefined));
    render(<GitHubConnectionsCard />);
    const expected = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeZone: "UTC",
    }).format(new Date(owner.expiresAt!));
    // The local calendar date is the 14th here; the entered date must not shift.
    expect(
      new Intl.DateTimeFormat("en-US", { day: "numeric" }).format(
        new Date(owner.expiresAt!),
      ),
    ).toBe("14");
    expect(
      await screen.findByText(
        new RegExp(`expires ${expected} \\(entered by you\\)`),
      ),
    ).toBeInTheDocument();
    if (new Intl.DateTimeFormat().resolvedOptions().locale.startsWith("en-US"))
      expect(expected).toBe("Jan 15, 2027");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Expiry date")).toHaveValue(
      "2027-01-15",
    );
  });

  it("R-03: a GitHub-reported expiry shows local date and time, the same in the list and the dialog", async () => {
    process.env.TZ = "America/Los_Angeles";
    const reported = connection({
      expiresAt: "2027-01-15T00:00:00.000Z",
      expiresSource: "github",
    });
    mockFetch((url) => (url === CONNECTIONS ? listing(reported) : undefined));
    render(<GitHubConnectionsCard />);
    const expected = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(reported.expiresAt!));
    expect(
      await screen.findByText(
        new RegExp(
          `expires ${expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
        ),
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/GitHub reports/)).toHaveTextContent(
      expected,
    );
  });

  it("R-09: a rate-limited test names the reset time", async () => {
    const retryAt = new Date(
      Date.now() + 2 * 24 * 60 * 60 * 1000,
    ).toISOString();
    mockFetch((url, init) => {
      if (url === CONNECTIONS) return listing(connection());
      if (url.endsWith("/validate") && init.method === "POST")
        return rateLimited(retryAt);
      return undefined;
    });
    render(<GitHubConnectionsCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Test" }));
    const when = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(retryAt));
    expect(
      await screen.findByText(
        `Work: GitHub rate-limited the request. Try again after ${when}.`,
      ),
    ).toBeInTheDocument();
  });

  it("R-09: the reset time omits the date today and ignores invalid values", () => {
    const now = new Date(2027, 0, 15, 9, 0);
    const later = new Date(2027, 0, 15, 10, 30);
    expect(formatRetryAt(later.toISOString(), now)).toBe(
      new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(later),
    );
    expect(formatRetryAt("not a date", now)).toBeNull();
    expect(formatRetryAt(undefined, now)).toBeNull();
  });

  it("R-09: without a reset time the server message is shown", async () => {
    mockFetch((url, init) => {
      if (url === CONNECTIONS) return listing(connection());
      if (url.endsWith("/validate") && init.method === "POST")
        return rateLimited();
      return undefined;
    });
    render(<GitHubConnectionsCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Test" }));
    expect(
      await screen.findByText(
        "Work: GitHub rate-limited the request. Try again later.",
      ),
    ).toBeInTheDocument();
  });

  it("R-16(d): testing one connection does not re-enable another early", async () => {
    const first = deferred();
    const second = deferred();
    mockFetch((url, init) => {
      if (url === CONNECTIONS) return listing(connection(), SECOND);
      if (init.method === "POST" && url.includes(connection().id))
        return first.promise;
      if (init.method === "POST" && url.includes(SECOND.id))
        return second.promise;
      return undefined;
    });
    render(<GitHubConnectionsCard />);
    const rowA = (await screen.findByText("Work")).closest("li")!;
    const rowB = screen.getByText("Personal").closest("li")!;
    fireEvent.click(within(rowA).getByRole("button", { name: "Test" }));
    fireEvent.click(within(rowB).getByRole("button", { name: "Test" }));
    expect(
      within(rowA).getByRole("button", { name: "Testing…" }),
    ).toBeDisabled();
    expect(
      within(rowB).getByRole("button", { name: "Testing…" }),
    ).toBeDisabled();
    await act(async () => {
      first.release({ status: 200, body: { connection: connection() } });
    });
    await waitFor(() =>
      expect(
        within(rowA).getByRole("button", { name: "Test" }),
      ).not.toBeDisabled(),
    );
    expect(
      within(rowB).getByRole("button", { name: "Testing…" }),
    ).toBeDisabled();
    await act(async () => {
      second.release({ status: 200, body: { connection: SECOND } });
    });
    await waitFor(() =>
      expect(
        within(rowB).getByRole("button", { name: "Test" }),
      ).not.toBeDisabled(),
    );
  });
});

const discoverUrl = (visibility: "private" | "all", page = 1) =>
  `${CONNECTIONS}/${connection().id}/repositories?page=${page}&visibility=${visibility}&projectId=${PROJECT_ID}`;

function discovered(name: string, overrides: Record<string, unknown> = {}) {
  return {
    owner: "octo",
    name,
    private: true,
    archived: false,
    defaultBranch: "main",
    description: null,
    sizeKb: 1,
    inProject: false,
    ...overrides,
  };
}

async function openDiscovery() {
  render(<PrivateImportPanel projectId={PROJECT_ID} onImported={() => {}} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Browse repositories" }),
  );
  return screen.findByRole("dialog");
}

describe("Private repository discovery", () => {
  it("R-10/R-16(b): shows a loading state and drops a stale page after the filter changes", async () => {
    const slow = deferred();
    const calls = mockFetch((url) => {
      if (url === CONNECTIONS) return listing(connection());
      if (url === discoverUrl("private")) return slow.promise;
      if (url === discoverUrl("all"))
        return {
          status: 200,
          body: { repositories: [discovered("everything")], nextPage: null },
        };
      return undefined;
    });
    const dialog = await openDiscovery();
    expect(
      within(dialog).getByText("Loading repositories…"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("list", {
        name: "Repositories available through the connection",
      }),
    ).toHaveAttribute("aria-busy", "true");
    expect(
      within(dialog).queryByRole("button", { name: /Load more/ }),
    ).not.toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText("Show"), {
      target: { value: "all" },
    });
    expect(
      await within(dialog).findByText("octo/everything"),
    ).toBeInTheDocument();
    const first = calls.find((call) => call.url === discoverUrl("private"))!;
    expect(first.init.signal?.aborted).toBe(true);

    await act(async () => {
      slow.release({
        status: 200,
        body: { repositories: [discovered("stale")], nextPage: 2 },
      });
    });
    expect(within(dialog).queryByText("octo/stale")).not.toBeInTheDocument();
    expect(within(dialog).getByText("octo/everything")).toBeInTheDocument();
    expect(
      within(dialog).queryByText("Loading repositories…"),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("list", {
        name: "Repositories available through the connection",
      }),
    ).not.toHaveAttribute("aria-busy");
    expect(
      within(dialog).queryByRole("button", { name: /Load more/ }),
    ).not.toBeInTheDocument();
  });

  it("R-16(b)/R-09: a failed first load offers Retry and names the rate-limit reset", async () => {
    const retryAt = new Date(
      Date.now() + 2 * 24 * 60 * 60 * 1000,
    ).toISOString();
    let attempt = 0;
    mockFetch((url) => {
      if (url === CONNECTIONS) return listing(connection());
      if (url === discoverUrl("private")) {
        attempt += 1;
        if (attempt === 1) return rateLimited(retryAt);
        return {
          status: 200,
          body: { repositories: [discovered("second-try")], nextPage: null },
        };
      }
      return undefined;
    });
    const dialog = await openDiscovery();
    const when = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(retryAt));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      `GitHub rate-limited the request. Try again after ${when}.`,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    expect(
      await within(dialog).findByText("octo/second-try"),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("R-16(a)/(c)/R-09: announces a batch summary, clears old errors and shows per-item reset times", async () => {
    const retryAt = new Date(
      Date.now() + 2 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const slowBatch = deferred();
    let attempt = 0;
    mockFetch((url, init) => {
      if (url === CONNECTIONS) return listing(connection());
      if (url === discoverUrl("private"))
        return {
          status: 200,
          body: {
            repositories: [
              discovered("one"),
              discovered("two"),
              discovered("three"),
              discovered("four"),
            ],
            nextPage: null,
          },
        };
      if (url.endsWith("/repositories/batch") && init.method === "POST") {
        attempt += 1;
        if (attempt === 1)
          return {
            status: 503,
            body: { error: { code: "unavailable", message: "Batch failed." } },
          };
        return slowBatch.promise;
      }
      return undefined;
    });
    const dialog = await openDiscovery();
    for (const name of ["one", "two", "three", "four"])
      fireEvent.click(
        await within(dialog).findByRole("checkbox", {
          name: new RegExp(`octo/${name}`),
        }),
      );
    fireEvent.click(
      within(dialog).getByRole("button", { name: /Import 4 selected/ }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Batch failed.",
    );
    // N3: the live region exists, empty, before any summary is put in it.
    const region = within(dialog)
      .getAllByRole("status")
      .find((element) => element.textContent === "");
    expect(region).toBeDefined();
    fireEvent.click(
      within(dialog).getByRole("button", { name: /Import 4 selected/ }),
    );
    expect(
      await within(dialog).findByRole("button", { name: "Importing…" }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => {
      slowBatch.release({
        status: 200,
        body: {
          results: [
            { owner: "octo", name: "one", status: "created" },
            { owner: "octo", name: "two", status: "exists" },
            {
              owner: "octo",
              name: "three",
              status: "github_rate_limited",
              retryAt,
            },
            { owner: "octo", name: "four", status: "connection_changed" },
          ],
        },
      });
    });
    const summary = await within(dialog).findByText(
      "1 queued, 1 already in the project, 2 failed.",
    );
    expect(summary).toHaveAttribute("role", "status");
    expect(summary).toBe(region);
    await waitFor(() => expect(summary).toHaveFocus());
    expect(
      within(dialog).getByText(
        "The connection's token changed during the import; try again",
      ),
    ).toBeInTheDocument();
    const when = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(retryAt));
    expect(
      within(dialog).getByText(
        `GitHub rate-limited the request. Try again after ${when}.`,
      ),
    ).toBeInTheDocument();
  });
});

function privateRepository(): Repository {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    projectId: PROJECT_ID,
    provider: "github",
    owner: "octo",
    name: "secret",
    webUrl: "https://github.com/octo/secret",
    defaultBranch: "main",
    description: null,
    archived: false,
    remoteSizeKb: 1,
    status: "ready",
    access: {
      state: "disconnected",
      connectionId: null,
      connectionLabel: null,
    },
    visibility: "private",
    currentSnapshot: null,
    latestImport: null,
    createdAt: "2026-12-18T00:00:00Z",
    updatedAt: "2026-12-18T00:00:00Z",
  };
}

describe("RebindPanel", () => {
  it("R-13: reports a failed connection load with Retry instead of 'Add a connection'", async () => {
    let attempt = 0;
    mockFetch((url) => {
      if (url === CONNECTIONS) {
        attempt += 1;
        if (attempt === 1)
          return {
            status: 503,
            body: {
              error: { code: "unavailable", message: "The API is restarting." },
            },
          };
        return listing(connection());
      }
      return undefined;
    });
    render(
      <RebindPanel repository={privateRepository()} onRebound={() => {}} />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connections could not be loaded. The API is restarting.",
    );
    expect(
      screen.queryByRole("link", { name: "Add a connection in Settings" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("option", { name: "Work (@octo)" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("Repository source radio group", () => {
  it("R-14: one Tab stop; arrow keys, Home and End move and select", async () => {
    mockFetch((url) => {
      if (url === "/api/projects")
        return {
          status: 200,
          body: {
            projects: [
              {
                id: PROJECT_ID,
                name: "Demo",
                repositoryCount: 0,
                createdAt: "2026-12-18T00:00:00Z",
              },
            ],
          },
        };
      if (url.endsWith("/repositories"))
        return { status: 200, body: { repositories: [] } };
      if (url === CONNECTIONS) return listing(connection());
      return undefined;
    });
    render(<RepositoriesView />);
    const group = await screen.findByRole("radiogroup", {
      name: "Repository source",
    });
    const publicRadio = within(group).getByRole("radio", { name: "Public" });
    const privateRadio = within(group).getByRole("radio", { name: "Private" });
    expect(publicRadio).toHaveAttribute("tabindex", "0");
    expect(privateRadio).toHaveAttribute("tabindex", "-1");

    publicRadio.focus();
    fireEvent.keyDown(publicRadio, { key: "ArrowRight" });
    expect(privateRadio).toHaveAttribute("aria-checked", "true");
    expect(privateRadio).toHaveAttribute("tabindex", "0");
    expect(publicRadio).toHaveAttribute("tabindex", "-1");
    expect(privateRadio).toHaveFocus();

    // ING-003: four sources (Public, Private, ZIP, Local), wrapping at both ends.
    const zipRadio = within(group).getByRole("radio", { name: "ZIP" });
    const localRadio = within(group).getByRole("radio", { name: "Local" });
    fireEvent.keyDown(privateRadio, { key: "ArrowDown" });
    expect(zipRadio).toHaveAttribute("aria-checked", "true");
    expect(zipRadio).toHaveFocus();
    fireEvent.keyDown(zipRadio, { key: "ArrowRight" });
    expect(localRadio).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(localRadio, { key: "ArrowDown" });
    expect(publicRadio).toHaveAttribute("aria-checked", "true");
    expect(publicRadio).toHaveFocus();

    fireEvent.keyDown(publicRadio, { key: "ArrowLeft" });
    expect(localRadio).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(localRadio, { key: "ArrowUp" });
    expect(zipRadio).toHaveAttribute("aria-checked", "true");

    fireEvent.keyDown(zipRadio, { key: "End" });
    expect(localRadio).toHaveAttribute("aria-checked", "true");
    expect(localRadio).toHaveFocus();
    fireEvent.keyDown(localRadio, { key: "Home" });
    expect(publicRadio).toHaveAttribute("aria-checked", "true");
    expect(publicRadio).toHaveFocus();
    await screen.findByLabelText("GitHub repository URL");
  });
});

describe("final visual check", () => {
  it("names the unlock page in the breadcrumb", () => {
    expect(getPageTitle("/unlock")).toBe("Unlock");
    expect(getPageTitle("/no-such-page")).toBe("Page not found");
  });

  it("says expiry unknown when neither GitHub nor the owner gave a date", async () => {
    mockFetch((url) =>
      url === CONNECTIONS ? listing(connection()) : undefined,
    );
    render(<GitHubConnectionsCard />);
    expect(await screen.findByText(/expiry unknown/)).toBeInTheDocument();
    expect(screen.queryByText(/expires Unknown/)).not.toBeInTheDocument();
  });
});
