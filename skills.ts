import { discoverSkills, renderSkillResult } from './sdk.ts'
import type { SkillRecord } from './sdk.ts'
import type { ToolSnapshot } from './tool-state.ts'

const MAX_SKILL_CONTEXT_BYTES = 32 * 1024
export const SKILL_MARKER = '✦ skill'

export function listWorkspaceSkills(cwd: string): readonly SkillRecord[] {
  return discoverSkills({ cwd, env: process.env }).skills
}

export function activeSkillText(
  snapshot: ToolSnapshot,
  onSkip: (name: string, reason: string) => void,
): string {
  const tools = new Set(snapshot.enabledSchemas.map((schema) => schema.name))
  const bodies: string[] = []
  let remaining = MAX_SKILL_CONTEXT_BYTES
  for (const { skill } of snapshot.enabled) {
    if (skill === undefined) continue
    try {
      const expectedTools = [...new Set([...skill.allowedTools, ...(skill.requiresTools ?? [])])]
      const body = renderSkillResult({
        record: { ...skill, allowedTools: expectedTools },
        maxBytes: MAX_SKILL_CONTEXT_BYTES,
        resourceTool: false,
        isToolEnabled: (name) => tools.has(name),
      })
      const bytes = Buffer.byteLength(body) + 2
      if (bytes > remaining) {
        onSkip(skill.name, 'skill context limit reached')
        continue
      }
      bodies.push(body)
      remaining -= bytes
    } catch (error) {
      onSkip(skill.name, error instanceof Error ? error.message : String(error))
    }
  }
  return bodies.length === 0 ? '' : ['## Active skills', ...bodies].join('\n\n')
}
