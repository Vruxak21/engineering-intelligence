# INFRA-001 container security

Task / stage / date / baseline:
- Task: INFRA-001
- Stage: Final security hardening and container remediation
- Date: 9 December 2026
- Baseline: `006db321401b8fdf5b8bd422824a16471dd8a351`
- Branch: `feat/infra-001-local-infrastructure`

## 1. Original image provenance and scan metadata

- Repository: `pgvector/pgvector`
- Tag: `1.0.0-pg17-trixie`
- Multi-arch manifest index digest: `sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061`
- Platform manifest digest (`linux/arm64`): `sha256:2594b17e7968e52a205d0a733836d10046cc217128a36a78e66ac38584cc1f32`
- Platform manifest digest (`linux/amd64`): `sha256:daa6fb8da6420762abb3c120329cc5718851dc0eedff0e7cfbdbf88f0d3dd5a2`
- Local image ID: `sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061`
- Image creation timestamp: `2026-12-08T10:08:51.609375136Z`
- PostgreSQL version: `17.12` (`17.12-1.pgdg13+1`)
- pgvector extension version: `1.0.0`
- Base operating system: Debian Trixie (`13.8`, glibc `2.41`)
- Upstream source provenance: `pgvector/pgvector` Docker Hub release published `2026-12-08T10:10:01Z` from upstream GitHub tag `v1.0.0` (commit `5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc`). This reconciles the `0.8.x` versus `1.0.0` question: `v0.8.7` (`f37c13f68b57d2c3472b2214fbcff699d6d34876`, published `2026-11-12`) was superseded by `v1.0.0` on `2026-12-08`.
- Scanner: Trivy `0.77.0`
- Vulnerability DB timestamp: `2026-12-08 19:09:48.71287982 UTC` (schema v2)
- Enabled scanners: `--scanners vuln`
- Severity filters in unfiltered scan: `CRITICAL,HIGH,MEDIUM,LOW,UNKNOWN` (no `--ignore-unfixed`, no `.trivyignore`, exit status `0`)
- Exact unfiltered command:
  `trivy image --scanners vuln --severity CRITICAL,HIGH,MEDIUM,LOW,UNKNOWN --format json --output .local/security/original.json pgvector/pgvector:1.0.0-pg17-trixie@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061`
- Reconciliation of original remediation counts (`2 Critical, 92 High, 0 Medium, 0 Low`): Medium and Low findings were **not absent**; they were excluded by the earlier `CRITICAL,HIGH` severity filter. The unfiltered scan reports **2 Critical, 92 High, 148 Medium, 161 Low, and 32 Unknown** package-level records (435 total records across 214 unique CVEs).
- Ignored raw scan artifacts are retained locally under `.local/security/` (`original.json`, `bookworm.json`, `candidate.json`, `trixie-hardened.json`, `alpine.json`, `alpine-hardened.json`).

## 2. Candidate image comparison

All candidates were scanned with Trivy `0.77.0` against the same `2026-12-08 19:09:48 UTC` vulnerability DB without severity exclusions or `--ignore-unfixed`. Counts below are package-level records (unique CVE counts follow in parentheses).

| Candidate | PostgreSQL | pgvector | Architecture | Critical | High | Fixable Critical | Fixable High | Medium | Low | Unknown |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|
| `pgvector/pgvector:1.0.0-pg17-trixie@sha256:5b07d56d...` (Original) | 17.12 | 1.0.0 | arm64/amd64 | 2 (2) | 92 (44) | 1 (1) | 27 (26) | 148 (83) | 161 (68) | 32 (17) |
| `pgvector/pgvector:1.0.0-pg17-bookworm@sha256:0a878d7e...` (Option A alt) | 17.12 | 1.0.0 | arm64/amd64 | 4 (4) | 123 (60) | 1 (1) | 32 (31) | 265 (109) | 215 (81) | 32 (17) |
| `engineering-intelligence/postgres-pgvector:17-1.0.0-arm64-hardened` (Option B Trixie pkg upgrade) | 17.12 | 1.0.0 | arm64 | 2 (2) | 90 (43) | 1 (1) | 25 (25) | 128 (78) | 151 (65) | 28 (16) |
| `ei-infra001-probe:pg17-trixie-hardened` (Option B Trixie + Go 1.27.5 `gosu`) | 17.12 | 1.0.0 | arm64 | 1 (1) | 65 (18) | 0 (0) | 0 (0) | 97 | 148 | 28 (1) |
| `ei-infra001-probe:pg17-alpine` (Option C Alpine, upstream `gosu`) | 17.12 | 1.0.0 | arm64 | 1 (1) | 25 (25) | 1 (1) | 25 (25) | 31 (31) | 3 (3) | 1 (1) |
| `engineering-intelligence/postgres-pgvector:17.12-1.0.0-alpine-hardened` (**Selected**, Option C Alpine + Go 1.27.5 `gosu`) | 17.12 | 1.0.0 | arm64 (multi-arch base) | **0 (0)** | **0 (0)** | **0 (0)** | **0 (0)** | **0 (0)** | **0 (0)** | **1 (1)** |

