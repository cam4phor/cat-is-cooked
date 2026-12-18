import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { pictureLooks, pictureParts, register, segments } from '../hooks/register'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const PROPS = { title: 't', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
const PANE = { plugin: 'file-viewer', component: 'Pane', requestId: 'file-viewer', props: PROPS } as const
const typed = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

// ---- made-up files ----

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const chunk = (type: string, data: number[], crc = [1, 2, 3, 4]) => [...u32(data.length), ...[...type].map(c => c.charCodeAt(0)), ...data, ...crc]
// A PNG's chunks, with no pixels in them.
const png = (width: number, height: number): number[] => [
  137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', [...u32(width), ...u32(height), 8, 2, 0, 0, 0]),
  ...chunk('IDAT', [0, 0, 0]), ...chunk('IEND', [], [0xae, 0x42, 0x60, 0x82]),
]
type Disk = Record<string, number[] | string>
const toBase64 = (bytes: number[]) => btoa(bytes.reduce((s, b) => s + String.fromCharCode(b), ''))
const bytesOf = (n: number[] | string) => (typeof n === 'string' ? [...n].map(c => c.charCodeAt(0)) : n)
const isCopy = (p: string) => p.startsWith('/scratch/')
const missing = (p: string) => new Error(`${p} failed: ENOENT`)

// A disk in memory, with a sips that makes an 80 by 40 PNG of any other picture.
const seat = (on: On, disk: Disk, env: Record<string, string> = {}) => {
  const times: Record<string, number> = {}
  const stats: string[] = []
  const reads: string[] = []
  const runs: string[][] = []
  const copied: string[] = []
  const toasts: string[] = []
  const filled: string[] = []
  // What a read or a run of a file waits for.
  const gates: Record<string, Promise<void> | undefined> = {}
  const at = (p: string) => { const n = disk[p]; if (n === undefined) throw missing(p); return n }
  disk['/usr/bin/sips'] = 'sips'
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.focus', () => ({}))
  on('ui.toast', (_, e) => { if (e.place !== 'bar') toasts.push(String(e.text)); return { value: undefined } })
  on('ui.copy', (_, e: Any) => { copied.push(e.text); return { value: { isCopied: true } } as Any })
  on('prompt.fill', (_, e) => { filled.push(String(e.text)); return { isFilled: true } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/w' }))
  on('session.info', () => ({ value: { transcriptPath: '', scratchpadDir: '/scratch' } }) as never)
  mock.env(on, { HOME: '/home/u', ...env })
  mock.store(on)
  on('fs.exists', (_, e) => ({ value: disk[e.path] !== undefined }))
  on('fs.rename', (_, e: Any) => { disk[e.to] = at(e.from); delete disk[e.from]; return { value: undefined } as Any })
  on('fs.remove', (_, e) => { at(e.path); delete disk[e.path]; return { value: undefined } as Any })
  on('fs.list', () => ({ value: [] }))
  on('fs.stat', async (_, e) => {
    stats.push(e.path)
    return { value: { kind: 'file', size: at(e.path).length, mtimeMs: times[e.path] ?? 1, isLink: false } }
  })
  on('fs.read', async (_, e) => {
    reads.push(e.path)
    await gates[e.path]
    const part = bytesOf(at(e.path)).slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? Infinity))
    return { value: e.as === 'bytes' ? { base64: toBase64(part) } : part.reduce((s, b) => s + String.fromCharCode(b), '') } as Any
  })
  on('process.run', async (_, e) => {
    const argv = [...e.argv]
    const done = (exitCode: number, stdout = '') => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (argv[0] === '/usr/bin/osascript') return done(1)
    runs.push(argv)
    if (argv[0] === '/bin/mkdir') return done(0)
    const isAsking = argv.includes('-g')
    const from = argv.at(isAsking ? -1 : -3)!
    await gates[from]
    if (disk[from] === 'no picture') return done(13)
    if (isAsking) return done(0, '  pixelWidth: 80\n  pixelHeight: 40\n')
    disk[argv.at(-1)!] = png(80, 40)
    return done(0)
  })
  const clock = mock.clock(on)
  return { disk, times, stats, reads, runs, copied, toasts, filled, gates, clock }
}
type Seat = ReturnType<typeof seat>

const view = ($: Any, args: string) => $.command.run({ command: 'view', args, ...typed })
const open = async ($: Any, path: string, props: Any = {}, surface = 'terminal') => {
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await view($, path)
  return $.ui.mount({ ...PANE, surface, props: { ...PROPS, ...props } })
}
// What a tree shows, a line for each leaf: an Image as its size in cells.
const shows = (node: Any): string[] => {
  if (typeof node === 'string') return [node]
  if (!node) return []
  if (Array.isArray(node)) return node.flatMap(shows)
  if (node.type === 'Image') return [`[${node.props.columns} × ${node.props.rows}]`]
  if (node.type === 'Markdown') return [node.props.text]
  if (node.type === 'Text') return [(node.children ?? []).flatMap(shows).join('')]
  const inside = (node.children ?? []).flatMap(shows)
  return inside.length ? inside : node.props?.label ? [node.props.label] : []
}
const doc = async (ui: Any): Promise<string[]> => shows(await ui.find({ key: 'doc' }))
const at = async (ui: Any, key: string): Promise<string[] | undefined> => { const n = await ui.find({ key }); return n && shows(n) }
const images = async (ui: Any): Promise<Any[]> => (await ui.findAll({ type: 'Image' })).map((n: Any) => n.props)
const captions = async (ui: Any): Promise<string[]> =>
  (await ui.findAll({ type: 'Button' })).filter((b: Any) => String(b.key).startsWith('open-picture:')).map((b: Any) => b.props.label)
const pathOn = async (ui: Any) => (await ui.find({ key: 'copy-path' }))?.props.label
const look = async (s: Seat) => { await s.clock.advance(1500); await s.clock.settle() }
// The kit refuses a scroll, so the mod waits and tries again: let the time it waits go by.
const meanwhile = async <T,>(s: Seat, work: Promise<T>): Promise<T> => {
  let isDone = false
  const done = work.finally(() => { isDone = true })
  while (!isDone) await s.clock.advance(80)
  return done
}
const hold = () => { let go = () => {}; const gate = new Promise<void>(done => { go = done }); return { gate, go } }
const LOADING = 'loading picture…'
const because = (reason: string) => `Couldn't show this picture: ${reason}`
const OVER_SSH = "Pictures don't show over ssh"
// The lines a document's pictures are on, by what `pictureParts` finds.
const found = (md: string) => [...pictureParts(segments(md), '/w', '/home/u').values()].flat().flatMap(p => (p.picture ? [p.start] : []))

// ---- what is drawn ----

test('a picture between two paragraphs is drawn in its place, its caption under it', async ($, on) => {
  const s = seat(on, { '/a1/n.md': 'Text before.\n\n![hero image](media/my%20hero.png)\n\nText after.', '/a1/media/my hero.png': png(1748, 496) })
  const ui = await open($, '/a1/n.md')
  // The drawing itself reads nothing of it.
  expect(await doc(ui)).toEqual(['Text before.', LOADING, 'hero image', 'Text after.'])
  expect(s.reads.filter(p => p !== '/a1/n.md')).toEqual([])
  await s.clock.settle()
  expect(await doc(ui)).toEqual(['Text before.', '[56 × 8]', 'hero image · 1748 × 496', 'Text after.'])
  const [picture] = await images(ui)
  expect(picture.source).toEqual({ file: '/a1/media/my hero.png', format: 'png', generation: expect.any(Number) })
  expect(picture.alt).toBe("hero image · pictures can't show here")
  expect(s.runs).toEqual([])
  // At the left, with the text.
  expect((await ui.find({ key: 'p1:0' })).props.alignItems).toBe('flex-start')
  await ui.unmount()
})

test('a picture without alt text has its file name under it, and one that needs it is converted', async ($, on) => {
  const s = seat(on, { '/a2/n.md': '# Head\n![](shot%201.jpg)\n\n<p align="center"><img src="b.png" alt="B &amp; C" width="400"></p>', '/a2/shot 1.jpg': 'x', '/a2/b.png': png(16, 16) })
  const ui = await open($, '/a2/n.md')
  await s.clock.settle()
  expect(await captions(ui)).toEqual(['shot 1.jpg · 80 × 40', 'B & C · 16 × 16'])
  expect((await images(ui)).map(i => [isCopy(i.source.file), i.columns, i.rows])).toEqual([[true, 10, 3], [false, 2, 1]])
  await ui.unmount()
})

test('a picture takes half the rows of the pane at most, three at least, and the width of the text', async ($, on) => {
  const s = seat(on, { '/a3/n.md': '![tall](tall.png)\n\n![wide](wide.png)', '/a3/tall.png': png(800, 4000), '/a3/wide.png': png(4000, 160) })
  const ui = await open($, '/a3/n.md')
  await s.clock.settle()
  const boxes = async () => (await images(ui)).map(i => [i.columns, i.rows])
  expect(await boxes()).toEqual([[6, 15], [56, 1]])
  await ui.redraw({ ...PROPS, scroll: { offset: 0, bodyRows: 4 } })
  expect((await boxes())[0]).toEqual([1, 3])
  await ui.redraw({ ...PROPS, bodyColumns: 104, scroll: { offset: 0, bodyRows: 41 } })
  expect(await boxes()).toEqual([[8, 20], [100, 2]])
  await ui.unmount()
})

test('a picture in a document is fitted to the cells the terminal has', async ($, on) => {
  let cell: Any
  on('state.get', { plugin: 'engine', key: 'cellPixels' }, () => ({ value: { value: cell, version: 1 } }) as Any)
  const s = seat(on, { '/a9/n.md': '![a](a.png)', '/a9/a.png': png(200, 100) })
  const ui = await open($, '/a9/n.md')
  await s.clock.settle()
  const box = async () => (await images(ui)).map(i => [i.columns, i.rows])
  expect(await box()).toEqual([[25, 6]])
  cell = { width: 20, height: 20 }
  await ui.redraw()
  expect(await box()).toEqual([[10, 5]])
  await ui.unmount()
})

test('a caption opens the picture as a page, and one that is gone says so', async ($, on) => {
  const s = seat(on, { '/a4/n.md': 'Text.\n\n![one](a.png)\n\n![two](b.png)', '/a4/a.png': png(30, 20), '/a4/b.png': png(30, 20) })
  const ui = await open($, '/a4/n.md')
  await s.clock.settle()
  await meanwhile(s, ui.press({ key: 'open-picture:p2:0' }))
  await s.clock.settle()
  expect([await pathOn(ui), !!(await ui.find({ key: 'picture-box' }))]).toEqual(['/a4/b.png', true])
  await ui.press({ key: 'back' })
  expect([await pathOn(ui), await captions(ui)]).toEqual(['/a4/n.md', ['one · 30 × 20', 'two · 30 × 20']])
  delete s.disk['/a4/a.png']
  await ui.press({ key: 'open-picture:p1:0' })
  expect([await pathOn(ui), s.toasts]).toEqual(['/a4/n.md', ['File not found: /a4/a.png']])
  await ui.unmount()
})

test('a missing picture and one that is no picture say so under their captions', async ($, on) => {
  const s = seat(on, { '/a5/n.md': 'Text.\n\n![gone](gone.png)\n\n![bad](bad.jpg)\n\nMore.', '/a5/bad.jpg': 'no picture' })
  const ui = await open($, '/a5/n.md')
  await s.clock.settle()
  expect(await doc(ui)).toEqual(['Text.', 'gone', because('file not found'), 'bad', because("the file can't be read as a picture"), 'More.'])
  await ui.unmount()
})

test('the first twenty are prepared; a later one shows its caption alone, and opens', async ($, on) => {
  const disk: Disk = { '/a6/n.md': Array.from({ length: 22 }, (_, k) => `![shot ${k + 1}](${k + 1}.png)`).join('\n\n') }
  for (let k = 1; k <= 22; k++) disk[`/a6/${k}.png`] = png(30, 20)
  const s = seat(on, disk)
  const ui = await open($, '/a6/n.md')
  await s.clock.settle()
  expect((await images(ui)).length).toBe(20)
  expect((await captions(ui)).slice(19)).toEqual(['shot 20 · 30 × 20', 'shot 21', 'shot 22'])
  expect(await at(ui, 'b20')).toEqual(['shot 21'])
  expect([...s.stats, ...s.reads].filter(p => /\/2[12]\.png/.test(p))).toEqual([])
  await meanwhile(s, ui.press({ key: 'open-picture:p20:0' }))
  expect(await pathOn(ui)).toBe('/a6/21.png')
  await ui.unmount()
})

test('the one at the top is prepared first', async ($, on) => {
  const s = seat(on, { '/a7/n.md': '![a](a.png)\n\n![b](b.png)\n\n![c](c.png)', '/a7/a.png': png(1, 1), '/a7/b.png': png(1, 1), '/a7/c.png': png(1, 1) })
  const ui = await open($, '/a7/n.md')
  await s.clock.settle()
  expect([...new Set(s.reads.filter(p => p.endsWith('.png')))]).toEqual(['/a7/a.png', '/a7/b.png', '/a7/c.png'])
  await ui.unmount()
})

test('the same picture twice is prepared once and drawn twice', async ($, on) => {
  const s = seat(on, { '/a8/n.md': '![one](a.jpg)\n![two](./a.jpg)\n\nText.\n\n![three](../a8/a.jpg)', '/a8/a.jpg': 'x' })
  const ui = await open($, '/a8/n.md')
  await s.clock.settle()
  expect(await captions(ui)).toEqual(['one · 80 × 40', 'two · 80 × 40', 'three · 80 × 40'])
  expect(new Set((await images(ui)).map(i => i.source.file)).size).toBe(1)
  expect(s.runs.filter(r => r.includes('-s')).length).toBe(1)
  await ui.unmount()
})

// ---- which lines count ----

test('a line counts where it is a paragraph of its own, or in a row of such lines', () => {
  const P = '![a](a.png)'
  for (const [md, lines] of [
    [P, [0]], [`text\n\n${P}`, [2]], [`# h\n${P}\n## i`, [1]], [`Title\n=====\n${P}`, [2]], [`---\nk: v\n---\n${P}`, [3]],
    [`${P}\n${P}\n${P}`, [0, 1, 2]], [`${P}\n\n    code`, [0]],
    [`[${P}](https://a.b)\n<img src="b.svg">`, [0, 1]], [`- item\n\n${P}`, [2]], [`${P}\n\n  text`, [0]],
    [`<!-- note -->\n\n${P}`, [2]], [`<!--\nnote\n-->\n\n${P}`, [4]], [`\`\`\`html\n<!--\n\`\`\`\n\n${P}`, [4]], [`text <!--\n\n${P}`, [2]],
    // In a row with one from the web, the local one counts.
    [`![w](https://a.b/c.png)\n${P}`, [1]],
  ] as const) expect([md, found(md)]).toEqual([md, [...lines]])
})

test('fences, tables, quotes, callouts, lists, front matter, indented code and sentences are left alone', () => {
  const P = '![a](a.png)'
  for (const md of [
    `\`\`\`\n${P}\n\n${P}\n\`\`\``, `~~~md\n${P}\n~~~`, `| a |\n|---|\n| ${P} |`, `| a |\n|---|\n${P}`, `> ${P}`, `> quote\n${P}`, `> [!NOTE]\n> ${P}`,
    `- ${P}`, `- item\n${P}`, `- item\n\n  ${P}`, `1. item\n\n   ${P}\n\n   text`, `---\nk: v\n${P}\n---\ntext`,
    ` ${P}`, `text\n\n   ${P}\n\n   text`, `- item\n\n  \`\`\`\n  x\n  \`\`\`\n\n  ${P}`, `- item\n\n  | a |\n  |---|\n  | b |\n\n  ${P}`, `- item\n\n  # head\n\n  ${P}`,
    `<!-- ${P} -->`, `<!--\n${P}\n-->`, `<!--\n\n${P}\n\n-->`, `<!-- old\n\n# head\n\n${P}\n\n${P}\n\n-->`, `<!--\n\n${P}`,
    `    ${P}`, `\t${P}`, `text\n\n    ${P}`, `text\n${P}`, `${P}\ntext`, `see ${P} here`, `${P}\n===`, `${P}\n- item`, `\`\`\`\nx\n\`\`\`\n${P}`,
    `***\n${P}`, '![a](https://a.b/a.png)', '![a](//a.b/a.png)', '![a](data:image/png;base64,AAAA)', '![a](notes.md)', '[a](a.png)',
  ]) expect([md, found(md)]).toEqual([md, []])
})

test('a picture from the web is drawn as today, with nothing read, run or looked up', async ($, on) => {
  const md = 'Text.\n\n![web](https://a.b/c.png)\n\n![inline](//a.b/c.png)'
  const s = seat(on, { '/b1/n.md': md })
  const ui = await open($, '/b1/n.md')
  await look(s)
  expect(await doc(ui)).toEqual(['Text.', 'web', 'inline'])
  expect([await captions(ui), s.runs, new Set([...s.stats, ...s.reads])]).toEqual([[], [], new Set(['/b1/n.md'])])
  await ui.unmount()
})

test('a hundred badges cost nothing: from the web, or past the twentieth', async ($, on) => {
  const row = (target: (k: number) => string) => Array.from({ length: 100 }, (_, k) => `[![b${k}](${target(k)})](https://a.b/${k})`).join('\n')
  const s = seat(on, { '/b2/web.md': row(k => `https://a.b/${k}.svg`), '/b2/local.md': row(k => `b/${k}.svg`) })
  const ui = await open($, '/b2/web.md')
  await look(s)
  expect([s.runs, s.stats.filter(p => p.endsWith('.svg'))]).toEqual([[], []])
  await view($, '/b2/local.md')
  await ui.drawn()
  await s.clock.settle()
  expect((await captions(ui)).length).toBe(100)
  expect(new Set(s.stats.filter(p => p.endsWith('.svg'))).size).toBe(20)
  s.stats.length = 0
  await look(s)
  expect(s.stats.filter(p => p.endsWith('.svg')).length).toBeLessThanOrEqual(20)
  await ui.unmount()
})

test('a link to a picture file opens it, as links to other files do', async ($, on) => {
  const s = seat(on, { '/f5/n.md': 'See [the shot](a.png), [gone](b.jpg), [a zip](c.zip), ![in a sentence](d.png) and [![small](d.png)](e.png).', '/f5/a.png': png(30, 20), '/f5/c.zip': 'PK', '/f5/d.png': png(30, 20), '/f5/e.png': png(30, 20) })
  const ui = await open($, '/f5/n.md')
  const links = (await ui.findAll({ type: 'Button' })).filter((b: Any) => String(b.key).startsWith('link:'))
  expect(links.map((b: Any) => b.props.label)).toEqual(['↗ the shot', '✗ gone (missing)'])
  await meanwhile(s, ui.press({ key: links[0].key }))
  expect(await pathOn(ui)).toBe('/f5/a.png')
  await ui.unmount()
})

test("Claude's replies keep their picture lines as text", async ($, on) => {
  on('session.messages', () => ({ value: [{ role: 'user', text: 'hi', uuid: '1' }, { role: 'assistant', text: 'Look:\n\n![a](/b3/a.png)', uuid: '2' }] }) as never)
  const s = seat(on, { '/b3/a.png': png(30, 20) })
  const ui = await open($, '--reply')
  await look(s)
  expect([await doc(ui), await captions(ui), s.stats.filter(p => p.endsWith('.png'))]).toEqual([['Look:', 'a'], [], []])
  await ui.unmount()
})

test('outside the terminal a picture line is the text it was', async ($, on) => {
  const s = seat(on, { '/b4/n.md': 'Text.\n\n![one](a.png)\n![two](b.png)\n\nAfter.', '/b4/a.png': png(30, 20), '/b4/b.png': png(30, 20) })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await view($, '/b4/n.md')
  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    const ui: Any = await $.ui.mount({ ...PANE, surface } as Any)
    await look(s)
    expect([surface, await doc(ui)]).toEqual([surface, ['Text.', surface === 'desktop' ? 'one\ntwo' : '![one](a.png)\n![two](b.png)', 'After.']])
    expect([await images(ui), await captions(ui), await ui.find({ key: 'p1:0' })]).toEqual([[], [], undefined])
    await ui.unmount()
  }
  expect(s.stats.filter(p => p.endsWith('.png'))).toEqual([])
})

