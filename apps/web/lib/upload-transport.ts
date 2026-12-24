import * as http from "node:http";
import * as https from "node:https";
import { Readable } from "node:stream";

/**
 * Sends an upload to the loopback API and returns its response as soon as it arrives, even
 * while the body is still being sent (review UI-1). `fetch` cannot do this: when the API
 * answers early (a full quota, another upload in progress) and then closes the connection,
 * the body write fails and `fetch` rejects, which hid the API's reason behind a 502.
 *
 * The API is asked first (`Expect: 100-continue`): it refuses before any of the body is sent,
 * or lets the upload start. Later refusals (not a ZIP, a deadline) arrive while the body is
 * being sent; the API keeps reading for a moment so that they are not lost to a reset.
 *
 * Redirects are never followed. The body is read with backpressure: one chunk at a time, and
 * only when the socket has taken the previous one. After an early answer the rest of the
 * body is read and discarded, because a browser that is still sending would otherwise see a
 * reset instead of the answer.
 */
export type UploadTransport = (
  url: string,
  init: {
    headers: Record<string, string>;
    body: ReadableStream<Uint8Array>;
    signal: AbortSignal;
  },
) => Promise<Response>;

export const sendUpload: UploadTransport = (url, { headers, body, signal }) =>
  new Promise<Response>((resolve, reject) => {
    signal.throwIfAborted();
    const reader = body.getReader();
    // Its own connection, never reused: it is destroyed with the answer. Keep-alive only
    // stops the API from closing it while the body is still on its way.
    const { Agent, request } = url.startsWith("https:") ? https : http;
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const upstream = request(url, {
      method: "POST",
      headers: { ...headers, expect: "100-continue" },
      agent,
    });
    /** False once an answer or a failure means that nothing more should be sent. */
    let sending = true;
    let wake: (() => void) | undefined;
    let permit: () => void;
    const permitted = new Promise<void>((done) => (permit = done));
    const stopSending = () => {
      sending = false;
      permit();
      wake?.();
    };
    upstream.on("continue", () => permit());

    const onAbort = () => {
      stopSending();
      upstream.destroy();
      void reader.cancel(signal.reason).catch(() => undefined);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });

    upstream.on("response", (incoming) => {
      stopSending();
      // The answer is complete or the connection is gone: nothing else needs this socket.
      incoming.once("close", () => {
        upstream.destroy();
        agent.destroy();
      });
      resolve(toResponse(incoming));
    });
    // After the answer, errors only say that the API closed the connection (no-op reject).
    upstream.on("error", (error) => {
      stopSending();
      reject(error);
    });
    upstream.on("drain", () => wake?.());

    upstream.flushHeaders();

    const forward = async () => {
      await permitted;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          if (sending) upstream.end();
          break;
        }
        if (sending && !upstream.write(value))
          await new Promise<void>((resume) => {
            wake = resume;
            if (!sending) resume();
          });
      }
    };
    forward().catch((error: unknown) => {
      // The browser's side failed: the API must not wait for the rest.
      if (sending) upstream.destroy();
      reject(error);
    });
  });

function toResponse(incoming: http.IncomingMessage): Response {
  const status = incoming.statusCode ?? 0;
  const headers = new Headers();
  for (const name of ["content-type", "content-length"] as const) {
    const value = incoming.headers[name];
    if (value) headers.set(name, value);
  }
  // Redirects and bodiless statuses are not answers of the upload route.
  if (
    status < 200 ||
    status > 599 ||
    status === 204 ||
    (status >= 300 && status < 400)
  ) {
    incoming.resume();
    return new Response(null, { status: 502 });
  }
  return new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, {
    status,
    headers,
  });
}
