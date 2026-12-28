# CI1-V-02: rebuild of the local PostgreSQL image

**Date:** 28 December 2026. **Approval:** owner, plan with amendments.
**Result:** complete. The image is rebuilt, the pending migration is applied, and the application works with both. **CI1-V-02 is closed.**

## Images

| | Before | After |
|---|---|---|
| Image ID | `427a896015f9` | `bee910d734a0` |
| Critical / High | 0 / 5 | 0 / 0 |
| Medium / Low / Unknown | 11 / 4 / 1 | 0 / 1 / 0 |
| Alpine | 3.25.0 | 3.25.1 |
| PostgreSQL / pgvector | 17.12 / 1.0.0 | 17.12 / 1.0.0 |

- Both scans are complete Trivy 0.77.0 scans with the same database (28 December 2026). The 5 High findings were CVE-2026-124747 (`busybox`, `busybox-binsh`, `ssl_client`), CVE-2026-137717 and CVE-2026-144713 (`krb5-libs`).
- Only Alpine's release and `apk` files, `busybox` and `krb5-libs` changed. The C library and ICU are the same.

## Evidence

| Check | Result |
|---|---|
| Dump and restore test | Passed |
| Shutdown before the copy | Clean ("database system is shut down", exit 0) |
| Rollback volume against the original | 1,784 entries, 77,534,181 bytes; content checksums, sizes, owners, permissions and times equal |
| Candidate on a second copy, without a network | Baseline equal; `amcheck` with `heapallindexed` passed for all 764 B-tree indexes in 4 databases (272 in ours); a pgvector distance query worked |
| Compose configuration | Hash, command, ports, mounts, limits and environment equal; only the image changed |
| Running container | The scanned image ID, on the original volume, on 127.0.0.1 only |
| Database after the switch | Versions, roles, extensions, 9 applied migrations and the rows of all 29 tables equal the baseline; no invalid index; no warning in the log |

**Collation:** provider `libc`, `en_US.utf8`, in all databases. The recorded and the actual version are both empty, before and after. Alpine's C library reports none, so a missing warning proves nothing. The index check and the unchanged C library do. 38 indexes use the default collation and 2 use `C`.

## Migration `20261227120000_idx_001_symbol_file_key`

It was pending during the rebuild, so the application checks waited for it. The owner approved it on 28 December 2026.

| Check | Result |
|---|---|
| Before | The only pending migration, none failed, all files equal to `main`; no symbol without its file; valid index starting with `file_id`; new dump with a passed restore test |
| `pnpm db:migrate:deploy`, once | Exit 0; 10 migrations applied, none pending or failed |
| Key | `code_symbols_file_id_fkey` is validated and cascades on delete; the old key is gone |
| Rows | All 29 tables unchanged, except one new row in `_prisma_migrations` |

## Application checks

- `pnpm dev:up --detach --skip-migrate`: API, PostgreSQL, pgvector, queue, storage and worker ready. Ollama, which is optional, was available too.
- The owner confirmed four steps in the browser: unlock, repository page, symbol search, and opening a result in the source view.
- The API, worker and web logs of that session have no errors. The database log has two, from mistyped column names in my own read-only queries.
- Deletion was not tried on the owner's data. The automated tests cover it.

## Kept by the owner's decision

The image `rollback-20261228` (`427a896015f9`), the volume `ei_postgres_rollback_20261228` (74 MB) and both dumps of 28 December 2026 stay for now.

**The rollback volume and both dumps are older than the migration.** After restoring one of them, `pnpm db:migrate:deploy` is needed again. The old image alone works with the current volume.
