// Pure model of a .csv or .tsv file as a table: parsing, column widths, which columns fit, and
// the text of one cell. Reads nothing itself, and draws nothing. Cells hold the file's raw text;
// it is cleaned only where it is measured, searched or drawn.

import { cellsOf, clean, oneLine } from './text'

// Raw text; `from` and `to` are the first and last file line, from 1.
export type Row = { cells: string[]; from: number; to: number }
// `width` is the most cells in any row, the header included.
export type Table = { head: Row; rows: Row[]; width: number }
export type Parsed = { kind: 'table'; table: Table } | { kind: 'empty' } | { kind: 'unclosed'; line: number }
export type Column = { name: string; width: number; isNumber: boolean }
// One drawn column; `isCut` when it is narrower than its Column's width.
export type Slot = { col: number; width: number; isCut: boolean }
// Row -1 is the header.
export type Hit = { row: number; col: number }

const MIN_WIDTH = 3
const MAX_WIDTH = 32
// The least a column may be cut down to at the right edge.
const MIN_CUT = 8
// " │ " between two columns.
const GAP = 3
// Rows measured at each end of the table: ids and totals grow towards the last ones.
const SAMPLE_ROWS = 200
const SAMPLE_CHARS = 200
// A quote still open where the read was cut is taken for one that never closes only when there
// are more characters than this from it on.
const LONG_QUOTE = 65_536
// Characters a cell may hold per column it is drawn in: accents and joined pictures take
// several, but a drawing is limited in characters. A single picture can take 14, so a narrow
// cell may always hold MIN_CHARS.
const CHARS_PER_COLUMN = 4
const MIN_CHARS = 32

// ---- parsing ----

const QUOTE = 34, LF = 10, CR = 13, BOM = 0xfeff

export const delimiterOf = (path: string, text: string): ',' | ';' | '\t' => {
  if (/\.tsv$/i.test(path)) return '\t'
  let semicolons = 0, tabs = 0
  // Any of the three may turn out to be the delimiter, so after each of them a cell starts.
  // Quoted text doesn't count, line breaks in it included. At a quote that never closes, what
  // came before it decides, so that the parser meets the same quote and reports it.
  let isCellStart = true
  for (let i = text.charCodeAt(0) === BOM ? 1 : 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"' && isCellStart) {
      let close = text.indexOf('"', i + 1)
      while (close >= 0 && text[close + 1] === '"') close = text.indexOf('"', close + 2)
      if (close < 0) break
      i = close
    } else if (ch === ',') return ','
    else if (ch === '\n' || ch === '\r') break
    else if (ch === ';') semicolons++
    else if (ch === '\t') tabs++
    isCellStart = ch === ';' || ch === '\t'
  }
  return semicolons + tabs === 0 ? ',' : tabs > semicolons ? '\t' : ';'
}

export const parseTable = (text: string, delimiter: string, isWhole: boolean): Parsed => {
  const n = text.length
  const cut = delimiter.charCodeAt(0)
  let at = text.charCodeAt(0) === BOM ? 1 : 0
  let seen = at
  while (seen < n && (text.charCodeAt(seen) === LF || text.charCodeAt(seen) === CR)) seen++
  if (seen === n) return { kind: 'empty' }

  const rows: Row[] = []
  let line = 1
  while (at < n) {
    const from = line
    const cells: string[] = []
    for (;;) {
      let quoted = ''
      if (text.charCodeAt(at) === QUOTE) {
        const openLine = line
        const start = ++at
        let hasPairs = false
        while (at < n) {
          const code = text.charCodeAt(at)
          if (code === QUOTE) {
            if (text.charCodeAt(at + 1) !== QUOTE) break
            hasPairs = true
            at++
          } else if (code === CR || (code === LF && text.charCodeAt(at - 1) !== CR)) line++
          at++
        }
        if (at >= n && (isWhole || n - start + 1 > LONG_QUOTE)) return { kind: 'unclosed', line: openLine }
        quoted = text.slice(start, at)
        if (hasPairs) quoted = quoted.replaceAll('""', '"')
        at++
      }
      const start = at
      while (at < n) {
        const code = text.charCodeAt(at)
        if (code === cut || code === LF || code === CR) break
        at++
      }
      cells.push(quoted + text.slice(start, at))
      if (at >= n || text.charCodeAt(at) !== cut) break
      at++
    }
    rows.push({ cells, from, to: line })
    if (at < n) {
      at += text.charCodeAt(at) === CR && text.charCodeAt(at + 1) === LF ? 2 : 1
      line++
    }
  }

  // The last row of a cut text may lack its end. A header that is the only row stays: calling
  // the file empty would be wrong.
  if (!isWhole && rows.length > 1) rows.pop()
  let width = 0
  for (const r of rows) width = Math.max(width, r.cells.length)
  const head = rows.shift()!
  return { kind: 'table', table: { head, rows, width } }
}

