"use client";

import * as React from "react";
import {
  CREDENTIAL_IN_TEXT_FIELD_MESSAGE,
  isCredentialInTextFieldError,
  looksLikeGitHubCredential,
} from "@/lib/credential-text";
import { KeySquare, Loader2, LogOut, Plus } from "lucide-react";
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
  expiresSoon,
  githubClient,
  RepositoryRequestError,
  sessionClient,
  type GitHubConnection,
} from "@/lib/repository-client";

const inputClass =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * R-02: hints that some third-party password managers (1Password, LastPass, Bitwarden,
 * Dashlane) honour to skip saving or filling a field. They are hints only: browsers'
 * built-in managers may ignore them and still offer to save, so the visible hint under
 * the token field says to choose Never. The token field uses autocomplete="off", not
 * "new-password", which would invite a browser to generate and save a password.
 */
const PASSWORD_MANAGER_IGNORE = {
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
} as const;

/** R-09: local time GitHub's rate limit resets, with the date when it is not today. */
export function formatRetryAt(value: unknown, now = new Date()): string | null {
  if (typeof value !== "string") return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const today = at.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(
    undefined,
    today
      ? { timeStyle: "short" }
      : { dateStyle: "medium", timeStyle: "short" },
  ).format(at);
}

/** R-09: the rate-limit sentence, naming the reset time when GitHub reported one. */
export function rateLimitMessage(retryAt: unknown): string {
  const when = formatRetryAt(retryAt);
  return when
    ? `GitHub rate-limited the request. Try again after ${when}.`
    : "GitHub rate-limited the request. Try again later.";
}

/** Display text for a failed request; rate limits name the reset time (R-09). */
export function githubErrorMessage(error: unknown): string {
  if (error instanceof RepositoryRequestError) {
    if (
      error.code === "github_rate_limited" &&
      formatRetryAt(error.body.retryAt)
    )
      return rateLimitMessage(error.body.retryAt);
    return error.message;
  }
  return "The request could not be completed.";
}

const messageOf = githubErrorMessage;

/**
 * R-03: an owner-entered expiry is a calendar date stored as UTC midnight, so it is
 * formatted in UTC to show the date entered. GitHub's expiry is a real instant and is
 * shown in local time.
 */
export function formatExpiry(
  value: string | null,
  source: GitHubConnection["expiresSource"],
) {
  if (!value) return "Unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  if (source === "owner")
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeZone: "UTC",
    }).format(date);
  if (source === "github")
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
    date,
  );
}

/**
 * R-16(e): keeps the last non-null value so a dialog's title and text keep the
 * connection while the dialog animates closed.
 */
export function useRetained<T>(value: T | null | undefined): T | null {
  const [kept, setKept] = React.useState<T | null>(value ?? null);
  if (value != null && value !== kept) setKept(value);
  return value ?? kept;
}

/** Server error codes that concern the token field rather than the whole form. */
const TOKEN_ERROR_CODES = new Set([
  "credential_invalid",
  "credential_expired",
  "token_classic_not_allowed",
  "token_invalid_format",
]);

/** Server error codes that concern the label or expiry field (R-15). */
const LABEL_ERROR_CODES = new Set([
  "connection_label_exists",
  "invalid_label",
  "credential_in_text_field",
]);
const EXPIRY_ERROR_CODES = new Set(["invalid_expiry", "expiry_from_github"]);

type ConnectionField = "label" | "token" | "expiry";

/** R-15: the field a server error concerns, if any. */
export function serverErrorField(caught: unknown): ConnectionField | undefined {
  if (!(caught instanceof RepositoryRequestError)) return undefined;
  if (TOKEN_ERROR_CODES.has(caught.code)) return "token";
  if (LABEL_ERROR_CODES.has(caught.code)) return "label";
  if (EXPIRY_ERROR_CODES.has(caught.code)) return "expiry";
  return undefined;
}

type FormError<Field extends string> = { message: string; field?: Field };

/** R-15: props linking a field to the form error when the error concerns it. */
function errorProps<Field extends string>(
  error: FormError<Field> | null,
  field: Field,
  errorId: string,
) {
  return error?.field === field
    ? { "aria-invalid": true as const, "aria-describedby": errorId }
    : {};
}

