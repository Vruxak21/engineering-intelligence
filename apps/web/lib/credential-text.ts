import { RepositoryRequestError } from "@/lib/repository-client";
import { CREDENTIAL_IN_TEXT_FIELD_CODE } from "./credential-pattern";

/**
 * T2-05: recognizable GitHub credentials typed or pasted into a text field that is not a
 * token field (a label, a project name, a repository URL). The API refuses such values too;
 * this check keeps the value in the browser, and the form clears the field.
 */
export {
  CREDENTIAL_IN_TEXT_FIELD_CODE,
  CREDENTIAL_IN_TEXT_FIELD_MESSAGE,
  looksLikeGitHubCredential,
} from "./credential-pattern";

/** True when the API refused a text field because it held a credential. */
export function isCredentialInTextFieldError(error: unknown): boolean {
  return (
    error instanceof RepositoryRequestError &&
    error.code === CREDENTIAL_IN_TEXT_FIELD_CODE
  );
}
