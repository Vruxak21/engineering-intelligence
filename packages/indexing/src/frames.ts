/**
 * Messages between the worker and the parser process: a 4-byte big-endian length, then that
 * many bytes. Both sides know the largest length they accept before they allocate or wait
 * for anything, so neither can be made to buffer without bound (refinement A1).
 */

const HEADER_BYTES = 4;

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameError";
  }
}

export function encodeFrame(...parts: readonly Buffer[]): Buffer {
  const header = Buffer.allocUnsafe(HEADER_BYTES);
  header.writeUInt32BE(parts.reduce((sum, part) => sum + part.length, 0));
  return Buffer.concat([header, ...parts]);
}

/** Splits a byte stream into frames; throws once a frame announces more than `maxBytes`. */
export function createFrameReader(maxBytes: number) {
  let header = Buffer.alloc(0);
  let body: Buffer | undefined;
  let filled = 0;
  return {
    push(input: Buffer): Buffer[] {
      const frames: Buffer[] = [];
      let chunk = input;
      while (chunk.length > 0 || (body && filled === body.length)) {
        if (!body) {
          const take = Math.min(HEADER_BYTES - header.length, chunk.length);
          header = Buffer.concat([header, chunk.subarray(0, take)]);
          chunk = chunk.subarray(take);
          if (header.length < HEADER_BYTES) break;
          const length = header.readUInt32BE();
          header = Buffer.alloc(0);
          if (length > maxBytes) throw new FrameError("The frame is too large");
          body = Buffer.allocUnsafe(length);
          filled = 0;
        }
        const copied = chunk.copy(body, filled, 0, body.length - filled);
        filled += copied;
        chunk = chunk.subarray(copied);
        if (filled < body.length) break;
        frames.push(body);
        body = undefined;
      }
      return frames;
    },
    /** Bytes of an unfinished frame are waiting. */
    get pending() {
      return body !== undefined || header.length > 0;
    },
  };
}
