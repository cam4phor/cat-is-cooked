import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { fingerprint, pictureOf, register } from '../hooks/register'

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
  const removed: string[] = []
  const limits: (number | undefined)[] = []
  const toasts: string[] = []
  const filled: string[] = []
  const gates: Record<string, Promise<void> | undefined> = {}
  const { hasSips = true } = world
  // What sips does instead, for a source.
  const faults: Record<string, 'timeout' | 'writes nothing' | 'aborted once' | 'no room'> = {}
  // What a run with this flag waits for, whatever its source; and whether a rename is refused.
  const during: Record<string, (() => Promise<void>) | undefined> = {}
  const renames = { isRefused: false }
  const stats: string[] = []
  // Paths whose reads, or whose size and time, never answer; and what the Mac's date waits for or says.
  const stuck = new Set<string>()
  const dates: { gate?: Promise<void>; isAborted?: boolean; says?: string } = {}
  // Redraws the engine is to refuse, as it does while something is being drawn.
  const ticks = { refused: 0 }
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
  on('state.set', (_, e, next) => {
    if (e.key !== 'pictureTick' || ticks.refused === 0) return next(e)
    ticks.refused--
    return { deny: 'it was made while ui.render is being dispatched, and drawing is pure' } as Any
  })
  on('fs.exists', (_, e) => ({ value: disk[e.path] !== undefined }))
  on('fs.rename', (_, e: Any) => {
    if (renames.isRefused) return { deny: 'EPERM' } as Any
    const n = at(e.from)
    disk[e.to] = n
    delete disk[e.from]
    return { value: undefined } as Any
  })
  on('fs.remove', (_, e) => { at(e.path); removed.push(e.path); delete disk[e.path]; return { value: undefined } as Any })
  on('fs.stat', (_, e) => {
    stats.push(e.path)
    const n = at(e.path)
    const size = sizes[e.path] ?? (n === null ? 0 : isPhoto(n) ? 5000 : n.length)
    return { value: { kind: n === null ? 'dir' : 'file', size, mtimeMs: times[e.path] ?? 1, isLink: false } }
  })
  on('fs.list', (_, e) => ({
    value: Object.keys(disk).filter(p => p.slice(0, p.lastIndexOf('/')) === e.path)
      .map(p => ({ name: p.slice(p.lastIndexOf('/') + 1), kind: disk[p] === null ? 'dir' as const : 'file' as const, size: Array.isArray(disk[p]) ? disk[p].length : 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.read', async (_, e) => {
    reads.push(e.path)
    if (stuck.has(e.path)) await new Promise(() => {})
    const n = at(e.path)
    const all = typeof n === 'string' ? [...n].map(c => c.charCodeAt(0)) : Array.isArray(n) ? n : [...(isPhoto(n) ? n.isText ?? 'photo' : '')].map(c => c.charCodeAt(0))
    const part = all.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? all.length))
    const text = part.reduce((s, b) => s + String.fromCharCode(b), '')
    return { value: e.as === 'bytes' ? { base64: btoa(text) } : text } as Any
  })
  on('process.run', async (_, e) => {
    const argv = [...e.argv]
    const done = (exitCode: number, stdout = '') => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (argv[0] === '/usr/bin/osascript') {
      await dates.gate
      if (dates.isAborted) return { deny: '$.process.run(/usr/bin/osascript) aborted' } as Any
      return dates.says ? done(0, `${dates.says}\n`) : done(1)
    }
    runs.push(argv)
    limits.push(e.init?.timeoutMs ?? (e as Any).timeoutMs)
    if (argv[0] === '/bin/mkdir' && faults[argv.at(-1)!]) return done(1)
    if (argv[0] === '/bin/mkdir') { disk[argv.at(-1)!] = null; return done(0) }
    if (argv[0] !== SIPS || !hasSips) throw new Error(`spawn ${argv[0]} ENOENT`)
    const isAsking = argv.includes('-g')
    const from = isAsking ? argv.at(-1)! : argv.at(-3)!
    const out = argv.at(-1)!
    await gates[from]
    for (const flag of argv) await during[flag]?.()
    if (faults[from] === 'timeout') throw new Error('timed out')
    if (faults[from] === 'aborted once') { delete faults[from]; return { deny: `$.process.run(${SIPS}) aborted` } as Any }
    const n = disk[from]
    const info = isPhoto(n) ? n : Array.isArray(n) && n.at(-1) === 0x82 ? { width: n[18]! * 256 + n[19]!, height: n[22]! * 256 + n[23]!, tag: n[38] === 88 ? n[60] : undefined } : undefined
    if (isAsking) return done(0, `${from}\n  pixelWidth: ${info?.width ?? '<nil>'}${from.endsWith('.svg') ? '.000' : ''}\n  pixelHeight: ${info?.height ?? '<nil>'}\n`)
    if (!info) return done(13)
    if (faults[from] === 'writes nothing') return done(0)
    if (faults[from] === 'no room') return done(13)
    const k = argv.includes('-Z') ? Number(argv[argv.indexOf('-Z') + 1]) / Math.max(info.width, info.height) : 1
    const isTurned = argv.includes('-r') && argv[argv.indexOf('-r') + 1] !== '180'
    const [w, h] = [Math.round(info.width * k), Math.round(info.height * k)]
    disk[out] = isTurned ? png(h, w, info.tag) : png(w, h, info.tag)
    return done(0)
  })
  const clock = mock.clock(on)
  return { disk, sizes, times, reads, runs, removed, limits, toasts, filled, gates, faults, during, renames, stats, stuck, dates, ticks, clock }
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
// The name of a finished copy: the path, the size in bytes, the time, and the picture's upright size.
const finished = (path: string, dims: string, size = 5000, time = 1) => `${FOLDER}/${fingerprint(path)}-${size}-${time}-${dims}.png`
const copies = (s: Seat) => Object.keys(s.disk).filter(p => p.startsWith(`${FOLDER}/`))
// The pane's look at its files, every second and a half.
const look = async (s: Seat) => { await s.clock.advance(1500); await s.clock.settle() }
// What sips was asked to convert or turn.
const made = (s: Seat) => s.runs.filter(r => r[0] === SIPS && !r.includes('-g'))
const LOADING = 'loading picture…'
const because = (reason: string) => `Couldn't show this picture: ${reason}`
const UNREADABLE = because("the file can't be read as a picture")
const PNG_ONLY = because('only PNG pictures can be shown on this system')
const NEEDS_MACOS = because('this PNG needs converting, which works only on macOS')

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
  expect(alt).toBe("hero.png · 1748 × 496 · pictures can't show here")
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
    [SIPS, '-s', 'format', 'png', '/p3/my photo.jpg', '--out', expect.stringMatching(/^\/scratch\/file-viewer-pictures\/draft-[^/]+\.png$/)],
  ])
  expect(file).toBe(finished('/p3/my photo.jpg', '800x600'))
  expect(s.limits.every(ms => ms === 15000)).toBe(true)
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
    expect((await image(ui)).source.file).toBe(finished(`/p5/${name}`, dims.replace(' × ', 'x')))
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
  await s.clock.settle()
  expect(await doc(ui)).toBe(because('it is larger than 50 MB'))
  expect(await foot(ui)).toEqual(['JPG · 60.0 MB · modified …'])
  await view($, '/q1/b.png')
  await ui.drawn()
  await s.clock.settle()
  expect(await doc(ui)).toBe(because('it is larger than 50 MB'))
  expect([s.reads, s.runs]).toEqual([[], []])
  await ui.unmount()
})

