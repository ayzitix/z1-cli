import { charCells, displayCells, stripAnsi, wrapTokens } from './width.ts'

export type TranscriptLine =
  | string
  | UserLine
  | HelpCommandLine
  | { assistant: string; framed: boolean; copy: AssistantCopy }
  | { turn: 'start' | 'body' | 'activity' | 'end'; text: string }
  | { turn: 'tool'; text: string; ordinal?: number | undefined }

interface HelpCommandLine {
  command: string
  args?: string
  description: string
  details?: readonly string[] | undefined
}

const toolPalette = [
  '40;118;217', '208;88;11', '0;151;132', '189;50;207', '186;148;0',
  '98;96;223', '19;151;64', '215;56;88', '0;141;184', '148;66;220',
  '183;107;0', '0;140;101', '199;49;130', '8;126;189', '185;77;37',
  '134;79;200', '0;126;79', '204;65;65', '111;145;0', '41;127;166',
] as const

interface UserLine {
  user: string
  start: boolean
  framed: boolean
}

/** Cells to skip at the start of an assistant line, or a renderer-only row. */
export type AssistantCopy = number | 'table' | false
export interface CopyTextRow {
  start: number
  end: number
  table?: true
}

const turnInset = (columns: number): number => columns >= 4 ? 2 : 0
export const turnTextColumns = (columns: number): number => columns - turnInset(columns)
export const activityTextColumns = (columns: number): number => columns >= 6 ? columns - 3 : turnTextColumns(columns)

export function chatMark(color: boolean): string {
  const glyph = '⬡'
  return color ? `\x1b[97m${glyph}\x1b[0m` : glyph
}

export function toolMark(ordinal: number | undefined, color: boolean, glyph = '⬢'): string {
  if (!color) return glyph
  const rgb = ordinal === undefined ? undefined : toolPalette[(ordinal - 1) % toolPalette.length]
  return rgb === undefined ? `\x1b[97m${glyph}` : `\x1b[38;2;${rgb}m${glyph}\x1b[97m`
}

/** The history keeps the user's text so it can be laid out at any width. */
export function userTranscriptLines(text: string, framed = true): UserLine[] {
  return stripAnsi(text).split(/\r?\n/).map((user, index) => ({ user, start: index === 0, framed }))
}

export function plainTranscriptLine(line: TranscriptLine): string {
  if (typeof line === 'string') return line
  if ('user' in line) return `${line.start ? '❯ ' : '  '}${line.user}`
  if ('assistant' in line) return line.assistant
  if ('command' in line) return layoutHelpCommand(line, 80, false).join('\n')
  return line.text
}