const STATUS_BADGE: Record<
  GitHubConnection["status"],
  { label: string; variant: "success" | "destructive" | "warning" }
> = {
  active: { label: "Active", variant: "success" },
  invalid: { label: "Token rejected", variant: "destructive" },
  expired: { label: "Expired", variant: "warning" },
};

/** Fine-grained token creation guidance; nothing here is fetched or sent anywhere. */
function TokenGuidance() {
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      Create a <strong>fine-grained</strong> personal access token on GitHub
      (Settings → Developer settings → Fine-grained tokens) with{" "}
      <strong>Contents: Read-only</strong> and{" "}
      <strong>Metadata: Read-only</strong> for the repositories you want to
      import. Classic tokens are not accepted. The token is encrypted on this
      machine and never shown again.
    </p>
  );
}

type TokenFormValue = { label: string; token: string; expiresOn: string };
const EMPTY_TOKEN_FORM: TokenFormValue = {
  label: "",
  token: "",
  expiresOn: "",
};

function TokenDialog({
  open,
  onOpenChange,
  mode,
  connection,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "add" | "replace";
  connection?: GitHubConnection;
  onDone: () => void;
}) {
  const [value, setValue] = React.useState<TokenFormValue>(EMPTY_TOKEN_FORM);
  const [error, setError] = React.useState<FormError<ConnectionField> | null>(
    null,
  );
  const [submitting, setSubmitting] = React.useState(false);
  const shown = useRetained(connection);
  const labelRef = React.useRef<HTMLInputElement>(null);
  const tokenRef = React.useRef<HTMLInputElement>(null);
  const expiryRef = React.useRef<HTMLInputElement>(null);
  const errorId = `token-dialog-${mode}-error`;

  // R-11: the form is emptied whenever the dialog opens or closes, so an unsubmitted
  // token does not stay in memory after Cancel or reappear on reopening.
  React.useEffect(() => {
    setValue(EMPTY_TOKEN_FORM);
    setError(null);
  }, [open]);

  function refuse(message: string, field: "label" | "token") {
    setError({ message, field });
    (field === "label" ? labelRef : tokenRef).current?.focus();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (mode === "add") {
      // T2-05: a token pasted into the label never leaves the browser.
      if (looksLikeGitHubCredential(value.label)) {
        setValue((current) => ({ ...current, label: "" }));
        refuse(CREDENTIAL_IN_TEXT_FIELD_MESSAGE, "label");
        return;
      }
      if (!value.label.trim()) {
        refuse("Enter a label.", "label");
        return;
      }
    }
    const token = value.token.trim();
    if (!token) {
      refuse("Paste a fine-grained personal access token.", "token");
      return;
    }
    // The token leaves component state as soon as it is submitted.
    setValue((current) => ({ ...current, token: "" }));
    setSubmitting(true);
    setError(null);
    try {
      const expiresOn = value.expiresOn || null;
      if (mode === "add")
        await githubClient.addConnection({
          label: value.label,
          token,
          expiresOn,
        });
      else if (connection)
        await githubClient.replaceToken(connection.id, { token, expiresOn });
      onOpenChange(false);
      onDone();
    } catch (caught) {
      if (isCredentialInTextFieldError(caught))
        setValue((current) => ({ ...current, label: "" }));
      // R-15: tie a server error to its field and move focus there.
      const field = serverErrorField(caught);
      setError({ message: messageOf(caught), field });
      if (field)
        ({ label: labelRef, token: tokenRef, expiry: expiryRef })[
          field
        ].current?.focus();
    } finally {
      setSubmitting(false);
    }
  }

  const tokenHintId = `token-dialog-${mode}-hint`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          onSubmit={submit}
          className="grid gap-4"
          autoComplete="off"
          noValidate
          {...PASSWORD_MANAGER_IGNORE}
        >
          <DialogHeader>
            <DialogTitle>
              {mode === "add"
                ? "Add a GitHub connection"
                : `Replace the token for ${shown?.label ?? "this connection"}`}
            </DialogTitle>
            <DialogDescription>
              {mode === "add"
                ? "Revfolio checks the token with GitHub before saving it."
                : "The new token must belong to the same GitHub account. Imports must not be running."}
            </DialogDescription>
          </DialogHeader>
          {mode === "add" ? (
            <div className="space-y-1.5">
              <label
                htmlFor="connection-label"
                className="text-[13px] font-medium"
              >
                Label
              </label>
              <input
                ref={labelRef}
                id="connection-label"
                name="connection-label"
                value={value.label}
                maxLength={80}
                autoComplete="off"
                {...PASSWORD_MANAGER_IGNORE}
                placeholder="Work account"
                onChange={(event) =>
                  setValue((current) => ({
                    ...current,
                    label: event.target.value,
                  }))
                }
                {...errorProps(error, "label", errorId)}
                className={inputClass}
              />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <label
              htmlFor="connection-token"
              className="text-[13px] font-medium"
            >
              Fine-grained personal access token
            </label>
            <input
              ref={tokenRef}
              id="connection-token"
              name="connection-token"
              type="password"
              autoComplete="off"
              {...PASSWORD_MANAGER_IGNORE}
              spellCheck={false}
              value={value.token}
              maxLength={400}
              placeholder="github_pat_…"
              onChange={(event) =>
                setValue((current) => ({
                  ...current,
                  token: event.target.value,
                }))
              }
              aria-invalid={error?.field === "token" ? true : undefined}
              aria-describedby={
                error?.field === "token"
                  ? `${errorId} ${tokenHintId}`
                  : tokenHintId
              }
              className={`${inputClass} font-mono`}
            />
            <p id={tokenHintId} className="text-xs text-muted-foreground">
              Revfolio never stores this token in the browser. If your browser
              offers to save it, choose Never.
            </p>
            <TokenGuidance />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="connection-expiry"
              className="text-[13px] font-medium"
            >
              Expiry date (optional)
            </label>
            <input
              ref={expiryRef}
              id="connection-expiry"
              type="date"
              {...errorProps(error, "expiry", errorId)}
              value={value.expiresOn}
              onChange={(event) =>
                setValue((current) => ({
                  ...current,
                  expiresOn: event.target.value,
                }))
              }
              className={inputClass}
            />
            <p className="text-xs text-muted-foreground">
              Used only when GitHub does not report the expiry itself.
            </p>
          </div>
          {error ? (
            <p
              id={errorId}
              role="alert"
              className="text-[13px] text-destructive-text"
            >
              {error.message}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting
                ? "Checking with GitHub…"
                : mode === "add"
                  ? "Add connection"
                  : "Replace token"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({
  connection,
  onOpenChange,
  onDone,
}: {
  connection: GitHubConnection | null;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [label, setLabel] = React.useState("");
  const [expiresOn, setExpiresOn] = React.useState("");
  const [error, setError] = React.useState<FormError<
    "label" | "expiry"
  > | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const shown = useRetained(connection);
  const labelRef = React.useRef<HTMLInputElement>(null);
  const expiryRef = React.useRef<HTMLInputElement>(null);
  const errorId = "edit-connection-error";

  React.useEffect(() => {
    if (connection) {
      setLabel(connection.label);
      // An owner-entered expiry is UTC midnight; its date part is the date entered (R-03).
      setExpiresOn(
        connection.expiresSource === "owner" && connection.expiresAt
          ? connection.expiresAt.slice(0, 10)
          : "",
      );
      setError(null);
    }
  }, [connection]);

  function refuse(message: string) {
    setError({ message, field: "label" });
    labelRef.current?.focus();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!connection) return;
    if (looksLikeGitHubCredential(label)) {
      setLabel("");
      refuse(CREDENTIAL_IN_TEXT_FIELD_MESSAGE);
      return;
    }
    if (!label.trim()) {
      refuse("Enter a label.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await githubClient.update(connection.id, {
        label,
        ...(connection.expiresSource !== "github"
          ? { expiresOn: expiresOn || null }
          : {}),
      });
      onOpenChange(false);
      onDone();
    } catch (caught) {
      if (isCredentialInTextFieldError(caught)) setLabel("");
      // R-15: tie a server error to its field and move focus there.
      const found = serverErrorField(caught);
      const field = found === "label" || found === "expiry" ? found : undefined;
      setError({ message: messageOf(caught), field });
      if (field === "label") labelRef.current?.focus();
      else if (field === "expiry") expiryRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={connection !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          onSubmit={submit}
          className="grid gap-4"
          autoComplete="off"
          noValidate
        >
          <DialogHeader>
            <DialogTitle>Edit connection</DialogTitle>
            <DialogDescription>
              Rename the connection or record when its token expires.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="edit-label" className="text-[13px] font-medium">
              Label
            </label>
            <input
              ref={labelRef}
              id="edit-label"
              value={label}
              maxLength={80}
              autoComplete="off"
              {...PASSWORD_MANAGER_IGNORE}
              onChange={(event) => setLabel(event.target.value)}
              {...errorProps(error, "label", errorId)}
              className={inputClass}
            />
          </div>
          {shown?.expiresSource === "github" ? (
            <p className="text-xs text-muted-foreground">
              GitHub reports this token&apos;s expiry (
              {formatExpiry(shown.expiresAt, shown.expiresSource)}).
            </p>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="edit-expiry" className="text-[13px] font-medium">
                Expiry date
              </label>
              <input
                ref={expiryRef}
                id="edit-expiry"
                type="date"
                {...errorProps(error, "expiry", errorId)}
                value={expiresOn}
                onChange={(event) => setExpiresOn(event.target.value)}
                className={inputClass}
              />
            </div>
          )}
          {error ? (
            <p
              id={errorId}
              role="alert"
              className="text-[13px] text-destructive-text"
            >
              {error.message}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DisconnectDialog({
  connection,
  onOpenChange,
  onDone,
}: {
  connection: GitHubConnection | null;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [typed, setTyped] = React.useState("");
  const [error, setError] = React.useState<FormError<"confirm"> | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const shown = useRetained(connection);
  const confirmRef = React.useRef<HTMLInputElement>(null);
  const errorId = "disconnect-error";

  React.useEffect(() => {
    setTyped("");
    setError(null);
  }, [connection]);

  async function confirm(event: React.FormEvent) {
    event.preventDefault();
    if (!connection) return;
    if (typed !== connection.label) {
      setError({
        message: "Type the connection label exactly to confirm.",
        field: "confirm",
      });
      confirmRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await githubClient.remove(connection.id);
      onOpenChange(false);
      onDone();
    } catch (caught) {
      setError({ message: messageOf(caught) });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={connection !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          onSubmit={confirm}
          className="grid gap-4"
          autoComplete="off"
          noValidate
        >
          <DialogHeader>
            <DialogTitle>Disconnect {shown?.label}</DialogTitle>
            <DialogDescription>
              The encrypted token is deleted from this machine.{" "}
              {shown?.repositoryCount
                ? `${shown.repositoryCount} repositor${shown.repositoryCount === 1 ? "y keeps its" : "ies keep their"} imported files but cannot be re-imported until you connect ${shown.repositoryCount === 1 ? "it" : "them"} again.`
                : "No repositories use this connection."}
            </DialogDescription>
          </DialogHeader>
          <Alert variant="warning">
            <AlertTitle>Revoke the token on GitHub too</AlertTitle>
            <AlertDescription>
              Revfolio does not revoke tokens. On GitHub, open Settings →
              Developer settings → Personal access tokens → Fine-grained tokens,
              select the token and choose Delete.
            </AlertDescription>
          </Alert>
          <div className="space-y-1.5">
            <label
              htmlFor="disconnect-confirm"
              className="text-[13px] font-medium"
            >
              Type <span className="font-mono">{shown?.label}</span> to confirm
            </label>
            <input
              ref={confirmRef}
              id="disconnect-confirm"
              value={typed}
              autoComplete="off"
              {...PASSWORD_MANAGER_IGNORE}
              onChange={(event) => setTyped(event.target.value)}
              aria-invalid={error?.field === "confirm" ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className={inputClass}
            />
          </div>
          {error ? (
            <p
              id={errorId}
              role="alert"
              className="text-[13px] text-destructive-text"
            >
              {error.message}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={submitting || typed !== shown?.label}
            >
              {submitting ? "Disconnecting…" : "Disconnect"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function GitHubConnectionsCard() {
  const [connections, setConnections] = React.useState<
    GitHubConnection[] | null
  >(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [replacing, setReplacing] = React.useState<GitHubConnection | null>(
    null,
  );
  const [editing, setEditing] = React.useState<GitHubConnection | null>(null);
  const [removing, setRemoving] = React.useState<GitHubConnection | null>(null);
  // R-16(d): tests run per connection, so one finishing does not re-enable another.
  const [testing, setTesting] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const load = React.useCallback(async () => {
    try {
      const { connections: loaded } = await githubClient.listConnections();
      setConnections(loaded);
      setError(null);
    } catch (caught) {
      setConnections([]);
      setError(messageOf(caught));
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function test(connection: GitHubConnection) {
    setTesting((current) => new Set(current).add(connection.id));
    setNotice(null);
    try {
      await githubClient.validate(connection.id);
      setNotice(`${connection.label}: GitHub accepted the token.`);
    } catch (caught) {
      setNotice(`${connection.label}: ${messageOf(caught)}`);
    } finally {
      setTesting((current) => {
        const next = new Set(current);
        next.delete(connection.id);
        return next;
      });
      void load();
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeySquare
              className="h-4 w-4 text-primary-text"
              aria-hidden="true"
            />
            <CardTitle>GitHub connections</CardTitle>
          </div>
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add connection</span>
          </Button>
        </div>
        <CardDescription>
          Fine-grained tokens used to import private repositories. Tokens are
          encrypted on this machine and are never displayed.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>Connections could not be loaded</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {/* R-16(a): a live region rendered before its message, so screen readers announce it. */}
        <p
          role="status"
          className={notice ? "text-[13px] text-muted-foreground" : "sr-only"}
        >
          {notice ?? ""}
        </p>
        {connections === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{" "}
            Loading connections…
          </p>
        ) : connections.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No connections. Public repositories can be imported without one.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {connections.map((connection) => {
              const badge = STATUS_BADGE[connection.status];
              const soon = expiresSoon(connection);
              return (
                <li key={connection.id} className="space-y-2 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">
                        {connection.label}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        @{connection.githubLogin} ·{" "}
                        {connection.expiresAt
                          ? `expires ${formatExpiry(
                              connection.expiresAt,
                              connection.expiresSource,
                            )}`
                          : "expiry unknown"}
                        {connection.expiresSource === "owner"
                          ? " (entered by you)"
                          : ""}{" "}
                        · {connection.repositoryCount} repositor
                        {connection.repositoryCount === 1 ? "y" : "ies"}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {soon ? (
                        <Badge variant="warning">Expires soon</Badge>
                      ) : null}
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                    </div>
                  </div>
                  {soon ? (
                    <p className="text-xs text-warning-foreground">
                      This token expires within seven days. Create a new one on
                      GitHub and replace it here.
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={testing.has(connection.id)}
                      onClick={() => void test(connection)}
                    >
                      {testing.has(connection.id) ? "Testing…" : "Test"}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setReplacing(connection)}
                    >
                      Replace token
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setEditing(connection)}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setRemoving(connection)}
                    >
                      Disconnect
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
      <TokenDialog
        open={adding}
        onOpenChange={setAdding}
        mode="add"
        onDone={() => void load()}
      />
      <TokenDialog
        open={replacing !== null}
        onOpenChange={(open) => (!open ? setReplacing(null) : undefined)}
        mode="replace"
        connection={replacing ?? undefined}
        onDone={() => void load()}
      />
      <EditDialog
        connection={editing}
        onOpenChange={(open) => (!open ? setEditing(null) : undefined)}
        onDone={() => void load()}
      />
      <DisconnectDialog
        connection={removing}
        onOpenChange={(open) => (!open ? setRemoving(null) : undefined)}
        onDone={() => void load()}
      />
    </Card>
  );
}

/** Signs this browser out, or every browser (ING-002 Q13). */
export function SessionCard() {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
      window.location.assign("/unlock");
    } catch (caught) {
      setError(messageOf(caught));
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <LogOut className="h-4 w-4 text-primary-text" aria-hidden="true" />
          <CardTitle>Session</CardTitle>
        </div>
        <CardDescription>
          This browser is unlocked with the instance access key. Sessions end
          after 12 hours without use or 7 days in total.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void run(sessionClient.signOut)}
        >
          Sign out
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void run(sessionClient.signOutEverywhere)}
        >
          Sign out everywhere
        </Button>
        {error ? (
          <p role="alert" className="w-full text-[13px] text-destructive-text">
            {error}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