Notes on upstream options:
- **Option A** (`pgvector/pgvector`): `1.0.0-pg17-trixie` is already the newest official PG 17 image (`pgvector/pgvector` publishes no `-alpine` tags on Docker Hub; `1.0.0-pg17-bookworm` is worse at 4 Critical / 123 High; `0.8.7-pg17-trixie` would downgrade pgvector).
- **Option B** (Rebuild upstream Trixie Dockerfile): Replacing Debian `gosu` (compiled with Go `v1.24.6`) with `tianon/gosu` `v1.20` built via Go `1.27.5` removes all 26 Go `stdlib` findings and `apt-get upgrade` removes `zstd` (`CVE-2026-124851`), but Debian Trixie (`13.8`) still leaves **1 unfixed Critical** (`libxml2` `CVE-2026-6653`) and **65 unfixed High** OS findings.
- **Option C** (`infrastructure/postgres/Dockerfile` on `postgres:17-alpine`): Official `postgres:17-alpine` (Alpine `3.25.0`) has **0 OS package vulnerabilities** in Trivy. Rebuilding `tianon/gosu` `v1.20` with `golang:1.27.5-alpine3.25` eliminates every Critical, High, Medium, and Low finding, leaving only **1 UNKNOWN** advisory (`CVE-2026-39824`).

## 3. Original Critical and High CVE classification (46 unique CVEs)

Classification categories used below:
- **Fixable**: Trivy reports an upstream/distro `FixedVersion`; remediated in the selected image.
- **Unfixed (Debian Trixie)**: Upstream Debian Security Tracker lists `affected` or `fix_deferred` with no fixed Debian 13 package; eliminated by switching base OS to Alpine `3.25.0`.
- **Multi-package duplicate**: Single CVE reported across multiple binary subpackages from one source package (accounted for in package-record totals vs unique CVE totals).

### Critical CVEs (2 unique)

| CVE | Package(s) | Installed | Fixed Version | Source / Severity Source | Ecosystem / Layer | Status | Component & Exposure Analysis | Resolution |
|---|---|---|---|---|---|---|---|---|
| `CVE-2025-68121` | `stdlib` (`usr/local/bin/gosu`) | `v1.24.6` | `1.24.13, 1.25.7, 1.26.0-rc.3` | Go Vuln DB / `nvd` | `gobinary` / `lang-pkgs` | `fixed` (Fixable) | `crypto/tls` session resumption flaw in `gosu` Go `v1.24.6` stdlib. `gosu` is present and executed once at container entrypoint to drop privileges (`postgres`), though `gosu` itself makes no TLS connections. | **Remediated**: rebuilt `gosu` `v1.20` from `29b939aa...` using `golang:1.27.5-alpine3.25`. |
| `CVE-2026-6653` | `libxml2` | `2.12.7+dfsg+really2.9.14-2.1+deb13u3` | None in scan | Debian Security Tracker / `nvd` | `debian` / `os-pkgs` | `affected` (Unfixed in Trixie) | `libxml2` use-after-free DoS on crafted XML input. `libxml2` is linked by PostgreSQL (`--with-libxml`); untrusted XML SQL functions are not exposed by current INFRA-001 schemas, but the library is present at runtime. | **Remediated** by switching to `postgres:17-alpine` (Alpine `3.25.0` carries patched `libxml2` with 0 reported CVEs). |

### High CVEs — Go `stdlib` (`usr/local/bin/gosu` `v1.24.6`, 25 unique CVEs, all Fixable)

