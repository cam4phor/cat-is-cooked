import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { moveTable, openAt, register, searched } from '../hooks/register'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const PROPS = { title: 't', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
const PANE = { plugin: 'file-viewer', component: 'Pane', requestId: 'file-viewer', props: PROPS } as const
const typed = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

// A disk in memory: a file's text, or null for a folder. `sizes` and `times` say otherwise than
// the text's length and 1.
const seat = (on: On, disk: Record<string, string | null>) => {
  const sizes: Record<string, number> = {}
  const times: Record<string, number> = {}
  const reads: { path: string; offset?: number; length?: number }[] = []
  const gates: Record<string, Promise<void> | undefined> = {}
  const copied: string[] = []
  const toasts: string[] = []
  // What the engine was told to do with each scroll.
  const scrolls: Any[] = []
  const at = (p: string) => {
    const text = disk[p]
    if (text === undefined) throw new Error(`${p} failed: ENOENT`)
    return text
  }
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.focus', () => ({}))
  on('ui.copy', (_, e) => { copied.push(String(e.text)); return { value: { isCopied: true } } })
  on('ui.toast', (_, e) => { if (e.place !== 'bar') toasts.push(String(e.text)); return { value: undefined } })
  // The state keys written.
  const writes: string[] = []
  on('state.set', (_, e, next) => { writes.push(String(e.key)); return next(e) })
  on('ui.scroll', (_, e) => { scrolls.push(e); return {} })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/w' }))
  mock.env(on, { HOME: '/home/u' })
  mock.store(on)
  on('process.run', () => { throw new Error('no process here') })
  on('fs.stat', (_, e) => {
    const text = at(e.path)
    return { value: { kind: text === null ? 'dir' : 'file', size: sizes[e.path] ?? text?.length ?? 0, mtimeMs: times[e.path] ?? 1, isLink: false } }
  })
  on('fs.list', (_, e) => ({
    value: Object.keys(disk).filter(p => p.slice(0, p.lastIndexOf('/')) === e.path)
      .map(p => ({ name: p.slice(p.lastIndexOf('/') + 1), kind: disk[p] === null ? 'dir' as const : 'file' as const, size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.read', async (_, e) => {
    reads.push({ path: e.path, offset: e.offset, length: e.length })
    await gates[e.path]
    const text = String(at(e.path))
    return { value: text.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? text.length)) }
  })
  const clock = mock.clock(on)
  return { disk, sizes, times, reads, gates, copied, toasts, scrolls, writes, clock }
}

const view = ($: Any, args: string) => $.command.run({ command: 'view', args, ...typed })
const open = async ($: Any, path: string, props: Any = {}, surface = 'terminal') => {
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await view($, path)
  return $.ui.mount({ ...PANE, surface, props: { ...PROPS, ...props } })
}

// What an element shows: its label, or its strings.
const textOf = (node: Any): string =>
  typeof node === 'string' ? node : !node ? '' : node.props?.label ?? (node.children ?? []).map(textOf).join('')
const linesIn = async (ui: Any, key: string): Promise<string[]> => ((await ui.find({ key }))?.children ?? []).map(textOf)
// The blank Box under the rows, which tells Home and End from summed presses.
const isTall = (node: Any) => node?.type === 'Box' && node.props?.height === 1000 && node.props?.flexShrink === 0
const hasTall = async (ui: Any) => isTall((await ui.find({ key: 'doc' }))?.children?.at(-1))
// The lines of the scrolling Box (the spare ones too), of what is above it, and of the footer.
const body = async (ui: Any): Promise<string[]> => ((await ui.find({ key: 'doc' }))?.children ?? []).filter((c: Any) => !isTall(c)).map(textOf)
const top = (ui: Any) => linesIn(ui, 'table-head')
const foot = async (ui: Any) => (await linesIn(ui, 'footer')).map(l => l.trimEnd())
const range = async (ui: Any) => (await foot(ui))[0]
const label = async (ui: Any, key: string) => (await ui.find({ key }))?.props.label
// Press one of the pane's hotkeys. The kit knows nothing of keys: it presses a Button by name.
const key = async (ui: Any, hotkey: string) => {
  const twin = (await ui.findAll({ type: 'Button' })).find((b: Any) => b.props.hotkey === hotkey)
  if (!twin) throw new Error(`no button has the hotkey ${hotkey}`)
  await ui.press({ key: twin.key })
}
// The person moving the engine's window; 23 lines are what a 30-line pane leaves the rows, with
// 3 spare ones and the blank Box under them.
const ROWS = 23
const CONTENT = ROWS + 3 + 1000
const scroll = ($: Any, by: number, more: Any = {}) =>
  $.ui.scroll({ component: 'Pane', requestId: 'file-viewer', by, offset: Math.max(0, Math.min(3, by)), bodyRows: ROWS, contentRows: CONTENT, origin: { kind: 'person' }, ...more })
const grouped = (n: number) => n.toLocaleString('en-US')
const later = (ms: number) => new Promise(r => (globalThis as Any).setTimeout(() => r(undefined), ms))

// Every string a drawing shows, and every element and string in it, as the engine counts them.
const weigh = (node: Any): { chars: number; nodes: number } => {
  if (typeof node === 'string') return { chars: node.length, nodes: 1 }
  if (!node || typeof node !== 'object') return { chars: 0, nodes: 0 }
  const own = String(node.props?.label ?? '').length + (node.type === 'Box' ? String(node.props?.key ?? '').length : 0)
  return (node.children ?? []).reduce((a: Any, c: Any) => { const w = weigh(c); return { chars: a.chars + w.chars, nodes: a.nodes + w.nodes } }, { chars: own, nodes: 1 })
}

// `rows` made-up people: name, city, count.
const people = (rows: number) => `name,city,count\n${Array.from({ length: rows }, (_, k) => `P${k + 1},City ${k + 1},${k * 10}\n`).join('')}`
// `columns` columns headed c1, c2, …; cells say their row and column.
const grid = (rows: number, columns: number, cell = (r: number, c: number) => `r${r}c${c}`) =>
  [Array.from({ length: columns }, (_, c) => `c${c + 1}`), ...Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => cell(r + 1, c + 1)))]
    .map(r => r.join(',')).join('\n')

// ---- the drawing ----

test('a CSV file draws its header, a rule and its rows in lined-up columns', async ($, on) => {
  const s = seat(on, { '/w/a.csv': 'name,city,joined\nAsha,Pune,2026-01-04\n"Li, Wei","S\u00e3o\nPaulo",7\n,\u6771\u4eac,x\n' })
  const ui = await open($, '/w/a.csv')
  expect(await top(ui)).toEqual([
    'name    │ city      │ joined    ',
    '────────┼───────────┼───────────',
  ])
  const rows = await body(ui)
  expect(rows.slice(0, 3)).toEqual([
    'Asha    │ Pune      │ 2026-01-04',
    'Li, Wei │ São⏎Paulo │ 7         ',
    '        │ 東京      │ x         ',
  ])
  // Blank lines after the last row, 3 of them past what shows: the arrow keys need them.
  expect(rows.slice(3).every(l => l.trim() === '')).toBe(true)
  expect([rows.length, await hasTall(ui)]).toEqual([ROWS + 3, true])
  expect(await foot(ui)).toEqual(['rows 1–3 of 3', `${s.disk['/w/a.csv']!.length} B · modified ${(await foot(ui))[1]!.split('modified ')[1]}`])
  expect((await foot(ui))[1]).not.toContain('characters')
  // The footer's first line covers the engine's counter from edge to edge.
  const footer = await ui.find({ key: 'footer' })
  expect([footer.props.marginTop, (await linesIn(ui, 'footer'))[0]!.length]).toEqual([-1, 60])
  // Every column fits: nothing to move.
  expect(await ui.find({ key: 'cols-next' })).toBeUndefined()
  await ui.unmount()
})

test('a table page has its chips: raw, ask, the star and find, and no outline', async ($, on) => {
  seat(on, { '/w/a.csv': people(3) })
  const ui = await open($, '/w/a.csv')
  for (const k of ['raw', 'ask-file', 'bookmark', 'find', 'copy-path', 'key-raw', 'key-find', 'key-bookmark']) expect([k, !!(await ui.find({ key: k }))]).toEqual([k, true])
  for (const k of ['outline', 'key-outline']) expect(await ui.find({ key: k })).toBeUndefined()
  expect(await label(ui, 'raw')).toBe('raw')
  await ui.unmount()
})

test('a .tsv file parts its cells at tabs, and numbers align right', async ($, on) => {
  seat(on, { '/w/a.TSV': 'a,b\tcount\nx,y\t5\nz\t1200' })
  const ui = await open($, '/w/a.TSV')
  expect((await top(ui))[0]).toBe('a,b │ count')
  expect((await body(ui)).slice(0, 2)).toEqual(['x,y │     5', 'z   │  1200'])
  await ui.unmount()
})

test('1,000 rows: only those on screen are drawn, and the footer counts them', async ($, on) => {
  seat(on, { '/w/a.csv': people(1000) })
  const ui = await open($, '/w/a.csv')
  expect((await body(ui)).length).toBe(ROWS + 3)
  expect(await range(ui)).toBe('rows 1–23 of 1,000')
  // Each visible cell is a Button; the 3 spare rows are Text.
  expect((await ui.findAll({ type: 'Button' })).filter((b: Any) => /^cell:/.test(b.key)).length).toBe(ROWS * 3)
  await ui.unmount()
})

test('uneven rows: a cell with no header gets its own column, a missing one is blank', async ($, on) => {
  const s = seat(on, { '/w/a.csv': 'a,b,c\n1,2\n1,2,3,extra' })
  const ui = await open($, '/w/a.csv')
  expect((await top(ui))[0]).toBe('  a │   b │   c │ (col 4)')
  expect((await body(ui)).slice(0, 2)).toEqual(['  1 │   2 │     │        ', '  1 │   2 │   3 │ extra  '])
  expect(await ui.find({ key: 'cell:0:2' })).toBeUndefined()
  await ui.press({ key: 'head:3' })
  expect(s.copied).toEqual(['(col 4)'])
  await ui.unmount()
})

test('the drawing of 42 columns by 60 rows stays inside the limits', async ($, on) => {
  seat(on, { '/w/a.csv': grid(500, 42, () => 'x') })
  const ui = await open($, '/w/a.csv', { bodyColumns: 260, scroll: { offset: 0, bodyRows: 67 } })
  expect((await ui.findAll({ type: 'Button' })).filter((b: Any) => /^cell:/.test(b.key)).length).toBe(42 * 60)
  const { chars, nodes } = weigh(await ui.drawn())
  expect(chars).toBeLessThan(100_000)
  expect(nodes).toBeLessThan(20_000)
  await ui.unmount()
})

test('cells full of accents, or more cells than a drawing holds, stay inside the limits', async ($, on) => {
  seat(on, { '/w/a.csv': grid(500, 42, () => `x${'\u0301'.repeat(28)}`), '/w/b.csv': grid(500, 100, () => 'x') })
  const ui = await open($, '/w/a.csv', { bodyColumns: 260, scroll: { offset: 0, bodyRows: 107 } })
  expect(weigh(await ui.drawn()).chars).toBeLessThan(100_000)
  await view($, '/w/b.csv')
  await ui.redraw({ ...PROPS, bodyColumns: 620, scroll: { offset: 0, bodyRows: 107 } })
  expect(weigh(await ui.drawn()).nodes).toBeLessThan(20_000)
  // Too many for Buttons: the lines still say it all.
  expect((await body(ui))[99]!.split(' │ ').map(c => c.trim())).toEqual(Array.from({ length: 100 }, () => 'x'))
  await ui.unmount()
})

// ---- moving through the rows ----

test('the wheel, the arrows, the page keys, Home and End move the rows, and the engine stays at 0', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(1000) })
  const ui = await open($, '/w/a.csv')
  const END = CONTENT
  for (const [by, first] of [
    [1, 2], [5, 7], [-2, 5], [ROWS, 28], [-ROWS, 5], [-9, 1], [-1, 1],
    [END, 978], [1, 978], [ROWS, 978], [-1, 977], [-END, 1], [-END, 1],
  ] as const) {
    s.scrolls.length = 0
    await scroll($, by)
    expect([by, await range(ui)]).toEqual([by, `rows ${first}–${first === 978 ? '1,000' : first + ROWS - 1} of 1,000`])
    expect((await body(ui))[0]).toContain(`P${first} `)
    expect(s.scrolls.map(e => [e.by, e.offset])).toEqual([[by, 0]])
  }
  // At the end, the last row is the last that shows.
  await scroll($, END)
  expect((await body(ui))[ROWS - 1]).toMatch(/ 9990$/)
  // Wheel ticks that came together, however many, are no Home or End.
  await scroll($, -END)
  await scroll($, 600, { pointer: { column: 3, row: 9 } })
  expect(await range(ui)).toBe('rows 601–623 of 1,000')
  await ui.unmount()
})

