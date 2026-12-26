import { randomUUID } from "node:crypto";
import type { GitRunner } from "@local/ingestion";

/**
 * Reads a range of lines of one stored file for the source view (IDX-001, plan 5.10). The
 * blob is streamed from the snapshot's own Git object store while a lease keeps the snapshot
 * from being pruned, and Git is stopped as soon as the range is complete. Nothing of the
 * content is logged or kept.
 */

export type SourceLines = {
  /** Number of the first line returned. */
  from: number;
  lines: string[];
  /** Number of lines in the file, when reading reached its end; else null. */
  lineCount: number | null;
  /** The last returned line was cut because it is too long to show. */
  cut: boolean;
  /** The file is not valid UTF-8: unknown bytes are shown as U+FFFD. */
  replaced: boolean;
};

export type SourceReader = {
  readLines(input: {
    snapshotId: string;
    storageId: string;
    objectSha: string;
    from: number;
    to: number;
    /** Aborted when nobody waits for the answer any more: the read ends at once. */
    signal?: AbortSignal;
  }): Promise<SourceLines | "gone">;
};

/** Bytes of JSON one answer may hold: escaping can take six bytes for one of the file. */
export const MAX_CONTENT_BYTES = 512 * 1024;
const LEASE_MS = 30_000;
/** Below the web proxy's 10 s. */
const READ_TIMEOUT_MS = 8_000;
const MAX_READS = 4;
/** Reads that may wait for one of these; more are refused, not collected. */
const MAX_WAITING = 32;
const NEWLINE = 0x0a;

class Finished extends Error {}

export class TooManyReadsError extends Error {}

export function createSourceReader(deps: {
  git: () => Promise<Pick<GitRunner, "streamBlobs">>;
  /** The snapshot's object store, or null when it is not there. */
  openSnapshot(storageId: string, snapshotId: string): Promise<string | null>;
  leases: {
    acquireSnapshotLease(
      snapshotId: string,
      holder: string,
      ttlMs: number,
      options: { superseded: boolean },
    ): Promise<string | null>;
    releaseSnapshotLease(leaseId: string): Promise<void>;
  };
}): SourceReader {
  let active = 0;
  const waiting = new Set<() => void>();
  /** A few reads at a time, so a page full of requests cannot start a Git process each. */
  async function limited<T>(
    work: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    if (active >= MAX_READS) {
      if (waiting.size >= MAX_WAITING) throw new TooManyReadsError();
      await new Promise<void>((resolve, reject) => {
        const resume = () => {
          waiting.delete(resume);
          signal?.removeEventListener("abort", leave);
          resolve();
        };
        const leave = () => {
          waiting.delete(resume);
          reject(signal!.reason);
        };
        waiting.add(resume);
        signal?.addEventListener("abort", leave, { once: true });
      });
    } else active += 1;
    try {
      return await work();
    } finally {
      // The place goes to the one that waited longest.
      const [next] = waiting;
      if (next) next();
      else active -= 1;
    }
  }

  return {
    readLines: (input) =>
      limited(async () => {
        input.signal?.throwIfAborted();
        const lease = await deps.leases.acquireSnapshotLease(
          input.snapshotId,
          `source:${randomUUID()}`,
          LEASE_MS,
          { superseded: true },
        );
        if (!lease) return "gone";
        try {
          const gitDir = await deps.openSnapshot(
            input.storageId,
            input.snapshotId,
          );
          if (!gitDir) throw new Error("The snapshot is not stored");
          const git = await deps.git();
          const collector = createLineCollector(input.from, input.to);
          const stop = new AbortController();
          try {
            await git.streamBlobs(
              gitDir,
              [input.objectSha],
              {
                blob() {},
                data(piece) {
                  if (collector.push(piece)) stop.abort(new Finished());
                },
                end: () => collector.end(),
              },
              {
                signal: input.signal
                  ? AbortSignal.any([stop.signal, input.signal])
                  : stop.signal,
                timeoutMs: READ_TIMEOUT_MS,
              },
            );
          } catch (error) {
            if (!stop.signal.aborted) throw error;
          }
          return collector.result();
        } finally {
          await deps.leases.releaseSnapshotLease(lease).catch(() => undefined);
        }
      }, input.signal),
  };
}

/** Collects lines `from` to `to` of a byte stream within the answer's budget. */
export function createLineCollector(
  from: number,
  to: number,
  budget = MAX_CONTENT_BYTES,
) {
  const lines: string[] = [];
  let line = 1;
  let left = budget;
  let cut = false;
  let replaced = false;
  let done = false;
  let ended = false;
  let endsWithNewline = true;
  /** Bytes of the current line, when it is in the range. */
  let parts: Buffer[] = [];
  let held = 0;

  const wanted = () => line >= from && line <= to;

  /** `unfinished`: the line goes on, but more of it than fits has been read. */
  function closeLine(unfinished = false) {
    const joined = Buffer.concat(parts);
    // The rest of a character may be in the part that was not read.
    const bytes = unfinished ? wholeCharacters(joined) : joined;
    parts = [];
    held = 0;
    let text = bytes.toString("utf8");
    let size = jsonBytes(text);
    if (size > left) {
      if (lines.length > 0) {
        // It starts the next page instead.
        done = true;
        return;
      }
      text = fit(text, left);
      size = left;
      cut = true;
    }
    // Judged by what is returned, not by what was read.
    if (!replaced && text.includes("\ufffd")) {
      const shown = Buffer.from(text);
      replaced = !shown.equals(bytes.subarray(0, shown.length));
    }
    left -= size;
    lines.push(text);
    if (cut) done = true;
  }

  return {
    /** Takes the next bytes; true once nothing more is needed. */
    push(piece: Buffer): boolean {
      let rest = piece;
      while (rest.length > 0 && !done) {
        const at = rest.indexOf(NEWLINE);
        const part = at === -1 ? rest : rest.subarray(0, at);
        if (wanted() && held <= budget) {
          // Never more than the budget and one piece of a line of any length.
          parts.push(Buffer.from(part));
          held += part.length;
        }
        endsWithNewline = at !== -1;
        if (at === -1) {
          if (held > budget) closeLine(true);
          break;
        }
        if (wanted()) closeLine();
        rest = rest.subarray(at + 1);
        if (done) break;
        line += 1;
        if (line > to) done = true;
      }
      return done;
    },
    end() {
      if (done) return;
      if (!endsWithNewline && wanted()) closeLine();
      ended = !done;
    },
    result(): SourceLines {
      return {
        from,
        lines,
        lineCount: ended ? line - (endsWithNewline ? 1 : 0) : null,
        cut,
        replaced,
      };
    },
  };
}

/** Bytes without an unfinished UTF-8 character at the end. */
function wholeCharacters(bytes: Buffer): Buffer {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back]!;
    if ((byte & 0xc0) === 0x80) continue;
    const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return length > back ? bytes.subarray(0, bytes.length - back) : bytes;
  }
  return bytes;
}

const jsonBytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) + 1;

/** The longest start of a text whose JSON fits, without half a surrogate pair. */
function fit(text: string, budget: number): string {
  let low = 0;
  let high = Math.min(text.length, budget);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (jsonBytes(text.slice(0, middle)) <= budget) low = middle;
    else high = middle - 1;
  }
  const last = text.charCodeAt(low - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? low - 1 : low);
}
