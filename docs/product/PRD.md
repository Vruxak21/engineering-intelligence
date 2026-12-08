# Product requirements
Status: agreed direction; detailed acceptance criteria and version boundaries require task-level approval.

## Goals
Connect private/public repositories and local projects; answer evidence-backed questions about code, history, features, requirements and decisions; keep knowledge current; expose scoped context via MCP. Local-first web app, team self-hosting later; desktop packaging optional. No monetization objective.

## Functional modules
| ID | Module | Behavior and acceptance direction |
|---|---|---|
| M01 | Ingestion | Public/private GitHub, local Git, ZIP; progress, exclusions, deletion. ZIP lacking Git metadata has no history. |
| M02 | Code intelligence | Parse symbols/imports; exact and semantic retrieval with file/line references. |
| M03 | AI Q&A | Scoped chat, streaming, citations, uncertainty; verify references. |
| M04 | Git history | Reachable commits, diffs, deleted/renamed files, historical lookup. |
| M05 | Branches | Discover refs, select revision, compare using merge base where appropriate. |
| M06 | Sync | Poll remote refs locally; optional reachable webhook; incremental atomic index publication. |
| M07 | Documentation | Generate project/feature docs with supporting revisions, mark stale when affected. |
| M08 | Feature intelligence | Map business features to code, tests, decisions; editable inferred links. |
| M09 | Meetings | Local transcription/import, timestamps, consent, search and extraction. |
| M10 | Decisions | Proposed/accepted/inferred/superseded records with evidence. |
| M11 | Requirements | Approved criteria, implementation evidence, test/human verification distinguished. |
| M12 | Knowledge graph | Versioned entities/edges with provenance; PostgreSQL initially. |
| M13 | Workspaces | Shared project access; repository and meeting permissions enforced before retrieval. |
| M14 | Onboarding | Source-backed walkthroughs, setup and handover guides. |
| M15 | Reports | Changes, requirements, decisions, freshness; Markdown/PDF export later. |
| M16 | MCP | Read-only scoped project context for coding agents; authenticated shared deployments. |
| M17 | Security | Isolation, credential protection, safe ingestion, retention and deletion. |
| M18 | Connectors | GitHub first; docs/transcripts, Linear/Jira/Slack later; provider permissions/limits respected. |

## Non-goals initially
Billing, centralized inference SaaS, live meeting bots, messaging replacement, automatic code execution or remediation, desktop installers, every connector/language.

## Example journeys
Import a repo and ask which files handle loading; return actual paths, lines and indexed SHA. Compare authentication before and after a commit. Extract a meeting requirement and link candidate code, without claiming runtime correctness. Supply authorized requirements and decisions through MCP.

## Quality targets (proposed, not measured)
Citation existence 100% on fixtures; no unauthorized retrieval in tests; target Recall@10 >=90% on labeled questions; small incremental sync target within 2 minutes after detection, not including polling delay. Measure latency/memory/cost on real hardware before promising performance.