test('raw shows a picture line as it is written, and formatted the picture again', async ($, on) => {
  const s = seat(on, { '/b5/n.md': '![one](a.png)\n![two](a.png)', '/b5/a.png': png(30, 20) })
  const ui = await open($, '/b5/n.md')
  await s.clock.settle()
  expect((await images(ui)).length).toBe(2)
  await ui.press({ key: 'raw' })
  expect([await images(ui), (await ui.find({ type: 'Code' })).props.source]).toEqual([[], '![one](a.png)\n![two](a.png)'])
  await ui.press({ key: 'raw' })
  expect((await images(ui)).length).toBe(2)
  await ui.unmount()
})

// ---- the text around it ----

test('a line jump and a find hit mark the right lines below a picture and in a row of them', async ($, on) => {
  const md = '# One\n\n![a](a.png)\n![needle b](b.png)\n\nText with a needle.\n\n## Two\n\nLast.'
  const s = seat(on, { '/c1/n.md': md, '/c1/a.png': png(30, 20), '/c1/b.png': png(30, 20) })
  const ui = await open($, '/c1/n.md')
  await s.clock.settle()
  await meanwhile(s, view($, '/c1/n.md:6'))
  expect((await at(ui, 'b2'))![0]).toBe('▶ line 6')
  await meanwhile(s, view($, '/c1/n.md:4'))
  // With the picture it is the line of, not at the top of the row.
  expect([await at(ui, 'p1:0'), await at(ui, 'p1:1')]).toEqual([['[3 × 1]', 'a · 30 × 20'], ['▶ line 4', '[3 × 1]', 'needle b · 30 × 20']])
  expect((await at(ui, 'b1'))!.filter(l => l.startsWith('▶'))).toEqual(['▶ line 4'])
  await ui.press({ key: 'find' })
  await $.ui.input({ plugin: 'file-viewer', key: 'find-input', text: 'needle', kind: 'change' })
  await meanwhile(s, ui.press({ key: 'find-next' }))
  expect((await at(ui, 'p1:1'))!.slice(1, 3)).toEqual(['▶ line 4  ', '![' ])
  await meanwhile(s, ui.press({ key: 'find-next' }))
  expect((await at(ui, 'b2'))!.slice(0, 2)).toEqual(['▶ line 6  ', '…xt with a '])
  await ui.unmount()
})

