import { expect, test } from 'claude-code/testing'
import {
  cellText, columnsOf, delimiterOf, findCells, lastFirst, layout, padCell, parseTable, rowAtLine,
  type Column, type Row, type Table,
} from '../hooks/csv'

const row = (cells: string[], from: number, to = from): Row => ({ cells, from, to })
const tableOf = (text: string, delimiter = ',', isWhole = true): Table => {
  const parsed = parseTable(text, delimiter, isWhole)
  if (parsed.kind !== 'table') throw new Error(`not a table: ${parsed.kind}`)
  return parsed.table
}
const rowsOf = (text: string, delimiter = ',') => {
  const t = tableOf(text, delimiter)
  return [t.head, ...t.rows]
}
const cols = (...widths: number[]): Column[] => widths.map((width, i) => ({ name: `c${i}`, width, isNumber: false }))
const widthsOf = (text: string, room = 120) => columnsOf(tableOf(text), room).map(c => c.width)
const isNumber = (...cells: string[]) => columnsOf(tableOf(['id,v', ...cells.map(c => `x,"${c}"`)].join('\n')), 120)[1]?.isNumber

// ---- parsing ----

test('plain cells, with and without a final line end', () => {
  const want = [row(['a', 'b'], 1), row(['1', '2'], 2)]
  expect(rowsOf('a,b\n1,2')).toEqual(want)
  expect(rowsOf('a,b\n1,2\n')).toEqual(want)
  expect(rowsOf('a;b\n1;2', ';')).toEqual(want)
  expect(rowsOf('a\tb\n1\t2', '\t')).toEqual(want)
})

test('empty cells stay where they are', () => {
  expect(rowsOf('a,b,c\n,,\n1,,3\n,2,')).toEqual([
    row(['a', 'b', 'c'], 1), row(['', '', ''], 2), row(['1', '', '3'], 3), row(['', '2', ''], 4),
  ])
  expect(rowsOf('a,b\n1,')).toEqual([row(['a', 'b'], 1), row(['1', ''], 2)])
})

test('quoted cells hold delimiters, quotes and line breaks', () => {
  expect(rowsOf('"a","b"\n"1","2"')).toEqual([row(['a', 'b'], 1), row(['1', '2'], 2)])
  expect(rowsOf('a,b\n"say ""hi""",""""\n"",x')).toEqual([row(['a', 'b'], 1), row(['say "hi"', '"'], 2), row(['', 'x'], 3)])
  expect(rowsOf('a,b\n"1,5",2')).toEqual([row(['a', 'b'], 1), row(['1,5', '2'], 2)])
  expect(rowsOf('a,b\n"one\ntwo\n\nfour",2\n3,4')).toEqual([row(['a', 'b'], 1), row(['one\ntwo\n\nfour', '2'], 2, 5), row(['3', '4'], 6)])
  expect(rowsOf('"h\n1",b\n3,4\n')).toEqual([row(['h\n1', 'b'], 1, 2), row(['3', '4'], 3)])
})

test('every kind of line end counts as one line, in a quote too', () => {
  const want = [row(['a', 'b'], 1), row(['1', '2'], 2), row(['3', '4'], 3)]
  expect(rowsOf('a,b\r\n1,2\r\n3,4\r\n')).toEqual(want)
  expect(rowsOf('a,b\r1,2\r3,4\r')).toEqual(want)
  expect(rowsOf('a,b\r1,2\n3,4')).toEqual(want)
  expect(rowsOf('a\r\n"x\r\ny\rz\n"\r\nb')).toEqual([row(['a'], 1), row(['x\r\ny\rz\n'], 2, 5), row(['b'], 6)])
})

test('a byte-order mark is dropped, also before a quote', () => {
  expect(rowsOf('\ufeffa,b\n1,2')).toEqual([row(['a', 'b'], 1), row(['1', '2'], 2)])
  expect(rowsOf('\ufeff"a,b"\n1')).toEqual([row(['a,b'], 1), row(['1'], 2)])
})

test('a blank line between rows is a row with one empty cell', () => {
  expect(rowsOf('a,b\n\n1,2\n')).toEqual([row(['a', 'b'], 1), row([''], 2), row(['1', '2'], 3)])
  expect(rowsOf('a\r\n\r\nb')).toEqual([row(['a'], 1), row([''], 2), row(['b'], 3)])
})

