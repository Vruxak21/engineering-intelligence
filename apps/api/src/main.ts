import { createApp } from "./app.ts";
import { apiPort } from "./env.ts";

const app = createApp();
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try {
    await app.close();
    console.info(JSON.stringify({ service: "api", event: "stopped" }));
  } catch {
    console.error("API shutdown failed");
    process.exitCode = 1;
  }
}
let port: number | undefined;
try {
  port = apiPort(process.env);
} catch {
  console.error(
    JSON.stringify({
      service: "api",
      event: "startup_failed",
      reason: "invalid_config",
    }),
  );
  console.error("API_PORT must be a decimal integer between 1 and 65535");
  process.exitCode = 1;
}
try {
  if (port !== undefined) {
    await app.listen({ host: "127.0.0.1", port });
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    console.info(JSON.stringify({ service: "api", event: "listening", port }));
  }
} catch {
  try {
    await app.close();
  } catch {
    // Preserve the startup failure status and emit no underlying details.
  }
  console.error(
    JSON.stringify({
      service: "api",
      event: "startup_failed",
      reason: "listen_failed",
    }),
  );
  console.error("API could not listen on the configured loopback port");
  process.exitCode = 1;
}
