/**
 * The workspace plan as the console sees it: whatever the file says, in one of
 * three shapes, and never an exception.
 *
 * The plan is the agent's document, so the console's job is narrow: read it,
 * order it so the current task is first, and print it. These checks pin the
 * three things a hand-written formatter gets wrong — a missing or corrupt file,
 * the row order, and which row `/plan <n|id>` means.
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  MAX_PLAN_BYTES,
  PLAN_PATH,
  currentTask,
  displayOrder,
  planFooter,
  planHeaderLines,
  planNoticeLines,
  planSummary,
  planTaskLines,
  readPlanFile,
  resolveTaskRef,
  unblockedTasks,
  type Plan,
  type PlanRenderOptions,
  type PlanTask,
  type PlanTheme,
  type TaskStatus,
} from '../plan-state.ts'
import { displayCells, stripAnsi } from '../width.ts'

const workspaces: string[] = []

/** A scratch workspace, so a read can never touch this checkout's `.z1/`. */
function workspace(contents?: string): string {
  const root = mkdtempSync(join(tmpdir(), 'z1-plan-'))
  workspaces.push(root)
  if (contents !== undefined) {
    mkdirSync(join(root, '.z1'), { recursive: true })
    writeFileSync(join(root, '.z1', 'plan.json'), contents)
  }
  return root
}

process.on('exit', () => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true })
})

let clock = 0
function task(
  id: string,
  status: TaskStatus,
  options: { title?: string; dependsOn?: string[]; note?: string | null; owner?: string } = {},
): PlanTask {
  clock += 1
  return {
    id,
    title: options.title ?? `Task ${id}`,
    status,
    dependsOn: options.dependsOn ?? [],
    owner: options.owner ?? 'main',
    note: options.note ?? null,
    createdAt: '2026-02-03T09:12:44.118Z',
    updatedAt: `2026-02-03T09:${String(clock % 60).padStart(2, '0')}:00.000Z`,
  }
}

function plan(tasks: PlanTask[], goal: string | null = null): Plan {
  return {
    schemaVersion: 1,
    revision: 3,
    goal,
    createdAt: '2026-02-03T09:12:44.118Z',
    updatedAt: '2026-02-03T09:31:02.004Z',
    tasks,
  }
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

/** A real accent set, so a fitted line is measured with its SGR bytes in place. */
const accents: PlanTheme = {
  dim: (text) => `\x1b[2m${text}\x1b[0m`,
  bold: (text) => `\x1b[1m${text}\x1b[0m`,
  cyan: (text) => `\x1b[36m${text}\x1b[0m`,
  green: (text) => `\x1b[32m${text}\x1b[0m`,
  red: (text) => `\x1b[31m${text}\x1b[0m`,
  yellow: (text) => `\x1b[33m${text}\x1b[0m`,
}

/**
 * Every line the console can print about one plan at one width: the table, both
 * `/plan <ref>` shapes, the refusal a stale row number earns, the two degenerate
 * notices and the post-turn row.
 *
 * The width invariant is asserted over this list rather than over the rows: the
 * counts header alone is 90-94 cells, and a test that skips it (`.slice(2)`)
 * cannot see the line that overflows first.
 */
function everyLine(subject: Plan, render: PlanRenderOptions): readonly string[] {
  return [
    ...planHeaderLines(subject, render),
    ...planTaskLines(subject, subject.tasks[0]?.id ?? '1', { ...render, listedRevision: subject.revision }),
    ...planTaskLines(subject, 'tets', render),
    ...planTaskLines(subject, '2', { ...render, listedRevision: subject.revision - 1 }),
    ...planNoticeLines({ kind: 'missing' }, render),
    ...planNoticeLines({ kind: 'error', message: `cannot read ${PLAN_PATH}: ${'x'.repeat(400)}` }, render),
    planSummary(subject, render),
  ]
}

// ------------------------------------------------------- 34. never a crash
{
  const empty = workspace()
  const missing = readPlanFile(empty)
  assert.equal(missing.kind, 'missing', 'no file is a value, not an error')
  assert.deepEqual(
    planNoticeLines(missing),
    ['plan · none in this workspace (.z1/plan.json)'],
    'a plan nobody wrote is one line, never an empty table',
  )
  assert.deepEqual(
    readPlanFile(join(empty, 'does-not-exist')),
    { kind: 'missing' },
    'a workspace that does not exist is missing too',
  )

  // A `.z1` that is a file rather than a directory is the same answer.
  const notADir = mkdtempSync(join(tmpdir(), 'z1-plan-'))
  workspaces.push(notADir)
  writeFileSync(join(notADir, '.z1'), 'not a directory')
  assert.equal(readPlanFile(notADir).kind, 'missing', 'ENOTDIR reads as missing')
}

{
  const corrupt = workspace('{ "schemaVersion": 1, "tasks": [')
  const file = readPlanFile(corrupt)
  assert.equal(file.kind, 'error', 'a broken file is an error value')
  if (file.kind !== 'error') throw new Error('unreachable')
  assert.ok(file.message.includes('not valid JSON'), 'and it says what is wrong')
  assert.ok(
    /\d+ bytes\)/.test(file.message),
    'and names the size, which is all a reader needs to decide what to do',
  )
  const lines = planNoticeLines(file)
  assert.equal(lines.length, 1, 'exactly one line for a corrupt plan')
  assert.ok(lines[0]?.startsWith('plan · cannot read .z1/plan.json: '), 'one `plan ·` prefixed line')
  assert.ok(!lines[0]?.includes('\n'), 'never a second line')
  // The document itself must not be quoted back at the terminal.
  assert.ok(!lines[0]?.includes('schemaVersion'), 'the message carries no part of the document')
}

