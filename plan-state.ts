/**
 * The workspace plan, read-only: the tolerant reader, the derived order, and
 * every line `/plan` prints.
 *
 * `.z1/plan.json` is the agent's document (item 1). The console **reads** it and
 * never writes it: an edit here would be a second writer for a file whose whole
 * design is one writer plus one atomic swap, and the next `task.update` would
 * overwrite it without knowing it lost a race. So this module has no write path
 * at all — not even a repair for a corrupt file, which is reported in one line
 * and left alone.
 *
 * It is pure the way `view.ts` is: no `stdout`, no `process`, no timers. The
 * caller injects the width and the accents, and an unreadable file is a value
 * (`PlanFile`), never an exception — a plan that cannot be read must not be able
 * to take the chat loop down with it.
 *
 * The layout is derived, never stored: `displayOrder` puts the current task
 * first, then the work that can start, then what is waiting on something, then
 * what is blocked, then the closed rows. That is "current task first" without an
 * `order` field every writer would have to maintain.
 */

import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { displayCells, fit } from './width.ts'

/** The document's path relative to the workspace, as every message names it. */
export const PLAN_PATH = '.z1/plan.json'

/** The tool's own file cap: a bigger file is reported, never parsed. */
export const MAX_PLAN_BYTES = 256 * 1024

/** The tool's task cap; a file over it is not a plan this build can show. */
const MAX_TASKS = 200

export type TaskStatus = 'pending' | 'in_progress' | 'done' | 'blocked' | 'cancelled'

export interface PlanTask {
  id: string
  title: string
  status: TaskStatus
  dependsOn: string[]
  owner: string
  note: string | null
  createdAt: string
  updatedAt: string
}

export interface Plan {
  schemaVersion: 1
  revision: number
  goal: string | null
  createdAt: string
  updatedAt: string
  tasks: PlanTask[]
}

/** What one read produced: a plan, no file, or one reason it cannot be shown. */
export type PlanFile =
  | { kind: 'ok'; plan: Plan }
  | { kind: 'missing' }
  | { kind: 'error'; message: string }

/** The accents a plan line may use; the plain theme is the identity. */
export interface PlanTheme {
  dim: (text: string) => string
  bold: (text: string) => string
  cyan: (text: string) => string
  green: (text: string) => string
  red: (text: string) => string
  yellow: (text: string) => string
}

/** Everything a renderer cannot know without a terminal. */
export interface PlanRenderOptions {
  /** Terminal cells. The default is wide enough for the reference layout. */
  columns?: number
  theme?: PlanTheme
}

const PLAIN: PlanTheme = {
  dim: (text) => text,
  bold: (text) => text,
  cyan: (text) => text,
  green: (text) => text,
  red: (text) => text,
  yellow: (text) => text,
}

const DEFAULT_COLUMNS = 100

/** Columns an id may spend before it is cut; the tools' own id cap is 48. */
const ID_WIDTH = 20
/** Columns the `← deps` cell spends when the terminal allows, so owners align. */
const DEPENDENCY_WIDTH = 20
/** Columns an owner may spend: `main`, `subagent:<name>`. */
const OWNER_WIDTH = 16
/** Cells the title keeps before the owner and the deps cell give way. */
const MIN_TITLE_WIDTH = 8
/** The post-turn row names the current task in at most this many cells. */
const SUMMARY_TITLE_WIDTH = 40

const STATUSES: readonly TaskStatus[] = ['pending', 'in_progress', 'done', 'blocked', 'cancelled']

const GLYPHS: Readonly<Record<TaskStatus, string>> = {
  pending: '[ ]',
  in_progress: '[~]',
  done: '[x]',
  blocked: '[!]',
  cancelled: '[-]',
}

/** Human words: a person reads this line, so `in progress` beats `in_progress`. */
const STATUS_WORDS: Readonly<Record<TaskStatus, string>> = {
  pending: 'pending',
  in_progress: 'in progress',
  done: 'done',
  blocked: 'blocked',
  cancelled: 'cancelled',
}

