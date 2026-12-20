import { constants } from "node:fs";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

/**
 * Owner-only secret files (ING-002): the credential encryption key and the local access key.
 *
 * A secret file is accepted only when all of these hold, checked on every read:
 * - its directory is a real directory (not a symlink) owned by this user with no group or
 *   other permissions;
 * - the file itself is a regular file (not a symlink), owned by this user, mode 0600 or
 *   stricter, and opened with O_NOFOLLOW; the opened file must be the one that was checked;
 * - its content is exactly 64 lowercase hexadecimal characters (32 bytes), optionally
 *   followed by one newline.
 * Anything else is refused with a {@link SecretFileError}; the file is never repaired,
 * rewritten or replaced automatically.
 */

export type SecretFileProblem =
  | "missing"
  | "directory_insecure"
  | "not_regular_file"
  | "wrong_owner"
  | "permissions_too_open"
  | "invalid_content";

export class SecretFileError extends Error {
  readonly problem: SecretFileProblem;
  constructor(problem: SecretFileProblem) {
    super(`Secret file rejected: ${problem}`);
    this.name = "SecretFileError";
    this.problem = problem;
  }
}

const SECRET_PATTERN = /^[0-9a-f]{64}\n?$/;
const MAX_SECRET_FILE_BYTES = 128;

function currentUid() {
  return typeof process.getuid === "function" ? process.getuid() : undefined;
}

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

async function checkDirectory(directory: string) {
  let info;
  try {
    info = await lstat(directory);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new SecretFileError("missing");
    throw error;
  }
  const uid = currentUid();
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (uid !== undefined && info.uid !== uid) ||
    (info.mode & 0o077) !== 0
  )
    throw new SecretFileError("directory_insecure");
}

/** Reads and validates a secret file. Returns its 32 bytes. */
export async function readSecretFile(path: string): Promise<Buffer> {
  await checkDirectory(dirname(path));
  let before;
  try {
    before = await lstat(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new SecretFileError("missing");
    throw error;
  }
  if (before.isSymbolicLink() || !before.isFile())
    throw new SecretFileError("not_regular_file");
  const uid = currentUid();
  if (uid !== undefined && before.uid !== uid)
    throw new SecretFileError("wrong_owner");
  if ((before.mode & 0o077) !== 0)
    throw new SecretFileError("permissions_too_open");
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (errorCode(error) === "ELOOP")
      throw new SecretFileError("not_regular_file");
    throw error;
  }
  try {
    const opened = await handle.stat();
    // The file that was opened must be the file that was checked (no swap in between).
    if (
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      !opened.isFile() ||
      (opened.mode & 0o077) !== 0 ||
      (uid !== undefined && opened.uid !== uid)
    )
      throw new SecretFileError("not_regular_file");
    if (opened.size > MAX_SECRET_FILE_BYTES)
      throw new SecretFileError("invalid_content");
    const content = (await handle.readFile()).toString("latin1");
    if (!SECRET_PATTERN.test(content))
      throw new SecretFileError("invalid_content");
    return Buffer.from(content.slice(0, 64), "hex");
  } finally {
    await handle.close();
  }
}

/**
 * Creates a new secret file atomically (O_CREAT | O_EXCL | O_NOFOLLOW, mode 0600) and
 * returns its bytes. The parent directory is created with mode 0700 when absent and must
 * pass the same checks as for reading. Returns null when the file already exists (the
 * caller then reads it), so two processes never both create a key.
 */
export async function createSecretFile(path: string): Promise<Buffer | null> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await checkDirectory(directory);
  const secret = randomBytes(32);
  let handle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    if (errorCode(error) === "EEXIST") return null;
    throw error;
  }
  try {
    await handle.writeFile(`${secret.toString("hex")}\n`);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(path).catch(() => undefined);
    throw error;
  }
  await handle.close();
  return secret;
}

/** Reads a secret file, creating it first when it does not exist and `create` is set. */
export async function loadSecretFile(
  path: string,
  options: { create: boolean },
): Promise<Buffer> {
  try {
    return await readSecretFile(path);
  } catch (error) {
    if (
      !(error instanceof SecretFileError) ||
      error.problem !== "missing" ||
      !options.create
    )
      throw error;
  }
  const created = await createSecretFile(path);
  return created ?? readSecretFile(path);
}
