/**
 * `z1 logs` - read the per-function logs of a turn.
 *
 * The logging itself lives where the events are: `run-log.ts` writes one file
 * per graph node (one file per function) while a turn runs, and `chat.ts` hands
 * the writer to the runner. This command is the read side, and it also owns the
 * one thing the writer deliberately refuses to do: deleting logs, which is a
 * decision about the user's disk and never something a running turn should make.
 *
 *   z1 logs                     the turns that have logs, newest first
 *   z1 logs --last              all files of the newest turn, in name order
 *   z1 logs <run|dir>           all files of one turn
 *   z1 logs <run> <file>        one file: text of its events, or the raw JSONL with -v
 *   z1 logs follow [run]        keep printing new events until interrupted
 *   z1 logs open                the log directory, in the file manager
 *   z1 logs prune [--keep N]    delete old turn directories
 *
 * Where the files are (see `turnLogDir`): `Z1_LOG_DIR`, else `.z1/logs/` under
 * this workspace, so the logs of one project never mix with another's.
 *
 * Exit status is 2 for a usage error and 1 for a lookup or filesystem failure,
 * so a script can tell "you asked wrongly" from "there is nothing there".
 */

import { spawn } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { argv, stdout } from 'node:process'

/** The directory the workspace's logs live in; kept in step with `run-log.ts`. */
const logsRoot = (cwd: string, env: Record<string, string | undefined>): string => {
  const override = (env['Z1_LOG_DIR'] ?? '').trim()
  if (override !== '') return isAbsolute(override) ? override : resolve(cwd, override)
  return join(resolve(cwd), '.z1', 'logs')
}

const usage = `z1 logs - the per-function logs of a turn

  z1 logs                     list the turns that have logs (newest first)
  z1 logs <turn|dir>          every file of one turn, one readable line per event
  z1 logs <turn> <file>       one file, as written (JSON lines)
  z1 logs --last              every file of the newest turn
  z1 logs --verbose           the raw JSON lines instead of readable ones
  z1 logs --lines <turn>      the same files, one compact line per event
  z1 logs follow [turn]       print new events as they are written
  z1 logs open                open the log directory
  z1 logs prune [--keep N]    delete all but the newest N turns (default 10, 0 = all)
  z1 logs clear               delete every log of this workspace

The directory is Z1_LOG_DIR when set, otherwise .z1/logs/ in this workspace.
Set Z1_TURN_LOGS=off to stop a session from writing logs at all.`

