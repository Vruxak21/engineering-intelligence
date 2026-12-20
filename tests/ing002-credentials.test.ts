import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createSecretFile,
  loadSecretFile,
  readSecretFile,
  SecretFileError,
} from "../packages/storage/src/index.ts";
import {
  basicAuthorizationHeader,
  checkTokenFormat,
  classifyGitFailure,
  classifyGitHubFailure,
  containsGitHubCredential,
  createCredentialVault,
  CREDENTIAL_IN_TEXT_FIELD,
  createGitHubClient,
  CredentialDecryptError,
  CredentialKeyUnavailableError,
  decryptToken,
  encryptToken,
  ImportError,
  IMPORT_ERROR_MESSAGES,
  isTransientImportError,
  keyIdentifier,
  nextPageFromLink,
  parseTokenExpiration,
  rateLimitRetryAt,
  remoteHeaderScope,
  withAuthorizationHeader,
} from "../packages/ingestion/src/index.ts";

// Test-only token-shaped strings; none of them is a real credential.
const TOKEN = `github_pat_${"A1b2".repeat(20)}`;
const OTHER_TOKEN = `github_pat_${"Z9y8".repeat(20)}`;

describe("ING-002 secret key files", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ei-secret-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("creates a 0600 key in a 0700 directory and reads the same bytes back", async () => {
    const path = join(root, "secrets", "access.key");
    const created = await createSecretFile(path);
    expect(created).toHaveLength(32);
    const content = await readFile(path, "utf8");
    expect(content).toMatch(/^[0-9a-f]{64}\n?$/);
    expect(await readSecretFile(path)).toEqual(created);
    expect(await loadSecretFile(path, { create: true })).toEqual(created);
  });

  it("never replaces an existing key file", async () => {
    const path = join(root, "secrets", "access.key");
    const first = await createSecretFile(path);
    expect(await createSecretFile(path)).toBeNull();
    expect(await readSecretFile(path)).toEqual(first);
  });

  async function rejects(path: string, problem: string) {
    const error = await readSecretFile(path).catch((caught) => caught);
    expect(error).toBeInstanceOf(SecretFileError);
    expect((error as SecretFileError).problem).toBe(problem);
    // Errors never carry the file content.
    expect(String((error as Error).message)).not.toMatch(/[0-9a-f]{64}/);
  }

  it("reports a missing key without creating it", async () => {
    await rejects(join(root, "secrets", "access.key"), "missing");
    await expect(
      loadSecretFile(join(root, "absent", "access.key"), { create: false }),
    ).rejects.toBeInstanceOf(SecretFileError);
  });

  it("rejects symbolic links to a valid key", async () => {
    const real = join(root, "secrets", "real.key");
    await createSecretFile(real);
    const link = join(root, "secrets", "link.key");
    await symlink(real, link);
    await rejects(link, "not_regular_file");
  });

  it("rejects a key readable by group or others", async () => {
    const path = join(root, "secrets", "access.key");
    await createSecretFile(path);
    await chmod(path, 0o640);
    await rejects(path, "permissions_too_open");
  });

  it("rejects a key directory open to other users", async () => {
    const path = join(root, "secrets", "access.key");
    await createSecretFile(path);
    await chmod(join(root, "secrets"), 0o755);
    await rejects(path, "directory_insecure");
  });

  it("rejects malformed content", async () => {
    const directory = join(root, "secrets");
    await mkdir(directory, { mode: 0o700 });
    const path = join(directory, "access.key");
    await writeFile(path, "not-a-key\n", { mode: 0o600 });
    await rejects(path, "invalid_content");
  });
});

