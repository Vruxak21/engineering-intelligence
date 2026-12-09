import {
  constants,
  mkdir,
  lstat,
  open,
  readdir,
  rename,
  unlink,
  realpath,
  rm,
} from "node:fs/promises";
import {
  dirname,
  isAbsolute,
  join,
  normalize,
  resolve,
  sep,
  win32,
  parse,
} from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";

export type LocalStorage = {
  root: string;
  available: () => Promise<boolean>;
  create: (relativePath: string) => Promise<void>;
  read: (relativePath: string) => Promise<Buffer>;
  write: (relativePath: string, content: string | Buffer) => Promise<void>;
  list: (relativeDirectory: string) => Promise<string[]>;
  delete: (relativePath: string) => Promise<void>;
  temporaryDirectory: () => Promise<string>;
  cleanupTemporaryDirectory: (temporaryDirectory: string) => Promise<void>;
};

function normalizeObjectPath(relativePath: string) {
  if (!relativePath || relativePath.includes("\0"))
    throw new Error("Storage object path is invalid");
  if (
    isAbsolute(relativePath) ||
    win32.isAbsolute(relativePath) ||
    /^[A-Za-z]:/.test(relativePath) ||
    /^[/\\]{2}/.test(relativePath) ||
    /^\\\\[?.]/.test(relativePath)
  )
    throw new Error("Absolute storage paths are not allowed");
  if (/[<>:"|?*]/.test(relativePath))
    throw new Error("Storage object path contains unsupported characters");
  const slashNormalized = relativePath.replace(/\\/g, "/");
  if (slashNormalized.split("/").includes(".."))
    throw new Error("Storage path traversal is not allowed");
  const normalized = normalize(slashNormalized.split("/").join(sep));
  const parts = normalized === "." ? [] : normalized.split(sep);
  for (const part of parts) {
    const base = part.replace(/[ .]+$/, "");
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base))
      throw new Error("Storage object path is reserved");
  }
  return normalized;
}

export async function createLocalStorage(
  configuredRoot: string,
  maxFileBytes = 64 * 1024 * 1024,
): Promise<LocalStorage> {
  const root = resolve(configuredRoot);
  const rootPath = parse(root).root;
  if (
    root === rootPath ||
    root === resolve(homedir()) ||
    root === resolve(process.cwd())
  )
    throw new Error("Unsafe broad storage root is not allowed");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink())
    throw new Error("Storage root must not be a symbolic link");
  await mkdir(join(root, "tmp"), { recursive: true, mode: 0o700 });
  const realRoot = await realpath(root);
  const temporaryDirectories = new Set<string>();

  async function assertContainedAndNoSymlinks(relativePath: string) {
    const normalized = normalizeObjectPath(relativePath);
    const target = resolve(realRoot, normalized);
    if (target !== realRoot && !target.startsWith(`${realRoot}${sep}`))
      throw new Error("Storage path escapes the application storage root");

    let current = realRoot;
    const parts = normalized === "." ? [] : normalized.split(sep);
    for (const part of parts) {
      current = join(current, part);
      try {
        const stat = await lstat(current);
        if (stat.isSymbolicLink())
          throw new Error("Symbolic storage links are not allowed");
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        )
          continue;
        throw error;
      }
    }
    return target;
  }

  async function available() {
    try {
      await lstat(realRoot);
      await mkdir(join(realRoot, "tmp"), { recursive: true, mode: 0o700 });
      return true;
    } catch {
      return false;
    }
  }

  async function create(relativePath: string) {
    const target = await assertContainedAndNoSymlinks(relativePath);
    if (target === realRoot)
      throw new Error(
        "Storage object path must identify a file within the root",
      );
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await open(
      target,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    ).then((handle) => handle.close());
  }

  async function read(relativePath: string) {
    const target = await assertContainedAndNoSymlinks(relativePath);
    if (target === realRoot)
      throw new Error(
        "Storage object path must identify a file within the root",
      );
    const handle = await open(
      target,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error("Storage path is not a file");
      if (stat.size > maxFileBytes)
        throw new Error("Storage file exceeds the configured size limit");
      return handle.readFile();
    } finally {
      await handle.close();
    }
  }

  async function write(relativePath: string, content: string | Buffer) {
    const target = await assertContainedAndNoSymlinks(relativePath);
    if (target === realRoot)
      throw new Error(
        "Storage object path must identify a file within the root",
      );
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
    if (buffer.byteLength > maxFileBytes)
      throw new Error("Storage file exceeds the configured size limit");

    const temporary = join(dirname(target), `.${randomUUID()}.tmp`);
    const handle = await open(
      temporary,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    let closed = false;
    try {
      await handle.writeFile(buffer);
      await handle.sync();
      await handle.close();
      closed = true;
      await rename(temporary, target);
    } catch (error) {
      if (!closed) await handle.close().catch(() => undefined);
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }

  async function list(relativeDirectory: string) {
    const directory = await assertContainedAndNoSymlinks(relativeDirectory);
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort();
  }

  async function deleteObject(relativePath: string) {
    const target = await assertContainedAndNoSymlinks(relativePath);
    if (target === realRoot)
      throw new Error(
        "Storage object path must identify a file within the root",
      );
    const stat = await lstat(target);
    if (stat.isDirectory())
      throw new Error("Use a non-directory storage object");
    await unlink(target);
  }

  async function temporaryDirectory() {
    const directory = await assertContainedAndNoSymlinks("tmp");
    const temporary = join(directory, randomUUID());
    await mkdir(temporary, { recursive: false, mode: 0o700 });
    temporaryDirectories.add(temporary);
    return temporary;
  }

  async function cleanupTemporaryDirectory(temporaryDirectoryPath: string) {
    const resolvedTemporary = resolve(temporaryDirectoryPath);
    if (!temporaryDirectories.has(resolvedTemporary))
      throw new Error(
        "Temporary directory is not owned by this storage instance",
      );
    const tmpRoot = await assertContainedAndNoSymlinks("tmp");
    if (
      resolvedTemporary !== tmpRoot &&
      !resolvedTemporary.startsWith(`${tmpRoot}${sep}`)
    )
      throw new Error("Temporary directory escapes the storage temporary root");
    const stat = await lstat(resolvedTemporary);
    if (!stat.isDirectory())
      throw new Error("Temporary storage path is not a directory");
    await rm(resolvedTemporary, { recursive: true, force: true });
    temporaryDirectories.delete(resolvedTemporary);
  }

  return {
    root: realRoot,
    available,
    create,
    read,
    write,
    list,
    delete: deleteObject,
    temporaryDirectory,
    cleanupTemporaryDirectory,
  };
}
