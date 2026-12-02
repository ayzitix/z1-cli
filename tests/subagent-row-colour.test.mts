/**
 * The live-subagent row uses the theme's running accent. The interactive chat
 * renders that accent in white.
 *
 * Three writers paint that row and they must all agree:
 *
 * 1. the composer footer (`hint()` → `layout()`), where the row replaces
 *    `? for shortcuts`;
 * 2. the turn's plate (compact/medium activity row);
 * 3. the between-turns repaint (`childIdleRow`).
 *
 * The row *text* still comes from one place (`runningLabel`), so these tests
 * assert the colour decision on top of the already-tested text.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { runningLabel } from '../agents.ts'
import { displayCells, stripAnsi } from '../width.ts'

const source = readFileSync(join(import.meta.dirname, '..', 'chat.ts'), 'utf8')

assert.match(source, /const green = \(text: string\): string => accent\('32', text\)/, 'green uses the theme accent')
assert.match(source, /paint\(useComposer \? '97' : code, text\)/, 'the composer renders state accents in white')
assert.match(
  source,
  /const viewTheme: ViewTheme = \{ dim, bold, cyan, green, red, yellow \}/,
  'the formatter uses the same theme',
)

// --------------------------- writer 3: between turns

// The idle row is the plainest case: no plate, no footer - just the row above
// the prompt while a child runs.
assert.match(
  source,
  /const childIdleRow = \(\): string \| undefined => \{\s*const row = childStatusRow\(\{ running: runningChildren \}\)\s*return row === undefined \? undefined : green\(row\)/,
  'the between-turns row uses the running accent',
)

// --------------------------- writer 2: the plate

assert.match(
  source,
  /const childRow = children === undefined \? undefined : green\(children\)/,
  'the plate appends an accented child row',
)

// --------------------------- writer 1: the footer

// The live row is the one segment that keeps its state accent. The decision
// compares against the same string `hint()` returned,
// so the footer cannot grow a second copy of the precedence rule.
assert.match(
  source,
  /const runningHint = runningLabel\(runningChildren\)\s*\n\s*const liveChildRow = runningHint !== undefined && hint === runningHint/,
  'the footer colours exactly the row the hint returned',
)
assert.match(
  source,
  /liveChildRow && left\.length > 0 \? `  \$\{green\(left\)\}\$\{dim\(after\)\}` : dim\(`  \$\{left\}\$\{after\}`\)/,
  'the live segment uses the accent and the rest stays dim',
)
assert.match(source, /      footer,\r?\n {4}\]/, 'the footer is painted once with its accent')

// The footer's width maths must stay ANSI-agnostic *or* ANSI-aware; it currently
// measures the plain hint, and the coloured row is the same cells. This asserts
// the coloured and plain forms have identical display width, which is the
// property that keeps the padding correct.
{
  const plain = runningLabel(2)
  assert.ok(plain !== undefined)
  const white = (text: string): string => `\x1b[97m${text}\x1b[0m`
  assert.equal(displayCells(white(plain)), displayCells(plain), 'colouring adds no cells')
  assert.equal(stripAnsi(white(plain)), plain, 'stripping the colour gives the plain row back')
}

// The row vanishes when the last child settles.
assert.equal(runningLabel(0), undefined, 'no running children, no coloured row')

// --------------------------- NO_COLOR

// `paint` is the only colour path, and it is a no-op without a TTY or with
// `NO_COLOR`. An accented row therefore degrades to the plain text, never to a
// broken escape sequence.
assert.match(
  source,
  /const paint = \(code: string, text: string\): string =>\s*colorEnabled \? `\\x1b\[\$\{code\}m\$\{text\}\\x1b\[0m` : text/,
  'paint is identity without colour',
)
assert.match(
  source,
  /const colorEnabled = Boolean\(process\.stdout\.isTTY\) && process\.env\['NO_COLOR'\] === undefined/,
  'colour is off in a pipe or with NO_COLOR',
)

console.log('PASS: subagent-row-colour (shared state accent, white composer, NO_COLOR safe)')