describe("ING-002 token format", () => {
  it("accepts fine-grained tokens and trims paste whitespace", () => {
    expect(checkTokenFormat(`  ${TOKEN}\n`)).toEqual({
      ok: true,
      token: TOKEN,
    });
  });

  it.each(["ghp_", "gho_", "ghu_", "ghs_", "ghr_"])(
    "refuses %s tokens as classic or non-PAT",
    (prefix) => {
      expect(checkTokenFormat(`${prefix}${"a".repeat(36)}`)).toEqual({
        ok: false,
        code: "token_classic_not_allowed",
      });
    },
  );

  it.each([
    "",
    "github_pat_short",
    `github_pat_${"a".repeat(250)}`,
    `github_pat_${"a".repeat(30)} extra`,
    `github_pat_${"a".repeat(30)}\u0000`,
    12,
    null,
  ])("refuses malformed value %#", (value) => {
    expect(checkTokenFormat(value)).toEqual({
      ok: false,
      code: "token_invalid_format",
    });
  });
});

describe("ING-002 token encryption", () => {
  const key = randomBytes(32);
  const binding = {
    installationId: "11111111-1111-4111-8111-111111111111",
    connectionId: "22222222-2222-4222-8222-222222222222",
    keyId: keyIdentifier(key),
  };

  it("round-trips and uses a fresh nonce each time", () => {
    const first = encryptToken(TOKEN, key, binding);
    const second = encryptToken(TOKEN, key, binding);
    expect(first.nonce).toHaveLength(12);
    expect(first.nonce.equals(second.nonce)).toBe(false);
    expect(first.ciphertext.includes(Buffer.from(TOKEN))).toBe(false);
    expect(decryptToken(first, key, binding)).toBe(TOKEN);
  });

  it.each([
    [
      "another connection",
      { connectionId: "33333333-3333-4333-8333-333333333333" },
    ],
    [
      "another installation",
      { installationId: "44444444-4444-4444-8444-444444444444" },
    ],
  ])("refuses a ciphertext moved to %s", (_label, change) => {
    const encrypted = encryptToken(TOKEN, key, binding);
    expect(() =>
      decryptToken(encrypted, key, { ...binding, ...change }),
    ).toThrow(CredentialDecryptError);
  });

  it("refuses a different key and tampered ciphertext", () => {
    const encrypted = encryptToken(TOKEN, key, binding);
    const other = randomBytes(32);
    expect(() =>
      decryptToken(encrypted, other, {
        ...binding,
        keyId: keyIdentifier(other),
      }),
    ).toThrow(CredentialDecryptError);
    const tampered = Buffer.from(encrypted.ciphertext);
    tampered[0] = tampered[0]! ^ 1;
    expect(() =>
      decryptToken({ ...encrypted, ciphertext: tampered }, key, binding),
    ).toThrow(CredentialDecryptError);
  });

  it("derives a key identifier that does not reveal the key", () => {
    expect(keyIdentifier(key)).toMatch(/^[0-9a-f]{32}$/);
    expect(key.toString("hex")).not.toContain(keyIdentifier(key));
  });
});

