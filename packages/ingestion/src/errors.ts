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
  // ING-003: archive and local project imports.
  "archive_invalid",
  "archive_bomb",
  "archive_ambiguous",
  "source_changed",
  "source_missing",
  "source_unavailable",
  "upload_missing",
  "storage_quota",
  "local_git_unsafe",
  "internal",
] as const;

export type ImportErrorCode = (typeof IMPORT_ERROR_CODES)[number];

const TRANSIENT = new Set<ImportErrorCode>([
  "network",
  "timeout",
  "ref_changed",
  "rate_limited",
  // ING-003 (owner decision Q12): a local file changed while it was read; retry.
  "source_changed",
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
  archive_invalid:
    "The archive is not a valid ZIP file, or its structure is inconsistent (for example local and central headers disagree, or entries are truncated or corrupt).",
  archive_bomb:
    "The archive expands far beyond its size or the configured limits (a possible ZIP bomb), so it was not imported.",
  archive_ambiguous:
    "The archive contains ambiguous paths (duplicates, Unicode normalisation collisions, a file and folder with the same name, or absolute or parent-directory paths), so it was not imported.",
  source_changed:
    "Files in the project folder changed while they were being read. The import will be retried.",
  source_missing:
    "The project folder no longer exists or is no longer inside an allowed local root.",
  source_unavailable:
    "Local project import is disabled or cannot be used safely on this system. See SETUP.md (local projects).",
  upload_missing:
    "The uploaded archive is no longer available. Upload it again.",
  storage_quota:
    "Repository storage has reached its configured limit (IMPORT_MAX_STORAGE_BYTES). Delete repositories or raise the limit.",
  local_git_unsafe:
    "This folder's Git metadata uses features that cannot be read safely (for example alternates, links outside the folder or command settings). Import it as files only.",
  internal: "The import failed because of an internal error.",
};

export function isTransientImportError(code: ImportErrorCode) {
  return TRANSIENT.has(code);
}

export class ImportError extends Error {
  readonly code: ImportErrorCode;
  /** With `git_unsupported`: the version that was found, for the worker's log. */
  readonly gitVersion: string | undefined;

  constructor(code: ImportErrorCode, gitVersion?: string) {
    super(IMPORT_ERROR_MESSAGES[code]);
    this.name = "ImportError";
    this.code = code;
    this.gitVersion = gitVersion;
  }
}

export function importErrorCode(error: unknown): ImportErrorCode {
  return error instanceof ImportError ? error.code : "internal";
}
