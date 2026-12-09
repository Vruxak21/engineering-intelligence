# Security requirements
Loopback by default, explicit team-mode auth. Least-privilege credentials, no plaintext token logging, scoped storage and retrieval, deletion/revocation, safe backups and retention. Validate GitHub URLs/protocols; reject unsafe transports, SSRF targets, redirects as appropriate; do not execute hooks, submodules, build scripts or imported code automatically. Sandbox workers, limit CPU/disk/time; safe ZIP extraction against traversal, symlinks and bombs. Ignore secrets, generated/binary files by default. Verify webhook signatures when enabled, deduplicate, reconcile missed events. Sanitize rendered Markdown/diagrams. Treat repository/transcript text as data, restrict AI tools, no unapproved outbound transfer. Consent for meetings. Test tenant isolation and authorization before enabling shared mode. Threat model and implementation review pending.

## INFRA-001 container publication policy

Container publication requires:
- Applicable Critical findings with available fixes remediated.
- Applicable High findings with fixes remediated unless an explicit owner exception exists.
- Unfixed Critical findings documented with risk assessment and owner approval.
- Unfixed High findings documented with applicability, mitigation and reassessment date.
- Verified false positives supported by evidence.
- A full unfiltered vulnerability inventory preserved for comparison (no severity filtering, `--ignore-unfixed`, or silent suppression).
- Unavailable security scanning is not a passing result.
- No blanket vulnerability suppression.

Trivy or another approved open-source scanner must be run against the exact configured image digest or built image ID. Every exception must identify the exact advisory, package, image digest, rationale, compensating controls and expiry or reassessment date.

## Approved image-selection and update strategy

- Prefer official upstream images pinned by immutable digest when they satisfy the container publication policy.
- Where upstream published images retain remediable Critical/High toolchain or OS findings (such as `gosu` built with an unpatched Go stdlib or unpatched base packages), build from a minimal, transparent, reproducible multi-stage `Dockerfile` (`infrastructure/postgres/Dockerfile`) using digest-pinned official Docker Hub base images (`postgres:17-alpine`, `golang`) and commit-pinned trusted upstream sources (`pgvector/pgvector`, `tianon/gosu`).
- Use the identical image definition across development (`compose.yaml`) and integration testing (`compose.test.yaml`).
- To update the database image: refresh base digests and pinned source commits, rebuild locally, run an unfiltered Trivy vulnerability scan (`CRITICAL,HIGH,MEDIUM,LOW,UNKNOWN`), run `pnpm test:integration`, verify backup/restore compatibility on isolated volumes before replacing any existing development volume, and preserve the previous pinned reference for rollback.

## Runtime, storage, and lifecycle controls

- Database roles remain separated (`ei_init` bootstrap only, `ei_migrate` schema/migration owner, `ei_app` application DML only, `ei_queue` isolated `pgboss` schema without `CREATE` on database).
- Local storage rejects absolute POSIX/Windows paths, UNC/device prefixes, traversal, reserved Windows filenames, unsupported characters, and symlinks; rejects `"."` for file operations (`create`, `read`, `write`, `delete`); cleans up temporary write files on error; and restricts temporary directories to `0700` permissions with instance-owned cleanup.
- API readiness enforces a 3000 ms aggregate deadline with single-flight probe deduplication and PostgreSQL statement timeouts (`2500` ms) while keeping `GET /health` independent; worker shutdown enforces a 4500 ms cleanup deadline (within the five-second contract) and exits nonzero on failure or deadline expiry.
- Runtime pin `.node-version` (`24.24.0`) incorporates the 9 December 2026 Node.js security fixes alongside `pnpm@12.26.0` supply-chain controls (`minimumReleaseAgeStrict`, `strictPeerDependencies`, `effect@3.22.1` override).
- Development PostgreSQL runs on Alpine (`ei_postgres_alpine_data`) with `pgvector` `v1.0.0` (PostgreSQL License) and `tianon/gosu` `1.20` (Apache-2.0, compiled with Go `1.27.5` for Linux). The remaining `UNKNOWN` scanner record `CVE-2026-39824` (`golang.org/x/sys/windows` `NewNTUnicodeString`) is Windows-only and unreachable in the Linux `gosu` executable; pre-distribution container license review remains required before publishing images.
