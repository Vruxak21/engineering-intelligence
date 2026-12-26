/**
 * The database suites, in groups that can run on separate machines (CI-001). Without a
 * group, `pnpm test:integration` runs all of them. tests/integration-harness.test.ts fails
 * if a suite is in no group or a group is missing from .github/workflows/quality.yml.
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const INTEGRATION_GROUPS = {
  core: [
    "tests/infrastructure.test.ts",
    "tests/ingestion-integration.test.ts",
    "tests/ingestion-pipeline.test.ts",
    "tests/ing002-integration.test.ts",
    "tests/ing002-pipeline.test.ts",
  ],
  "local-import": ["tests/ing003-pipeline.test.ts"],
  "code-index": ["tests/idx001-pipeline.test.ts"],
};

/**
 * The suites for the arguments of `pnpm test:integration`: none, or `--group <name>`.
 * @param {readonly string[]} args
 * @returns {string[]}
 */
export function selectSuites(args) {
  if (args.length === 0) return Object.values(INTEGRATION_GROUPS).flat();
  const [option, name] = args;
  if (
    args.length !== 2 ||
    option !== "--group" ||
    name === undefined ||
    !Object.hasOwn(INTEGRATION_GROUPS, name)
  )
    throw new Error(
      `Usage: pnpm test:integration [--group ${Object.keys(INTEGRATION_GROUPS).join("|")}]`,
    );
  return [...(INTEGRATION_GROUPS[name] ?? [])];
}
