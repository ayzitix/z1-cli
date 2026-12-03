import { execFile } from 'node:child_process'
import { join } from 'node:path'

const clipboardCommand = Buffer.from([
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Windows.Forms',
  '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
  '[Windows.Forms.Clipboard]::SetText([Text.Encoding]::UTF8.GetString($bytes))',
].join('\n'), 'utf16le').toString('base64')

/** Write Windows clipboard text without command-line quoting or a popup. */
export function copyText(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const exe = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = execFile(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', clipboardCommand],
      { windowsHide: true, timeout: 5_000 }, error => error ? reject(error) : resolve())
    child.stdin?.on('error', () => { /* execFile reports failed or timed-out launches. */ })
    child.stdin?.end(Buffer.from(text, 'utf8').toString('base64'))
  })
}
