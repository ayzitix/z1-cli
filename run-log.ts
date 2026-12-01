/**
 * The per-function log of one turn: one file per function.
 *
 * The rule is literal - every function gets its own log file - so a function
 * here is the unit the graph actually runs: one node of the run
 * (`loop/1/chat`, `loop/1/toolMap/0/mapCall`, ...). Every event the runner
 * produces names the node it came from, and that path already encodes the
 * nesting, so the file a line lands in is read off the path and nothing has to
 * be wired per function:
 *
 *   loop/1/chat/text            -> a model call of step 1
 *   loop/1/toolMap/0/mapInput   -> the tool call the model asked for
 *   loop/1/toolMap/0/mapCall    -> that tool's result
 *   loop/1/decide               -> the step's routing decision
 *
 * Files are named after the node, flattened (`loop-1-chat.log`), plus one
 * `run.log` for events that name no node (turn start and end, run failure).
 * Nothing is rewritten: each path is opened once per run and appended to, so a
 * long session's logs stay append-only and readable while it is still going.
 *
 * Two properties matter more than the layout:
 *
 * - a log write never breaks a turn. Every filesystem call is wrapped; a
 *   failure is recorded once and the writer then gives up for the rest of the
 *   run instead of retrying on every event;
 * - it is switched off per environment. `Z1_TURN_LOGS=off` skips writing
 *   entirely, and the location follows `Z1_LOG_DIR`, then the workspace's
 *   `.z1/logs/`, then the system temp directory, so a read-only workspace still
 *   logs somewhere.
 *
 * Payloads are written in full: this is a diagnostic file on the user's own
 * disk, not something that travels over the wire, and a truncated tool result
 * is exactly what one does not want when reading back why a call failed.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * A log line's event. Structurally the runner's `RunEvent`, declared here for
 * the two fields this module reads so the file does not depend on the SDK's
 * exports at type level - the same reason `tool-state.ts` declares `ToolSchema`
 * from the service's `list()` instead of importing it.
 */
export interface LoggableEvent {
  readonly type: string
  readonly path?: string
}

/** Cap per payload; only pathological blobs (a whole file as a tool result) hit it. */
const MAX_FIELD_BYTES = 64 * 1024

/** The env value that turns this off, matching the CLI's own `off` spelling. */
const logsDisabled = (env: Record<string, string | undefined>): boolean =>
  (env['Z1_TURN_LOGS'] ?? '').trim().toLowerCase() === 'off'

/** `a-b`: a file name, never a directory tree. */
const flatten = (name: string): string => name.split(/[\\/]+/).filter(part => part !== '').join('-')