{
  // Valid JSON that is not a plan: reported whole, never half-rendered.
  for (const [body, needle] of [
    ['[]', 'not a JSON object'],
    ['null', 'not a JSON object'],
    [json({ schemaVersion: 1, revision: 0, tasks: [] }), 'revision is not a positive integer'],
    [json({ schemaVersion: 1, revision: 1 }), 'tasks is not an array'],
    [
      json({ schemaVersion: 1, revision: 1, tasks: [{ id: 'a', title: 'A', status: 'doing' }] }),
      'tasks[0].status is not a known status',
    ],
    [
      json({ schemaVersion: 1, revision: 1, tasks: [{ id: 'a', title: 'A', status: 'pending', dependsOn: [1] }] }),
      'tasks[0].dependsOn is not a list of ids',
    ],
    [json({ schemaVersion: 1, revision: 1, tasks: ['nope'] }), 'tasks[0] is not an object'],
  ] as const) {
    const file = readPlanFile(workspace(body))
    assert.equal(file.kind, 'error', `${body} is rejected`)
    if (file.kind !== 'error') throw new Error('unreachable')
    assert.ok(file.message.includes(needle), `${body} → ${file.message}`)
    assert.ok(!file.message.includes('\n'), 'every reason is one line')
  }
}

{
  // A newer writer is a different problem from a broken file: the message is a
  // sentence and the fix is to upgrade, not to delete.
  const file = readPlanFile(workspace(json({ schemaVersion: 2, revision: 1, tasks: [] })))
  assert.equal(file.kind, 'error')
  if (file.kind !== 'error') throw new Error('unreachable')
  assert.equal(file.message, '.z1/plan.json has schemaVersion 2; this build reads 1')
  assert.deepEqual(planNoticeLines(file), ['plan · .z1/plan.json has schemaVersion 2; this build reads 1'])

  const absent = readPlanFile(workspace(json({ revision: 1, tasks: [] })))
  assert.equal(absent.kind, 'error')
  if (absent.kind !== 'error') throw new Error('unreachable')
  assert.ok(absent.message.includes('has no schemaVersion'), 'a missing version is named as missing')

  // A version that is there but of the wrong type is not "absent": saying it is
  // missing sends the reader looking for a field the file clearly has.
  for (const [value, kind] of [
    ['1', 'string'],
    [null, 'null'],
    [[1], 'array'],
    [true, 'boolean'],
  ] as const) {
    const file = readPlanFile(workspace(json({ schemaVersion: value, revision: 1, tasks: [] })))
    assert.equal(file.kind, 'error')
    if (file.kind !== 'error') throw new Error('unreachable')
    assert.equal(
      file.message,
      `.z1/plan.json has schemaVersion of the wrong type (${kind}); this build reads 1`,
      `${JSON.stringify(value)} is a wrong type, not an absent field`,
    )
    assert.ok(!file.message.includes('no schemaVersion'), 'and it never claims the field is missing')
  }
}

