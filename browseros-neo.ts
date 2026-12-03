import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { baseProcessEnv } from './sdk.ts'

const exec = promisify(execFile)
const version = '0.52.1.1'
const release = 'https://github.com/browseros-ai/BrowserOS/releases/download/browserclaw/v0.52.0'
const url = `${release}/BrowserOS_neo_v${version}_x64_installer.exe`
const bytes = 140_804_064
const digest = 'f9a8493dd8cbcf11b349ff41e434f5d67c301d99613ccc221f418385e361f2cd'
const native = fileURLToPath(new URL('./native/browser-navigator/', import.meta.url))
const runtime = join(native, 'browseros-neo')
const installation = join(runtime, version)
const executable = join(installation, 'chrome.exe')
let installationInFlight: Promise<string> | undefined

async function hasBrowser(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function downloadInstaller(path: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(url, { signal })
  if (!response.ok || response.body === null) throw new Error(`BrowserOS Neo download failed (HTTP ${response.status}).`)
  const hash = createHash('sha256')
  let received = 0
  const verify = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      if (received > bytes) {
        callback(new Error('BrowserOS Neo download exceeded the expected size.'))
        return
      }
      hash.update(chunk)
      callback(null, chunk)
    },
  })
  await pipeline(
    Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
    verify,
    createWriteStream(path, { flags: 'wx' }),
    { signal },
  )
  if (received !== bytes || hash.digest('hex') !== digest) {
    throw new Error('BrowserOS Neo download failed its SHA-256 verification.')
  }
}

async function installBrowser(signal: AbortSignal): Promise<string> {
  await mkdir(runtime, { recursive: true })
  const root = await realpath(runtime)
  const stage = await mkdtemp(join(root, '.install-'))
  try {
    const installer = join(stage, 'installer.exe')
    const outerArchive = join(stage, 'payload.7z')
    const systemRoot = process.env['SystemRoot'] || 'C:\\Windows'
    const system = join(systemRoot, 'System32')
    const options = { windowsHide: true, signal, cwd: stage, env: baseProcessEnv(), maxBuffer: 65536 }
    await downloadInstaller(installer, signal)
    await exec(join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', join(native, 'extract-neo.ps1'), '-Installer', installer, '-Output', outerArchive,
    ], options)
    const tar = join(system, 'tar.exe')
    await exec(tar, ['-xf', outerArchive, 'chrome.7z'], options)
    await exec(tar, ['-xf', join(stage, 'chrome.7z'), 'Chrome-bin'], options)
    const browser = await realpath(join(stage, 'Chrome-bin'))
    if (dirname(browser) !== stage || dirname(await realpath(stage)) !== root) {
      throw new Error('Unexpected path in the BrowserOS Neo archive.')
    }
    await access(join(browser, 'chrome.exe'))
    try {
      await rename(browser, installation)
    } catch (error) {
      // Another Z1 process may have completed the same installation first.
      if (!await hasBrowser(executable)) throw error
    }
    return executable
  } finally {
    if (dirname(await realpath(stage)) === root) await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function ensureBrowserOsNeo(signal?: AbortSignal): Promise<string> {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('BrowserOS Neo automatic installation currently requires Windows x64.')
  }
  signal?.throwIfAborted()
  if (await hasBrowser(executable)) return executable
  if (installationInFlight === undefined) {
    const deadline = AbortSignal.timeout(180_000)
    installationInFlight = installBrowser(signal === undefined ? deadline : AbortSignal.any([signal, deadline]))
      .finally(() => { installationInFlight = undefined })
  }
  const path = await installationInFlight
  signal?.throwIfAborted()
  return path
}