const fail = (code: number, message: string): never => {
  console.error(message)
  process.exit(code)
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** Turn directories, newest first; a stray file in the root is not a turn. */
const turns = (root: string): string[] => {
  if (!isDir(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(root, entry.name))
    .sort((a, b) => {
      const at = statSync(a).mtimeMs
      const bt = statSync(b).mtimeMs
      return at === bt ? a.localeCompare(b) : bt - at
    })
}

const logFiles = (dir: string): string[] =>
  isDir(dir)
    ? readdirSync(dir)
        .filter(name => name.toLowerCase().endsWith('.log'))
        .map(name => join(dir, name))
        .sort()
    : []

const eventCount = (file: string): number => {
  try {
    return readFileSync(file, 'utf8').split('\n').filter(line => line.trim() !== '').length
  } catch {
    return 0
  }
}

const bytes = (value: number): string =>
  value < 1024 ? `${String(value)} B` : `${(value / 1024).toFixed(1)} KB`

/**
 * A run reference: a turn id (`run_ab12...`), any unambiguous prefix of one, or
 * a path. A path is used as given, because a user who typed one knows where it
 * is; a name is resolved under this workspace's log root.
 */
const resolveTurn = (root: string, reference: string): string => {
  const candidate = isDir(reference) ? resolve(reference) : join(root, basename(reference))
  if (isDir(candidate)) return candidate
  if (isDir(root)) {
    const matches = turns(root).filter(dir => basename(dir).startsWith(reference))
    if (matches.length === 1) return matches[0]!
    if (matches.length > 1) {
      fail(2, `z1 logs: "${reference}" is ambiguous (${String(matches.length)} turns); give more characters`)
    }
  }
  fail(1, `z1 logs: no logs for "${reference}" in ${root}`)
}

/** One compact event line: what happened, to which node, and when. */
const describe = (line: string): string => {
  try {
    const event = JSON.parse(line) as Record<string, unknown>
    const at = typeof event['at'] === 'string'
      ? event['at'].slice(11, 23)
      : typeof event['at'] === 'number'
        ? new Date(event['at']).toISOString().slice(11, 23)
        : '--:--:--.---'
    const type = typeof event['type'] === 'string' ? event['type'] : 'note'
    const path = typeof event['path'] === 'string' ? ` ${event['path']}` : ''
    const detail = ['name', 'status', 'port', 'error']
      .filter(key => typeof event[key] === 'string' && event[key] !== '')
      .map(key => `${key}=${String(event[key])}`)
      .join(' ')
    const duration = typeof event['durationMs'] === 'number' ? ` ${String(event['durationMs'])}ms` : ''
    return `${at} ${type}${path}${detail === '' ? '' : ` ${detail}`}${duration}`
  } catch {
    return line
  }
}

const showFile = (file: string, keepRaw: boolean): void => {
  const text = readFileSync(file, 'utf8')
  if (keepRaw) {
    stdout.write(text === '' || text.endsWith('\n') ? text : `${text}\n`)
    return
  }
  for (const line of text.split('\n')) {
    if (line.trim() !== '') stdout.write(`${describe(line)}\n`)
  }
}

/** Print a whole turn: every function's file, in name order. */
const showTurn = (dir: string, keepRaw: boolean): void => {
  const files = logFiles(dir)
  if (files.length === 0) {
    fail(1, `z1 logs: ${dir} has no .log files`)
  }
  let first = true
  for (const file of files) {
    if (!first) stdout.write('\n')
    first = false
    const count = eventCount(file)
    const size = isFile(file) ? bytes(statSync(file).size) : '?'
    stdout.write(`-- ${basename(file)} (${String(count)} events, ${size}) --\n`)
    showFile(file, keepRaw)
  }
}

/** The same turn, one compact line per event: what happened, where, when. */
const showTurnLines = (dir: string): void => {
  const files = logFiles(dir)
  if (files.length === 0) fail(1, `z1 logs: ${dir} has no .log files`)
  for (const file of files) {
    stdout.write(`\n== ${basename(file)} ==\n`)
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() !== '') stdout.write(`${describe(line)}\n`)
    }
  }
}

/**
 * Follow the newest turn (or a named one) to its end, printing complete lines
 * only: a half-written line is held until its newline arrives, so an event is
 * never shown in pieces.
 */
const follow = (root: string, reference: string | undefined): void => {
  const dir = reference === undefined ? turns(root)[0] : resolveTurn(root, reference)
  if (dir === undefined) fail(1, `z1 logs: no turns logged yet in ${root}`)
  stdout.write(`z1 logs: following ${dir} (Ctrl-C to stop)\n`)
  const writers = new Map<string, string>()
  const pending = new Map<string, string>()

  const pump = (): void => {
    const files = logFiles(dir)
    for (const file of files) {
      const known = writers.get(file)
      if (known === undefined) {
        writers.set(file, '')
        stdout.write(`\n== ${basename(file)} ==\n`)
      }
      let text: string
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        continue
      }
      const seen = writers.get(file) ?? ''
      if (text.length < seen.length) writers.set(file, '') // truncated or replaced
      const fresh = text.slice((writers.get(file) ?? '').length)
      writers.set(file, text)
      const buffer = `${pending.get(file) ?? ''}${fresh}`
      const cut = buffer.lastIndexOf('\n')
      if (cut === -1) {
        pending.set(file, buffer)
        continue
      }
      pending.set(file, buffer.slice(cut + 1))
      for (const line of buffer.slice(0, cut).split('\n')) {
        stdout.write(`${describe(line)}\n`)
      }
    }
  }

  pump()
  setInterval(pump, 500)
}