/** Wrap one logical transcript line without passing cursor control bytes through. */
export function wrapTranscriptText(text: string, columns: number): string[] {
  const rows: string[] = []
  const limit = Math.max(1, columns)
  let row = ''
  let style = ''
  let cells = 0
  const nextRow = (): void => {
    rows.push(row)
    row = style
    cells = 0
  }
  const clean = text.replace(/[\x00-\x08\x0a-\x1a\x1c-\x1f\x7f-\x9f]|\x1b(?!\[[0-9;]*m)/g, '')
  if (!clean.includes('\t') && displayCells(clean) <= limit) return [clean]
  for (const token of wrapTokens(clean, limit)) {
    if (cells === limit && token.text === ' ') continue
    if (cells + token.wordWidth > limit) nextRow()
    for (const match of token.text.matchAll(/\x1b\[[0-9;]*m|./gsu)) {
      const char = match[0]
      if (char.startsWith('\x1b')) {
        row += char
        style = char === '\x1b[0m' || char === '\x1b[m' ? '' : style + char
        continue
      }
      if (char === '\t') {
        const spaces = Math.min(limit - cells, 4 - (cells % 4))
        row += ' '.repeat(spaces)
        cells += spaces
        continue
      }
      const width = charCells(char)
      if (cells > 0 && cells + width > limit) nextRow()
      if (width > limit) continue
      row += char
      cells += width
    }
  }
  if (row.length > 0 || rows.length === 0) rows.push(row)
  return rows
}

function layoutHelpCommand(line: HelpCommandLine, columns: number, color: boolean): string[] {
  const indent = columns >= 12 ? '  ' : ''
  const style = (code: string, text: string): string => color ? `\x1b[${code}m${text}\x1b[0m` : text
  const args = line.args === undefined ? '' : ` ${style('38;2;155;178;202', line.args)}`
  const label = style('1;97', line.command) + args
  const labelWidth = displayCells(label)
  const column = 27
  const aligned = columns >= 56 && labelWidth + indent.length < column
  const descriptionIndent = aligned ? ' '.repeat(column) : indent.repeat(2)
  const descriptions = wrapTranscriptText(line.description, columns - descriptionIndent.length)
  const details = (line.details ?? []).flatMap(detail =>
    wrapTranscriptText(detail, columns - descriptionIndent.length).map(row =>
      descriptionIndent + style('38;2;155;178;202', row),
    ),
  )
  if (!aligned) {
    return [
      ...wrapTranscriptText(label, columns - indent.length).map(row => indent + row),
      ...descriptions.map(row => descriptionIndent + row),
      ...details,
    ]
  }
  const [first, ...rest] = descriptions
  return [
    indent + label + ' '.repeat(column - labelWidth - indent.length) + first,
    ...rest.map(row => descriptionIndent + row),
    ...details,
  ]
}

export function layoutTranscriptLine(
  line: TranscriptLine, columns: number, color: boolean,
  onCopyRow?: (row: number, copy: CopyTextRow) => void,
): string[] {
  if (typeof line === 'string') return wrapTranscriptText(line, columns)
  if ('command' in line) return layoutHelpCommand(line, columns, color)
  const inset = turnInset(columns)
  const white = color ? '\x1b[97m' : ''
  const mark = color ? `\x1b[38;2;163;230;53m⬡${white}` : '⬡'
  const rail = inset === 0 ? '' : `${white}│ `
  const edge = (corner: string): string =>
    columns >= 7 ? `${white}${corner}─ ${mark} ` : inset > 0 ? `${mark} ` : ''
  const reportCopy = (row: string, index: number, prefix: string, copy: AssistantCopy): void => {
    if (onCopyRow === undefined || copy === false) return
    const column = displayCells(prefix)
    onCopyRow(index, {
      start: column + (typeof copy === 'number' && index === 0 ? copy : 0),
      end: column + displayCells(row),
      ...(copy === 'table' ? { table: true } : {}),
    })
  }
  const framedRows = (text: string, leading: string, copy: AssistantCopy = false): string[] =>
    wrapTranscriptText(text, columns - Math.max(inset, displayCells(leading))).map((row, index) => {
      const prefix = index === 0 ? leading : rail
      reportCopy(row, index, prefix, copy)
      return prefix + row
    })
  if ('assistant' in line) {
    if (line.framed) return framedRows(line.assistant, rail, line.copy)
    return wrapTranscriptText(line.assistant, columns).map((row, index) => {
      reportCopy(row, index, '', line.copy)
      return row
    })
  }
  if ('turn' in line) {
    if (line.turn === 'start') return framedRows(line.text, edge('┌'))
    if (line.turn === 'activity') {
      return framedRows(line.text, columns >= 6 ? `${white}└─ ` : inset > 0 ? `${white}└ ` : '')
    }
    if (line.turn === 'end') return framedRows(line.text, edge('└'))
    if (line.turn === 'tool' && inset > 0) {
      const marker = /^(?:\x1b\[[0-9;]*m)*([⬡⬢])(?:\x1b\[[0-9;]*m)* /.exec(line.text)
      if (marker !== null) {
        return framedRows(line.text.slice(marker[0].length), `${toolMark(line.ordinal, color, marker[1])} `)
      }
    }
    return framedRows(line.text, rail)
  }
  const commandInset = columns >= 4 ? 2 : 0
  const rows = line.framed
    ? framedRows(line.user, line.start ? edge('┌') : rail, 0)
    : wrapTranscriptText(line.user, columns - commandInset).map((row, index) =>
        (commandInset === 0 ? '' : line.start && index === 0 ? '❯ ' : '  ') + row,
      )
  return color ? rows.map((row) =>
    `\x1b[48;5;237;97m${row}${' '.repeat(Math.max(0, columns - displayCells(row)))}\x1b[0m`,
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
