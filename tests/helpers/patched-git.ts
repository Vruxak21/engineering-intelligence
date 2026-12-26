import { execFileSync } from "node:child_process";
import {
  GIT_MINIMUM_DESCRIPTION,
  isPatchedGitVersion,
  parseGitVersion,
} from "../../packages/ingestion/src/index.ts";

/** The Git named by TEST_GIT_BINARY. Refuses, with the reason, one the product would refuse. */
export function requirePatchedGit(
  binary = process.env.TEST_GIT_BINARY ?? "",
): string {
  const wanted = `TEST_GIT_BINARY must be the absolute path of Git ${GIT_MINIMUM_DESCRIPTION}`;
  if (!binary.startsWith("/")) throw new Error(`${wanted}. It is not set.`);
  let output: string;
  try {
    output = execFileSync(binary, ["--version"], { encoding: "utf8" });
  } catch {
    throw new Error(`${wanted}. ${binary} could not be run.`);
  }
  const version = parseGitVersion(output);
  if (!version || !isPatchedGitVersion(version))
    throw new Error(
      `${wanted}. ${binary} is ${version?.raw ?? "not a Git program"}.`,
    );
  return binary;
}