/**
 * Control, bidi and zero-width characters, escaped as `\u001b`.
 *
 * The tools sanitize on write, but a hand-edited file reaches the terminal
 * unescaped, and one ESC in a title can repaint the screen. Escaping rather
 * than stripping keeps the reason visible.
 */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g

const escapeUnsafe = (text: string): string =>
  text.replace(UNSAFE, (char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`)

const padTo = (text: string, width: number): string =>
  `${text}${' '.repeat(Math.max(0, width - displayCells(text)))}`

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`

const isClosed = (task: PlanTask): boolean => task.status === 'done' || task.status === 'cancelled'

/** Id → status, built once per render so `dependsOn` lookups stay cheap. */
const statusIndex = (plan: Plan): ReadonlyMap<string, TaskStatus> =>
  new Map(plan.tasks.map((task) => [task.id, task.status]))

/** A dependency is satisfied when it is `done` or `cancelled` (it will not happen). */
const dependenciesMet = (task: PlanTask, index: ReadonlyMap<string, TaskStatus>): boolean =>
  task.dependsOn.every((id) => {
    const status = index.get(id)
    return status === 'done' || status === 'cancelled'
  })

/**
 * The one size refusal, so the stat path and the post-read path cannot word the
 * same problem two ways.
 */
const tooBig = (bytes: number): string =>
  `cannot read ${PLAN_PATH}: ${String(bytes)} bytes, over the ${String(MAX_PLAN_BYTES)}-byte cap`

/**
 * ENOENT and ENOTDIR (`.z1` is a file) are both "there is no plan here", which
 * is the normal state of a workspace the agent has not planned in. Anything else
 * carries its error code, because that is the whole message a reader needs.
 */
function absentOrFailed(error: unknown): PlanFile {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' }
  return { kind: 'error', message: `cannot read ${PLAN_PATH}: ${code ?? 'unreadable'}` }
}

/**
 * How a `schemaVersion` that is not 1 is described. Three different fixes hide
 * behind one field: a newer writer (upgrade), no version at all (a file that is
 * not a plan), and a version of the wrong type (a file that is not a plan
 * either, but saying "absent" about a field that is visibly there misleads the
 * person who has to fix it by hand).
 */
function describeVersion(version: unknown): string {
  if (version === undefined) return 'no schemaVersion'
  if (typeof version === 'number') return `schemaVersion ${String(version)}`
  const kind = version === null ? 'null' : Array.isArray(version) ? 'array' : typeof version
  return `schemaVersion of the wrong type (${kind})`
}

/**
 * Read `.z1/plan.json` from one workspace. Tolerant: a missing file, an
 * unreadable one, a document that breaks the contract and an oversized one are
 * all values. The message it returns is one line, contains no part of the
 * document, and is what `/plan` prints after `plan · `.
 */
export function readPlanFile(cwd: string): PlanFile {
  const path = join(cwd, '.z1', 'plan.json')
  // The cap is checked on the stat, before the read: a 300 MB file must be
  // refused, not allocated in full and only then refused.
  let size: number
  try {
    size = statSync(path).size
  } catch (error) {
    return absentOrFailed(error)
  }
  if (size > MAX_PLAN_BYTES) return { kind: 'error', message: tooBig(size) }
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (error) {
    return absentOrFailed(error)
  }
  // The file may have grown between the stat and the read, so the bytes that
  // are actually about to be parsed are checked too.
  if (bytes.length > MAX_PLAN_BYTES) return { kind: 'error', message: tooBig(bytes.length) }
  let raw: unknown
  try {
    raw = JSON.parse(bytes.toString('utf8'))
  } catch {
    // Never the parser's own message: it quotes the document back.
    return {
      kind: 'error',
      message: `cannot read ${PLAN_PATH}: not valid JSON (${String(bytes.length)} bytes)`,
    }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { kind: 'error', message: `cannot read ${PLAN_PATH}: not a JSON object` }
  }
  const record = raw as Record<string, unknown>
  const version = record['schemaVersion']
  if (version !== 1) {
    // The one error the console words as a sentence instead of `cannot read`:
    // a newer writer is a different problem from a broken file, and the fix is
    // to upgrade rather than to delete.
    return { kind: 'error', message: `${PLAN_PATH} has ${describeVersion(version)}; this build reads 1` }
  }
  const plan = planFrom(record)
  if (typeof plan === 'string') return { kind: 'error', message: `cannot read ${PLAN_PATH}: ${plan}` }
  return { kind: 'ok', plan }
}

/** The document, or the reason it is not one. Reported whole: never half-rendered. */
function planFrom(record: Record<string, unknown>): Plan | string {
  const revision = record['revision']
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) {
    return 'revision is not a positive integer'
  }
  const goal = record['goal'] ?? null
  if (goal !== null && typeof goal !== 'string') return 'goal is not a string'
  const tasks = record['tasks']
  if (!Array.isArray(tasks)) return 'tasks is not an array'
  if (tasks.length > MAX_TASKS) {
    return `${String(tasks.length)} tasks, over the ${String(MAX_TASKS)}-task cap`
  }

  const parsed: PlanTask[] = []
  for (const [index, entry] of tasks.entries()) {
    const task = taskFrom(entry, index)
    if (typeof task === 'string') return task
    parsed.push(task)
  }
  return {
    schemaVersion: 1,
    revision,
    goal,
    createdAt: typeof record['createdAt'] === 'string' ? record['createdAt'] : '',
    updatedAt: typeof record['updatedAt'] === 'string' ? record['updatedAt'] : '',
    tasks: parsed,
  }
}

/** One task, or the field path that disqualified it — never its value. */
function taskFrom(entry: unknown, index: number): PlanTask | string {
  const at = `tasks[${String(index)}]`
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return `${at} is not an object`
  }
  const record = entry as Record<string, unknown>
  const id = record['id']
  if (typeof id !== 'string' || id.length === 0) return `${at}.id is not a string`
  const title = record['title']
  if (typeof title !== 'string' || title.length === 0) return `${at}.title is not a string`
  const status = record['status']
  if (typeof status !== 'string' || !STATUSES.includes(status as TaskStatus)) {
    return `${at}.status is not a known status`
  }
  const dependsOn = record['dependsOn'] ?? []
  if (!Array.isArray(dependsOn) || dependsOn.some((value) => typeof value !== 'string')) {
    return `${at}.dependsOn is not a list of ids`
  }
  const owner = record['owner'] ?? 'main'
  if (typeof owner !== 'string') return `${at}.owner is not a string`
  const note = record['note'] ?? null
  if (note !== null && typeof note !== 'string') return `${at}.note is not a string`
  return {
    id,
    title,
    status: status as TaskStatus,
    dependsOn: dependsOn as string[],
    owner,
    note,
    createdAt: typeof record['createdAt'] === 'string' ? record['createdAt'] : '',
    updatedAt: typeof record['updatedAt'] === 'string' ? record['updatedAt'] : '',
  }
}

