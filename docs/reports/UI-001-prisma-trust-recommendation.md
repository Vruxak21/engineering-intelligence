# Prisma supply-chain resolution: `prisma@7.10.1` trust downgrade

- Status: **RESOLVED WITHOUT AN EXCEPTION (18 December 2026, working tree, uncommitted).** The project now pins Prisma 7.9.1 (all packages trusted and attested) with two exact transitive overrides, `mysql2: "3.24.4"` and `deepmerge-ts: "8.0.2"`. These are the exact versions Prisma itself ships in 7.10.1. The exact-version `trustPolicyExclude` proposal below is **withdrawn**; no exception was ever applied.
- Prepared: 14 December 2026; registry checks repeated 18 December 2026. Evidence: [UI-001-final-verification.md](UI-001-final-verification.md), sections 8–15 and 22.

## Selected resolution

| Item | Value |
|---|---|
| `prisma`, `@prisma/client`, `@prisma/adapter-pg` | `7.9.1` (aligned) |
| Overrides (`pnpm-workspace.yaml`) | `effect: "3.22.1"` (existing), `mysql2: "3.24.4"`, `deepmerge-ts: "8.0.2"` (new, exact) |
| Why these versions are safe | `prisma@7.10.1` depends on `mysql2` 3.24.4 and `@prisma/config@7.10.1` on `deepmerge-ts` 8.0.2. The 7.9.1 → 7.10.1 dependency changes are exactly these two packages (all other dependency ranges are identical). Both versions were in the signature-verified 7.10.1 tree. |
| Lockfile change | Only the Prisma family entries 7.10.1 → 7.9.1 and the two override records. No unrelated package moved; the `@pnpm/exe` entry is unchanged. |
| Policies | Frozen install passes release age, strict mode, `trustPolicy: no-downgrade`, strict peers and engines. No exclusions, no `trustPolicyIgnoreAfter`, registry unchanged. |
| Audit | `pnpm audit --audit-level low`: no known vulnerabilities. |
| Compatibility | `prisma generate` with the explicit `--config prisma7.config.ts`, both migrations applied by the 7.9.1 CLI, integration 20/20, conditions A/B/C, typecheck and production build (see the final verification report). No schema or migration file changed. |

**What 7.9.1 does not have from 7.10.x, and why it does not affect this project:**

| 7.10.x code fix | Project exposure |
|---|---|
| Nested `$transaction` options mutation (7.10.1) | None: the project does not call `$transaction`. |
| Migrate refuses a shadow database equal to the main database (7.10.1) | Already enforced by the project's configuration schema (`SHADOW_DATABASE_URL must identify a different database from MIGRATION_DATABASE_URL`, `packages/config`). |
| Prisma Studio origin checks (7.10.0) | Studio is not used or scripted. Do not run `prisma studio` until the upgrade. |
| Automatic `prisma7.config.*` discovery (7.10.0) | Not needed: every script passes `--config prisma7.config.ts` explicitly. |
| Other client and adapter fixes (P2002 metadata, batched `findUniqueOrThrow`, Neon, MariaDB, SQLite) | Not used by the current code paths. |

**Revisit when** a stable Prisma 7 (or the next adopted major) CLI is published with trusted publishing again. Then return to aligned upstream versions and drop the two overrides.

The original analysis follows for the record.

## Affected package

| Field | Value |
|---|---|
| Package | `prisma` (the Prisma ORM command-line tool; a `devDependency` of `packages/database`, not shipped in the application runtime) |
| Version | `7.10.1` (already on `main` at `834e0311fc9d15d7fef2dd14356a374b629d90d5`) |
| Published | 2026-10-15T19:25:15.682Z |
| Tarball | `https://registry.npmjs.org/prisma/-/prisma-7.10.1.tgz` |
| Integrity (registry = lockfile) | `sha512-GoVeErHGGtsSjsflQ1r2BA3RKTXtxNraQJz8OLkLhoLr7OgCscdx4qw4WMM4HnERYc+a1cq2VnMNbep+vOjNcQ==` |
| Install script | `preinstall` is present but blocked by the existing `allowBuilds: prisma: false` |

## Policy failure

pnpm 12.26.0 `trustPolicy: no-downgrade` reports `TRUST_DOWNGRADE` ("High-risk trust downgrade … possible package takeover").

The reason: every stable `prisma` 7.x release up to 7.9.1 was published by **GitHub Actions** through npm trusted publishing (an OIDC configuration record and an SLSA provenance attestation). `7.10.0` and `7.10.1` were published by the **`prismabot`** npm account with no trusted-publisher record and **no provenance attestation** (`/-/npm/v1/attestations/prisma@7.10.1` returns "Not found").

## Evidence

**Supporting normal upstream publication:**