// What a real terminal sent for presses that came quicker than they were answered.
test('quick presses the engine summed add up, and Home and End among them still reach the ends', async ($, on) => {
  seat(on, { '/w/a.csv': people(3000) })
  const ui = await open($, '/w/a.csv', { scroll: { offset: 0, bodyRows: 45 } })
  // The engine counts the rows of the Box as drawn.
  const press = async (by: number) => scroll($, by, { bodyRows: 38, contentRows: (await body(ui)).length + (await hasTall(ui) ? 1000 : 0) })
  for (const [what, sums, first] of [
    ['five Page Downs', [38, 152], 191], ['forty Downs', [1, 39], 41], ['Down three times, then End', [1, 1046], 2963],
    ['End, then Up twice', [1044, -2], 2961], ['End', [1044], 2963], ['Up twice and End in one', [1039], 2963],
  ] as const) {
    await press(-1044)
    expect([what, await range(ui)]).toEqual([what, 'rows 1–38 of 3,000'])
    for (const by of sums) await press(by)
    expect([what, (await range(ui))!.split('–')[0]]).toEqual([what, `rows ${grouped(first)}`])
  }
  await ui.unmount()
})

test('the rows on screen are counted as the engine does, once it has said', async ($, on) => {
  seat(on, { '/w/a.csv': people(100) })
  const ui = await open($, '/w/a.csv')
  // Fewer fit than was worked out: End still brings the last row, and the footer follows.
  await scroll($, CONTENT, { bodyRows: 20 })
  expect(await range(ui)).toBe('rows 81–100 of 100')
  expect((await body(ui))[19]).toContain('P100 ')
  expect((await body(ui)).length).toBe(23)
  // At the top nothing moves, yet the footer still has the right count.
  await scroll($, -1023, { bodyRows: 20, contentRows: 1023 })
  expect(await range(ui)).toBe('rows 1–20 of 100')
  await scroll($, -1, { bodyRows: 18, contentRows: 1023 })
  expect(await range(ui)).toBe('rows 1–18 of 100')
  await ui.unmount()
})

test('the lines above the rows are taken off their number', async ($, on) => {
  seat(on, { '/w/a.csv': people(100), '/w/wide.csv': grid(100, 11) })
  const ui = await open($, '/w/a.csv')
  await ui.press({ key: 'find' })
  expect(await range(ui)).toBe('rows 1–21 of 100')
  await ui.press({ key: 'find' })
  expect(await range(ui)).toBe('rows 1–23 of 100')
  // The column controls on a line of their own.
  await view($, '/w/wide.csv')
  expect((await top(ui)).length).toBe(3)
  expect(await range(ui)).toBe('rows 1–22 of 100')
  // A pane with no room to speak of still has one row.
  await ui.redraw({ ...PROPS, scroll: { offset: 0, bodyRows: 4 } })
  expect(await range(ui)).toBe('rows 1–1 of 100')
  await ui.unmount()
})

test('a scroll asked for by the plugin does not move the rows', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(1000) })
  const ui = await open($, '/w/a.csv')
  await scroll($, 5)
  s.scrolls.length = 0
  await scroll($, -5, { offset: 2, origin: { kind: 'plugin', name: 'file-viewer' } })
  expect(await range(ui)).toBe('rows 6–28 of 1,000')
  expect(s.scrolls.map(e => e.offset)).toEqual([0])
  await ui.unmount()
})

test("every other page's scroll goes on as it came", async ($, on) => {
  const s = seat(on, {
    '/w': null, '/w/a.md': '# Title\n\ntext', '/w/plain.csv': people(50), '/w/open.csv': 'a,b\n1,"never closed',
    '/w/empty.csv': '', '/w/bin.csv': 'a\u0000b',
  })
  const ui = await open($, '/w/plain.csv')
  await scroll($, 5)
  // As long as a table's own page is, so that its length alone doesn't tell them apart.
  const passes = async (requestId = 'file-viewer') => {
    const sent = { component: 'Pane', requestId, by: 7, offset: 9, bodyRows: 20, contentRows: CONTENT, origin: { kind: 'person' } }
    s.scrolls.length = 0
    await scroll($, 7, sent)
    expect(s.scrolls).toEqual([sent])
  }
  for (const path of ['/w/a.md', '/w', '/w/open.csv', '/w/empty.csv', '/w/bin.csv']) {
    await view($, path)
    await ui.drawn()
    s.writes.length = 0
    await passes()
    expect([path, s.writes]).toEqual([path, []])
  }
  // Another pane's scroll is its own, and a table file shown raw scrolls as plain text does.
  await view($, '/w/plain.csv')
  await ui.drawn()
  await passes('another-pane')
  expect(await range(ui)).toBe('rows 1–23 of 50')
  await ui.press({ key: 'raw' })
  await passes()
  await ui.unmount()
})

// ---- the engine's window ----

test('a table drawn with the window further down has no blank Box under it, until the window is back', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(1000), '/w/slow.csv': people(1000) })
  const ui = await open($, '/w/a.csv')
  await ui.drawn()
  // A scroll while the table is read is the engine's: what is on screen is the page before.
  let go = () => {}
  s.gates['/w/slow.csv'] = new Promise(done => { go = done })
  const loading = view($, '/w/slow.csv')
  await later(20)
  s.scrolls.length = 0
  await scroll($, 3)
  expect(s.scrolls.map(e => e.offset)).toEqual([3])
  go()
  await loading
  await ui.redraw({ ...PROPS, scroll: { offset: 3, bodyRows: 30 } })
  expect([await hasTall(ui), (await body(ui)).length, await range(ui)]).toEqual([false, ROWS + 3, 'rows 1–23 of 1,000'])
  // However little is under the rows, the person's next scroll brings the window back, and no more.
  s.scrolls.length = 0
  await scroll($, 5, { offset: 3, contentRows: ROWS + 3 })
  expect([s.scrolls.map(e => e.offset), await range(ui)]).toEqual([[0], 'rows 1–23 of 1,000'])
  await ui.redraw({ ...PROPS, scroll: { offset: 0, bodyRows: 30 } })
  expect([await hasTall(ui), (await body(ui)).length]).toEqual([true, ROWS + 3])
  await ui.unmount()
})

test('the rows fill their Box to its right edge, where the engine would draw a scrollbar', async ($, on) => {
  seat(on, { '/w/a.csv': people(100) })
  const ui = await open($, '/w/a.csv')
  const { props } = await ui.find({ key: 'doc' })
  expect([props.paddingX, props.paddingRight, props.paddingLeft]).toEqual([undefined, undefined, undefined])
  // Each line leaves its own margin, the header's too, and none reaches the pane's edge.
  const above = (await ui.find({ key: 'table-head' })).props
  expect([above.paddingX, above.paddingRight, above.paddingLeft, await margins(ui)]).toEqual([undefined, 1, undefined, [1]])
  expect(Math.max(...[...await top(ui), ...await body(ui)].map(l => l.length))).toBeLessThanOrEqual(56)
  await ui.unmount()
})