/** `pending` tasks whose every dependency is satisfied, in file order. */
export function unblockedTasks(plan: Plan): readonly PlanTask[] {
  const index = statusIndex(plan)
  return plan.tasks.filter((task) => task.status === 'pending' && dependenciesMet(task, index))
}

/**
 * The task the reader wants first: the one in progress, else the first task
 * that can start. `undefined` when nothing is open.
 */
export function currentTask(plan: Plan): PlanTask | undefined {
  return plan.tasks.find((task) => task.status === 'in_progress') ?? unblockedTasks(plan)[0]
}

/**
 * The row order `/plan` prints: `in_progress`, then `pending` that can start,
 * then `pending` waiting on a dependency, then `blocked`, then `done`, then
 * `cancelled` — file order inside each group.
 */
export function displayOrder(plan: Plan): readonly PlanTask[] {
  const index = statusIndex(plan)
  const groups: PlanTask[][] = [[], [], [], [], [], []]
  for (const task of plan.tasks) {
    const group =
      task.status === 'in_progress'
        ? 0
        : task.status === 'pending'
          ? dependenciesMet(task, index)
            ? 1
            : 2
          : task.status === 'blocked'
            ? 3
            : task.status === 'done'
              ? 4
              : 5
    groups[group]?.push(task)
  }
  return groups.flat()
}