test('a quote inside a cell is text, and so is what follows a closing quote', () => {
  expect(rowsOf('a,5" pipe,b')).toEqual([row(['a', '5" pipe', 'b'], 1)])
  expect(rowsOf('"a"x,b')).toEqual([row(['ax', 'b'], 1)])
  expect(rowsOf('"a"x"y,b')).toEqual([row(['ax"y', 'b'], 1)])
  expect(rowsOf('a, "b",c')).toEqual([row(['a', ' "b"', 'c'], 1)])
})

test('a quote that never closes is named by its own line', () => {
  expect(parseTable('h\n"open', ',', true)).toEqual({ kind: 'unclosed', line: 2 })
  expect(parseTable('"open', ',', true)).toEqual({ kind: 'unclosed', line: 1 })
  expect(parseTable('h\n"', ',', true)).toEqual({ kind: 'unclosed', line: 2 })
  expect(parseTable('h\n"open ""', ',', true)).toEqual({ kind: 'unclosed', line: 2 })
  // The row starts on line 2, the open quote on line 3.
  expect(parseTable('h\n"a\nb","open\nmore\n', ',', true)).toEqual({ kind: 'unclosed', line: 3 })
})

test('text that was cut loses its last row, whole or not', () => {
  expect(tableOf('h\n"open', ',', false)).toEqual({ head: row(['h'], 1), rows: [], width: 1 })
  expect(tableOf('a,b\n1,2\n3,4', ',', false)).toEqual({ head: row(['a', 'b'], 1), rows: [row(['1', '2'], 2)], width: 2 })
  expect(tableOf('a,b\n1,2\n3,4\n', ',', false)).toEqual({ head: row(['a', 'b'], 1), rows: [row(['1', '2'], 2)], width: 2 })
  // A dropped row doesn't make the table wider either.
  expect(tableOf('a\n1\n1,2,3', ',', false).width).toBe(1)
  // The only row is the header: kept, since "empty" would be wrong.
  expect(tableOf('a,b', ',', false)).toEqual({ head: row(['a', 'b'], 1), rows: [], width: 2 })
})

test('a long open quote at a cut is an unclosed one', () => {
  // 65,536 characters from the quote on, itself included, are still taken for a long cell.
  expect(tableOf(`h\n1,"${'x'.repeat(65_535)}`, ',', false).rows).toEqual([])
  expect(parseTable(`h\n1,"${'x'.repeat(65_536)}`, ',', false)).toEqual({ kind: 'unclosed', line: 2 })
  expect(parseTable(`h\n1,"${'x\n'.repeat(40_000)}`, ',', false)).toEqual({ kind: 'unclosed', line: 2 })
  expect(parseTable(`"${'x'.repeat(65_536)}`, ',', false)).toEqual({ kind: 'unclosed', line: 1 })
  // Its length counts, not the row's: a quote opened just before the cut is nothing odd.
  expect(tableOf(`h,b\n1,2\n${'x'.repeat(70_000)},"sho`, ',', false)).toEqual({ head: row(['h', 'b'], 1), rows: [row(['1', '2'], 2)], width: 2 })
  // A long last row without an open quote is only dropped.
  expect(tableOf(`h\n${'x'.repeat(70_000)}`, ',', false).rows).toEqual([])
  expect(tableOf(`h\n"${'x'.repeat(70_000)}"`, ',', false).rows).toEqual([])
})

test('nothing but line ends is empty', () => {
  for (const text of ['', '\ufeff', '\n', '\n\n\n', '\r\n\r\n', '\r', '\ufeff\n']) {
    expect(parseTable(text, ',', true)).toEqual({ kind: 'empty' })
  }
  expect(rowsOf('""')).toEqual([row([''], 1)])
})

test('uneven rows keep the cells they have', () => {
  expect(tableOf('a,b\n1\n1,2,3,4\n1,2')).toEqual({
    head: row(['a', 'b'], 1), rows: [row(['1'], 2), row(['1', '2', '3', '4'], 3), row(['1', '2'], 4)], width: 4,
  })
  expect(tableOf('a,b,c\n1').width).toBe(3)
})