test('outline, section copy, ask and click to copy work around a picture', async ($, on) => {
  const md = '# One\n\nText *before*.\n\n![a](a.png)\n\nText after.\n\n# Two\n\nEnd.'
  const s = seat(on, { '/c2/n.md': md, '/c2/a.png': png(30, 20) })
  const ui = await open($, '/c2/n.md')
  await s.clock.settle()
  await ui.press({ key: 'sec-copy:0' })
  await ui.press({ key: 'blk:1:0' })
  await ui.press({ key: 'blk:3:0' })
  expect(s.copied).toEqual(['# One\n\nText *before*.\n\n![a](a.png)\n\nText after.', 'Text before.', 'Text after.'])
  await ui.press({ key: 'sec-ask:4' })
  expect(s.filled).toEqual(['/c2/n.md:9-11 (section "Two") '])
  await ui.press({ key: 'outline' })
  expect((await ui.find({ key: 'ol:4' })).props.label).toBe('Two')
  await ui.unmount()
})

test('text that shares a block with a picture stays text, one part each', async ($, on) => {
  const s = seat(on, { '/c3/n.md': 'See [b](b.md).\n===\n[![a](a.svg)](https://a.b)\n\n  Indented *text*.', '/c3/a.svg': 'x', '/c3/b.md': 'b' })
  const ui = await open($, '/c3/n.md')
  await s.clock.settle()
  expect([await at(ui, 'p0:0'), await at(ui, 'p0:1'), await at(ui, 'p0:2')]).toEqual([['See [b](b.md).\n==='], ['[10 × 3]', 'a · 80 × 40'], ['Indented text.']])
  // Its links, and none to the picture.
  expect(await at(ui, 'links:0')).toEqual(['↗ b'])
  await ui.press({ key: 'blk:p0:2:0' })
  expect(s.copied).toEqual(['Indented text.'])
  await ui.unmount()
})