/**
 * Resolve `/plan <n|id>`: an exact id wins, then the 1-based row number of the
 * displayed order. Ids start with a letter, so the two can never be confused.
 */
export function resolveTaskRef(plan: Plan, ref: string): PlanTask | undefined {
  const wanted = ref.trim()
  if (wanted.length === 0) return undefined
  const exact = plan.tasks.find((task) => task.id === wanted)
  if (exact !== undefined) return exact
  if (!/^\d+$/.test(wanted)) return undefined
  const row = Number(wanted)
  if (!Number.isSafeInteger(row) || row < 1) return undefined
  return displayOrder(plan)[row - 1]
}

const options = (value: PlanRenderOptions): { columns: number; theme: PlanTheme } => ({
  columns: Math.max(40, value.columns ?? DEFAULT_COLUMNS),
  theme: value.theme ?? PLAIN,
})

/**
 * The width fitter: the one path every rendered line takes on its way to the
 * terminal — the counts header, the goal, the notices, the post-turn summary and
 * the single-task header included, not only the table rows.
 *
 * `fit` counts terminal cells (never UTF-16 units) and never splits a glyph or
 * an SGR sequence. Wrapping each renderer's lines in this one call is what makes
 * "no line is wider than the terminal" a property of the module instead of a
 * property each renderer has to remember: the counts header alone is 90-94
 * cells, and `/plan <ref>` or `planSummary` carry a title of any length.
 */
const fitLine = (text: string, columns: number): string => fit(text, columns)

const glyph = (status: TaskStatus, theme: PlanTheme): string => {
  const mark = GLYPHS[status]
  if (status === 'in_progress') return theme.cyan(mark)
  if (status === 'done') return theme.green(mark)
  if (status === 'blocked') return theme.yellow(mark)
  if (status === 'cancelled') return theme.dim(mark)
  return mark
}

/**
 * `← a, b, c +2`: the first three dependencies, then how many were left out.
 *
 * Every id goes through the escaper first. A dependency id comes from the file
 * exactly like a title does, and this cell is built from the raw array, so
 * without the escape a hand-edited plan could send an ESC to the terminal
 * through the one field no other renderer touches.
 */
const dependencyLabel = (dependsOn: readonly string[]): string => {
  if (dependsOn.length === 0) return ''
  const shown = dependsOn.slice(0, 3).map(escapeUnsafe).join(', ')
  return dependsOn.length <= 3 ? `← ${shown}` : `← ${shown} +${String(dependsOn.length - 3)}`
}

/** The column plan for one row: the fixed cells give way before the title does. */
function rowWidths(
  columns: number,
  indexWidth: number,
  ownerHint: number,
): { id: number; title: number; dependencies: number; owner: number } {
  // Indent, number, glyph and the four separators: everything that is not a
  // fitted column. The title keeps its floor, then the owner is dropped (it is
  // `main` almost always), then the dependency cell, then the id column. The
  // row is therefore at most `columns` cells wide and never wraps.
  const fixed = 2 + indexWidth + 2 + 3 + 2 + 2 + 2
  let left = Math.max(0, columns - fixed)
  // The owner reserves only the room its longest value needs: `main` costs four
  // cells, not sixteen, and every cell it does not take is a cell of title.
  const owner = Math.min(OWNER_WIDTH, Math.max(0, Math.min(ownerHint, left - MIN_TITLE_WIDTH - ID_WIDTH - DEPENDENCY_WIDTH)))
  left -= owner
  const dependencies = Math.min(DEPENDENCY_WIDTH, Math.max(0, left - MIN_TITLE_WIDTH - ID_WIDTH))
  left -= dependencies
  const id = Math.min(ID_WIDTH, Math.max(0, left - MIN_TITLE_WIDTH))
  left -= id
  return { id, title: Math.max(0, left), dependencies, owner }
}

