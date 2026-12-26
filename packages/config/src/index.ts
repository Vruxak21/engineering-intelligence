import { z } from "zod";

const decimalPort = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(65535));

const positiveInteger = z.coerce.number().int().min(1);
const identifier = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/)
  .describe("PostgreSQL identifier");

function validPostgresUrl(value: string | undefined) {
  if (value === undefined) return true;
  if (!value.trim()) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "postgresql:" && url.protocol !== "postgres:")
      return false;
    if (!url.hostname) return false;
    if (!url.pathname || !url.pathname.replace(/^\/+/, "")) return false;
    return true;
  } catch {
    return false;
  }
}

function postgresUrlField(
  variable:
    | "DATABASE_URL"
    | "MIGRATION_DATABASE_URL"
    | "QUEUE_DATABASE_URL"
    | "SHADOW_DATABASE_URL",
) {
  return z
    .string()
    .optional()
    .refine((value) => validPostgresUrl(value), {
      message: `${variable} must be a valid PostgreSQL URL`,
    });
}

function postgresTarget(value: string) {
  try {
    const url = new URL(value);
    const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    return {
      hostname: url.hostname,
      port: url.port || "5432",
      database,
    };
  } catch {
    return null;
  }
}

export const infrastructureEnvSchema = z
  .object({
    POSTGRES_PORT: z.preprocess(
      (value) => (typeof value === "number" ? String(value) : value),
      decimalPort.optional(),
    ),
    POSTGRES_DB: identifier.default("engineering_intelligence"),
    POSTGRES_USER: identifier.optional(),
    POSTGRES_PASSWORD: z.string().optional(),
    POSTGRES_APP_USER: identifier.optional(),
    POSTGRES_APP_PASSWORD: z.string().optional(),
    POSTGRES_MIGRATION_USER: identifier.optional(),
    POSTGRES_MIGRATION_PASSWORD: z.string().optional(),
    POSTGRES_QUEUE_USER: identifier.optional(),
    POSTGRES_QUEUE_PASSWORD: z.string().optional(),
    POSTGRES_SHADOW_DB: identifier.optional(),
    DATABASE_URL: postgresUrlField("DATABASE_URL"),
    MIGRATION_DATABASE_URL: postgresUrlField("MIGRATION_DATABASE_URL"),
    QUEUE_DATABASE_URL: postgresUrlField("QUEUE_DATABASE_URL"),
    SHADOW_DATABASE_URL: postgresUrlField("SHADOW_DATABASE_URL"),
    OLLAMA_BASE_URL: z.string().default("http://127.0.0.1:11434"),
    OLLAMA_CHAT_MODEL: z.string().default("qwen2.5-coder:7b"),
    OLLAMA_EMBED_MODEL: z.string().default("nomic-embed-text:latest"),
    EI_DATA_DIR: z.string().default(".local/data"),
    WORKER_CONCURRENT_JOBS: positiveInteger.default(2),
    JOB_TIMEOUT_MS: positiveInteger.default(30000),
    HEARTBEAT_INTERVAL_MS: positiveInteger.default(5000),
    HEARTBEAT_LEASE_MS: positiveInteger.default(15000),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  })
  .superRefine((value, ctx) => {
    if (value.MIGRATION_DATABASE_URL && value.SHADOW_DATABASE_URL) {
      const migration = postgresTarget(value.MIGRATION_DATABASE_URL);
      const shadow = postgresTarget(value.SHADOW_DATABASE_URL);
      if (
        migration &&
        shadow &&
        migration.hostname === shadow.hostname &&
        migration.port === shadow.port &&
        migration.database === shadow.database
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["SHADOW_DATABASE_URL"],
          message:
            "SHADOW_DATABASE_URL must identify a different database from MIGRATION_DATABASE_URL",
        });
      }
    }
  });

export type InfrastructureEnv = z.infer<typeof infrastructureEnvSchema>;

export function infrastructureEnv(env: NodeJS.ProcessEnv): InfrastructureEnv {
  return infrastructureEnvSchema.parse({
    ...env,
    POSTGRES_PORT:
      env.POSTGRES_PORT === undefined ? undefined : String(env.POSTGRES_PORT),
  });
}

export function requireDatabaseUrl(
  env: InfrastructureEnv,
  variable: "DATABASE_URL" | "MIGRATION_DATABASE_URL" | "QUEUE_DATABASE_URL",
): string {
  const value = env[variable];
  if (!value)
    throw new Error(
      `${variable} is required for infrastructure database operations`,
    );
  return value;
}

const booleanFlag = z
  .enum(["true", "false", "1", "0"])
  .transform((value) => value === "true" || value === "1");

function validProxyUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (!url.hostname) return false;
    if ((url.pathname && url.pathname !== "/") || url.search || url.hash)
      return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Repository import settings (ING-001). Defaults are conservative for a single laptop.
 * Ambient proxy variables (HTTP_PROXY, HTTPS_PROXY, ALL_PROXY) are deliberately ignored:
 * a proxy is used only when IMPORT_HTTPS_PROXY is set explicitly.
 */