/** `z1 logs open`: hand the directory to the platform's file manager. */
const open = (root: string): void => {
  if (!existsSync(root)) fail(1, `z1 logs: nothing logged yet (${root})`)
  const [command, args] =
    process.platform === 'win32'
      ? ['explorer', [root]]
      : process.platform === 'darwin'
        ? ['open', [root]]
        : ['xdg-open', [root]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.on('error', error => {
    console.error(`z1 logs: ${error.message}`)
    process.exitCode = 1
  })
  child.unref()
  stdout.write(`${root}\n`)
}

/** `z1 logs prune --keep N`: the newest N survive, the rest are deleted. */
const prune = (root: string, keep: number): void => {
  const all = turns(root)
  const doomed = all.slice(keep)
  for (const dir of doomed) rmSync(dir, { recursive: true, force: true })
  stdout.write(`z1 logs: kept ${String(all.length - doomed.length)}, removed ${String(doomed.length)} of ${String(all.length)}\n`)
}

export const runLogMain = (): void => {
  // See the header comment: in-process the launcher sits at index 1 and the
  // subcommand at index 2; run directly, index 1 is this file and index 2 the
  // subcommand again. One slice covers both.
  const args = argv.slice(3)
  const cwd = process.cwd()
  const env = process.env
  const root = logsRoot(cwd, env)

  if (args.length === 0) {
    const all = turns(root)
    if (all.length === 0) {
      stdout.write(`z1 logs: nothing logged yet\n  directory: ${root}\n  a session launched from this workspace writes here (Z1_LOG_DIR overrides; Z1_TURN_LOGS=off disables)\n`)
      return
    }
    stdout.write(`${root}\n`)
    for (const dir of all) {
      const files = logFiles(dir)
      const size = files.reduce((total, file) => total + statSync(file).size, 0)
      stdout.write(`  ${basename(dir)}\t${String(files.length)} files\t${bytes(size)}\t${statSync(dir).mtime.toISOString()}\n`)
    }
    stdout.write(`\n  z1 logs --last · z1 logs follow · z1 logs <turn> <file>\n`)
    return
  }

  const asLines = args.includes('--lines')
  const verbose = args.includes('--verbose') || args.includes('-v')
  const last = args.includes('--last') || args.includes('last')
  const positional = args.filter(arg => !arg.startsWith('-') && arg !== 'last')
  // `--last` with no turn named: the newest one, decided before the switch, which
  // otherwise sees an empty command and returns the bare listing.
  const [command, ...rest] = last && positional.length === 0 ? ['--last'] : positional

  switch (command) {
    case 'help':
    case '--help':
    case '-h':
      stdout.write(`${usage}\n`)
      return
    case 'follow': {
      follow(root, rest[0])
      return
    }
    case 'open': {
      open(root)
      return
    }
    case 'clear': {
      const all = turns(root)
      for (const dir of all) rmSync(dir, { recursive: true, force: true })
      stdout.write(`z1 logs: cleared ${String(all.length)} turns under ${root}\n`)
      return
    }
    case 'prune': {
      const at = args.findIndex(arg => arg === '--keep')
      const raw = at === -1 ? '10' : (args[at + 1] ?? '')
      const keep = Number(raw)
      if (!Number.isInteger(keep) || keep < 0) fail(2, `z1 logs: --keep needs a whole number, not "${raw}"`)
      prune(root, keep)
      return
    }
    case undefined:
      return
    case '--last':
      break
    default:
      break
  }

  if (last) {
    const newest = turns(root)[0]
    if (newest === undefined) fail(1, `z1 logs: nothing logged yet in ${root}`)
    if (asLines) showTurnLines(newest)
    else showTurn(newest, verbose)
    return
  }

  const turn = resolveTurn(root, command)
  const wanted = rest[0]
  if (wanted === undefined) {
    if (asLines) showTurnLines(turn)
    else showTurn(turn, verbose)
    return
  }
  const files = logFiles(turn)
  const match =
    files.find(file => basename(file) === wanted) ??
    files.find(file => basename(file).replace(/\.log$/i, '') === wanted.replace(/\.log$/i, ''))
  if (match === undefined) {
    fail(2, `z1 logs: ${basename(turn)} has no file "${wanted}"\n  files: ${files.map(file => basename(file)).join(', ')}`)
  }
  showFile(match, true)
}

// A log reader must never leave the user without an explanation.
process.on('uncaughtException', error => {
  console.error(`z1 logs: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})

runLogMain()