test('delimiterOf', () => {
  expect(delimiterOf('/x/a.tsv', 'a,b;c')).toBe('\t')
  expect(delimiterOf('/x/A.TSV', 'a,b')).toBe('\t')
  expect(delimiterOf('/x/a.csv', 'a,b\n1;2;3')).toBe(',')
  expect(delimiterOf('/x/a.csv', 'a;b\n1,2,3')).toBe(';')
  expect(delimiterOf('/x/a.csv', 'a;b\r1,2,3')).toBe(';')
  expect(delimiterOf('/x/a.csv', 'a,b;c;d')).toBe(',')
  expect(delimiterOf('/x/a.csv', 'a\tb')).toBe('\t')
  expect(delimiterOf('/x/a.csv', 'a;b\tc\td')).toBe('\t')
  expect(delimiterOf('/x/a.csv', 'a;b;c\td')).toBe(';')
  expect(delimiterOf('/x/a.csv', 'name\na;b')).toBe(',')
  expect(delimiterOf('/x/a.csv', '')).toBe(',')
})

test('a quoted name in the header does not pick the delimiter', () => {
  const amounts = '"Betrag, EUR";"Datum"\n1,50;2026-01-01'
  expect(delimiterOf('/x/a.csv', amounts)).toBe(';')
  expect(rowsOf(amounts, delimiterOf('/x/a.csv', amounts))).toEqual([row(['Betrag, EUR', 'Datum'], 1), row(['1,50', '2026-01-01'], 2)])
  expect(delimiterOf('/x/a.csv', '"Betrag, EUR"\t"Datum"\n1,50\t2026-01-01')).toBe('\t')
  expect(delimiterOf('/x/a.csv', '"a;b",c\n1;2;3,4')).toBe(',')
  expect(delimiterOf('/x/a.csv', '\ufeff"a,b";c')).toBe(';')
  // After a delimiter a quote opens too, whichever one it turns out to be.
  expect(delimiterOf('/x/a.csv', 'Datum;"Betrag, EUR"')).toBe(';')
  expect(delimiterOf('/x/a.csv', 'Datum\t"Betrag, EUR; netto"')).toBe('\t')
  expect(delimiterOf('/x/a.csv', 'x,"a;b;c"')).toBe(',')
  // Doubled quotes, and what follows a closing quote.
  expect(delimiterOf('/x/a.csv', '"say ""a,b""";c')).toBe(';')
  expect(delimiterOf('/x/a.csv', '"a;b"x,c')).toBe(',')
  // Inside a cell a quote is text.
  expect(delimiterOf('/x/a.csv', 'size 5";a,b"')).toBe(',')
})

test('the first record picks the delimiter, over several lines if it has them', () => {
  expect(delimiterOf('/x/a.csv', '"Betrag\n(a, b)";Datum\n1,50;2')).toBe(';')
  expect(delimiterOf('/x/a.csv', '"only\none"\na;b')).toBe(',')
})

test('an unclosed quote in the first record is reported, not read as text', () => {
  const read = (text: string) => {
    const delimiter = delimiterOf('/x/a.csv', text)
    return [delimiter, parseTable(text, delimiter, true)]
  }
  const unclosed = { kind: 'unclosed', line: 1 }
  // What came before the quote decides; what follows it doesn't count.
  expect(read('a;"b,c')).toEqual([';', unclosed])
  expect(read('a;"b,c\n1,2\n')).toEqual([';', unclosed])
  expect(read('a\t"b,c;d;e')).toEqual(['\t', unclosed])
  expect(read('a,"b;c')).toEqual([',', unclosed])
  // Nothing before it: a comma.
  expect(read('"name,x')).toEqual([',', unclosed])
  expect(read('"name;x\n1;2')).toEqual([',', unclosed])
})

// ---- columns ----

test('a column is as wide as its longest cell, from 3 to 32', () => {
  expect(widthsOf(`id,b,c,d,e\nx,1,1234,${'y'.repeat(32)},${'z'.repeat(33)}`)).toEqual([3, 3, 4, 32, 32])
  expect(widthsOf('id,a long name\nx,1')).toEqual([3, 11])
  // Terminal columns, not characters.
  expect(widthsOf('id,v,w\nx,漢字漢,e\u0301e\u0301e\u0301e\u0301')).toEqual([3, 6, 4])
})

test('the first column takes at most a third of the room', () => {
  const text = `${'n'.repeat(40)},b\n1,2`
  expect(widthsOf(text, 120)).toEqual([32, 3])
  expect(widthsOf(text, 60)).toEqual([20, 3])
  expect(widthsOf(text, 61)).toEqual([20, 3])
  expect(widthsOf(text, 6)).toEqual([3, 3])
})