export const importEnvSchema = z.object({
  IMPORT_CLONE_TIMEOUT_MS: positiveInteger.max(3_600_000).default(600_000),
  IMPORT_MAX_CLONE_BYTES: positiveInteger.default(2 * 1024 ** 3),
  IMPORT_MIN_FREE_BYTES: z.coerce
    .number()
    .int()
    .min(0)
    .default(5 * 1024 ** 3),
  // Discovery memory grows with entries and path bytes (review A-4): about 1 KiB per entry
  // plus the paths themselves, so both are bounded.
  IMPORT_MAX_TREE_ENTRIES: positiveInteger.max(1_000_000).default(200_000),
  IMPORT_MAX_TREE_PATH_BYTES: positiveInteger
    .max(512 * 1024 ** 2)
    .default(64 * 1024 ** 2),
  IMPORT_MAX_FILE_BYTES: positiveInteger.max(64 * 1024 ** 2).default(1024 ** 2),
  IMPORT_CONCURRENCY: positiveInteger.max(4).default(1),
  IMPORT_MAX_ATTEMPTS: positiveInteger.max(10).default(3),
  IMPORT_STALE_MS: positiveInteger.min(10_000).default(60_000),
  IMPORT_PRUNE_GRACE_MS: z.coerce
    .number()
    .int()
    .min(0)
    .default(15 * 60_000),
  IMPORT_MAINTENANCE_INTERVAL_MS: positiveInteger.min(5_000).default(60_000),
  GIT_BINARY: z
    .string()
    .optional()
    .refine((value) => value === undefined || value.startsWith("/"), {
      message: "GIT_BINARY must be an absolute path",
    }),
  IMPORT_HTTPS_PROXY: z
    .string()
    .optional()
    .refine((value) => value === undefined || validProxyUrl(value), {
      message:
        "IMPORT_HTTPS_PROXY must be an http(s) URL without a path, query or fragment",
    }),
  IMPORT_GITHUB_METADATA: booleanFlag.default(true),
  // ING-003 (owner decision Q7): archive and local-folder limits.
  IMPORT_MAX_UPLOAD_BYTES: positiveInteger
    .max(8 * 1024 ** 3)
    .default(1024 ** 3),
  IMPORT_MAX_EXPANDED_BYTES: positiveInteger
    .max(32 * 1024 ** 3)
    .default(4 * 1024 ** 3),
  IMPORT_MAX_STORAGE_BYTES: positiveInteger.default(50 * 1024 ** 3),
  IMPORT_MAX_ARCHIVE_RATIO: positiveInteger.min(10).max(10_000).default(200),
  IMPORT_UPLOAD_TTL_MS: positiveInteger
    .min(60_000)
    .max(7 * 24 * 3_600_000)
    .default(24 * 3_600_000),
  IMPORT_INSPECT_TIMEOUT_MS: positiveInteger
    .min(10_000)
    .max(3_600_000)
    .default(120_000),
  /** ING-003 (T3-03): an upload that sends nothing for this long is stopped. */
  IMPORT_UPLOAD_IDLE_TIMEOUT_MS: positiveInteger
    .min(5_000)
    .max(600_000)
    .default(60_000),
  /** ING-003 (T3-03): the longest one upload may take, however steadily it sends. */
  IMPORT_UPLOAD_TOTAL_TIMEOUT_MS: positiveInteger
    .min(60_000)
    .max(6 * 3_600_000)
    .default(30 * 60_000),
  /**
   * ING-003 (Q3): absolute folders under which local projects may be selected, separated
   * by ":" or new lines. Empty (the default) disables local import entirely.
   */
  IMPORT_LOCAL_ROOTS: z
    .string()
    .default("")
    .refine(
      (value) =>
        value
          .split(/[:\n]/u)
          .map((item) => item.trim())
          .filter(Boolean)
          .every((item) => item.startsWith("/") && !item.includes("\0")),
      { message: "IMPORT_LOCAL_ROOTS entries must be absolute paths" },
    ),
});

export type ImportEnv = z.infer<typeof importEnvSchema>;

const MIB = 1024 ** 2;

/** IDX-001 (plan 5.4): limits of the code index. */
export const indexEnvSchema = z
  .object({
    /** Larger files get line chunks and no symbols. */
    INDEX_MAX_FILE_BYTES: positiveInteger
      .min(1024)
      .max(16 * MIB)
      .default(MIB),
    /** Time one file may take in the parser. */
    INDEX_PARSE_TIMEOUT_MS: positiveInteger
      .min(100)
      .max(120_000)
      .default(5_000),
    /** WebAssembly memory of the parser. */
    INDEX_MAX_PARSER_BYTES: positiveInteger
      .min(64 * MIB)
      .max(2048 * MIB)
      .default(256 * MIB),
    /** Resident memory at which the parser process is killed. */
    INDEX_MAX_PROCESS_BYTES: positiveInteger
      .min(256 * MIB)
      .max(8192 * MIB)
      .default(768 * MIB),
    INDEX_MAX_SYMBOLS: positiveInteger.max(10_000_000).default(1_000_000),
    INDEX_MAX_ATTEMPTS: positiveInteger.max(10).default(3),
  })
  .refine(
    (env) =>
      env.INDEX_MAX_PROCESS_BYTES >= env.INDEX_MAX_PARSER_BYTES + 256 * MIB,
    {
      message:
        "INDEX_MAX_PROCESS_BYTES must be at least 256 MiB more than INDEX_MAX_PARSER_BYTES",
    },
  );