test('the green bar marks a picture line that is new, and leaves room for itself', async ($, on) => {
  const s = seat(on, { '/c4/n.md': 'Text.\n\nEnd.', '/c4/a.png': png(4000, 400) })
  const ui = await open($, '/c4/n.md')
  s.disk['/c4/n.md'] = 'Text.\n\n![a](a.png)\n\nEnd.'
  s.times['/c4/n.md'] = 2
  await look(s)
  expect((await images(ui))[0].columns).toBe(54)
  expect(shows(await ui.find({ key: 'changes' }))[0]).toBe('▌ 1 changed since you looked')
  await ui.unmount()
})

// ---- files that change ----

test('a picture that changes, comes or goes while its document does not is drawn again', async ($, on) => {
  const s = seat(on, { '/d1/n.md': '![a](a.png)\n\n![b](b.png)', '/d1/a.png': png(30, 20) })
  const ui = await open($, '/d1/n.md')
  await s.clock.settle()
  expect(await doc(ui)).toEqual(['[3 × 1]', 'a · 30 × 20', 'b', because('file not found')])
  s.disk['/d1/a.png'] = png(60, 40)
  s.times['/d1/a.png'] = 2
  s.disk['/d1/b.png'] = png(90, 20)
  await look(s)
  expect(await captions(ui)).toEqual(['a · 60 × 40', 'b · 90 × 20'])
  delete s.disk['/d1/a.png']
  await look(s)
  expect(await captions(ui)).toEqual(['a', 'b · 90 × 20'])
  expect(await at(ui, 'b0')).toEqual(['a', because('file not found')])
  await ui.unmount()
})

test('a drawing looks at a picture once, however often it is in the document', async ($, on) => {
  const s = seat(on, { '/d6/n.md': '![one](a.png)\n\n![two](a.png)', '/d6/a.png': png(30, 20) })
  const ui = await open($, '/d6/n.md')
  await s.clock.settle()
  s.stats.length = 0
  await ui.redraw()
  expect((await images(ui)).length).toBe(2)
  expect(s.stats.filter(p => p === '/d6/a.png').length).toBe(1)
  await ui.unmount()
})

test("a picture's own page notices by itself that its file went, and came back", async ($, on) => {
  const s = seat(on, { '/d5/a.png': png(30, 20) })
  const ui = await open($, '/d5/a.png')
  await s.clock.settle()
  const file = s.disk['/d5/a.png']!
  delete s.disk['/d5/a.png']
  await look(s)
  expect(await doc(ui)).toEqual([because('file not found')])
  s.disk['/d5/a.png'] = file
  await look(s)
  expect((await images(ui)).length).toBe(1)
  await ui.unmount()
})