test('a lone column is not held to a third', () => {
  expect(widthsOf(`h\n${'n'.repeat(40)}`, 30)).toEqual([32])
  expect(widthsOf(`h\n${'n'.repeat(20)}`, 30)).toEqual([20])
  expect(widthsOf('h\n1', 30)).toEqual([3])
  // A second column, even one that only a row has, brings the third back.
  expect(widthsOf(`h\n${'n'.repeat(40)},1`, 30)).toEqual([10, 7])
})

test('a column is named by the header, or by its number', () => {
  expect(columnsOf(tableOf('name, ,c\n1,2,3,4\n'), 120).map(c => c.name)).toEqual(['name', '(col 2)', 'c', '(col 4)'])
  expect(columnsOf(tableOf('a,b\n1,2,3'), 120)).toEqual([
    { name: 'a', width: 3, isNumber: true }, { name: 'b', width: 3, isNumber: true }, { name: '(col 3)', width: 7, isNumber: true },
  ])
})

test('a column of numbers', () => {
  for (const n of ['-1,234.5', '12%', '$3.20', '1e-9', '0', '+4', '.5', '-$3.20', '1,234,567', ' 7 ']) expect(isNumber(n)).toBe(true)
  for (const s of ['2026-01-04', '1.2.3', 'v1', '12 kg', '-', '$', '%', '1,2', 'e9', '1 2']) expect(isNumber(s)).toBe(false)
  expect(isNumber('1', '', ' ', '2')).toBe(true)
  expect(isNumber('1', 'n/a')).toBe(false)
  expect(isNumber('', ' ')).toBe(false)
  expect(isNumber()).toBe(false)
})

test('the first 200 rows and the last 200 are measured, and 200 characters of a cell', () => {
  // 600 rows, one of them with a longer cell: the width and the numbers of its column.
  const at = (row: number, rows = 600) => {
    const lines = Array.from({ length: rows }, (_, k) => `x,${k + 1 === row ? 'twelve chars' : 1}`)
    const [, v] = columnsOf(tableOf(`id,v\n${lines.join('\n')}`), 120)
    return [v?.width, v?.isNumber]
  }
  for (const row of [1, 200, 401, 600]) expect([row, at(row)]).toEqual([row, [12, false]])
  for (const row of [201, 300, 400]) expect([row, at(row)]).toEqual([row, [3, true]])
  // With no row between them, all are.
  for (const row of [150, 200, 201, 250]) expect([row, at(row, 250)]).toEqual([row, [12, false]])
  const escapes = '\u001b[0m'.repeat(50)
  expect(widthsOf(`id,v\nx,${escapes}twelve chars`)).toEqual([3, 3])
  expect(widthsOf(`id,v\nx,${escapes.slice(4)}twelve chars`)).toEqual([3, 4])
})

// ---- layout ----

test('four of eleven columns fit', () => {
  // 10 + 3 × (3 + 10) = 49, and 6 left over is too little for a fifth.
  const c = cols(...Array.from({ length: 11 }, () => 10))
  const full = (col: number) => ({ col, width: 10, isCut: false })
  expect(layout(c, 1, 55)).toEqual([full(0), full(1), full(2), full(3)])
  expect(layout(c, 5, 49)).toEqual([full(0), full(5), full(6), full(7)])
  expect(layout(c, 8, 55)).toEqual([full(0), full(8), full(9), full(10)])
})

test('the last column is cut down to 8, and not drawn at 7', () => {
  const c = cols(10, 10, 20)
  expect(layout(c, 1, 46).at(-1)).toEqual({ col: 2, width: 20, isCut: false })
  expect(layout(c, 1, 45).at(-1)).toEqual({ col: 2, width: 19, isCut: true })
  expect(layout(c, 1, 34).at(-1)).toEqual({ col: 2, width: 8, isCut: true })
  expect(layout(c, 1, 33)).toEqual([{ col: 0, width: 10, isCut: false }, { col: 1, width: 10, isCut: false }])
  // A narrow column that fits whole is drawn, however little is left.
  expect(layout(cols(10, 10, 4), 1, 30).at(-1)).toEqual({ col: 2, width: 4, isCut: false })
})