/** The widest owner in the plan, capped so one long name cannot eat the title. */
const ownerWidthOf = (plan: Plan): number =>
  Math.min(
    OWNER_WIDTH,
    Math.max(1, ...plan.tasks.map((task) => displayCells(escapeUnsafe(task.owner)))),
  )

/** `09:31`: the document's own UTC time; the file writes ISO-8601 UTC. */
const clockOf = (iso: string): string | undefined => {
  const match = /^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})/.exec(iso)
  return match?.[1]
}

/**
 * `/plan` with no argument: the revision, the counts, the goal, then one row per
 * task in display order, numbered so `/plan 3` works on what was printed.
 */
export function planHeaderLines(plan: Plan, render: PlanRenderOptions = {}): readonly string[] {
  const { columns, theme } = options(render)
  const counts = { done: 0, in_progress: 0, pending: 0, blocked: 0, cancelled: 0 }
  for (const task of plan.tasks) counts[task.status] += 1

  const header = [
    theme.bold('plan'),
    `revision ${String(plan.revision)}`,
    plural(plan.tasks.length, 'task', 'tasks'),
    `${String(counts.done)} done`,
    `${String(counts.in_progress)} in progress`,
    `${String(counts.pending)} pending`,
    `${String(counts.blocked)} blocked`,
    `${String(counts.cancelled)} cancelled`,
  ].join(` ${theme.dim('·')} `)

  const lines: string[] = [fitLine(header, columns)]
  if (plan.goal !== null && plan.goal.length > 0) {
    lines.push(fitLine(`goal  ${escapeUnsafe(plan.goal)}`, columns))
  }
  const order = displayOrder(plan)
  if (order.length === 0) {
    lines.push(fitLine(theme.dim('  none yet'), columns))
    return lines
  }
  const indexWidth = String(order.length).length
  const widths = rowWidths(columns, indexWidth, ownerWidthOf(plan))
  for (const [offset, task] of order.entries()) {
    const prefix = `  ${String(offset + 1).padStart(indexWidth)}  ${glyph(task.status, theme)}  ${padTo(
      fit(escapeUnsafe(task.id), widths.id),
      widths.id,
    )}  `
    const title = padTo(fit(escapeUnsafe(task.title), widths.title), widths.title)
    const dependencies =
      widths.dependencies === 0
        ? ''
        : theme.dim(padTo(fit(dependencyLabel(task.dependsOn), widths.dependencies), widths.dependencies))
    const owner = widths.owner === 0 ? '' : theme.dim(fit(escapeUnsafe(task.owner), widths.owner))
    lines.push(fitLine(`${prefix}${title}  ${dependencies}${owner}`, columns))
  }
  return lines
}

/**
 * What a `/plan <n|id>` render needs beyond the geometry: the revision the
 * numbered rows were last printed at.
 */
export interface PlanRefOptions extends PlanRenderOptions {
  /**
   * The revision `/plan` printed its rows at. A row number is bound to it the
   * way `/tools` binds a number to its snapshot; `undefined` means no listing
   * has happened yet, so no number can be stale.
   */
  listedRevision?: number
}

/**
 * `/plan <n|id>`: one task, its edges and the two facts the file records.
 *
 * An unknown reference answers one line naming the range — never a dump of the
 * document, because the user asked about one task and a wall of text hides the
 * answer.
 *
 * A row number only names the task it named when the rows were printed: after a
 * `task.update` bumped the revision, row 2 is a different task, so the number is
 * refused instead of quietly opening the wrong one. An id always resolves,
 * because an id is the document's own name for a task and does not move.
 */