test('what is no picture says so, once: empty, or text', async ($, on) => {
  const s = seat(on, {
    '/q2/empty.jpg': '', '/q2/text.jpg': 'just words', '/q2/text.png': 'just words',
  })
  const ui = await open($, '/q2/empty.jpg')
  for (const name of ['empty.jpg', 'text.jpg', 'text.png']) {
    await view($, `/q2/${name}`)
    await s.clock.settle()
    expect([name, await doc(ui), await image(ui)]).toEqual([name, UNREADABLE, undefined])
    // It is not tried again at each drawing.
    const runs = s.runs.length
    await ui.redraw()
    await look(s)
    await look(s)
    expect([name, await doc(ui), s.runs.length]).toEqual([name, UNREADABLE, runs])
  }
  // Until the file changes.
  s.disk['/q2/text.png'] = { width: 10, height: 10 }
  s.times['/q2/text.png'] = 2
  const { gate, go } = hold()
  s.gates['/q2/text.png'] = gate
  await ui.redraw()
  expect(await doc(ui)).toBe(LOADING)
  go()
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
  for (const [name, says] of [['a.jpg', PNG_ONLY], ['big.png', NEEDS_MACOS], ['text.png', UNREADABLE]] as const) {
    await view($, `/q4/${name}`)
    await s.clock.settle()
    expect([name, await doc(ui)]).toEqual([name, says])
  }
  await view($, '/q4/ok.png')
  await s.clock.settle()
  expect((await image(ui)).source.file).toBe('/q4/ok.png')
  await ui.unmount()
})