test('the first scrolling column is clamped', () => {
  const c = cols(5, 5, 5)
  expect(layout(c, 99, 80)).toEqual([{ col: 0, width: 5, isCut: false }, { col: 2, width: 5, isCut: false }])
  expect(layout(c, 0, 80).map(s => s.col)).toEqual([0, 1, 2])
  expect(layout(c, -4, 80).map(s => s.col)).toEqual([0, 1, 2])
})

test('a narrow pane still gets the first column and one more', () => {
  expect(layout(cols(6, 30, 30), 2, 20)).toEqual([{ col: 0, width: 6, isCut: false }, { col: 2, width: 11, isCut: true }])
  expect(layout(cols(6, 30, 30), 1, 12)).toEqual([{ col: 0, width: 6, isCut: false }, { col: 1, width: 3, isCut: true }])
  expect(layout(cols(6, 30, 30), 1, 4).at(-1)).toEqual({ col: 1, width: 1, isCut: true })
})

test('a table with one column has one slot', () => {
  expect(layout(cols(9), 1, 40)).toEqual([{ col: 0, width: 9, isCut: false }])
  // Wider than the pane, it is cut like any last column.
  expect(layout(cols(30), 1, 20)).toEqual([{ col: 0, width: 20, isCut: true }])
  expect(layout(cols(20), 1, 20)).toEqual([{ col: 0, width: 20, isCut: false }])
  expect(lastFirst(cols(9), 40)).toBe(1)
})

test('lastFirst brings the last column fully on screen', () => {
  const c = cols(...Array.from({ length: 11 }, () => 10))
  expect(lastFirst(c, 55)).toBe(8)
  expect(lastFirst(c, 49)).toBe(8)
  expect(lastFirst(c, 48)).toBe(9)
  expect(layout(c, 8, 49).at(-1)).toEqual({ col: 10, width: 10, isCut: false })
  expect(layout(c, 7, 49).at(-1)).toEqual({ col: 9, width: 10, isCut: false })
  // Everything fits: nowhere to move.
  expect(lastFirst(cols(5, 5, 5), 80)).toBe(1)
  // Wider than the room even alone: the last column by itself.
  expect(lastFirst(cols(6, 30, 30), 20)).toBe(2)
})

// ---- cells ----

test('cellText is one clean line', () => {
  expect(cellText('plain')).toBe('plain')
  expect(cellText('a\r\nb\rc\nd')).toBe('a⏎b⏎c⏎d')
  expect(cellText('a\tb\u2028c')).toBe('a b c')
  expect(cellText('\u001b[31mred\u001b[0m \u0007')).toBe('red �')
})

test('padCell pads and cuts to the width', () => {
  expect(padCell('abc', 5, false)).toBe('abc  ')
  expect(padCell('abc', 5, true)).toBe('  abc')
  expect(padCell('abcde', 5, false)).toBe('abcde')
  expect(padCell('abcdef', 5, false)).toBe('abcd…')
  expect(padCell('123456', 5, true)).toBe('1234…')
  expect(padCell('', 3, false)).toBe('   ')
  expect(padCell('a', 1, false)).toBe('a')
  expect(padCell('ab', 1, false)).toBe('…')
  expect(padCell('ab', 0, false)).toBe('')
})

test('padCell counts terminal columns', () => {
  expect(padCell('漢字', 5, false)).toBe('漢字 ')
  expect(padCell('漢字漢', 5, false)).toBe('漢字…')
  // Cut before a wide character, one column is left over for a space.
  expect(padCell('漢字漢', 4, false)).toBe('漢… ')
  expect(padCell('漢字漢', 4, true)).toBe(' 漢…')
  expect(padCell('\u{1f600}\u{1f600}', 5, false)).toBe('\u{1f600}\u{1f600} ')
  // A tick and a cross are two columns wide, like the newer pictures.
  expect(padCell('✅', 3, false)).toBe('✅ ')
  expect(padCell('❌', 3, true)).toBe(' ❌')
  // A heart made a picture by its selector, a family, a skin tone, a flag: two columns each.
  for (const one of ['\u2764\ufe0f', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}', '\u{1f44d}\u{1f3fd}', '\u{1f1ee}\u{1f1f3}']) {
    expect(padCell(one, 4, false)).toBe(`${one}  `)
  }
  expect(padCell('\u{1f1ee}\u{1f1f3}\u{1f1ee}\u{1f1f3}', 5, false)).toBe('\u{1f1ee}\u{1f1f3}\u{1f1ee}\u{1f1f3} ')
  // An accent of its own takes no column, and doesn't cut the cell short.
  expect(padCell('Jose\u0301', 4, false)).toBe('Jose\u0301')
  expect(padCell('Jose\u0301', 6, false)).toBe('Jose\u0301  ')
  expect(padCell('a\tb', 4, false)).toBe('a b ')
  expect(padCell('a\nb', 4, false)).toBe('a⏎b ')
  expect(padCell('\u001b[31mred\u001b[0m', 5, true)).toBe('  red')
})

