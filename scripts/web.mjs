import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const app = new URL("../apps/web/", import.meta.url);
const requireWeb = createRequire(new URL("package.json", app));
try {
  process.loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
    throw error;
}
process.env.NEXT_TELEMETRY_DISABLED = "1";
const command = process.argv[2] ?? "";
if (!["dev", "start", "build", "typegen"].includes(command))
  throw new Error("Unknown web command");
const args = [command];
if (command === "dev" || command === "start") {
  const port = process.env.WEB_PORT ?? "3000";
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    console.error("WEB_PORT must be a decimal integer between 1 and 65535");
    process.exit(1);
  }
  args.push("--hostname", "127.0.0.1", "--port", String(Number(port)));
}
process.chdir(fileURLToPath(app));
const cli = requireWeb.resolve("next/dist/bin/next");
process.argv = [process.execPath, cli, ...args];
await import(pathToFileURL(cli).href);
