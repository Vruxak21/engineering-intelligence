import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * TEST ONLY (ING-002). A loopback stand-in for the GitHub REST endpoints Revfolio calls:
 * `GET /user`, `GET /user/repos` (paginated with `Link`) and `GET /repos/:owner/:repo`.
 * It answers like GitHub for a valid, rejected or rate-limited token and records only
 * whether each request's bearer token was valid, never the token itself.
 */
export type FakeGitHubApi = {
  origin: string;
  /** One entry per request: path and whether the bearer token was accepted. */
  requests: { path: string; authorized: boolean }[];
  setTokens(tokens: string[]): void;
  setRateLimited(value: boolean): void;
  /** Repositories the token can see (owner/name). */
  setRepositories(names: string[]): void;
  close(): Promise<void>;
};

export async function startFakeGitHubApi(input: {
  tokens: string[];
  repositories: string[];
  userId?: number;
  login?: string;
  expiration?: string;
}): Promise<FakeGitHubApi> {
  let tokens = new Set(input.tokens);
  let rateLimited = false;
  let repositories = [...input.repositories];
  const requests: { path: string; authorized: boolean }[] = [];
  const record = (name: string) => {
    const [owner, repo] = name.split("/");
    return {
      id: Math.abs(hash(name)),
      name: repo,
      full_name: name,
      owner: { login: owner },
      private: true,
      visibility: "private",
      archived: false,
      default_branch: "main",
      description: `Fixture ${name}`,
      size: 4,
    };
  };
  let origin = "";

  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const authorized = tokens.has(token);
    requests.push({ path: url.pathname, authorized });
    const send = (
      status: number,
      body: unknown,
      headers: Record<string, string> = {},
    ) => {
      response.writeHead(status, {
        "content-type": "application/json",
        ...headers,
      });
      response.end(JSON.stringify(body));
    };
    if (rateLimited)
      return send(
        403,
        { message: "API rate limit exceeded" },
        {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 60),
        },
      );
    if (!authorized) return send(401, { message: "Bad credentials" });
    if (url.pathname === "/user")
      return send(
        200,
        { id: input.userId ?? 7, login: input.login ?? "octo" },
        input.expiration
          ? { "github-authentication-token-expiration": input.expiration }
          : {},
      );
    if (url.pathname === "/user/repos") {
      const page = Number(url.searchParams.get("page") ?? "1");
      const perPage = Number(url.searchParams.get("per_page") ?? "30");
      const slice = repositories.slice((page - 1) * perPage, page * perPage);
      const last = Math.max(1, Math.ceil(repositories.length / perPage));
      const links: string[] = [];
      if (page < last) {
        const next = new URL(url);
        next.searchParams.set("page", String(page + 1));
        links.push(`<${origin}${next.pathname}${next.search}>; rel="next"`);
      }
      return send(
        200,
        slice.map(record),
        links.length ? { link: links.join(", ") } : {},
      );
    }
    const match = /^\/repos\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (match) {
      const name = `${decodeURIComponent(match[1]!)}/${decodeURIComponent(match[2]!)}`;
      const found = repositories.find(
        (candidate) => candidate.toLowerCase() === name.toLowerCase(),
      );
      return found
        ? send(200, record(found))
        : send(404, { message: "Not Found" });
    }
    return send(404, { message: "Not Found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    requests,
    setTokens: (value) => {
      tokens = new Set(value);
    },
    setRateLimited: (value) => {
      rateLimited = value;
    },
    setRepositories: (value) => {
      repositories = [...value];
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function hash(value: string) {
  let result = 0;
  for (const char of value) result = (result * 31 + char.charCodeAt(0)) | 0;
  return result || 1;
}
