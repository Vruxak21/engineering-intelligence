export type ApiShutdownDependencies = {
  closeServer: () => Promise<void>;
  closeQueueReadiness?: () => Promise<void>;
  closeDatabase?: () => Promise<void>;
  cleanupDeadlineMs?: number;
  onExit?: (code: number) => void;
  setExitCode?: (code: number) => void;
  logError?: (message: string) => void;
  logInfo?: (message: string) => void;
};

/**
 * Creates an idempotent, deadline-bounded API shutdown handler that closes Fastify before backing pools.
 */
export function createApiShutdown(dependencies: ApiShutdownDependencies) {
  let closing = false;
  const cleanupDeadlineMs = dependencies.cleanupDeadlineMs ?? 5000;
  const onExit = dependencies.onExit ?? ((code: number) => process.exit(code));
  const setExitCode =
    dependencies.setExitCode ??
    ((code: number) => {
      process.exitCode = code;
    });
  const logError =
    dependencies.logError ?? ((message: string) => console.error(message));
  const logInfo =
    dependencies.logInfo ?? ((message: string) => console.info(message));

  return async function shutdown() {
    if (closing) return;
    closing = true;
    let cleanupFailed = false;
    let cleanupTimedOut = false;
    let deadlineTimer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      deadlineTimer = setTimeout(() => {
        cleanupTimedOut = true;
        reject(new Error("API cleanup deadline exceeded"));
      }, cleanupDeadlineMs);
    });
    try {
      await Promise.race([
        (async () => {
          const serverResult = await Promise.allSettled([
            dependencies.closeServer(),
          ]);
          if (serverResult.some((result) => result.status === "rejected"))
            cleanupFailed = true;
          const results = await Promise.allSettled([
            dependencies.closeQueueReadiness
              ? dependencies.closeQueueReadiness()
              : Promise.resolve(),
            dependencies.closeDatabase
              ? dependencies.closeDatabase()
              : Promise.resolve(),
          ]);
          if (results.some((result) => result.status === "rejected"))
            cleanupFailed = true;
          if (cleanupFailed) throw new Error("API resource cleanup failed");
        })(),
        deadline,
      ]);
    } catch {
      cleanupFailed = true;
      logError("API shutdown failed");
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }

    if (cleanupTimedOut) {
      logError(
        JSON.stringify({
          service: "api",
          event: "stopped",
          status: "failed",
        }),
      );
      onExit(1);
      return;
    }

    if (cleanupFailed) {
      setExitCode(1);
      logError(
        JSON.stringify({
          service: "api",
          event: "stopped",
          status: "failed",
        }),
      );
    } else {
      logInfo(
        JSON.stringify({
          service: "api",
          event: "stopped",
          status: "ok",
        }),
      );
    }
  };
}