test('the key list takes the place of the rows, scrolls as the engine does, and gives them back', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(1000), '/w/empty.csv': '' })
  const ui = await open($, '/w/a.csv')
  await scroll($, 40, { pointer: { column: 1, row: 1 } })
  const before = [await body(ui), await top(ui), await foot(ui)]
  await key(ui, '?')
  const inside = async () => (await ui.find({ key: 'doc' })).children.map((c: Any) => JSON.stringify(c).includes('help-list'))
  expect([await inside(), (await ui.findAll({ key: 'help-list' })).length]).toEqual([[true], 1])
  // The engine's counter is right here, so nothing is drawn over it, and no rows are counted.
  expect([(await ui.find({ key: 'footer' })).props.marginTop, (await foot(ui)).length]).toEqual([undefined, 1])
  expect((await foot(ui))[0]).toContain('modified')
  for (const contentRows of [40, CONTENT, ROWS]) {
    const sent = { component: 'Pane', requestId: 'file-viewer', by: 7, offset: 9, bodyRows: ROWS, contentRows, origin: { kind: 'person' } }
    s.scrolls.length = 0
    await scroll($, 7, sent)
    expect(s.scrolls).toEqual([sent])
  }
  // Scrolled down when it closes: the rows come back, and the window with the next drawing.
  await ui.redraw({ ...PROPS, scroll: { offset: 9, bodyRows: 30 } })
  expect(await inside()).toEqual([true])
  await key(ui, '?')
  expect([await body(ui), await top(ui), await foot(ui)]).toEqual(before)
  expect(await hasTall(ui)).toBe(false)
  await ui.redraw({ ...PROPS, scroll: { offset: 0, bodyRows: 30 } })
  expect(await hasTall(ui)).toBe(true)
  await view($, '/w/empty.csv')
  await key(ui, '?')
  expect(await inside()).toEqual([true])
  await ui.unmount()
})

// ---- moving through the columns ----

test('< and > move the columns by one; the first stays, and the count follows', async ($, on) => {
  seat(on, { '/w/a.csv': grid(5, 11, (r, c) => `row${r}col${String(c).padStart(2, '0')}`) })
  // 56 columns of room: the first column and four more of 9, with 3 between each.
  const ui = await open($, '/w/a.csv')
  const shown = async () => [textOf(await ui.find({ key: 'cols' })), (await body(ui))[0]]
  expect(await shown()).toEqual(['‹ cols 2–5 of 11 ›', 'row1col01 │ row1col02 │ row1col03 │ row1col04 │ row1col…'])
  await key(ui, '>')
  expect(await shown()).toEqual(['‹ cols 3–6 of 11 ›', 'row1col01 │ row1col03 │ row1col04 │ row1col05 │ row1col…'])
  await ui.press({ key: 'cols-next' })
  expect((await shown())[0]).toBe('‹ cols 4–7 of 11 ›')
  await ui.press({ key: 'cols-prev' })
  await key(ui, '<')
  expect((await shown())[0]).toBe('‹ cols 2–5 of 11 ›')
  await key(ui, '<')
  expect((await shown())[0]).toBe('‹ cols 2–5 of 11 ›')
  for (let k = 0; k < 20; k++) await key(ui, '>')
  const end = ['‹ cols 9–11 of 11 ›', 'row1col01 │ row1col09 │ row1col10 │ row1col11']
  expect(await shown()).toEqual(end)
  // One back from the end is one press, however often > was pressed there.
  await key(ui, '<')
  expect((await shown())[0]).toBe('‹ cols 8–11 of 11 ›')
  await ui.unmount()
})

test('the controls sit at the right of the header when they fit there', async ($, on) => {
  seat(on, { '/w/a.csv': `a,b\nx,${'y'.repeat(40)}`, '/w/b.csv': `aaaaaaaaaaaa,${'b'.repeat(30)},${'c'.repeat(30)}\n1,2,3` })
  // 66 columns of room. The last column is cut to what is left, and the line is full.
  const ui = await open($, '/w/b.csv', { bodyColumns: 70 })
  expect((await top(ui)).length).toBe(3)
  await key(ui, '>')
  expect((await top(ui)).length).toBe(2)
  expect((await top(ui))[0]).toMatch(/^aaaaaaaaaaaa │ c{30}‹ cols 3–3 of 3 ›$/)
  await view($, '/w/a.csv')
  // 'y' is cut at 32 columns, as every cell is; its column is all there.
  expect(await ui.find({ key: 'cols' })).toBeUndefined()
  await ui.unmount()
})

test('a pane made narrower works its columns and rows out again', async ($, on) => {
  seat(on, { '/w/a.csv': people(100) })
  const ui = await open($, '/w/a.csv')
  await scroll($, CONTENT)
  expect(await range(ui)).toBe('rows 78–100 of 100')
  await ui.redraw({ ...PROPS, bodyColumns: 24, scroll: { offset: 0, bodyRows: 48 } })
  expect((await top(ui)).slice(1).map(l => l.length)).toEqual([15, 15])
  expect(await ui.find({ key: 'cols' })).toBeDefined()
  // 40 rows fit now, and the last stays at the bottom.
  expect(await range(ui)).toBe('rows 61–100 of 100')
  await ui.unmount()
})

// ---- copying ----

test("a click copies a cell's whole text, line breaks included, cut or not", async ($, on) => {
  const long = `${'word '.repeat(20)}end`
  const s = seat(on, { '/w/a.csv': `name,"long\nname"\nA,"${long}"\nB,"one\r\ntwo \u001b[31mred"` })
  const ui = await open($, '/w/a.csv')
  expect(await label(ui, 'cell:0:1')).toMatch(/…$/)
  for (const k of ['cell:0:1', 'cell:1:1', 'head:1']) await ui.press({ key: k })
  expect(s.copied).toEqual([long, 'one\ntwo red', 'long\nname'])
  expect(s.toasts).toEqual(['Copied: word word word word word word word word…', 'Copied: one⏎two red', 'Copied: long⏎name'])
  await ui.unmount()
})

test('a Button drawn before a scroll copies its own row', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(1000) })
  const ui = await open($, '/w/a.csv')
  const third = (await ui.findAll({ type: 'Button' })).find((b: Any) => b.props.label?.startsWith('P3 '))
  await scroll($, 1)
  await ui.press({ key: third.key })
  expect(s.copied).toEqual(['P3'])
  await ui.unmount()
})

// ---- raw, and files that are no table ----

test('raw shows the plain file, and formatted goes back to the same row and column', async ($, on) => {
  seat(on, { '/w/a.csv': grid(300, 11) })
  const ui = await open($, '/w/a.csv')
  await scroll($, 40, { pointer: { column: 1, row: 1 } })
  await key(ui, '>')
  const before = [await body(ui), await top(ui), await foot(ui)]
  expect(before[2]![0]).toContain('rows 41–')
  await ui.press({ key: 'raw' })
  expect(await label(ui, 'raw')).toBe('formatted')
  expect(await ui.find({ key: 'table-head' })).toBeUndefined()
  for (const k of ['key-cols-prev', 'key-cols-next']) expect(await ui.find({ key: k })).toBeUndefined()
  expect((await ui.find({ key: 'r0' }))?.children[0]).toMatchObject({ type: 'Code', props: { path: '/w/a.csv', startLine: 1 } })
  expect((await foot(ui))[0]).toMatch(/characters · ~.* tokens · modified/)
  await key(ui, 'r')
  expect([await body(ui), await top(ui), await foot(ui)]).toEqual(before)
  await ui.unmount()
})

