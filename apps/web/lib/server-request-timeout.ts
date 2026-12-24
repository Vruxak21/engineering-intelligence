import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { Server } from "node:http";
import { uploadDeadlines } from "./upload-deadline";

/**
 * Review API-2: Next.js starts its HTTP server with Node's default `requestTimeout` (five
 * minutes for a whole request) and has no setting for it, so a longer upload was cut off
 * whatever the configured limit. Node publishes every incoming request, with its server, on
 * this documented diagnostics channel; the first one raises that server's limit. Node reads
 * the property at each check, so the change also covers that first request. Slow request
 * headers are still limited by `headersTimeout` (one minute), which is not changed.
 */
const CHANNEL = "http.server.request.start";

export function alignRequestTimeout(
  env: Record<string, string | undefined> = process.env,
): () => void {
  const { serverMs } = uploadDeadlines(env);
  const seen = new WeakSet<Server>();
  const onRequest = (message: unknown) => {
    const { server } = message as { server?: Server };
    if (!server || seen.has(server)) return;
    seen.add(server);
    // 0 means no limit; a longer limit is kept.
    if (server.requestTimeout > 0 && server.requestTimeout < serverMs)
      server.requestTimeout = serverMs;
  };
  subscribe(CHANNEL, onRequest);
  return () => void unsubscribe(CHANNEL, onRequest);
}
