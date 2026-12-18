# UI-001 final verification — supply chain, test reliability and release readiness

- **Task:** `UI-001`
- **Branch:** `feat/ui-001-design-system`
- **HEAD:** `834e0311fc9d15d7fef2dd14356a374b629d90d5` (main), remote `Vruxak21/engineering-intelligence`
- **Dates:** 14 and 18 December 2026
- **Runtime:** Node `24.24.0`, pnpm `12.26.0` (npm `11.21.3` for signature checks)
- **Git:** nothing staged, committed, pushed or merged. No Phase 04 work.
- **Revision note (18 December, blocker resolution):** sections 1, 3, 10–15, 19–26, 33, 34 and 36–41 were updated after the Prisma blocker was resolved and the outstanding runtime checks were run on the final revision. Earlier evidence is kept where it is still accurate.

## 1. Executive summary

**Verdict: READY for publication (18 December 2026).** Owner decisions recorded 18 December: visual design approved (A16), manual assistive-technology testing waived as an accepted limitation (A20), Prisma 7.9.1 + exact overrides confirmed. A36 runs at the publication checkpoint.

- **Next.js release age:** resolved by time alone. All ten Next.js 16.5.1 entries pass the unchanged 7-day policy.
- **Prisma trust policy: resolved without any exception.** The `prisma@7.10.1` CLI fails `trustPolicy: no-downgrade` (token-published, no provenance). The project now pins the trusted, attested Prisma **7.9.1** for the CLI, client and adapter, with two exact overrides, `mysql2: "3.24.4"` and `deepmerge-ts: "8.0.2"`. Those are exactly the versions Prisma 7.10.1 ships; the 7.9.1 → 7.10.1 dependency difference is only these two packages. Audit is clean. See [UI-001-prisma-trust-recommendation.md](UI-001-prisma-trust-recommendation.md).
- **Genuine fresh frozen install: PASS.** A source-only copy installed with `--frozen-lockfile` from an empty, isolated package store and metadata cache (467/467 downloaded) with every policy enabled.
- **Final-revision runs, all in that fresh copy with normal verification and no files excluded:**

| Check | Result |
|---|---|
| Condition A (no infrastructure configuration) | 119/119 ×3 |
| Condition B (unreachable configuration) | 119/119 ×3 |
| Condition C (reachable, invocation-owned PostgreSQL) | 119/119 ×3 |
| Infrastructure integration | 20/20 |
| Live Next → Fastify → PostgreSQL | healthy → database stopped → recovered, as expected |
| UI components / formal / Playwright | 31/31 / 9/9 / 17/17 |
| Production build, typecheck, lint, format, setup, audit | all exit 0 |
| Repository working tree, owner's unreachable `infra.env` | 119/119 |

## 2. Previous remediation status

[UI-001-remediation.md](UI-001-remediation.md) (14 December) resolved F-001–F-007 and is preserved unchanged.

Your reinterpretation applies from the start of this stage:

| Group | Status at start |
|---|---|
| A02 | FAIL |
| A06 | FAIL |
| A07 | NOT RUN on the final revision |
| A16 | BLOCKED |
| A20 | NOT RUN |
| A36 | NOT RUN |

## 3. Actual Git baseline

- Branch `feat/ui-001-design-system`, HEAD `834e031`, origin `github.com/Vruxak21/engineering-intelligence`.
- 0 staged. 53 changed or untracked paths at the end (50 earlier plus `packages/database/package.json`, `pnpm-workspace.yaml` and `pnpm-lock.yaml` content for the Prisma resolution).
- Lockfile `sha256 0be6a1d8…f87e5` → `2311d69b…9c4b` (Prisma resolution only; section 12).

## 4. Earlier unattributed-change review

The author of the edits found before the Phase 03.6 session (9 December, 23:41) is unknown. I don't claim one.

**Checks performed:**

