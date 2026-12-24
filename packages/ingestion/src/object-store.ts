import { createHash } from "node:crypto";
import { ImportError } from "./errors.ts";

/**
 * ING-003: the tree of a source-only snapshot (owner decision Q2: Git object storage
 * without fabricated commits). Included files are blobs written by `git fast-import`;
 * directories become trees written by `git mktree`; `refs/revfolio/snapshot` names the
 * root tree. There is no commit, author, date or message: nothing invents history.
 *
 * Tree SHAs are computed here as well and must equal what Git reports, so the stored tree
 * is exactly the classified file list.
 */

export type StoredFile = {
  /** Validated, UTF-8, relative path ("a/b.ts"); never contains ".git" components. */
  path: string;
  mode: "100644" | "100755";
  blobSha: string;
};

type Node = {
  files: Map<string, StoredFile>;
  directories: Map<string, Node>;
};

function newNode(): Node {
  return { files: new Map(), directories: new Map() };
}

/** Git's entry order: names compared as bytes, a directory as if followed by "/". */
function compareEntries(
  a: { name: Buffer; directory: boolean },
  b: { name: Buffer; directory: boolean },
) {
  const left = a.directory ? Buffer.concat([a.name, Buffer.from("/")]) : a.name;
  const right = b.directory
    ? Buffer.concat([b.name, Buffer.from("/")])
    : b.name;
  return Buffer.compare(left, right);
}

export type TreePlan = {
  /** `mktree -z` input per tree, children before parents; the root is last. */
  records: Buffer[];
  /** The SHA-1 each record must produce. */
  expected: string[];
  rootSha: string;
};

/**
 * Builds the trees for `files`. Throws `integrity_failed` for a path the tree cannot hold
 * (empty or dot segments, a name used as file and directory): classification and the
 * archive reader reject these earlier, so reaching here means a bug, never bad input.
 */
export function planTrees(files: readonly StoredFile[]): TreePlan {
  const root = newNode();
  for (const file of files) {
    const segments = file.path.split("/");
    let node = root;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!;
      if (
        segment === "" ||
        segment === "." ||
        segment === ".." ||
        segment.includes("\0")
      )
        throw new ImportError("integrity_failed");
      const last = index === segments.length - 1;
      if (last) {
        if (node.files.has(segment) || node.directories.has(segment))
          throw new ImportError("integrity_failed");
        node.files.set(segment, file);
      } else {
        if (node.files.has(segment)) throw new ImportError("integrity_failed");
        let child = node.directories.get(segment);
        if (!child) {
          child = newNode();
          node.directories.set(segment, child);
        }
        node = child;
      }
    }
  }

  const records: Buffer[] = [];
  const expected: string[] = [];
  // Post-order without recursion (depth is bounded, but an explicit stack keeps it simple
  // to reason about).
  const shaOf = new Map<Node, string>();
  const stack: Array<{ node: Node; visited: boolean }> = [
    { node: root, visited: false },
  ];
  while (stack.length > 0) {
    const top = stack.pop()!;
    if (!top.visited) {
      stack.push({ node: top.node, visited: true });
      for (const child of top.node.directories.values())
        stack.push({ node: child, visited: false });
      continue;
    }
    const entries = [
      ...[...top.node.files].map(([name, file]) => ({
        name: Buffer.from(name, "utf8"),
        directory: false,
        mode: file.mode,
        sha: file.blobSha,
      })),
      ...[...top.node.directories].map(([name, child]) => ({
        name: Buffer.from(name, "utf8"),
        directory: true,
        mode: "40000",
        sha: shaOf.get(child)!,
      })),
    ].sort(compareEntries);
    const objectParts: Buffer[] = [];
    const recordParts: Buffer[] = [];
    for (const entry of entries) {
      objectParts.push(
        Buffer.from(`${entry.mode} `),
        entry.name,
        Buffer.from([0]),
        Buffer.from(entry.sha, "hex"),
      );
      recordParts.push(
        Buffer.from(
          `${entry.directory ? "040000 tree" : `${entry.mode} blob`} ${entry.sha}\t`,
        ),
        entry.name,
        Buffer.from([0]),
      );
    }
    const body = Buffer.concat(objectParts);
    const sha = createHash("sha1")
      .update(`tree ${body.length}\0`)
      .update(body)
      .digest("hex");
    shaOf.set(top.node, sha);
    records.push(Buffer.concat(recordParts));
    expected.push(sha);
  }
  return { records, expected, rootSha: shaOf.get(root)! };
}

/**
 * Identifies a source snapshot's full classified listing: every row's path, kind, size,
 * reason and content hash, in row order. Two imports with the same digest (and the same
 * rules version and exclusion patterns) would publish identical snapshots.
 */
export function createContentDigest() {
  const hash = createHash("sha256").update("revfolio-source-content-v1\n");
  return {
    add(row: {
      pathBytes: Buffer;
      mode: string;
      sizeBytes: number | null;
      reason: string | null;
      contentSha256: Buffer | null;
    }) {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(row.pathBytes.length);
      hash
        .update(length)
        .update(row.pathBytes)
        .update(`\0${row.mode}\0${row.sizeBytes ?? "-"}\0${row.reason ?? ""}\0`)
        .update(row.contentSha256 ?? Buffer.alloc(0))
        .update("\n");
    },
    digest: () => hash.digest(),
  };
}

/**
 * The preview digest (owner correction: previews must be accurate before publication). It
 * covers what metadata alone decides — each entry's path, size and metadata reason — and
 * the exclusion patterns, so the import can tell whether what it read differs from what
 * the owner previewed. Content sniffing is not part of it: a preview never reads content.
 */
export function createPreviewDigest(patternsDigest: Buffer) {
  const hash = createHash("sha256")
    .update("revfolio-preview-v1\n")
    .update(patternsDigest);
  return {
    add(row: {
      pathBytes: Buffer;
      sizeBytes: number | null;
      reason: string | null;
    }) {
      hash
        .update(createHash("sha256").update(row.pathBytes).digest())
        .update(`\0${row.sizeBytes ?? "-"}\0${row.reason ?? ""}\n`);
    },
    digest: () => hash.digest(),
  };
}
