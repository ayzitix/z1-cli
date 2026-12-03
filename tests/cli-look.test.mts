/**
 * The look of the transcript: what a row says and how much of it.
 *
 * These are the four changes that made the output readable, pinned so they
 * cannot silently regress:
 *
 * 1. a call is a verb and its target (`Read package.json`), never argument JSON;
 * 2. a result says what came back (`Read 7 lines`), not how long it took;
 * 3. a failure names the code and the sentence, not the absolute path;
 * 4. the user's words start the turn frame and follow the terminal width.
 */

import assert from 'node:assert/strict'
import { terminalMath, textColor } from '../rich-text.ts'
import { cursorPosition, layoutRows } from '../chat-canvas.ts'
import { shortError } from '../view.ts'
import { callLine, resultSummary } from '../tool-label.ts'
import { changedTerminalRows, layoutTranscriptLine, plainTranscriptLine, userTranscriptLines, wrapTranscriptText } from '../transcript.ts'
import { displayCells, stripAnsi } from '../width.ts'

// --------------------------- failures

// The headline case: the tool decorates the message with the file it already
// named in the call row, and the absolute path is where the home directory is.
{
  const raw =
    'cannot read "tests/does-not-exist.ts": ENOENT: no such file or directory, lstat \'C:\\Users\\oleksii\\Documents\\z1-projects\\z1-cli\\tests\\does-not-exist.ts\''
  const short = shortError(raw)
  assert.match(short, /^ENOENT/, 'the code leads, without the tool prefix')
  assert.ok(!short.includes('cannot read'), 'the call row already says what could not be read')
  assert.ok(!short.includes('C:\\Users'), 'the home directory is not the failure')
  assert.ok(short.includes('does-not-exist.ts'), 'the file name survives: it identifies the failure')
}

// A relative path is the file's own name and must not be mangled. The first
// version of this function matched a bare `/` and turned
// `tests/does-not-exist.ts` into `testsdoes-not-exist.ts`.
{
  const short = shortError('cannot read "tests/does-not-exist.ts": ENOENT: no such file or directory')
  assert.ok(short.includes('ENOENT'), 'the code is kept')
  assert.ok(!short.includes('testsdoes'), 'a relative path is not joined to its own prefix')
}

// A POSIX absolute path is shortened the same way as a Windows one.
{
  const short = shortError("ENOENT: no such file or directory, open '/home/u/projects/app/x.ts'")
  assert.ok(!short.startsWith('/home'), 'the root is dropped')
  assert.ok(short.includes('x.ts'), 'and the file name is kept')
}

// A message with no path is untouched apart from whitespace.
assert.equal(shortError('exit 1'), 'exit 1')
assert.equal(shortError('  exit   1  '), 'exit 1', 'runs of whitespace collapse')

// A very long message is capped rather than wrapping the row.
{
  const long = `E: ${'x'.repeat(400)}`
  const short = shortError(long)
  assert.ok(short.length <= 100, 'the row stays one line')
  assert.ok(short.endsWith('…'), 'and says it was cut')
}

// --------------------------- the user's own words