- A scripted scan of the full change set against `main`:
  - external URLs (only rejected-origin test fixtures);
  - risky APIs: the only runtime `fetch` is same-origin `/api/system/status`; storage is limited to the theme and two UI preferences; there is no `eval`, `innerHTML`, beacon or WebSocket;
  - config diffs.
- A fresh-context read-only review of the whole change set.

**Findings:**

- Nothing touches `apps/api`, `apps/worker`, `packages/*`, infrastructure, migrations, `pnpm-workspace.yaml` or `.npmrc`.
- No new lifecycle scripts.
- All 184 added lockfile entries resolve by registry integrity.
- One pnpm-written `@pnpm/exe@12.26.0` `packageManagerDependencies` entry was already present at session start, from the standalone pnpm executable. It is benign; keep or drop at your discretion.

**Result:** the earlier changes are understood, within scope, covered by the tests above, and show nothing suspicious.

**Limitation:** the session-start snapshot was lost, so the draft can no longer be separated byte-for-byte from later edits.

## 5. Original frozen-install failure

**14 Dec 12:02Z, fresh source copy, no `node_modules`:** exit 1 in 5.5 s, `ERR_PNPM_LOCKFILE_RESOLUTION_VERIFICATION`.

- 10 × `MINIMUM_RELEASE_AGE_VIOLATION` (`next`, `@next/env`, 8 × `@next/swc-*` @16.5.1, published 2026-12-07 12:52:57–13:04:29Z). pnpm's cutoff is the current time minus 7 days.
- 1 × `prisma@7.10.1 [TRUST_DOWNGRADE]`.
- These entries are identical on `main`.

## 6. Effective pnpm security configuration

Read with `pnpm config get`. There are no user-level rc files.

| Setting | Effective value |
|---|---|
| `minimumReleaseAge` | 10080 (pnpm 12 default) |
| `minimumReleaseAgeStrict` | true (workspace) |
| `minimumReleaseAgeExclude` | none |
| `trustPolicy` | `no-downgrade` (default) |
| `trustPolicyExclude` | none |
| `trustPolicyIgnoreAfter` | none |
| `strictPeerDependencies` | true |
| `engineStrict` | true |
| `allowBuilds` | `@prisma/engines: true`, `prisma: false` |
| `overrides` | `effect: 3.22.1` |
| Registry | `registry.npmjs.org` |

Unchanged by this stage.

## 7. Next.js release-age verification

- **18 Dec 05:20Z, fresh source copy, pinned Node:** `pnpm install --frozen-lockfile` reported only `prisma@7.10.1` (exit 1, 10.8 s). All Next.js entries pass.
- No exclusion, time change or `referenceTime` change was used.
- An earlier accidental attempt the same morning ran in the repository with the default Node, because the scratch path no longer existed. It failed at the same policy check, before linking. The lockfile, `.modules.yaml` and package entries were verified unchanged.

## 8. Prisma publication trust investigation

| Item | Finding |
|---|---|
| Why pnpm flags it | Every stable `prisma` 7.0.0–7.9.1 has `_npmUser: GitHub Actions` with a `trustedPublisher` (OIDC) record and an SLSA attestation. 7.10.0 and 7.10.1 have `_npmUser: prismabot`, no trusted publisher and no attestation (`/-/npm/v1/attestations/prisma@7.10.1` → Not found). |
| Siblings | `@prisma/client`, `adapter-pg`, `engines`, `config`, `debug`, `fetch-engine`, `get-platform`, `driver-adapter-utils`, `client-runtime-utils` @7.10.1 all attest to `github.com/prisma/orm/.github/workflows/publish.yml`, `refs/heads/v7`, commit `97ea359250335c1a174504c9b2b7e5fe030ab937`. That is the target of upstream tag `7.10.1`. The CLI was published inside the same ~1-minute window. |
| Repository | `prisma/prisma` → `prisma/orm` (GitHub "Moved Permanently"), explaining the changed `repository.url`. |
| Release notes | GitHub release `7.10.1` (published 2026-10-19) lists a transaction fix, a shadow-database safety fix and security dependency updates. No statement about publishing was found. |
| Pattern | The v7-line CLI prerelease `7.11.0-dev.18` is also `prismabot` without attestation; all `8.x` CLI builds use GitHub Actions. Upstream has an integration tag `…-fix-prisma-publish-token`. |
| Advisories | None about the publication itself. |