export function planTaskLines(plan: Plan, ref: string, render: PlanRefOptions = {}): readonly string[] {
  const { columns, theme } = options(render)
  const head = `${theme.bold('plan')} ${theme.dim('·')} `
  const wanted = ref.trim()
  const exact = plan.tasks.some((task) => task.id === wanted)
  if (
    !exact &&
    /^\d+$/.test(wanted) &&
    render.listedRevision !== undefined &&
    render.listedRevision !== plan.revision
  ) {
    return [
      fitLine(
        `${head}the plan moved to revision ${String(plan.revision)} since the rows were printed; run /plan again`,
        columns,
      ),
    ]
  }

  const task = resolveTaskRef(plan, ref)
  if (task === undefined) {
    const total = plan.tasks.length
    const range = total === 0 ? 'no rows' : `1-${String(total)} or an id`
    return [
      fitLine(
        `${head}no task ${escapeUnsafe(JSON.stringify(wanted))}; ${plural(total, 'task', 'tasks')}: ${range}`,
        columns,
      ),
    ]
  }

  const index = statusIndex(plan)
  const blocks = plan.tasks.filter((other) => other.dependsOn.includes(task.id)).map((other) => other.id)
  const lines = [
    [
      theme.bold('plan'),
      theme.cyan(escapeUnsafe(task.id)),
      STATUS_WORDS[task.status],
      theme.dim(escapeUnsafe(task.owner)),
    ].join(` ${theme.dim('·')} `),
    `  ${theme.bold(escapeUnsafe(task.title))}`,
  ]

  const label = (name: string): string => theme.dim(name.padEnd(8))
  if (task.dependsOn.length > 0) {
    const after = task.dependsOn
      .map((id) => {
        const status = index.get(id)
        return `${escapeUnsafe(id)} (${status === undefined ? 'missing' : STATUS_WORDS[status]})`
      })
      .join(', ')
    lines.push(`  ${label('after')}${after}`)
  }
  if (blocks.length > 0) {
    lines.push(`  ${label('blocks')}${blocks.map(escapeUnsafe).join(', ')}`)
  }
  if (task.note !== null && task.note.length > 0) {
    lines.push(`  ${label('note')}${escapeUnsafe(task.note)}`)
  }
  const clock = clockOf(task.updatedAt)
  if (clock !== undefined) lines.push(`  ${label('updated')}${clock}`)
  return lines.map((line) => fitLine(line, columns))
}

/**
 * `/plan` when there is nothing to render: no file, or one line saying why it
 * cannot be read. `[]` for a readable plan, so a caller can call it blindly.
 */
export function planNoticeLines(file: PlanFile, render: PlanRenderOptions = {}): readonly string[] {
  const { columns, theme } = options(render)
  if (file.kind === 'ok') return []
  const head = `${theme.bold('plan')} ${theme.dim('·')} `
  if (file.kind === 'missing') return [fitLine(`${head}none in this workspace (${PLAN_PATH})`, columns)]
  return [fitLine(`${head}${theme.red(file.message)}`, columns)]
}

/**
 * The one row printed after a turn whose plan revision moved:
 * `plan · 3/5 · ▸ tests`, or `plan · 5/5 · complete`.
 *
 * `3/5` counts settled work (`done` plus `cancelled`: a cancelled task is a
 * decision, not an open item), so the row answers "how far along is this" in one
 * glance and names the task the agent should be on.
 *
 * The title is fitted to the narrower of 40 cells and the room the head leaves,
 * so the ellipsis lands in the title rather than in the fraction on a narrow
 * terminal.
 */
export function planSummary(plan: Plan, render: PlanRenderOptions = {}): string {
  const { columns } = options(render)
  const total = plan.tasks.length
  if (total === 0) return fitLine('plan · 0 tasks', columns)
  const closed = plan.tasks.filter(isClosed).length
  const head = `plan · ${String(closed)}/${String(total)}`
  if (closed === total) return fitLine(`${head} · complete`, columns)
  const next = currentTask(plan) ?? displayOrder(plan).find((task) => !isClosed(task))
  if (next === undefined) return fitLine(`${head} · complete`, columns)
  const room = Math.min(SUMMARY_TITLE_WIDTH, Math.max(1, columns - displayCells(head) - 3))
  return fitLine(`${head} · ▸ ${fit(escapeUnsafe(next.title), room)}`, columns)
}

/** The footer segment: `plan 3/5`. The caller adds `plan !` for an unreadable file. */
export function planFooter(plan: Plan): string {
  const closed = plan.tasks.filter(isClosed).length
  return `plan ${String(closed)}/${String(plan.tasks.length)}`
}
