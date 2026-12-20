import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname, join, normalize } from "node:path";

/**
 * TEST ONLY (ING-002). Serves a fixture bare repository over smart HTTP on 127.0.0.1
 * through `git http-backend`, requiring HTTP Basic credentials whose password equals the
 * expected token. Records every Authorization header it saw so tests can assert the token
 * reached the remote only that way.
 */
export type GitHttpFixture = {
  origin: string;
  urlFor(repository: string): string;
  /** Authorization header values received, in order. */
  authorizations: string[];
  setToken(token: string | null): void;
  /**
   * Answers the next `count` authorized requests with `status` and `headers` instead of
   * serving them, e.g. 429 with `retry-after` for a rate-limited clone (T2-04).
   */
  failNext(
    count: number,
    status: number,
    headers?: Record<string, string>,
  ): void;
  close(): Promise<void>;
};

export async function startGitHttpFixture(input: {
  git: string;
  /** Serve one bare repository (its parent directory becomes the project root)… */
  bareDirectory?: string;
  /** …or a whole project root, e.g. one holding `octo/secret.git`. */
  projectRoot?: string;
  token: string;
  /**
   * Answer a request for a repository that is not in the project root the way GitHub
   * does for a token without access: HTTP 404 with the text body "Repository not found."
   * (Git then prints `remote: Repository not found.`). Without it, `git http-backend`
   * answers a bare 404 and Git prints only its own generic message.
   */
  githubNotFound?: boolean;
}): Promise<GitHttpFixture> {
  const projectRoot =
    input.projectRoot ?? dirname(input.bareDirectory ?? "/nonexistent/x");
  const repositoryName = input.bareDirectory
    ? input.bareDirectory.slice(projectRoot.length + 1)
    : "";
  let token: string | null = input.token;
  let failures: {
    count: number;
    status: number;
    headers: Record<string, string>;
  } = { count: 0, status: 0, headers: {} };
  const authorizations: string[] = [];

  function authorized(request: IncomingMessage) {
    const header = request.headers.authorization;
    if (typeof header === "string") authorizations.push(header);
    if (!token || typeof header !== "string" || !header.startsWith("Basic "))
      return false;
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const password = decoded.slice(decoded.indexOf(":") + 1);
    return password === token;
  }

  const server: Server = createServer((request, response) => {
    if (!authorized(request)) {
      response.writeHead(401, { "www-authenticate": 'Basic realm="fixture"' });
      response.end("authentication required");
      return;
    }
    if (failures.count > 0) {
      failures.count -= 1;
      response.writeHead(failures.status, {
        "content-type": "text/plain",
        ...failures.headers,
      });
      response.end("Too many requests\n");
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (input.githubNotFound) {
      const match = /^\/([^/]+\/[^/]+\.git)\//.exec(
        normalize(decodeURIComponent(url.pathname)),
      );
      if (!match || !existsSync(join(projectRoot, match[1]!))) {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("Repository not found.\n");
        return;
      }
    }
    const child = spawn(input.git, ["http-backend"], {
      env: {
        PATH: "/usr/bin:/bin",
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        REQUEST_METHOD: request.method ?? "GET",
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        REMOTE_ADDR: "127.0.0.1",
        ...(request.headers["git-protocol"]
          ? { GIT_PROTOCOL: String(request.headers["git-protocol"]) }
          : {}),
      },
    });
    request.pipe(child.stdin);
    let buffered = Buffer.alloc(0);
    let headersDone = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (headersDone) {
        response.write(chunk);
        return;
      }
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end === -1) return;
      headersDone = true;
      let status = 200;
      for (const line of buffered
        .subarray(0, end)
        .toString("latin1")
        .split("\r\n")) {
        const colon = line.indexOf(":");
        const name = line.slice(0, colon).trim();
        const value = line.slice(colon + 1).trim();
        if (name.toLowerCase() === "status")
          status = Number.parseInt(value, 10);
        else response.setHeader(name, value);
      }
      response.writeHead(status);
      response.write(buffered.subarray(end + 4));
    });
    child.on("close", () => response.end());
    child.on("error", () => {
      response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    urlFor: (repository = repositoryName) => `${origin}/${repository}`,
    authorizations,
    setToken: (value) => {
      token = value;
    },
    failNext: (count, status, headers = {}) => {
      failures = { count, status, headers };
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