export type IndexEnv = z.infer<typeof indexEnvSchema>;

export function indexEnv(env: NodeJS.ProcessEnv): IndexEnv {
  const values: Record<string, string> = {};
  for (const key of Object.keys(indexEnvSchema.shape)) {
    const value = env[key];
    if (value !== undefined && value !== "") values[key] = value;
  }
  return indexEnvSchema.parse(values);
}

export function importEnv(env: NodeJS.ProcessEnv): ImportEnv {
  const cleaned: Record<string, string> = {};
  for (const key of Object.keys(importEnvSchema.shape)) {
    const value = env[key];
    if (value !== undefined && value !== "") cleaned[key] = value;
  }
  return importEnvSchema.parse(cleaned);
}

const LOOPBACK_HTTP_ORIGIN = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

/**
 * ING-002 credential and local-access settings.
 *
 * - EI_CREDENTIAL_KEY_FILE: owner-only key that encrypts GitHub tokens (Q12).
 * - EI_ACCESS_KEY_FILE: owner-only key that unlocks the web app (Q13).
 * - EI_TEST_MODE with EI_TEST_GITHUB_API_ORIGIN / EI_TEST_GIT_REMOTE_ORIGIN: TEST ONLY
 *   (Q11). They point GitHub REST calls and Git remotes at loopback fake servers, accept
 *   only http://127.0.0.1:<port>, and are ignored unless EI_TEST_MODE is exactly "1".
 */
export const securityEnvSchema = z
  .object({
    EI_CREDENTIAL_KEY_FILE: z
      .string()
      .min(1)
      .default(".local/secrets/credentials.key"),
    EI_ACCESS_KEY_FILE: z.string().min(1).default(".local/secrets/access.key"),
    EI_TEST_MODE: z.enum(["0", "1"]).default("0"),
    EI_TEST_GITHUB_API_ORIGIN: z
      .string()
      .regex(LOOPBACK_HTTP_ORIGIN, "must be http://127.0.0.1:<port>")
      .optional(),
    EI_TEST_GIT_REMOTE_ORIGIN: z
      .string()
      .regex(LOOPBACK_HTTP_ORIGIN, "must be http://127.0.0.1:<port>")
      .optional(),
  })
  .transform((value) => ({
    credentialKeyFile: value.EI_CREDENTIAL_KEY_FILE,
    accessKeyFile: value.EI_ACCESS_KEY_FILE,
    testGitHubApiOrigin:
      value.EI_TEST_MODE === "1" ? value.EI_TEST_GITHUB_API_ORIGIN : undefined,
    testGitRemoteOrigin:
      value.EI_TEST_MODE === "1" ? value.EI_TEST_GIT_REMOTE_ORIGIN : undefined,
  }));

export type SecurityEnv = z.infer<typeof securityEnvSchema>;

/**
 * Review R-06: the test seams send real tokens to plain-HTTP loopback servers, so normal
 * operation must never honour them, even if `EI_TEST_MODE=1` was left in `.env`. This is
 * an allowlist: test mode is honoured only when `NODE_ENV=test` (set by the test runners,
 * never by `pnpm dev`, `dev:up` or `start:*`) and never by the built entry points
 * (`dist/`). Everything else refuses to start. Returns the reason to refuse, or null.
 */
export function testModeRefusal(
  env: NodeJS.ProcessEnv,
  entryUrl: string,
): string | null {
  if (env.EI_TEST_MODE !== "1") return null;
  if (/[\\/]dist[\\/]/.test(entryUrl))
    return "EI_TEST_MODE=1 is for tests only and is refused by the built application. Remove it from the environment and .env.";
  if (env.NODE_ENV !== "test")
    return "EI_TEST_MODE=1 is for tests only and is honoured only when NODE_ENV=test. Remove it from the environment and .env.";
  return null;
}

export function securityEnv(env: NodeJS.ProcessEnv): SecurityEnv {
  const cleaned: Record<string, string> = {};
  for (const key of [
    "EI_CREDENTIAL_KEY_FILE",
    "EI_ACCESS_KEY_FILE",
    "EI_TEST_MODE",
    "EI_TEST_GITHUB_API_ORIGIN",
    "EI_TEST_GIT_REMOTE_ORIGIN",
  ]) {
    const value = env[key];
    if (value !== undefined && value !== "") cleaned[key] = value;
  }
  return securityEnvSchema.parse(cleaned);
}