test('a look asks for each picture on screen once, and for none the document has dropped', async ($, on) => {
  const s = seat(on, { '/d2/n.md': '![a](a.png)\n\n![b](b.png)\n\n![c](gone.png)', '/d2/a.png': png(30, 20), '/d2/b.png': png(30, 20) })
  const ui = await open($, '/d2/n.md')
  await s.clock.settle()
  const looked = async () => { s.stats.length = 0; await look(s); return s.stats.filter(p => p.endsWith('.png')).sort() }
  expect(await looked()).toEqual(['/d2/a.png', '/d2/b.png', '/d2/gone.png'])
  s.disk['/d2/n.md'] = 'Only text.'
  s.times['/d2/n.md'] = 2
  await look(s)
  expect(await doc(ui)).toEqual(['Only text.'])
  expect(await looked()).toEqual([])
  await ui.unmount()
})

test('a document that changes while its pictures are prepared ends with those it has then', async ($, on) => {
  const s = seat(on, { '/d3/n.md': '![a](a.jpg)\n\n![b](b.jpg)', '/d3/a.jpg': 'x', '/d3/b.jpg': 'x', '/d3/c.jpg': 'x' })
  const { gate, go } = hold()
  s.gates['/d3/a.jpg'] = gate
  const ui = await open($, '/d3/n.md')
  await s.clock.settle()
  s.disk['/d3/n.md'] = 'New.\n\n![c](c.jpg)\n\n![a](a.jpg)'
  s.times['/d3/n.md'] = 2
  await look(s)
  expect(await doc(ui)).toEqual(['New.', LOADING, 'c', LOADING, 'a'])
  go()
  await s.clock.settle()
  expect(await captions(ui)).toEqual(['c · 80 × 40', 'a · 80 × 40'])
  await ui.unmount()
})

// ---- where no picture can be drawn ----

for (const [env, says] of [
  [{ SSH_TTY: 'x' }, OVER_SSH], [{ TERM_PROGRAM: 'Apple_Terminal' }, "Pictures can't show here"],
] as [Record<string, string>, string][]) test(`a caption and one line where pictures can't be drawn: ${Object.keys(env)}`, async ($, on) => {
  const s = seat(on, { '/e1/n.md': 'Text.\n\n![a](a.jpg)', '/e1/a.jpg': 'x' }, env)
  const ui = await open($, '/e1/n.md')
  await look(s)
  expect([await doc(ui), s.runs, s.stats.filter(p => p.endsWith('.jpg'))]).toEqual([['Text.', 'a', says], [], []])
  await ui.unmount()
})

test('kitty started from there does draw them', async ($, on) => {
  const s = seat(on, { '/e2/n.md': '![a](a.png)', '/e2/a.png': png(30, 20) }, { TERM_PROGRAM: 'Apple_Terminal', TERM: 'xterm-kitty' })
  const ui = await open($, '/e2/n.md')
  await s.clock.settle()
  expect((await images(ui)).length).toBe(1)
  await ui.unmount()
})

// ---- the limits of a drawing ----

test('thousands of picture lines, and alt text without end, stay inside one drawing', async ($, on) => {
  const count = (node: Any): { nodes: number; chars: number } => {
    if (typeof node === 'string') return { nodes: 1, chars: node.length }
    if (!node) return { nodes: 0, chars: 0 }
    const own = { nodes: 1, chars: [node.key, node.props?.label, node.props?.alt, node.props?.text].reduce((a, t) => a + (typeof t === 'string' ? t.length : 0), 0) }
    return (node.children ?? []).map(count).reduce((a: Any, b: Any) => ({ nodes: a.nodes + b.nodes, chars: a.chars + b.chars }), own)
  }
  const s = seat(on, {
    '/f1/row.md': Array.from({ length: 8000 }, () => '![](a.png)').join('\n'), '/f1/apart.md': Array.from({ length: 2000 }, () => '![](a.png)').join('\n\n'),
    '/f1/alt.md': `![${'long alt '.repeat(9000)}](a.png)`, '/f1/a.png': png(30, 20),
  })
  const ui = await open($, '/f1/row.md')
  for (const name of ['row', 'apart', 'alt']) {
    await view($, `/f1/${name}.md`)
    await ui.drawn()
    await s.clock.settle()
    const { nodes, chars } = count(await ui.find({ key: 'doc' }))
    expect([name, (await images(ui)).length > 0, nodes < 45_000, chars < 99_000]).toEqual([name, true, true, true])
  }
  expect((await captions(ui))[0]!.length).toBeLessThanOrEqual(3 * 56 + 1)
  await ui.unmount()
})

test('a hostile line is worked out in little time, and text without pictures in less', () => {
  for (const md of ['![a]('.repeat(19_000), `![a](${'%ff'.repeat(16_000)}.png)`, '<p>'.repeat(30_000), Array.from({ length: 9000 }, () => '![a](b').join('\n'), 'word '.repeat(19_000)]) {
    const segs = segments(md)
    const from = Date.now()
    pictureParts(segs, '/w', '/home/u')
    expect(Date.now() - from).toBeLessThan(200)
  }
})

// ---- where the window is ----