{
  // Over the tool's cap: reported from the size, never parsed into memory first.
  const oversized = workspace(' '.repeat(MAX_PLAN_BYTES + 1))
  const file = readPlanFile(oversized)
  assert.equal(file.kind, 'error', 'an oversized file is reported, not parsed')
  if (file.kind !== 'error') throw new Error('unreachable')
  assert.ok(file.message.includes('over the 262144-byte cap'), file.message)
  assert.equal(
    file.message,
    `cannot read ${PLAN_PATH}: ${String(MAX_PLAN_BYTES + 1)} bytes, over the ${String(MAX_PLAN_BYTES)}-byte cap`,
    'the message names the size the stat reported',
  )

  // The cap is `>` rather than `>=`: a file exactly at 262144 bytes is still a
  // plan, and its own parse error is what a reader sees.
  const atCap = readPlanFile(workspace(' '.repeat(MAX_PLAN_BYTES)))
  assert.equal(atCap.kind, 'error')
  if (atCap.kind !== 'error') throw new Error('unreachable')
  assert.ok(atCap.message.includes('not valid JSON'), `at the cap the parse decides: ${atCap.message}`)

  // A directory where the file belongs is an error value, never a throw.
  const directory = workspace()
  mkdirSync(join(directory, '.z1', 'plan.json'), { recursive: true })
  const asDirectory = readPlanFile(directory)
  assert.equal(asDirectory.kind, 'error', 'a directory reads as an error, not as a crash')
}

// ------------------------------------------------------------ a readable plan
const five = plan(
  [
    task('read-meta-js', 'done', { title: 'Read z1-tools/lib/meta.js' }),
    task('write-plan-tools', 'in_progress', {
      title: 'Add plan.read, plan.write and task.update',
      dependsOn: ['read-meta-js'],
      note: 'z1-tools/lib/plan.js',
    }),
    task('prompt', 'pending', { title: 'Add the core.plan section' }),
    task('tests', 'pending', { title: 'Unit tests for the plan tools', dependsOn: ['write-plan-tools'] }),
    task('live-run', 'blocked', { title: 'One live model run through z1', dependsOn: ['tests'] }),
  ],
  'Ship item 1: tasks and a plan the agent owns',
)

/**
 * A plan built to overflow every column at once — a 48-character id, a 400-cell
 * title with wide glyphs, four dependencies, a 2000-character note and a long
 * owner — so the width invariant is measured against the worst line the file can
 * produce, not only against the reference document.
 */
const wide = plan(
  [
    task('w'.repeat(48), 'in_progress', {
      title: `${'T'.repeat(400)} 日本語 😀`,
      dependsOn: ['a'.repeat(48), 'b'.repeat(48), 'c'.repeat(48), 'd'.repeat(48)],
      note: 'n'.repeat(2000),
      owner: `subagent:${'o'.repeat(55)}`,
    }),
    task('z', 'cancelled', { title: 'cancelled, so the summary has no current task to name' }),
  ],
  'G'.repeat(400),
)

