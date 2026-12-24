import { randomBytes } from "node:crypto";
import { link, lstat, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  REPOSITORIES_DIRECTORY,
  type RepositoryDirectoryStorage,
} from "./import-job.ts";

/**
 * Database-bound ownership of `EI_DATA_DIR/repositories` (ING-001 F-03, review A-1).
 *
 * Pointed at a different, empty, copied or restored database with the same data
 * directory, destructive storage work (pruning, deletion, clean-up) could destroy clones
 * another database still uses. It therefore requires an ownership marker whose identity
 * equals the database's:
 *
 * - `installationId`: the `app.installation` row (random per installation; a dump,
 *   restore or template copy carries it along, so on its own it names a lineage);
 * - `databaseOid`: the database's OID, new for every created, copied or restored
 *   database;
 * - `clusterId`: PostgreSQL's cluster system identifier, new for every `initdb`. Fresh
 *   clusters tend to give their first database the same OID, so both are needed.
 *
 * Only a physical copy of the whole cluster (same files) keeps all three; that residual
 * case is documented. The marker is written automatically only into storage that holds no
 * repository data; existing non-empty storage is never claimed automatically. An operator
 * who has verified that the storage belongs to this database can write the marker by hand
 * (see SETUP.md). Markers of an older version are never upgraded automatically.
 */

export const OWNERSHIP_MARKER_NAME = ".ownership.json";
export const OWNERSHIP_MARKER_VERSION = 2;

/** The identity of one live database, as read by the worker's own role. */
export type StorageIdentity = {
  installationId: string;
  databaseOid: string;
  clusterId: string;
};
const MAX_MARKER_BYTES = 4096;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGITS = /^[0-9]{1,20}$/;

function validIdentity(value: unknown): value is StorageIdentity {
  if (!value || typeof value !== "object") return false;
  const identity = value as Record<string, unknown>;
  return (
    typeof identity.installationId === "string" &&
    UUID.test(identity.installationId) &&
    typeof identity.databaseOid === "string" &&
    DIGITS.test(identity.databaseOid) &&
    typeof identity.clusterId === "string" &&
    DIGITS.test(identity.clusterId)
  );
}

function sameIdentity(a: StorageIdentity, b: StorageIdentity) {
  return (
    a.installationId === b.installationId &&
    a.databaseOid === b.databaseOid &&
    a.clusterId === b.clusterId
  );
}
/** Entries the worker itself creates before any repository is imported. */
// ING-003: "uploads" holds received archives; like "tmp", it must be empty for storage
// without repository data to be claimed.
const SERVICE_DIRECTORIES = new Set(["git-home", "tmp", "uploads"]);
const LEFTOVER_MARKER = /^\.ownership\.json\.[0-9a-f]{12}\.tmp$/;

export type StorageOwnership =
  | { state: "verified" | "claimed"; installationId: string }
  | {
      state: "unverified";
      reason:
        | "database_unavailable"
        | "storage_not_empty"
        | "marker_mismatch"
        | "marker_outdated"
        | "marker_invalid";
    };

export function isOwnershipVerified(ownership: StorageOwnership) {
  return ownership.state === "verified" || ownership.state === "claimed";
}

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code: unknown }).code)
    : "";
}

async function readMarker(
  path: string,
): Promise<StorageIdentity | "missing" | "invalid" | "outdated"> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return "missing";
    return "invalid";
  }
  // Never follow a symlink or read anything but a small regular file.
  if (!info.isFile() || info.size > MAX_MARKER_BYTES) return "invalid";
  try {
    const handle = await open(path, "r");
    try {
      const text = await handle.readFile({ encoding: "utf8" });
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== "object") return "invalid";
      const version = (parsed as { version?: unknown }).version;
      if (version === 1) return "outdated";
      if (version !== OWNERSHIP_MARKER_VERSION || !validIdentity(parsed))
        return "invalid";
      return {
        installationId: parsed.installationId,
        databaseOid: parsed.databaseOid,
        clusterId: parsed.clusterId,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return "invalid";
  }
}

/** True when the directory holds nothing but empty service directories. */
async function holdsNoRepositoryData(root: string): Promise<boolean> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    // A marker write interrupted by a crash leaves only its private temporary file.
    if (entry.isFile() && LEFTOVER_MARKER.test(entry.name)) continue;
    // A concurrent claim may have just written the marker; the re-read below decides.
    if (entry.name === OWNERSHIP_MARKER_NAME) continue;
    if (!SERVICE_DIRECTORIES.has(entry.name) || !entry.isDirectory())
      return false;
    // git-home is Git's private HOME; tmp must be empty (no interrupted clone).
    if (
      (entry.name === "tmp" || entry.name === "uploads") &&
      (await readdir(join(root, entry.name))).length > 0
    )
      return false;
  }
  return true;
}

async function writeMarkerIfAbsent(path: string, identity: StorageIdentity) {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(
      `${JSON.stringify({
        version: OWNERSHIP_MARKER_VERSION,
        installationId: identity.installationId,
        databaseOid: identity.databaseOid,
        clusterId: identity.clusterId,
      })}\n`,
    );
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    // link() fails if the marker exists, so two workers can never overwrite each other.
    await link(temporary, path);
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/**
 * Verifies (or, for storage without repository data, claims) ownership of the repository
 * storage for the given database identity. Never deletes or overwrites anything.
 */
export async function verifyStorageOwnership(
  storage: Pick<RepositoryDirectoryStorage, "ensureDirectory">,
  identity: StorageIdentity | null,
): Promise<StorageOwnership> {
  if (!validIdentity(identity))
    return { state: "unverified", reason: "database_unavailable" };
  const root = await storage.ensureDirectory(REPOSITORIES_DIRECTORY);
  const markerPath = join(root, OWNERSHIP_MARKER_NAME);
  let marker = await readMarker(markerPath);
  let claimed = false;
  if (marker === "missing") {
    if (!(await holdsNoRepositoryData(root)))
      return { state: "unverified", reason: "storage_not_empty" };
    await writeMarkerIfAbsent(markerPath, identity);
    marker = await readMarker(markerPath);
    claimed = true;
  }
  if (marker === "outdated")
    return { state: "unverified", reason: "marker_outdated" };
  if (marker === "missing" || marker === "invalid")
    return { state: "unverified", reason: "marker_invalid" };
  if (!sameIdentity(marker, identity))
    return { state: "unverified", reason: "marker_mismatch" };
  return {
    state: claimed ? "claimed" : "verified",
    installationId: identity.installationId,
  };
}

export class StorageOwnershipError extends Error {
  readonly ownership: StorageOwnership;
  constructor(ownership: StorageOwnership) {
    super("Repository storage ownership is not verified for this database");
    this.name = "StorageOwnershipError";
    this.ownership = ownership;
  }
}
