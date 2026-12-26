import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createCodeIndexStore,
  createRepositoryPool,
  createRepositoryStore,
  insertQueuedIndex,
  supersedeIndexes,
} from "../../packages/database/src/index.ts";
import {
  createParserSupervisor,
  DEFAULT_PARSER_LIMITS,
  INDEXER_VERSION,
  type IndexJobDependencies,
  type ParserSupervisor,
} from "../../packages/indexing/src/index.ts";
import {
  createGitRunner,
  snapshotDirectory,
} from "../../packages/ingestion/src/index.ts";

/** Repositories with real snapshots (rows and Git object stores) for the IDX-001 suites. */

export type FixtureFiles = Record<string, string | Buffer>;

const GIT_ENVIRONMENT = {
  PATH: "/usr/bin:/bin",
  HOME: "/nonexistent",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

export function createIndexFixtures(input: {
  pool: ReturnType<typeof createRepositoryPool>;
  dataRoot: string;
  gitBinary: string;
}) {
  const { pool, dataRoot, gitBinary } = input;
  const store = createCodeIndexStore(pool);
  const repositories = createRepositoryStore(pool);
  const git = createGitRunner({
    binary: gitBinary,
    homeDirectory: dataRoot,
    allowFileRemotesForTests: true,
    allowUnpatchedGitForLocalFixtures: true,
  });
  const run = (cwd: string, args: string[]) =>
    execFileSync(gitBinary, args, {
      cwd,
      env: GIT_ENVIRONMENT as unknown as NodeJS.ProcessEnv,
      maxBuffer: 1 << 28,
    });

  async function createRepository(projectId?: string) {
    const project = projectId ?? randomUUID();
    if (!projectId)
      await pool.query(
        "INSERT INTO app.projects (id, name, name_key) VALUES ($1, $2, $2)",
        [project, `idx-${project}`],
      );
    const id = randomUUID();
    const storageId = randomUUID();
    await pool.query(
      `INSERT INTO app.repositories (id, project_id, provider, name, name_key, storage_id)
       VALUES ($1, $2, 'archive', $3, $3, $4)`,
      [id, project, `repo-${id}`, storageId],
    );
    return { id, projectId: project, storageId };
  }

  /** Publishes a snapshot as an import does: new rows, the old one superseded. */
  async function publish(
    repository: { id: string; storageId: string },
    files: FixtureFiles,
    options: { excluded?: string[]; index?: number | null } = {},
  ) {
    const work = await mkdtemp(join(tmpdir(), "idx-fixture-"));
    const snapshotId = randomUUID();
    const importId = randomUUID();
    try {
      for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(work, path)), { recursive: true });
        await writeFile(join(work, path), content);
      }
      run(work, ["init", "-q", "-b", "main"]);
      // No background maintenance: it would still be writing when the folder is removed.
      run(work, ["config", "gc.auto", "0"]);
      run(work, ["config", "maintenance.auto", "false"]);
      run(work, ["add", "-A", "-f"]);
      run(work, ["commit", "-q", "--allow-empty", "-m", "fixture"]);
      const target = join(
        dataRoot,
        snapshotDirectory(repository.storageId, snapshotId),
      );
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      run(work, ["clone", "-q", "--bare", "--no-hardlinks", work, target]);
      const commit = run(work, ["rev-parse", "HEAD"]).toString().trim();
      const entries = run(work, ["ls-tree", "-r", "-l", "-z", "HEAD"])
        .toString("utf8")
        .split("\0")
        .filter(Boolean)
        .map((line, ordinal) => {
          const [meta, path] = line.split("\t") as [string, string];
          const [, , sha, size] = meta.split(/\s+/u) as string[];
          return { ordinal, path, sha: sha!, size: Number(size) };
        });
      const excluded = new Set(options.excluded);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT 1 FROM app.repositories WHERE id = $1 FOR UPDATE",
          [repository.id],
        );
        await client.query(
          `UPDATE app.repository_snapshots SET state = 'superseded', superseded_at = now()
           WHERE repository_id = $1 AND state = 'published'`,
          [repository.id],
        );
        await client.query(
          `INSERT INTO app.repository_snapshots (id, repository_id, import_id, commit_sha,
             ref_name, rules_version, state, published_at, file_count)
           VALUES ($1, $2, $3, $4, 'main', 1, 'published', now(), $5)`,
          [snapshotId, repository.id, importId, commit, entries.length],
        );
        await client.query(
          `INSERT INTO app.snapshot_files (snapshot_id, ordinal, path_bytes, path_sha256,
             display_path, path_utf8, object_type, object_sha, mode, size_bytes, included,
             exclusion_reason, language)
           SELECT $1, u.ordinal, u.path, u.hash, u.shown, true, 'blob', u.sha, '100644', u.size,
             u.included, CASE WHEN u.included THEN NULL ELSE 'sensitive' END, NULL
           FROM unnest($2::int[], $3::bytea[], $4::bytea[], $5::text[], $6::text[],
             $7::bigint[], $8::boolean[]) AS u(ordinal, path, hash, shown, sha, size, included)`,
          [
            snapshotId,
            entries.map((entry) => entry.ordinal),
            entries.map((entry) => Buffer.from(entry.path)),
            entries.map((entry) =>
              createHash("sha256").update(entry.path).digest(),
            ),
            entries.map((entry) => entry.path),
            entries.map((entry) => entry.sha),
            entries.map((entry) => entry.size),
            entries.map((entry) => !excluded.has(entry.path)),
          ],
        );
        await client.query(
          "UPDATE app.repositories SET current_snapshot_id = $2 WHERE id = $1",
          [repository.id, snapshotId],
        );
        await supersedeIndexes(client, repository.id, snapshotId);
        const indexId =
          options.index === null
            ? null
            : await insertQueuedIndex(client, {
                snapshotId,
                repositoryId: repository.id,
                indexerVersion: options.index ?? INDEXER_VERSION,
                maxAttempts: 3,
              });
        await client.query("COMMIT");
        return { snapshotId, indexId: indexId!, commit, entries };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /** A parser that records what it is asked to parse. */
  function countingParser(limits = DEFAULT_PARSER_LIMITS) {
    const parsed: string[] = [];
    const create = (): ParserSupervisor => {
      const inner = createParserSupervisor(limits);
      return {
        stats: inner.stats,
        close: inner.close,
        parse(grammar, content, signal) {
          parsed.push(content.toString("utf8", 0, 60));
          return inner.parse(grammar, content, signal);
        },
      };
    };
    return { parsed, create };
  }

  /**
   * A parser that stops before its nth file until it is released, or the run is ended. The run
   * is then at a known point for as long as a test needs, however fast the machine is.
   */
  function heldParser(nth: number) {
    let reach = () => {};
    let release = () => {};
    const reached = new Promise<void>((done) => (reach = done));
    const released = new Promise<void>((done) => (release = done));
    let count = 0;
    const create = (): ParserSupervisor => {
      const inner = createParserSupervisor(DEFAULT_PARSER_LIMITS);
      return {
        stats: inner.stats,
        close: inner.close,
        async parse(grammar, content, signal) {
          count += 1;
          if (count === nth) {
            reach();
            await Promise.race([
              released,
              new Promise<void>((ended) => {
                if (signal?.aborted) ended();
                signal?.addEventListener("abort", () => ended(), {
                  once: true,
                });
              }),
            ]);
          }
          return inner.parse(grammar, content, signal);
        },
      };
    };
    return { create, reached, release: () => release() };
  }

  function dependencies(
    overrides: Partial<IndexJobDependencies> = {},
  ): IndexJobDependencies {
    return {
      store: {
        ...store,
        acquireSnapshotLease: repositories.acquireSnapshotLease,
        renewSnapshotLease: repositories.renewSnapshotLease,
        releaseSnapshotLease: repositories.releaseSnapshotLease,
      },
      git,
      openSnapshot: async (storageId, snapshotId) =>
        join(dataRoot, snapshotDirectory(storageId, snapshotId)),
      createParser: () => createParserSupervisor(DEFAULT_PARSER_LIMITS),
      workerId: "idx-test",
      limits: { maxFileBytes: 1024 * 1024, maxSymbols: 1_000_000 },
      heartbeatIntervalMs: 100,
      ...overrides,
    };
  }

  /**
   * Everything an index says, by path and without database ids: equal for equal content,
   * however it was built.
   */
  async function dump(indexId: string) {
    const files = await pool.query(
      `SELECT p.display_path AS path, f.id, f.object_sha, f.grammar, f.status, f.reason,
         f.byte_size::int, f.line_count, f.symbol_count, f.symbol_total, f.module_ref_count,
         f.chunk_count
       FROM app.snapshot_index_files l JOIN app.code_files f ON f.id = l.file_id
       JOIN app.snapshot_indexes i ON i.id = l.index_id
       JOIN app.snapshot_files p ON p.snapshot_id = i.snapshot_id AND p.ordinal = l.ordinal
       WHERE l.index_id = $1 ORDER BY p.display_path COLLATE "C"`,
      [indexId],
    );
    const details = async (table: string) => {
      const rows = await pool.query(
        `SELECT to_jsonb(t) - 'repository_id' AS row FROM app.${table} t
         WHERE file_id = ANY($1::bigint[]) ORDER BY file_id, ordinal`,
        [files.rows.map((row) => row.id)],
      );
      const byFile = new Map<string, unknown[]>();
      for (const { row } of rows.rows) {
        const { file_id: file, ...rest } = row;
        byFile.set(String(file), [...(byFile.get(String(file)) ?? []), rest]);
      }
      return byFile;
    };
    const [symbols, refs, chunks] = await Promise.all(
      ["code_symbols", "code_module_refs", "code_chunks"].map(details),
    );
    return files.rows.map(({ id, ...file }) => ({
      ...file,
      symbols: symbols!.get(id) ?? [],
      refs: refs!.get(id) ?? [],
      chunks: chunks!.get(id) ?? [],
    }));
  }

  return {
    store,
    repositories,
    git,
    createRepository,
    publish,
    countingParser,
    heldParser,
    dependencies,
    dump,
  };
}

/** Source files with functions, imports, a fallback and a file without an extension. */
export function sampleFiles(count: number, tag = "v1"): FixtureFiles {
  const files: FixtureFiles = {
    "README.md": `# ${tag}\n`,
    "bin/tool": "#!/usr/bin/env python3\ndef main():\n    pass\n",
    "empty.py": "",
  };
  for (let at = 0; at < count; at += 1) {
    files[`src/m${at}.ts`] =
      `import { x } from "./m${at + 1}";\n` +
      `export function f${at}(a: number) {\n  return a + ${at};\n}\n` +
      `export class C${at} {\n  run() {}\n}\n`;
    if (at % 10 === 0)
      files[`go/m${at}.go`] =
        `package m\n\nfunc G${at}() int { return ${at} }\n`;
  }
  return files;
}
