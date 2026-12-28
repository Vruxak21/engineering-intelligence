import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  changesDependencies,
  commitRange,
  unsuccessful,
} from "../scripts/ci.mjs";

/** CI-001: the hosted checks decide what may be merged, so their own rules are tested here. */
const A = "a".repeat(40);
const B = "b".repeat(40);
const directory = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(directory).map((name) => ({
  name,
  text: readFileSync(new URL(name, directory), "utf8"),
}));
const quality = workflows.find(({ name }) => name === "quality.yml")!.text;

/** The jobs of a workflow by name, each with its own lines. */
function jobsOf(text: string) {
  const [, body = ""] = text.split(/^jobs:\n/mu);
  return new Map(
    body
      .split(/^(?= {2}[a-z-]+:\n)/mu)
      .filter((part) => /^ {2}[a-z-]+:\n/u.test(part))
      .map((part) => [part.trim().split(":")[0]!, part]),
  );
}

describe("gate", () => {
  it("accepts nothing but success", () => {
    expect(
      unsuccessful({
        quick: { result: "success" },
        e2e: { result: "success" },
      }),
    ).toEqual([]);
    for (const result of ["failure", "cancelled", "skipped", "", undefined])
      expect(
        unsuccessful({ quick: { result: "success" }, e2e: { result } }),
      ).toHaveLength(1);
    expect(() => unsuccessful({})).toThrow("no jobs");
  });

  it("waits for every other job and always runs", () => {
    const jobs = jobsOf(quality);
    const gate = jobs.get("gate")!;
    const needs = /^ {4}needs: \[(.+)\]$/mu.exec(gate)![1]!.split(", ");
    expect(needs.sort()).toEqual(
      [...jobs.keys()].filter((name) => name !== "gate").sort(),
    );
    expect(gate).toMatch(/^ {4}if: always\(\)$/mu);
  });
});

describe("commit range", () => {
  const known = () => true;
  it("covers a whole pull request and a whole push", () => {
    for (const event of ["pull_request", "push"])
      expect(commitRange({ event, base: A, head: B }, known)).toEqual({
        base: A,
        head: B,
      });
  });

  it("falls back to the whole history, never to less", () => {
    expect(commitRange({ event: "workflow_dispatch" }, known)).toBeNull();
    expect(
      commitRange({ event: "push", base: "0".repeat(40), head: B }, known),
    ).toBeNull();
    expect(
      commitRange({ event: "push", base: A, head: B }, () => false),
    ).toBeNull();
  });

  it("refuses values that are not commits", () => {
    expect(() =>
      commitRange({ event: "pull_request", base: "--all", head: B }, known),
    ).toThrow("base commit");
    expect(() =>
      commitRange({ event: "push", base: A, head: "main; id" }, known),
    ).toThrow("head commit");
  });
});

it("audits when a dependency file changes", () => {
  for (const file of [
    "package.json",
    "apps/web/package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".npmrc",
    ".pnpmfile.cjs",
  ])
    expect(changesDependencies(["README.md", file])).toBe(true);
  expect(changesDependencies(["docs/package.json.md", "a.ts", ""])).toBe(false);
});

describe.each(workflows)("$name", ({ text }) => {
  it("has a read-only token, no secrets and free runners", () => {
    expect(text).toMatch(/^permissions:\n {2}contents: read\n(?! )/mu);
    expect(text.match(/permissions:/gu)).toHaveLength(1);
    expect(text).not.toMatch(/pull_request_target|workflow_run|secrets\./u);
    for (const [, runner] of text.matchAll(/runs-on: (.+)/gu))
      expect(runner).toBe("ubuntu-24.04");
  });

  it("limits every job, and leaves no credentials after a checkout", () => {
    for (const job of jobsOf(text).values()) {
      expect(job).toMatch(/^ {4}timeout-minutes: \d+$/mu);
      expect(job.match(/persist-credentials: false/gu)?.length).toBe(
        job.match(/uses: actions\/checkout@/gu)?.length,
      );
    }
  });

  it("pins every action to a commit", () => {
    const uses = [...text.matchAll(/uses: (.+)/gu)].map((match) => match[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses)
      expect(action).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40} # v[\d.]+$/u);
  });

  it("puts no expression into a shell command", () => {
    // Values reach commands through `env`, where the shell does not parse them.
    const commands = [
      ...text.matchAll(
        /^( *)(?:- )?run: (?:\|\n((?:\1 {2,}.*\n|\n)+)|(.+))/gmu,
      ),
    ].map((match) => match[2] ?? match[3]!);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(command).not.toContain("${{");
  });

  it("reads no text that a contributor chooses", () => {
    expect(text).not.toMatch(
      /\.(title|body|head_ref|ref_name|label|message)\b/u,
    );
    expect(text).not.toMatch(/github\.head_ref|head\.ref/u);
  });
});

it("starts for every pull request", () => {
  expect(quality).toMatch(/^ {2}pull_request:\n {2}push:/mu);
  expect(quality).not.toMatch(/^ +paths(-ignore)?:/mu);
});
