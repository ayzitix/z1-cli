import { charCells, displayCells, stripAnsi } from './width.ts'

export type TranscriptLine = string | { user: string }

/** The history keeps the user's text so it can be laid out at any width. */
export function userTranscriptLines(text: string): { user: string }[] {
  return stripAnsi(text).split(/\r?\n/).map((part, index) => ({ user: `${index === 0 ? '❯ ' : '  '}${part}` }))
}

/** Wrap one logical transcript line without passing cursor control bytes through. */
export function wrapTranscriptText(text: string, columns: number): string[] {
  const rows: string[] = []
  const limit = Math.max(1, columns)
  let row = ''
  let style = ''
  let cells = 0
  let index = 0
  while (index < text.length) {
    if (text[index] === '\x1b') {
      const sgr = /^\x1b\[[0-9;]*m/.exec(text.slice(index))
      if (sgr !== null) {
        row += sgr[0]
        style = sgr[0] === '\x1b[0m' || sgr[0] === '\x1b[m' ? '' : style + sgr[0]
        index += sgr[0].length
        continue
      }
    }
    const code = text.codePointAt(index)!
    const char = String.fromCodePoint(code)
    index += char.length
    // Tabs jump to a physical tab stop, so count and write their spaces here.
    if (char === '\t') {
      const spaces = Math.min(limit - cells, 4 - (cells % 4))
      row += ' '.repeat(Math.max(0, spaces))
      cells += spaces
      continue
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue
    const width = charCells(char)
    if (cells > 0 && cells + width > limit) {
      rows.push(row)
      row = style
      cells = 0
    }
    if (width > limit) continue
    row += char
    cells += width
  }
  if (row.length > 0 || rows.length === 0) rows.push(row)
  return rows
}

export function layoutTranscriptLine(line: TranscriptLine, columns: number, color: boolean): string[] {
  if (typeof line === 'string') return wrapTranscriptText(line, columns)
  const rows = wrapTranscriptText(line.user, columns)
  return color ? rows.map((row) =>
    `\x1b[48;5;237m${row}${' '.repeat(Math.max(0, columns - displayCells(row)))}\x1b[0m`,
  ) : rows
}

/** Update changed physical rows without clearing a stable input field. */
export function changedTerminalRows(
  previous: readonly string[], next: readonly string[], columns: number, firstRow = 1,
): string {
  let out = ''
  for (const [index, text] of next.entries()) {
    if (previous[index] === text) continue
    out += `\x1b[${String(firstRow + index)};1H\x1b[0m${text}\x1b[0m`
    if (displayCells(text) < columns) out += '\x1b[K'
  }
  return out
}
