import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activeSkillText, listWorkspaceSkills } from '../skills.ts'
import { toolInventoryText } from '../tool-inventory.ts'
import { ToolState } from '../tool-state.ts'

const root = mkdtempSync(join(tmpdir(), 'z1-cli-skills-'))
const home = join(root, 'home')
const workspace = join(root, 'workspace')
process.env['HOME'] = home
process.env['Z1_TOOLS_FILE'] = join(root, 'tools.json')
process.env['Z1_SKILLS_FILE'] = join(root, 'skills.json')
delete process.env['Z1_TRUST_CONFIG']

function skill(root: string, name: string, requirements?: string): void {
  const dir = join(root, '.z1', 'skills', name)
  mkdirSync(dir, { recursive: true })
  const requires = requirements === undefined ? '' : `requires-tools: ${requirements}\n`
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Example skill\n${requires}---\nBody of ${name}.\n`)
}

skill(home, 'read-guide', '[read]')
skill(home, 'missing-guide', '[read, shell]')
skill(home, 'manual-guide')
skill(workspace, 'project-guide')

const store = new ToolState(
  async () => [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
  [],
  () => listWorkspaceSkills(workspace),
)
const unexpectedSkip = (name: string, reason: string) => assert.fail(`${name}: ${reason}`)
const initial = await store.reload()
assert.deepEqual(initial.records.filter((row) => row.skill).map((row) => row.name), [
  'skill.manual-guide', 'skill.missing-guide', 'skill.project-guide', 'skill.read-guide',
])
assert.deepEqual(initial.enabledSchemas.map((schema) => schema.name), ['read'])
assert.doesNotMatch(toolInventoryText(initial), /skill\./)
const initialText = activeSkillText(initial, unexpectedSkip)
assert.match(initialText, /Body of read-guide/)
assert.match(initialText, /Body of missing-guide/)
assert.match(initialText, /Body of manual-guide/)
assert.match(initialText, /Body of project-guide/)
assert.match(initialText, /Not enabled this turn: shell/)
assert.ok(store.apply(['read'], 'disabled').ok)
const withoutRead = activeSkillText(store.current, unexpectedSkip)
assert.match(withoutRead, /Body of read-guide/)
assert.match(withoutRead, /Not enabled this turn: read\./)
assert.ok(store.apply(['read'], 'enabled').ok)
assert.ok(store.apply(['skill.read-guide'], 'disabled').ok)
assert.doesNotMatch(activeSkillText(store.current, unexpectedSkip), /Body of read-guide/)
assert.ok(store.apply(['skill.read-guide'], 'enabled').ok)
assert.match(activeSkillText(store.current, unexpectedSkip), /Body of read-guide/)
