import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyInstance } from "fastify";

/**
 * Review UI-1: `Expect: 100-continue` for uploads. A client that sends this header (the web
 * application's upload proxy does) waits for permission before it sends the body. Node
 * grants it at once by default; here the upload route grants it only after every check that
 * needs no body (session, name, size, quota, upload slot) has passed. An early refusal then
 * reaches the client before it has sent anything, so no half-sent body can reset the
 * connection and lose the answer. Every other route keeps Node's behaviour.
 */
const UPLOAD_URL = /^\/projects\/[^/?]+\/uploads(?:\?|$)/;
const waiting = new WeakSet<IncomingMessage>();

export function registerUploadContinue(app: FastifyInstance) {
  app.server.on(
    "checkContinue",
    (request: IncomingMessage, response: ServerResponse) => {
      if (request.method === "POST" && UPLOAD_URL.test(request.url ?? ""))
        waiting.add(request);
      else response.writeContinue();
      app.routing(request, response);
    },
  );
}

/** True while the client still waits for permission: it has sent no body. */
export function awaitsContinue(request: IncomingMessage) {
  return waiting.has(request);
}

/** Lets a waiting client send its body. Does nothing for a client that did not ask. */
export function permitBody(request: IncomingMessage, response: ServerResponse) {
  if (waiting.delete(request)) response.writeContinue();
}