test('padCell never draws a stub of an escape sequence, nor leaves a cut unmarked', () => {
  const far = '\u001b[38;5;196m'.repeat(60)
  expect(padCell(`${far}abc`, 5, false)).toBe('abc  ')
  expect(padCell(`${far}abcdef`, 5, false)).toBe('abcd…')
  for (let n = 60; n < 110; n++) expect(padCell(`${'\u001b[0m'.repeat(5)}${'\u001b]0;title'.padEnd(n, '7')}\u0007ok`, 4, false)).toBe('ok  ')
  // Marks without end are cut too: a drawing is limited in characters.
  const pile = padCell(`a${'\u0301'.repeat(5000)}`, 5, false)
  expect(pile).toBe('…    ')
  expect(padCell(`ab${'\u0301'.repeat(5000)}`, 5, false)).toBe('a…   ')
})

const ENGLAND = '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'
const FAMILY = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'

// The columns that texts took in a real session: the engine's numbers, not a rule's.
const MEASURED: [number, string[]][] = [
  [4, ['한글'.normalize('NFD'), '漢字', 'カタ', '한국', 'ＡＢ', 'سلام']],
  [2, ['\u270c\u{1f3fd}', '\u261d\u{1f3fd}', '\u270d\u{1f3fd}']],
  [1, ['\u{1f6e0}', '\u{1f321}', '\u{1f5a5}', '\u{1f0a1}']],
  [2, ['\u{1f6e0}\ufe0f', '\u{1f004}', '1\ufe0f\u20e3', '#\ufe0f\u20e3']],
  [1, ['1\ufe0f', '\u00a9', '\u2764']],
  [2, ['\u00a9\ufe0f', '\u2764\ufe0f']],
  [2, ['\ua960', '\ufe10', '\u{17000}', '\u{1b000}']],
  [5, ['हिन्दी', 'বাংলা', 'తెలుగు', 'ਪੰਜਾਬੀ']],
  [4, ['தமிழ்', 'ಕನ್ನಡ', 'กำลัง']],
  [6, ['മലയാളം', 'क्षत्रिय', 'ગુજરાતી']],
  [2, ['น้ำ', 'ນ້ຳ', '\u{1f1ee}', '\u{1f3fd}']],
  [2, [ENGLAND]],
  [2, ['〰', '〽', '㊗', '㊙', '\u{1f202}', '\u{1f237}']],
  [4, [FAMILY + FAMILY]],
  [3, ['a\u00a0b']],
  [4, ['a\u3000b']],
  [2, ['✅', '❌', '⭐', '\u{1f600}', '\u{1f1ee}\u{1f1f3}', FAMILY, '\u{1f44d}\u{1f3fd}', '\u26a0\ufe0f']],
  [1, ['✔', '™', '→', '—', '…', '₹', '①', '█', '\ue0b0', 'é', 'e\u0301']],
  [2, ['a\u200bb', 'a\u00adb', 'a\u200fb', 'a\ufeffb']],
]

test('every width measured in a real session', () => {
  // The spaces added to fill 12 columns say how many the text was counted as.
  const counted = MEASURED.map(([, texts]) => texts.map(text => {
    const drawn = padCell(text, 12, false)
    return [text, drawn.startsWith(text) ? 12 - (drawn.length - text.length) : 'cut']
  }))
  expect(counted).toEqual(MEASURED.map(([columns, texts]) => texts.map(text => [text, columns])))
  // Columns are measured by the same count.
  expect(widthsOf('id,v,w\nx,हिन्दी,1\ufe0f\u20e31\ufe0f\u20e3')).toEqual([3, 5, 4])
})