{
  const read = readPlanFile(workspace(json(five)))
  assert.equal(read.kind, 'ok', 'a plan the tools wrote reads back')
  if (read.kind !== 'ok') throw new Error('unreachable')
  assert.equal(read.plan.revision, 3)
  assert.equal(read.plan.tasks.length, 5)
  assert.deepEqual(planNoticeLines(read), [], 'a readable plan has no notice to print')

  // Unknown keys are dropped, the way the tools' reader drops them, so a round
  // trip never shows the console something the model cannot patch.
  const extra = readPlanFile(
    workspace(json({ ...five, unknownTop: true, tasks: [{ ...five.tasks[0], unknownTask: 1 }] })),
  )
  assert.equal(extra.kind, 'ok')
  if (extra.kind !== 'ok') throw new Error('unreachable')
  assert.ok(!('unknownTop' in extra.plan), 'an unknown document key is dropped')
  assert.ok(!('unknownTask' in (extra.plan.tasks[0] ?? {})), 'an unknown task key is dropped')
}

// ------------------------------------------------------------ 35. row order
{
  const mixed = plan([
    task('closed', 'done'),
    task('cancelled-one', 'cancelled'),
    task('blocked-one', 'blocked', { dependsOn: ['open-dep'] }),
    task('waiting', 'pending', { dependsOn: ['open-dep'] }),
    task('ready', 'pending'),
    task('open-dep', 'in_progress'),
    task('ready-late', 'pending', { dependsOn: ['closed'] }),
  ])
  assert.deepEqual(
    displayOrder(mixed).map((entry) => entry.id),
    ['open-dep', 'ready', 'ready-late', 'waiting', 'blocked-one', 'closed', 'cancelled-one'],
    'in_progress, unblocked pending, blocked pending, blocked, done, cancelled',
  )
  assert.deepEqual(
    unblockedTasks(mixed).map((entry) => entry.id),
    ['ready', 'ready-late'],
    'a cancelled dependency no longer blocks: the work will not happen',
  )
  assert.equal(currentTask(mixed)?.id, 'open-dep', 'the task in progress is the current one')
  assert.equal(
    currentTask(plan([task('ready', 'pending'), task('open-dep', 'in_progress')]))?.id,
    'open-dep',
    'in_progress wins wherever it sits in the file',
  )
  assert.equal(currentTask(plan([task('done', 'done')])), undefined, 'nothing open means no current task')
  assert.deepEqual(
    displayOrder(plan([task('b', 'pending'), task('a', 'pending')])).map((entry) => entry.id),
    ['b', 'a'],
    'file order inside a group',
  )
}

// ------------------------------------------------------ 36. `/plan <n|id>`
{
  // Display order for `five` is write-plan-tools, prompt, tests, live-run,
  // read-meta-js — the file order is not the row order.
  const order = displayOrder(five).map((entry) => entry.id)
  assert.deepEqual(order, ['write-plan-tools', 'prompt', 'tests', 'live-run', 'read-meta-js'])
  assert.equal(resolveTaskRef(five, '2')?.id, 'prompt', '/plan 2 is the second displayed row')
  assert.equal(resolveTaskRef(five, '1')?.id, 'write-plan-tools')
  assert.equal(resolveTaskRef(five, '5')?.id, 'read-meta-js', 'the last row is the done one')
  assert.equal(resolveTaskRef(five, 'read-meta-js')?.id, 'read-meta-js', 'an id resolves to itself')
  assert.equal(resolveTaskRef(five, '6'), undefined, 'there is no sixth row')
  assert.equal(resolveTaskRef(five, '0'), undefined, 'rows are 1-based')
  assert.equal(resolveTaskRef(five, 'tets'), undefined, 'an unknown id is unknown')
  assert.equal(resolveTaskRef(five, '  prompt  ')?.id, 'prompt', 'the reference is trimmed')

  // A numeric id is the one case where the two forms collide. The tools reject
  // such an id, so only the tolerant console can produce it — and there the
  // exact id must win, or `/plan` would silently open a different task.
  const collision = plan([task('a', 'pending'), task('b', 'pending'), task('3', 'pending')])
  assert.equal(resolveTaskRef(collision, '3')?.id, '3', 'an exact id wins over a row number')

  // The lines themselves: one task, then its edges.
  const lines = planTaskLines(five, 'write-plan-tools')
  assert.equal(lines[0], 'plan · write-plan-tools · in progress · main')
  assert.equal(lines[1], '  Add plan.read, plan.write and task.update')
  assert.ok(lines.some((line) => line === '  after   read-meta-js (done)'), 'a dependency names its status')
  assert.ok(lines.some((line) => line === '  blocks  tests'), 'the tasks this one releases')
  assert.ok(lines.some((line) => line === '  note    z1-tools/lib/plan.js'), 'the note carries the file')
  assert.ok(
    lines.some((line) => /^ {2}updated \d{2}:\d{2}$/.test(line)),
    'the update time is the file\'s own HH:MM',
  )
  assert.deepEqual(planTaskLines(five, '2').slice(0, 2), planTaskLines(five, 'prompt').slice(0, 2))

  // An unknown reference says so and names the range: never a dump of the file.
  assert.deepEqual(planTaskLines(five, 'tets'), ['plan · no task "tets"; 5 tasks: 1-5 or an id'])
  assert.equal(planTaskLines(five, 'tets').length, 1, 'one line, not the document')
}