**Classification:** a changed publishing identity, with missing trusted-publisher and provenance evidence for one package.

**Not found:** an integrity problem, a registry metadata error or a confirmed incident. The uncertainty is unresolved, because the CLI tarball cannot be tied cryptographically to source.

## 9. Exact provenance and signature evidence

| Field | Value |
|---|---|
| `prisma@7.10.1` tarball | `https://registry.npmjs.org/prisma/-/prisma-7.10.1.tgz` |
| Integrity (registry = lockfile) | `sha512-GoVeErHGGtsSjsflQ1r2BA3RKTXtxNraQJz8OLkLhoLr7OgCscdx4qw4WMM4HnERYc+a1cq2VnMNbep+vOjNcQ==` |
| Published | 2026-10-15T19:25:15.682Z |
| Signature key | `SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U` |

`npm audit signatures` ran in an isolated directory with `--ignore-scripts`, on 14 and 18 December:

| Tree | Registry signatures verified | Attestations verified | `prisma` CLI attested |
|---|---|---|---|
| 7.10.1 | 156/156 (0 invalid, 0 missing) | 52 | **No** |
| 7.9.1 | 158/158 | 51 | Yes |

No unverified package code was executed.

## 10. Prisma candidate comparison

| Candidate | Trust | Release age | Advisories (isolated `npm audit`) | Verdict |
|---|---|---|---|---|
| 7.10.1 (current) | Fails (CLI only) | Pass | `effect` only, already overridden → workspace audit clean | Needs an exception |
| 7.9.1 (aligned), no overrides | Pass | Pass | Adds **High** `mysql2` ≤3.23.0 (plaintext credential leak; decompression DoS) and **High** `deepmerge-ts` <8 | Rejected |
| **7.9.1 + exact overrides `mysql2` 3.24.4, `deepmerge-ts` 8.0.2** | **Pass** | **Pass** | **None** (workspace `pnpm audit` clean) | **Selected** |
| 7.0.0–7.8.0 | Pass | Pass | Older; predate the same fixes and 7.10.0's Studio loopback hardening | Rejected |
| 7.11.x / 8.x | — | — | Prerelease only / major upgrade (as of 18 Dec the npm `latest` tag is `8.0.0-rc.45`; `prev` is still 7.10.1) | Not eligible |
| `@prisma/prisma7@7.10.1` | Its own manifest passes | — | Depends on `prisma: 7.10.1` | Does not help |
| Mixed versions | Pass | — | — | Rejected (unsupported) |

## 11. Selected dependency versions