test('a cut falls between whole characters as they are seen', () => {
  expect(padCell(ENGLAND, 3, false)).toBe(`${ENGLAND} `)
  expect(padCell('a\u2764\ufe0fb', 3, false)).toBe('a… ')
  expect(padCell('a\u2764\ufe0fb', 4, false)).toBe('a\u2764\ufe0fb')
  expect(padCell('a\u2764\ufe0fbc', 4, false)).toBe('a\u2764\ufe0f…')
  // Each of these is one column until its second part comes.
  for (const two of ['1\ufe0f\u20e3', '\u270c\u{1f3fd}', 'हि']) {
    expect(padCell(`a${two}b`, 3, false)).toBe('a… ')
    expect(padCell(`a${two}bc`, 4, false)).toBe(`a${two}…`)
  }
  // Parts without a column of their own stay with what they belong to.
  for (const two of ['\u{1f1ee}\u{1f1f3}', '\u{1f468}\u200d\u{1f469}', '\u{1f44d}\u{1f3fd}', '한'.normalize('NFD'), ENGLAND]) {
    expect(padCell(`${two}abc`, 3, false)).toBe(`${two}…`)
    expect(padCell(`${two}${two}`, 3, false)).toBe(`${two}…`)
  }
  expect(padCell('Jose\u0301 M', 5, false)).toBe('Jose\u0301…')
})

// ---- find and lines ----

test('findCells finds each matching cell once, by row and then column', () => {
  const t = tableOf(`Plan,City\npro,Pune\nplan plan,"a\nPLAN"\nx,${'y'.repeat(60)}planet`)
  expect(findCells(t, 'plan')).toEqual([{ row: -1, col: 0 }, { row: 1, col: 0 }, { row: 1, col: 1 }, { row: 2, col: 1 }])
  expect(findCells(t, 'CITY')).toEqual([{ row: -1, col: 1 }])
  expect(findCells(t, 'a⏎p')).toEqual([{ row: 1, col: 1 }])
  expect(findCells(t, 'nowhere')).toEqual([])
  expect(findCells(t, '')).toEqual([])
  expect(findCells(t, '  ')).toEqual([])
})

test('rowAtLine', () => {
  const t = tableOf('"h\n1",b\n1,2\n"x\ny\nz",3\n4,5\n')
  expect([1, 2, 3, 4, 5, 6, 7, 8, 999].map(line => rowAtLine(t, line))).toEqual([-1, -1, 0, 1, 1, 1, 2, 2, 2])
  expect(rowAtLine(t, 0)).toBe(-1)
  expect(rowAtLine(tableOf('a,b'), 9)).toBe(-1)
})

// ---- size ----

test('10,000 columns give only the slots that fit', () => {
  const t = tableOf(`${Array.from({ length: 10_000 }, (_, i) => `c${i}`).join(',')}\n${'1,'.repeat(9_999)}1`)
  expect(t.width).toBe(10_000)
  const c = columnsOf(t, 80)
  expect(c.length).toBe(10_000)
  expect(layout(c, 1, 80).map(s => s.col)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  expect(layout(c, 9_990, 30).map(s => s.col)).toEqual([0, 9_990, 9_991, 9_992])
  expect(lastFirst(c, 30)).toBe(9_997)
})

test('150,000 rows parse', () => {
  const t = tableOf(`a,b\n${'1,2\n'.repeat(150_000)}`)
  expect([t.rows.length, t.width, t.rows.at(-1)]).toEqual([150_000, 2, row(['1', '2'], 150_001)])
})

// A cell that can only be measured and sliced: reading it any other way throws.
const counted = (text: string) => {
  const read = { most: 0 }
  const cell = {
    length: text.length,
    slice: (from: number, to = text.length) => { read.most = Math.max(read.most, to); return text.slice(from, to) },
  } as unknown as string
  return { cell, read }
}

test('a cell of 1 MB is read only as far as it is drawn', () => {
  const text = 'x'.repeat(1_000_000)
  const { cell, read } = counted(text)
  expect(padCell(cell, 10, false)).toBe(`${'x'.repeat(9)}…`)
  expect(read.most).toBeLessThanOrEqual(200)
  const t: Table = { head: row(['a', 'b'], 1), rows: [row(['1', counted(text).cell], 2)], width: 2 }
  expect(columnsOf(t, 80).map(c => c.width)).toEqual([3, 32])
  expect(tableOf(`a\n"${text}"`).rows[0]?.cells[0]?.length).toBe(1_000_000)
})
