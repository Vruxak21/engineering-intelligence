/**
 * Import failure codes. Messages are fixed strings: raw Git output, remote URLs and stack
 * traces are never stored or returned to clients.
 */
export const IMPORT_ERROR_CODES = [
  "not_found_or_private",
  "repository_moved",
  "empty_repository",
  "git_unsupported",
  "git_unavailable",
  "too_large",
  "too_many_files",
  "disk_space",
  "integrity_failed",
  "network",
  "timeout",
  "ref_changed",
  "rate_limited",
  "worker_lost",
  "enqueue_failed",
  "storage_unverified",
  // ING-002: private repositories fetched with a GitHub connection.
  "credential_invalid",
  "credential_expired",
  "credential_unavailable",
  "connection_missing",
  "access_denied",
  "internal",
] as const;

export type ImportErrorCode = (typeof IMPORT_ERROR_CODES)[number];

const TRANSIENT = new Set<ImportErrorCode>([
  "network",
  "timeout",
  "ref_changed",
  "rate_limited",
  "internal",
]);

export const IMPORT_ERROR_MESSAGES: Record<ImportErrorCode, string> = {
  not_found_or_private:
    "The repository was not found or is not public. To import a private repository, add a GitHub connection in Settings and import it from that connection.",
  repository_moved:
    "GitHub reports that this repository has moved or been renamed. Import it using its current URL.",
  empty_repository: "The repository has no commits on its default branch.",
  git_unsupported:
    "The installed Git version has known security vulnerabilities. Install a patched Git release (2.56.1 or a patched backport) and set GIT_BINARY if needed.",
  git_unavailable:
    "Git could not be found. Install Git and set GIT_BINARY if it is not on the PATH.",
  too_large: "The repository exceeds the configured size limit.",
  too_many_files: "The repository has more files than the configured limit.",
  disk_space: "There is not enough free disk space to import the repository.",
  integrity_failed:
    "The downloaded repository data failed Git's integrity checks.",
  network: "GitHub could not be reached. The import will be retried.",
  timeout: "The import took longer than the configured time limit.",
  ref_changed: "The default branch changed during the import.",
  rate_limited: "GitHub rate-limited the request. The import will be retried.",
  worker_lost: "The import stopped unexpectedly and could not be resumed.",
  enqueue_failed: "The import could not be scheduled.",
  storage_unverified:
    "Repository storage does not belong to this database, so imports are paused. See SETUP.md (repository storage ownership).",
  credential_invalid:
    "GitHub rejected the connection's token. It may have been revoked or expired. Replace the token in Settings.",
  credential_expired:
    "The connection's token has expired. Replace the token in Settings.",
  credential_unavailable:
    "The connection's token could not be read because the credential key file is missing, changed or insecure. See SETUP.md (GitHub connections).",
  connection_missing:
    "This private repository has no GitHub connection. Reconnect it to a connection that can read it.",
  access_denied:
    "The connection's token cannot read this repository. Check the token's repository access and permissions (Contents and Metadata: read-only), or an organisation approval may be pending.",
  internal: "The import failed because of an internal error.",
};

export function isTransientImportError(code: ImportErrorCode) {
  return TRANSIENT.has(code);
}

export class ImportError extends Error {
  readonly code: ImportErrorCode;

  constructor(code: ImportErrorCode) {
    super(IMPORT_ERROR_MESSAGES[code]);
    this.name = "ImportError";
    this.code = code;
  }
}

export function importErrorCode(error: unknown): ImportErrorCode {
  return error instanceof ImportError ? error.code : "internal";
}
