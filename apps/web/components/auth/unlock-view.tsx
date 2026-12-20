"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import {
  RepositoryRequestError,
  safeNextPath,
  sessionClient,
} from "@/lib/repository-client";

/**
 * ING-002 Q13: the access key (printed by `pnpm auth:key`) unlocks this browser. The key
 * is held only in this component's state while it is submitted and is cleared afterwards.
 * The session it creates has two halves (review R-01): one in an HttpOnly cookie that
 * scripts cannot read, and one kept by this origin's page (see sessionClient.unlock).
 */
export function UnlockView() {
  const params = useSearchParams();
  const [key, setKey] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const value = key.trim();
    setKey("");
    if (!/^[0-9a-fA-F]{64}$/.test(value)) {
      setError("The access key is 64 hexadecimal characters.");
      return;
    }
    setSubmitting(true);
    try {
      await sessionClient.unlock(value.toLowerCase());
      window.location.assign(safeNextPath(params.get("next")));
    } catch (caught) {
      setError(
        caught instanceof RepositoryRequestError
          ? caught.message
          : "The instance could not be unlocked.",
      );
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-md py-10">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <KeyRound
              className="h-4 w-4 text-primary-text"
              aria-hidden="true"
            />
            <h1 className="text-base font-semibold tracking-tight text-foreground">
              Unlock Revfolio
            </h1>
          </div>
          <CardDescription>
            This instance holds private repositories and GitHub credentials, so
            it needs its access key. Run{" "}
            <code className="font-mono text-foreground">pnpm auth:key</code> in
            the project folder to print it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="grid gap-3" noValidate>
            <label htmlFor="access-key" className="text-[13px] font-medium">
              Access key
            </label>
            <input
              id="access-key"
              type="password"
              // Review R-02: "off" (not "new-password", which invites a browser to
              // generate and save a password) plus third-party managers' ignore hints.
              // These are only hints: built-in managers may still offer to save, so
              // the text below tells the owner to choose Never.
              autoComplete="off"
              data-1p-ignore=""
              data-lpignore="true"
              data-bwignore=""
              data-form-type="other"
              spellCheck={false}
              value={key}
              maxLength={200}
              onChange={(event) => setKey(event.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "access-key-error" : undefined}
              className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {error ? (
              <p
                id="access-key-error"
                role="alert"
                className="text-[13px] text-destructive-text"
              >
                {error}
              </p>
            ) : null}
            <Button type="submit" disabled={submitting}>
              {submitting ? "Unlocking…" : "Unlock"}
            </Button>
            <p className="text-xs text-muted-foreground">
              The session lasts up to 7 days, or 12 hours without use. If your
              browser offers to save the access key, choose Never; keep it in
              the key file only.
            </p>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
