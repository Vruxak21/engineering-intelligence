import { RepositoryRequestError } from "@/lib/repository-client";

/**
 * T2-05: recognizable GitHub credentials typed or pasted into a text field that is not a
 * token field (a label, a project name, a repository URL). Mirrors
 * `containsGitHubCredential` in packages/ingestion/src/credentials.ts; a test keeps the
 * two in agreement. The API refuses such values too; this check keeps the value in the
 * browser, and the form clears the field.
 */
const EMBEDDED_GITHUB_CREDENTIAL =
  /github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,}/;

export const CREDENTIAL_IN_TEXT_FIELD_CODE = "credential_in_text_field";
export const CREDENTIAL_IN_TEXT_FIELD_MESSAGE =
  "This looks like a GitHub token. Tokens belong only in a connection's token field. Nothing was saved; revoke the token on GitHub if it was shared anywhere else.";

export function looksLikeGitHubCredential(value: string): boolean {
  return EMBEDDED_GITHUB_CREDENTIAL.test(value);
}

/** True when the API refused a text field because it held a credential. */
export function isCredentialInTextFieldError(error: unknown): boolean {
  return (
    error instanceof RepositoryRequestError &&
    error.code === CREDENTIAL_IN_TEXT_FIELD_CODE
  );
}