describe("ING-002 credential vault", () => {
  const CONNECTION = "22222222-2222-4222-8222-222222222222";
  function setup(options: { keyAvailable?: boolean; stored?: boolean } = {}) {
    let key: Buffer | null =
      options.keyAvailable === false ? null : randomBytes(32);
    const rows = new Map<
      string,
      {
        id: string;
        ciphertext: Buffer;
        nonce: Buffer;
        keyId: string;
        tokenVersion: number;
        status: "active" | "invalid";
        expiresAt: Date | null;
        githubUserId: number;
      }
    >();
    const vault = createCredentialVault({
      loadKey: async ({ create }) => {
        if (key) return key;
        if (create) {
          key = randomBytes(32);
          return key;
        }
        throw new Error("missing");
      },
      store: {
        storedKeyIds: async () =>
          options.stored
            ? ["f".repeat(32)]
            : [...rows.values()].map((row) => row.keyId),
        getConnectionSecret: async (id) => rows.get(id) ?? null,
      },
      installationId: async () => "11111111-1111-4111-8111-111111111111",
    });
    return { vault, rows, setKey: (value: Buffer | null) => (key = value) };
  }

  async function save(context: ReturnType<typeof setup>, extra = {}) {
    const encrypted = await context.vault.encrypt(CONNECTION, TOKEN);
    context.rows.set(CONNECTION, {
      id: CONNECTION,
      ...encrypted,
      tokenVersion: 1,
      status: "active",
      expiresAt: null,
      githubUserId: 7,
      ...extra,
    });
  }

  it("creates the key on first encryption and decrypts the token", async () => {
    const context = setup({ keyAvailable: false });
    await save(context);
    await expect(context.vault.decrypt(CONNECTION)).resolves.toEqual({
      token: TOKEN,
      tokenVersion: 1,
      githubUserId: 7,
    });
  });

  it("never creates a new key while ciphertext exists", async () => {
    const context = setup({ keyAvailable: false, stored: true });
    await expect(
      context.vault.encrypt(CONNECTION, TOKEN),
    ).rejects.toBeInstanceOf(CredentialKeyUnavailableError);
  });

  it.each([
    ["connection_missing", "missing", {}],
    ["credential_invalid", "row", { status: "invalid" }],
    ["credential_expired", "row", { expiresAt: new Date(Date.now() - 1000) }],
  ] as const)("reports %s without the token", async (code, kind, extra) => {
    const context = setup();
    if (kind === "row") await save(context, extra);
    const error = await context.vault
      .decrypt(CONNECTION)
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(ImportError);
    expect((error as ImportError).code).toBe(code);
    expect(JSON.stringify(error)).not.toContain(TOKEN);
  });

  it("reports credential_unavailable when the key is replaced", async () => {
    const context = setup();
    await save(context);
    context.setKey(randomBytes(32));
    const error = await context.vault
      .decrypt(CONNECTION)
      .catch((caught) => caught);
    expect((error as ImportError).code).toBe("credential_unavailable");
  });
});

