import { analyze } from "./analyze.ts";
import { createFrameReader, encodeFrame } from "./frames.ts";
import { isGrammar } from "./grammars.ts";
import {
  MAX_PARSE_BYTES,
  MAX_REQUEST_HEADER_BYTES,
  MAX_RESULT_BYTES,
} from "./limits.ts";
import { createParserRuntime } from "./runtime.ts";

/**
 * Entry point of the parser process (plan 5.4). It is started by parser-supervisor.ts with an
 * empty environment and Node's permission mode, reads one file's bytes at a time from
 * standard input, and answers on standard output. It never receives a path, a credential or
 * a connection, and never writes source text anywhere but its bounded answer.
 *
 * It exits when standard input closes, so it cannot outlive the worker for longer than the
 * file it is working on, which has its own deadline.
 */

const wasmBytes = Number(process.argv[2]);

type Answer =
  | { ok: true; file: unknown }
  | { ok: false; reason: string; wasmBytes?: number };

function send(answer: Answer): Promise<void> {
  let body = Buffer.from(JSON.stringify(answer), "utf8");
  if (body.length > MAX_RESULT_BYTES)
    body = Buffer.from(
      JSON.stringify({ ok: false, reason: "result_too_large" }),
    );
  return new Promise((done) =>
    process.stdout.write(encodeFrame(body), () => done()),
  );
}

const runtime = await createParserRuntime(wasmBytes);
const frames = createFrameReader(
  MAX_PARSE_BYTES + MAX_REQUEST_HEADER_BYTES + 4,
);

async function handle(frame: Buffer) {
  const headerLength = frame.readUInt32BE(0);
  if (headerLength > MAX_REQUEST_HEADER_BYTES) process.exit(2);
  const header = JSON.parse(
    frame.toString("utf8", 4, 4 + headerLength),
  ) as Record<string, unknown>;
  const { grammar, timeoutMs } = header;
  if (!isGrammar(grammar) || typeof timeoutMs !== "number") process.exit(2);
  let answer: Answer;
  let usable = true;
  try {
    answer = analyze(
      runtime,
      grammar,
      frame.subarray(4 + headerLength),
      performance.now() + timeoutMs,
    );
  } catch {
    // WebAssembly aborts leave the module unusable: answer, then make room for a new process.
    // The error itself is dropped, because its message could quote the source.
    usable = false;
    answer = {
      ok: false,
      reason: "aborted",
      wasmBytes: runtime.memory.buffer.byteLength,
    };
  }
  await send(answer);
  if (!usable) process.exit(3);
}

let chain = send({ ok: true, file: null });
process.stdin.on("data", (chunk: Buffer) => {
  for (const frame of frames.push(chunk))
    chain = chain.then(() => handle(frame)).catch(() => process.exit(4));
});
process.stdin.once("end", () => process.exit(0));
process.stdout.once("error", () => process.exit(0));
