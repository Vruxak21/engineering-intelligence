#!/usr/bin/env node
// Prints this instance's access key (ING-002 Q13) so the owner can unlock the web app.
// The key file is created by the API on its first start. This script only reads it, and
// refuses to read it unless it is a regular owner-only file in an owner-only directory.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function configuredPath() {
  let value = process.env.EI_ACCESS_KEY_FILE;
  if (!value) {
    try {
      for (const line of readFileSync(resolve(root, ".env"), "utf8").split(
        "\n",
      )) {
        const match = /^\s*EI_ACCESS_KEY_FILE\s*=\s*(.+?)\s*$/.exec(line);
        if (match) value = match[1].replace(/^["']|["']$/g, "");
      }
    } catch {
      // No .env: use the default.
    }
  }
  value ||= ".local/secrets/access.key";
  return isAbsolute(value) ? value : resolve(root, value);
}

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
  console.error(`auth:key: ${message}`);
  process.exit(1);
}

const path = configuredPath();
const uid = process.getuid?.();
/** @type {import("node:fs").Stats} */
let directory;
try {
  directory = lstatSync(dirname(path));
} catch {
  fail(
    "no access key yet. Start the API once (pnpm dev or pnpm dev:api) to create it.",
  );
}
if (
  !directory.isDirectory() ||
  (uid !== undefined && directory.uid !== uid) ||
  (directory.mode & 0o077) !== 0
)
  fail(
    `the key directory must be a directory owned by you with mode 0700: ${dirname(path)}`,
  );

/** @type {import("node:fs").Stats} */
let entry;
try {
  entry = lstatSync(path);
} catch {
  fail(
    "no access key yet. Start the API once (pnpm dev or pnpm dev:api) to create it.",
  );
}
if (!entry.isFile())
  fail(
    "the access key path is not a regular file (symbolic links are refused).",
  );
if (uid !== undefined && entry.uid !== uid)
  fail("the access key file is not owned by you.");
if ((entry.mode & 0o077) !== 0)
  fail("the access key file must have mode 0600 (chmod 600).");

const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
try {
  const opened = fstatSync(fd);
  if (opened.dev !== entry.dev || opened.ino !== entry.ino)
    fail("the access key file changed while it was read.");
  const content = readFileSync(fd, "utf8");
  const key = content.endsWith("\n") ? content.slice(0, -1) : content;
  if (!/^[0-9a-f]{64}$/.test(key)) fail("the access key file is malformed.");
  process.stdout.write(`${key}\n`);
} finally {
  closeSync(fd);
}