| Package | Before | After |
|---|---|---|
| `prisma` (dev) | 7.10.1 | **7.9.1** |
| `@prisma/client` | 7.10.1 | **7.9.1** |
| `@prisma/adapter-pg` | 7.10.1 | **7.9.1** |
| `pg` | 8.23.1 | 8.23.1 |
| override `effect` | 3.22.1 | 3.22.1 |
| override `mysql2` | — | **3.24.4** (exact; 7.10.1's own pin) |
| override `deepmerge-ts` | — | **8.0.2** (exact; `@prisma/config@7.10.1`'s own pin) |

**Why this is compatible.** Every other dependency and peer range of `prisma`, `@prisma/config`, `client`, `adapter-pg`, `engines`, `fetch-engine`, `get-platform`, `driver-adapter-utils`, `debug` and `client-runtime-utils` is identical between 7.9.1 and 7.10.1 (checked with `npm view`); only the engine build differs. So the selected tree is the 7.10.1 dependency set with the 7.9.1 Prisma code.

**What 7.10.x fixes this tree lacks, and the exposure** (from the upstream release notes):

| Fix | Project exposure |
|---|---|
| Nested `$transaction` options mutation (7.10.1) | None; no `$transaction` call exists. |
| Migrate refuses shadow = main database (7.10.1) | Already enforced by `packages/config` (`SHADOW_DATABASE_URL must identify a different database…`). |
| Prisma Studio origin checks (7.10.0) | Studio is not used or scripted; documented "do not run `prisma studio`" in `SECURITY.md`. |
| `prisma7.config.*` auto-discovery (7.10.0) | Not needed; scripts pass `--config prisma7.config.ts`. |
| Other client and adapter fixes | Not on current code paths. |

**Trust.** All Prisma 7.9.1 packages, the CLI included, were published by GitHub Actions with trusted publishing and attestations. The 7.9.1 tree verified 158/158 registry signatures earlier, and both override versions were part of the 156/156-verified 7.10.1 tree.

## 12. Dependency and lockfile diff

- `packages/database/package.json`: three pins 7.10.1 → 7.9.1.
- `pnpm-workspace.yaml`: two override lines added.
- `pnpm-lock.yaml`: only the Prisma family entries (7.10.1 → 7.9.1, engines-version `8.1.0-1.d1b3f37…` → `7.9.0-1.e922089…`) and the two override records changed. No unrelated package moved; `@pnpm/exe@12.26.0` is unchanged.
- **Method:** in a disposable copy, the stale 7.10.1 entries and the three importer references were removed and pnpm re-resolved only those. A full re-resolution was rejected because it drifted unrelated packages (Vite, Rolldown, `@types/node`).

## 13. Existing security-policy preservation

- Release age, strict mode, the trust policy, strict peers, engine checks, `allowBuilds` and the registry are unchanged.
- No `trustPolicyExclude` or release-age exclusion entries, no `trustPolicyIgnoreAfter`.
- The maintained tests do not disable verification.

## 14. Required trust exceptions

**None.** The exact-version proposal for `prisma@7.10.1` is withdrawn and was never applied.

## 15. Prisma generation and migration compatibility

| Check | Result |
|---|---|
| `prisma generate` (7.9.1, `--config prisma7.config.ts`) | Pass |
| `migrate deploy` of both existing migrations on fresh isolated databases (integration and condition C) | Pass |
| Schema or migration files changed | None; checksums are file-content hashes and are unchanged |
| Typecheck against the generated client | Pass |
| Owner's development database | Not touched; it was stopped throughout. `prisma migrate status` against it on first use is recommended. |

## 16. API lifecycle timing diagnosis

Measured with `API_PORT=0`, 5 runs each:

| Phase | Lockfile failing policy (repo) | Lockfile passing policy (diagnostic copy) |
|---|---|---|
| `pnpm dev:api` total | 3.65–5.31 s | 0.32–0.33 s |
| `pnpm exec node -e 0` (pnpm only) | 3.62–3.98 s | 0.28 s |
| `pnpm --filter @local/worker run build` | (hook timeout at 10 s under load) | 0.68–1.25 s |
| API launcher alone (`node scripts/api.mjs`) | 0.02 s | 0.02 s |
| API startup to `listening`, no infra config | — | 0.57 s |
| API startup with an unreachable `infra.env` | — | **never listened within 12 s** |

**Two separate causes:**

1. **Package-manager overhead.** pnpm re-attempts an install before every script while the lockfile fails policy.
2. **A genuine isolation defect.** The F-001 analogue for the API: `scripts/api.mjs` loads `../.local/infra.env`, and with an unreachable database configured the dev API waits before listening. In the policy-passing copy this failed the same 2 tests on every run under condition B (6/6 runs).

## 17. Targeted test-harness correction

**`tests/api-lifecycle.test.ts`.** The seven `pnpm dev:api` cases now run in a test-owned temporary workspace:

- It contains copies of `package.json`, `pnpm-workspace.yaml`, `apps/api/package.json` and `scripts/api.mjs`. The launcher is copied because Node resolves a linked entry script to its real path.
- `apps/api/src` is linked, so the real code runs.
- The test asserts there is no `.local/infra.env` or `.env`.
- The launcher environment has database URLs stripped.

Unchanged: the real `pnpm dev:api` launch path, every 5 s exit, startup, hot-reload and SIGTERM deadline, and every assertion. The direct-spawn readiness/SIGTERM test (1.5 s shutdown bound) is untouched.

Disclosure: the temporary workspace has no lockfile, so pnpm has nothing to verify there (0.35 s per launch). That matches the measured 0.28 s overhead with verification enabled on a passing lockfile.

**`tests/lifecycle.test.ts`.** Only the `beforeAll` worker build (a pnpm build step, not an application contract) gets an explicit 30 s hook timeout, with the measured justification in a comment. No global Vitest timeout was changed.

## 18. Repeated lifecycle verification

Every attempt is listed; none is omitted.

| Attempt set | Code | Result |
|---|---|---|
| Diagnostic copy, policy passing, before correction — A `api-lifecycle` alone ×3 | old | 8/8 ×3 (3.6–4.8 s) |
| … A full ×3 | old | 119/119 ×3 |
| … B `api-lifecycle` alone ×3 | old | **2 failed / 6 passed ×3** (occupied port, hot reload) |
| … B full ×3 | old | **117/119 ×3** |
| Diagnostic copy, after correction — A full ×3 | new | 119/119 ×3 (6.8 s) |
| … B `api-lifecycle` alone ×3 | new | 8/8 ×3 (4.0–4.3 s) |
| … B full ×3 | new | 119/119 ×3 |
| Repo, policy failing, owner's unreachable `infra.env`, `api-lifecycle` alone ×3 | new | 8/8 ×3 (~4 s) |
| Repo, before the hook timeout — full ×1 | new | 114 passed, 5 skipped (worker `beforeAll` hit 10 s) |
| Repo, after the hook timeout — full ×2 | final | **119/119 ×2** (8.9 s, 6.6 s) |

## 19. Full condition A results

**PASS, final revision:** 119/119 ×3, exit 0, in the fresh frozen-install copy with no `.local` directory and normal verification (18 December, after the 07:13Z fresh install). The earlier diagnostic-copy runs (section 18) remain as history.

## 20. Full condition B results

**PASS, final revision:**

- 119/119 ×3 in the fresh copy, with a synthetic `.local/infra.env` pointing all four database URLs at a closed loopback port.
- 119/119 in the repository working tree with your actual unreachable `infra.env`.

## 21. Full condition C results

**PASS, final revision:** 119/119 ×3.

- An invocation-owned PostgreSQL from `compose.yaml` + `compose.test.yaml`, under its own project name `ei-final-<random>`, on a random loopback port with generated credentials.
- Migrated with `pnpm db:migrate:deploy` (Prisma 7.9.1), and exposed to the suite through the copy's own `.local/infra.env`.
- Removed afterwards with `down -v --remove-orphans` (exit 0), along with the copy's `.local` directory.
- No resource of yours was touched. Because `compose.yaml` pins `name: engineering-intelligence`, the explicit `-p` was essential.

## 22. Genuine fresh frozen installation

**PASS.**

- A source-only copy of the final working tree (no `node_modules`, `.env`, `.local`, `.next`, build output or generated client).
- `pnpm install --frozen-lockfile --store-dir <empty> --cache-dir <empty>`, run at 07:13Z: exit 0 in 7 m 53 s.
- `467 downloaded, 0 reused`. "Lockfile passes supply-chain policies".
- `@prisma/engines@7.9.1` was built (only allowed build). Postinstall generated the 7.9.1 client.
- Lockfile hash unchanged by the install.

## 23. Package-store and cache usage

The final fresh install used an **empty isolated store and metadata cache**, so it is cache-free. Earlier attempts and the repository install used the shared store. No prepared `node_modules` was copied anywhere.

## 24. Complete automated test results

Final revision, fresh copy, 18 December:

| Check | Result |
|---|---|
| `pnpm build` (production; web, API, worker) | exit 0 |
| Formatting / ESLint / `pnpm typecheck` | exit 0 |
| `check_setup.py` | exit 0 |
| `pnpm audit --audit-level low` | no known vulnerabilities |
| Unit/adapter, conditions A, B and C | 119/119 ×3 each |
| UI | 31/31 |
| Formal | 9/9 |
| Playwright | 17/17 |
| Integration | 20/20 |

Repository working tree: unit 119/119, format exit 0, setup exit 0.

## 25. Integration and live status results

**Integration: PASS, 20/20** on the final revision. Run in the fresh copy after `pnpm build`; its own Compose project was removed.

`pnpm test:integration` needs a prior build: without it the two `compiled=true` drain cases fail with "Worker exited before readiness". That happened once, in an unbuilt candidate copy, and is now documented in `TESTING.md` and `SETUP.md`.

**Live: PASS.** Built API, worker and web against the condition C database:

| Step | Overall | Core | Database / pgvector / queue / worker | HTTP |
|---|---|---|---|---|
| Healthy | available | ready | ready | 200 |
| Database container stopped | **unavailable** (no all-clear) | not ready | unavailable | 200 |
| Database restarted | available | ready | ready (worker reconnected) | 200 |

Ollama correctly showed as optional and unavailable. `/`, `/status` and `/settings` all returned 200. Every process stopped cleanly with `status: ok`.

## 26. Build independence

**Sentinel build on the final revision:** `API_ORIGIN=http://127.0.0.1:39871 pnpm --filter @local/web run build`, exit 0.

- The sentinel origin appears in **0 of 21** `.next/static` files and in no server output; the origin is read at runtime.
- A broader pattern matched one static file, but only on the Unicode range `\u3001` in a regex. That is a false positive.
- The network-denied build was last run on 14 December. The dependency change does not affect the web bundle.

## 27. Contrast margin refinement

**Change:** dark `--input` raised from `oklch(0.49 0.013 255)` to `oklch(0.52 0.013 255)` (`#5c6168` → `#646970`). The token is used only for `border-input` and never sits behind text.

**Dark secondary-action boundary:** 3.0049:1 → **3.42:1**.

**Matrix:** 522/522 pairs, 0 failures.

The lowest margin is now 3.09:1, the light auto-refresh switch border. That is a light-theme token and was not approved for change.

Affected dark screenshots refreshed: 02, 04 and 06-dark.

## 28. Cancellation semantics

| Situation | Before | After |
|---|---|---|
| Caller aborts | Snapshot with `timeout` | No snapshot: `AbortError`; the route answers an empty `no-store` `499` |
| Deadline | `timeout` | `timeout` (unchanged, ~4000 ms) |
| Health timeout or unreachable, readiness valid | `inconsistent_response` | `timeout` / `unreachable`, `apiProcess: available`, `unknown` (unverified) |
| Health error or invalid body, readiness valid | `inconsistent_response`, `apiProcess: unavailable` | `inconsistent_response`, `apiProcess: available` (review M2) |
| Superseded browser request | Ignored | Ignored, with a regression test |

Bounded bodies, the 60 s lease and the other safeguards are unchanged and still covered by tests.

## 29. Existing accessibility verification

- Axe found 0 violations in the remediation spec states.
- Keyboard, focus-ring, target-size and reflow tests pass.
- New: the theme radio group keeps exactly one Tab stop even when the stored theme value is unknown (review L6). The test fails without the fix.

## 30. Manual assistive-technology results

**NOT RUN.** I cannot genuinely perform a VoiceOver listening pass, and automated accessibility-tree checks are no substitute.

A focused VoiceOver procedure is provided in `docs/design/reviews/UI-001/phase-03.6/OWNER-REVIEW-CHECKLIST.md`. Windows forced colours, NVDA, JAWS and touch devices are also NOT RUN.

## 31. Updated visual artifacts

Refreshed: `02-desktop-overview-dark.png`, `04-desktop-status-dark.png` and `06-desktop-coming-next-expanded-dark.png` in `docs/design/reviews/UI-001/phase-03.6/`. The other captures are unchanged. A new `OWNER-REVIEW-CHECKLIST.md` was added.

## 32. Owner visual approval status

**APPROVED by the owner on 18 December 2026** (recorded in the session; checklist decision record updated). No agent approval was substituted.

## 33. Security and dependency audit

- `pnpm audit --audit-level low`: no known vulnerabilities (repository and fresh copy).
- The frozen install passes the trust policy, so there is no longer a trust failure to weigh against the audit.
- The isolated npm audits are in section 10.

## 34. Secret scan results and triage

- **`gitleaks git --redact`:** no leaks (exit 0).
- **`gitleaks dir` on the 169 intended publication files only** (copied to a separate directory, so ignored files are excluded): exit 1 with 13 `sourcegraph-access-token` matches in `UI-001-final-verification`, `-plan`, `-remediation` and `-testing` reports.
  - 12 are this repository's commit IDs, each confirmed with `git cat-file -t` as `commit`.
  - The 13th is upstream Prisma's public release commit `97ea3592…` (section 8).
  - All are false positives. No rule was suppressed, and values were checked without printing them.
- Ignored `.next` keys and local credentials were excluded and are not reported.
- `git diff --check`: clean.

## 35. Focused final review

A fresh-context subagent, the same model and **not independent human sign-off**, reviewed the full change set read-only. It found nothing suspicious or out of scope, and no High issues.

**Fixed:**

- **M1:** E2E servers inherited a developer's `API_ORIGIN`. They now strip it. Verified 17/17 with `API_ORIGIN=http://127.0.0.1:1` exported.
- **M2:** inconsistent `apiProcess` between the two health-failure branches.
- **L6:** the theme radio group could lose its Tab stop.
- **L9:** the formal spec's server wait loop spun on non-OK responses and never failed.

**Noted, not changed (Low):**

- `localhost` is allowed as an origin, so an `/etc/hosts` override could point it off-loopback.
- The future-skew tolerance can stretch the lease to 65 s.
- After choosing a link in the mobile drawer, focus returns to the menu trigger.
- The `existsSync` assertions document intent but cannot fail.

## 36. Reconciled acceptance matrix

| Group | Status | Basis |
|---|---|---|
| A01 Source matches branch and revision | PASS | Section 3. Unattributed draft reviewed (section 4). |
| A02 Frozen install and build | **PASS** | Cache-free fresh frozen install, every policy on (section 22); production build exit 0. |
| A03 No infrastructure calls in build | PASS | Sentinel 0/21 on the final revision; network-denied build 14 Dec. |
| A04 Typecheck, lint, format, setup | PASS | Section 24. |
| A05 Ordinary suite without infrastructure | PASS | Condition A 119/119 ×3, final revision. |
| A06 Complete suite, unreachable config | PASS | Condition B 119/119 ×3 plus repository run. |
| A07 Complete suite, reachable isolated database | **PASS** | Condition C 119/119 ×3 (section 21). |
| A08–A15 | PASS | Playwright 17/17, final revision. |
| A16 Visual sign-off | **PASS** | Owner approved 18 Dec 2026. |
| A17–A19 | PASS | Axe 0; contrast 522/522. |
| A20 Manual assistive technology | **ACCEPTED LIMITATION** | Not performed; owner waived 18 Dec 2026. VoiceOver, NVDA, JAWS, forced colours and touch remain unverified. |
| A21–A24 | PASS | Adapter suites; cancellation (section 28). |
| A25 Optional worker | PASS | Live worker reconnect after a database restart (section 25). |
| A26–A27 Real HTTP and live Alpine | PASS | Live run on the final revision (section 25). |
| A28–A29 | PASS | Same-origin only; sentinel 0/21. |
| A30 Formal and process | PASS | Formal 9/9. |
| A31 Integration | **PASS** | 20/20 on the final revision. |
| A32 Audit, licence, zero cost | PASS | Audit clean; Prisma stays Apache-2.0; no paid service. |
| A33 Secrets, Git, CI | PASS | Section 34; CI inactive. |
| A34 Portable docs | PASS | Relative links. |
| A35 Render-boundary fallback | PASS | Unchanged. |
| A36 Fresh remote clone and staged scan | Publication checkpoint | Authorized 18 Dec; results recorded in the PR and the completion record. |
| A37 Contradictory data never all-clear | PASS | Tests plus live database-stopped state. |

**37 groups: 35 PASS, 1 ACCEPTED LIMITATION (A20, owner waiver), A36 at the publication checkpoint. 0 FAIL, 0 BLOCKED.**

## 37. Remaining publication blockers

None. A36 (staged secret scan and fresh remote-clone verification) is performed at the authorized publication checkpoint.

## 38. Required owner decisions

All recorded on 18 December 2026:

1. Visual approval: **approved**.
2. Manual assistive technology: **waived**; VoiceOver, NVDA, JAWS, Windows forced colours and real touch devices are recorded as unverified limitations.
3. Prisma 7.9.1 with exact `mysql2`/`deepmerge-ts` overrides: **confirmed**.
4. Publication (commit, push, remote-clone verification, PR, merge, main synchronization, completion marking): **authorized**, conditional on all criteria passing.

`@pnpm/exe` entry: kept.

## 39. Zero-cost compliance

No paid service, cloud API or new package (the overrides pin existing transitive packages). Only public npm registry and GitHub metadata were queried. Docker Desktop was started for the database checks and quit afterwards.

## 40. Git and CI status

Branch `feat/ui-001-design-system` at `834e031`; 53 uncommitted paths; nothing staged. Hosted CI is inactive (`quality.yml.disabled`).

## 41. Publication-readiness verdict

**READY.** Every mandatory acceptance group passes or carries an explicit owner-accepted limitation (A20). Publication proceeds under the owner's 18 December authorization.

**Accepted limitations:**

- Manual screen-reader testing, forced colours, NVDA, JAWS and touch devices: not performed.
- Prisma 7.9.1 lacks the 7.10.x code fixes listed in section 11; do not run `prisma studio`.
- The network-denied build was not repeated on the final revision.
- The scratch-area loss affects only the 14 December evidence history.

## Publication record

Recorded in the follow-up completion change, 18 December 2026.

| Item | Value |
|---|---|
| Feature branch | `feat/ui-001-design-system` (kept on the remote) |
| Implementation commit | `a2d319edb131e75269505663370a376f071502a5` |
| Pull request | [#4](https://github.com/Vruxak21/engineering-intelligence/pull/4) |
| Merge | Squash, `f291e6dfedc34e0cd947eebf80f75015b25ee47c` |
| `main` synchronization | Local `main` = `origin/main` = `f291e6dfedc34e0cd947eebf80f75015b25ee47c`; tree identical to the implementation commit |
| A36 staged scan | 169 named paths staged; `gitleaks git --staged`: 13 commit-ID false positives only; `git diff --cached --check` clean |
| A36 fresh remote clone | Clone of the pushed branch at `a2d319e`: frozen install passes all policies (shared store), build, format, lint, typecheck, setup, audit, unit 119/119, UI 31/31, formal 9/9, Playwright 17/17 |
| Branch protection / CI | None on `main`; hosted CI inactive by policy |
| Authentication | First push was rejected (active GitHub CLI account lacked access); with the owner's approval the CLI was switched to the repository owner's account for publication and switched back afterwards |