1. **Registry signature verified.** `npm audit signatures` (npm 11.21.3, isolated directory, install scripts disabled; repeated on 18 December) verified the registry signature for all 156 packages in a `prisma@7.10.1` + `@prisma/client@7.10.1` + `@prisma/adapter-pg@7.10.1` tree. No signature was invalid or missing.
2. **Same release run, same commit.** Every sibling 7.10.1 package has a verified SLSA provenance attestation from `github.com/prisma/orm/.github/workflows/publish.yml`, ref `refs/heads/v7`, commit `97ea359250335c1a174504c9b2b7e5fe030ab937`. That is the commit the upstream tag `7.10.1` points to. The siblings checked were `@prisma/client`, `@prisma/adapter-pg`, `@prisma/engines`, `@prisma/config`, `@prisma/debug`, `@prisma/fetch-engine`, `@prisma/get-platform`, `@prisma/driver-adapter-utils` and `@prisma/client-runtime-utils`. The CLI was published inside the same ~1-minute window (19:24:19–19:25:15Z).
3. **Upstream release notes.** The official GitHub release `7.10.1` (prisma/orm, published 2026-10-19) describes this as a patch release. It fixes a nested-transaction bug and a shadow-database safety issue, and it updates dependencies with security advisories (`mysql2`, `fast-uri`, `deepmerge-ts`, `mariadb`, `source-map-js`).
4. **Repository rename explains the new URL.** The upstream repository moved from `prisma/prisma` to `prisma/orm`; the GitHub API returns "Moved Permanently". That explains the changed `repository.url` in the 7.10.1 manifest.
5. **Publishing-path change was in progress.** Upstream published an integration build of the companion package `@prisma/prisma7` named `7.10.0-integration-fix-prisma-publish-token.1`. This suggests work on how the unscoped `prisma` package is published. The package's maintainer list contains only `prismabot`.
6. **The v7 line keeps using the token path.** As of 18 December 2026 no newer stable Prisma 7 release exists (7.10.1 is still the newest). The v7-line CLI prerelease `7.11.0-dev.18` (10 December) was also published by `prismabot` without attestation, while its sibling packages and every `8.x` CLI build were published by GitHub Actions with attestations. This consistent pattern fits a publishing-path change for the unscoped v7 CLI rather than a one-off event.
7. **No advisory.** No security advisory or incident report concerning `prisma@7.10.x` publication was found in the npm audit data or the upstream release notes reviewed.

**Limitations and contradicting evidence:**

- **The 7.10.1 CLI tarball cannot be cryptographically tied to source.** A registry signature proves the registry served what was published under the account; it does not prove which source built it.
- **No official upstream statement was found** that explains why the unscoped CLI lost trusted publishing.
- **The tarball was not rebuilt from source and compared.**

**Classification:** changed publishing identity, missing provenance and trusted-publisher evidence for one package. There is **no** detected integrity problem, registry metadata error or confirmed security incident. The remaining uncertainty is unresolved.

## Alternatives considered

| Option | Trust policy | Release age | Advisories (npm audit of an isolated tree) | Verdict |
|---|---|---|---|---|
| Keep 7.10.1 (current) | **Fails** (CLI only) | Passes | Only `effect` ≤3.22.0, already overridden to 3.22.1 in the workspace → workspace `pnpm audit` clean | Needs the exception below |
| 7.9.1, all four packages aligned | Passes (all attested) | Passes | **Two extra High advisories:** `mysql2` ≤3.23.0 (plaintext-credential leak; decompression-bomb DoS) and `deepmerge-ts` <8 (stack exhaustion), plus `effect` | Rejected without overrides. **Selected with the two exact overrides** (18 December, evaluated on owner instruction); see above. |
| 7.0.0–7.8.0 | Passes | Passes | Older still; predate the same fixes and 7.10.0's Prisma Studio loopback-binding hardening | Rejected |
| 7.11.x / 8.x | n/a | n/a | Only `-dev`/`-rc` prereleases exist | Not eligible (prerelease; 8.x is a major upgrade) |
| `@prisma/prisma7@7.10.1` (attested companion package) | Its own manifest passes, but it depends on `prisma: 7.10.1` | n/a | Same | Does not avoid the flagged tarball |
| Mixed versions (CLI 7.9.1, client/adapter 7.10.1) | Would pass | Passes | Mixed | Rejected. Unsupported CLI/client/engine mismatch. |

## Withdrawn proposal: exact-version exception

Not applied and no longer proposed. Kept for the record.

Add exactly this to `pnpm-workspace.yaml`:

```yaml
trustPolicyExclude:
  - "prisma@7.10.1"
```

The exception must:

- cover one exact version only, with no package-name wildcard;
- keep `trustPolicy: no-downgrade` globally;
- not use `trustPolicyIgnoreAfter`;
- leave `minimumReleaseAge` and `minimumReleaseAgeStrict` unchanged;
- leave the registry unchanged.

The existing `allowBuilds: prisma: false` stays, so the CLI's `preinstall` script still does not run.

**Security trade-off.** The exception accepts one development-time CLI tarball without provenance, in exchange for keeping the attested 7.10.1 runtime packages and avoiding two known High advisories. The CLI runs only in development and migration tooling (`prisma generate` and `migrate`), not in the web, API or worker runtime. It does, however, run with access to the migration database credentials, so its integrity matters.

## Reassessment and removal

Remove the exception, and re-run the frozen install without it, when any of the following happens:

- A later stable Prisma 7 release, or the release the project moves to, is published with GitHub Actions trusted publishing.
- Upstream republishes or attests 7.10.x.
- The project upgrades Prisma.

Reassess immediately if:

- any advisory, yank or deprecation is issued for `prisma@7.10.1`;
- its registry integrity changes;
- upstream reports a publishing incident.

No owner decision on the exception is needed any more.
