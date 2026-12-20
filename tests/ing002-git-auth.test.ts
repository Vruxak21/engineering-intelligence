import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createGitRunner,
  ImportError,
} from "../packages/ingestion/src/index.ts";
import {
  createGitFixture,
  findGitBinary,
  type GitFixture,
} from "./helpers/git-fixture.ts";
import {
  startGitHttpFixture,
  type GitHttpFixture,
} from "./helpers/git-http-fixture.ts";

/**
 * ING-002 authenticated Git transport against a local `git http-backend` that requires
 * Basic credentials: success, rejection classification, and leak checks on the process
 * list and the files Git leaves behind.
 */

// Test-only token-shaped strings; none of them is a real credential.
const TOKEN = `github_pat_${"Q7w8".repeat(20)}`;
const WRONG = `github_pat_${"X0x0".repeat(20)}`;
const GIT = findGitBinary();
const run = promisify(execFile);

let fixture: GitFixture;
let server: GitHttpFixture;
let work: string;

beforeAll(async () => {
  fixture = await createGitFixture("ei-ing002-auth-");
  fixture.commit([{ kind: "blob", path: "README.md", content: "private\n" }]);
  server = await startGitHttpFixture({
    git: GIT,
    bareDirectory: fixture.bareDirectory,
    token: TOKEN,
  });
  work = await mkdtemp(join(tmpdir(), "ei-ing002-clone-"));
});
afterAll(async () => {
  await server?.close();
  await rm(work, { recursive: true, force: true });
  await rm(fixture.root, { recursive: true, force: true });
});

function runner() {
  return createGitRunner({
    binary: GIT,
    homeDirectory: work,
    allowLoopbackHttpRemotesForTests: true,
    allowUnpatchedGitForLocalFixtures: true,
  });
}

async function filesUnder(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(full)));
    else out.push(full);
  }
  return out;
}

describe("ING-002 authenticated Git transport", () => {
  it("resolves HEAD and clones with the token, leaving no credential on disk", async () => {
    const git = runner();
    const url = server.urlFor("source.git");
    const head = await git.lsRemoteHead(url, { auth: { token: TOKEN } });
    expect(head.branch).toBe("main");

    // Sample the process table while the clone runs: Git's arguments must not hold it.
    const samples: string[] = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const { stdout } = await run("ps", ["-ax", "-o", "command="]);
        samples.push(stdout);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    })();
    const destination = join(work, "clone.git");
    await git.cloneBare({
      url,
      branch: head.branch,
      destination,
      timeoutMs: 60_000,
      maxBytes: 64 * 1024 * 1024,
      auth: { token: TOKEN },
    });
    sampling = false;
    await sampler;
    expect(samples.length).toBeGreaterThan(0);
    for (const sample of samples) expect(sample).not.toContain(TOKEN);

    expect((await stat(destination)).isDirectory()).toBe(true);
    const encoded = Buffer.from(`revfolio:${TOKEN}`).toString("base64");
    for (const file of await filesUnder(destination)) {
      const content = await readFile(file);
      expect(content.includes(Buffer.from(TOKEN)), file).toBe(false);
      expect(content.includes(Buffer.from(encoded)), file).toBe(false);
    }
    const config = await readFile(join(destination, "config"), "utf8");
    expect(config).not.toMatch(/extraheader|authorization/i);
    expect(config).not.toContain("@127.0.0.1");
    // The server saw the token only as a Basic Authorization header.
    expect(server.authorizations).toContain(`Basic ${encoded}`);
  });

  it("classifies a rejected token as credential_invalid", async () => {
    const error = await runner()
      .lsRemoteHead(server.urlFor("source.git"), { auth: { token: WRONG } })
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(ImportError);
    expect((error as ImportError).code).toBe("credential_invalid");
    expect(JSON.stringify(error)).not.toContain(WRONG);
    expect(String((error as Error).message)).not.toContain(WRONG);
  });

  it("classifies a bare HTTP 404 for an accepted token as access_denied (T2-01)", async () => {
    // This fixture server answers a missing repository with git http-backend's bare 404,
    // with no "Repository not found." text, so Git prints only its own message.
    const error = await runner()
      .lsRemoteHead(server.urlFor("missing.git"), { auth: { token: TOKEN } })
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(ImportError);
    expect((error as ImportError).code).toBe("access_denied");
  });

  it("never prompts or falls back to anonymous access without a token", async () => {
    const error = await runner()
      .lsRemoteHead(server.urlFor("source.git"))
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(ImportError);
    expect((error as ImportError).code).toBe("not_found_or_private");
  });

  it("refuses loopback HTTP remotes unless the test flag is set", async () => {
    const production = createGitRunner({ binary: GIT, homeDirectory: work });
    await expect(
      production.lsRemoteHead(server.urlFor("source.git"), {
        auth: { token: TOKEN },
      }),
    ).rejects.toThrow(/non-canonical/);
  });
});
