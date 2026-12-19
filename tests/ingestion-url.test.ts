import { describe, expect, it } from "vitest";
import {
  isCanonicalGitHubRemote,
  parseGitHubRepositoryUrl,
} from "../packages/ingestion/src/github-url.ts";
import {
  isPatchedGitVersion,
  parseGitVersion,
} from "../packages/ingestion/src/git-version.ts";

const ACCEPTED: [string, string][] = [
  ["https://github.com/octo/repo", "https://github.com/octo/repo.git"],
  ["https://github.com/octo/repo.git", "https://github.com/octo/repo.git"],
  ["https://github.com/octo/repo/", "https://github.com/octo/repo.git"],
  ["https://github.com/octo/repo.git/", "https://github.com/octo/repo.git"],
  ["http://github.com/octo/repo", "https://github.com/octo/repo.git"],
  ["github.com/octo/repo", "https://github.com/octo/repo.git"],
  ["www.github.com/octo/repo", "https://github.com/octo/repo.git"],
  ["https://www.github.com/octo/repo", "https://github.com/octo/repo.git"],
  ["HTTPS://GitHub.COM/octo/repo", "https://github.com/octo/repo.git"],
  ["https://github.com./octo/repo", "https://github.com/octo/repo.git"],
  ["  https://github.com/octo/repo  ", "https://github.com/octo/repo.git"],
  [
    "https://github.com/Octo-Org/My.Repo_1",
    "https://github.com/Octo-Org/My.Repo_1.git",
  ],
  ["https://github.com/a/b", "https://github.com/a/b.git"],
  ["https://github.com/octo/.github", "https://github.com/octo/.github.git"],
  ["https://github.com/octo/repo.GIT", "https://github.com/octo/repo.git"],
  ["https://github.com/octo/x-y.z", "https://github.com/octo/x-y.z.git"],
];

const REJECTED: [unknown, string][] = [
  ["", "empty"],
  ["   ", "empty"],
  [undefined, "empty"],
  [42, "empty"],
  [`https://github.com/octo/${"r".repeat(2100)}`, "too_long"],
  ["https://github.com/octo/répo", "invalid_characters"],
  ["https://github.com/octo/repo name", "invalid_characters"],
  ["https://gіthub.com/octo/repo", "invalid_characters"],
  ["https://github.com／octo／repo", "invalid_characters"],
  ["https://github.com/octo/re\npo", "invalid_characters"],
  ["https://github.com/octo/\u0000repo", "invalid_characters"],
  ["ssh://git@github.com/octo/repo.git", "unsupported_scheme"],
  ["git@github.com:octo/repo.git", "unsupported_scheme"],
  ["git://github.com/octo/repo.git", "unsupported_scheme"],
  ["file:///etc/passwd", "unsupported_scheme"],
  ["ext::sh -c touch% /tmp/pwned", "invalid_characters"],
  ["ext::sh", "unsupported_scheme"],
  ["javascript:alert(1)", "unsupported_scheme"],
  ["https:github.com/octo/repo", "unsupported_scheme"],
  ["//github.com/octo/repo", "unsupported_scheme"],
  ["ftp://github.com/octo/repo", "unsupported_scheme"],
  ["https://gitlab.com/octo/repo", "unsupported_host"],
  ["https://github.com.evil.com/octo/repo", "unsupported_host"],
  ["https://evilgithub.com/octo/repo", "unsupported_host"],
  ["https://api.github.com/repos/octo/repo", "unsupported_host"],
  ["https://gist.github.com/octo/abc", "unsupported_host"],
  ["https://raw.githubusercontent.com/octo/repo/main/x", "unsupported_host"],
  ["https://127.0.0.1/octo/repo", "unsupported_host"],
  ["https://[::1]/octo/repo", "unsupported_host"],
  ["https://localhost/octo/repo", "unsupported_host"],
  ["https://user@github.com/octo/repo", "credentials_not_allowed"],
  ["https://user:token@github.com/octo/repo", "credentials_not_allowed"],
  ["https://ghp_secret@github.com/octo/repo", "credentials_not_allowed"],
  ["https://github.com:443/octo/repo", "port_not_allowed"],
  ["https://github.com:22/octo/repo", "port_not_allowed"],
  ["https://github.com/octo/repo?tab=readme", "query_or_fragment_not_allowed"],
  ["https://github.com/octo/repo#readme", "query_or_fragment_not_allowed"],
  ["https://github.com/octo", "not_repository_root"],
  ["https://github.com/", "not_repository_root"],
  ["https://github.com", "not_repository_root"],
  ["https://github.com/octo/repo/tree/main", "not_repository_root"],
  ["https://github.com/octo/repo/blob/main/README.md", "not_repository_root"],
  ["https://github.com/octo/repo/issues", "not_repository_root"],
  ["https://github.com//octo/repo", "not_repository_root"],
  ["https://github.com/octo//repo", "not_repository_root"],
  ["https://github.com/octo/%2e%2e", "not_repository_root"],
  ["https://github.com/octo/repo%2Fx", "not_repository_root"],
  ["https://github.com/octo\\repo", "not_repository_root"],
  ["https://github.com/-octo/repo", "invalid_owner"],
  ["https://github.com/octo-/repo", "invalid_owner"],
  ["https://github.com/oc--to/repo", "invalid_owner"],
  ["https://github.com/oc_to/repo", "invalid_owner"],
  [`https://github.com/${"o".repeat(40)}/repo`, "invalid_owner"],
  ["https://github.com/octo/..", "invalid_repository"],
  ["https://github.com/octo/.", "invalid_repository"],
  ["https://github.com/octo/.git", "invalid_repository"],
  ["https://github.com/octo/repo.git.git", "invalid_repository"],
  ["https://github.com/octo/re$po", "invalid_repository"],
  ["https://github.com/octo/re:po", "invalid_repository"],
  [`https://github.com/octo/${"r".repeat(101)}`, "invalid_repository"],
];