{
  const lines = userTranscriptLines('Перевір 日本語\r\nAnother row')
  assert.deepEqual(lines.map(plainTranscriptLine), ['❯ Перевір 日本語', '  Another row'])
  for (const width of [6, 28, 110]) {
    const rows = lines.flatMap((line) => layoutTranscriptLine(line, width, true))
    assert.ok(rows.every((row) => row.startsWith('\x1b[48;5;237;97m') && row.endsWith('\x1b[0m')))
    assert.ok(rows.every((row) => displayCells(row) === width))
    assert.ok(stripAnsi(rows[0]!).startsWith(width === 6 ? '⬡ ' : '┌─ ⬡ '))
    assert.match(rows[0]!, /\x1b\[38;2;163;230;53m⬡\x1b\[97m/)
    if (width > 6) assert.match(rows[0]!, /\x1b\[97m┌─ /)
    if (width === 6) assert.ok(rows.length > 2)
    else assert.equal(rows.length, 2)
  }
  assert.deepEqual(layoutTranscriptLine(lines[0]!, 110, false), ['┌─ ⬡ Перевір 日本語'])
  assert.deepEqual(layoutTranscriptLine(lines[1]!, 12, false), ['│ Another ', '│ row'])
  assert.deepEqual(layoutTranscriptLine(userTranscriptLines('/view', false)[0]!, 20, false), ['❯ /view'])
  assert.deepEqual(wrapTranscriptText('1234\t世界\x08\rnext', 7), ['1234   ', '世界nex', 't'])
  assert.deepEqual(wrapTranscriptText('\x1b[36mlong row\x1b[0m', 4), ['\x1b[36mlong', '\x1b[36mrow\x1b[0m'])
  const draft = layoutRows('один друг далі', 4)
  assert.deepEqual(draft.map(row => row.text), ['один', 'друг', 'далі'])
  assert.deepEqual(cursorPosition(draft, 5), { row: 1, col: 0 })
}

{
  const rows = layoutTranscriptLine({ turn: 'body', text: 'Перевір 日本語' }, 13, true)
  assert.deepEqual(rows.map(stripAnsi), ['│ Перевір ', '│ 日本語'])
  assert.ok(rows.every((row) => row.startsWith('\x1b[97m│ ')))
  assert.deepEqual(layoutTranscriptLine({ turn: 'body', text: '  code' }, 20, false), ['│   code'])
  const tool = layoutTranscriptLine({ turn: 'tool', text: '\x1b[1m⬢\x1b[0m Read guide.md' }, 35, true)
  assert.deepEqual(tool.map(stripAnsi), ['⬢ Read guide.md'])
  assert.match(tool[0]!, /^\x1b\[97m⬢/)
  const coloredTool = (ordinal: number, color = true): string =>
    layoutTranscriptLine({ turn: 'tool', text: '⬢ Read guide.md', ordinal }, 35, color)[0]!
  assert.equal(new Set(Array.from({ length: 20 }, (_, index) => coloredTool(index + 1))).size, 20)
  assert.equal(coloredTool(40), coloredTool(20))
  assert.equal(coloredTool(41), coloredTool(1))
  assert.match(coloredTool(1), /^\x1b\[38;2;40;118;217m⬢\x1b\[97m Read guide\.md$/)
  assert.equal(coloredTool(41, false), '⬢ Read guide.md')
  assert.deepEqual(layoutTranscriptLine({ turn: 'tool', text: '⬡ Read notes' }, 8, false), ['⬡ Read ', '│ notes'])
  assert.deepEqual(layoutTranscriptLine({ turn: 'body', text: '⬢ A quote' }, 20, false), ['│ ⬢ A quote'])
  const ending = layoutTranscriptLine({ turn: 'end', text: 'done · 1s' }, 20, true)
  const report = layoutTranscriptLine({ turn: 'start', text: 'subagent finished · reporting back' }, 60, true)
  const working = layoutTranscriptLine({ turn: 'activity', text: '∴ working · 29s' }, 60, true)
  assert.deepEqual(working.map(stripAnsi), ['└─ ∴ working · 29s'])
  assert.deepEqual(report.map(stripAnsi), ['┌─ ⬡ subagent finished · reporting back'])
  assert.ok(!report[0]!.includes('\x1b[48;'))
  assert.deepEqual(ending.map(stripAnsi), ['└─ ⬡ done · 1s'])
  assert.match(ending[0]!, /^\x1b\[97m└─ \x1b\[38;2;163;230;53m⬡\x1b\[97m /)
}

{
  const previous = ['reply so far', '┌──────────┐', '│ my draft │', '└──────────┘']
  const next = ['reply grows', ...previous.slice(1)]
  assert.equal(changedTerminalRows(previous, next, 20, 8), '\x1b[8;1H\x1b[0mreply grows\x1b[0m\x1b[K')
  assert.equal(changedTerminalRows(next, next, 20, 8), '')
}

// The exact complaint that started this work: `read({"path":"a.ts"})`.
{
  const line = callLine('read', { path: 'a.ts' })
  assert.equal(line, 'Read a.ts')
  assert.ok(!line.includes('{'), 'no JSON object')
  assert.ok(!line.includes('"'), 'no JSON quotes')
}

// --------------------------- help follows the terminal width
{
  const model = { command: '/model', args: '<provider/model>', description: 'Switch the model' }
  const context = { command: '/context', description: 'Show context usage' }
  const [modelRow] = layoutTranscriptLine(model, 80, true).map(stripAnsi)
  const [contextRow] = layoutTranscriptLine(context, 80, true).map(stripAnsi)
  assert.equal(modelRow.indexOf('Switch'), contextRow.indexOf('Show'))
  assert.deepEqual(layoutTranscriptLine(model, 38, false), ['  /model <provider/model>', '    Switch the model'])

  const clipboard = { command: '/paste', description: 'Attach an image from the Windows clipboard' }
  assert.deepEqual(
    layoutTranscriptLine(clipboard, 32, true).map(row => stripAnsi(row).trimEnd()),
    ['  /paste', '    Attach an image from the', '    Windows clipboard'],
  )
}

// --------------------------- the result row is not telemetry

// `✓ 408ms · 163 B` answers a question nobody asked; `Read 7 lines` is the
// answer to "did it work".
{
  const summary = resultSummary('read', 'a\nb\nc\nd\ne\nf\ng')
  assert.equal(summary, 'Read 7 lines')
  assert.ok(!/\d+ms/.test(summary ?? ''), 'no duration in the result row')
}

console.log('PASS: cli-look (short failures, human call rows, result summaries)')

assert.equal(terminalMath(String.raw`\frac{\alpha_1}{\sqrt{x^2}}`), '(α₁)/(√(x²))')
assert.equal(terminalMath(String.raw`\int_{0}^{\infty} e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}`), '∫₀^(∞) e^(-x²) dx = (√(π))/(2)')
assert.equal(terminalMath(String.raw`\begin{matrix}x^2\end{matrix}`), String.raw`\begin{matrix}x^2\end{matrix}`)
assert.equal(textColor('#123abc'), '38;2;18;58;188')
assert.equal(textColor('constructor'), undefined)