test('an unclosed quote shows why, then the plain file', async ($, on) => {
  seat(on, { '/w/a.csv': 'a,b\n1,2\n3,"never closed\n5,6' })
  const ui = await open($, '/w/a.csv')
  expect(await ui.find({ type: 'Text', text: /^Couldn't read this as a table: a quote on line 3 is never closed$/ })).toBeDefined()
  expect((await ui.find({ key: 'r0' }))?.children[0]).toMatchObject({ type: 'Code', props: { source: 'a,b\n1,2\n3,"never closed\n5,6' } })
  expect((await foot(ui))[0]).toContain('characters')
  await ui.press({ key: 'raw' })
  expect(await ui.find({ type: 'Text', text: /Couldn't read/ })).toBeUndefined()
  await ui.unmount()
})

test('an empty file, a header alone, a binary file and a missing one each say so', async ($, on) => {
  const s = seat(on, { '/w/empty.csv': '\n', '/w/head.csv': 'name,city\n', '/w/bin.csv': 'PK\u0000\u0001', '/w/gone.csv': 'a,b\n1,2' })
  const ui = await open($, '/w/empty.csv')
  expect((await body(ui)).join('')).toBe('This file is empty')
  expect((await foot(ui))[0]).toMatch(/^1 B · modified /)
  await view($, '/w/head.csv')
  expect((await top(ui))[0]).toBe('name │ city')
  expect((await body(ui)).filter(l => l.trim())).toEqual(['no rows'])
  // No rows to count, and none to scroll to: no blank Box, so no counter of the engine's to cover.
  expect([(await foot(ui)).length, await hasTall(ui), (await ui.find({ key: 'footer' })).props.marginTop]).toEqual([1, false, undefined])
  expect((await foot(ui))[0]).toMatch(/^10 B · modified /)
  await view($, '/w/bin.csv')
  expect((await body(ui)).join('')).toBe('/w/bin.csv: a binary file (an archive, a video or the like); the pane shows text only.')
  await view($, '/w/gone.csv')
  expect((await body(ui))[0]).toBe('  1 │   2')
  delete s.disk['/w/gone.csv']
  await ui.redraw()
  expect((await body(ui)).join('')).toBe('File not found: /w/gone.csv')
  // What is on screen is no table now: its scrolls are the engine's.
  s.scrolls.length = 0
  await scroll($, 2)
  expect(s.scrolls.map(e => e.offset)).toEqual([2])
  await ui.unmount()
})

// ---- reading ----

test('of a 5 MB file the first 2 MB are read, once, and the footer says so', async ($, on) => {
  const row = `${'x'.repeat(60)},${'y'.repeat(38)}\n`
  const s = seat(on, { '/w/big.csv': `a,b\n${row.repeat(52_429)}` })
  const size = s.disk['/w/big.csv']!.length
  expect(size).toBeGreaterThan(5 * 1024 * 1024 - 100_000)
  const ui = await open($, '/w/big.csv', { bodyColumns: 100 })
  expect(s.reads).toEqual([{ path: '/w/big.csv', offset: 0, length: 2_097_152 }])
  const whole = Math.floor((2_097_152 - 4) / row.length)
  const grouped = whole.toLocaleString('en-US')
  expect(await range(ui)).toBe(`rows 1–${ROWS} of ${grouped} loaded · first 2 MB of 5.0 MB`)
  await scroll($, CONTENT)
  expect(await range(ui)).toContain(`–${grouped} of ${grouped} loaded`)
  await ui.unmount()
})

test('a header with no whole row in the part that was read still says it is a part', async ($, on) => {
  const s = seat(on, { '/w/a.csv': 'a,b\n1,2' })
  s.sizes['/w/a.csv'] = 3 * 1024 * 1024
  const ui = await open($, '/w/a.csv', { bodyColumns: 100 })
  expect((await body(ui)).filter(l => l.trim())).toEqual(['no rows'])
  expect(await range(ui)).toBe('0 rows loaded · first 2 MB of 3.0 MB')
  await ui.unmount()
})

test('scrolling and moving columns read nothing again; a changed file is read once more', async ($, on) => {
  const s = seat(on, { '/w/a.csv': grid(500, 11) })
  const ui = await open($, '/w/a.csv')
  await ui.drawn()
  for (let k = 0; k < 60; k++) await scroll($, 1)
  await key(ui, '>')
  expect(await range(ui)).toContain('rows 61–')
  expect(s.reads.length).toBe(1)
  s.disk['/w/a.csv'] = grid(400, 11)
  s.times['/w/a.csv'] = 2
  await s.clock.advance(1500)
  expect(await range(ui)).toMatch(/^rows 61–\d+ of 400$/)
  expect(textOf(await ui.find({ key: 'cols' }))).toContain('cols 3–')
  expect(s.reads.length).toBe(2)
  await ui.unmount()
})

test('a scroll while a changed file is read again moves the table on screen', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(500) })
  const ui = await open($, '/w/a.csv')
  await ui.drawn()
  let go = () => {}
  s.gates['/w/a.csv'] = new Promise(done => { go = done })
  s.times['/w/a.csv'] = 2
  const ticking = s.clock.advance(1500)
  await later(20)
  s.scrolls.length = 0
  const moving = scroll($, 4)
  await later(20)
  go()
  await Promise.all([ticking, moving])
  expect(s.scrolls.map(e => e.offset)).toEqual([0])
  expect(await range(ui)).toBe('rows 5–27 of 500')
  await ui.unmount()
})

test('the 3 tables used last are kept, and a file is read once for two drawings', async ($, on) => {
  const disk: Record<string, string> = {}
  for (const n of ['k1', 'k2', 'k3', 'k4']) disk[`/w/${n}.csv`] = people(3)
  const s = seat(on, disk)
  const ui = await open($, '/w/k1.csv')
  const read = async (n: string) => { s.reads.length = 0; await view($, `/w/${n}.csv`); await ui.drawn(); return s.reads.length }
  expect([await read('k2'), await read('k3'), await read('k1')]).toEqual([1, 1, 0])
  expect([await read('k4'), await read('k1'), await read('k3'), await read('k2')]).toEqual([1, 0, 0, 1])
  let go = () => {}
  s.gates['/w/k4.csv'] = new Promise(done => { go = done })
  s.times['/w/k4.csv'] = 9
  s.reads.length = 0
  const moving = view($, '/w/k4.csv')
  const two = $.ui.mount({ ...PANE, surface: 'desktop' } as Any)
  await later(20)
  go()
  await moving
  await (await two).unmount()
  expect(s.reads.length).toBe(1)
  await ui.unmount()
})

test('a file cut from 1,000 rows to 10 while row 900 is first still shows rows', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(1000) })
  const ui = await open($, '/w/a.csv')
  await scroll($, 899, { pointer: { column: 1, row: 1 } })
  expect(await range(ui)).toBe('rows 900–922 of 1,000')
  s.disk['/w/a.csv'] = people(10)
  s.times['/w/a.csv'] = 2
  await s.clock.advance(1500)
  expect(await range(ui)).toBe('rows 1–10 of 10')
  expect((await body(ui))[0]).toContain('P1 ')
  // The next move starts from what is on screen, not from row 900.
  s.disk['/w/a.csv'] = people(100)
  s.times['/w/a.csv'] = 3
  await scroll($, -1)
  await s.clock.advance(1500)
  expect(await range(ui)).toBe('rows 1–23 of 100')
  await ui.unmount()
})

// ---- landing ----

test('a table opens at its first row and column, again each time', async ($, on) => {
  seat(on, { '/w/a.csv': grid(300, 11), '/w/b.csv': grid(300, 11), '/w/c.md': 'x' })
  const ui = await open($, '/w/a.csv')
  for (const next of ['/w/b.csv', '/w/a.csv', '/w/a.csv']) {
    await scroll($, 9)
    await key(ui, '>')
    expect(await range(ui)).toContain('rows 10–')
    await view($, next)
    expect(await range(ui)).toContain('rows 1–')
    expect(textOf(await ui.find({ key: 'cols' }))).toContain('cols 2–')
  }
  await scroll($, 9)
  await view($, '/w/c.md')
  await ui.press({ key: 'back' })
  expect(await range(ui)).toContain('rows 1–')
  await ui.unmount()
})

// The engine's `$` as far as openAt and /view use it, with its scrolls heard: the kit refuses them.
const desk = (read: (path: string) => Promise<string> = async () => 'a,b', refusal = '') => {
  const state = new Map<string, { value: unknown; version: number }>()
  const asked: string[] = []
  const $ = {
    state: {
      get: async (ref: Any) => state.get(ref.key) ?? { value: undefined, version: 0 },
      set: async (ref: Any, value: unknown) => {
        const version = (state.get(ref.key)?.version ?? 0) + 1
        state.set(ref.key, { value, version })
        return { isSet: true, version }
      },
    },
    clock: { sleep: () => new Promise(() => {}) },
    process: { run: async () => { throw new Error('no process here') } },
    ui: {
      resolve: () => Object.fromEntries(['Box', 'Text', 'Markdown', 'Button', 'Input', 'Code'].map(n => [n, n])),
      open: async (e: Any) => { asked.push(`open ${e.title}`); return { isPlaced: true } },
      scroll: async (e: Any) => { asked.push(`scroll ${e.in} ${e.to.key ?? e.to}`); return refusal ? { deny: refusal } : {} },
      toast: (text: string) => { asked.push(`toast ${text}`) },
    },
    fs: { stat: async () => ({ kind: 'file', size: 3, mtimeMs: 1, isLink: false }), read },
    store: { get: async () => undefined },
  } as Any
  const value = (key: string): Any => (state.get(key)?.value as Any)?.value
  return { $, asked, value }
}

// The viewer's own hooks, called as the engine does: its `/view`, its drawing of the pane, its
// scroll. `scroll` gives the offset passed on.
const hooks = () => {
  const got = new Map<string, Any>()
  register(((name: string, ...rest: Any[]) => { got.set(`${name} ${rest.length > 1 ? rest[0].component ?? '' : ''}`.trim(), rest.at(-1)) }) as Any, {} as Any)
  return {
    run: ($: Any, args: string) => got.get('command.run')($, { command: 'view', args, ...typed }),
    draw: ($: Any, offset = 0, surface = 'terminal'): Promise<Any> =>
      got.get('ui.render Pane')($, { surface, component: 'Pane', requestId: 'file-viewer', props: { ...PROPS, scroll: { offset, bodyRows: 30 } } }),
    scroll: async ($: Any, by: number, more: Any = {}): Promise<number | undefined> => {
      let passed: number | undefined
      const e = { component: 'Pane', requestId: 'file-viewer', by, offset: by, bodyRows: ROWS, contentRows: CONTENT, origin: { kind: 'person' }, ...more }
      await got.get('ui.scroll')($, e, async (sent: Any) => { passed = sent.offset; return {} })
      return passed
    },
  }
}

test('a table drawn with the window further down asks for its start, once a drawing, refused or not', async () => {
  for (const refusal of ['', 'the window moved meanwhile']) {
    let go = () => {}
    const { $, asked } = desk(async path => {
      if (path.endsWith('.csv')) await new Promise<void>(done => { go = done })
      return people(100)
    }, refusal)
    const { draw } = hooks()
    const path = `/o/${refusal.length}.csv`
    await openAt($, path, {})
    await later(5)
    const count = () => asked.filter(a => a === 'scroll file-viewer start').length
    // The landing's own.
    expect(count()).toBe(1)
    const first = draw($, 3)
    await later(5)
    go()
    expect(textOf(await first)).toContain('P1 ')
    await later(5)
    expect(count()).toBe(2)
    await later(200)
    expect(count()).toBe(2)
    await draw($, 0)
    await later(5)
    expect(count()).toBe(2)
    // Another page landed, or this one again, while it was being read: the window is the later one's.
    for (const next of [`/o/b${refusal.length}.csv`, '/o/next.md']) {
      await openAt($, `/o/b${refusal.length}.csv`, {})
      const late = draw($, 3)
      await later(5)
      await openAt($, next, {})
      await later(5)
      const landings = count()
      go()
      await late
      await later(5)
      expect([next, count()]).toEqual([next, landings])
    }
  }
})

