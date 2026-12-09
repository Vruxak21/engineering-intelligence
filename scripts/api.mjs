import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const app = new URL("../apps/api/", import.meta.url);
const envFile = new URL("../.env", import.meta.url);

try {
  process.loadEnvFile(fileURLToPath(envFile));
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
    throw error;
}

try {
  process.loadEnvFile(
    fileURLToPath(new URL("../.local/infra.env", import.meta.url)),
  );
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
    throw error;
}

const port = process.env.API_PORT ?? "3001";
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  console.error("API_PORT must be a decimal integer between 1 and 65535");
  process.exit(1);
}

let shuttingDown = false;
let startupFailed = false;
const watcher = spawn(process.execPath, ["--watch", "src/main.ts"], {
  cwd: fileURLToPath(app),
  env: process.env,
  stdio: ["inherit", "pipe", "pipe"],
});

/**
 * @param {import("node:stream").Readable} stream
 * @param {NodeJS.WriteStream} target
 */
function forward(stream, target) {
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) {
      target.write(`${line}\n`);
      if (line.includes('"event":"startup_failed"')) {
        startupFailed = true;
        terminateWatcher(1);
      }
    }
  });
  stream.on("end", () => {
    if (pending) target.write(pending);
  });
}

forward(watcher.stdout, process.stdout);
forward(watcher.stderr, process.stderr);

/** @type {NodeJS.Timeout | undefined} */
let terminationTimer;
/** @param {number} exitCode */
function terminateWatcher(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  terminationTimer = setTimeout(() => {
    if (watcher.exitCode === null && watcher.signalCode === null)
      watcher.kill("SIGKILL");
  }, 5000);
  watcher.kill("SIGTERM");
  process.exitCode = exitCode;
}

/** @param {NodeJS.Signals} signal */
function handleSignal(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  terminationTimer = setTimeout(() => {
    if (watcher.exitCode === null && watcher.signalCode === null)
      watcher.kill("SIGKILL");
  }, 5000);
  watcher.kill(signal);
  process.exitCode = 0;
}

process.on("SIGINT", () => handleSignal("SIGINT"));
process.on("SIGTERM", () => handleSignal("SIGTERM"));

watcher.on("exit", (code, signal) => {
  if (terminationTimer) clearTimeout(terminationTimer);
  if (startupFailed) {
    process.exitCode = 1;
  } else if (shuttingDown) {
    process.exitCode = 0;
  } else if (code !== null) {
    process.exitCode = code;
  } else if (signal) {
    process.exitCode = 128;
  }
});