// The viewer's hooks, called as the engine does, with its scrolls heard: the kit refuses them.
const desk = (disk: Disk) => {
  const state = new Map<string, { value: unknown; version: number }>()
  const asked: string[] = []
  const gates: Record<string, Promise<void> | undefined> = {}
  // What a picture's stat does first: it can wait, and fail.
  const onStat: { first?: (p: string) => Promise<void> } = {}
  // What a scroll's answer waits for, and what runs before a change of the overlays is through.
  const onScroll: { first?: () => Promise<unknown> } = {}
  const onOverlays: { first?: () => Promise<unknown> } = {}
  let tick = async () => {}
  const $ = {
    state: {
      get: async (ref: Any) => state.get(ref.key) ?? { value: undefined, version: 0 },
      set: async (ref: Any, value: unknown) => { const version = (state.get(ref.key)?.version ?? 0) + 1; state.set(ref.key, { value, version }); if (ref.key === 'overlays') await onOverlays.first?.(); return { isSet: true, version } },
    },
    clock: { sleep: (ms: number) => (ms <= 80 ? later(ms / 20).then(() => gates.sleep) : new Promise(() => {})), after: () => {}, every: (_: number, fn: () => Promise<void>) => { tick = fn } },
    env: { get: async () => undefined },
    store: { get: async () => undefined, set: async () => {} },
    command: { register: async () => ({}) },
    tool: { register: async () => ({}) },
    session: { info: async () => ({ scratchpadDir: '/scratch' }), cwd: async () => '/w' },
    process: { run: async () => { throw new Error('no process here') } },
    ui: {
      resolve: () => Object.fromEntries(['Box', 'Text', 'Markdown', 'Button', 'Input', 'Code', 'Image'].map(n => [n, n])),
      open: async () => ({ isPlaced: true }),
      scroll: async (e: Any) => { asked.push(`${e.to.key ?? e.to} ${e.block}`); await onScroll.first?.(); return {} },
      toast: () => {},
    },
    fs: {
      stat: async (p: string) => { if (p.endsWith('.png')) await onStat.first?.(p); if (!(p in disk)) throw missing(p); return { kind: 'file', size: disk[p]!.length, mtimeMs: 1, isLink: false } },
      read: async (p: string, init?: Any) => {
        await gates[p]
        return init?.as === 'bytes' ? { base64: toBase64(bytesOf(disk[p]!).slice(init.offset, init.offset + init.length)) } : disk[p]
      },
      exists: async (p: string) => p in disk,
    },
  } as Any
  const got = new Map<string, Any>()
  register(((name: string, ...rest: Any[]) => { got.set(`${name} ${rest.length > 1 ? rest[0].component ?? '' : ''}`.trim(), rest.at(-1)) }) as Any, {} as Any)
  const draw = (props: Any = {}): Promise<Any> => got.get('ui.render Pane')($, { surface: 'terminal', component: 'Pane', requestId: 'file-viewer', props: { ...PROPS, ...props } })
  return {
    asked, gates, onStat, onScroll, onOverlays, draw,
    close: (answer: Any = { value: undefined }) => got.get('ui.close')($, { id: 'file-viewer', origin: { kind: 'person' } }, async () => answer),
    start: async () => { await got.get('session.start')($, { cwd: '/w', isInteractive: false }, async () => ({})); await later(10) },
    run: (args: string) => got.get('command.run')($, { command: 'view', args, ...typed }),
    move: (by: number) => got.get('ui.scroll')($, { component: 'Pane', requestId: 'file-viewer', by, offset: 5, bodyRows: 20, contentRows: 80, origin: { kind: 'person' } }, async () => ({})),
    focus: (kind: 'person' | 'plugin') => got.get('ui.focus')($, { component: 'Pane', requestId: 'file-viewer', element: 'find', origin: { kind, name: 'x' } }, async () => ({})),
    type: (query: string) => { state.set('finder', { value: { shape: 'finder-1', value: { isOpen: true, query, at: -1 } }, version: 99 }) },
    overlay: (change: Any) => { const was = state.get('overlays')?.value as Any; state.set('overlays', { value: { ...was, value: { ...was.value, ...change } }, version: 99 }) },
    // The look itself, and one given the time it needs.
    tick: () => tick(),
    look: async () => { await tick(); await later(20) },
    press: async (key: string) => { await pressIn(await draw(), key); await later(20) },
  }
}
const later = (ms: number) => new Promise(r => (globalThis as Any).setTimeout(() => r(undefined), ms))
const pressIn = (tree: Any, key: string): Any => {
  const find = (n: Any): Any => {
    if (!n || typeof n !== 'object') return undefined
    if (Array.isArray(n)) { for (const c of n) { const hit = find(c); if (hit) return hit } return undefined }
    return (n.key ?? n.props?.key) === key ? n : find(n.children ?? n.props?.children)
  }
  const button = find(tree)
  if (!button) throw new Error(`no ${key}`)
  return button.onPress({ surface: 'terminal' })
}

test('a line jump goes to its block by key, and on to its picture in a row of them', async () => {
  const d = desk({ '/g1/n.md': 'Text.\n\n![a](a.png)\n![b](b.png)\n\nBelow.' })
  await d.start()
  for (const [line, keys] of [[1, ['b0 center']], [3, ['b1 center']], [4, ['b1 center', 'p1:1 center']], [6, ['b2 center']]] as const) {
    d.asked.length = 0
    await d.run(`/g1/n.md:${line}`)
    expect([line, d.asked]).toEqual([line, [...keys]])
  }
})

test("a document's pictures are worked out once for each text, not for each drawing", async () => {
  const disk: Disk = { '/g10/n.md': 'Text.\n\n![a](a.png)' }
  const d = desk(disk)
  await d.start()
  const was = pictureLooks.times
  await d.run('/g10/n.md:3')
  await d.draw()
  await d.draw()
  expect(pictureLooks.times - was).toBe(1)
  disk['/g10/n.md'] += '\n\nMore.'
  await d.draw()
  await d.draw()
  expect(pictureLooks.times - was).toBe(2)
})

test('a find hit goes to its block, and on to its picture', async () => {
  const d = desk({ '/g5/n.md': 'Text.\n\n![a](a.png)\n![needle](b.png)\n\nBelow.' })
  await d.start()
  await d.run('/g5/n.md')
  await d.draw()
  d.type('needle')
  d.asked.length = 0
  await d.press('find-next')
  expect(d.asked).toEqual(['b1 center', 'p1:1 center'])
})

// A document with two large pictures above its last line, their reads held.
const twoAbove = (dir: string) => {
  const disk: Disk = { [`${dir}/n.md`]: '![a](a.png)\n\n![b](b.png)\n\nText.\n\nFar below.', [`${dir}/a.png`]: png(400, 400), [`${dir}/b.png`]: png(400, 400) }
  const d = desk(disk)
  const a = hold(), b = hold()
  d.gates[`${dir}/a.png`] = a.gate
  d.gates[`${dir}/b.png`] = b.gate
  // One lands, and is drawn; `late`: only after the worker has given up looking for that drawing.
  const land = async (go: () => void, late = false) => { d.asked.length = 0; go(); await later(late ? 150 : 10); await d.draw(); await later(60) }
  return { ...d, disk, landA: (late?: boolean) => land(a.go, late), landB: (late?: boolean) => land(b.go, late) }
}

test('a picture that lands above the line jumped to brings the window there again, and the last one ends it', async () => {
  const d = twoAbove('/g2')
  await d.start()
  await d.run('/g2/n.md:7')
  await d.draw()
  await d.look()
  expect([d.asked.length > 0, new Set(d.asked)]).toEqual([true, new Set(['b3 center'])])
  // Nothing has landed since: the window is left alone.
  d.asked.length = 0
  await d.look()
  expect(d.asked).toEqual([])
  await d.landA()
  expect(d.asked).toEqual(['b3 center'])
  await d.landB()
  expect(d.asked).toEqual(['b3 center'])
  // All there. What changes their height from here on moves nobody: a smaller pane, or another picture.
  d.asked.length = 0
  await d.draw({ scroll: { offset: 0, bodyRows: 12 } })
  await d.look()
  d.disk['/g2/a.png'] = [...png(100, 100), ...png(100, 100)]
  await d.look()
  await d.draw()
  await d.look()
  expect(JSON.stringify(await d.draw())).toContain('a · 100 × 100')
  expect(d.asked).toEqual([])
})

test('a jump made with every picture there is made once', async () => {
  const d = twoAbove('/g6')
  await d.start()
  await d.run('/g6/n.md')
  await d.draw()
  await d.landA()
  await d.landB()
  d.asked.length = 0
  await d.run('/g6/n.md:7')
  await d.draw()
  await d.look()
  await d.draw({ scroll: { offset: 0, bodyRows: 12 } })
  await d.look()
  expect(d.asked).toEqual(['b3 center'])
})