All 25 High Go `stdlib` findings originate from `usr/local/bin/gosu` compiled with Go `v1.24.6` (`gobinary` / `lang-pkgs`, Go Vulnerability Database, vendor status `fixed`). `gosu` only executes a `setuid`/`setgid` `exec` at container startup and does not act as a network client/server (`net/http`, `net/url`, `crypto/tls`, `crypto/x509`, `html/template`, `encoding/xml`, `net/mail`, `mime`), nor does it run on Windows (`CVE-2026-39836`). All 25 are **remediated** in the selected image by rebuilding `gosu` `v1.20` with Go `1.27.5`.

| CVE | Severity Source | Fixed Version (Go) | Summary |
|---|---|---|---|
| `CVE-2025-61726` | Go Vuln DB (unmapped) | `1.24.12, 1.25.6` | `net/url` query parameter memory exhaustion |
| `CVE-2025-61729` | Go Vuln DB (unmapped) | `1.24.11, 1.25.5` | `crypto/x509` crafted cert resource exhaustion |
| `CVE-2026-25679` | Go Vuln DB (unmapped) | `1.25.8, 1.26.1` | `net/url` IPv6 literal parsing |
| `CVE-2026-27145` | Go Vuln DB (unmapped) | `1.25.11, 1.26.4` | `crypto/x509` DNS constraints DoS |
| `CVE-2026-32280` | Go Vuln DB (unmapped) | `1.25.9, 1.26.2` | `crypto/x509` cert chain verification DoS |
| `CVE-2026-32281` | `nvd` | `1.25.9, 1.26.2` | `crypto/x509` inefficient cert chain verification |
| `CVE-2026-32283` | `nvd` | `1.25.9, 1.26.2` | `crypto/tls` TLS 1.3 key update DoS |
| `CVE-2026-33811` | `nvd` | `1.25.10, 1.26.3` | `net` `LookupCNAME` long CNAME DoS |
| `CVE-2026-33814` | `nvd` | `1.25.10, 1.26.3` | `net/http/internal/http2` malformed frame DoS |
| `CVE-2026-33818` | Go Vuln DB (unmapped) | `1.25.13, 1.26.6, 1.27.0-rc.3` | `encoding/asn1` recursion DoS |
| `CVE-2026-39820` | `nvd` | `1.25.10, 1.26.3` | `net/mail` crafted email input DoS |
| `CVE-2026-39821` | Go Vuln DB (unmapped) | `1.25.13, 1.26.6, 1.27.0-rc.3` | `x/net/idna` invalid input privilege escalation |
| `CVE-2026-39822` | Go Vuln DB (unmapped) | `1.25.12, 1.26.5, 1.27.0-rc.2` | `os.Root` symlink traversal |
| `CVE-2026-39836` | `nvd` | `1.25.10, 1.26.3` | `net` NUL byte DoS on Windows only |
| `CVE-2026-42499` | Go Vuln DB (unmapped) | `1.25.10, 1.26.3` | `net/mail` pathological address parsing DoS |
| `CVE-2026-42504` | Go Vuln DB (unmapped) | `1.25.11, 1.26.4` | `mime` crafted MIME header DoS |
| `CVE-2026-56853` | Go Vuln DB (unmapped) | `1.25.13, 1.26.6, 1.27.0-rc.3` | `net/http` unencrypted HTTP/2 DoS |
| `CVE-2026-56858` | Go Vuln DB (unmapped) | `1.25.13, 1.26.6, 1.27.0-rc.3` | `html/template` XSS via pathological input |
| `CVE-2026-56859` | Go Vuln DB (unmapped) | `1.25.13, 1.26.6, 1.27.0-rc.3` | `encoding/xml` recursion depth DoS |
| `CVE-2026-56860` | Go Vuln DB (unmapped) | `1.25.13, 1.26.6, 1.27.0-rc.3` | `net/url` quadratic path resolution DoS |
| `CVE-2026-56862` | Go Vuln DB (unmapped) | `1.25.13, 1.26.6, 1.27.0-rc.3` | `crypto/tls` KeyUpdate DoS |
| `CVE-2026-78667` | Go Vuln DB (unmapped) | `1.26.9, 1.27.2` | `net/http` HTTP Range header DoS |
| `CVE-2026-78669` | Go Vuln DB (unmapped) | `1.26.9, 1.27.2` | `net/http` HTTP/2 DoS |
| `CVE-2026-97031` | Go Vuln DB (unmapped) | `1.26.9, 1.27.2` | `crypto/tls` ECH outer extension DoS |
| `CVE-2026-111943` | Go Vuln DB (unmapped) | `1.26.10, 1.27.3` | `crypto/x509` intermediate cert MitM |

