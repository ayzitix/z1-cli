import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  MAX_IMAGE_BYTES, MAX_IMAGES_PER_TURN, MAX_TURN_IMAGE_BYTES, readImageBytes, readImageFile,
} from './sdk.ts'
import type { ArtifactService, ImagePart, Json, ToolService } from './sdk.ts'
import type { ToolSchema } from './tool-state.ts'

const runFile = promisify(execFile)
const helper = fileURLToPath(new URL('./windows-image.ps1', import.meta.url))
const screenshotName = 'window.screenshot'
const terminalMinimizeRequest = 'Z1_SCREENSHOT_MINIMIZE_TERMINAL'
let terminalCaptures = 0
let terminalHidden = false

export interface DraftImage {
  name: string
  content: ReturnType<typeof readImageBytes>
}

export function checkDraftImages(images: readonly DraftImage[]): string | undefined {
  if (images.length > MAX_IMAGES_PER_TURN) return `A message can carry at most ${MAX_IMAGES_PER_TURN} images.`
  const total = images.reduce((sum, image) => sum + image.content.bytes.byteLength, 0)
  if (total > MAX_TURN_IMAGE_BYTES) return 'A message can carry at most 8 MiB of images.'
  return undefined
}

type Clipboard = { image: DraftImage } | { text: string }