test('a picture that fails above the line ends the wait for it too', async () => {
  const d = desk({ '/g7/n.md': '![gone](gone.png)\n\n![bad](bad.png)\n\nText.', '/g7/bad.png': 'no picture' })
  await d.start()
  await d.run('/g7/n.md:5')
  await d.draw()
  await later(30)
  await d.draw()
  await d.look()
  d.asked.length = 0
  await d.draw({ bodyColumns: 20 })
  await d.look()
  expect(d.asked).toEqual([])
})

test('the look every second and a half brings the window back when the drawing came late', async () => {
  const d = twoAbove('/g8')
  await d.start()
  await d.run('/g8/n.md:7')
  await d.draw()
  await d.look()
  await d.landA(true)
  expect(d.asked).toEqual([])
  await d.look()
  expect(d.asked).toEqual(['b3 center'])
})

for (const how of ['scroll', 'focus'] as const) test(`once the person moves (${how}), a picture that lands moves nothing`, async () => {
  const d = twoAbove(`/g9${how}`)
  const move = () => (how === 'scroll' ? d.move(1) : d.focus('person'))
  await d.start()
  await d.run(`/g9${how}/n.md:7`)
  await d.draw()
  await d.look()
  // Longer after the jump than a click's own move of the ring.
  await later(320)
  // The viewer's own move of the ring is not the person's.
  await d.focus('plugin')
  await d.landA()
  expect(d.asked).toEqual(['b3 center'])
  // During the pause before the window would be brought back.
  const { gate, go } = hold()
  await d.landB(true)
  await later(320)
  d.gates.sleep = gate
  await d.tick()
  await later(20)
  await move()
  go()
  await later(20)
  await d.look()
  expect(d.asked).toEqual([])
})

test("a click's own move of the ring, after the press that jumped, does not end the jump", async () => {
  const d = twoAbove('/i1')
  await d.start()
  await d.run('/i1/n.md')
  await d.draw()
  d.type('far below')
  await d.press('find-next')
  await d.focus('person')
  await d.landA()
  expect(d.asked).toEqual(['b3 center'])
})

test('a drawing whose stats were aborted says nothing of the files, and keeps the jump', async () => {
  const d = twoAbove('/i2')
  await d.start()
  await d.run('/i2/n.md:7')
  d.onStat.first = async () => { throw new Error('$.fs.stat aborted') }
  const tree = JSON.stringify(await d.draw())
  expect([tree.includes('file not found'), tree.includes(LOADING)]).toEqual([false, true])
  d.onStat.first = undefined
  await d.look()
  await d.draw()
  await d.look()
  await d.landA()
  expect(d.asked).toEqual(['b3 center'])
  await d.landB()
  expect(d.asked).toEqual(['b3 center'])
})

test('a drawing that a newer one has replaced notes nothing, whatever its stats say', async () => {
  const d = twoAbove('/i3')
  await d.start()
  await d.run('/i3/n.md:7')
  const { gate, go } = hold()
  d.onStat.first = async p => { await gate; throw missing(p) }
  const old = d.draw()
  await later(5)
  d.onStat.first = undefined
  await d.draw()
  go()
  await old
  await d.look()
  await d.landA()
  expect(d.asked).toEqual(['b3 center'])
})

test('a file that cannot be looked at is not called missing', async () => {
  const d = desk({ '/i4/n.md': '![a](a.png)', '/i4/a.png': png(30, 20) })
  await d.start()
  await d.run('/i4/n.md')
  d.onStat.first = async p => { throw new Error(`${p} failed: EACCES`) }
  expect(JSON.stringify(await d.draw())).toContain(because("the file can't be read as a picture"))
})

test('a jump into a document seen before holds until a picture that has changed since has landed', async () => {
  const disk: Disk = { '/i5/n.md': '![a](a.png)\n\nText.\n\nBelow.', '/i5/a.png': png(400, 400), '/i5/o.md': 'o' }
  const d = desk(disk)
  await d.start()
  await d.run('/i5/n.md')
  await d.draw()
  await later(30)
  await d.draw()
  await d.run('/i5/o.md')
  disk['/i5/a.png'] = [...png(400, 100), ...png(400, 100)]
  const { gate, go } = hold()
  d.gates['/i5/a.png'] = gate
  d.asked.length = 0
  await d.run('/i5/n.md:5')
  // The old picture stands in for the new one, as tall as it was.
  await d.draw()
  await d.look()
  expect(d.asked).toEqual(['b2 center'])
  go()
  await later(5)
  await d.draw()
  await later(30)
  expect(d.asked).toEqual(['b2 center', 'b2 center'])
})

// Two pictures above a heading, both there and on screen for a while, and the heading's outline
// entry pressed by `entry`. `last`: whether the second picture is there.
const outlined = async (dir: string, last = true) => {
  const disk: Disk = { [`${dir}/n.md`]: '![a](a.png)\n\n![b](b.png)\n\n# Target\n\nBelow.', [`${dir}/o.md`]: 'o', [`${dir}/a.png`]: png(400, 400), [`${dir}/b.png`]: png(400, 400) }
  const d = desk(disk)
  const { gate, go } = hold()
  if (!last) d.gates[`${dir}/b.png`] = gate
  await d.start()
  await d.run(`${dir}/n.md`)
  for (let k = 0; k < 3; k++) { await d.draw(); await later(50) }
  return { ...d, disk, go, key: 'b2 start', entry: async () => { await d.press('outline'); d.asked.length = 0; await d.press('ol:2') } }
}
// Long enough for every look after a jump.
const settled = () => later(60)

test('an outline entry below pictures is scrolled to again once the document is back, and no more', async () => {
  const d = await outlined('/l1')
  await d.entry()
  expect(d.asked).toEqual([d.key])
  await d.draw()
  await d.look()
  expect(d.asked).toEqual([d.key, d.key])
  await d.draw({ scroll: { offset: 0, bodyRows: 12 } })
  await d.look()
  expect(d.asked).toEqual([d.key, d.key])
})

test('that does not wait for the look every second and a half', async () => {
  const d = await outlined('/l2')
  await d.press('outline')
  const tree = await d.draw()
  d.asked.length = 0
  const pressed = pressIn(tree, 'ol:2')
  await later(2)
  await d.draw()
  await pressed
  await settled()
  expect(d.asked).toEqual([d.key, d.key])
})

test('nor does it matter whether the document was drawn before the scroll was asked for', async () => {
  const d = await outlined('/l3')
  await d.press('outline')
  const tree = await d.draw()
  d.asked.length = 0
  d.onOverlays.first = () => d.draw()
  await pressIn(tree, 'ol:2')
  await settled()
  expect(d.asked).toEqual([d.key, d.key])
})

test('an outline entry pressed while a picture is still to come holds until it has landed', async () => {
  const d = await outlined('/l4', false)
  await d.entry()
  await d.draw()
  await d.look()
  expect(d.asked).toEqual([d.key, d.key])
  d.go()
  await later(10)
  await d.draw()
  await settled()
  expect(d.asked).toEqual([d.key, d.key, d.key])
})