// ---- the text of a cell ----

const isPlain = (text: string) => /^[ -~]*$/.test(text)

export const cellText = (raw: string): string => (isPlain(raw) ? raw : oneLine(clean(raw).replace(/\n/g, '⏎')))

// An escape sequence that the end of the text may have cut short.
const OPEN_ESCAPE = /^\u001b(?:\[[0-?]*[ -/]*|\][^\u0007]*)?$/

// About the first `most` characters of a cell, without reading the rest or leaving a stub of an
// escape sequence at the end.
const headOf = (raw: string, most: number): string => {
  if (raw.length <= most) return raw
  const part = raw.slice(0, most)
  const esc = part.lastIndexOf('\u001b')
  return esc >= 0 && OPEN_ESCAPE.test(part.slice(esc)) ? part.slice(0, esc) : part
}

// `cellsOf` goes by single characters, about. A table's columns must line up, so this counts as
// the terminal was seen to: by whole sequences, such as a flag, a skin tone, pictures joined
// together, a keycap, and a sign that a selector (U+FE0F) turns into a picture.
const IS_PICTURE = /^\p{Extended_Pictographic}/u
const IS_WIDE = /^[\p{Emoji_Presentation}\ua960-\ua97c\ufe10-\ufe19\u{17000}-\u{18d08}\u{1b000}-\u{1b2fb}]/u
// Cards, tools and other signs that are no wider than a letter until a selector or a skin tone
// follows. The squared words in U+1F200–1F265 are wide.
const IS_NARROW_SIGN = /^[\u{1f000}-\u{1f1ff}\u{1f266}-\u{1ffff}]/u
// Nothing to see, or a Hangul vowel or final, which is drawn into the syllable before it.
const IS_UNSEEN = /^[\p{Default_Ignorable_Code_Point}\u1160-\u11ff\ud7b0-\ud7ff]/u
const IS_MARK = /^\p{M}/u
const IS_SPACING_MARK = /^\p{Mc}/u
const IS_FLAG_HALF = /^[\u{1f1e6}-\u{1f1ff}]/u
const IS_SKIN_TONE = /^[\u{1f3fb}-\u{1f3ff}]/u
const SELECTOR = '\ufe0f', JOINER = '\u200d', KEYCAP = '\u20e3'

