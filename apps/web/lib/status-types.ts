import { z } from "zod";

export const apiHealthSchema = z.object({
  status: z.literal("ok"),
});

export const readyCheckStateSchema = z.enum(["ready", "unavailable"]);
export const capabilityAvailabilitySchema = z.enum([
  "available",
  "unavailable",
]);
export const modelAvailabilitySchema = z.enum([
  "available",
  "unavailable",
  "unknown",
]);

export const apiReadinessSchema = z.object({
  status: z.enum(["ready", "degraded"]),
  checks: z.object({
    database: readyCheckStateSchema,
    pgvector: readyCheckStateSchema,
    queue: readyCheckStateSchema,
    storage: readyCheckStateSchema,
    worker: readyCheckStateSchema,
    ollama: capabilityAvailabilitySchema,
    chatModel: modelAvailabilitySchema,
    embeddingModel: modelAvailabilitySchema,
  }),
});

export type ApiHealthResponse = z.infer<typeof apiHealthSchema>;
export type ApiReadinessResponse = z.infer<typeof apiReadinessSchema>;
export type ReadinessChecks = ApiReadinessResponse["checks"];

/**
 * Capabilities the Fastify readiness policy requires (apps/api/src/readiness.ts).
 * The background worker heartbeat and local AI are optional and never gate core readiness.
 */
export const REQUIRED_CHECKS = [
  "database",
  "pgvector",
  "queue",
  "storage",
] as const satisfies ReadonlyArray<keyof ReadinessChecks>;

export function isCoreReady(checks: ReadinessChecks): boolean {
  return REQUIRED_CHECKS.every((key) => checks[key] === "ready");
}

export function isAiReady(checks: ReadinessChecks): boolean {
  return (
    checks.ollama === "available" &&
    checks.chatModel === "available" &&
    checks.embeddingModel === "available"
  );
}

export const semanticStatusSchema = z.enum([
  "available",
  "unavailable",
  "degraded",
  "unknown",
  "checking",
  "not_configured",
  "stale",
]);

export type SemanticStatus = z.infer<typeof semanticStatusSchema>;

export const statusFailureReasonSchema = z.enum([
  "none",
  "unreachable",
  "timeout",
  "invalid_response",
  "inconsistent_response",
  "configuration_error",
  "http_error",
]);

export type StatusFailureReason = z.infer<typeof statusFailureReasonSchema>;

/** Accepts only the canonical UTC form produced by Date#toISOString(). */
export const statusTimestampSchema = z.iso
  .datetime({ precision: 3 })
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
    { message: "Timestamp must be a canonical ISO-8601 UTC instant" },
  );

/**
 * Normalized status contract shared by the server adapter and every client consumer.
 *
 * Invariant: `readiness` is non-null only when the API's liveness, HTTP status, declared
 * aggregate and individual checks agree. Otherwise current capability status is unverified.
 */
export const systemStatusSnapshotSchema = z
  .object({
    checkedAt: statusTimestampSchema,
    apiProcess: z.enum(["available", "unavailable"]),
    coreReady: z.boolean(),
    aiReady: z.boolean(),
    overallStatus: semanticStatusSchema,
    reason: statusFailureReasonSchema,
    message: z.string(),
    health: apiHealthSchema.nullable(),
    readiness: apiReadinessSchema.nullable(),
  })
  .refine(
    (snapshot) => {
      const { readiness } = snapshot;
      if (!readiness) {
        return (
          !snapshot.coreReady && !snapshot.aiReady && snapshot.reason !== "none"
        );
      }
      const coreReady = isCoreReady(readiness.checks);
      return (
        snapshot.reason === "none" &&
        snapshot.apiProcess === "available" &&
        snapshot.health !== null &&
        (readiness.status === "ready") === coreReady &&
        snapshot.coreReady === coreReady &&
        snapshot.aiReady === isAiReady(readiness.checks)
      );
    },
    { message: "Status snapshot fields are inconsistent" },
  );

export type SystemStatusSnapshot = z.infer<typeof systemStatusSnapshotSchema>;