// ------------------------------------------- a stale row number is refused
{
  // `/plan` numbered its rows at revision 3. After a `task.update` bumped the
  // file to 4, "2" names a different task, so it is refused; an id never moves.
  const moved = { ...five, revision: 4 }
  const stale = planTaskLines(moved, '2', { listedRevision: 3 })
  assert.equal(stale.length, 1, 'one line, not the document')
  assert.equal(stale[0], 'plan · the plan moved to revision 4 since the rows were printed; run /plan again')

  assert.equal(
    planTaskLines(moved, 'prompt', { listedRevision: 3 })[0],
    'plan · prompt · pending · main',
    'an id resolves across revisions: only a row number is bound to one',
  )
  assert.equal(
    planTaskLines(moved, '2', { listedRevision: 4 })[0],
    'plan · prompt · pending · main',
    'the same revision resolves the number',
  )
  assert.equal(
    planTaskLines(five, '2', {})[0],
    'plan · prompt · pending · main',
    'before any listing a number is not stale, it is just unbound',
  )
  // An exact id beats the row it would otherwise outrank, stale or not.
  const collision = plan([task('a', 'pending'), task('b', 'pending'), task('3', 'pending')])
  assert.equal(planTaskLines({ ...collision, revision: 9 }, '3', { listedRevision: 1 })[0], 'plan · 3 · pending · main')
}

// ------------------------------------------------- 37. the post-turn row
{
  const three = plan([
    task('a', 'done'),
    task('b', 'done'),
    task('c', 'cancelled'),
    task('d', 'pending', { title: 'tests' }),
    task('e', 'pending', { title: 'console', dependsOn: ['d'] }),
  ])
  assert.equal(planSummary(three), 'plan · 3/5 · ▸ tests', 'settled work over the total, then the next task')
  // 3 settled of 5, and the current task is the first one that can start.
  assert.equal(currentTask(three)?.id, 'd')
  assert.equal(
    planSummary(plan([task('a', 'done'), task('b', 'done'), task('c', 'cancelled')])),
    'plan · 3/3 · complete',
    'every row settled reads complete',
  )
  assert.equal(
    planSummary(plan([task('a', 'done'), task('b', 'done'), task('c', 'cancelled'), task('d', 'done'), task('e', 'cancelled')])),
    'plan · 5/5 · complete',
  )
  // A long title is cut in cells, so the row never wraps.
  const long = planSummary(plan([task('a', 'pending', { title: 'x'.repeat(200) })]))
  assert.ok(long.startsWith('plan · 0/1 · ▸ xxx'))
  assert.ok(displayCells(long) <= 'plan · 0/1 · ▸ '.length + 40, 'the title is fitted to 40 cells')
  assert.ok(long.endsWith('…'), 'and says it was cut')
  assert.equal(planSummary(plan([])), 'plan · 0 tasks', 'an empty plan has no fraction to report')

  assert.equal(planFooter(three), 'plan 3/5')
  assert.equal(planFooter(plan([])), 'plan 0/0')
}