test("a slow table's late drawing leaves the scrolls to the table opened after it", async () => {
  let go = () => {}
  const { $, value } = desk(async path => {
    if (path === '/l/slow.csv') await new Promise<void>(done => { go = done })
    return people(100)
  })
  const { draw, scroll: move } = hooks()
  await openAt($, '/l/slow.csv', {})
  const slow = draw($)
  await later(5)
  await openAt($, '/l/b.csv', {})
  await draw($)
  go()
  await slow
  // Before the later table is drawn again.
  expect(await move($, 4)).toBe(0)
  expect(value('tableAt')).toMatchObject({ path: '/l/b.csv', row: 4 })
})

test('a table opened after a scrolled document is scrolled to its start; a plain file is not', async () => {
  const { run } = hooks()
  for (const [path, wanted] of [['/d/a.txt', []], ['/d/t.csv', ['scroll file-viewer start']], ['/d/t.tsv', ['scroll file-viewer start']]] as const) {
    for (const way of [($: Any) => openAt($, path, {}), ($: Any) => run($, path)]) {
      const { $, asked } = desk()
      await way($)
      await later(5)
      expect(asked.filter(a => a.startsWith('scroll'))).toEqual(wanted as Any)
    }
  }
  // Shown raw it is a plain file.
  const { $, asked } = desk()
  await $.state.set({ key: 'overlays' }, { shape: 'overlays-4', value: { list: false, help: false, raw: true, outline: false, rawFor: '' } })
  await openAt($, '/d/t.csv', {})
  await later(5)
  expect(asked).toEqual(['open t.csv'])
})

test('moveTable keeps within the table, and does nothing to another page', async () => {
  let go = () => {}
  const { $, value } = desk(async path => {
    if (path.includes('slow')) await new Promise<void>(done => { go = done })
    return grid(50, 11)
  })
  await openAt($, '/m/a.csv', {})
  await moveTable($, '/m/a.csv', { row: 7, col: 3, mark: { row: 7, col: -1 } })
  expect(value('tableAt')).toEqual({ path: '/m/a.csv', row: 7, col: 3, shown: 200, mark: { row: 7, col: -1 } })
  await moveTable($, '/m/a.csv', { row: 999, col: 99 })
  expect(value('tableAt')).toMatchObject({ row: 49, col: 10, mark: { row: 7, col: -1 } })
  await moveTable($, '/m/a.csv', { row: -5, col: 0 })
  expect(value('tableAt')).toMatchObject({ row: 0, col: 1 })
  await moveTable($, '/m/other.csv', { row: 7 })
  expect(value('tableAt')).toMatchObject({ path: '/m/a.csv', row: 0 })
  // One still loading when another page lands, the same file again included.
  for (const [slow, next] of [['/m/slow1.csv', '/m/a.csv'], ['/m/slow2.csv', '/m/slow2.csv']] as const) {
    await openAt($, slow, {})
    const late = moveTable($, slow, { row: 9 })
    await later(5)
    await openAt($, next, {})
    go()
    await late
    expect(value('tableAt')).toMatchObject({ path: next, row: 0 })
  }
})

test('a table that loads slowly does not take over from a page opened later', async ($, on) => {
  const s = seat(on, { '/w/slow.csv': people(50), '/w/b.csv': grid(300, 11), '/w/c.md': 'the later page' })
  const ui = await open($, '/w/b.csv')
  await ui.drawn()
  for (const [path, says] of [['/w/b.csv', /^rows 1–22 of 300$/], ['/w/c.md', undefined]] as const) {
    let go = () => {}
    s.gates['/w/slow.csv'] = new Promise(done => { go = done })
    s.times['/w/slow.csv'] = (s.times['/w/slow.csv'] ?? 1) + 1
    const slow = view($, '/w/slow.csv')
    await later(20)
    const next = view($, path)
    await later(20)
    go()
    await Promise.all([slow, next])
    expect(await label(ui, 'copy-path')).toBe(path)
    if (says) {
      expect(await range(ui)).toMatch(says)
      await scroll($, 3)
      expect(await range(ui)).toContain('rows 4–')
    }
  }
  await ui.unmount()
})

test('. and - from a table step through the folder and go up', async ($, on) => {
  const s = seat(on, { '/w': null, '/w/a.csv': people(3), '/w/b.csv': 'x,y\n8,9', '/w/c.md': 'text' })
  const ui = await open($, '/w/a.csv')
  await key(ui, '.')
  expect((await body(ui))[0]).toBe('  8 │   9')
  await key(ui, '.')
  expect(await label(ui, 'copy-path')).toBe('/w/c.md')
  await key(ui, ',')
  expect(await label(ui, 'copy-path')).toBe('/w/b.csv')
  // The kit refuses the scroll to its row, which is tried a few times.
  const going = key(ui, '-')
  await later(20)
  await s.clock.advance(1000)
  await going
  expect(await ui.find({ key: 't:/w/b.csv' })).toBeDefined()
  await ui.unmount()
})

// ---- VS Code and the phone ----

test('every surface draws a table', async ($, on) => {
  seat(on, { '/w/a.csv': grid(5, 11) })
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await open($, '/w/a.csv', {}, surface)
    const all = textOf(await ui.drawn())
    expect([surface, /c1 .*│ c2 /.test(all), /r5c1 .*│ r5c2 /.test(all)]).toEqual([surface, true, true])
    await ui.press({ key: 'cols-next' })
    expect(textOf(await ui.drawn())).toMatch(/r5c1 .*│ r5c3 /)
    await ui.unmount()
  }
})

test('outside the terminal 200 rows show, then 200 more, and its scrolls are left alone', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(450), '/w/b.csv': people(3) })
  const ui = await open($, '/w/a.csv', {}, 'vscode')
  const cells = async () => (await ui.findAll({ type: 'Button' })).filter((b: Any) => /^cell:\d+:0$/.test(b.key)).length
  expect([await cells(), await label(ui, 'more-rows'), await range(ui)]).toEqual([200, '… 250 more rows', 'rows 1–200 of 450'])
  await ui.press({ key: 'more-rows' })
  expect([await cells(), await label(ui, 'more-rows'), await range(ui)]).toEqual([400, '… 50 more rows', 'rows 1–400 of 450'])
  await ui.press({ key: 'more-rows' })
  expect([await cells(), await label(ui, 'more-rows'), await range(ui)]).toEqual([450, undefined, 'rows 1–450 of 450'])
  // Its page scrolls as a whole, also when a terminal has the same table.
  const passes = async () => {
    for (const [by, offset] of [[5, 5], [-1, 4], [400, 404]] as const) {
      s.scrolls.length = 0
      await scroll($, by, { offset, contentRows: 470 })
      expect(s.scrolls.map(e => e.offset)).toEqual([offset])
    }
  }
  await passes()
  const beside = await $.ui.mount({ ...PANE, surface: 'terminal' } as Any)
  await passes()
  expect(await range(beside)).toBe('rows 1–23 of 450')
  await beside.unmount()
  await view($, '/w/b.csv')
  expect([await cells(), await label(ui, 'more-rows')]).toEqual([3, undefined])
  await ui.unmount()
  expect(s.reads.length).toBe(2)
})

test('outside the terminal a table too big for one drawing stops, and says so', async ($, on) => {
  seat(on, { '/w/a.csv': grid(5000, 12) })
  const ui = await open($, '/w/a.csv', { bodyColumns: 120 }, 'mobile')
  for (let k = 0; k < 30 && (await ui.find({ key: 'more-rows' })); k++) await ui.press({ key: 'more-rows' })
  const { chars, nodes } = weigh(await ui.drawn())
  expect(chars).toBeLessThan(100_000)
  expect(nodes).toBeLessThan(20_000)
  const last = Number(/^rows 1–(\d+) of 5,000$/.exec((await range(ui))!)?.[1])
  expect(last).toBeGreaterThan(200)
  expect(textOf(await ui.find({ key: 'doc' }))).toContain(`… ${(5000 - last).toLocaleString('en-US')} more rows`)
  await ui.unmount()
})

// ---- find ----

const type = ($: Any, text: string) => $.ui.input({ plugin: 'file-viewer', key: 'find-input', text, kind: 'change' })
const enter = ($: Any, text: string) => $.ui.input({ plugin: 'file-viewer', key: 'find-input', text })
const inverseIn = (node: Any): string[] => !node || typeof node === 'string' ? []
  : node.type === 'Text' && node.props?.inverse ? [textOf(node)] : (node.children ?? []).flatMap(inverseIn)
const inverse = async (ui: Any) => inverseIn(await ui.drawn())
const count = async (ui: Any) => ((await ui.find({ key: 'findbar' })).children ?? []).filter((c: Any) => c.type === 'Text').map(textOf).join('').trim()
const colsOn = async (ui: Any) => textOf(await ui.find({ key: 'cols' }))
// People, some of whom live elsewhere: by row, from 1.
const settled = (rows: number, cities: Record<number, string>) =>
  `name,city,count\n${Array.from({ length: rows }, (_, k) => `P${k + 1},${cities[k + 1] ?? `City ${k + 1}`},${k * 10}\n`).join('')}`