### High CVEs — Debian Trixie `os-pkgs` (19 unique CVEs across 67 package records)

All Debian `os-pkgs` entries use Debian Security Tracker (`debian` / `os-pkgs`). Multi-package families below are duplicate binary-package records from single source packages. All 19 are **remediated** in the selected Alpine image.

| CVE | Package(s) (count) | Installed | Fixed Version | Status / Source | Exposure & Resolution |
|---|---|---|---|---|---|
| `CVE-2026-124851` | `libzstd1`, `zstd` (2) | `1.5.7+dfsg-1` | `1.5.7+dfsg-1+deb13u1` | `fixed` (Fixable) | Uninitialized buffer info disclosure; present at runtime (PG supports zstd). Fixed by package upgrade / Alpine. |
| `CVE-2026-74860` | `libxml2` (1) | `2.12.7+dfsg+really2.9.14-2.1+deb13u3` | None | `affected` (Unfixed in Trixie) | Python bindings UAF; Python bindings unused in PostgreSQL runtime. Eliminated on Alpine. |
| `CVE-2026-86138`, `CVE-2026-86140`, `CVE-2026-86142`, `CVE-2026-86143`, `CVE-2026-86144` | `libxml2` (5) | `2.12.7+dfsg+really2.9.14-2.1+deb13u3` | None | `affected` (Unfixed in Trixie) / `nvd` | Heap/stack overflows, integer overflow, SSRF/DoS in `libxml2` linked by PG. Eliminated on Alpine. |
| `CVE-2026-76642`, `CVE-2026-78408`, `CVE-2026-78409`, `CVE-2026-78410` | `bsdutils`, `libblkid1`, `liblastlog2-2`, `libmount1`, `libsmartcols1`, `libuuid1`, `login`, `mount`, `util-linux` (36 records across 9 packages) | `2.41.5-0+deb13u1` (epoch variants) | None | `affected` (Unfixed in Trixie) | Mount/`nsenter` local/privileged boundary issues; `libuuid1` used at runtime, mount helpers require local/privileged execution in container. Eliminated on Alpine. |
| `CVE-2026-24882` | `dirmngr`, `gnupg`, `gnupg-l10n`, `gpg`, `gpg-agent`, `gpgconf`, `gpgsm` (7) | `2.4.7-21+deb13u1` (+`b5`) | None | `affected` (Unfixed in Trixie) / `nvd` | `tpm2daemon` stack buffer overflow; GnuPG unused at PostgreSQL runtime (build-time `apt` utility only). Eliminated on Alpine. |
| `CVE-2025-69720` | `libncursesw6`, `libtinfo6`, `ncurses-base`, `ncurses-bin` (4) | `6.5+20250216-2` | None | `affected` (Unfixed in Trixie) / `nvd` | `ncurses` local terminal buffer overflow. Eliminated on Alpine. |
| `CVE-2026-119373`, `CVE-2026-119374`, `CVE-2026-119379` | `libsqlite3-0` (3) | `3.46.1-7+deb13u2` | None | `affected` (Unfixed in Trixie) | SQLite FTS5/changeset issues; unused by PostgreSQL server. Eliminated on Alpine. |
| `CVE-2026-16742` | `libsystemd-shared`, `libsystemd0`, `libudev1`, `systemd` (4) | `257.13-1~deb13u1` | None | `affected` (Unfixed in Trixie) | `systemd-homed` local escalation; `systemd` is not PID 1 in container. Eliminated on Alpine. |
| `CVE-2026-9538` | `libperl5.40`, `perl`, `perl-base`, `perl-modules-5.40` (4) | `5.40.1-6+deb13u1` | None | `fix_deferred` (Unfixed in Trixie) / `nvd` | `perl-Archive-Tar` DoS; unused at PostgreSQL runtime. Eliminated on Alpine. |
| `CVE-2026-54369` | `libacl1` (1) | `2.3.2-2+b1` | None | `affected` (Unfixed in Trixie) | ACL symlink traversal requiring local filesystem access. Eliminated on Alpine. |

## 4. Selected replacement image and provenance

