from pathlib import Path
import sys
root = Path(__file__).resolve().parents[1]
required = ['AGENTS.md','docs/technical/GIT_WORKFLOW.md','.agents/skills/git-workflow/SKILL.md','SETUP.md','docs/product/PRD.md','docs/technical/ARCHITECTURE.md','docs/memory/STATE.md','docs/memory/HANDOFF.md','tasks/CURRENT_TASK.md','.github/copilot-instructions.md','.vscode/settings.json']
missing = [p for p in required if not (root/p).is_file()]
skills = sorted((root/'.agents/skills').glob('*/SKILL.md'))
invalid = [str(p.relative_to(root)) for p in skills if not p.read_text().startswith('---\nname: '+p.parent.name+'\ndescription: ')]
print(f'{len(skills)} skills found; missing={missing}; invalid={invalid}')
if missing or invalid or not skills: sys.exit(1)
print('Foundation structure OK. This does not verify agent discovery or application behavior.')