// --------------------------------------------------------- the bare `/plan`
{
  // 120 cells, like a real terminal: the layout is width-driven, and this is
  // the width at which the reference titles fit uncut.
  const lines = planHeaderLines(five, { columns: 120 })
  assert.equal(
    lines[0],
    'plan · revision 3 · 5 tasks · 1 done · 1 in progress · 2 pending · 1 blocked · 0 cancelled',
    'revision, count, then the five counts in the tool\'s fixed order',
  )
  assert.equal(lines[1], 'goal  Ship item 1: tasks and a plan the agent owns')
  assert.equal(lines.length, 2 + 5, 'one row per task')

  const row = lines[2] ?? ''
  assert.ok(row.startsWith('  1  [~]  write-plan-tools'), `the first row is the current task: ${row}`)
  assert.ok(row.includes('Add plan.read, plan.write and task.update'), 'the title is on the row')
  assert.ok(row.includes('← read-meta-js'), 'the dependencies are dim, on the row')
  assert.ok(row.trimEnd().endsWith('main'), 'the owner closes the row')

  // `[ ]` rows have no `←`; the deps cell stays blank so the owner lines up.
  const promptRow = lines[3] ?? ''
  assert.ok(promptRow.startsWith('  2  [ ]  prompt'), promptRow)
  assert.ok(!promptRow.includes('←'), 'no edge, no arrow')

  // Every glyph is the tool's own, in colour when the caller passes accents.
  const coloured = planHeaderLines(five, { theme: accents })
  assert.ok(coloured.some((line) => line.includes('\x1b[36m[~]\x1b[0m')), '[~] is cyan')
  assert.ok(coloured.some((line) => line.includes('\x1b[32m[x]\x1b[0m')), '[x] is green')
  assert.ok(coloured.some((line) => line.includes('\x1b[33m[!]\x1b[0m')), '[!] is yellow')
  assert.ok(
    coloured.every((line) => displayCells(line) === displayCells(stripAnsi(line)) || line.includes('\x1b[')),
    'the accents are the only escape bytes',
  )
  // A cancelled row is dim, and the plain theme prints the same text. No goal
  // line here, so the row is the second line of the block.
  const cancelledRow = planHeaderLines(plan([task('gone', 'cancelled')]), { theme: accents })[1] ?? ''
  assert.ok(cancelledRow.startsWith('  1  \x1b[2m[-]\x1b[0m'))
  assert.ok((planHeaderLines(plan([task('gone', 'cancelled')]))[1] ?? '').includes('[-]  gone'))

  // Widths: every line the console prints for this plan — header, goal, rows,
  // both `/plan <ref>` shapes, the stale-row refusal, the notices and the
  // post-turn row — fits 40, 80 and 200 cells, with and without SGR accents.
  // The header is not exempt: it is the widest fixed line in the module.
  for (const columns of [40, 80, 200]) {
    for (const subject of [five, wide]) {
      for (const render of [{ columns }, { columns, theme: accents }] as const) {
        for (const [index, line] of everyLine(subject, render).entries()) {
          assert.ok(
            displayCells(line) <= columns,
            `line ${String(index)} fits ${String(columns)} cells at ${String(displayCells(line))}: ${line}`,
          )
          assert.ok(!line.includes('\n'), 'every rendered line is one physical line')
        }
      }
    }
  }

  // The header is the line that used to overflow first: cut with an ellipsis on
  // a narrow terminal, whole when the terminal is wide enough for it.
  const narrowHeader = planHeaderLines(five, { columns: 40 })[0] ?? ''
  assert.ok(narrowHeader.endsWith('…'), `the 40-cell header is fitted: ${narrowHeader}`)
  assert.ok(narrowHeader.startsWith('plan · revision 3'), 'and still says what it is')
  assert.ok(
    !((planHeaderLines(five, { columns: 200 })[0] ?? '').endsWith('…')),
    'a 200-cell terminal shows the whole header',
  )
}