describe("ING-002 GitHub REST client", () => {
  const response = (
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });

  it("classifies failures by status and documented rate-limit signals", () => {
    expect(classifyGitHubFailure(response(401, {}))).toBe("credential_invalid");
    expect(classifyGitHubFailure(response(429, {}))).toBe(
      "github_rate_limited",
    );
    expect(
      classifyGitHubFailure(
        response(403, {}, { "x-ratelimit-remaining": "0" }),
      ),
    ).toBe("github_rate_limited");
    expect(
      classifyGitHubFailure(response(403, {}, { "retry-after": "5" })),
    ).toBe("github_rate_limited");
    expect(
      classifyGitHubFailure(response(403, {}), "API rate limit exceeded"),
    ).toBe("github_rate_limited");
    expect(classifyGitHubFailure(response(403, {}))).toBe(
      "not_found_or_no_access",
    );
    expect(classifyGitHubFailure(response(404, {}))).toBe(
      "not_found_or_no_access",
    );
    expect(classifyGitHubFailure(response(502, {}))).toBe("github_unavailable");
    expect(classifyGitHubFailure(response(418, {}))).toBe("github_unexpected");
  });

  it("computes the retry time in GitHub's documented order", () => {
    const now = Date.parse("2026-12-19T00:00:00Z");
    expect(
      rateLimitRetryAt(response(403, {}, { "retry-after": "30" }), now),
    ).toBe("2026-12-19T00:00:30.000Z");
    const reset = String(now / 1000 + 120);
    expect(
      rateLimitRetryAt(
        response(
          403,
          {},
          { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset },
        ),
        now,
      ),
    ).toBe("2026-12-19T00:02:00.000Z");
    expect(rateLimitRetryAt(response(429, {}), now)).toBe(
      "2026-12-19T00:01:00.000Z",
    );
  });

  it("parses the token expiration header", () => {
    expect(parseTokenExpiration("2027-01-31 12:00:00 UTC")).toBe(
      "2027-01-31T12:00:00.000Z",
    );
    expect(parseTokenExpiration("2027-01-31 12:00:00 +0530")).toBe(
      "2027-01-31T06:30:00.000Z",
    );
    expect(parseTokenExpiration("tomorrow")).toBeNull();
    expect(parseTokenExpiration(null)).toBeNull();
  });

  it("follows only same-origin, same-path, sequential next links", () => {
    const api = "https://api.github.com";
    const link = (url: string) =>
      `<${url}>; rel="next", <${api}/user/repos?page=9>; rel="last"`;
    expect(
      nextPageFromLink(
        link(`${api}/user/repos?page=2&per_page=100`),
        api,
        "/user/repos",
        1,
      ),
    ).toBe(2);
    expect(
      nextPageFromLink(
        link("https://evil.example/user/repos?page=2"),
        api,
        "/user/repos",
        1,
      ),
    ).toBeNull();
    expect(
      nextPageFromLink(
        link(`${api}/orgs/x/repos?page=2`),
        api,
        "/user/repos",
        1,
      ),
    ).toBeNull();
    expect(
      nextPageFromLink(link(`${api}/user/repos?page=7`), api, "/user/repos", 1),
    ).toBeNull();
    expect(nextPageFromLink(null, api, "/user/repos", 1)).toBeNull();
  });

  it("sends the token only as a bearer header to the API origin", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = createGitHubClient({
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return response(
          200,
          { id: 7, login: "octo" },
          {
            "github-authentication-token-expiration": "2027-01-31 12:00:00 UTC",
          },
        );
      },
    });
    await expect(client.getAuthenticatedUser(TOKEN)).resolves.toEqual({
      ok: true,
      user: { id: 7, login: "octo" },
      expiresAt: "2027-01-31T12:00:00.000Z",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.github.com/user");
    expect(calls[0]!.url).not.toContain(TOKEN);
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe(
      `Bearer ${TOKEN}`,
    );
    // Redirects are never followed with the token attached.
    expect(calls[0]!.init.redirect).toBe("manual");
  });

  it("lists a page of repositories and validates each record", async () => {
    const client = createGitHubClient({
      fetchImpl: async () =>
        response(
          200,
          [
            {
              owner: { login: "octo" },
              name: "secret",
              private: true,
              size: 4,
            },
            { owner: { login: "../evil" }, name: "x" },
            { name: "no-owner" },
          ],
          { link: '<https://api.github.com/user/repos?page=2>; rel="next"' },
        ),
    });
    const page = await client.listRepositories(TOKEN, {
      page: 1,
      visibility: "private",
    });
    expect(
      page.ok && page.repositories.map((r) => `${r.owner}/${r.name}`),
    ).toEqual(["octo/secret"]);
    expect(page.ok && page.nextPage).toBe(2);
  });

  it("treats a renamed repository as no access, not a silent redirect", async () => {
    const client = createGitHubClient({
      fetchImpl: async () =>
        response(200, {
          owner: { login: "octo" },
          name: "renamed",
          private: true,
        }),
    });
    await expect(client.getRepository(TOKEN, "octo", "old")).resolves.toEqual({
      ok: false,
      code: "not_found_or_no_access",
    });
  });
});