// Walks cleaned text up to `width` columns and `most` characters. When it goes past either
// (`isOver`), `end` and `columns` say where to cut so that a "…" still fits, never inside a
// sequence.
const walk = (text: string, width: number, most: number): { end: number; columns: number; isOver: boolean } => {
  let columns = 0, end = 0, cutEnd = 0, cutColumns = 0
  // The sequence at hand: its first character and its columns. `before` is the character just
  // before this one.
  let base = '', baseWidth = 0, before = '', isHalfFlag = false
  for (const ch of text) {
    let w = 1, isPart = false
    if (ch > '~') {
      const isTone = IS_SKIN_TONE.test(ch), isFlagHalf = IS_FLAG_HALF.test(ch)
      if (ch === SELECTOR || (isTone && IS_PICTURE.test(base))) {
        isPart = true
        w = baseWidth === 1 && IS_PICTURE.test(base) ? 1 : 0
      } else if (ch === KEYCAP) {
        isPart = true
        w = before === SELECTOR && /^[0-9#*]$/.test(base) ? 1 : 0
      } else if (IS_UNSEEN.test(ch) || IS_MARK.test(ch)) {
        isPart = true
        w = IS_SPACING_MARK.test(ch) ? 1 : 0
      } else if ((isFlagHalf && isHalfFlag) || (before === JOINER && IS_PICTURE.test(base) && IS_PICTURE.test(ch))) {
        isPart = true
        w = 0
      } else w = IS_WIDE.test(ch) || isFlagHalf ? 2 : IS_NARROW_SIGN.test(ch) ? 1 : cellsOf(ch)
      isHalfFlag = isFlagHalf && !isPart
    } else isHalfFlag = false
    if (!isPart) {
      // The sequence before this one is whole: the cut may go here, if the "…" has room.
      if (columns < width && end < most) { cutEnd = end; cutColumns = columns }
      base = ch
      baseWidth = 0
    }
    baseWidth += w
    before = ch
    columns += w
    end += ch.length
    if (columns > width || end > most) return { end: cutEnd, columns: cutColumns, isOver: true }
  }
  return { end, columns, isOver: false }
}

export const padCell = (text: string, width: number, isRight: boolean): string => {
  if (width < 1) return ''
  const most = Math.max(MIN_CHARS, width * CHARS_PER_COLUMN)
  // A long cell is read only until it fills its width: more each time, for one that starts with
  // text that isn't drawn.
  for (let take = most + 64; ; take *= 4) {
    const shown = cellText(headOf(text, take))
    const { end, columns, isOver } = walk(shown, width, most)
    if (!isOver && take < text.length) continue
    const drawn = isOver ? `${shown.slice(0, end)}…` : shown
    const pad = ' '.repeat(width - columns - (isOver ? 1 : 0))
    return isRight ? pad + drawn : drawn + pad
  }
}

// ---- columns ----

// A number as people write it: a sign, a currency, grouped thousands, an exponent, a percent sign.
const NUMBER = /^[-+\u2212]?[$€£¥₹]?[-+\u2212]?(?:\d{1,3}(?:,\d{2,3})*,\d{3}(?:\.\d*)?|\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?\s?%?$/i

const isBlank = (raw: string) => raw === '' || (cellText(headOf(raw, SAMPLE_CHARS)).trim() === '' && cellText(raw).trim() === '')

const widthOf = (text: string): number => {
  if (isPlain(text)) return Math.min(text.length, MAX_WIDTH)
  const { columns, isOver } = walk(text, MAX_WIDTH, Infinity)
  return isOver ? MAX_WIDTH : columns
}

export const columnsOf = (table: Table, room: number): Column[] => {
  const columns: Column[] = []
  // Per column: whether a number was seen, and whether something else was.
  const hasNumber: boolean[] = [], hasOther: boolean[] = []
  for (let c = 0; c < table.width; c++) {
    const raw = table.head.cells[c] ?? ''
    const name = isBlank(raw) ? `(col ${c + 1})` : raw
    columns.push({ name, width: Math.max(MIN_WIDTH, widthOf(cellText(headOf(name, SAMPLE_CHARS)))), isNumber: false })
  }
  const sample = table.rows.length <= 2 * SAMPLE_ROWS ? table.rows
    : [...table.rows.slice(0, SAMPLE_ROWS), ...table.rows.slice(-SAMPLE_ROWS)]
  for (const { cells } of sample) {
    for (let c = 0; c < cells.length; c++) {
      if (cells[c] === '') continue
      const column = columns[c]!
      const text = cellText(headOf(cells[c]!, SAMPLE_CHARS))
      column.width = Math.max(column.width, widthOf(text))
      const said = text.trim()
      if (said !== '' && !hasOther[c]) {
        if (NUMBER.test(said)) hasNumber[c] = true
        else hasOther[c] = true
      }
    }
  }
  columns.forEach((column, c) => { column.isNumber = !!hasNumber[c] && !hasOther[c] })
  // The pinned column leaves room for the others, when there are any.
  const pinned = columns[0]
  if (pinned && columns.length > 1) pinned.width = Math.max(MIN_WIDTH, Math.min(pinned.width, Math.floor(room / 3)))
  return columns
}

export const layout = (columns: Column[], first: number, room: number): Slot[] => {
  const pinned = columns[0]
  if (!pinned) return []
  // columnsOf holds the first of several columns to a third of the room, but not an only one.
  const width = columns.length === 1 ? Math.max(1, Math.min(pinned.width, room)) : pinned.width
  const slots: Slot[] = [{ col: 0, width, isCut: width < pinned.width }]
  let left = room - width
  const from = Math.max(1, Math.min(first, columns.length - 1))
  for (let col = from; col < columns.length; col++) {
    const { width } = columns[col]!
    left -= GAP
    if (width <= left) {
      slots.push({ col, width, isCut: false })
      left -= width
      continue
    }
    // The first one is drawn however little is left, so that every column can be reached.
    if (left >= MIN_CUT || col === from) slots.push({ col, width: Math.max(1, left), isCut: true })
    break
  }
  return slots
}

export const lastFirst = (columns: Column[], room: number): number => {
  let first = columns.length - 1
  if (first <= 1) return 1
  let used = columns[0]!.width + GAP + columns[first]!.width
  while (first > 1) {
    used += GAP + columns[first - 1]!.width
    if (used > room) break
    first--
  }
  return first
}

// ---- finding ----

export const findCells = (table: Table, query: string): Hit[] => {
  const hits: Hit[] = []
  if (query.trim() === '') return hits
  const q = query.toLowerCase()
  const look = (cells: string[], row: number) => {
    for (let col = 0; col < cells.length; col++) {
      if (cellText(cells[col]!).toLowerCase().includes(q)) hits.push({ row, col })
    }
  }
  look(table.head.cells, -1)
  table.rows.forEach((r, i) => look(r.cells, i))
  return hits
}

export const rowAtLine = (table: Table, line: number): number => {
  // Rows follow each other without a gap, so it is the last one that starts at or before the line.
  let lo = 0, hi = table.rows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (table.rows[mid]!.from <= line) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
