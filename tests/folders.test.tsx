import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { cutCells, listFolder, showFolder } from '../hooks/register'

const PANE = {
  plugin: 'file-viewer', component: 'Pane', requestId: 'file-viewer',
  props: { title: 'w', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const
const typed = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

// A disk in memory, by absolute path: a file's text, null for a folder, { to } for a link.
type Node = string | null | { to: string }
type Disk = Record<string, Node>
type Stubs = {
  stat?: (path: string) => Promise<void> | undefined; list?: (path: string) => Promise<void> | undefined
  socket?: string; after?: () => Promise<never>
}
const under = (dir: string, p: string) => p !== '/' && p.slice(0, p.lastIndexOf('/')) === (dir === '/' ? '' : dir)

const seat = (on: On, disk: Disk, stubs: Stubs = {}) => {
  const lists: string[] = []
  const stats: string[] = []
  const toasts: string[] = []
  const titles: string[] = []
  const mtimes: Record<string, number> = {}
  const real = (p: string): string => {
    for (const [k, n] of Object.entries(disk)) {
      if (n && typeof n === 'object' && (p === k || p.startsWith(`${k}/`))) return real(n.to + p.slice(k.length))
    }
    return p
  }
  const at = (p: string): Node => {
    const n = disk[real(p)]
    if (n === undefined) throw new Error(`${p} failed: ENOENT`)
    return n
  }
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', (_, e) => { titles.push(String(e.title)); return { value: { isPlaced: true } } })
  on('ui.close', () => ({ value: undefined }))
  // The line a new version says once is not these tests' business.
  on('ui.toast', (_, e) => { if (e.place !== 'bar') toasts.push(String(e.text)); return { value: undefined } })
  on('ui.focus', () => ({}))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/work' }))
  mock.env(on, { HOME: '/home/u' })
  mock.store(on)
  on('process.run', () => { throw new Error('no process here') })
  on('fs.stat', async (_, e) => {
    stats.push(e.path)
    await stubs.stat?.(e.path)
    const n = at(e.path)
    return { value: { kind: e.path === stubs.socket ? 'other' : n === null ? 'dir' : 'file', size: typeof n === 'string' ? n.length : 0, mtimeMs: mtimes[e.path] ?? 1, isLink: false } }
  })
  on('fs.list', async (_, e) => {
    lists.push(e.path)
    await stubs.list?.(e.path)
    if (at(e.path) !== null) throw new Error(`${e.path} failed: ENOTDIR`)
    const dir = real(e.path)
    const value = Object.keys(disk).filter(p => under(dir, p)).map(p => {
      const n = disk[p]!
      const isLink = n !== null && typeof n === 'object'
      return {
        name: p.slice(p.lastIndexOf('/') + 1), kind: isLink ? 'other' as const : n === null ? 'dir' as const : 'file' as const,
        size: typeof n === 'string' ? n.length : 0, mtimeMs: 0, isLink,
      }
    })
    return { value }
  })
  on('fs.read', (_, e) => ({ value: String(at(e.path)) }))
  const clock = mock.clock(on)
  return { lists, stats, toasts, titles, mtimes, clock }
}

const W = (): Disk => ({
  '/w': null, '/w/src': null, '/w/src/x.ts': 'const x = 1', '/w/README.md': '# Read me\n\nhello', '/w/.env': 'A=1',
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const start = async ($: Any, args: string) => {
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  return JSON.stringify(await $.command.run({ command: 'view', args, ...typed }))
}
// The pane on a folder, its listing landed.
const open = async ($: Any, s: ReturnType<typeof seat>, args = '/w', surface = 'terminal') => {
  await start($, args)
  const ui = await $.ui.mount({ ...PANE, surface })
  await s.clock.settle()
  return ui
}
// What each clickable row says, in order.
const rows = async (ui: Any): Promise<string[]> =>
  (await ui.findAll({ type: 'Button' })).filter((b: Any) => String(b.key).startsWith('t:')).map((b: Any) => b.props.label ?? b.text)
const doc = async (ui: Any): Promise<string> => (await ui.find({ key: 'doc' }))?.text ?? ''
const isBold = async (ui: Any, text: RegExp) => (await ui.findAll({ type: 'Text', text })).some((t: Any) => t.props.bold === true)

test('/view <folder> shows its entries, and lists that folder only', async ($, on) => {
  const s = seat(on, W())
  expect(await start($, '/w')).toContain('Showing /w beside')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await doc(ui)).toContain('listing…')
  await s.clock.settle()
  expect(await rows(ui)).toEqual(['▸ src/', '  README.md'])
  expect(await ui.find({ type: 'Text', text: /^ 16 B$/ })).toBeDefined()
  expect(await doc(ui)).toContain('… 1 hidden (h shows them)')
  expect((await ui.find({ key: 'footer' }))?.text).toBe('1 folders · 1 files shown · 1 hidden')
  expect((await ui.find({ key: 'copy-path' }))?.props.label).toBe('/w/')
  for (const key of ['outline', 'ask-file', 'raw', 'key-outline', 'key-raw', 'key-find-next', 'key-find-prev']) expect(await ui.find({ key })).toBeUndefined()
  expect(s.lists).toEqual(['/w'])
  await ui.unmount()
})

test('/view ., ~, /w/, .. and / open those folders', async ($, on) => {
  const s = seat(on, { '/': null, '/work': null, '/work/in.md': 'x', '/home': null, '/home/u': null, '/home/u/mine.md': 'x', '/w': null, '/w/a.md': 'x' })
  const ui = await open($, s, '.')
  const path = async () => (await ui.find({ key: 'copy-path' }))?.props.label
  const go = async (args: string) => {
    s.lists.length = 0
    const said = JSON.stringify(await $.command.run({ command: 'view', args, ...typed }))
    await s.clock.settle()
    return said
  }
  expect([await path(), await rows(ui), s.lists]).toEqual(['/work/', ['  in.md'], ['/work']])
  expect(await go('~')).toContain('Showing ~ ')
  expect([await path(), await rows(ui), s.lists]).toEqual(['~/', ['  mine.md'], ['/home/u']])
  // The home folder's own name is the person's: the title leaves it out.
  expect(s.titles.at(-1)).toBe('~')
  expect(await go('/w/')).toContain('Showing /w ')
  expect([await path(), await rows(ui), s.lists]).toEqual(['/w/', ['  a.md'], ['/w']])
  expect(await go('..')).toContain('Showing / ')
  expect([await path(), await rows(ui), s.lists]).toEqual(['/', ['▸ home/', '▸ w/', '▸ work/'], ['/']])
  expect(await go('/')).toContain('Showing / ')
  expect(s.lists).toEqual([])
  await ui.unmount()
})

test('a folder opens and closes in place, and is listed once', async ($, on) => {
  const s = seat(on, W())
  const ui = await open($, s)
  await ui.press({ key: 't:/w/src' })
  await s.clock.settle()
  expect(await rows(ui)).toEqual(['▾ src/', '    x.ts', '  README.md'])
  await ui.press({ key: 't:/w/src' })
  expect(await rows(ui)).toEqual(['▸ src/', '  README.md'])
  // Listed once, so its count shows.
  expect(await ui.find({ type: 'Text', text: /^ 1$/ })).toBeDefined()
  await ui.press({ key: 't:/w/src' })
  expect(await rows(ui)).toEqual(['▾ src/', '    x.ts', '  README.md'])
  expect(s.lists).toEqual(['/w', '/w/src'])
  await ui.unmount()
})

test('a file opens in the pane, and back shows the tree as it was with the file bold', async ($, on) => {
  const s = seat(on, W())
  const ui = await open($, s)
  await ui.press({ key: 't:/w/src' })
  await s.clock.settle()
  expect(await isBold(ui, /README/)).toBe(false)
  await ui.press({ key: 't:/w/README.md' })
  expect(await ui.find({ type: 'Text', text: /^Read me$/ })).toBeDefined()
  expect((await ui.find({ key: 'back' }))?.props.dimColor).toBe(false)
  await ui.press({ key: 'back' })
  expect(await rows(ui)).toEqual(['▾ src/', '    x.ts', '  README.md'])
  expect(await isBold(ui, /README\.md/)).toBe(true)
  expect(await isBold(ui, /x\.ts/)).toBe(false)
  expect(s.lists).toEqual(['/w', '/w/src'])
  await ui.unmount()
})

test('h shows hidden entries on a tree, and a file page has no h', async ($, on) => {
  const s = seat(on, W())
  const ui = await open($, s)
  await ui.press({ key: 'key-hidden' })
  expect(await rows(ui)).toEqual(['▸ src/', '  .env', '  README.md'])
  expect(await doc(ui)).not.toContain('hidden')
  await ui.press({ key: 't:/w/README.md' })
  expect(await ui.find({ key: 'key-hidden' })).toBeUndefined()
  expect(await ui.find({ key: 'key-raw' })).toBeDefined()
  await ui.unmount()
})

test('a big folder shows 300 entries, then 300 more', async ($, on) => {
  const disk: Disk = { '/w': null }
  for (let k = 0; k < 650; k++) disk[`/w/f${k}`] = 'x'
  const s = seat(on, disk)
  const ui = await open($, s)
  expect((await rows(ui)).length).toBe(300)
  expect((await ui.find({ key: 'more:/w' }))?.props.label).toBe('… 350 more')
  await ui.press({ key: 'more:/w' })
  expect((await rows(ui)).length).toBe(600)
  await ui.press({ key: 'more:/w' })
  expect((await rows(ui)).length).toBe(650)
  expect(s.lists).toEqual(['/w'])
  await ui.unmount()
})

test('links show what they lead to; a broken one is not a button', async ($, on) => {
  const s = seat(on, { ...W(), '/w/to-src': { to: '/w/src' }, '/w/to-file': { to: '/w/README.md' }, '/w/gone': { to: '/nowhere' } })
  const ui = await open($, s)
  expect(await rows(ui)).toEqual(['▸ src/', '▸ to-src/ ↪', '  README.md', '  to-file ↪'])
  expect((await ui.findAll({ type: 'Text', text: /^ 16 B$/ })).length).toBe(2)
  const dead = await ui.find({ type: 'Text', text: /gone/ })
  expect(dead?.text).toBe('  gone (broken link)')
  expect(dead?.props.dimColor).toBe(true)
  await ui.press({ key: 't:/w/to-src' })
  await s.clock.settle()
  expect(await ui.find({ key: 't:/w/to-src/x.ts' })).toBeDefined()
  await ui.unmount()
})

test('links are looked up at most 32 at a time', async ($, on) => {
  const disk: Disk = { '/w': null, '/w/a.md': 'x' }
  for (let k = 0; k < 100; k++) disk[`/w/l${k}`] = { to: '/w/a.md' }
  let now = 0, most = 0
  const s = seat(on, disk, { stat: async p => {
    if (!p.startsWith('/w/l')) return
    most = Math.max(most, ++now)
    await Promise.resolve()
    now--
  } })
  const ui = await open($, s)
  expect((await rows(ui)).length).toBe(101)
  expect(most).toBeGreaterThan(1)
  expect(most).toBeLessThanOrEqual(32)
  await ui.unmount()
})

test('a name with escapes and a line break is one clean line, and opens its own path', async ($, on) => {
  const name = '/w/a\u001b[31m\nb.md'
  const s = seat(on, { '/w': null, [name]: 'the odd one' })
  const ui = await open($, s)
  expect(await rows(ui)).toEqual(['  a b.md'])
  await ui.press({ key: `t:${name}` })
  expect(await doc(ui)).toContain('the odd one')
  await ui.unmount()
})

test('a name with nothing to show still draws, on every surface', async ($, on) => {
  const s = seat(on, { '/w': null, '/w/ ': 'blank', '/w/\u001b[31m': 'bare escape', '/w/\u200b': null })
  const ui = await open($, s)
  await ui.unmount()
  for (const surface of ['desktop', 'vscode', 'mobile', 'terminal']) {
    const each = await $.ui.mount({ ...PANE, surface } as Any)
    expect((await rows(each)).length).toBe(3)
    expect(await each.find({ key: 'footer' })).toBeDefined()
    if (surface === 'terminal') {
      await each.press({ key: 't:/w/ ' })
      expect(await doc(each)).toContain('blank')
    }
    await each.unmount()
  }
})

test('a long name is cut to its row, and every row stays one line', async ($, on) => {
  const s = seat(on, { '/w': null, [`/w/${'long'.repeat(60)}.md`]: 'x', [`/w/${'漢字'.repeat(60)}`]: null })
  const ui = await open($, s)
  // 60 columns, less the edge and the padding, less the size beside it.
  const [wide = '', long = ''] = await rows(ui)
  expect(wide.startsWith('▸ 漢字')).toBe(true)
  expect(wide.endsWith('…/')).toBe(true)
  expect(wide.length).toBeLessThanOrEqual(30)
  expect(long.endsWith('…')).toBe(true)
  expect(long.length).toBeLessThanOrEqual(56 - ' 1 B'.length)
  expect(long.length).toBeGreaterThan(45)
  await ui.unmount()
})

test('a folder that cannot be listed says so', async ($, on) => {
  const s = seat(on, W(), { list: p => { if (p === '/w/src') throw new Error('EACCES'); return undefined } })
  const ui = await open($, s)
  await ui.press({ key: 't:/w/src' })
  await s.clock.settle()
  expect(await ui.find({ type: 'Text', text: /^ {2}couldn't list this folder$/ })).toBeDefined()
  // Not asked again while nothing changed; opening it again tries once more.
  await s.clock.advance(9000)
  expect(s.lists).toEqual(['/w', '/w/src'])
  await ui.press({ key: 't:/w/src' })
  await ui.press({ key: 't:/w/src' })
  await s.clock.settle()
  expect(s.lists).toEqual(['/w', '/w/src', '/w/src'])
  await ui.unmount()
})

test('a folder that never answers says listing…, then that it took too long; a late answer still lands', async ($, on) => {
  let answer = () => {}
  const s = seat(on, W(), { list: () => new Promise<void>(done => { answer = done }) })
  const ui = await open($, s)
  expect(await ui.find({ type: 'Text', text: /^listing…$/ })).toBeDefined()
  await s.clock.advance(4900)
  expect(await ui.find({ type: 'Text', text: /^listing…$/ })).toBeDefined()
  await s.clock.advance(200)
  expect(await ui.find({ type: 'Text', text: /^couldn't list this folder \(took too long\)$/ })).toBeDefined()
  expect(s.lists).toEqual(['/w'])
  answer()
  await s.clock.settle()
  expect(await rows(ui)).toEqual(['▸ src/', '  README.md'])
  await ui.unmount()
})

test('a link that never answers does not hold its folder back', async ($, on) => {
  const s = seat(on, { ...W(), '/w/stuck': { to: '/w/README.md' } }, { stat: p => (p === '/w/stuck' ? new Promise<void>(() => {}) : undefined) })
  const ui = await open($, s)
  await s.clock.advance(5100)
  expect(await rows(ui)).toEqual(['▸ src/', '  README.md'])
  expect((await ui.find({ type: 'Text', text: /stuck/ }))?.props.dimColor).toBe(true)
  await ui.unmount()
})

test('an empty folder says empty', async ($, on) => {
  const s = seat(on, { '/w': null })
  const ui = await open($, s)
  expect(await ui.find({ type: 'Text', text: /^empty$/ })).toBeDefined()
  await ui.unmount()
})

test('the root deleted after opening keeps the pane up and says it cannot be listed', async ($, on) => {
  const disk = W()
  const s = seat(on, disk)
  const ui = await open($, s)
  for (const p of Object.keys(disk)) delete disk[p]
  await s.clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: /^couldn't list this folder$/ })).toBeDefined()
  expect(await ui.find({ key: 'toolbar' })).toBeDefined()
  // Back again, it is listed again.
  Object.assign(disk, W())
  await s.clock.advance(3000)
  expect(await rows(ui)).toEqual(['▸ src/', '  README.md'])
  await ui.unmount()
})

test('expanded folders a fresh module has not listed are listed without a press', async ($, on) => {
  const s = seat(on, W())
  // What an earlier copy of the module left in the session's state.
  const left: Record<string, unknown> = {
    viewed: { shape: 'viewed-1', value: { path: '/w', mtimeMs: 1, kind: 'dir' } },
    trees: { shape: 'trees-1', value: { showHidden: false, last: '/w', roots: { '/w': { open: ['/w/src'], more: {}, at: '/w/src/x.ts' } } } },
  }
  on('state.get', async (_, e, next) => {
    const got: Any = await next(e)
    return got.value.version === 0 && e.key in left ? { value: { value: left[e.key], version: 0 } } as Any : got
  })
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await s.clock.settle()
  expect(await rows(ui)).toEqual(['▾ src/', '    x.ts', '  README.md'])
  expect(await isBold(ui, /x\.ts/)).toBe(true)
  expect([...s.lists].sort()).toEqual(['/w', '/w/src'])
  await ui.unmount()
})

test('a changed folder alone is listed again after 3 s, its old rows staying until then', async ($, on) => {
  const disk = W()
  let hold: Promise<void> | undefined
  const s = seat(on, disk, { list: () => hold })
  const ui = await open($, s)
  await ui.press({ key: 't:/w/src' })
  await s.clock.settle()
  await s.clock.advance(6000)
  expect(s.lists).toEqual(['/w', '/w/src'])
  disk['/w/src/y.ts'] = 'y'
  s.mtimes['/w/src'] = 2
  let answer = () => {}
  hold = new Promise(done => { answer = done })
  await s.clock.advance(3000)
  expect(s.lists).toEqual(['/w', '/w/src', '/w/src'])
  expect(await rows(ui)).toEqual(['▾ src/', '    x.ts', '  README.md'])
  // Still out at the next look: not asked for twice.
  await s.clock.advance(3000)
  expect(s.lists.length).toBe(3)
  answer()
  await s.clock.settle()
  expect(await rows(ui)).toEqual(['▾ src/', '    x.ts', '    y.ts', '  README.md'])
  await ui.unmount()
})

test('the root changing is one new listing, not two, and a collapsed folder is left alone', async ($, on) => {
  const disk = W()
  const s = seat(on, disk)
  const ui = await open($, s)
  await ui.press({ key: 't:/w/src' })
  await s.clock.settle()
  await ui.press({ key: 't:/w/src' })
  disk['/w/new.md'] = 'n'
  s.mtimes['/w'] = 2
  s.mtimes['/w/src'] = 2
  await s.clock.advance(6000)
  expect(s.lists).toEqual(['/w', '/w/src', '/w'])
  expect(await rows(ui)).toEqual(['▸ src/', '  new.md', '  README.md'])
  // A file on screen: folders are not looked at.
  await ui.press({ key: 't:/w/new.md' })
  s.mtimes['/w'] = 3
  s.stats.length = 0
  await s.clock.advance(6000)
  expect(s.lists.length).toBe(3)
  expect(s.stats.includes('/w')).toBe(false)
  await ui.unmount()
})

test('a listing that lands after a collapse or after a file opened changes neither', async ($, on) => {
  let answer = () => {}
  const s = seat(on, W(), { list: p => (p === '/w/src' ? new Promise<void>(done => { answer = done }) : undefined) })
  const ui = await open($, s)
  await ui.press({ key: 't:/w/src' })
  await s.clock.settle()
  expect(await doc(ui)).toContain('listing…')
  await ui.press({ key: 't:/w/src' })
  await ui.press({ key: 't:/w/README.md' })
  answer()
  await s.clock.settle()
  expect(await ui.find({ type: 'Text', text: /^Read me$/ })).toBeDefined()
  await ui.press({ key: 'back' })
  expect(await rows(ui)).toEqual(['▸ src/', '  README.md'])
  expect(s.lists).toEqual(['/w', '/w/src'])
  await ui.unmount()
})

test('a folder can be bookmarked, and its bookmark opens the tree', async ($, on) => {
  const s = seat(on, W())
  const ui = await open($, s)
  await ui.press({ key: 'bookmark' })
  expect((await ui.find({ key: 'bookmark' }))?.props.label).toContain('★')
  await ui.press({ key: 't:/w/README.md' })
  await ui.press({ key: 'bm:/w' })
  expect(await rows(ui)).toEqual(['▸ src/', '  README.md'])
  expect(s.toasts).toEqual([])
  expect(s.titles.at(-1)).toBe('w')
  await ui.unmount()
})

test('/ and the home folder have a name in the bookmark list', async ($, on) => {
  const s = seat(on, { '/': null, '/home': null, '/home/u': null })
  const ui = await open($, s, '/')
  await ui.press({ key: 'bookmark' })
  await $.command.run({ command: 'view', args: '~', ...typed })
  await ui.press({ key: 'bookmark' })
  expect(String((await ui.find({ key: 'bm:/' }))?.props.label).trim()).toBe('/')
  expect(String((await ui.find({ key: 'bm:/home/u' }))?.props.label).trim()).toBe('~')
  await ui.unmount()
})

test('find closes on the way from a file to a folder', async ($, on) => {
  const s = seat(on, W())
  const ui = await open($, s)
  await ui.press({ key: 'bookmark' })
  await ui.press({ key: 't:/w/README.md' })
  await ui.press({ key: 'key-find' })
  await $.ui.input({ plugin: 'file-viewer', key: 'find-input', text: 'hello', kind: 'change' })
  await ui.press({ key: 'bm:/w' })
  expect(await ui.find({ key: 'find-input' })).toBeUndefined()
  // And stays closed on the way back, its text gone.
  await ui.press({ key: 'back' })
  expect(await ui.find({ key: 'find-input' })).toBeUndefined()
  await ui.press({ key: 'key-find' })
  expect((await ui.find({ key: 'find-input' }))?.props.value).toBe('')
  // Back to the folder by the arrow: closed there too.
  await ui.press({ key: 'forward' })
  await ui.press({ key: 'back' })
  expect(await ui.find({ key: 'find-input' })).toBeUndefined()
  await ui.unmount()
})

test('/view alone, --close and --full work on a folder', async ($, on) => {
  const s = seat(on, W())
  const ui = await open($, s)
  const run = async (args: string) => JSON.stringify(await $.command.run({ command: 'view', args, ...typed }))
  expect(await run('--close')).toContain('/view reopens /w')
  expect(await run('')).toContain('Showing /w ')
  expect(await run('--full')).toContain('fills the window')
  expect(s.titles.at(-1)).toBe('w')
  // A line or heading means nothing in a folder.
  expect(await run('/w:12')).not.toContain('at line')
  expect(await rows(ui)).toEqual(['▸ src/', '  README.md'])
  await ui.unmount()
})

test('a link in a document to a folder opens its tree', async ($, on) => {
  const s = seat(on, { ...W(), '/w/README.md': 'see [the code](src/) and [a part](src#x)' })
  const ui = await open($, s, '/w/README.md')
  for (const key of ['link:0:0', 'link:0:1']) {
    expect((await ui.find({ key }))?.props.label).toContain('↗')
    await ui.press({ key })
    await s.clock.settle()
    expect(await rows(ui)).toEqual(['  x.ts'])
    await ui.press({ key: 'back' })
  }
  expect(s.toasts).toEqual([])
  await ui.unmount()
})

test('a folder named like a file is still a tree', async ($, on) => {
  const s = seat(on, { '/n.md': null, '/n.md/a': 'x', '/n.mmd': null, '/n.mmd/b': 'x', '/n.zip': null, '/n.zip/c': 'x' })
  const ui = await open($, s, '/n.md')
  expect([await rows(ui), await ui.find({ key: 'outline' })]).toEqual([['  a'], undefined])
  for (const [path, row] of [['/n.mmd', '  b'], ['/n.zip', '  c']] as const) {
    await $.command.run({ command: 'view', args: path, ...typed })
    await s.clock.settle()
    expect(await rows(ui)).toEqual([row])
  }
  await ui.unmount()
})

test('a file Claude touched is marked', async ($, on) => {
  const s = seat(on, W())
  on('tool.call', () => ({ result: {} }) as Any)
  const ui = await open($, s)
  await $.tool.call({ tool: 'Read', file_path: '/w/README.md' } as Any)
  expect(await rows(ui)).toEqual(['▸ src/', '✎ README.md'])
  await ui.unmount()
})

test('the tree draws on every surface', async ($, on) => {
  const s = seat(on, W())
  await start($, '/w')
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface } as Any)
    await s.clock.settle()
    expect(await rows(ui)).toEqual(['▸ src/', '  README.md'])
    await ui.unmount()
  }
  expect(s.lists).toEqual(['/w'])
})

test('what is neither a file nor a folder is refused', async ($, on) => {
  const s = seat(on, { ...W(), '/w/sock': '' }, { socket: '/w/sock' })
  expect(await start($, '/w/sock')).toContain('Not a file: /w/sock')
  expect(s.lists).toEqual([])
})

test('a listing whose request never came back is asked for again after a second', async ($, on) => {
  const s = seat(on, W())
  await start($, '/w')
  // The clock stands still: the request waits, and the drawing itself never lists.
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-hidden' })
  expect(s.lists).toEqual([])
  await new Promise(r => (globalThis as Any).setTimeout(r, 1100))
  await ui.press({ key: 'key-hidden' })
  // Both requests come back now; the folder is listed once.
  await s.clock.settle()
  expect(s.lists).toEqual(['/w'])
  await ui.unmount()
})

test('cutCells cuts by columns, never through a character', () => {
  expect(cutCells('abcdef', 6)).toBe('abcdef')
  expect(cutCells('abcdef', 5)).toBe('abcd…')
  expect(cutCells('漢字漢字', 8)).toBe('漢字漢字')
  expect(cutCells('漢字漢字', 7)).toBe('漢字漢…')
  expect(cutCells('\u{1f600}\u{1f600}\u{1f600}', 5)).toBe('\u{1f600}\u{1f600}…')
  expect(cutCells('e\u0301'.repeat(40), 20).length).toBeLessThanOrEqual(20)
})

// The engine's `$`, as far as showFolder uses it: nothing presses it yet.
const desk = (disk: Disk) => {
  const state = new Map<string, { value: unknown; version: number }>()
  const lists: string[] = []
  let gate: Promise<void> | undefined
  const stat = async (p: string) => {
    if (!(p in disk)) throw new Error('ENOENT')
    return { kind: disk[p] === null ? 'dir' : 'file', size: 1, mtimeMs: 1, isLink: false }
  }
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
    fs: {
      stat, read: async () => '',
      list: async (p: string) => {
        lists.push(p)
        await gate
        return Object.keys(disk).filter(q => under(p, q)).map(q => ({ name: q.slice(q.lastIndexOf('/') + 1), kind: disk[q] === null ? 'dir' : 'file', size: 1, mtimeMs: 0, isLink: false }))
      },
    },
  } as Any
  const value = (key: string): Any => (state.get(key)?.value as Any)?.value
  return { $, lists, value, hold: (until: Promise<void> | undefined) => { gate = until } }
}

test('showFolder expands the way to an entry, lists what that needs, and shows the root', async () => {
  const disk: Disk = { '/s': null, '/s/a': null, '/s/a/b': null, '/s/a/b/x.ts': 'x', '/s/c': null }
  const { $, lists, value } = desk(disk)
  expect(await showFolder($, '/s', '/s/a/b/x.ts')).toBeUndefined()
  expect([...lists].sort()).toEqual(['/s', '/s/a', '/s/a/b'])
  expect(value('viewed')).toEqual({ path: '/s', mtimeMs: 1, kind: 'dir' })
  expect(value('trees')).toEqual({ showHidden: false, last: '/s', roots: { '/s': { open: ['/s/a', '/s/a/b'], more: {}, at: '/s/a/b/x.ts' } } })
  // All known: nothing to list. A file made since: its folder alone.
  await showFolder($, '/s', '/s/a/b/x.ts')
  expect(lists.length).toBe(3)
  disk['/s/a/new.ts'] = 'n'
  await showFolder($, '/s', '/s/a/new.ts')
  expect(lists.slice(3)).toEqual(['/s/a'])
  expect(await showFolder($, '/gone')).toBe('File not found: /gone')
})

test('showFolder does not pull the pane back when something else opened meanwhile', async () => {
  const { $, value, hold } = desk({ '/m': null, '/m/a': 'x', '/k': null })
  await showFolder($, '/k')
  let go = () => {}
  hold(new Promise(done => { go = done }))
  const slow = showFolder($, '/m', '/m/a')
  await Promise.resolve()
  hold(undefined)
  await showFolder($, '/k')
  go()
  expect(await slow).toBeUndefined()
  expect(value('viewed').path).toBe('/k')
})

test('two askers for one folder share a listing, and it never throws', async () => {
  const { $, lists } = desk({ '/t': null, '/t/a': 'x' })
  const [one, two] = await Promise.all([listFolder($, '/t'), listFolder($, '/t')])
  expect(lists).toEqual(['/t'])
  expect(one).toBe(two)
  expect(one.entries.map(e => e.name)).toEqual(['a'])
  expect((await listFolder($, '/none')).status).toBe('refused')
})

test('500 folders are kept listed, and every one expanded on screen', async () => {
  const dirs = Array.from({ length: 600 }, (_, k) => `/q/d${String(k).padStart(3, '0')}`)
  const disk: Disk = { '/q': null, '/other': null }
  for (const d of dirs) { disk[d] = null; disk[`${d}/x`] = 'x' }
  const { $, lists } = desk(disk)
  for (const d of dirs) await showFolder($, '/q', `${d}/x`)
  expect(lists.length).toBe(601)
  // On screen and expanded, all 601 stay: the oldest is still known.
  await showFolder($, '/q', `${dirs[0]}/x`)
  expect(lists.length).toBe(601)
  // Another folder on screen: the next listing lets the oldest go, down to 500.
  await showFolder($, '/other')
  await listFolder($, '/other')
  lists.length = 0
  await showFolder($, '/q', `${dirs[599]}/x`)
  expect(lists).toEqual(['/q'])
  await showFolder($, '/q', `${dirs[0]}/x`)
  expect(lists).toEqual(['/q', dirs[0]])
})

test('only the 20 trees shown last keep their state', async () => {
  const disk: Disk = {}
  for (let k = 0; k < 25; k++) disk[`/r${k}`] = null
  const { $, value } = desk(disk)
  for (let k = 0; k < 25; k++) await showFolder($, `/r${k}`)
  expect(Object.keys(value('trees').roots)).toEqual(Array.from({ length: 20 }, (_, k) => `/r${k + 5}`))
})

// Every string a drawing shows, and every element and string in it, as the engine counts them.
const weigh = (node: Any): { chars: number; nodes: number } => {
  if (typeof node === 'string') return { chars: node.length, nodes: 1 }
  if (!node || typeof node !== 'object') return { chars: 0, nodes: 0 }
  const own = String(node.props?.label ?? '').length + (node.type === 'Box' ? String(node.props?.key ?? '').length : 0)
  return (node.children ?? []).reduce((a: Any, c: Any) => { const w = weigh(c); return { chars: a.chars + w.chars, nodes: a.nodes + w.nodes } }, { chars: own, nodes: 1 })
}

for (const [what, name] of [['long', 'a-rather-long-file-name-that-takes-its-whole-row-'], ['emoji', '\u{1f600}'.repeat(24)], ['short', 'f']] as const) {
  test(`a tree of 2,000 ${what} names stays inside the drawing limits`, async ($, on) => {
    const deep = `/w${'/some-folder'.repeat(12)}`
    const disk: Disk = { [deep]: null }
    for (let k = 0; k < 2500; k++) disk[`${deep}/${name}${k}`] = 'x'
    const s = seat(on, disk)
    const ui = await open($, s, deep)
    for (let k = 0; k < 8; k++) if (await ui.find({ key: `more:${deep}` })) await ui.press({ key: `more:${deep}` })
    const drawn = await ui.drawn()
    const { chars, nodes } = weigh(drawn)
    expect(JSON.stringify(drawn).includes('not drawn')).toBe(false)
    expect(chars).toBeLessThan(90_000)
    expect(nodes).toBeLessThan(20_000)
    expect((await rows(ui)).length).toBeGreaterThan(900)
    expect(await doc(ui)).toContain('… folded to fit; collapse something')
    expect(await ui.find({ key: 'footer' })).toBeDefined()
    await ui.unmount()
  })
}