test('a PNG that needs converting says so where there is no sips', async ($, on) => {
  const s = seat(on, { '/q7/big.png': png(5000, 20), '/q7/turned.png': png(30, 20, 6) }, { scratchpadDir: '/scratch', hasSips: false })
  const ui = await open($, '/q7/big.png')
  for (const name of ['big.png', 'turned.png']) {
    await view($, `/q7/${name}`)
    await s.clock.settle()
    expect([name, await doc(ui)]).toEqual([name, NEEDS_MACOS])
  }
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
    await ui.drawn()
    await s.clock.settle()
    const old = await image(ui)
    const { gate, go } = hold()
    s.gates[path] = gate
    s.disk[path] = next as Node
    s.times[path] = 2
    s.sizes[path] = 2048
    // The pane looks at the file every second and a half. Here the drawing alone, before the work.
    await ui.redraw()
    expect((await image(ui)).source).toEqual(old.source)
    expect((await foot(ui))[0]!.startsWith('30 × 20')).toBe(true)
    expect((await foot(ui))[0]).not.toContain('2.0 KB')
    go()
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

test('once the pane is closed no picture is prepared, and opened again it shows the one there is now', async ($, on) => {
  const path = '/r5/a.jpg'
  const s = seat(on, { [path]: { width: 30, height: 20 } })
  const ui = await open($, path)
  await s.clock.settle()
  expect((await foot(ui))[0]).toContain('30 × 20')
  await ui.press({ key: 'close-chip' })
  await ui.unmount()
  s.runs.length = 0
  s.stats.length = 0
  s.disk[path] = { width: 60, height: 40 }
  s.times[path] = 2
  for (let k = 0; k < 3; k++) await look(s)
  // The look at the page's own file is all there is.
  expect([s.runs, s.stats.length]).toEqual([[], 3])
  await view($, '')
  const again = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await s.clock.settle()
  expect((await foot(again))[0]).toContain('60 × 40')
  await again.unmount()
})

test('what is queued when the pane closes is dropped, and the one being prepared stops at its next step', async ($, on) => {
  const s = seat(on, { '/r6/n.md': '![a](a.jpg)\n\n![b](b.jpg)', '/r6/a.jpg': { width: 30, height: 20 }, '/r6/b.jpg': { width: 30, height: 20 } })
  const { gate, go } = hold()
  s.gates['/r6/a.jpg'] = gate
  const ui = await open($, '/r6/n.md')
  await s.clock.settle()
  await ui.press({ key: 'close-chip' })
  await ui.unmount()
  go()
  await look(s)
  await look(s)
  expect([s.runs.map(r => r.at(-1)), copies(s)]).toEqual([['/r6/a.jpg'], []])
  await view($, '')
  const again = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await s.clock.settle()
  expect((await again.findAll({ type: 'Image' })).length).toBe(2)
  await again.unmount()
})

test('ten quick steps through a folder convert only the last', async ($, on) => {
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
  expect(made(s).map(r => r.at(-3))).toEqual(['/r4/10.jpg'])
  expect(await image(ui)).toBeDefined()
  // One that was passed by is prepared once it is on screen again.
  await key(ui, ',')
  await ui.drawn()
  await s.clock.settle()
  expect([await pathOn(ui), made(s).length, !!(await image(ui))]).toEqual(['/r4/09.jpg', 2, true])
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

// Its code with find, as any file of code, and no switch: a picture of it can't be drawn.
const isCode = async (ui: Any, s: Seat) => {
  const keys = (await ui.findAll({ type: 'Button' })).map((b: Any) => b.props.hotkey)
  expect((await ui.findAll({ type: 'Code' })).map((c: Any) => c.props.source).join('\n')).toBe(SVG)
  expect([await ui.find({ key: 'raw' }), keys.includes('r'), keys.includes('/'), await image(ui)]).toEqual([undefined, false, true, undefined])
  expect([s.runs, await foot(ui)]).toEqual([[], [expect.stringContaining('characters')]])
}

test('outside the terminal an SVG opens as its code, and nothing is converted', async ($, on) => {
  const s = seat(on, { '/t7/a.svg': drawing() })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    await view($, '/t7/a.svg')
    const ui: Any = await $.ui.mount({ ...PANE, surface } as Any)
    await look(s)
    await isCode(ui, s)
    await ui.unmount()
  }
})

for (const [where, world] of [
  ['over ssh', { env: { SSH_TTY: 'x' } }], ["in macOS's own Terminal", { env: { TERM_PROGRAM: 'Apple_Terminal' } }], ['without sips', { hasSips: false }],
] as const) test(`an SVG opens as its code ${where}, at a line too`, async ($, on) => {
  const s = seat(on, { '/t8/a.svg': drawing() }, { scratchpadDir: '/scratch', ...world })
  const ui = await open($, '/t8/a.svg')
  await look(s)
  await isCode(ui, s)
  await meanwhile(s, view($, '/t8/a.svg:12'))
  await ui.drawn()
  expect(!!(await ui.find({ type: 'Text', text: /▶ line 12/ }))).toBe(true)
  await isCode(ui, s)
  await ui.unmount()
})

test("in macOS's own Terminal a photo has its message, and nothing is read or run", async ($, on) => {
  const s = seat(on, { '/t9/a.png': png(30, 20), '/t9/b.jpg': { width: 30, height: 20 } }, { scratchpadDir: '/scratch', env: { TERM_PROGRAM: 'Apple_Terminal' } })
  const ui = await open($, '/t9/a.png')
  for (const [name, format] of [['a.png', 'PNG'], ['b.jpg', 'JPG']]) {
    await view($, `/t9/${name}`)
    await ui.drawn()
    await look(s)
    expect([await doc(ui), await image(ui)]).toEqual(["Pictures can't show here", undefined])
    expect((await foot(ui))[0]).toMatch(new RegExp(`^${format} · .* · modified …$`))
  }
  expect([s.reads, s.runs]).toEqual([[], []])
  await ui.unmount()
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

// ---- the worker ----

for (const [k, path] of ['/u1/a.png', '/u1/b.jpg'].entries()) test(`a picture that is ready while its page is still being drawn shows: ${path}`, async ($, on) => {
  const s = seat(on, { '/u1/a.png': png(30, 20), '/u1/b.jpg': { width: 30, height: 20 } })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  // The date for the footer takes its time, as osascript does; a time of its own, so it is asked for.
  const { gate, go } = hold()
  s.dates.gate = gate
  s.times[path] = 500 + k
  await view($, path)
  const drawing = $.ui.mount({ ...PANE, surface: 'terminal' })
  await s.clock.settle()
  go()
  const ui = await drawing
  await s.clock.settle()
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('a redraw the engine refuses is tried again, however often', async ($, on) => {
  const s = seat(on, { '/u2/a.png': png(30, 20), '/u2/b.png': png(30, 20) })
  s.ticks.refused = 2
  const ui = await open($, '/u2/a.png')
  await s.clock.settle()
  expect(await image(ui)).toBeUndefined()
  await s.clock.advance(200)
  expect(await image(ui)).toBeDefined()
  s.ticks.refused = 12
  await view($, '/u2/b.png')
  await ui.drawn()
  for (let k = 0; k < 3; k++) await look(s)
  expect([s.ticks.refused, !!(await image(ui))]).toEqual([0, true])
  await ui.unmount()
})

test('an aborted run says nothing of the file, and is tried again', async ($, on) => {
  const s = seat(on, { '/u3/a.jpg': { width: 30, height: 20 } })
  s.faults['/u3/a.jpg'] = 'aborted once'
  const ui = await open($, '/u3/a.jpg')
  await s.clock.settle()
  expect(await image(ui)).toBeUndefined()
  // Not at each drawing: on the next look.
  await ui.redraw()
  await s.clock.settle()
  expect(s.runs.length).toBe(1)
  await look(s)
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('a file that sips never finishes is tried three times, then keeps its message', async ($, on) => {
  const s = seat(on, { '/u4/a.heic': { width: 30, height: 20 } })
  s.faults['/u4/a.heic'] = 'timeout'
  const ui = await open($, '/u4/a.heic')
  await s.clock.settle()
  for (let k = 1; k <= 5; k++) {
    expect([await doc(ui), s.runs.length]).toEqual([UNREADABLE, Math.min(k, 3)])
    await look(s)
  }
  // Until the file changes.
  delete s.faults['/u4/a.heic']
  s.times['/u4/a.heic'] = 2
  await look(s)
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('a read or a run that never answers holds up no other picture for long', async ($, on) => {
  const s = seat(on, { '/u5/a.png': png(30, 20), '/u5/b.png': png(30, 20), '/u5/c.jpg': { width: 30, height: 20 }, '/u5/d.png': png(30, 20) })
  s.stuck.add('/u5/a.png')
  s.gates['/u5/c.jpg'] = new Promise(() => {})
  const ui = await open($, '/u5/a.png')
  for (const [stuck, next, ms] of [['a.png', 'b.png', 5000], ['c.jpg', 'd.png', 30_000]] as const) {
    await view($, `/u5/${stuck}`)
    await ui.drawn()
    await s.clock.settle()
    await view($, `/u5/${next}`)
    await ui.drawn()
    await s.clock.advance(ms - 1000)
    expect([next, await doc(ui)]).toEqual([next, LOADING])
    await s.clock.advance(1000)
    await s.clock.settle()
    expect([next, !!(await image(ui))]).toEqual([next, true])
  }
  // The one that was held up says so itself.
  s.stuck.add('/u5/a.png')
  s.times['/u5/a.png'] = 2
  await view($, '/u5/a.png')
  await ui.drawn()
  await s.clock.advance(5000)
  await s.clock.settle()
  expect(await doc(ui)).toBe(UNREADABLE)
  await ui.unmount()
})

// A host with two kinds of `$`, as in a session: the session's own, and one for each drawing, whose
// calls are aborted once a newer drawing has taken its place. (The kit aborts nothing.)
const host = (disk: Record<string, Photo | number[]>) => {
  const state = new Map<string, { value: unknown; version: number }>()
  const runs: string[][] = []
  const files = new Map<string, number[]>()
  const gates: Record<string, Promise<void> | undefined> = {}
  const toBase64 = (bytes: number[]) => ({ base64: btoa(bytes.reduce((s, b) => s + String.fromCharCode(b), '')) })
  const calls = {
    state: {
      get: async (ref: Any) => state.get(ref.key) ?? { value: undefined, version: 0 },
      set: async (ref: Any, value: unknown) => { const version = (state.get(ref.key)?.version ?? 0) + 1; state.set(ref.key, { value, version }); return { isSet: true, version } },
    },
    clock: { sleep: (ms: number) => (ms ? new Promise(() => {}) : later(0)) },
    env: { get: async () => undefined },
    store: { get: async () => undefined, set: async () => {} },
    command: { register: async () => ({}) },
    tool: { register: async () => ({}) },
    session: { info: async () => ({ scratchpadDir: '/scratch' }) },
    fs: {
      stat: async (p: string) => { if (!(p in disk) && !files.has(p)) throw new Error('ENOENT'); return { kind: 'file', size: 9, mtimeMs: 1, isLink: false } },
      exists: async () => true,
      list: async () => [],
      read: async (p: string) => toBase64(files.get(p) ?? []),
      rename: async (from: string, to: string) => { files.set(to, files.get(from)!); files.delete(from) },
      remove: async (p: string) => { files.delete(p) },
    },
    process: {
      run: async (argv: string[]) => {
        runs.push(argv)
        const isAsking = argv.includes('-g')
        const from = argv.at(isAsking ? -1 : -3)!
        await gates[from]
        if (!isAsking) files.set(argv.at(-1)!, png(30, 20))
        return { exitCode: 0, stdout: '  pixelWidth: 30\n  pixelHeight: 20\n', stderr: '' }
      },
    },
  } as Any
  const make = () => {
    const own = { isGone: false }
    const $: Any = { clock: { after: (_: number, fn: () => void) => { (globalThis as Any).setTimeout(fn, 0) }, every: () => {} } }
    for (const [noun, verbs] of Object.entries(calls)) {
      $[noun] = { ...$[noun], ...Object.fromEntries(Object.entries(verbs as Any).map(([verb, fn]: Any) => [verb, async (...args: unknown[]) => {
        const aborted = () => { if (own.isGone) throw new Error(`$.${noun}.${verb} aborted`) }
        aborted()
        const answer = await fn(...args)
        aborted()
        return answer
      }])) }
    }
    return { $, end: () => { own.isGone = true } }
  }
  const hooks: Record<string, Any> = {}
  register(((name: string, ...rest: Any[]) => { hooks[name] = rest.at(-1); return { catch: () => {} } }) as Any, {} as Any)
  const start = async () => { const { $ } = make(); await hooks['session.start']($, { cwd: '/w', surface: 'terminal', isInteractive: false }, async () => ({ cwd: '/w' })); await later(10); return $ }
  const show = (path: string) => state.set('viewed', { value: { shape: 'viewed-1', value: { path, mtimeMs: 1 } }, version: 1 })
  // One drawing's answer, the drawing over at once.
  const ask = async (path: string, page: string) => { const { $, end } = make(); const picture = await pictureOf($, path, page); await later(0); end(); return picture }
  return { state, runs, gates, start, show, ask }
}
const later = (ms: number) => new Promise(r => (globalThis as Any).setTimeout(() => r(undefined), ms))
const converted = (h: ReturnType<typeof host>) => h.runs.filter(r => r.includes('-s')).map(r => r.at(-3))

test('a drawing that is replaced takes none of its pictures along, and the newest request goes first', async () => {
  const h = host({ '/v1/a.jpg': { width: 30, height: 20 }, '/v1/b.jpg': { width: 30, height: 20 }, '/v1/c.jpg': { width: 30, height: 20 } })
  await h.start()
  h.show('/v1/doc.md')
  const { gate, go } = hold()
  h.gates['/v1/a.jpg'] = gate
  expect((await h.ask('/v1/a.jpg', '/v1/doc.md')).state).toBe('pending')
  await later(10)
  for (const p of ['/v1/b.jpg', '/v1/c.jpg']) await h.ask(p, '/v1/doc.md')
  go()
  await later(30)
  expect(converted(h)).toEqual(['/v1/a.jpg', '/v1/c.jpg', '/v1/b.jpg'])
  for (const p of ['/v1/a.jpg', '/v1/b.jpg', '/v1/c.jpg']) expect((await h.ask(p, '/v1/doc.md')).state).toBe('ready')
})

test('a worker from before a reload stops, and the new one goes on', async () => {
  const h = host({ '/v2/a.jpg': { width: 30, height: 20 } })
  await h.start()
  h.show('/v2/doc.md')
  // The module loaded again: another copy of it has started its own worker.
  h.state.set('pictureWorker', { value: { shape: 'pictureWorker-1', value: Date.now() + 3_600_000 }, version: 9 })
  await h.ask('/v2/a.jpg', '/v2/doc.md')
  await later(40)
  expect(h.runs).toEqual([])
  // This one loaded once more, after the clock went back an hour: it is the newest all the same.
  await h.start()
  await h.ask('/v2/a.jpg', '/v2/doc.md')
  await later(20)
  expect(converted(h)).toEqual(['/v2/a.jpg'])
})

test('a picture whose worker was replaced halfway is asked for again at the next look', async ($, on) => {
  const s = seat(on, { '/u7/a.jpg': { width: 30, height: 20 } })
  const { gate, go } = hold()
  s.gates['/u7/a.jpg'] = gate
  const ui = await open($, '/u7/a.jpg')
  await s.clock.settle()
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await s.clock.settle()
  go()
  await s.clock.settle()
  await look(s)
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('a date that was asked for by a drawing since replaced is asked for again', async ($, on) => {
  const s = seat(on, { '/u6/a.png': png(30, 20) })
  s.times['/u6/a.png'] = 700
  s.dates.isAborted = true
  const ui = await open($, '/u6/a.png')
  s.dates.isAborted = false
  s.dates.says = '1 Jan 1970 at 5:30 AM'
  await s.clock.settle()
  await ui.redraw()
  expect((await linesIn(ui, 'footer'))[0]).toContain('modified 1 Jan 1970 at 5:30 AM')
  await ui.unmount()
})

// ---- the copies ----

test('a finished copy is used again, with the upright size in its name; a broken one is not', async ($, on) => {
  const s = seat(on, {
    '/x1/a.jpg': { width: 4000, height: 3000, tag: 6 }, '/x1/b.jpg': { width: 800, height: 600 }, [FOLDER]: null,
    [finished('/x1/a.jpg', '3000x4000')]: png(1200, 1600), [finished('/x1/b.jpg', '800x600')]: png(800, 600).slice(0, 50),
    [finished('/x1/a.jpg', '10x10', 5000, 9)]: png(10, 10),
  })
  const ui = await open($, '/x1/a.jpg')
  await s.clock.settle()
  expect([(await image(ui)).source.file, s.runs, (await foot(ui))[0]!.split(' · ')[0]]).toEqual([finished('/x1/a.jpg', '3000x4000'), [], '3000 × 4000'])
  await view($, '/x1/b.jpg')
  await ui.drawn()
  await s.clock.settle()
  expect(made(s).length).toBe(1)
  expect((await image(ui)).source.file).toBe(finished('/x1/b.jpg', '800x600'))
  expect(s.disk[finished('/x1/b.jpg', '800x600')]).toEqual(png(800, 600))
  await ui.unmount()
})

test('only the finished copy is left, and only drafts are removed', async ($, on) => {
  const other = `${FOLDER}/draft-of-another-session-1.png`
  const s = seat(on, { '/x2/a.jpg': { width: 800, height: 600, tag: 5 }, '/x2/bad.jpg': 'just words', [FOLDER]: null, [other]: png(1, 1) })
  const ui = await open($, '/x2/a.jpg')
  await s.clock.settle()
  expect(copies(s).sort()).toEqual([finished('/x2/a.jpg', '600x800'), other].sort())
  expect(s.removed.every(p => /^\/scratch\/file-viewer-pictures\/draft-/.test(p) && p !== other)).toBe(true)
  expect(s.disk['/x2/a.jpg']).toBeDefined()
  await ui.unmount()
})

test('two sessions that finish the same picture both end with a whole one', async ($, on) => {
  const s = seat(on, { '/x3/a.jpg': { width: 800, height: 600 } })
  const { gate, go } = hold()
  s.gates['/x3/a.jpg'] = gate
  const ui = await open($, '/x3/a.jpg')
  await s.clock.settle()
  const name = finished('/x3/a.jpg', '800x600')
  s.disk[name] = png(800, 600)
  go()
  await s.clock.settle()
  expect([(await image(ui)).source.file, s.disk[name], copies(s)]).toEqual([name, png(800, 600), [name]])
  await ui.unmount()
})

test('a copy that was deleted is made again on the next look', async ($, on) => {
  const s = seat(on, { '/x4/a.jpg': { width: 800, height: 600 }, '/x4/n.md': '# one' })
  const ui = await open($, '/x4/a.jpg')
  await s.clock.settle()
  const { source } = await image(ui)
  await view($, '/x4/n.md')
  delete s.disk[source.file]
  await view($, '/x4/a.jpg')
  await look(s)
  const now = (await image(ui)).source
  expect(s.disk[now.file]).toBeDefined()
  expect(now.generation).not.toBe(source.generation)
  expect(made(s).length).toBe(2)
  // One that is there is left alone.
  await look(s)
  expect(made(s).length).toBe(2)
  await ui.unmount()
})

test('a generation is never one from before the module was loaded', async ($, on) => {
  const s = seat(on, { '/x5/a.png': png(30, 20) })
  const before = Date.now() - 60_000
  const ui = await open($, '/x5/a.png')
  await s.clock.settle()
  expect((await image(ui)).source.generation).toBeGreaterThan(before)
  await ui.unmount()
})

// ---- files that change ----

test('a file that is being rewritten keeps its old picture for one more look', async ($, on) => {
  const s = seat(on, { '/y1/a.png': png(30, 20), '/y1/b.jpg': { width: 30, height: 20 } })
  const ui = await open($, '/y1/a.png')
  for (const [path, broken] of [['/y1/a.png', png(60, 40).slice(0, 50)], ['/y1/b.jpg', '']] as const) {
    await view($, path)
    await ui.drawn()
    await s.clock.settle()
    const { source } = await image(ui)
    const whole = s.disk[path]!
    // Broken for a moment, then whole: the message never shows.
    s.disk[path] = broken as Node
    s.times[path] = 2
    await look(s)
    expect([path, (await image(ui))?.source]).toEqual([path, source])
    s.disk[path] = whole
    s.times[path] = 3
    await look(s)
    expect((await image(ui)).source.generation).toBeGreaterThan(source.generation)
    // Broken for good: its message, at the look after.
    s.disk[path] = broken as Node
    s.times[path] = 4
    await look(s)
    await ui.redraw()
    await s.clock.settle()
    expect(await image(ui)).toBeDefined()
    await look(s)
    expect([path, await doc(ui)]).toEqual([path, UNREADABLE])
  }
  await ui.unmount()
})

test('a file that changes while it is converted ends with the new picture', async ($, on) => {
  const s = seat(on, { '/y2/a.jpg': { width: 800, height: 600 } })
  const { gate, go } = hold()
  s.gates['/y2/a.jpg'] = gate
  const ui = await open($, '/y2/a.jpg')
  await s.clock.settle()
  // Its time stays: only the size says so.
  s.disk['/y2/a.jpg'] = { width: 300, height: 200 }
  s.sizes['/y2/a.jpg'] = 4000
  await ui.redraw()
  go()
  await s.clock.settle()
  expect((await foot(ui))[0]).toContain('300 × 200')
  expect((await image(ui)).source.file).toBe(finished('/y2/a.jpg', '300x200', 4000))
  // What was made of the version that is gone has no name to be found by.
  expect(copies(s).filter(p => !p.includes('/draft-'))).toEqual([finished('/y2/a.jpg', '300x200', 4000)])
  await ui.unmount()
})

test('work for a page that was left stops at the next step, and starts again with the page', async ($, on) => {
  const s = seat(on, { '/y3/a.jpg': { width: 800, height: 600, tag: 6 }, '/y3/n.md': '# one' })
  const ui = await open($, '/y3/n.md')
  for (const isBack of [false, true]) {
    const { gate, go } = hold()
    s.gates['/y3/a.jpg'] = gate
    s.runs.length = 0
    s.times['/y3/a.jpg'] = isBack ? 2 : 1
    await view($, '/y3/a.jpg')
    await ui.drawn()
    await s.clock.settle()
    await view($, '/y3/n.md')
    await ui.drawn()
    // Left and opened again before the run ended: it goes on, once.
    if (isBack) { await view($, '/y3/a.jpg'); await ui.drawn() }
    go()
    await s.clock.settle()
    expect([isBack, s.runs.filter(r => r[0] === SIPS).length]).toEqual([isBack, isBack ? 3 : 1])
  }
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

// ---- sizes sips has trouble with ----

test('a line too thin to be made smaller is converted as it is, and an SVG without a size gets one', async ($, on) => {
  const s = seat(on, {
    '/z1/thin.png': png(5000, 1), '/z1/thick.png': png(5000, 4), '/z1/em.svg': { width: 1, height: 1 }, '/z1/wide.svg': { width: 15, height: 3 },
    '/z1/icon.svg': { width: 16, height: 16 }, '/z1/dot.gif': { width: 1, height: 1 },
  })
  const ui = await open($, '/z1/thin.png')
  for (const [name, side, dims] of [
    ['thin.png', undefined, '5000 × 1'], ['thick.png', '1600', '5000 × 4'], ['em.svg', '256', '256 × 256'], ['wide.svg', '256', '256 × 51'],
    ['icon.svg', undefined, '16 × 16'], ['dot.gif', undefined, '1 × 1'],
  ] as const) {
    s.runs.length = 0
    await view($, `/z1/${name}`)
    await ui.drawn()
    await s.clock.settle()
    const [convert] = made(s)
    expect([name, convert!.includes('-Z') ? convert![convert!.indexOf('-Z') + 1] : undefined, (await foot(ui))[0]!.split(' · ')[0]]).toEqual([name, side, dims])
  }
  await ui.unmount()
})

// ---- ssh ----

for (const name of ['SSH_CONNECTION', 'SSH_TTY']) test(`over ssh (${name}) nothing is read or converted, and the page says why`, async ($, on) => {
  const s = seat(on, { '/z2/a.png': png(30, 20), '/z2/b.jpg': { width: 30, height: 20 } }, { scratchpadDir: '/scratch', env: { [name]: 'x' } })
  const ui = await open($, '/z2/a.png')
  for (const [path, format] of [['/z2/a.png', 'PNG'], ['/z2/b.jpg', 'JPG']]) {
    await view($, path!)
    await ui.drawn()
    await look(s)
    expect([await doc(ui), await image(ui)]).toEqual(["Pictures don't show over ssh", undefined])
    expect((await foot(ui))[0]).toMatch(new RegExp(`^${format} · .* · modified …$`))
  }
  await view($, '/z2/gone.png')
  expect([s.reads, s.runs]).toEqual([[], []])
  await ui.unmount()
  const phone: Any = await $.ui.mount({ ...PANE, surface: 'mobile' } as Any)
  expect((await linesIn(phone, 'doc'))[1]).toBe('Pictures show only in the terminal')
  await phone.unmount()
})

// ---- what a conversion leaves behind ----

test('a conversion that fails after sips gave a size is tried three times, then keeps its message', async ($, on) => {
  const s = seat(on, { '/w1/full.jpg': { width: 10, height: 10 }, '/w1/void.gif': { width: 10, height: 10 }, '/w1/cut.png': png(300, 200).slice(0, 50) })
  s.faults['/w1/full.jpg'] = 'no room'
  s.faults['/w1/void.gif'] = 'writes nothing'
  const ui = await open($, '/w1/full.jpg')
  for (const name of ['full.jpg', 'void.gif', 'cut.png']) {
    s.runs.length = 0
    await view($, `/w1/${name}`)
    await ui.drawn()
    await s.clock.settle()
    for (let k = 1; k <= 5; k++) {
      expect([name, await doc(ui), made(s).length]).toEqual([name, UNREADABLE, Math.min(k, 3)])
      await look(s)
    }
  }
  // Room again in time: the picture shows, with the file as it was.
  s.times['/w1/full.jpg'] = 2
  await view($, '/w1/full.jpg')
  await ui.drawn()
  await s.clock.settle()
  expect(await doc(ui)).toBe(UNREADABLE)
  delete s.faults['/w1/full.jpg']
  await look(s)
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('a conversion that stops early leaves no draft', async ($, on) => {
  const s = seat(on, { '/w2/left.jpg': { width: 800, height: 600, tag: 5 }, '/w2/slow.jpg': { width: 800, height: 600, tag: 5 }, '/w2/n.md': '# one' })
  const ui = await open($, '/w2/left.jpg')
  const { gate, go } = hold()
  s.during['-s'] = () => gate
  await s.clock.settle()
  await view($, '/w2/n.md')
  await ui.drawn()
  go()
  await s.clock.settle()
  expect([made(s).length, copies(s)]).toEqual([1, []])
  // A later step that fails: its source was a draft as well.
  s.during['-s'] = undefined
  for (const flag of ['-f', '-r']) {
    s.during[flag] = async () => { throw new Error('timed out') }
    s.times['/w2/slow.jpg'] = flag === '-f' ? 2 : 3
    await view($, '/w2/slow.jpg')
    await ui.drawn()
    await s.clock.settle()
    expect([flag, await doc(ui), copies(s)]).toEqual([flag, UNREADABLE, []])
    s.during[flag] = undefined
  }
  await ui.unmount()
})

test('a copy that got no name of its own goes once another has taken its place', async ($, on) => {
  // The person's own file, named as a draft is.
  const own = '/w3/draft-1.png'
  const s = seat(on, { '/w3/a.jpg': { width: 800, height: 600 }, [own]: png(30, 20) })
  s.renames.isRefused = true
  const ui = await open($, '/w3/a.jpg')
  await s.clock.settle()
  const first = (await image(ui)).source.file
  expect(copies(s)).toEqual([first])
  await look(s)
  expect(copies(s)).toEqual([first])
  s.times['/w3/a.jpg'] = 2
  await look(s)
  const second = (await image(ui)).source.file
  expect(second).not.toBe(first)
  expect(copies(s)).toEqual([second])
  for (const time of [2, 3]) {
    s.times[own] = time
    await view($, own)
    await ui.drawn()
    await s.clock.settle()
  }
  expect([s.disk[own], copies(s)]).toEqual([png(30, 20), [second]])
  await ui.unmount()
})

test('a drawing asks for the size and time of its picture once, ready or not', async ($, on) => {
  const s = seat(on, { '/w4/a.jpg': { width: 800, height: 600 } })
  const { gate, go } = hold()
  s.gates['/w4/a.jpg'] = gate
  const ui = await open($, '/w4/a.jpg')
  await s.clock.settle()
  const statsOfADrawing = async () => { s.stats.length = 0; await ui.redraw(); return s.stats.filter(p => p === '/w4/a.jpg').length }
  const whilePending = await statsOfADrawing()
  expect(await doc(ui)).toBe(LOADING)
  go()
  await s.clock.settle()
  expect(await image(ui)).toBeDefined()
  expect(whilePending).toBe(await statsOfADrawing())
  await ui.unmount()
})

test('without its folder, no copy is written', async ($, on) => {
  const s = seat(on, { '/w5/a.jpg': { width: 800, height: 600 } })
  s.faults[FOLDER] = 'no room'
  const ui = await open($, '/w5/a.jpg')
  await s.clock.settle()
  expect([await doc(ui), made(s)]).toEqual([UNREADABLE, []])
  await ui.unmount()
})
