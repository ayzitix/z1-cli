import type { RunHandle } from './sdk.ts'
import type { ToolSchema } from './tool-state.ts'

export const REBOOT_EXIT_CODE = 75
export const REBOOT_CONTINUATION_ROW = '◷ Z1 restarted · continuing work'
export const REBOOT_CONTINUATION_PROMPT = [
  'Z1 has restarted after the user approved your restart request or tool installation.',
  'Continue the unfinished user request in the preceding conversation, using the saved tool results.',
  'Verify any remaining work in the restarted environment. Avoid repeating completed work or requesting the same restart again.',
  'If restarting was the entire request, confirm that it succeeded and finish.',
].join(' ')

interface RestartMessage {
  type: 'z1.reboot'
  sessionId?: string
  model?: string
  resumeRunId?: string
  resumeRequested?: true
}

export function parseRestartMessage(value: unknown): RestartMessage | undefined {
  if (typeof value !== 'object' || value === null || !('type' in value) || value.type !== 'z1.reboot') return
  const sessionId = 'sessionId' in value ? value.sessionId : undefined
  const model = 'model' in value ? value.model : undefined
  const resumeRunId = 'resumeRunId' in value ? value.resumeRunId : undefined
  const resumeRequested = 'resumeRequested' in value ? value.resumeRequested : undefined
  if (sessionId !== undefined && (typeof sessionId !== 'string' || !/^s_[0-9A-Za-z-]{8,64}$/.test(sessionId))) return
  if (model !== undefined && (typeof model !== 'string' || model.length > 512 || /[\u0000-\u001f\u007f]/.test(model))) return
  if (resumeRequested !== undefined && resumeRequested !== true) return
  if (resumeRunId !== undefined &&
    (sessionId === undefined || typeof resumeRunId !== 'string' || !/^run_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(resumeRunId))) return
  return {
    type: 'z1.reboot',
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(model === undefined ? {} : { model }),
    ...(resumeRunId === undefined ? {} : { resumeRunId }),
    ...(resumeRequested === true ? { resumeRequested } : {}),
  }
}

export async function notifyLauncher(restart: Omit<RestartMessage, 'type'>): Promise<void> {
  const send = process.send
  if (send === undefined || !process.connected) throw new Error('Restart requires the z1 launcher.')
  await new Promise<void>((resolve, reject) => {
    send.call(process, { type: 'z1.reboot', ...restart }, (error: Error | null) => {
      if (error) reject(error)
      else resolve()
    })
  })
  process.exitCode = REBOOT_EXIT_CODE
}

export const rebootSchema: ToolSchema = {
  name: 'reboot',
  description: 'Request a Z1 restart by opening the user confirmation prompt. When the user asks to restart Z1, call this tool immediately with a brief reason. Ask for no separate confirmation in chat. Use this tool on your own initiative only when a restart is required to apply a change. After approval Z1 saves the turn, restarts, and resumes work in the reopened session.',
  parameters: {
    type: 'object',
    properties: { reason: { type: 'string', description: 'A brief user-facing reason for restarting Z1.' } },
    required: ['reason'],
    additionalProperties: false,
  },
}

export function withReboot(
  tools: RunHandle['services']['tools'],
  llm: RunHandle['services']['llm'],
  confirm: ((reason: string) => Promise<boolean>) | undefined,
  isRestarting?: () => boolean,
): { tools: typeof tools; llm: typeof llm } {
  if (confirm === undefined && isRestarting === undefined) return { tools, llm }
  let asked = false
  let approved = false
  return {
    tools: {
      ...tools,
      async call(name, args) {
        if (approved || isRestarting?.()) throw new Error('Z1 is restarting. No additional tool was run.')
        if (confirm === undefined || name !== rebootSchema.name) return tools.call(name, args)
        const reason = typeof args === 'object' && args !== null && !Array.isArray(args) ? args['reason'] : undefined
        const cleanReason = typeof reason === 'string' && reason.length <= 240 ? reason.replace(/\p{C}/gu, ' ').trim() : ''
        if (cleanReason === '') {
          throw new Error('reboot.reason must describe why Z1 needs to restart in 1–240 characters.')
        }
        if (asked) return { text: 'Restart confirmation has already been requested this turn.' }
        asked = true
        approved = await confirm(cleanReason)
        return { text: approved ? 'Restart approved. Z1 will restart after saving this turn.' : 'The user did not approve restarting Z1.' }
      },
    },
    llm: {
      async chat(request, onDelta) {
        if (!approved && !isRestarting?.()) return llm.chat(request, onDelta)
        return { message: { role: 'assistant', content: 'Restarting Z1.' }, toolCalls: [], stopReason: 'stop' }
      },
    },
  }
}
