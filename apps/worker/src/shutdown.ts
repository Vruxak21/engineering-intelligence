export type WorkerQueueLike = {
  close: () => Promise<void>;
};

export type WorkerDatabaseLike = {
  invalidateHeartbeat: (instanceId: string) => Promise<void>;
  close: () => Promise<void>;
};

export type WorkerShutdownDependencies = {
  initialize: Promise<unknown>;
  getQueue: () => WorkerQueueLike | undefined;
  getDatabase: () => WorkerDatabaseLike | undefined;
  instanceId: string;
  cleanupDeadlineMs?: number;
  onDraining?: () => void;
  beforeCleanup?: () => void;
  onExit?: (code: number) => void;
  setExitCode?: (code: number) => void;
  logError?: (message: string) => void;
  logInfo?: (message: string) => void;
  writeStderr?: (chunk: string) => void;
};

/**
 * Creates an idempotent, deadline-bounded worker shutdown handler.
 */
export function createWorkerShutdown(dependencies: WorkerShutdownDependencies) {
  let stopped = false;
  const cleanupDeadlineMs = dependencies.cleanupDeadlineMs ?? 4500;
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
  const writeStderr =
    dependencies.writeStderr ??
    ((chunk: string) => {
      process.stderr.write(chunk);
    });

  return {
    isStopped: () => stopped,
    async shutdown() {
      if (stopped) return;
      stopped = true;
      dependencies.onDraining?.();
      dependencies.beforeCleanup?.();

      let cleanupFailed = false;
      let cleanupTimedOut = false;
      let deadlineTimer: NodeJS.Timeout | undefined;
      const deadline = new Promise<never>((_, reject) => {
        deadlineTimer = setTimeout(
          () => reject(new Error("Worker cleanup deadline exceeded")),
          cleanupDeadlineMs,
        );
      });

      try {
        await Promise.race([
          (async () => {
            await dependencies.initialize.catch(() => undefined);
            const queue = dependencies.getQueue();
            const database = dependencies.getDatabase();

            try {
              if (queue) await queue.close();
            } catch {
              cleanupFailed = true;
              logError(
                JSON.stringify({
                  service: "worker",
                  event: "cleanup_failed",
                  component: "queue",
                }),
              );
            }

            try {
              if (database)
                await database.invalidateHeartbeat(dependencies.instanceId);
            } catch {
              cleanupFailed = true;
              logError(
                JSON.stringify({
                  service: "worker",
                  event: "cleanup_failed",
                  component: "heartbeat",
                }),
              );
            }

            try {
              if (database) await database.close();
            } catch {
              cleanupFailed = true;
              logError(
                JSON.stringify({
                  service: "worker",
                  event: "cleanup_failed",
                  component: "database",
                }),
              );
            }
          })(),
          deadline,
        ]);
      } catch {
        cleanupFailed = true;
        cleanupTimedOut = true;
        writeStderr(
          `${JSON.stringify({
            service: "worker",
            event: "cleanup_failed",
            component: "deadline",
          })}\n`,
        );
      } finally {
        if (deadlineTimer) clearTimeout(deadlineTimer);
      }

      if (cleanupTimedOut) {
        onExit(1);
        return;
      }
      if (cleanupFailed) {
        setExitCode(1);
        logError(
          JSON.stringify({
            service: "worker",
            event: "stopped",
            status: "failed",
          }),
        );
      } else {
        logInfo(
          JSON.stringify({
            service: "worker",
            event: "stopped",
            status: "ok",
          }),
        );
      }
    },
  };
}