async function windowsImage(
  mode: 'clipboard' | 'capture',
  title?: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (process.platform !== 'win32') throw new Error('This operation is available on Windows.')
  const windowsRoot = process.env['SystemRoot'] ?? 'C:\\Windows'
  const manageTerminal = mode === 'capture' && title !== undefined &&
    process.stdout.isTTY && Boolean(process.env['WT_SESSION'])
  let terminalRequestHandled = false
  let helperErrors: ReturnType<typeof createInterface> | undefined
  if (manageTerminal) terminalCaptures++
  try {
    const source = await readFile(helper, 'utf8')
    const command = Buffer.from(
      `try { & {\n${source}\n} '${mode}' } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`,
      'utf16le',
    ).toString('base64')
    const result = runFile(
      join(windowsRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', command],
      {
        env: { ...process.env, Z1_CAPTURE_TITLE: title ?? '', Z1_CAPTURE_MANAGE_TERMINAL: manageTerminal ? '1' : '' },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 16_384,
        signal,
      },
    )
    if (manageTerminal && result.child.stderr && result.child.stdin) {
      const input = result.child.stdin
      input.on('error', () => { /* The capture helper may have timed out. */ })
      helperErrors = createInterface({ input: result.child.stderr })
      helperErrors.on('line', (line) => {
        if (line !== terminalMinimizeRequest || terminalRequestHandled) return
        terminalRequestHandled = true
        // Windows Terminal applies these sequences to the host of this stream.
        if (terminalHidden) {
          input.end('ready\n')
        } else {
          terminalHidden = true
          process.stdout.write('\x1b[2t', () => input.end('ready\n'))
        }
      })
    }
    const { stdout } = await result
    return JSON.parse(stdout) as Record<string, unknown>
  } catch (error) {
    const details = error as { stderr?: string; killed?: boolean; name?: string }
    if (details.name === 'AbortError') throw error
    if (details.killed) throw new Error('Windows image operation timed out.')
    const stderr = details.stderr?.trim().replace(/^#< CLIXML\s*/, '')
    const line = stderr?.includes('<Objs ') ? undefined : stderr?.split(/\r?\n/).find(
      (entry) => entry !== terminalMinimizeRequest,
    )
    throw new Error(line || 'Windows could not read the clipboard or capture the selected window.')
  } finally {
    helperErrors?.close()
    if (manageTerminal && --terminalCaptures === 0 && terminalHidden) {
      terminalHidden = false
      process.stdout.write('\x1b[1t')
    }
  }
}

function pngImage(data: string, name: string): DraftImage {
  return { name, content: readImageBytes(Buffer.from(data, 'base64'), MAX_IMAGE_BYTES) }
}

export async function readClipboard(): Promise<Clipboard> {
  const result = await windowsImage('clipboard')
  if (typeof result['png'] === 'string') return { image: pngImage(result['png'], 'clipboard.png') }
  if (typeof result['file'] === 'string') return { image: await readAttachment(result['file']) }
  return { text: typeof result['text'] === 'string' ? result['text'] : '' }
}

export async function readAttachment(path: string): Promise<DraftImage> {
  return { name: basename(path), content: await readImageFile(path, MAX_IMAGE_BYTES) }
}

export async function storeDraftImage(image: DraftImage, artifacts: ArtifactService): Promise<ImagePart> {
  const { header, bytes } = image.content
  const digest = await artifacts.put(bytes, header.mime)
  return {
    kind: 'image',
    name: image.name,
    mime: header.mime,
    digest,
    bytes: bytes.byteLength,
    width: header.width,
    height: header.height,
  }
}

const windowScreenshot: ToolSchema = {
  name: screenshotName,
  description:
    'List Windows application window titles with no arguments, or capture one by title. ' +
    'Supply the exact title or a unique fragment. The PNG is saved in .z1/screenshots and attached for a vision model. ' +
    'Captures only the selected window, even if another window is in front of it. ' +
    'A minimized window is briefly restored without taking focus. Changing the title will not resolve a capture error for the same window.',
  parameters: {
    type: 'object',
    properties: { title: { type: 'string', description: 'Exact window title or a unique fragment.' } },
    additionalProperties: false,
  },
}

export const windowToolSchemas: readonly ToolSchema[] = process.platform === 'win32' ? [windowScreenshot] : []

export async function screenshotDirectory(workspace: string): Promise<string> {
  let directory = await realpath(workspace)
  for (const name of ['.z1', 'screenshots']) {
    directory = join(directory, name)
    await mkdir(directory, { recursive: true })
    if (!(await lstat(directory)).isDirectory()) {
      throw new Error('The screenshot directory must be a regular directory inside the workspace.')
    }
  }
  return directory
}

export function withWindowScreenshot(options: {
  inner: ToolService
  workspace: string
  artifacts: ArtifactService
  enabled: boolean
  vision: boolean
  signal: AbortSignal
}): ToolService {
  const { inner, workspace, artifacts, enabled, vision, signal } = options
  if (!enabled) return inner
  return {
    list: () => inner.list(),
    ...(inner.mutations === undefined ? {} : {
      mutations: (name, args) => name === screenshotName
        ? Promise.resolve([])
        : inner.mutations!(name, args),
    }),
    async call(name, args): Promise<Json> {
      if (name !== screenshotName) return inner.call(name, args)
      const value = typeof args === 'object' && args !== null && !Array.isArray(args) ? args['title'] : undefined
      if (value !== undefined && (typeof value !== 'string' || value.trim() === '' || value.length > 1024)) {
        throw new Error('window.screenshot.title must be a non-empty window title of at most 1024 characters.')
      }
      const title = typeof value === 'string' ? value.trim() : undefined
      signal.throwIfAborted()
      // A named capture may need to re-minimize the window before the helper exits.
      const result = await windowsImage('capture', title, title === undefined ? signal : undefined)
      signal.throwIfAborted()
      if (Array.isArray(result['windows'])) {
        return { windows: result['windows'] as string[] }
      }
      if (Array.isArray(result['candidates'])) {
        const candidates = result['candidates'] as string[]
        return {
          text: candidates.length === 0 ? 'No matching window. Call window.screenshot without a title to list windows.'
            : 'Several windows match. Specify a unique title.',
          candidates,
        }
      }
      if (typeof result['png'] !== 'string' || typeof result['title'] !== 'string') {
        throw new Error('Windows returned an invalid screenshot.')
      }
      const filename = `window-${randomUUID()}.png`
      const path = `.z1/screenshots/${filename}`
      const image = pngImage(result['png'], path)
      const directory = await screenshotDirectory(workspace)
      signal.throwIfAborted()
      await writeFile(join(directory, filename), image.content.bytes, { flag: 'wx', mode: 0o600 })
      const text = `Saved screenshot of ${JSON.stringify(result['title'])} to ${path}.`
      if (!vision) return { text: `${text} The current model cannot view images.` }
      return { text, image: { ...await storeDraftImage(image, artifacts) } }
    },
  }
}