describe("GitHub repository URL validation", () => {
  it.each(ACCEPTED)("accepts %s", (input, canonical) => {
    const result = parseGitHubRepositoryUrl(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.canonicalUrl).toBe(canonical);
    expect(isCanonicalGitHubRemote(result.value.canonicalUrl)).toBe(true);
    expect(result.value.ownerKey).toBe(result.value.owner.toLowerCase());
    expect(result.value.repoKey).toBe(result.value.repo.toLowerCase());
  });

  it.each(REJECTED)("rejects %j as %s", (input, code) => {
    const result = parseGitHubRepositoryUrl(input);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe(code);
    // Messages never echo the input (it may contain a credential).
    if (typeof input === "string" && input.trim().length > 20)
      expect(result.message).not.toContain(input.trim());
    expect(result.message).not.toMatch(/ghp_secret|octo/);
  });

  it("treats owner and repository names case-insensitively for duplicate keys", () => {
    const a = parseGitHubRepositoryUrl("https://github.com/Octo/Repo");
    const b = parseGitHubRepositoryUrl("github.com/octo/repo.git");
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect([a.value.ownerKey, a.value.repoKey]).toEqual([
      b.value.ownerKey,
      b.value.repoKey,
    ]);
  });

  it("only treats exact canonical URLs as permitted Git remotes", () => {
    expect(isCanonicalGitHubRemote("https://github.com/octo/repo.git")).toBe(
      true,
    );
    for (const remote of [
      "https://github.com/octo/repo",
      "http://github.com/octo/repo.git",
      "https://www.github.com/octo/repo.git",
      "https://github.com/octo/repo.git/",
      "https://github.com/octo/repo.git?x",
      "file:///tmp/repo.git",
      "https://user@github.com/octo/repo.git",
      "ext::sh -c id",
      "--upload-pack=touch /tmp/x",
    ])
      expect(isCanonicalGitHubRemote(remote), remote).toBe(false);
  });
});

describe("Git minimum version policy", () => {
  it.each([
    ["git version 2.56.1", true],
    ["git version 2.57.0", true],
    ["git version 3.0.0", true],
    ["git version 2.56.0", false],
    ["git version 2.55.1", true],
    ["git version 2.55.0", false],
    ["git version 2.54.1", true],
    ["git version 2.53.1", true],
    ["git version 2.52.1", true],
    ["git version 2.51.3", true],
    ["git version 2.51.2", false],
    ["git version 2.50.2", true],
    ["git version 2.50.1 (Apple Git-155)", false],
    ["git version 2.49.9", false],
    ["git version 1.9.5", false],
  ])("%s patched=%s", (text, patched) => {
    const version = parseGitVersion(text);
    expect(version).not.toBeNull();
    expect(isPatchedGitVersion(version!)).toBe(patched);
  });

  it("rejects unparseable version output", () => {
    expect(parseGitVersion("hub version 2.14")).toBeNull();
    expect(parseGitVersion("")).toBeNull();
  });
});