/** One line of JSON, with anything unreadable or unbounded replaced, never thrown. */
const serialize = (event: LoggableEvent): string => {
  const seen = new WeakSet<object>()
  const replacer = (_key: string, value: unknown): unknown => {
    if (typeof value === 'bigint') return value.toString()
    if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`
    if (typeof value === 'string' && Buffer.byteLength(value) > MAX_FIELD_BYTES) {
      return `<${String(Buffer.byteLength(value))} bytes; in-memory only>`
    }
    if (typeof value === 'object' && value !== null) {
      if (seen.has(value as object)) return '[circular]'
      seen.add(value as object)
    }
    return value
  }
  try {
    return JSON.stringify({ at: new Date().toISOString(), ...event }, replacer)
  } catch (error) {
    return JSON.stringify({
      at: new Date().toISOString(),
      type: event.type,
      path: event.path,
      note: `event not serializable: ${error instanceof Error ? error.message : String(error)}`,
    })
  }
}

/** What a caller can ask of a turn log besides writing to it. */
export interface TurnLogger {
  /** The directory the per-function files go to; `''` when nothing is written. */
  readonly dir: string
  /** The file this node's events go to; `''` when nothing is written. */
  logPathFor(path: string): string
}

/** The system-temp location, the last resort for an unwritable workspace. */
const tempDir = (runId: string): string => join(tmpdir(), 'z1-logs', runId)

/**
 * Where this turn's per-function directory goes.
 *
 * `Z1_LOG_DIR` names it outright; otherwise `.z1/logs/` under the workspace
 * keeps z1's own state in z1's own directory, which is exactly where the
 * prompt already tells the model not to look for project content.
 */
export const turnLogDir = (options: {
  cwd: string
  runId: string
  env?: Record<string, string | undefined>
}): string => {
  const env = options.env ?? process.env
  const override = (env['Z1_LOG_DIR'] ?? '').trim()
  if (override !== '') return resolve(override, options.runId)
  return join(resolve(options.cwd), '.z1', 'logs', options.runId)
}

/**
 * The one file a caller names when it can only pass a path (the turn host).
 *
 * It is `run.log` inside {@link turnLogDir}, with the temp fallback applied
 * once here so the caller never has to care which of the two exists. `''` means
 * logging is off - either by `Z1_TURN_LOGS=off` or because neither directory
 * could be created - and the caller must then log nothing rather than guess a
 * path.
 */
export const turnLogPath = (options: {
  cwd: string
  runId: string
  env?: Record<string, string | undefined>
}): string => {
  if (logsDisabled(options.env ?? process.env)) return ''
  for (const candidate of [turnLogDir(options), tempDir(options.runId)]) {
    try {
      mkdirSync(candidate, { recursive: true })
      return join(candidate, 'run.log')
    } catch {
      continue
    }
  }
  return ''
}

/**
 * The writer for one event stream, as a plain function so a caller can hand it
 * straight to the runner's `turnLog`.
 *
 * A run names its paths with forward slashes on every platform
 * (`loop/1/toolMap/0/mapCall`), so one file per node is stable everywhere.
 * `run.log` carries the events that name no node at all.
 */
export const createTurnLogger = (options: {
  cwd: string
  runId: string
  /**
   * The one file this run keeps (see {@link turnLogPath}). Its directory is the
   * one used, which lets the turn host resolve the fallback once instead of
   * twice. `''` - logging off - is honoured as "write nothing".
   */
  path?: string
  env?: Record<string, string | undefined>
}): TurnLogger & ((event: LoggableEvent) => void) => {
  const env = options.env ?? process.env
  let dir = ''
  let broken = false

  if (!logsDisabled(env)) {
    const declared = options.path ?? ''
    const candidates =
      declared === ''
        ? [turnLogDir({ cwd: options.cwd, runId: options.runId, env }), tempDir(options.runId)]
        : declared.trim() === ''
          ? []
          : [resolve(declared, '..')]
    for (const candidate of candidates) {
      try {
        mkdirSync(candidate, { recursive: true })
        dir = candidate
        break
      } catch {
        continue
      }
    }
  }
  if (dir === '') broken = true

  /** Written once when a run must be told its log is broken, never per event. */
  const note = (line: string): void => {
    if (dir === '') return
    try {
      appendFileSync(
        join(dir, 'run.log'),
        `${JSON.stringify({ at: new Date().toISOString(), note: line })}\n`,
      )
    } catch {
      // Best effort: a note about logging must never break a run either.
    }
  }

  /**
   * Which file a node's events go to.
   *
   * A path that is empty *or* not usable as a file name (an ambient call names
   * its path `(ambient)`, and parentheses are legal on every platform but read
   * as a glob, which would make the file awkward to open in a shell) shares
   * `run.log`. Everything else gets the flattened path, so every node of a run
   * has exactly one file and two nodes can never collide.
   */
  const logPathFor = (path: string): string => {
    if (dir === '') return ''
    const parts = path.split(/[\\/]+/).filter(part => part !== '')
    const name = flatten(parts.join('-'))
    return name === '' || !/^[\w.-]+$/.test(name) ? join(dir, 'run.log') : join(dir, `${name}.log`)
  }

  const write = (event: LoggableEvent): void => {
    if (broken) return
    const line = `${serialize(event)}\n`
    try {
      appendFileSync(logPathFor(typeof event.path === 'string' ? event.path : ''), line)
    } catch {
      try {
        appendFileSync(join(dir, 'run.log'), line)
      } catch {
        broken = true
        note('log directory became unwritable; per-function logging stopped for this run')
      }
    }
  }

  return Object.assign(write, {
    get dir() {
      return dir
    },
    logPathFor,
  })
}
