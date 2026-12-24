/**
 * Recognizable GitHub credentials inside other text. Mirrors `containsGitHubCredential` in
 * packages/ingestion/src/credentials.ts; a test keeps the two in agreement. No imports, so
 * both the browser forms (credential-text.ts) and the upload proxy can use it.
 */
const EMBEDDED_GITHUB_CREDENTIAL =
  /github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,}/;

export const CREDENTIAL_IN_TEXT_FIELD_CODE = "credential_in_text_field";
export const CREDENTIAL_IN_TEXT_FIELD_MESSAGE =
  "This looks like a GitHub token. Tokens belong only in a connection's token field. Nothing was saved; revoke the token on GitHub if it was shared anywhere else.";

export function looksLikeGitHubCredential(value: string): boolean {
  return EMBEDDED_GITHUB_CREDENTIAL.test(value);
}
