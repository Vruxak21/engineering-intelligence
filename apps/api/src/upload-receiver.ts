import type { Hash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { IncomingMessage } from "node:http";

/**
 * ING-003 upload body receiver (remediation T3-03, T3-04, T3-06).
 *
 * The body is read with explicit flow control: the stream is paused while each chunk is
 * hashed and written, so at most one chunk (plus the socket's own buffer) is in memory at a
 * time. Reading stops at the first refusal (size cap, wrong signature, disk error), on an
 * idle gap longer than `idleMs`, or when the whole transfer exceeds `totalMs`. The stream
 * itself is never destroyed here: the caller first answers the client and then decides
 * whether to drain or close the connection (see {@link drainThenClose}).
 */

export type UploadFailure = {
  status: number;
  code: string;
  message: string;
  /** The client stopped sending or was cut off: no response can be delivered. */
  connectionLost?: boolean;
};

export type ReceiveResult = {
  received: number;
  failure?: UploadFailure;
};

export type ReceiveOptions = {
  body: IncomingMessage;
  file: Pick<FileHandle, "write">;
  hash: Hash;
  /** Bytes the upload may not exceed (the smallest of size limit, quota and disk). */
  cap: number;
  /** The failure to report when `cap` is exceeded. */
  overCap: () => UploadFailure;
  /** Leading bytes that must match one of these signatures. */
  signatures: readonly Buffer[];
  badSignature: UploadFailure;
  idleMs: number;
  totalMs: number;
  /** Called after each chunk is written (progress heartbeat). */
  onProgress?: (received: number) => void;
  /**
   * Called every `gcEveryBytes` bytes, when set: lets the caller release the garbage of the
   * chunks already written (see upload-memory.ts).
   */
  onBytes?: (received: number) => void;
  gcEveryBytes?: number;
};

export const UPLOAD_TIMEOUT_CODE = "upload_timeout";

export function receiveUpload(options: ReceiveOptions): Promise<ReceiveResult> {
  const { body } = options;
  return new Promise<ReceiveResult>((resolve) => {
    let received = 0;
    let head = Buffer.alloc(0);
    let writing = false;
    let ended = false;
    let settled = false;
    let lastGc = 0;
    let idleTimer: NodeJS.Timeout | undefined;
    const totalTimer = setTimeout(
      () =>
        finish({
          status: 408,
          code: UPLOAD_TIMEOUT_CODE,
          message: "The upload took too long and was stopped.",
        }),
      options.totalMs,
    );

    const armIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () =>
          finish({
            status: 408,
            code: UPLOAD_TIMEOUT_CODE,
            message: "The upload stalled and was stopped.",
            connectionLost: true,
          }),
        options.idleMs,
      );
    };

    function finish(failure?: UploadFailure) {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      if (idleTimer) clearTimeout(idleTimer);
      body.off("data", onData);
      body.off("end", onEnd);
      body.off("error", onError);
      body.off("aborted", onAborted);
      body.off("close", onClose);
      // Stop pulling from the socket; the caller drains or closes it.
      body.pause();
      resolve(failure ? { received, failure } : { received });
    }

    function onData(chunk: Buffer) {
      if (settled) return;
      armIdle();
      received += chunk.length;
      if (received > options.cap) return finish(options.overCap());
      if (head.length < 4) {
        head = Buffer.concat([head, chunk.subarray(0, 4 - head.length)]);
        if (
          head.length >= 4 &&
          !options.signatures.some((signature) => signature.equals(head))
        )
          return finish(options.badSignature);
      }
      options.hash.update(chunk);
      writing = true;
      body.pause();
      options.file.write(chunk).then(
        () => {
          writing = false;
          if (settled) return;
          options.onProgress?.(received);
          if (
            options.onBytes &&
            options.gcEveryBytes &&
            received - lastGc >= options.gcEveryBytes
          ) {
            lastGc = received;
            options.onBytes(received);
          }
          if (ended) finish();
          else body.resume();
        },
        () =>
          finish({
            status: 507,
            code: "disk_space",
            message: "The upload could not be written to disk.",
          }),
      );
    }
    function onEnd() {
      ended = true;
      if (!writing) finish();
    }
    function onError() {
      finish({
        status: 400,
        code: "upload_interrupted",
        message: "The upload was interrupted.",
        connectionLost: true,
      });
    }
    function onAborted() {
      onError();
    }
    function onClose() {
      if (!ended) onError();
    }

    // The client left while the caller was preparing: its events are already over, and only
    // the idle timer would free the upload slot.
    if (body.destroyed) return onError();
    body.on("data", onData);
    body.on("end", onEnd);
    body.on("error", onError);
    body.on("aborted", onAborted);
    body.on("close", onClose);
    armIdle();
    body.resume();
  });
}

/**
 * After a refusal has been answered: reads and discards up to `maxBytes` more of the body
 * for at most `maxMs`, so that a client still sending can read the response instead of a
 * reset, then closes the connection. A client that stops sending is cut off at the limit.
 */
export function drainThenClose(
  body: IncomingMessage,
  options: { maxBytes: number; maxMs: number },
) {
  const socket = body.socket;
  if (body.readableEnded || body.complete) {
    return;
  }
  let drained = 0;
  const close = () => {
    clearTimeout(timer);
    body.off("data", onData);
    socket?.destroy();
  };
  const onData = (chunk: Buffer) => {
    drained += chunk.length;
    if (drained > options.maxBytes) close();
  };
  const timer = setTimeout(close, options.maxMs);
  timer.unref();
  body.on("data", onData);
  body.once("end", () => {
    clearTimeout(timer);
    body.off("data", onData);
  });
  body.resume();
}
