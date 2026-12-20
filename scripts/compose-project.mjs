// The Docker Compose project that `pnpm infra:*` and `pnpm dev:*` manage.

export const DEFAULT_COMPOSE_PROJECT = "engineering-intelligence";

/**
 * Optional override for an isolated stack (a second checkout, or a throwaway test run). It
 * must start with "engineering-intelligence-", so these scripts can never address another
 * application's Compose project.
 */
const OVERRIDE = /^engineering-intelligence-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {string}
 */
export function composeProject(env) {
  const value = env.EI_COMPOSE_PROJECT;
  if (value === undefined || value === "") return DEFAULT_COMPOSE_PROJECT;
  if (value.length > 63 || !OVERRIDE.test(value))
    throw new Error(
      'EI_COMPOSE_PROJECT must be "engineering-intelligence-" followed by lowercase letters, digits and single hyphens (at most 63 characters).',
    );
  return value;
}

/**
 * Arguments for `docker ps` that list every container of a Compose project, running or not.
 * @param {string} project
 */
export function projectContainersArgs(project) {
  return [
    "ps",
    "-a",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${project}`,
  ];
}

/**
 * Explains why a checkout without its own infra.env must not manage existing containers.
 * @param {string} project
 */
export function foreignContainersMessage(project) {
  return `Compose project "${project}" already has containers, but this checkout has no .local/infra.env. They were probably created from another checkout; managing them from here would recreate them with new credentials. Use the checkout that created them, copy its .local/infra.env here, or set EI_COMPOSE_PROJECT to a separate name (for example engineering-intelligence-2).`;
}

/**
 * The project a checkout's .local/infra.env was generated for. Files from before the
 * EI_COMPOSE_PROJECT line existed belong to the default project.
 * @param {Record<string, string | undefined>} infraEnv parsed .local/infra.env
 */
export function infraEnvProject(infraEnv) {
  return infraEnv.EI_COMPOSE_PROJECT || DEFAULT_COMPOSE_PROJECT;
}

/**
 * @param {string} recorded
 * @param {string} selected
 */
export function infraEnvMismatchMessage(recorded, selected) {
  return `This checkout's .local/infra.env belongs to Compose project "${recorded}", but EI_COMPOSE_PROJECT selects "${selected}". Its credentials would not match. Unset EI_COMPOSE_PROJECT (the file selects "${recorded}"), or use a separate checkout for the other project.`;
}

/**
 * The project to manage: EI_COMPOSE_PROJECT when set, otherwise the one this checkout's
 * .local/infra.env was generated for, otherwise the default. An explicit value that
 * contradicts the file is refused.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env shell environment
 * @param {Record<string, string | undefined> | null} infraEnv parsed .local/infra.env, if any
 */
export function selectProject(env, infraEnv) {
  const recordedName = infraEnv ? infraEnvProject(infraEnv) : null;
  const recorded =
    recordedName === null || recordedName === DEFAULT_COMPOSE_PROJECT
      ? recordedName
      : composeProject({ EI_COMPOSE_PROJECT: recordedName });
  if (env.EI_COMPOSE_PROJECT === undefined || env.EI_COMPOSE_PROJECT === "")
    return recorded ?? DEFAULT_COMPOSE_PROJECT;
  const selected = composeProject(env);
  if (recorded && recorded !== selected)
    throw new Error(infraEnvMismatchMessage(recorded, selected));
  return selected;
}
