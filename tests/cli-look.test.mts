/**
 * The look of the transcript: what a row says and how much of it.
 *
 * These are the four changes that made the output readable, pinned so they
 * cannot silently regress:
 *
 * 1. a call is a verb and its target (`Read package.json`), never argument JSON;
 * 2. a result says what came back (`Read 7 lines`), not how long it took;
 * 3. a failure names the code and the sentence, not the absolute path;
 * 4. the user's own words carry `❯` and a band that follows the terminal width.
 */

import assert from 'node:assert/strict'
import { shortError } from '../view.ts'
import { callLine, resultSummary } from '../tool-label.ts'
import { changedTerminalRows, layoutTranscriptLine, userTranscriptLines, wrapTranscriptText } from '../transcript.ts'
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
  assert.deepEqual(lines.map((line) => line.user), ['❯ Перевір 日本語', '  Another row'])
  for (const width of [6, 28, 110]) {
    const rows = lines.flatMap((line) => layoutTranscriptLine(line, width, true))
    assert.ok(rows.every((row) => row.startsWith('\x1b[48;5;237m') && row.endsWith('\x1b[0m')))
    assert.ok(rows.every((row) => displayCells(row) === width))
    assert.match(stripAnsi(rows[0]!), /^❯ /)
    if (width === 6) assert.ok(rows.length > 2)
    else assert.equal(rows.length, 2)
  }
  assert.deepEqual(layoutTranscriptLine(lines[0]!, 110, false), ['❯ Перевір 日本語'])
  assert.deepEqual(wrapTranscriptText('1234\t世界\x08\rnext', 7), ['1234   ', '世界nex', 't'])
  assert.deepEqual(wrapTranscriptText('\x1b[36mlong row\x1b[0m', 4), ['\x1b[36mlong', '\x1b[36m row\x1b[0m'])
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

// --------------------------- the result row is not telemetry

// `✓ 408ms · 163 B` answers a question nobody asked; `Read 7 lines` is the
// answer to "did it work".
{
  const summary = resultSummary('read', 'a\nb\nc\nd\ne\nf\ng')
  assert.equal(summary, 'Read 7 lines')
  assert.ok(!/\d+ms/.test(summary ?? ''), 'no duration in the result row')
}

console.log('PASS: cli-look (short failures, human call rows, result summaries)')