for (const how of ['scroll', 'ring', 'scroll while it is answered'] as const) test(`an outline entry brings nobody back who has moved on: ${how}`, async () => {
  const d = await outlined(`/l5${how.length}`)
  if (how === 'scroll while it is answered') d.onScroll.first = () => d.move(1)
  await d.entry()
  if (how === 'scroll') await d.move(1)
  if (how === 'ring') { await later(320); await d.focus('person') }
  await d.draw()
  await d.look()
  await settled()
  expect(d.asked).toEqual([d.key])
})

test("the click on an outline entry, whose ring moves while the scroll is answered, does not end the jump", async () => {
  const d = await outlined('/l6')
  d.onScroll.first = () => d.focus('person')
  await d.entry()
  await d.draw()
  await d.look()
  expect(d.asked).toEqual([d.key, d.key])
})

test('with the outline or the raw text on screen, a picture that lands asks for no scroll', async () => {
  for (const change of ['outline', 'raw'] as const) {
    const d = twoAbove(`/l7${change}`)
    await d.start()
    await d.run(`/l7${change}/n.md:7`)
    await d.draw()
    await d.look()
    d.overlay({ [change]: true })
    await d.draw()
    await d.landA()
    expect([change, d.asked]).toEqual([change, []])
    await d.landB()
    await d.look()
    expect([change, d.asked]).toEqual([change, []])
    // Back, with both there: to the line that was asked for.
    d.overlay({ [change]: false })
    await d.draw()
    await d.look()
    expect([change, d.asked]).toEqual([change, ['b3 center']])
  }
})

test('a line jump in the raw text is not made again when the document is drawn', async () => {
  const d = await outlined('/l8')
  d.overlay({ raw: true })
  await d.draw()
  d.asked.length = 0
  await d.run('/l8/n.md:5')
  await d.draw()
  expect(d.asked).toEqual(['r0 center'])
  d.overlay({ raw: false })
  await d.draw()
  await d.look()
  expect(d.asked).toEqual(['r0 center'])
})

for (const from of ['another page', 'a closed pane'] as const) test(`a line jump from ${from} is made again once the pictures are back`, async () => {
  const dir = `/l9${from.length}`
  const d = await outlined(dir)
  if (from === 'another page') { await d.run(`${dir}/o.md`); await d.draw() } else await d.close()
  d.asked.length = 0
  await d.run(`${dir}/n.md:7`)
  await d.draw()
  await d.look()
  await d.look()
  expect(d.asked).toEqual(['b3 center', 'b3 center'])
})

test('a pane that another plugin keeps open goes on as before', async () => {
  const d = twoAbove('/l11')
  await d.start()
  await d.run('/l11/n.md:7')
  await d.draw()
  await d.look()
  await d.close({ deny: 'not now' })
  await d.landA()
  expect(d.asked).toEqual(['b3 center'])
})

test('one scroll is asked for, however many look whether the pictures are back', async () => {
  const d = await outlined('/l10')
  await d.entry()
  const { gate, go } = hold()
  d.gates.sleep = gate
  await d.draw()
  for (let k = 0; k < 3; k++) { await d.tick(); await later(10) }
  go()
  await settled()
  expect(d.asked).toEqual([d.key, d.key])
})

const CAPTIONED = '![a](a.png)\n\nText.\n\n![b](b.png)'
test('[ from a picture leads back to its caption each time; another way there starts at the top', async () => {
  const d = desk({ '/g3/n.md': CAPTIONED, '/g3/a.png': png(30, 20), '/g3/b.png': png(30, 20), '/g3/o.md': 'o' })
  await d.start()
  await d.run('/g3/n.md')
  await d.draw()
  d.asked.length = 0
  await d.press('open-picture:p2:0')
  for (const way of ['back', 'forward', 'back']) { await d.press(way); await d.draw(); await d.look() }
  // The caption twice: the pictures above it have only just come back.
  expect(d.asked).toEqual(['start start', 'p2:0 center', 'p2:0 center', 'start start', 'p2:0 center', 'p2:0 center'])
  await d.run('/g3/o.md')
  d.asked.length = 0
  await d.press('back')
  await d.draw()
  await later(20)
  expect(d.asked).toEqual(['start start'])
})

test('[ leads to the top where the caption is not drawn any more, and waits for no key', async () => {
  for (const [k, change] of (['text', 'raw', 'outline'] as const).entries()) {
    const path = `/h${k}/n.md`
    const disk: Disk = { [path]: CAPTIONED, [`/h${k}/a.png`]: png(30, 20), [`/h${k}/b.png`]: png(30, 20) }
    const d = desk(disk)
    await d.start()
    await d.run(path)
    await d.draw()
    await d.press('open-picture:p2:0')
    if (change === 'text') disk[path] = `New.\n\n${CAPTIONED}`
    if (change === 'raw') d.overlay({ raw: true })
    // The outline is open: it has the document's place.
    if (change === 'outline') d.overlay({ outline: true })
    d.asked.length = 0
    await d.press('back')
    await d.draw()
    await later(20)
    expect([change, d.asked.at(-1), change === 'outline' || d.asked.length === 1]).toEqual([change, 'start start', true])
  }
})

test('[ with no drawing to come goes to the top after a while, unless the person has moved', async () => {
  for (const [k, how] of ['nothing', 'scroll', 'ring'].entries()) {
    const path = `/j${k}/n.md`
    const d = desk({ [path]: CAPTIONED, [`/j${k}/a.png`]: png(30, 20), [`/j${k}/b.png`]: png(30, 20) })
    await d.start()
    await d.run(path)
    await d.draw()
    await d.press('open-picture:p2:0')
    d.asked.length = 0
    const { gate, go } = hold()
    d.gates.sleep = gate
    await d.press('back')
    await later(320)
    if (how === 'scroll') await d.move(1)
    if (how === 'ring') await d.focus('person')
    d.gates.sleep = undefined
    // A drawing without the caption, once the person has moved: they stay where they are.
    if (how !== 'nothing') { d.overlay({ outline: true }); await d.draw() }
    go()
    await later(how === 'nothing' ? 1500 : 100)
    expect([how, d.asked]).toEqual([how, how === 'nothing' ? ['p2:0 center', 'start start'] : ['p2:0 center']])
  }
})

test('a caption whose picture was overtaken by another opening is not remembered', async () => {
  const d = desk({ '/j5/n.md': CAPTIONED, '/j5/a.png': png(30, 20), '/j5/b.png': png(30, 20), '/j5/o.md': 'o' })
  await d.start()
  await d.run('/j5/n.md')
  const tree = await d.draw()
  const { gate, go } = hold()
  d.onStat.first = () => gate
  const pressed = pressIn(tree, 'open-picture:p2:0')
  await later(5)
  await d.run('/j5/o.md')
  go()
  await pressed
  d.onStat.first = undefined
  d.asked.length = 0
  await d.press('back')
  await d.draw()
  await later(20)
  expect(d.asked).toEqual(['start start'])
})
