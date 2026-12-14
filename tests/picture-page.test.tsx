import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const PROPS = { title: 't', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const
const PANE = { plugin: 'file-viewer', component: 'Pane', requestId: 'file-viewer', props: PROPS } as const
const typed = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

// ---- made-up pictures ----

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const chunk = (type: string, data: number[], crc = [1, 2, 3, 4]) => [...u32(data.length), ...[...type].map(c => c.charCodeAt(0)), ...data, ...crc]
// A PNG's chunks with no pixels in them; `tag`: the turn its Exif block asks for, `lead`: what comes before it.
const png = (width: number, height: number, tag?: number, lead: number[] = []): number[] => [
  137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', [...u32(width), ...u32(height), 8, 2, 0, 0, 0]), ...lead,
  ...(tag ? chunk('eXIf', [77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, tag, 0, 0, 0, 0, 0, 0]) : []),
  ...chunk('IDAT', [0, 0, 0]), ...chunk('IEND', [], [0xae, 0x42, 0x60, 0x82]),
]

// A file: its bytes or text, null for a folder, or a picture that only sips can read: its pixels and turn.
type Photo = { width: number; height: number; tag?: number; isText?: string }
type Node = number[] | string | null | Photo
const isPhoto = (n: Node | undefined): n is Photo => !!n && typeof n === 'object' && !Array.isArray(n)

const SIPS = '/usr/bin/sips'
const FOLDER = '/scratch/file-viewer-pictures'

// A disk in memory and a sips that works on it as the real one does: it keeps the turn's tag,
// exits with 13 on what is no picture, and gives a size as it would print it.
const seat = (on: On, disk: Record<string, Node>, world: { scratchpadDir?: string; env?: Record<string, string>; hasSips?: boolean } = { scratchpadDir: '/scratch' }) => {
  const sizes: Record<string, number> = {}
  const times: Record<string, number> = {}
  const reads: string[] = []
  const runs: string[][] = []
  const limits: (number | undefined)[] = []
  const toasts: string[] = []
  const filled: string[] = []
  const gates: Record<string, Promise<void> | undefined> = {}
  const { hasSips = true } = world
  // What sips does instead, for a source.
  const faults: Record<string, 'timeout' | 'writes nothing'> = {}
  const at = (p: string): Node => {
    const n = disk[p]
    if (n === undefined) throw new Error(`${p} failed: ENOENT`)
    return n
  }
  if (hasSips) disk[SIPS] = 'sips'
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.focus', () => ({}))
  on('ui.scroll', () => ({}))
  on('ui.toast', (_, e) => { if (e.place !== 'bar') toasts.push(String(e.text)); return { value: undefined } })
  on('prompt.fill', (_, e) => { filled.push(String(e.text)); return { isFilled: true } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/w' }))
  on('session.info', () => ({ value: { transcriptPath: '', scratchpadDir: world.scratchpadDir } }) as never)
  mock.env(on, { HOME: '/home/u', ...world.env })
  mock.store(on)
  on('fs.stat', (_, e) => {
    const n = at(e.path)
    const size = sizes[e.path] ?? (n === null ? 0 : isPhoto(n) ? 5000 : n.length)
    return { value: { kind: n === null ? 'dir' : 'file', size, mtimeMs: times[e.path] ?? 1, isLink: false } }
  })
  on('fs.list', (_, e) => ({
    value: Object.keys(disk).filter(p => p.slice(0, p.lastIndexOf('/')) === e.path)
      .map(p => ({ name: p.slice(p.lastIndexOf('/') + 1), kind: disk[p] === null ? 'dir' as const : 'file' as const, size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.read', (_, e) => {
    reads.push(e.path)
    const n = at(e.path)
    const all = typeof n === 'string' ? [...n].map(c => c.charCodeAt(0)) : Array.isArray(n) ? n : [...(isPhoto(n) ? n.isText ?? 'photo' : '')].map(c => c.charCodeAt(0))
    const part = all.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? all.length))
    const text = part.reduce((s, b) => s + String.fromCharCode(b), '')
    return { value: e.as === 'bytes' ? { base64: btoa(text) } : text } as Any
  })
  on('process.run', async (_, e) => {
    const argv = [...e.argv]
    const done = (exitCode: number, stdout = '') => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (argv[0] === '/usr/bin/osascript') return done(1)
    runs.push(argv)
    limits.push(e.init?.timeoutMs ?? (e as Any).timeoutMs)
    if (argv[0] === '/bin/mkdir') { disk[argv.at(-1)!] = null; return done(0) }
    if (argv[0] !== SIPS || !hasSips) throw new Error(`spawn ${argv[0]} ENOENT`)
    const isAsking = argv.includes('-g')
    const from = isAsking ? argv.at(-1)! : argv.at(-3)!
    const out = argv.at(-1)!
    await gates[from]
    if (faults[from] === 'timeout') throw new Error('timed out')
    const n = disk[from]
    const info = isPhoto(n) ? n : Array.isArray(n) ? { width: n[18]! * 256 + n[19]!, height: n[22]! * 256 + n[23]!, tag: n[38] === 88 ? n[60] : undefined } : undefined
    if (isAsking) return done(0, `${from}\n  pixelWidth: ${info?.width ?? '<nil>'}${from.endsWith('.svg') ? '.000' : ''}\n  pixelHeight: ${info?.height ?? '<nil>'}\n`)
    if (!info) return done(13)
    if (faults[from] === 'writes nothing') return done(0)
    const k = argv.includes('-Z') ? Number(argv[argv.indexOf('-Z') + 1]) / Math.max(info.width, info.height) : 1
    const isTurned = argv.includes('-r') && argv[argv.indexOf('-r') + 1] !== '180'
    const [w, h] = [Math.round(info.width * k), Math.round(info.height * k)]
    disk[out] = isTurned ? png(h, w, info.tag) : png(w, h, info.tag)
    return done(0)
  })
  // While `isLost`, a timer never comes back.
  const timers = { isLost: false }
  const clock = mock.clock(((name: Any, hook: Any) => on(name, name === 'clock.after' ? (...args: Any[]) => (timers.isLost ? new Promise(() => {}) : hook(...args)) : hook)) as Any)
  return { timers, disk, sizes, times, reads, runs, limits, toasts, filled, gates, faults, clock }
}
type Seat = ReturnType<typeof seat>

const view = ($: Any, args: string) => $.command.run({ command: 'view', args, ...typed })
const open = async ($: Any, path: string, props: Any = {}, surface = 'terminal') => {
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await view($, path)
  return $.ui.mount({ ...PANE, surface, props: { ...PROPS, ...props } })
}
const textOf = (node: Any): string =>
  typeof node === 'string' ? node : !node ? '' : node.props?.label ?? (node.children ?? []).map(textOf).join('')
const linesIn = async (ui: Any, key: string): Promise<string[]> => ((await ui.find({ key }))?.children ?? []).map(textOf)
const doc = async (ui: Any) => (await linesIn(ui, 'doc')).join('\n')
const foot = async (ui: Any) => (await linesIn(ui, 'footer')).map(l => l.replace(/modified .*/, 'modified …'))
const image = async (ui: Any) => (await ui.find({ type: 'Image' }))?.props
const pathOn = async (ui: Any) => (await ui.find({ key: 'copy-path' }))?.props.label
const key = async (ui: Any, hotkey: string) => {
  const twin = (await ui.findAll({ type: 'Button' })).find((b: Any) => b.props.hotkey === hotkey)
  if (!twin) throw new Error(`no button has the hotkey ${hotkey}`)
  await ui.press({ key: twin.key })
}
const hold = () => { let go = () => {}; const gate = new Promise<void>(done => { go = done }); return { gate, go } }
// The kit refuses a scroll, so the mod waits and tries again: let the time it waits go by.
const meanwhile = async <T,>(s: Seat, work: Promise<T>): Promise<T> => {
  let isDone = false
  const done = work.finally(() => { isDone = true })
  while (!isDone) await s.clock.advance(80)
  return done
}
// What sips was asked to convert or turn.
const made = (s: Seat) => s.runs.filter(r => r[0] === SIPS && !r.includes('-g'))
const LOADING = 'loading picture…'
const because = (reason: string) => `Couldn't show this picture: ${reason}`
const UNREADABLE = because("the file can't be read as a picture")
const PNG_ONLY = because('only PNG pictures can be shown on this system')

// ---- what is shown ----

test('a small PNG is shown from its own path, fitted and centred, with nothing run or written', async ($, on) => {
  const s = seat(on, { '/p1/hero.png': png(1748, 496) })
  const ui = await open($, '/p1/hero.png')
  // Nothing is read for a drawing: the page says it is on its way.
  expect([await doc(ui), await image(ui), s.reads]).toEqual([LOADING, undefined, []])
  expect(await foot(ui)).toEqual([`PNG · ${png(1, 1).length} B · modified …`])
  await s.clock.settle()
  const { source, columns, rows, alt } = await image(ui)
  expect(source).toEqual({ file: '/p1/hero.png', format: 'png', generation: expect.any(Number) })
  // 56 columns of 8 pixels hold it at a quarter of its size: 448 by 127 pixels.
  expect([columns, rows]).toEqual([56, 8])
  expect(alt).toBe("hero.png · 1748 × 496 · this terminal can't show pictures")
  expect((await ui.find({ key: 'picture-box' })).props).toMatchObject({ alignItems: 'center', justifyContent: 'center', flexGrow: 1 })
  expect(await foot(ui)).toEqual([`1748 × 496 · PNG · ${png(1, 1).length} B · modified …`])
  expect(s.runs).toEqual([])
  await ui.unmount()
})

test('the page has ask, the star, the path and its keys, and no find, outline or raw', async ($, on) => {
  const s = seat(on, { '/p2/a.png': png(40, 40), '/p2/n.md': '# one' })
  const ui = await open($, '/p2/n.md')
  await ui.press({ key: 'find' })
  await view($, '/p2/a.png')
  await s.clock.settle()
  for (const k of ['ask-file', 'bookmark', 'copy-path', 'help', 'reply', 'key-bookmark', 'key-copy-path', 'key-full', 'key-next-file', 'close']) expect([k, !!(await ui.find({ key: k }))]).toEqual([k, true])
  for (const k of ['find', 'key-find', 'findbar', 'key-find-next', 'outline', 'key-outline', 'raw', 'key-raw']) expect([k, !!(await ui.find({ key: k }))]).toEqual([k, false])
  await ui.press({ key: 'ask-file' })
  expect(s.filled).toEqual(['/p2/a.png '])
  // The key list takes the picture's place.
  await key(ui, '?')
  expect([!!(await ui.find({ key: 'help-list' })), await image(ui)]).toEqual([true, undefined])
  await key(ui, '?')
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('a JPG is sized and converted, once its page has been drawn', async ($, on) => {
  const s = seat(on, { '/p3/my photo.jpg': { width: 800, height: 600 } })
  const ui = await open($, '/p3/my photo.jpg')
  expect([await doc(ui), s.runs, s.reads]).toEqual([LOADING, [], []])
  await s.clock.settle()
  const { file } = (await image(ui)).source
  expect(s.runs).toEqual([
    [SIPS, '-g', 'pixelWidth', '-g', 'pixelHeight', '/p3/my photo.jpg'],
    ['/bin/mkdir', '-p', '-m', '700', FOLDER],
    [SIPS, '-s', 'format', 'png', '/p3/my photo.jpg', '--out', file],
  ])
  expect(s.limits.filter((_, k) => s.runs[k]![0] === SIPS)).toEqual([15000, 15000])
  expect(file.startsWith(`${FOLDER}/`) && file.endsWith('.png')).toBe(true)
  expect(await foot(ui)).toEqual(['800 × 600 · JPG · 4.9 KB · modified …'])
  await ui.unmount()
})

test('a picture over 1,600 pixels gets a smaller copy, and keeps its own size in the footer', async ($, on) => {
  const s = seat(on, { '/p4/a.webp': { width: 4000, height: 3000 }, '/p4/b.webp': { width: 1600, height: 900 } })
  const ui = await open($, '/p4/a.webp')
  await s.clock.settle()
  expect(made(s)[0]!.slice(0, 7)).toEqual([SIPS, '-s', 'format', 'png', '-Z', '1600', '/p4/a.webp'])
  expect(await foot(ui)).toEqual(['4000 × 3000 · WEBP · 4.9 KB · modified …'])
  await view($, '/p4/b.webp')
  await s.clock.settle()
  expect(made(s)[1]).not.toContain('-Z')
  await ui.unmount()
})

test('a turned photo is put upright, its size the right way round, and turned once', async ($, on) => {
  const s = seat(on, {
    '/p5/a.heic': { width: 4032, height: 3024, tag: 6 }, '/p5/b.jpg': { width: 800, height: 600, tag: 8 }, '/p5/c.jpg': { width: 800, height: 600, tag: 3 },
    '/p5/d.jpg': { width: 800, height: 600, tag: 5 }, '/p5/e.jpg': { width: 800, height: 600, tag: 2 }, '/p5/f.jpg': { width: 800, height: 600, tag: 1 },
  })
  const ui = await open($, '/p5/a.heic')
  for (const [name, dims, steps] of [
    ['a.heic', '3024 × 4032', [['-r', '90']]], ['b.jpg', '600 × 800', [['-r', '270']]], ['c.jpg', '800 × 600', [['-r', '180']]],
    ['d.jpg', '600 × 800', [['-f', 'horizontal'], ['-r', '270']]], ['e.jpg', '800 × 600', [['-f', 'horizontal']]], ['f.jpg', '800 × 600', []],
  ] as const) {
    s.runs.length = 0
    await view($, `/p5/${name}`)
    await s.clock.settle()
    const [convert, ...turns] = made(s)
    expect([name, turns.map(r => r.slice(1, 3))]).toEqual([name, steps])
    // Each step works on the copy before it, and writes another.
    let last = convert!.at(-1)
    for (const turn of turns) {
      expect([turn[3], turn[4]]).toEqual([last, '--out'])
      expect(turn[5]).not.toBe(last)
      last = turn[5]
    }
    expect((await image(ui)).source.file).toBe(last)
    expect((await foot(ui))[0]!.split(' · ')[0]).toBe(dims)
  }
  await ui.unmount()
})

test('a PNG past the limits or turned by its own tag is converted too', async ($, on) => {
  const s = seat(on, { '/p6/side.png': png(5000, 100), '/p6/heavy.png': png(1000, 800), '/p6/turned.png': png(300, 200, 6), '/p6/edge.png': png(4096, 100) })
  s.sizes['/p6/heavy.png'] = 20 * 1024 * 1024 + 1
  const ui = await open($, '/p6/side.png')
  for (const [name, dims, steps] of [['side.png', '5000 × 100', 1], ['heavy.png', '1000 × 800', 1], ['turned.png', '200 × 300', 2], ['edge.png', '4096 × 100', 0]] as const) {
    s.runs.length = 0
    await view($, `/p6/${name}`)
    await s.clock.settle()
    // Its size is known already: nobody asks sips for it.
    expect([name, made(s).length, s.runs.some(r => r.includes('-g'))]).toEqual([name, steps, false])
    expect((await image(ui)).source.file.startsWith(steps ? `${FOLDER}/` : '/p6/')).toBe(true)
    expect((await foot(ui))[0]!.split(' · ')[0]).toBe(dims)
  }
  await ui.unmount()
})

test('a tag behind a colour profile longer than what is read turns nothing', async ($, on) => {
  const s = seat(on, { '/p7/a.png': png(300, 200, 6, chunk('iCCP', Array.from({ length: 256 * 1024 }, () => 0))) })
  const ui = await open($, '/p7/a.png')
  await s.clock.settle()
  expect([(await image(ui)).source.file, s.runs]).toEqual(['/p7/a.png', []])
  await ui.unmount()
})

// ---- what can't be shown ----

test('a file over 50 MB is refused before anything reads it', async ($, on) => {
  const s = seat(on, { '/q1/a.jpg': { width: 10, height: 10 }, '/q1/b.png': png(10, 10) })
  s.sizes['/q1/a.jpg'] = 60 * 1024 * 1024
  s.sizes['/q1/b.png'] = 50 * 1024 * 1024 + 1
  const ui = await open($, '/q1/a.jpg')
  expect(await doc(ui)).toBe(because('it is larger than 50 MB'))
  expect(await foot(ui)).toEqual(['JPG · 60.0 MB · modified …'])
  await view($, '/q1/b.png')
  expect(await doc(ui)).toBe(because('it is larger than 50 MB'))
  await s.clock.settle()
  expect([s.reads, s.runs]).toEqual([[], []])
  await ui.unmount()
})

test('what is no picture says so: empty, text, cut short, or sips failing in any way', async ($, on) => {
  const s = seat(on, {
    '/q2/empty.jpg': '', '/q2/text.jpg': 'just words', '/q2/text.png': 'just words', '/q2/cut.png': png(300, 200).slice(0, 50),
    '/q2/slow.heic': { width: 10, height: 10 }, '/q2/void.gif': { width: 10, height: 10 },
  })
  s.faults['/q2/slow.heic'] = 'timeout'
  s.faults['/q2/void.gif'] = 'writes nothing'
  // The real one makes 13 of a PNG cut short.
  s.faults['/q2/cut.png'] = 'timeout'
  const ui = await open($, '/q2/empty.jpg')
  for (const name of ['empty.jpg', 'text.jpg', 'text.png', 'cut.png', 'slow.heic', 'void.gif']) {
    await view($, `/q2/${name}`)
    await s.clock.settle()
    expect([name, await doc(ui), await image(ui)]).toEqual([name, UNREADABLE, undefined])
    // It is not tried again at each drawing.
    const runs = s.runs.length
    await ui.redraw()
    await s.clock.settle()
    expect([name, await doc(ui), s.runs.length]).toEqual([name, UNREADABLE, runs])
  }
  // Until the file changes.
  delete s.faults['/q2/slow.heic']
  await view($, '/q2/slow.heic')
  s.times['/q2/slow.heic'] = 2
  await ui.redraw()
  expect(await doc(ui)).toBe(LOADING)
  await s.clock.settle()
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('a picture deleted while it is open says so', async ($, on) => {
  const s = seat(on, { '/q3/a.png': png(30, 20) })
  const ui = await open($, '/q3/a.png')
  await s.clock.settle()
  expect(await image(ui)).toBeDefined()
  delete s.disk['/q3/a.png']
  await ui.redraw()
  expect([await doc(ui), await foot(ui)]).toEqual([because('file not found'), []])
  await ui.unmount()
})

test('with no sips, only PNGs the terminal can read itself are shown', async ($, on) => {
  const s = seat(on, { '/q4/a.jpg': { width: 10, height: 10 }, '/q4/ok.png': png(30, 20), '/q4/big.png': png(5000, 20), '/q4/text.png': 'just words' }, { scratchpadDir: '/scratch', hasSips: false })
  const ui = await open($, '/q4/a.jpg')
  for (const [name, says] of [['a.jpg', PNG_ONLY], ['big.png', PNG_ONLY], ['text.png', UNREADABLE]] as const) {
    await view($, `/q4/${name}`)
    await s.clock.settle()
    expect([name, await doc(ui)]).toEqual([name, says])
  }
  await view($, '/q4/ok.png')
  await s.clock.settle()
  expect((await image(ui)).source.file).toBe('/q4/ok.png')
  await ui.unmount()
})

test('copies go under TMPDIR where there is no scratchpad, and with neither only PNGs show', async ($, on) => {
  const env: Record<string, string> = { TMPDIR: '/tmp/t/' }
  const s = seat(on, { '/q5/a.jpg': { width: 10, height: 10 } }, { env })
  const ui = await open($, '/q5/a.jpg')
  await s.clock.settle()
  expect((await image(ui)).source.file.startsWith('/tmp/t/file-viewer-pictures/')).toBe(true)
  await ui.unmount()
})

test('with no folder for copies, only PNGs show', async ($, on) => {
  const s = seat(on, { '/q6/a.jpg': { width: 10, height: 10 }, '/q6/b.png': png(10, 10) }, {})
  const ui = await open($, '/q6/a.jpg')
  await s.clock.settle()
  expect([await doc(ui), made(s)]).toEqual([PNG_ONLY, []])
  await view($, '/q6/b.png')
  await s.clock.settle()
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

// ---- the queue and what is kept ----

test('the same version of a file is converted once, however often it is drawn or opened', async ($, on) => {
  const s = seat(on, { '/r1/a.jpg': { width: 10, height: 10 }, '/r1/b.png': png(10, 10) })
  const { gate, go } = hold()
  s.gates['/r1/a.jpg'] = gate
  const ui = await open($, '/r1/a.jpg')
  await s.clock.settle()
  // Asked for again while it is under way.
  await ui.redraw()
  await s.clock.settle()
  expect([await doc(ui), s.runs.length]).toEqual([LOADING, 1])
  go()
  await s.clock.settle()
  const first = await image(ui)
  await view($, '/r1/b.png')
  await s.clock.settle()
  await view($, '/r1/a.jpg')
  // At once, from memory.
  expect((await image(ui)).source).toEqual(first.source)
  await s.clock.settle()
  expect(made(s).length).toBe(1)
  await ui.unmount()
})

test('a changed file keeps the old picture until the new one is ready', async ($, on) => {
  const s = seat(on, { '/r2/a.png': png(30, 20), '/r2/b.jpg': { width: 30, height: 20 } })
  const ui = await open($, '/r2/a.png')
  for (const [path, next] of [['/r2/a.png', png(300, 200)], ['/r2/b.jpg', { width: 300, height: 200 }]] as const) {
    await view($, path)
    await s.clock.settle()
    const old = await image(ui)
    s.disk[path] = next as Node
    s.times[path] = 2
    s.sizes[path] = 2048
    // The pane looks at the file every second and a half. Here the drawing alone, before the work.
    await ui.redraw()
    expect((await image(ui)).source).toEqual(old.source)
    expect((await foot(ui))[0]!.startsWith('30 × 20')).toBe(true)
    expect((await foot(ui))[0]).not.toContain('2.0 KB')
    await s.clock.settle()
    const { source } = await image(ui)
    expect(source.generation).not.toBe(old.source.generation)
    expect((await foot(ui))[0]).toContain('300 × 200')
    expect((await foot(ui))[0]).toContain('2.0 KB')
  }
  await ui.unmount()
})

test('the pane notices by itself that its picture has changed', async ($, on) => {
  const s = seat(on, { '/r3/a.png': png(30, 20) })
  const ui = await open($, '/r3/a.png')
  await s.clock.settle()
  s.disk['/r3/a.png'] = png(60, 40)
  s.times['/r3/a.png'] = 2
  await s.clock.advance(1500)
  await s.clock.settle()
  expect((await foot(ui))[0]).toContain('60 × 40')
  await ui.unmount()
})

test('ten quick steps through a folder convert the one under way and the last', async ($, on) => {
  const disk: Record<string, Node> = { '/r4': null }
  for (let k = 0; k <= 10; k++) disk[`/r4/${String(k).padStart(2, '0')}.jpg`] = { width: 10, height: 10 }
  const s = seat(on, disk)
  const { gate, go } = hold()
  s.gates['/r4/00.jpg'] = gate
  const ui = await open($, '/r4/00.jpg')
  await s.clock.settle()
  for (let k = 0; k < 10; k++) { await key(ui, '.'); await ui.drawn(); await s.clock.settle() }
  expect([await pathOn(ui), await doc(ui)]).toEqual(['/r4/10.jpg', LOADING])
  go()
  await s.clock.settle()
  expect(made(s).map(r => r.at(-3))).toEqual(['/r4/00.jpg', '/r4/10.jpg'])
  expect(await image(ui)).toBeDefined()
  // One that was passed by is prepared once it is on screen again.
  await key(ui, ',')
  await ui.drawn()
  await s.clock.settle()
  expect([await pathOn(ui), made(s).length, !!(await image(ui))]).toEqual(['/r4/09.jpg', 3, true])
  await ui.unmount()
})

test('a timer that never came back is made up for by the next look at the file', async ($, on) => {
  const s = seat(on, { '/r5/a.png': png(30, 20) })
  s.timers.isLost = true
  const ui = await open($, '/r5/a.png')
  await s.clock.settle()
  expect(await doc(ui)).toBe(LOADING)
  await s.clock.advance(1500)
  await s.clock.settle()
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('the 100 pictures used last are kept', async ($, on) => {
  const disk: Record<string, Node> = {}
  for (let k = 0; k <= 100; k++) disk[`/r6/${k}.png`] = png(30, 20)
  const s = seat(on, disk)
  const ui = await open($, '/r6/0.png')
  const look = async (k: number) => { await view($, `/r6/${k}.png`); await ui.drawn(); await s.clock.settle() }
  for (let k = 0; k < 100; k++) await look(k)
  await look(0)
  // The 101st takes the place of 1, the one not used for the longest time.
  await look(100)
  s.reads.length = 0
  await look(0)
  expect(s.reads).toEqual([])
  await look(1)
  expect(s.reads.length).toBeGreaterThan(0)
  await ui.unmount()
})

// ---- fitting ----

test('the picture is fitted again to a resized pane, and to the cells the terminal has now', async ($, on) => {
  const s = seat(on, { '/s1/a.png': png(1600, 1600) })
  let cell: Any
  on('state.get', { plugin: 'engine', key: 'cellPixels' }, () => ({ value: { value: cell, version: 1 } }) as Any)
  const ui = await open($, '/s1/a.png')
  await s.clock.settle()
  const box = async () => { const { columns, rows } = await image(ui); return [columns, rows] }
  // 26 of the 30 rows are left for it: the buttons, the path, a blank line and the footer have the rest.
  expect(await box()).toEqual([52, 26])
  await ui.redraw({ ...PROPS, bodyColumns: 24 })
  expect(await box()).toEqual([20, 10])
  cell = { width: 10, height: 10 }
  await ui.redraw({ ...PROPS, bodyColumns: 24 })
  expect(await box()).toEqual([20, 20])
  expect(s.runs).toEqual([])
  await ui.unmount()
})

test('a small picture is not enlarged, and none takes more than 255 cells a side', async ($, on) => {
  const s = seat(on, { '/s2/icon.png': png(16, 16), '/s2/wide.png': png(4000, 3000), '/s2/tall.png': png(40, 4000) })
  const ui = await open($, '/s2/icon.png')
  await s.clock.settle()
  expect(await image(ui)).toMatchObject({ columns: 2, rows: 1 })
  const huge = { ...PROPS, bodyColumns: 900, scroll: { offset: 0, bodyRows: 700 } }
  for (const name of ['wide', 'tall']) {
    await view($, `/s2/${name}.png`)
    await ui.redraw(huge)
    await s.clock.settle()
    const { columns, rows } = await image(ui)
    expect(Math.max(columns, rows)).toBeLessThanOrEqual(255)
  }
  await ui.unmount()
})

test('outside the terminal the facts are there, and no picture', async ($, on) => {
  const s = seat(on, { '/s3/a.png': png(30, 20), '/s3/b.jpg': 'just words' })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    await view($, '/s3/a.png')
    const ui: Any = await $.ui.mount({ ...PANE, surface } as Any)
    await s.clock.settle()
    expect([surface, await image(ui)]).toEqual([surface, undefined])
    expect((await linesIn(ui, 'doc')).map(l => l.replace(/modified .*/, '…'))).toEqual([`30 × 20 · PNG · ${png(1, 1).length} B · …`, 'Pictures show only in the terminal'])
    await view($, '/s3/b.jpg')
    await ui.drawn()
    await s.clock.settle()
    expect((await linesIn(ui, 'doc'))[1]).toBe(UNREADABLE)
    await ui.unmount()
  }
})

// ---- SVG, and where a picture has no text ----

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">\n${Array.from({ length: 40 }, (_, k) => `  <rect id="r${k + 2}"/>`).join('\n')}\n</svg>`
const drawing = (): Photo => ({ width: 200, height: 100, isText: SVG })

test('an SVG opens as a picture, and raw shows its text with find', async ($, on) => {
  const s = seat(on, { '/t1/a.svg': drawing() })
  const ui = await open($, '/t1/a.svg')
  await s.clock.settle()
  expect([(await ui.find({ key: 'raw' })).props.label, (await foot(ui))[0]]).toEqual(['raw', '200 × 100 · SVG · 4.9 KB · modified …'])
  expect(await ui.find({ key: 'find' })).toBeUndefined()
  await key(ui, 'r')
  expect([(await ui.find({ key: 'raw' })).props.label, await image(ui)]).toEqual(['formatted', undefined])
  expect((await ui.findAll({ type: 'Code' })).map((c: Any) => c.props.source).join('\n')).toBe(SVG)
  await ui.press({ key: 'find' })
  await ui.input({ key: 'find-input', text: 'r30"', kind: 'change' })
  await meanwhile(s, ui.press({ key: 'find-next' }))
  expect(await ui.find({ key: 'hit:29' })).toBeDefined()
  await ui.press({ key: 'raw' })
  expect([!!(await image(ui)), await ui.find({ key: 'findbar' })]).toEqual([true, undefined])
  await ui.unmount()
})

test('/view file.svg:12 opens its text at that line, that time only', async ($, on) => {
  const s = seat(on, { '/t2/a.svg': drawing() })
  const ui = await meanwhile(s, open($, '/t2/a.svg:12'))
  await s.clock.settle()
  expect([!!(await ui.find({ type: 'Text', text: /▶ line 12/ })), await image(ui)]).toEqual([true, undefined])
  await view($, '/t2/a.svg')
  await ui.drawn()
  await s.clock.settle()
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('a line or a heading asked of a picture without text is ignored', async ($, on) => {
  const s = seat(on, { '/t3/a.jpg': { width: 10, height: 10 } })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  for (const at of [':12', '#heading']) {
    const said = JSON.stringify(await view($, `/t3/a.jpg${at}`))
    expect(said).toContain('Showing /t3/a.jpg beside the chat')
  }
  expect([s.reads, s.toasts]).toEqual([[], []])
})

test('r left on for another file leaves pictures as they are', async ($, on) => {
  const s = seat(on, { '/t4/n.md': '# one', '/t4/a.png': png(30, 20) })
  const ui = await open($, '/t4/n.md')
  await key(ui, 'r')
  await view($, '/t4/a.png')
  await ui.drawn()
  await s.clock.settle()
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('. and , stop at pictures of every kind, and pass other binary files', async ($, on) => {
  const names = ['a.md', 'b.PNG', 'c.zip', 'd.heic', 'e.pdf', 'f.svg', 'g.ico', 'h.mp4', 'i.tiff']
  seat(on, { '/t5': null, ...Object.fromEntries(names.map(n => [`/t5/${n}`, 'x'])) })
  const ui = await open($, '/t5/a.md')
  const seen: string[] = []
  for (let k = 0; k < 5; k++) { await key(ui, '.'); seen.push(await pathOn(ui)) }
  expect(seen).toEqual(['/t5/b.PNG', '/t5/d.heic', '/t5/f.svg', '/t5/g.ico', '/t5/i.tiff'])
  await key(ui, ',')
  expect(await pathOn(ui)).toBe('/t5/g.ico')
  await ui.unmount()
})

test('a .zip is still a binary file', async ($, on) => {
  seat(on, { '/t6/a.zip': 'PK' })
  const ui = await open($, '/t6/a.zip')
  expect(await doc(ui)).toContain('a binary file')
  await ui.unmount()
})