// ------------------------------------------------------ an empty plan, one task
{
  const empty = plan([])
  assert.deepEqual(planHeaderLines(empty), [
    'plan · revision 3 · 0 tasks · 0 done · 0 in progress · 0 pending · 0 blocked · 0 cancelled',
    '  none yet',
  ])
  assert.deepEqual(planHeaderLines({ ...empty, goal: 'Ship it' })[1], 'goal  Ship it')
  // A one-task plan is a header and one row — never an empty table.
  assert.equal(planHeaderLines(plan([task('a', 'pending')])).length, 2)
  // A 20-column request is lifted to the 40-cell floor rather than unfitting the row.
  assert.equal(planHeaderLines(plan([task('a', 'pending')]), { columns: 20 }).length, 2)

  // A goal is one line even when the file says otherwise.
  const wrapped = plan([], 'first\nsecond')
  assert.equal(planHeaderLines(wrapped).length, 3, 'a newline in the goal cannot add a row')
  assert.ok(!planHeaderLines(wrapped).join('\n').includes('\nsecond'))
}

// ------------------------------------------------------------ terminal safety
{
  // A hand-edited title cannot drive the terminal: escapes are escaped, and the
  // row still occupies its column budget.
  const hostile = plan([
    task('a', 'pending', { title: '\u001b[2Jcleared\u200b', note: '\u001b]0;pwned' }),
  ])
  const lines = planHeaderLines(hostile)
  assert.ok(!lines.join('\n').includes('\u001b'), 'no ESC byte reaches the row')
  assert.ok(lines[1]?.includes('\\u001b[2Jcleared\\u200b'), 'the title is escaped, not silently dropped')
  const detail = planTaskLines(hostile, 'a')
  assert.ok(detail.some((line) => line.includes('\\u001b]0;pwned')), 'the note is escaped too')
  assert.ok(detail.every((line) => !line.includes('\u001b')), 'the detail view is safe as well')

  // The dependency cell is the one field built straight from a raw array, so it
  // is the one that used to leak an ESC to the terminal.
  const hostileEdge = plan([
    task('needs', 'pending', { dependsOn: ['\u001b[31m'] }),
  ])
  const edgeRows = planHeaderLines(hostileEdge, { columns: 120 })
  assert.ok(
    edgeRows.every((line) => !line.includes('\u001b')),
    `no ESC reaches a row through the dependency cell: ${edgeRows.join(' | ')}`,
  )
  assert.ok(
    edgeRows.some((line) => line.includes('← \\u001b[31m')),
    'the dependency id is escaped and still visible, not silently dropped',
  )
  const edgeDetail = planTaskLines(hostileEdge, 'needs', { columns: 120 })
  assert.ok(edgeDetail.every((line) => !line.includes('\u001b')), 'nor through `after` in the detail view')
  assert.ok(edgeDetail.some((line) => line.includes('\\u001b[31m (missing)')), 'escaped, and still named as unknown')

  // A hostile id in the reference itself is escaped in the refusal line.
  const refusal = planTaskLines(hostileEdge, '\u001b[2J', { columns: 200 })
  assert.equal(refusal.length, 1)
  assert.ok(refusal[0]?.includes('\\u001b[2J'), 'the refused reference is escaped')
  assert.ok(!refusal[0]?.includes('\u001b'), 'and cannot clear the screen')
}

// ------------------------------------------------ reading never writes a plan
{
  const untouched = workspace()
  readPlanFile(untouched)
  assert.equal(readPlanFile(untouched).kind, 'missing', 'a read creates nothing')
  const corrupt = workspace('{')
  const before = readPlanFile(corrupt)
  assert.equal(before.kind, 'error')
  assert.equal(readPlanFile(corrupt).kind, 'error', 'a corrupt file is still corrupt after a read')
}

// The footer segment is the same fraction the post-turn row prints first.
assert.equal(planFooter(five), 'plan 1/5', 'only read-meta-js is settled')
assert.ok(
  planSummary(five).startsWith('plan · 1/5 · ▸ Add plan.read'),
  'the in-progress task is the one the row names',
)
assert.ok(displayCells(planSummary(five)) <= 60, 'and the row stays one short line')

console.log('PASS: plan-state (tolerant read, derived order, both reference forms, degenerate lines)')
