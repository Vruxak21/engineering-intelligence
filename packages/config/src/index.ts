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
