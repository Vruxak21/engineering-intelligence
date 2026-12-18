/**
 * Strict canonicalizer for public GitHub repository URLs.
 *
 * The Git host is a constant. Nothing in the input can select a different host, port,
 * protocol or path, so a pasted value cannot be used to reach another network target.
 */

export const GITHUB_HOST = "github.com";
export const MAX_REPOSITORY_URL_LENGTH = 2048;

export type GitHubUrlErrorCode =
  | "empty"
  | "too_long"
  | "invalid_characters"
  | "unsupported_scheme"
  | "unsupported_host"
  | "credentials_not_allowed"
  | "port_not_allowed"
  | "query_or_fragment_not_allowed"
  | "not_repository_root"
  | "invalid_owner"
  | "invalid_repository";

export type GitHubRepositoryReference = {
  owner: string;
  repo: string;
  ownerKey: string;
  repoKey: string;
  canonicalUrl: string;
  webUrl: string;
  displayName: string;
};

export type GitHubUrlResult =
  | { ok: true; value: GitHubRepositoryReference }
  | { ok: false; code: GitHubUrlErrorCode; message: string };

const MESSAGES: Record<GitHubUrlErrorCode, string> = {
  empty: "Enter a GitHub repository URL.",
  too_long: "The URL is too long.",
  invalid_characters:
    "The URL contains spaces, control characters or non-ASCII characters.",
  unsupported_scheme:
    "Only https://github.com repository URLs are supported (no SSH, git or file URLs).",
  unsupported_host: "Only public repositories on github.com are supported.",
  credentials_not_allowed:
    "Remove the username, password or token from the URL. Only public repositories are supported.",
  port_not_allowed: "Remove the port number from the URL.",
  query_or_fragment_not_allowed:
    "Remove the query string or #fragment from the URL.",
  not_repository_root:
    "Paste the repository's root URL, for example https://github.com/owner/repository.",
  invalid_owner: "The owner name is not a valid GitHub user or organization.",
  invalid_repository: "The repository name is not valid.",
};

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
// Printable ASCII only. Rejects whitespace inside the value, control characters and
// Unicode (including IDN look-alike hosts and full-width slashes).
const SAFE_CHARACTERS = /^[\x21-\x7e]+$/;

function failure(code: GitHubUrlErrorCode): GitHubUrlResult {
  return { ok: false, code, message: MESSAGES[code] };
}

export function githubUrlErrorMessage(code: GitHubUrlErrorCode) {
  return MESSAGES[code];
}

export function parseGitHubRepositoryUrl(input: unknown): GitHubUrlResult {
  if (typeof input !== "string") return failure("empty");
  const value = input.trim();
  if (!value) return failure("empty");
  if (value.length > MAX_REPOSITORY_URL_LENGTH) return failure("too_long");
  if (!SAFE_CHARACTERS.test(value)) return failure("invalid_characters");

  let rest: string;
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme !== "https" && scheme !== "http")
      return failure("unsupported_scheme");
    if (!value.slice(schemeMatch[0].length).startsWith("//"))
      return failure("unsupported_scheme");
    rest = value.slice(schemeMatch[0].length + 2);
  } else {
    if (value.startsWith("//")) return failure("unsupported_scheme");
    // scp-like SSH form: git@github.com:owner/repo.git
    if (/^[^/]*@[^/]*:/.test(value)) return failure("unsupported_scheme");
    rest = value;
  }

  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  let remainder = authorityEnd === -1 ? "" : rest.slice(authorityEnd);

  if (authority.includes("@")) return failure("credentials_not_allowed");
  if (authority.includes(":")) {
    // Includes IPv6 literals and explicit ports; neither is ever a valid GitHub host here.
    if (authority.startsWith("[")) return failure("unsupported_host");
    return failure("port_not_allowed");
  }
  const host = authority.toLowerCase().replace(/\.$/, "");
  if (host !== GITHUB_HOST && host !== `www.${GITHUB_HOST}`)
    return failure("unsupported_host");

  if (remainder.includes("?") || remainder.includes("#"))
    return failure("query_or_fragment_not_allowed");
  if (remainder.includes("\\") || remainder.includes("%"))
    return failure("not_repository_root");

  remainder = remainder.replace(/^\//, "").replace(/\/$/, "");
  const segments = remainder === "" ? [] : remainder.split("/");
  if (segments.length !== 2 || segments.some((segment) => segment === ""))
    return failure("not_repository_root");

  const owner = segments[0]!;
  let repo = segments[1]!;
  if (!OWNER_PATTERN.test(owner)) return failure("invalid_owner");
  if (repo.toLowerCase().endsWith(".git")) repo = repo.slice(0, -4);
  if (
    !REPOSITORY_PATTERN.test(repo) ||
    repo === "." ||
    repo === ".." ||
    repo.toLowerCase().endsWith(".git")
  )
    return failure("invalid_repository");

  return {
    ok: true,
    value: {
      owner,
      repo,
      ownerKey: owner.toLowerCase(),
      repoKey: repo.toLowerCase(),
      canonicalUrl: `https://${GITHUB_HOST}/${owner}/${repo}.git`,
      webUrl: `https://${GITHUB_HOST}/${owner}/${repo}`,
      displayName: `${owner}/${repo}`,
    },
  };
}

/** True only for URLs produced by {@link parseGitHubRepositoryUrl}. */
export function isCanonicalGitHubRemote(url: string) {
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\.git$/.exec(
      url,
    );
  if (!match) return false;
  const reparsed = parseGitHubRepositoryUrl(url);
  return reparsed.ok && reparsed.value.canonicalUrl === url;
}