- Image reference in `compose.yaml`: `engineering-intelligence/postgres-pgvector:17.12-1.0.0-alpine-hardened` built from [`infrastructure/postgres/Dockerfile`](../../infrastructure/postgres/Dockerfile)
- Local built image ID (`arm64`): `sha256:427a896015f96294c1dfeb9fed3cedca8d93619e51f115b77526936986d2ad45`
- Creation timestamp: `2026-12-09T12:04:28.960897714Z`
- Pinned base digests:
  - `postgres:17-alpine@sha256:cc4e2396139bef278ab10859a6c70354cdf388d845381a01ca0aadce12f104c0` (PostgreSQL `17.12`, Alpine `3.25.0`, multi-arch `amd64`/`arm64`)
  - `golang:1.27.5-alpine3.25@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d` (multi-arch `amd64`/`arm64`)
- Pinned upstream sources:
  - `pgvector/pgvector` tag `v1.0.0` (`5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc`, PostgreSQL License)
  - `tianon/gosu` tag `1.20` (`29b939aa5bd4dc588af765b8248f6e39150d2565`, Apache-2.0 standalone CLI binary; earlier upstream `gosu` releases carried GPL-3.0, and base Alpine/PostgreSQL container redistribution obligations remain subject to pre-distribution license review)
- Unfiltered Trivy `0.77.0` scan result (`.local/security/alpine-hardened.json`):
  - Critical: **0** (0 fixable)
  - High: **0** (0 fixable)
  - Medium: **0**
  - Low: **0**
  - Unknown: **1** (`CVE-2026-39824` / `GO-2026-5024`, `golang.org/x/sys` `v0.1.0` -> `0.44.0`, `NewNTUnicodeString` in `golang.org/x/sys/windows`, Windows-only API unused on Linux containers; no Critical/High risk exception required).
- Maintenance & update responsibility: Project-maintained multi-stage `Dockerfile` in `infrastructure/postgres/Dockerfile`; rebuild and rescan whenever `postgres:17-alpine`, `golang`, `pgvector`, or `gosu` security updates ship.

## 5. Development-data protection, migration, and rollback procedure

- **Existing development volume (`ei_postgres_data`)**: Left completely untouched and unmounted from the Alpine image during this stage. The running development container (`engineering-intelligence-postgres-1`, `pgvector/pgvector:1.0.0-pg17-trixie@sha256:5b07d56d...`) remains healthy with `datcollate=en_US.utf8`, `datcollversion=2.41` (glibc), `vector 1.0.0`, and `20261208180000_infra_heartbeat`.
- **Empirical collation finding**: Mounting a synthetic Trixie-initialized volume directly into the Alpine (`musl`) container produced `WARNING: database "engineering_intelligence" has no actual collation version, but a version was recorded` because `musl` does not expose glibc `2.41` collation versions. Fresh Alpine initialization and synthetic Trixie-dump -> Alpine-restore produced **zero collation warnings** (`datcollversion` empty) and verified `vector 1.0.0` queries (`[3,0,0] <=> [1,0,0]`).
- **Owner-approved migration procedure** (execute only after owner approval before switching the live development container):
  1. Create a verified backup: `pnpm infra:backup` (produces `.local/backups/engineering-intelligence-<timestamp>.dump`).
  2. Stop the current Trixie container without deleting `ei_postgres_data`: `pnpm infra:down`.
  3. Preserve `ei_postgres_data` as a rollback snapshot; either rename/use a fresh volume or confirm `ei_postgres_data` contains only disposable local dev data before removing it after backup verification.
  4. Start the new Alpine container on a fresh volume (`pnpm infra:up`), deploy Prisma migrations (`pnpm db:migrate:deploy`), and restore user data (`pg_restore --data-only --disable-triggers`) or restore into a clean DB and rerun `20-infra-init.sh`.
- **Rollback procedure**: Point `compose.yaml` back to `pgvector/pgvector:1.0.0-pg17-trixie@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061` and run `pnpm infra:up` against the untouched `ei_postgres_data` volume.

## 6. Container publication policy status

**Container security gate: PASS** for fresh builds (`compose.yaml` / `compose.test.yaml` using `infrastructure/postgres/Dockerfile`): **0 Critical, 0 High, 0 Medium, 0 Low** (1 `UNKNOWN` Windows-only advisory `CVE-2026-39824` documented above). Switching the owner's live pre-existing `ei_postgres_data` volume to Alpine requires executing the approved dump-and-restore migration procedure above.
