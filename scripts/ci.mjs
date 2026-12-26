import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * Decisions of .github/workflows/quality.yml, kept here so that they can be tested. Values
 * from GitHub arrive as environment variables, never inside a command line.
 */

const COMMIT = /^[0-9a-f]{40}$/u;

/**
 * The commits an event adds, or null for the whole history.
 * @param {{event?: string, base?: string, head?: string}} input
 * @param {(sha: string) => boolean} exists
 * @returns {{base: string, head: string} | null}
 */
export function commitRange({ event, base = "", head = "" }, exists) {
  if (event !== "pull_request" && event !== "push") return null;
  if (!COMMIT.test(head)) throw new Error("The head commit is not known");
  // A new branch has no earlier commit, and a rewritten one may have lost it.
  if (event === "push" && (/^0*$/u.test(base) || !exists(base))) return null;
  if (!COMMIT.test(base)) throw new Error("The base commit is not known");
  return { base, head };
}

/** @param {readonly string[]} files */
export function changesDependencies(files) {
  return files.some((file) =>
    /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.?pnpmfile\.[cm]?js)$/u.test(
      file,
    ),
  );
}

/**
 * Names the jobs that did not succeed. Skipped and cancelled jobs count as failed.
 * @param {Record<string, {result?: string}>} needs
 */
export function unsuccessful(needs) {
  const jobs = Object.entries(needs);
  if (jobs.length === 0) throw new Error("The gate has no jobs to check");
  return jobs
    .filter(([, job]) => job.result !== "success")
    .map(([name, job]) => `${name}: ${job.result ?? "unknown"}`);
}

/** @param {string} command @param {string[]} args */
function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

/** @param {string[]} args */
function git(args) {
  const result = spawnSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed`);
  return result.stdout;
}

function range() {
  return commitRange(
    {
      event: process.env.CI_EVENT,
      base: process.env.CI_BASE,
      head: process.env.CI_HEAD,
    },
    (sha) =>
      spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`]).status === 0,
  );
}

async function main() {
  switch (process.argv[2]) {
    case "secrets": {
      const commits = range();
      console.log(
        commits
          ? `Scanning ${git(["rev-list", "--count", `${commits.base}..${commits.head}`]).trim()} commit(s)`
          : "Scanning the whole history",
      );
      run("gitleaks", [
        "git",
        "--no-banner",
        "--redact",
        ...(commits ? [`--log-opts=${commits.base}..${commits.head}`] : []),
        ".",
      ]);
      break;
    }
    case "audit": {
      const commits = range();
      if (
        commits &&
        !changesDependencies(
          git([
            "diff",
            "--name-only",
            "-z",
            `${commits.base}...${commits.head}`,
          ]).split("\0"),
        )
      ) {
        console.log(
          "No dependency file changed; the weekly run covers the audit",
        );
        break;
      }
      run("pnpm", ["audit"]);
      break;
    }
    case "git": {
      const { requirePatchedGit } =
        await import("../tests/helpers/patched-git.ts");
      run(requirePatchedGit(), ["--version"]);
      break;
    }
    case "gate": {
      const failed = unsuccessful(JSON.parse(process.env.CI_NEEDS ?? "{}"));
      if (failed.length > 0) {
        console.error(`Not successful:\n${failed.join("\n")}`);
        process.exitCode = 1;
      } else console.log("All jobs succeeded");
      break;
    }
    default:
      throw new Error("Usage: node scripts/ci.mjs secrets|audit|git|gate");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