test('find counts the cells, and Enter walks them, each in the middle of the rows and inverse', async ($, on) => {
  seat(on, { '/w/a.csv': settled(300, { 5: 'Needle A', 150: 'a needle B', 299: 'NEEDLE C' }) })
  const ui = await open($, '/w/a.csv')
  await key(ui, '/')
  expect(await count(ui)).toBe('')
  await type($, 'needle')
  expect([await count(ui), await range(ui), await inverse(ui)]).toEqual(['3 cells', 'rows 1–21 of 300', []])
  // The 150th of 300 is the 11th of 21. Near an end, the rows stop at it.
  const stops = [['1/3', 'rows 1–21', 'Needle A'], ['2/3', 'rows 140–160', 'a needle B'], ['3/3', 'rows 280–300', 'NEEDLE C']] as const
  const at = async (k: number) => {
    const [n, rows, cell] = stops[k]!
    expect([await count(ui), await range(ui), (await inverse(ui)).map(t => t.trimEnd())]).toEqual([`"needle" ${n}`, `${rows} of 300`, [cell]])
  }
  for (const k of [0, 1, 2, 0]) { await enter($, 'needle'); await at(k) }
  await key(ui, 'p'); await at(2)
  await key(ui, 'p'); await at(1)
  await key(ui, 'n'); await at(2)
  await ui.press({ key: 'find-next' }); await at(0)
  await ui.press({ key: 'find-prev' }); await at(2)
  // Scrolled away from, the next jump goes on from the same hit.
  await scroll($, -250, { pointer: { column: 1, row: 1 }, bodyRows: 21, contentRows: 1024 })
  await key(ui, 'p'); await at(1)
  // Another text starts over, and the rows stay.
  await type($, 'P150')
  expect([await count(ui), await range(ui), await inverse(ui)]).toEqual(['1 cell', 'rows 140–160 of 300', []])
  await type($, 'nowhere')
  expect(await count(ui)).toBe('none')
  for (const k of ['n', 'p']) await key(ui, k)
  expect([await count(ui), await range(ui)]).toEqual(['none', 'rows 140–160 of 300'])
  // From before the first, back is the last.
  await type($, 'needle')
  await key(ui, 'p'); await at(2)
  // Closed, nothing is marked and n moves nothing.
  await ui.press({ key: 'find-close' })
  expect(await inverse(ui)).toEqual([])
  const before = await range(ui)
  await key(ui, 'n')
  expect(await range(ui)).toBe(before)
  await ui.unmount()
})

test('presses of n that come before the drawing each go one hit on', async ($, on) => {
  seat(on, { '/w/a.csv': people(300) })
  const ui = await open($, '/w/a.csv')
  await key(ui, '/')
  await type($, 'City ')
  const twin = (await ui.findAll({ type: 'Button' })).find((b: Any) => b.props.hotkey === 'n')
  await Promise.all(Array.from({ length: 4 }, () => ui.press({ key: twin.key })))
  expect(await count(ui)).toBe('"City " 4/300')
  await ui.unmount()
})

test('a hit in a column off screen moves the columns just enough to show it whole', async ($, on) => {
  seat(on, { '/w/a.csv': grid(50, 11, (r, c) => (r === 30 && c === 9 ? 'target009' : `row${String(r).padStart(2, '0')}co${String(c).padStart(2, '0')}`)) })
  const ui = await open($, '/w/a.csv')
  await key(ui, '/')
  await type($, 'target')
  await key(ui, 'n')
  expect([await colsOn(ui), await inverse(ui)]).toEqual(['‹ cols 7–10 of 11 ›', ['target009']])
  await key(ui, '<')
  expect(await colsOn(ui)).toBe('‹ cols 6–9 of 11 ›')
  // Cut at the right edge is not on screen whole; left of the first one is not either.
  await key(ui, 'n')
  expect(await colsOn(ui)).toBe('‹ cols 7–10 of 11 ›')
  for (let k = 0; k < 9; k++) await key(ui, '>')
  await type($, 'row20co03')
  await key(ui, 'n')
  expect([await colsOn(ui), await inverse(ui)]).toEqual(['‹ cols 3–6 of 11 ›', ['row20co03']])
  // On screen already, or in the first column, which always is: they stay.
  for (const text of ['row40co04', 'row45co01']) {
    await type($, text)
    await key(ui, 'n')
    expect([await colsOn(ui), await inverse(ui)]).toEqual(['‹ cols 3–6 of 11 ›', [text]])
  }
  await type($, 'row02co11')
  await key(ui, 'n')
  expect([await colsOn(ui), await inverse(ui)]).toEqual(['‹ cols 9–11 of 11 ›', ['row02co11']])
  await ui.unmount()
})

test('a match in the part of a cell that is cut off is found, and the cell marked as drawn', async ($, on) => {
  seat(on, { '/w/a.csv': `name,note\nA,short\nB,"${'word '.repeat(20)}hidden"` })
  const ui = await open($, '/w/a.csv')
  await key(ui, '/')
  await type($, 'HIDDEN')
  await enter($, 'HIDDEN')
  expect([await count(ui), await inverse(ui)]).toEqual(['"HIDDEN" 1/1', [`${'word '.repeat(6)}w…`]])
  await ui.unmount()
})

test('a match in the header moves the columns and not the rows', async ($, on) => {
  const s = seat(on, { '/w/a.csv': grid(300, 11, (r, c) => `row${r}col${c}`).replace('c10,', 'Wanted,') })
  const ui = await open($, '/w/a.csv')
  await key(ui, '/')
  await scroll($, 100, { pointer: { column: 1, row: 1 } })
  const before = await range(ui)
  expect(before).toContain('rows 101–')
  await type($, 'wanted')
  await key(ui, 'n')
  expect([await count(ui), await range(ui), (await inverse(ui)).map(t => t.trim())]).toEqual(['"wanted" 1/1', before, ['Wanted']])
  expect((await top(ui)).join()).toContain('Wanted')
  // Marked or not, a click copies it.
  await ui.press({ key: 'head:9' })
  expect(s.copied).toEqual(['Wanted'])
  await ui.unmount()
})

test('the keys of a table, typed into the find field, move nothing', async ($, on) => {
  seat(on, { '/w': null, '/w/a.csv': grid(300, 11), '/w/b.csv': people(3) })
  const ui = await open($, '/w/a.csv')
  await key(ui, '>')
  await scroll($, 5)
  await key(ui, '/')
  const now = async () => [await range(ui), await colsOn(ui), await label(ui, 'copy-path')]
  const before = await now()
  for (const text of ['<', '<>', '<>.', '<>.,', ',', '.', '>']) {
    await type($, text)
    expect(await now()).toEqual(before)
  }
  await ui.unmount()
})

test('raw view, and a file with an unclosed quote, find lines as before', async ($, on) => {
  const s = seat(on, { '/w/a.csv': 'a,b\nx x,x\ny,x', '/w/open.csv': 'a,b\nx,x\n"x,x' })
  const ui = await open($, '/w/a.csv')
  await key(ui, '/')
  await type($, 'x')
  expect(await count(ui)).toBe('3 cells')
  await key(ui, 'n')
  await key(ui, 'n')
  expect(await count(ui)).toBe('"x" 2/3')
  await key(ui, 'r')
  // A cell jumped to is no line jumped to, nor the other way round.
  expect(await count(ui)).toBe('2 lines')
  // The kit refuses the scroll to a line, which is tried a few times.
  const next = async () => { const going = key(ui, 'n'); await later(20); await s.clock.advance(1000); await going }
  await next()
  expect([await count(ui), !!(await ui.find({ key: 'hit:1' }))]).toEqual(['"x" 1/2', true])
  await key(ui, 'r')
  expect(await count(ui)).toBe('"x" 2/3')
  await view($, '/w/open.csv')
  await type($, 'x')
  expect(await count(ui)).toBe('2 lines')
  await next()
  expect(await ui.find({ key: 'hit:1' })).toBeDefined()
  await ui.unmount()
})

test('find in an empty table file finds none', async ($, on) => {
  seat(on, { '/w/a.csv': '' })
  const ui = await open($, '/w/a.csv')
  await key(ui, '/')
  await type($, 'x')
  expect(await count(ui)).toBe('none')
  for (const k of ['find-next', 'find-prev']) await ui.press({ key: k })
  expect(await count(ui)).toBe('none')
  await ui.unmount()
})

// An element of a drawing got from the hooks themselves, by key; and a press on it.
const within = (node: Any, key: string): Any => !node || typeof node !== 'object' ? undefined
  : node.props?.key === key ? node : (node.children ?? []).map((c: Any) => within(c, key)).find(Boolean)
const press = (tree: Any, key: string) => within(tree, key).onPress({})

test('the cells are searched once for a text, whatever is pressed or drawn after', async () => {
  let mtimeMs = 1
  const { $, value } = desk(async () => grid(500, 11))
  $.fs.stat = async () => ({ kind: 'file', size: 3, mtimeMs, isLink: false })
  const { draw, scroll: move } = hooks()
  await openAt($, '/s/a.csv', {})
  const before = searched.times
  const searches = () => searched.times - before
  await $.state.set({ key: 'finder' }, { shape: 'finder-1', value: { isOpen: true, query: 'c7', at: -1 } })
  expect(textOf(await draw($))).toContain('501 cells')
  expect(searches()).toBe(1)
  for (let k = 0; k < 10; k++) await press(await draw($), 'key-find-next')
  await move($, 5, { bodyRows: 20, contentRows: 1023 })
  expect(textOf(await draw($))).toContain('"c7" 10/501')
  expect([searches(), value('tableAt').mark]).toEqual([1, { row: 8, col: 6, query: 'c7' }])
  // New contents are searched anew, once.
  mtimeMs = 2
  for (let k = 0; k < 3; k++) await draw($)
  expect(searches()).toBe(2)
})

