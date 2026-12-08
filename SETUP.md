# Install the foundation
1. Extract this archive into a new project directory (or inspect and merge into an existing one without overwriting files).
2. Open that folder as the workspace in VS Code. Install GitHub Copilot and/or official Codex extension; sign in using existing account access. Use local workspace sessions, not cloud agents, for local hardware testing.
3. Run `git init` only if not already a repository. Run `python3 scripts/check_setup.py` and inspect `git status --short`.
4. Review AGENTS.md, PRD, architecture, memory and ADRs. Confirm assistant discovery of AGENTS.md and skills in a fresh session. In VS Code use Chat: Open Customizations; in Codex inspect available skills. If discovery differs, explicitly reference skill file. Do not duplicate skills blindly.
5. Keep terminal approval prompts enabled; disable blanket auto-approval. Use restricted/workspace-only permissions where offered. No MCP servers required for initial setup. Do not share private imported code with external coding providers without authorization.
6. Stop here. No package installation, scaffolding, database migration or implementation until the first plan is approved.

Optional after reviewing: commit the setup files yourself. Never commit secrets or user-imported data. Choose a project name and finalize a compatible license before public release.
