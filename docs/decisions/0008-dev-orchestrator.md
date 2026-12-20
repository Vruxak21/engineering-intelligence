# ADR 0008 — One-command development orchestrator

Status: accepted (plan approved by the owner with the recommended answers).

## Context

A working local stack needs several commands in order: start Docker, optionally start Ollama, `pnpm infra:up`, `pnpm db:migrate:deploy`, then the worker, API and web. Running them by hand is slow and easy to get wrong. Stopping them is just as error-prone.

ADR 0004 says: "keep worker lifecycle supervision in the application process; do not add a package-manager supervisor solely to normalize signal status."

## Decision

- Add `pnpm dev:up`, `dev:down`, `dev:status` and `dev:logs`, implemented by `scripts/dev.mjs` (side-effect wiring) and `scripts/dev-lib.mjs` (logic behind an injected dependency object, unit-tested with fakes). No new dependencies.
- It is a development-only convenience. It starts each app through its existing `dev` script, in its own process group, and stops it with SIGTERM to that group; SIGKILL follows only after a grace period (8 s for web and API, 10 s for the worker) or on a second Ctrl+C. On Windows it uses `taskkill /T`, then `/F`. The apps keep their own lifecycle, shutdown deadlines and exit codes. This is consistent with ADR 0004: the orchestrator does not change or normalize app signal handling, and production (`start:*`) is unaffected.
- `pnpm dev` and every existing script stay unchanged.
- Ownership is explicit. `.local/dev/state.json` records what this tool started (Docker, Ollama, PostgreSQL, each app and `ollama serve` with pid, start time, command and a stable command suffix), plus the session's Compose project and web/API ports. Teardown stops only what was recorded as started by `dev:up`. A pid is signalled only while it is alive, its start time is unchanged and its command still ends with the recorded suffix (`--filter @local/<app> run dev`, or `serve`). The suffix, not the whole command, is compared because pnpm's shell wrapper `exec`s the real binary under the same pid. Nothing is stopped by port or by name.
- pnpm 12 runs each app script in its own process group and kills those groups if pnpm dies (verified: SIGKILL of the pnpm leader freed the app's port). The orchestrator therefore signals the pnpm leader's group and relies on pnpm to stop the script groups; it does not signal groups whose leader has exited.
- A forced stop (second Ctrl+C) kills the app groups and keeps the records of PostgreSQL and `ollama serve` that `dev:up` started, so `dev:down` can still stop them. SIGHUP (terminal closed) is handled like Ctrl+C.
- Compose project: every compose call passes `-p <project>`. The project is `engineering-intelligence` (matching `name:` in `compose.yaml`, so existing containers and volumes are unchanged) unless `EI_COMPOSE_PROJECT` selects `engineering-intelligence-<suffix>`. A newly generated `.local/infra.env` records the project, and the checkout keeps using it; a contradicting `EI_COMPOSE_PROJECT` is refused. A checkout without `infra.env` refuses to generate credentials when the selected project already has containers, which belong to another checkout. Teardown uses the project recorded in the session state.
- Safety limits: teardown uses `compose stop postgres`, never `down -v`, `--remove-orphans` or volume removal; never `migrate reset` or `migrate dev`; never sudo; no automatic model pulls; Ollama only on loopback (the desktop app for port 11434, `ollama serve` with `OLLAMA_HOST` for any other loopback port). The Ollama app and Docker Desktop are only asked to quit (`--quit-ollama`, `--quit-docker`); if they decline, a warning is printed and nothing is killed.
- `scripts/infra.mjs` shares the project selection (`scripts/compose-project.mjs`) and the foreign-container refusal.

## Consequences

One command starts and stops the stack, and failures roll back only what that run started. Docker Desktop and the Ollama app are left running unless the owner asks to quit them. macOS is the verified platform; Linux and Windows paths are best effort. The orchestrator adds a second way to run the apps, so changes to app `dev` scripts or readiness signals (`/health`, `/ready`, the worker `ready` event) must be reflected in `scripts/dev-lib.mjs` and its tests.