describe("ING-002 Git authentication", () => {
  it("passes the credential only through command-scoped environment config", () => {
    const environment = withAuthorizationHeader(
      { PATH: "/usr/bin" },
      { token: TOKEN },
      remoteHeaderScope("https://github.com/octo/secret.git"),
    );
    expect(environment).toMatchObject({
      PATH: "/usr/bin",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
    });
    expect(environment.GIT_CONFIG_VALUE_0).toBe(
      basicAuthorizationHeader(TOKEN),
    );
    // The raw token appears nowhere: only its Basic encoding, in one variable.
    expect(JSON.stringify(environment)).not.toContain(TOKEN);
    expect(
      Buffer.from(
        environment.GIT_CONFIG_VALUE_0!.replace("Authorization: Basic ", ""),
        "base64",
      ).toString(),
    ).toBe(`revfolio:${TOKEN}`);
  });

  it("scopes the header to the remote origin only", () => {
    expect(remoteHeaderScope("https://github.com/octo/secret.git")).toBe(
      "https://github.com/",
    );
    expect(remoteHeaderScope("http://127.0.0.1:4100/octo/secret.git")).toBe(
      "http://127.0.0.1:4100/",
    );
  });

  it("classifies authenticated Git failures without echoing stderr", () => {
    expect(
      classifyGitFailure(
        "fatal: Authentication failed for 'https://github.com/x'",
        true,
      ),
    ).toBe("credential_invalid");
    const notFound =
      "remote: Repository not found.\nfatal: repository 'https://github.com/x/y/' not found";
    expect(classifyGitFailure(notFound, true)).toBe("access_denied");
    expect(classifyGitFailure(notFound, false)).toBe("not_found_or_private");
    expect(
      classifyGitFailure("error: The requested URL returned error: 403", true),
    ).toBe("access_denied");
    // T2-01: Git's own wording when the server sends a bare 404 with no message.
    const bare404 =
      "fatal: repository 'http://127.0.0.1:4100/octo/x.git/' not found";
    expect(classifyGitFailure(bare404, true)).toBe("access_denied");
    expect(classifyGitFailure(bare404, false)).toBe("not_found_or_private");
    // T2-06: an HTTP 429 is a rate limit for both access modes, and stays transient.
    const tooMany =
      "error: RPC failed; HTTP 429 curl 22 The requested URL returned error: 429\nfatal: expected flush after ref listing";
    expect(classifyGitFailure(tooMany, true)).toBe("rate_limited");
    expect(classifyGitFailure(tooMany, false)).toBe("rate_limited");
    expect(isTransientImportError("rate_limited")).toBe(true);
    expect(IMPORT_ERROR_MESSAGES.rate_limited).toMatch(/rate-limited/);
    expect(IMPORT_ERROR_MESSAGES.rate_limited).toMatch(/will be retried/);
    // Server errors are still network failures.
    expect(
      classifyGitFailure("The requested URL returned error: 502", true),
    ).toBe("network");
    // A missing branch is still a changed ref, not a missing repository.
    expect(
      classifyGitFailure(
        "warning: Could not find remote branch main to clone.\nfatal: Remote branch main not found in upstream origin",
        true,
      ),
    ).toBe("ref_changed");
  });

  it("does not leak a different token through the header", () => {
    expect(basicAuthorizationHeader(TOKEN)).not.toBe(
      basicAuthorizationHeader(OTHER_TOKEN),
    );
  });
});

describe("Credential detection in text fields (T2-05)", () => {
  // Built at run time; none is a real credential.
  const fineGrained = `github_pat_11${"Ab9_".repeat(15)}`;
  const classic = (prefix: string) => `${prefix}_${"Ab9".repeat(12)}`;

  it.each([
    ["a fine-grained token", fineGrained],
    ["a classic token", classic("ghp")],
    ["an OAuth token", classic("gho")],
    ["a user-to-server token", classic("ghu")],
    ["a server-to-server token", classic("ghs")],
    ["a refresh token", classic("ghr")],
    ["a token inside a sentence", `My project ${classic("ghp")} notes`],
    ["a token as a URL path segment", `https://github.com/${fineGrained}/x`],
    ["a token in URL userinfo", `https://x:${classic("ghp")}@github.com/o/r`],
  ])("recognizes %s", (_name, value) => {
    expect(containsGitHubCredential(value)).toBe(true);
  });

  it.each([
    "ghp_test",
    "github_pat_short",
    "My ghs_ project",
    "https://github.com/octo/hello-world",
    `ghx_${"Ab9".repeat(12)}`,
    "",
  ])("leaves ordinary text %j alone", (value) => {
    expect(containsGitHubCredential(value)).toBe(false);
  });

  it("ignores non-string values", () => {
    expect(containsGitHubCredential(undefined)).toBe(false);
    expect(containsGitHubCredential(42)).toBe(false);
    expect(containsGitHubCredential({ token: fineGrained })).toBe(false);
  });

  it("has a fixed message that names no part of the value", () => {
    expect(CREDENTIAL_IN_TEXT_FIELD.code).toBe("credential_in_text_field");
    expect(CREDENTIAL_IN_TEXT_FIELD.message).not.toMatch(
      /gh[pousr]_|github_pat_/,
    );
  });
});
