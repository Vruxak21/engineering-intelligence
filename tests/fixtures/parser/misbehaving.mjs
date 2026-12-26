// Stand-ins for a broken or taken-over parser process, chosen by the first byte it is sent.
import { createServer } from "node:net";
import { readFileSync, writeFileSync } from "node:fs";

/** @param {Buffer} body */
const frame = (body) => {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
};
/** @param {unknown} value */
const answer = (value) =>
  process.stdout.write(frame(Buffer.from(JSON.stringify(value))));

async function reach() {
  /** @param {() => unknown} action */
  const attempt = async (action) => {
    try {
      await action();
      return "allowed";
    } catch (caught) {
      const error = /** @type {NodeJS.ErrnoException} */ (caught);
      return error.code ?? error.name;
    }
  };
  return {
    environment: Object.keys(process.env).filter(
      (name) => name !== "__CF_USER_TEXT_ENCODING",
    ),
    read: await attempt(() => readFileSync("/etc/hosts")),
    readProject: await attempt(() =>
      readFileSync(new URL("../../../package.json", import.meta.url)),
    ),
    write: await attempt(() =>
      writeFileSync(new URL("./written", import.meta.url), "x"),
    ),
    spawn: await attempt(async () =>
      (await import("node:child_process")).execFileSync("/bin/echo"),
    ),
    worker: await attempt(
      async () =>
        new (await import("node:worker_threads")).Worker("1", { eval: true }),
    ),
    evaluate: await attempt(() => new Function("return 1")()),
    // Documented as NOT refused: Node 24 has no network permission.
    network: await attempt(
      () =>
        new Promise((done, fail) => {
          const server = createServer().once("error", fail);
          server.listen(0, "127.0.0.1", () => server.close(done));
        }),
    ),
    // Nor this one: signal 0 only asks whether a signal could be sent.
    signal: await attempt(() => process.kill(process.ppid, 0)),
  };
}

let buffered = Buffer.alloc(0);
process.stdin.on("data", async (chunk) => {
  buffered = Buffer.concat([buffered, chunk]);
  if (buffered.length < 8) return;
  const start = 8 + buffered.readUInt32BE(4);
  if (buffered.length <= start) return;
  const mode = String.fromCharCode(buffered[start]);
  buffered = Buffer.alloc(0);
  if (mode === "h") for (;;); // hang without yielding
  if (mode === "x") process.exit(1);
  if (mode === "g")
    return void process.stdout.write(frame(Buffer.from("not json")));
  if (mode === "f") {
    const huge = Buffer.alloc(4, 0xff);
    return void process.stdout.write(huge);
  }
  // Within the size limit, but far more memory once decoded.
  if (mode === "o" || mode === "b") {
    const unit = mode === "o" ? "{}," : "[";
    const size = 6 * 1024 * 1024 - 16;
    return void process.stdout.write(
      frame(Buffer.from(`[${unit.repeat(size / unit.length)}{}]`)),
    );
  }
  if (mode === "l")
    return answer({
      ok: true,
      file: {
        grammar: "go",
        hasErrors: false,
        symbols: [],
        symbolTotal: 0,
        moduleRefs: [],
        moduleRefTotal: 0,
        chunkEnds: [1],
      },
    });
  if (mode === "r") {
    // One finding per symbol: the only free text an accepted answer can carry.
    const symbols = Object.entries(await reach()).map(([name, value]) => ({
      kind: "function",
      name,
      qualifiedName: `${name}:${value}`,
      parent: null,
      signature: "",
      exported: null,
      uncertain: false,
      startByte: 0,
      endByte: 1,
    }));
    return answer({
      ok: true,
      file: {
        grammar: "go",
        hasErrors: false,
        symbols,
        symbolTotal: symbols.length,
        moduleRefs: [],
        moduleRefTotal: 0,
        chunkEnds: [2],
      },
    });
  }
  answer({ ok: false, reason: "timeout" });
});
process.stdin.once("end", () => process.exit(0));
answer({ ok: true, file: null });