test('a file that changes is searched again; the hit nearest the one before is current, and nothing moves', async ($, on) => {
  const s = seat(on, { '/w/a.csv': settled(300, { 20: 'needle', 150: 'needle', 280: 'needle' }) })
  const ui = await open($, '/w/a.csv')
  let time = 1
  const becomes = async (text: string) => { s.disk['/w/a.csv'] = text; s.times['/w/a.csv'] = ++time; await s.clock.advance(1500) }
  await key(ui, '/')
  await type($, 'needle')
  await key(ui, 'n')
  await key(ui, 'n')
  expect([await count(ui), await range(ui)]).toEqual(['"needle" 2/3', 'rows 140–160 of 300'])
  for (const [cities, says] of [
    [{ 20: 'needle', 30: 'needle', 150: 'needle', 280: 'needle' }, '3/4'],
    [{ 20: 'needle', 30: 'needle', 153: 'needle', 280: 'needle' }, '3/4'],
    [{ 20: 'needle', 148: 'needle', 280: 'needle' }, '2/3'],
    [{ 20: 'needle' }, '1/1'],
  ] as const) {
    await becomes(settled(300, cities))
    expect([await count(ui), await range(ui)]).toEqual([`"needle" ${says}`, 'rows 140–160 of 300'])
  }
  await becomes(settled(300, {}))
  expect([await count(ui), await range(ui), await inverse(ui)]).toEqual(['none', 'rows 140–160 of 300', []])
  // The next jump goes on from the nearest.
  await becomes(settled(300, { 10: 'needle', 152: 'needle', 290: 'needle' }))
  expect([await count(ui), await inverse(ui)]).toEqual(['"needle" 2/3', ['needle  ']])
  await key(ui, 'n')
  expect([await count(ui), await range(ui)]).toEqual(['"needle" 3/3', 'rows 280–300 of 300'])
  // Rows added at the end don't pull the table along.
  await becomes(settled(500, { 10: 'needle', 152: 'needle', 290: 'needle' }))
  expect(await range(ui)).toBe('rows 280–300 of 500')
  await ui.unmount()
})

test('a marked cell shows in a drawing with too many cells for Buttons', async ($, on) => {
  seat(on, { '/w/a.csv': grid(500, 100, (r, c) => (r === 200 && c === 50 ? 'q' : 'x')) })
  const ui = await open($, '/w/a.csv', { bodyColumns: 620, scroll: { offset: 0, bodyRows: 107 } })
  await key(ui, '/')
  await type($, 'q')
  await key(ui, 'n')
  expect((await inverse(ui)).map(t => t.trim())).toEqual(['q'])
  expect(weigh(await ui.drawn()).nodes).toBeLessThan(20_000)
  await ui.unmount()
})

// ---- line jumps ----

// The columns to the left of each line's first cell, in the header, its rule and the rows: blank, or
// the mark's own. Each number once.
const marginOf = (line: Any): number => {
  const first = line.children?.[0]
  return line.props?.paddingLeft ?? (first?.type === 'Box' && textOf(first) === '▶' ? first.props.width : 0)
}
const linesOfTable = (head: Any, doc: Any): Any[] => [...head.children.slice(-2), ...doc.children.filter((c: Any) => !isTall(c))]
const margins = async (ui: Any) => {
  const [head, doc] = [await ui.find({ key: 'table-head' }), await ui.find({ key: 'doc' })]
  return [...new Set(linesOfTable(head, doc).map(marginOf))]
}
const flagged = async (ui: Any) => [...await top(ui), ...await body(ui)].filter(l => l.includes('▶'))

test('a file opened at a line has that row in the middle, marked, and nothing shifts', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(300), '/w/c.md': 'x' })
  const ui = await open($, '/w/a.csv')
  const plain = (await body(ui))[0]!
  await view($, '/w/a.csv:151')
  // Line 151 is row 150, the 12th of 23.
  expect([await range(ui), await flagged(ui)]).toEqual(['rows 139–161 of 300', ['▶P150 │ City 150 │  1490']])
  expect((await body(ui))[11]).toBe('▶P150 │ City 150 │  1490')
  expect((await body(ui))[10]!.length).toBe(plain.length)
  // The mark has the margin the other lines leave blank.
  expect(await margins(ui)).toEqual([1])
  expect(s.reads.length).toBe(1)
  // A click on it copies the cell alone.
  await ui.press({ key: 'cell:149:0' })
  expect(s.copied).toEqual(['P150'])
  // The next scroll starts from there, and the mark stays with its row.
  await scroll($, 1)
  expect([await range(ui), (await body(ui))[10]]).toEqual(['rows 140–162 of 300', '▶P150 │ City 150 │  1490'])
  // Among the spare rows it looks the same.
  await scroll($, -13)
  expect([await range(ui), (await body(ui))[ROWS]]).toEqual(['rows 127–149 of 300', '▶P150 │ City 150 │  1490'])
  expect(await margins(ui)).toEqual([1])
  // Rows added later don't move it, at the end either.
  await view($, '/w/a.csv:301')
  expect([await range(ui), (await flagged(ui)).length]).toEqual(['rows 278–300 of 300', 1])
  s.disk['/w/a.csv'] = people(400)
  s.times['/w/a.csv'] = 2
  await s.clock.advance(1500)
  expect(await range(ui)).toBe('rows 278–300 of 400')
  // It goes when another page lands.
  await view($, '/w/c.md')
  await ui.press({ key: 'back' })
  expect([await range(ui), await flagged(ui)]).toEqual(['rows 1–23 of 400', []])
  expect(s.toasts).toEqual(['Copied: P150'])
  await ui.unmount()
})

test('a jump lands on the row that holds the line: inside a cell, the header, or past the end', async ($, on) => {
  const s = seat(on, { '/w/a.csv': 'long name,b\nfirst one,"one\ntwo\nthree"\nsecond one,x\n,blank', '/w/h.csv': 'a,b\n', '/w/e.csv': '' })
  const ui = await open($, '/w/a.csv')
  for (const [line, row] of [
    [1, '▶long name  │'], [2, '▶first one  │'], [3, '▶first one  │'], [4, '▶first one  │'], [5, '▶second one │'],
    [6, '▶           │'], [99, '▶           │'],
  ] as const) {
    await view($, `/w/a.csv:${line}`)
    expect([line, (await flagged(ui)).map(l => l.startsWith(row))]).toEqual([line, [true]])
    expect(await margins(ui)).toEqual([1])
  }
  // A file with no rows, or nothing at all, has nowhere else to go.
  await view($, '/w/h.csv:9')
  expect((await flagged(ui)).length).toBe(1)
  await view($, '/w/e.csv:9')
  expect((await body(ui)).join('')).toBe('This file is empty')
  expect(s.toasts).toEqual([])
  await ui.unmount()
})

test('a line past the part that was read shows the last row, and says so', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(300) })
  // The last row read may lack its end, so 299 are loaded: up to line 300.
  s.sizes['/w/a.csv'] = 3 * 1024 * 1024
  const ui = await open($, '/w/a.csv', { bodyColumns: 100 })
  await view($, '/w/a.csv:250')
  expect(s.toasts).toEqual([])
  await view($, '/w/a.csv:5000')
  expect(s.toasts).toEqual(['Line 5000 is past the part of this file that was read'])
  expect(await range(ui)).toContain(`–${grouped((await body(ui)).filter(l => l.trim()).length + Number(/^rows (\d+)/.exec((await range(ui))!)![1]) - 1)} of `)
  expect((await flagged(ui)).length).toBe(1)
  await ui.unmount()
})

test('a jump waits for a table that loads slowly, and does not follow to a later page', async ($, on) => {
  const s = seat(on, { '/w/b.csv': people(50), '/w/slow.csv': people(300), '/w/c.md': 'later' })
  const ui = await open($, '/w/b.csv')
  await ui.drawn()
  const slowly = async (meanwhile?: string) => {
    let go = () => {}
    s.gates['/w/slow.csv'] = new Promise(done => { go = done })
    s.times['/w/slow.csv'] = (s.times['/w/slow.csv'] ?? 1) + 1
    const jump = view($, '/w/slow.csv:9999')
    await later(20)
    const next = meanwhile ? view($, meanwhile) : undefined
    await later(20)
    go()
    await Promise.all([jump, next])
  }
  await slowly()
  expect([await range(ui), (await flagged(ui)).length]).toEqual(['rows 278–300 of 300', 1])
  // Another table, and the same file again.
  for (const path of ['/w/b.csv', '/w/slow.csv']) {
    await slowly(path)
    expect([path, (await range(ui))!.split('–')[0], await flagged(ui)]).toEqual([path, 'rows 1', []])
  }
  await ui.unmount()
})

test('a jump overtaken by another page says nothing about its line', async () => {
  for (const [k, next] of ['/t/b.md', undefined].entries()) {
    let go = () => {}
    const { $, asked } = desk(async path => {
      if (path.endsWith('.csv')) await new Promise<void>(done => { go = done })
      return people(50)
    })
    $.fs.stat = async () => ({ kind: 'file', size: 3 * 1024 * 1024, mtimeMs: 1, isLink: false })
    const jump = openAt($, `/t/${k}.csv`, { line: 9999 })
    await later(5)
    if (next) await openAt($, next, {})
    go()
    await jump
    expect(asked.filter(a => a.startsWith('toast'))).toEqual(next ? [] : ['toast Line 9999 is past the part of this file that was read'])
  }
})

test('a jump to a line keeps to the columns, and find takes the mark over', async ($, on) => {
  seat(on, { '/w/a.csv': grid(300, 11, (r, c) => `row${r}col${c}`) })
  const ui = await open($, '/w/a.csv')
  await key(ui, '>')
  await view($, '/w/a.csv:100')
  expect([(await colsOn(ui)).slice(0, 8), (await flagged(ui)).length]).toEqual(['‹ cols 2', 1])
  await key(ui, '/')
  await type($, 'row9col2')
  // Looking for something is not a jump yet: the line stays marked, as in other files.
  expect([await count(ui), (await flagged(ui)).length]).toEqual(['1 cell', 1])
  await key(ui, 'n')
  expect([await count(ui), (await flagged(ui)).length, (await inverse(ui)).map(t => t.trim())]).toEqual(['"row9col2" 1/1', 0, ['row9col2']])
  await ui.unmount()
})

