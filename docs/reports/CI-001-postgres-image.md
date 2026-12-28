# CI1-V-02: rebuild of the local PostgreSQL image

**Date:** 28 December 2026. **Approval:** owner, plan with amendments.
**Result:** the database part is complete and verified. **CI1-V-02 stays open:** the application checks could not run, because a migration is pending.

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

## Open

- **Pending migration:** `20261227120000_idx_001_symbol_file_key`. It needs the owner's approval. Until then the application was not started, so API readiness, the repository page and a symbol search are unchecked with the new image.
- **Kept for rollback** until the owner decides: image tag `rollback-20261228` (`427a896015f9`), volume `ei_postgres_rollback_20261228` (74 MB), and the dump of 28 December 2026 in `.local/backups/`.
