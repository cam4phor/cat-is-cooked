import { columnWidths, formatSize, formatTime, resolvePath } from '../hooks/register'
import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'file-viewer', component: 'Pane', requestId: 'file-viewer',
  props: { title: 'a.md', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

// What the engine stamps on a typed command: the person's Enter, in a fullscreen terminal.
const typed = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

test('the pane draws the viewed markdown file', async ($, on) => {
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: '# Hello report' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ran = await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  expect(JSON.stringify(ran)).toContain('Showing /x/a.md')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const md = await ui.find({ type: 'Markdown' })
    expect(md?.text ?? JSON.stringify(md)).toContain('Hello report')
    await ui.unmount()
  }
})

test('a wide table draws as wrapped columns that fit the pane', async ($, on) => {
  const wide = '| Q | Meaning | How |\n|---|---|---|\n| **Fire** | Did Claude actually use a skill at all in this run? | Skill tool calls in the transcript |'
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: '# Title\n\n' + wide + '\n\nafter' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^Fire$/ }))?.text).toBe('Fire')
    expect((await ui.find({ type: 'Text', text: /actually use a skill/ }))?.text).toContain('Did Claude')
    expect((await ui.find({ type: 'Markdown', text: /after/ }))?.text).toContain('after')
    await ui.unmount()
  }
})

test('column widths fit the room and keep a floor', async () => {
  expect(columnWidths([5, 10], 40)).toEqual([5, 10])
  const w = columnWidths([8, 53, 34], 58)!
  expect(w.reduce((a, b) => a + b, 0) + 6).toBeLessThanOrEqual(58)
  expect(Math.min(...w)).toBeGreaterThanOrEqual(8)
  expect(columnWidths([40, 40, 40, 40], 20)).toBeNull()
})

test('relative, ~, @ and quoted paths resolve to absolute ones', async ($, on) => {
  expect(resolvePath('notes/plan.md', '/work', undefined)).toBe('/work/notes/plan.md')
  expect(resolvePath('./a/../b.md', '/work', undefined)).toBe('/work/b.md')
  expect(resolvePath('~/a.md', '/work', '/home/u')).toBe('/home/u/a.md')
  expect(resolvePath('@docs/a.md', '/work', undefined)).toBe('/work/docs/a.md')
  expect(resolvePath('"/x/My Notes/a b.md"', '/work', undefined)).toBe('/x/My Notes/a b.md')
  expect(resolvePath('@"My Notes/a.md"', '/work', undefined)).toBe('/work/My Notes/a.md')
  expect(resolvePath('My\\ Notes/a.md', '/work', undefined)).toBe('/work/My Notes/a.md')
  expect(resolvePath('  ', '/work', undefined)).toBe('')

  const statted: string[] = []
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', () => ({ value: '/home/u' }))
  on('fs.stat', (_, e) => { statted.push(e.path); return { value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } } })
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  expect(JSON.stringify(await $.command.run({ command: 'view', args: 'docs/a.md', ...typed }))).toContain('Showing /work/docs/a.md')
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '~/b.md', ...typed }))).toContain('Showing /home/u/b.md')
  expect(statted).toEqual(['/work/docs/a.md', '/home/u/b.md'])
})

test('/view --close closes the pane and /view reopens the last file', async ($, on) => {
  const closed: string[] = []
  let opens = 0
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => { opens++; return { value: { isPlaced: true } } })
  on('ui.close', (_, e) => { closed.push(e.id); return { value: undefined } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const shut = await $.command.run({ command: 'view', args: '--close', ...typed })
  expect(closed).toEqual(['file-viewer'])
  expect(JSON.stringify(shut)).toContain('/view reopens /x/a.md')
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '', ...typed }))).toContain('Showing /x/a.md')
  expect(opens).toBe(2)
})

test('an image or binary file shows a message, not its bytes', async ($, on) => {
  const reads: string[] = []
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } }))
  on('fs.read', (_, e) => { reads.push(e.path); return { value: 'ELF\u0000\u0001\u0002' } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const path of ['/x/shot.png', '/x/tool']) {
    await $.command.run({ command: 'view', args: path, ...typed })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect((await ui.find({ type: 'Text', text: /binary file/ }))?.text).toContain(path)
    expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
    await ui.unmount()
  }
  expect(reads).toEqual(['/x/tool'])
})

test('a file too long to draw shows its last whole lines', async ($, on) => {
  const ranges: Array<[number | undefined, number | undefined]> = []
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 200000, mtimeMs: 1, isLink: false } }))
  on('fs.read', (_, e) => { ranges.push([e.offset, e.length]); return { value: 'half a line\nline 1\nthe newest line' } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/big.log', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(ranges).toEqual([[105000, 95000]])
  const md = (await ui.find({ type: 'Markdown' }))?.text ?? ''
  expect(md).toContain('the newest line')
  expect(md).not.toContain('half a line')
  expect((await ui.find({ type: 'Text', text: /showing the last/ }))?.text).toContain('92.8 KB of 195.3 KB')
  expect((await ui.find({ type: 'Text', text: /modified/ }))?.text).toContain('· 22 characters shown ·')
  await ui.unmount()
})

test('a footer gives the file size and when it was last modified', async ($, on) => {
  expect(formatTime(new Date(2026, 0, 2, 3, 4, 5).getTime())).toBe('2026-01-02 03:04:05')
  expect(formatSize(10)).toBe('10 B')
  expect(formatSize(2048)).toBe('2.0 KB')
  expect(formatSize(3 * 1024 * 1024)).toBe('3.0 MB')

  const mtimeMs = new Date(2026, 4, 6, 7, 8, 9).getTime()
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 2048, mtimeMs, isLink: false } }))
  on('fs.read', () => ({ value: 'const a = 1' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const path of ['/x/a.md', '/x/a.ts']) {
    await $.command.run({ command: 'view', args: path, ...typed })
    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect((await ui.find({ type: 'Text', text: /modified/ }))?.text).toBe('2.0 KB · 11 characters · modified 2026-05-06 07:08:09')
      await ui.unmount()
    }
  }
})

test('a click on a table cell copies just that cell and says so', async ($, on) => {
  const wide = '| Q | Meaning |\n|---|---|\n| **Fire** | Did Claude actually use a skill at all in this run? |\n| Keep | `x` stays |'
  const copied: string[] = []
  const toasts: string[] = []
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: wide }))
  on('ui.copy', (_, e) => { copied.push(e.text); return { value: { isCopied: true } } })
  on('ui.toast', (_, e) => { toasts.push(e.text); return { value: undefined } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // The table still reads as a table: the header and the cell text are drawn as text.
    expect((await ui.find({ type: 'Text', text: /^Meaning$/ }))?.text).toBe('Meaning')
    await ui.press({ key: 'cell:0:0:1' })
    await ui.press({ key: 'cell:0:1:1' })
    await ui.unmount()
  }
  expect(copied).toEqual(['Did Claude actually use a skill at all in this run?', 'x stays', 'Did Claude actually use a skill at all in this run?', 'x stays'])
  expect(toasts[0]).toBe('Copied: Did Claude actually use a skill at all…')
  expect(toasts[1]).toBe('Copied: x stays')
})

test('the footer counts the characters', async ($, on) => {
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 2048, mtimeMs: new Date(2026, 4, 6, 7, 8, 9).getTime(), isLink: false } }))
  on('fs.read', () => ({ value: 'é'.repeat(1234) }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /modified/ }))?.text).toBe('2.0 KB · 1,234 characters · modified 2026-05-06 07:08:09')
  await ui.unmount()
})
