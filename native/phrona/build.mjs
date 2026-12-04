import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const revision = '6cfe79652bd848e35f30bf55c44802c6715a9587'
const runtime = fileURLToPath(new URL('./runtime/', import.meta.url))
const source = resolve(process.env.Z1_PHRONA_SOURCE_DIR || join(runtime, 'source'))
const target = join(source, 'target')
const windows = process.platform === 'win32'
const binary = windows ? 'phrona.exe' : 'phrona'
const cargoHome = join(homedir(), '.cargo', 'bin')
const env = { ...process.env, PATH: [cargoHome, process.env.PATH ?? ''].join(delimiter), CARGO_TARGET_DIR: target }

function run(file, args, { cwd = runtime, capture = false, extraEnv = {} } = {}) {
  const result = spawnSync(file, args, {
    cwd, env: { ...env, ...extraEnv }, windowsHide: true, encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${file} exited with status ${result.status}.`)
  return result.stdout?.trim()
}

mkdirSync(runtime, { recursive: true })
if (!existsSync(source)) {
  run('git', ['clone', '--depth', '1', '--branch', 'v0.3.1', 'https://github.com/alvaro-co/phrona.git', source])
}
if (run('git', ['rev-parse', 'HEAD'], { cwd: source, capture: true }) !== revision ||
    run('git', ['status', '--porcelain'], { cwd: source, capture: true }) !== '') {
  throw new Error('Expected a clean Phrona v0.3.1 source checkout at the pinned revision.')
}

if (windows && !process.env.VSCMD_VER) {
  const installer = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
  const vswhere = join(installer, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  if (!existsSync(vswhere)) throw new Error('Phrona requires Visual Studio Build Tools with the C++ workload.')
  const devShell = run(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-find', 'Common7\\Tools\\VsDevCmd.bat'], { capture: true })
  if (!devShell) throw new Error('Install the Visual Studio Build Tools C++ workload before building Phrona.')
  const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  run(shell, ['-NoProfile', '-NonInteractive', '-Command',
    String.raw`$cmd = Join-Path $env:SystemRoot "System32\cmd.exe"; & $cmd /d /c 'call "%Z1_PHRONA_VS_SHELL%" -arch=amd64 -host_arch=amd64 && cargo build --locked --release -p phrona-cli --bin phrona'; exit $LASTEXITCODE`,
  ], { cwd: source, extraEnv: { Z1_PHRONA_VS_SHELL: devShell } })
} else {
  run('cargo', ['build', '--locked', '--release', '-p', 'phrona-cli', '--bin', 'phrona'], { cwd: source })
}
const staged = join(runtime, `${binary}.${process.pid}.tmp`)
try {
  copyFileSync(join(target, 'release', binary), staged)
  renameSync(staged, join(runtime, binary))
} finally {
  rmSync(staged, { force: true })
}
console.log('Phrona v0.3.1 built from source.')