test('raw view opens at a line as before', async ($, on) => {
  const s = seat(on, { '/w/a.csv': people(300) })
  const ui = await open($, '/w/a.csv')
  await ui.press({ key: 'raw' })
  // The kit refuses the scroll, which is tried a few times.
  const going = view($, '/w/a.csv:40')
  await later(20)
  await s.clock.advance(1000)
  await going
  expect(textOf((await ui.find({ key: 'r1' })).children[0])).toBe('▶ line 40')
  await ui.unmount()
})

test('in the terminal no jump scrolls the engine to a key', async () => {
  const { $, asked } = desk(async () => people(300))
  const { draw } = hooks()
  await openAt($, '/j/a.csv', { line: 200 })
  expect(textOf(await draw($))).toContain('▶P199')
  await later(5)
  expect(asked.filter(a => /^scroll/.test(a) && !a.endsWith(' start'))).toEqual([])
})

// ---- find and line jumps outside the terminal ----

test('outside the terminal a jump draws rows up to its own, then scrolls there', async () => {
  const { $, asked, value } = desk(async () => settled(450, { 350: 'needle' }))
  const { draw } = hooks()
  await openAt($, '/v/a.csv', { line: 300 })
  asked.length = 0
  await draw($, 0, 'vscode')
  await later(5)
  // Row 299 takes 400 rows; asked for once, however often it is drawn.
  expect([value('tableAt').shown, asked]).toEqual([400, ['scroll file-viewer row:298']])
  const drawn = await draw($, 0, 'vscode')
  await later(5)
  expect([!!within(drawn, 'row:298'), asked.length]).toEqual([true, 1])
  await $.state.set({ key: 'finder' }, { shape: 'finder-1', value: { isOpen: true, query: 'needle', at: -1 } })
  const found = await draw($, 0, 'vscode')
  await press(found, 'key-find-next')
  expect(asked.at(-1)).toBe('scroll file-viewer row:349')
  expect(inverseIn(await draw($, 0, 'vscode')).map(t => t.trim())).toEqual(['needle'])
})

test('outside the terminal a jump past what one drawing holds says so', async () => {
  const { $, asked } = desk(async () => grid(5000, 12))
  const { draw } = hooks()
  await openAt($, '/v/b.csv', { line: 4000 })
  asked.length = 0
  await draw($, 0, 'mobile')
  await later(5)
  expect(asked).toEqual(['toast Row 3,999 is past what this pane can draw; the terminal shows it'])
})

test('an id of a thousand rows stays whole beside the mark, and so do the cells elsewhere', async ($, on) => {
  seat(on, { '/w/a.csv': `id,what\n${Array.from({ length: 1200 }, (_, k) => `${k + 1},x\n`).join('')}` })
  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    const ui = await open($, '/w/a.csv', {}, surface)
    // Off the terminal the kit refuses the scroll to the row, behind the drawing's back.
    await view($, `/w/a.csv:${surface === 'terminal' ? 1001 : 151}`)
    const id = surface === 'terminal' ? 1000 : 150
    expect([surface, textOf(await ui.drawn()).includes(`▶${String(id).padStart(4)} │ x`)]).toEqual([surface, true])
    expect(await label(ui, `cell:${id - 1}:0`)).toBe(String(id).padStart(4))
    await ui.unmount()
  }
})

test('outside the terminal every line has the margin of the marked one', async () => {
  const { $ } = desk(async () => people(300))
  const { draw } = hooks()
  await openAt($, '/v/m.csv', { line: 20 })
  const doc = within(await draw($, 0, 'vscode'), 'doc')
  const table = doc.children.find((c: Any) => c.props?.mono)
  expect([doc.props.paddingLeft, doc.props.paddingX, [...new Set(table.children.filter(Boolean).map(marginOf))]]).toEqual([undefined, undefined, [1]])
  expect(table.children.map(textOf).filter((l: string) => l.startsWith('▶'))).toEqual(['▶P19  │ City 19  │   180'])
})

// ---- headings ----

test('a heading in a long file lands on its own row; one past the part read, or none, is not found', async ($, on) => {
  const rows = (n: number, at: number) => Array.from({ length: n }, (_, k) => (k + 1 === at ? '# Totals,' : `row ${k + 1},${k}`))
  const long = ['name,count', ...rows(12_000, 11_000)].join('\n')
  const big = ['name,count', ...Array.from({ length: 30_000 }, (_, k) => (k === 29_990 ? '# Late,' : k === 20_000 ? '# Within,' : `${'x'.repeat(95)},${k}`))].join('\n')
  expect(long.length).toBeGreaterThan(95_000)
  expect(big.length).toBeGreaterThan(2_097_152)
  const s = seat(on, { '/w/long.csv': long, '/w/crlf.csv': long.replaceAll('\n', '\r\n'), '/w/big.csv': big })
  const ui = await open($, '/w/long.csv')
  for (const path of ['/w/long.csv', '/w/crlf.csv']) {
    const { text } = await view($, `${path}#totals`)
    expect(text).toContain('at "totals"')
    expect([path, await range(ui), (await flagged(ui)).map(l => l.split(' │')[0]!.trim())]).toEqual([path, 'rows 10,989–11,011 of 12,000', ['▶# Totals,'.slice(0, 9)]])
  }
  await view($, '/w/big.csv#within')
  expect((await flagged(ui)).length).toBe(1)
  expect((await flagged(ui))[0]).toContain('▶# Within')
  for (const path of ['/w/big.csv#late', '/w/long.csv#nowhere']) {
    const { text } = await view($, path)
    expect(text).toBe(`No heading "${path.split('#')[1]}" in ${path.slice(3).split('#')[0]}`)
    expect([path, (await range(ui))!.split('–')[0], await flagged(ui)]).toEqual([path, 'rows 1', []])
  }
  // On the last line read, which may lack its end and is no row.
  s.disk['/w/cut.csv'] = 'a,b\n1,2\n# Cut,x'
  s.sizes['/w/cut.csv'] = 3 * 1024 * 1024
  expect((await view($, '/w/cut.csv#cutx')).text).toBe('No heading "cutx" in cut.csv')
  expect(s.toasts).toEqual([])
  // The plain text shown after is the end of the file: no line of it is marked in the wrong place.
  await view($, '/w/long.csv:300')
  await ui.press({ key: 'raw' })
  expect(await ui.find({ type: 'Text', text: /^▶ line/ })).toBeUndefined()
  // Opened raw, the end of the file is searched, which is what shows; so with a quote never closed.
  s.disk['/w/open.csv'] = `${long}\n"never`
  const marked = async (path: string) => {
    const going = view($, path)
    await later(50)
    await s.clock.advance(1000)
    await going
    return (await ui.find({ key: 'doc' })).children.filter((run: Any) => textOf(run.children?.[0]).startsWith('▶ line')).map((run: Any) => run.children[1].props.source.includes('# Totals'))
  }
  expect(await marked('/w/long.csv#totals')).toEqual([true])
  await ui.press({ key: 'raw' })
  expect(await marked('/w/open.csv#totals')).toEqual([true])
  await ui.unmount()
})

// ---- one table on two surfaces, and a mark for another text ----

test('a line jump reaches the terminal and another surface, whichever draws first', async () => {
  const { draw } = hooks()
  for (const first of ['vscode', 'terminal']) {
    const { $, asked, value } = desk(async () => people(300))
    const path = `/two/${first}.csv`
    await openAt($, path, { line: 151 })
    const scrolls = () => asked.filter(a => a.includes('row:'))
    for (const surface of [first, first === 'vscode' ? 'terminal' : 'vscode']) {
      const tree = await draw($, 0, surface)
      await later(5)
      // Neither loses it to what is pressed on the other.
      if (surface === 'vscode' && first === 'vscode') { await press(tree, 'key-cols-next'); await press(tree, 'more-rows') }
    }
    expect([first, value('tableAt').row, scrolls()]).toEqual([first, 138, ['scroll file-viewer row:149']])
    expect(textOf(await draw($))).toContain('rows 139–161 of 300')
    // Once each: after that the table stays where it is put.
    await draw($, 0, 'vscode')
    await later(5)
    expect(scrolls().length).toBe(1)
  }
})

test('a hit found outside the terminal is in the middle of its rows too; one found there ends a jump', async () => {
  const { $, asked, value } = desk(async () => settled(300, { 100: 'needle' }))
  const { draw } = hooks()
  await openAt($, '/two/c.csv', { line: 200 })
  await draw($)
  await later(5)
  await $.state.set({ key: 'finder' }, { shape: 'finder-1', value: { isOpen: true, query: 'needle', at: -1 } })
  await press(await draw($), 'key-find-next')
  const row = value('tableAt').row
  // 21 rows with the find bar open.
  expect(row).toBe(89)
  await draw($, 0, 'vscode')
  await later(5)
  expect(asked.filter(a => a.includes('row:'))).toEqual([])
  await $.state.set({ key: 'tableAt' }, { shape: 'tableAt-1', value: { ...value('tableAt'), row: 0, mark: null } })
  await press(await draw($, 0, 'vscode'), 'key-find-next')
  await draw($)
  await later(5)
  expect(value('tableAt').row).toBe(89)
})

test('a mark found for another text is no hit, whatever is drawn between the two', async () => {
  const { $, value } = desk(async () => people(50))
  const { draw } = hooks()
  await openAt($, '/q/a.csv', {})
  const look = (query: string) => $.state.set({ key: 'finder' }, { shape: 'finder-1', value: { isOpen: true, query, at: -1 } })
  await look('P1')
  await press(await draw($), 'key-find-next')
  expect(inverseIn(await draw($))).toEqual(['P1  '])
  // The text has changed, the mark not yet.
  await look('P')
  const between = await draw($)
  expect([inverseIn(between), textOf(between).includes('50 cells')]).toEqual([[], true])
  await press(between, 'key-find-next')
  expect(value('tableAt').mark).toMatchObject({ row: 0, col: 0 })
})
