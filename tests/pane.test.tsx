import { blockText, inlineRuns, proseBlocks, groupTargets, openHistory, anchorLine, calloutOf, memoryPage, tilde, VERSION, around, asText, blockIndex, groupReplies, linksIn, slug, splitTarget, targetsIn, changesSince, columnWidths, cutLeft, findLines, formatSize, formatTime, resolvePath, sectionEnd, segments, shortTokens, isInBookmarkList } from '../hooks/register'
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { drawMermaid, isCached, setCacheLimit } from '../hooks/mermaid'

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
    // A heading is drawn as its own coloured line.
    expect((await ui.find({ type: 'Text', text: /Hello report/ }))?.text).toBe('Hello report')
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
    expect((await ui.find({ key: 'blk:2:0' }))?.text).toBe('after')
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
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '~/b.md', ...typed }))).toContain('Showing ~/b.md')
  expect([...new Set(statted)]).toEqual(['/work/docs/a.md', '/home/u/b.md'])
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

test('an unknown --option is named, not looked for as a file', async ($, on) => {
  const statted: string[] = []
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/work' }))
  on('fs.stat', (_, e) => { statted.push(e.path); return { value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } } })
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const out = JSON.stringify(await $.command.run({ command: 'view', args: '--histroy', ...typed }))
  expect(out).toContain('Unknown option --histroy')
  expect(out).toContain('/view --help')
  expect(statted.filter(p => p.endsWith('--histroy'))).toEqual([])
})

test('a binary file shows a message, not its bytes', async ($, on) => {
  const reads: string[] = []
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } }))
  on('fs.read', (_, e) => { reads.push(e.path); return { value: 'ELF\u0000\u0001\u0002' } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const path of ['/x/app.zip', '/x/tool']) {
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
  const md = (await ui.find({ key: 'doc' }))?.text ?? ''
  expect(md).toContain('the newest line')
  // Only the end is shown, so its lines are not numbered as if it were the start.
  expect((await ui.find({ type: 'Code' }))?.props.startLine).toBeUndefined()
  expect(md).not.toContain('half a line')
  expect((await ui.find({ type: 'Text', text: /showing the last/ }))?.text).toContain('92.8 KB of 195.3 KB')
  expect((await ui.find({ type: 'Text', text: /modified/ }))?.text).toMatch(/· 22 characters shown · ~[\d,]{5,} tokens ·/)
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
      expect((await ui.find({ type: 'Text', text: /modified/ }))?.text).toBe('2.0 KB · 11 characters · ~3 tokens · modified 2026-05-06 07:08:09')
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

// What a test's clicks copied, and what the pane said about it.
const clipboard = (on: On) => {
  const copied: string[] = []
  const toasts: string[] = []
  on('ui.copy', (_, e) => { copied.push(e.text); return { value: { isCopied: true } } })
  on('ui.toast', (_, e) => { toasts.push(String(e.text)); return { value: undefined } })
  return { copied, toasts }
}
// Prose as drawn: a click-to-copy block, or Markdown where the pane leaves it so.
type Finds = { find: (q: { type: string; text: RegExp }) => Promise<{ text: string; props: Record<string, unknown> } | undefined> }
const prose = async (ui: Finds, text: RegExp) => (await ui.find({ type: 'Button', text })) ?? (await ui.find({ type: 'Markdown', text }))
// The keys of the click-to-copy blocks drawn.
const blockKeys = async (ui: { findAll: (q: { type: string }) => Promise<{ key: string | undefined }[]> }) =>
  (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '').filter(k => k.startsWith('blk:'))

test('plain text starts a new line after a closing fence, quoted or not', () => {
  expect(asText('> ```\n>   File "a.py", line 3\n> ```\n> can you fix it?')).toBe('  File "a.py", line 3\ncan you fix it?')
  expect(asText('```\ncode\n```\nafter')).toBe('code\nafter')
})

test('plain text keeps > inside fenced code', () => {
  expect(asText('```\n>>> print(1)\necho hi > out.txt\n```')).toBe('>>> print(1)\necho hi > out.txt')
  expect(asText('```\n> out.txt\n```')).toBe('> out.txt')
  // Code in a quote loses the quote's own mark only.
  expect(asText('> ```\n> >>> x\n> ```')).toBe('>>> x')
})

test('task items draw and copy with their boxes', async ($, on) => {
  expect(blockText(proseBlocks('- [ ] x')[0]!)).toBe('☐ x')
  expect(blockText(proseBlocks('> - [x] y')[0]!)).toBe('- ☑ y')
  seat(on, { '/x/a.md': '- [ ] x\n- [x] y\n\n> - [ ] quoted\n\n> [!NOTE]\n> - [X] noted' })
  const { copied } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const key of ['blk:0:0', 'blk:0:1', 'blk:1:0', 'blk:2:0']) await ui.press({ key })
  expect(copied).toEqual(['☐ x', '☑ y', '- ☐ quoted', '- ☑ noted'])
  const doc = (await ui.find({ key: 'doc' }))?.text ?? ''
  for (const shown of ['☐ x', '☑ y', '☐ quoted', '☑ noted']) expect(doc).toContain(shown)
  expect(doc).not.toContain('[ ]')
  await ui.unmount()
})

test('prose splits into paragraphs, list items and quotes, and each copies as plain text', () => {
  const blocks = proseBlocks('Intro line\nsecond line\n- one\n  more of one\n  - one a\n\n  one again\n- two\n> said\nlazily\n\nafter\n\n    code\n***\nTitle\n===')
  expect(blocks.map(b => [b.kind, b.start, b.end])).toEqual([
    ['para', 0, 2], ['item', 2, 7], ['item', 7, 8], ['quote', 8, 10], ['para', 11, 12], ['raw', 13, 14], ['raw', 14, 15], ['raw', 15, 17],
  ])
  expect(blocks.map(b => blockText(b))).toEqual([
    'Intro line\nsecond line', 'one\nmore of one\n  - one a\n\none again', 'two', 'said\nlazily', 'after', '    code', '***', 'Title\n===',
  ])
  expect(inlineRuns('a **b *c* d** `d*e*` ~~f~~ [g](h.md) ![i](j.png) \\*k\\* _l_ snake_case_name')).toEqual([
    { text: 'a ' }, { text: 'b ', bold: true }, { text: 'c', bold: true, italic: true }, { text: ' d', bold: true }, { text: ' ' }, { text: 'd*e*', code: true }, { text: ' ' },
    { text: 'f', strike: true }, { text: ' ' }, { text: 'g', link: true, href: 'h.md' }, { text: ' ' }, { text: 'i', link: true, href: 'j.png' }, { text: ' *k* ' }, { text: 'l', italic: true },
    { text: ' snake_case_name' },
  ])
})

test('a click on a paragraph copies it as plain text', async ($, on) => {
  seat(on, { '/x/a.md': 'Hello **world** and `x`' })
  const { copied, toasts } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // Drawn by the pane, the marks gone and their styles kept.
    expect((await ui.find({ type: 'Text', text: /^world$/ }))?.props.bold).toBe(true)
    expect((await ui.find({ type: 'Text', text: /^x$/ }))?.props.color).toBe('permission')
    expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
    await ui.press({ key: 'blk:0:0' })
    await ui.unmount()
  }
  expect(copied).toEqual(['Hello world and x', 'Hello world and x'])
  expect(toasts).toEqual(['Copied: Hello world and x', 'Copied: Hello world and x'])
})

test('a copy is the text as drawn: code, escapes, strikes, hard breaks and links', async ($, on) => {
  const paras = ['Run `__init__.py` now', 'Use `**/*.ts`', 'the `**` operator', 'escaped \\*not em\\*', '~~gone~~',
    'line one\\\nline two', 'see [label](https://x.y/a_(b)) here']
  seat(on, { '/x/a.md': paras.join('\n\n') })
  const { copied } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (let n = 0; n < paras.length; n++) await ui.press({ key: `blk:${n}:0` })
  expect(copied).toEqual(['Run __init__.py now', 'Use **/*.ts', 'the ** operator', 'escaped *not em*', 'gone',
    'line one\nline two', 'see label (https://x.y/a_(b)) here'])
  // The drawing says the same, the URL aside.
  expect((await ui.find({ key: 'blk:5:0' }))?.text).toBe('line one\nline two')
  expect((await ui.findAll({ type: 'Text', text: /^label$/ })).some(t => t.props.underline === true)).toBe(true)
  expect((await ui.find({ key: 'blk:6:0' }))?.text).toBe('see label here')
  await ui.unmount()
})

test('a callout containing a fence stays Markdown', async ($, on) => {
  seat(on, { '/x/a.md': '> [!NOTE]\n> run:\n> ```\n>   x = 1\n> ```\n\n> said\n> # loud\n\n> | a |\n> |---|' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // No blocks: the callout with code, and quotes holding a heading or a table, draw as in 0.9.0.
  expect(await blockKeys(ui)).toEqual([])
  expect((await ui.find({ type: 'Markdown', text: /x = 1/ }))?.text).toBe('run:\n```\n  x = 1\n```')
  expect((await ui.find({ type: 'Markdown', text: /loud/ }))?.text).toBe('> said\n> # loud')
  await ui.unmount()
})

test('a list nested past six levels is drawn as Markdown', async ($, on) => {
  const deep = Array.from({ length: 9 }, (_, k) => `${'  '.repeat(k)}- level ${k}`).join('\n')
  seat(on, { '/x/a.md': `${deep}\n- shallow` })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await blockKeys(ui)).toEqual(['blk:0:1'])
  expect((await ui.find({ type: 'Markdown', text: /level 8/ }))?.text).toBe(deep)
  await ui.unmount()
})

// Every element and string in a drawn tree, as the engine counts toward its 20,000.
const nodeCount = (node: unknown): number =>
  typeof node === 'string' ? 1
  : node && typeof node === 'object' ? 1 + ((node as { children?: unknown[] }).children ?? []).reduce((a: number, c) => a + nodeCount(c), 0)
  : 0

test('a table that takes most of the nodes leaves cards only the rest', async ($, on) => {
  // About 12,000 nodes of table from about 13 KB of source, and items that, given the cards'
  // whole share, would pass 20,000 nodes; the characters stay inside the limit.
  const table = ['| A | B | C | D |', '|---|---|---|---|', ...Array.from({ length: 600 }, (_, k) => `| a${k} | b | c | d |`)].join('\n')
  const items = Array.from({ length: 3000 }, (_, k) => `- ${k % 10}`).join('\n')
  seat(on, { '/x/a.md': `${table}\n\n${items}` })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'doc' })).toBeDefined()
  const tree = await ui.drawn()
  expect(JSON.stringify(tree).includes('not drawn')).toBe(false)
  expect(nodeCount(tree)).toBeLessThan(20000)
  expect((await blockKeys(ui)).length).toBeGreaterThan(0)   // cards still get what is left
  await ui.unmount()
})

test('a big table and many short items stay drawn', async ($, on) => {
  const table = ['| A | B | C | D |', '|---|---|---|---|', ...Array.from({ length: 600 }, (_, k) => `| a${k} | b | c | d |`)].join('\n')
  const items = Array.from({ length: 17500 }, (_, k) => `- ${k % 10}`).join('\n')
  seat(on, { '/x/a.md': `${table}\n\n${items}` })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // The pane draws (0.9.0 already ran past the character limit here; cards add nothing).
  expect(await ui.find({ key: 'doc' })).toBeDefined()
  expect(await ui.find({ key: 'cell:0:599:0' })).toBeDefined()
  expect(await blockKeys(ui)).toEqual([])
  await ui.unmount()
})

test('a click on a list item copies that item only', async ($, on) => {
  seat(on, { '/x/a.md': '- one\n- two *is* [here](https://x.y/two)\n- three' })
  const { copied, toasts } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await blockKeys(ui)).toEqual(['blk:0:0', 'blk:0:1', 'blk:0:2'])
    expect((await ui.find({ type: 'Text', text: /^is$/ }))?.props.italic).toBe(true)
    expect((await ui.find({ type: 'Text', text: /^here$/ }))?.props.underline).toBe(true)
    await ui.press({ key: 'blk:0:1' })
    await ui.unmount()
  }
  expect(copied).toEqual(['two is here (https://x.y/two)', 'two is here (https://x.y/two)'])
  expect(toasts[0]).toBe('Copied: two is here (https://x.y/two)')
})

test('a list item copies its sub-items with it, indented', async ($, on) => {
  seat(on, { '/x/a.md': '1. one\n2. two\n   - two a\n     still a\n   - two b\n     1. deeper\n3. three' })
  const { copied } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await blockKeys(ui)).toEqual(['blk:0:0', 'blk:0:1', 'blk:0:2'])
  await ui.press({ key: 'blk:0:1' })
  await ui.press({ key: 'blk:0:2' })
  expect(copied).toEqual(['two\n  - two a\n    still a\n  - two b\n    1. deeper', 'three'])
  // The numbers and bullets are drawn, each level further in.
  expect(await ui.find({ type: 'Text', text: /^2\. $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^- $/ })).toBeDefined()
  await ui.unmount()
})

test('a quote copies without its marks', async ($, on) => {
  seat(on, { '/x/a.md': 'Before.\n\n> quoted **text**\n> more\n>\n> next\n\nAfter.' })
  const { copied } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await blockKeys(ui)).toEqual(['blk:0:0', 'blk:1:0', 'blk:2:0'])
    // A dim bar where the ">" was.
    expect((await ui.findAll({ type: 'Text', text: /^▎ $/ })).map(t => t.props.dimColor)).toEqual([true, true, true, true])
    await ui.press({ key: 'blk:1:0' })
    await ui.unmount()
  }
  // A ">" line alone parts two paragraphs of the quote.
  expect(copied).toEqual(['quoted text\nmore\n\nnext', 'quoted text\nmore\n\nnext'])
})

test('a callout copies its body as one block', async ($, on) => {
  seat(on, { '/x/a.md': '> [!NOTE]\n> Keep **this**.\n>\n> - and this' })
  const { copied } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^ℹ Note$/ })).toBeDefined()
  expect(await blockKeys(ui)).toEqual(['blk:0:0'])
  await ui.press({ key: 'blk:0:0' })
  expect(copied).toEqual(['Keep this.\n\n- and this'])
  await ui.unmount()
})

test('the text buttons are gone when click to copy is on', async ($, on) => {
  seat(on, { '/x/a.md': DOC })
  on('session.messages', () => ({ value: MESSAGES }) as never)
  on('session.cwd', () => ({ value: '/w' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'sec-copy:2' })).toBeDefined()
  expect(await ui.find({ key: 'sec-ask:2' })).toBeDefined()
  expect((await ui.findAll({ type: 'Button' })).filter(b => (b.key ?? '').startsWith('sec-text:'))).toEqual([])
  await $.command.run({ command: 'view', args: '--reply', ...typed })
  expect(await ui.find({ key: 'reply-md' })).toBeDefined()
  expect(await ui.find({ key: 'reply-text' })).toBeUndefined()
  expect((await blockKeys(ui)).length).toBeGreaterThan(0)
  await ui.unmount()
})

test('with click to copy off the pane is as before', { options: { clickToCopy: false } }, async ($, on) => {
  seat(on, { '/x/a.md': `${DOC}\n\n- a\n- b\n\n> quote` })
  on('session.messages', () => ({ value: MESSAGES }) as never)
  on('session.cwd', () => ({ value: '/w' }))
  const { copied } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: 'sec-text:2' })).toBeDefined()
    expect(await blockKeys(ui)).toEqual([])
    expect((await ui.find({ type: 'Markdown', text: /intro needle/ }))?.text).toBe('intro needle')
    expect((await ui.find({ type: 'Markdown', text: /- a/ }))?.text).toBe('- a\n- b')
    expect((await ui.find({ type: 'Markdown', text: /quote/ }))?.text).toBe('> quote')
    await ui.unmount()
  }
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'sec-text:2' })
  expect(copied).toEqual(['Steps\n\nfirst\n\nsecond needle'])
  await $.command.run({ command: 'view', args: '--reply', ...typed })
  expect(await ui.find({ key: 'reply-text' })).toBeDefined()
  expect(await blockKeys(ui)).toEqual([])
  await ui.unmount()
})

test('code blocks and tables are not click targets', async ($, on) => {
  seat(on, { '/x/a.md': '---\ntitle: T\n---\n\n# Head\n\ntext\n\n    indented code\n\n```sh\nnpm test\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n---' })
  const { copied } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // Only the paragraph: the front matter, heading, code, table and rule are not blocks.
    expect(await blockKeys(ui)).toEqual(['blk:2:0'])
    expect((await ui.find({ key: 'raw:2:1' }))?.text).toBe('    indented code')
    expect((await ui.find({ type: 'Markdown', text: /npm test/ }))?.text).toBe('```sh\nnpm test\n```')
    expect(await ui.find({ type: 'Markdown', text: /^---$/ })).toBeDefined()
    expect(await ui.find({ key: 'code:0' })).toBeDefined()
    await ui.press({ key: 'cell:4:0:0' })
    await ui.unmount()
  }
  expect(copied).toEqual(['1', '1'])
})

test('a surface that draws a card as its label alone keeps the Markdown', async ($, on) => {
  seat(on, { '/x/a.md': 'Hello **world**\n\n## Part\n\nmore' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await blockKeys(ui)).toEqual([])
    expect((await ui.find({ type: 'Markdown', text: /world/ }))?.text).toBe('Hello **world**')
    await ui.unmount()
  }
})

test('a long file of short items stays inside the drawing limits', async ($, on) => {
  const doc = Array.from({ length: 9000 }, (_, k) => `- ${k % 10}`).join('\n')
  seat(on, { '/x/a.md': `# Many\n\n${doc}\n\nlast **line**` })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // Drawn, nothing cut: the first items are blocks, the rest is Markdown as before.
  expect(JSON.stringify(await ui.drawn())).not.toContain('not drawn')
  expect(await ui.find({ key: 'blk:1:0' })).toBeDefined()
  expect(await ui.find({ key: 'blk:1:8999' })).toBeUndefined()
  expect((await ui.find({ type: 'Markdown', text: /^- \d\n/ }))?.text).toMatch(/- 9$/)
  expect((await ui.find({ key: 'doc' }))?.text).toContain('last')
  await ui.unmount()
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
  expect((await ui.find({ type: 'Text', text: /modified/ }))?.text).toBe('2.0 KB · 1,234 characters · ~309 tokens · modified 2026-05-06 07:08:09')
  await ui.unmount()
})

const seat = (on: On, files: Record<string, string>) => {
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', (_, e) => {
    if (!(e.path in files)) throw new Error(`stat ${e.path} failed: ENOENT`)
    return { value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } }
  })
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))
}

test('headings are coloured by level, and a # inside a code fence is not a heading', async ($, on) => {
  seat(on, { '/x/a.md': '# One\n\ntext\n\n## Two\n\n```sh\n# not a heading\n```\n\n### Three\n\n#### Four' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const colour = async (t: RegExp) => (await ui.find({ type: 'Text', text: t }))?.props.color
    expect(await colour(/^One$/)).toBe('claude')
    expect(await colour(/^Two$/)).toBe('suggestion')
    expect(await colour(/^Three$/)).toBe('success')
    expect((await ui.find({ type: 'Text', text: /^Four$/ }))?.props.bold).toBe(true)
    expect(await ui.find({ type: 'Text', text: /not a heading/ })).toBeUndefined()
    expect((await ui.find({ type: 'Markdown', text: /# not a heading/ }))?.text).toContain('```sh')
    await ui.unmount()
  }
})

test('the bookmark list opens and closes with its button, or a move to anything else', async ($, on) => {
  on('store.get', (_, e) => ({ value: e.key === 'bookmarks' ? ['/x/b.md'] : undefined }))
  seat(on, { '/x/a.md': '# A file', '/x/b.md': '# B' })
  on('ui.copy', () => ({ value: { isCopied: true } }))
  on('ui.toast', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const shown = async () => (await ui.find({ key: 'bm-list' }))?.props.display
  // Shut, and no hover reveals it: a hover kept it open after the second click.
  expect(await shown()).toBe('none')
  expect((await ui.find({ key: 'bm-list' }))?.props.hover).toBeUndefined()
  await ui.press({ key: 'bookmarks' })
  expect(await shown()).toBe('flex')
  await ui.press({ key: 'bookmarks' })
  expect(await shown()).toBe('none')
  // The person's move to anything else closes it (a hook the kit can't raise: checked live);
  // these are the list's own elements, which don't.
  // A copy (a click on text is one) closes it too.
  await ui.press({ key: 'bookmarks' })
  expect(await shown()).toBe('flex')
  await ui.press({ key: 'copy-path' })
  expect(await shown()).toBe('none')
  // So does any other button of the top row, as it does its own work.
  await ui.press({ key: 'bookmarks' })
  await ui.press({ key: 'help' })
  expect(await shown()).toBe('none')
  expect(await ui.find({ key: 'help-list' })).toBeDefined()
  await ui.press({ key: 'help' })
  for (const el of ['bookmarks', 'key-bookmarks', 'bookmark', 'key-bookmark', 'bm:/x/b.md', 'recent:/x/c.md']) expect(isInBookmarkList(el)).toBe(true)
  for (const el of ['find', 'back', 'outline', 'blk:3:0', undefined]) expect(isInBookmarkList(el)).toBe(false)
  await ui.unmount()
})

test('bookmarks: a star toggles the current file, the list opens one', async ($, on) => {
  // What an earlier session saved, and what this one saves.
  const saved: unknown[] = []
  let kept: unknown = ['/x/docs/plan.md', '/y/docs/plan.md']
  on('store.get', (_, e) => ({ value: e.key === 'bookmarks' ? kept : undefined }))
  on('store.set', (_, e) => { if (e.key === 'bookmarks') { kept = e.value; saved.push(e.value) } return { value: undefined } })
  seat(on, { '/x/a.md': '# A file', '/x/docs/plan.md': '# Plan X', '/y/docs/plan.md': '# Plan Y' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // The list is drawn shut until the bookmark button opens it.
    expect((await ui.find({ key: 'bm-icon' }))).toBeDefined()
    expect((await ui.find({ key: 'bm-list' }))?.props.display).toBe('none')
    // Same file names in two folders read apart by their folder; each entry bolds on hover.
    const first = await ui.find({ key: 'bm:/x/docs/plan.md' })
    expect(String(first?.props.label).trimEnd()).toBe('x/…/plan.md')
    expect(first?.props.hotkey).toBe('1')
    expect(String((await ui.find({ key: 'bm:/y/docs/plan.md' }))?.props.label).trimEnd()).toBe('y/…/plan.md')
    expect((await ui.find({ key: 'bookmark' }))?.props.label).toBe('  ☆  ')
    await ui.unmount()
  }
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ key: 'key-bookmark' }))?.props.hotkey).toBe('b')
  await ui.press({ key: 'bookmark' })
  expect(saved.at(-1)).toEqual(['/x/docs/plan.md', '/y/docs/plan.md', '/x/a.md'])
  await ui.unmount()
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ key: 'bookmark' }))?.props.label).toBe('  ★  ')
  // A click on the icon (or l) pins the list open; picking one opens it and closes the list.
  await ui.press({ key: 'bookmarks' })
  await ui.unmount()
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ key: 'bm-list' }))?.props.display).toBe('flex')
  await ui.press({ key: 'bm:/y/docs/plan.md' })
  await ui.unmount()
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^Plan/ }))?.text).toBe('Plan Y')
  expect((await ui.find({ key: 'bm-list' }))?.props.display).toBe('none')
  await ui.press({ key: 'bookmark' })
  expect(saved.at(-1)).toEqual(['/x/docs/plan.md', '/x/a.md'])
  await ui.unmount()
  // /view --bookmark toggles the current file as well.
  const said = await $.command.run({ command: 'view', args: '--bookmark', ...typed })
  expect(JSON.stringify(said)).toContain('Bookmarked /y/docs/plan.md')
})

test('every action has a key, and ? shows them', async ($, on) => {
  const closed: string[] = []
  on('ui.close', (_, e) => { closed.push(e.id); return { value: undefined } })
  seat(on, { '/x/a.md': '# A file' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const keys: Record<string, string> = { 'key-bookmark': 'b', 'key-bookmarks': 'l', 'key-help': '?', close: 'q' }
  for (const [key, hotkey] of Object.entries(keys)) expect((await ui.find({ key }))?.props.hotkey).toBe(hotkey)
  await ui.press({ key: 'help' })
  await ui.unmount()
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const help = (await ui.find({ key: 'help-list' }))?.text ?? ''
  for (const word of ['b', 'l', '1-9', 'q', 'Tab', 'Enter', 'arrows', 'Home', 'End']) expect(help).toContain(word)
  await ui.press({ key: 'close' })
  expect(closed).toEqual(['file-viewer'])
  await ui.unmount()
})

test('a long path is cut from the left so the controls keep their place', async ($, on) => {
  expect(cutLeft('/a/very/long/path/to/the/file.md', 16)).toBe('…/to/the/file.md')
  expect(cutLeft('/short.md', 16)).toBe('/short.md')
  const long = '/x/' + 'folder/'.repeat(20) + 'a.md'
  seat(on, { [long]: 'text' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: long, ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const shown = String((await ui.find({ key: 'copy-path' }))?.props.label ?? '')
  expect(shown.startsWith('…')).toBe(true)
  expect(shown.endsWith('folder/a.md')).toBe(true)
  expect(shown.length).toBe(60 - 26)
  await ui.unmount()
})

test('tables use the width inside the padding', async ($, on) => {
  const wide = '| Q | Meaning | How |\n|---|---|---|\n| **Fire** | Did Claude actually use a skill at all in this run? | Skill tool calls in the transcript |'
  seat(on, { '/x/a.md': wide })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 100 }, surface: 'terminal' })
  // 100 columns less one column of padding each side and the pane's 2.
  expect((await ui.find({ key: 'table:0' }))?.props.width).toBe(96)
  expect((await ui.find({ key: 'doc' }))?.props.paddingX).toBe(1)
  await ui.unmount()
})

test('outside the fullscreen layout /view still shows the file and says how to dock it', async ($, on) => {
  seat(on, { '/x/a.md': '# A' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const classic = await $.command.run({ command: 'view', args: '/x/a.md', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 200 } })
  expect(JSON.stringify(classic)).toContain('Showing /x/a.md inline above the prompt')
  expect(JSON.stringify(classic)).toContain('/tui fullscreen')
  const narrow = await $.command.run({ command: 'view', args: '/x/a.md', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 90 } })
  expect(JSON.stringify(narrow)).toContain('at least 110 columns')
  const docked = await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  expect(JSON.stringify(docked)).toContain('Showing /x/a.md beside the chat')
  expect(JSON.stringify(docked)).not.toContain('/tui')
})

test('a full stop copied along with the path is forgiven, a real one is kept', async ($, on) => {
  seat(on, { '/x/plan.md': 'text', '/x/odd.': 'text' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '/x/plan.md.', ...typed }))).toContain('Showing /x/plan.md ')
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '/x/odd.', ...typed }))).toContain('Showing /x/odd. ')
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '/x/none.md.', ...typed }))).toContain('File not found: /x/none.md.')
})

test("the footer date follows the system's own format, and falls back when it cannot ask", async ($, on) => {
  const asked: string[][] = []
  let answer = { exitCode: 0, stdout: '06/05/26, 7:08:09 AM\n', stderr: '' }
  seat(on, { '/x/a.md': 'text' })
  on('process.run', (_, e) => { asked.push([...e.argv]); return { value: { ...answer, isStdoutTruncated: false, isStderrTruncated: false } } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /modified/ }))?.text).toContain('modified 06/05/26, 7:08:09 AM')
  expect(asked[0]?.[0]).toBe('/usr/bin/osascript')
  expect(asked[0]?.at(-1)).toMatch(/^\d+$/)
  await ui.unmount()
})

test('without a system formatter the date stays year-month-day', async ($, on) => {
  seat(on, { '/x/b.md': 'text' })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'no', isStdoutTruncated: false, isStderrTruncated: false } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/b.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /modified/ }))?.text).toMatch(/modified \d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
})

test('bookmarking keeps what another session saved in the meantime', async ($, on) => {
  let stored: string[] = ['/x/old.md']
  seat(on, { '/x/a.md': 'text', '/x/old.md': 'text' })
  on('store.get', () => ({ value: [...stored] }))
  on('store.set', (_, e) => { stored = e.value as string[]; return { value: undefined } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  stored = ['/x/old.md', '/y/theirs.md']   // another session adds one
  await $.command.run({ command: 'view', args: '--bookmark', ...typed })
  expect(stored).toEqual(['/x/old.md', '/y/theirs.md', '/x/a.md'])
  stored = ['/y/theirs.md', '/x/a.md']     // another session removes one
  await $.command.run({ command: 'view', args: '--bookmark', ...typed })
  expect(stored).toEqual(['/y/theirs.md'])
})

test("opening a file picks up the other sessions' bookmarks", async ($, on) => {
  let stored: string[] = []
  seat(on, { '/x/a.md': 'text' })
  on('store.get', () => ({ value: [...stored] }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  stored = ['/y/theirs.md']
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /theirs\.md/ })).toBeDefined()
})

test('the top-row buttons are padded to be easy to hit, and one of them closes', async ($, on) => {
  let closed = 0
  seat(on, { '/x/a.md': 'text' })
  on('ui.close', () => { closed++; return { value: undefined } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const key of ['bookmarks', 'bookmark', 'help', 'close-chip']) {
    expect(String((await ui.find({ key }))?.props.label).length).toBeGreaterThanOrEqual(5)
  }
  await ui.press({ key: 'close-chip' })
  expect(closed).toBe(1)
})

test('back and forward walk every file opened, bookmarked or not', async ($, on) => {
  const files: Record<string, string> = { '/x/a.md': 'a', '/x/b.md': 'b', '/x/c.md': 'c', '/x/d.md': 'd' }
  seat(on, files)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const view = (args: string) => $.command.run({ command: 'view', args, ...typed })
  await view('/x/a.md')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const at = async () => (await ui.find({ key: 'copy-path' }))?.props.label
  const dim = async (key: string) => (await ui.find({ key }))?.props.dimColor
  expect(await dim('back')).toBe(true)
  await view('/x/b.md')
  await view('/x/b.md')                       // the same file again is not a new step
  await view('/x/c.md')
  expect(await dim('back')).toBe(false)
  expect(await dim('forward')).toBe(true)
  await ui.press({ key: 'back' })
  expect(await at()).toBe('/x/b.md')
  await ui.press({ key: 'key-back' })
  expect(await at()).toBe('/x/a.md')
  await ui.press({ key: 'back' })             // nothing earlier: stays
  expect(await at()).toBe('/x/a.md')
  await ui.press({ key: 'forward' })
  expect(await at()).toBe('/x/b.md')
  await view('/x/d.md')                       // a new file drops the way forward
  expect(await dim('forward')).toBe(true)
  delete files['/x/b.md']                     // a file that is gone is stepped over
  await ui.press({ key: 'back' })
  expect(await at()).toBe('/x/a.md')
  expect((await ui.find({ key: 'key-back' }))?.props.hotkey).toBe('[')
  expect((await ui.find({ key: 'key-forward' }))?.props.hotkey).toBe(']')
})

test('the file name sits on its own row under the buttons', async ($, on) => {
  seat(on, { '/x/a.md': 'text' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const toolbar = await ui.find({ key: 'toolbar' })
  expect(toolbar).toBeDefined()
  expect(toolbar?.text).not.toContain('a.md')
  expect((await ui.find({ key: 'copy-path' }))?.props.label).toBe('/x/a.md')
})

test('each code block has a copy button that takes only the code', async ($, on) => {
  const copied: string[] = []
  seat(on, { '/x/a.md': 'run this:\n\n```sh\nnpm test\n  --watch\n```\n\n- item\n\n  ~~~~\n  ```\n  inner\n  ```\n  ~~~~\n' })
  on('ui.copy', (_, e) => { copied.push(e.text); return { value: { isCopied: true } } })
  on('ui.toast', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'code:0' })
  await ui.press({ key: 'code:1' })
  expect(copied).toEqual(['npm test\n  --watch', '```\ninner\n```'])
  expect(await ui.find({ key: 'code:2' })).toBeUndefined()
})

test('a click on the path copies it, and raw shows the source', async ($, on) => {
  const copied: string[] = []
  seat(on, { '/x/a.md': '# Title\n\n- [ ] todo\n- [x] done\n\n```\n- [ ] code stays\n```\n' })
  on('ui.copy', (_, e) => { copied.push(e.text); return { value: { isCopied: true } } })
  on('ui.toast', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'copy-path' })
  await ui.press({ key: 'key-copy-path' })
  expect(copied).toEqual(['/x/a.md', '/x/a.md'])
  const drawn = async () => (await ui.find({ key: 'doc' }))?.text ?? ''
  expect(await drawn()).toMatch(/- +☐ todo/)
  expect(await drawn()).toMatch(/- +☑ done/)
  expect(await drawn()).toContain('- [ ] code stays')
  await ui.press({ key: 'raw' })
  expect(await drawn()).toContain('# Title')
  expect(await drawn()).toContain('- [ ] todo')
  await ui.press({ key: 'key-raw' })
  expect(await drawn()).toMatch(/- +☐ todo/)
})

test('files Claude reads or writes are listed, newest first, and failed calls are not', async ($, on) => {
  seat(on, { '/x/a.md': 'a', '/x/b.md': 'b', '/x/c.md': 'c' })
  on('tool.call', (_, e) => (('file_path' in e && e.file_path === '/x/no.md') ? { deny: 'no' } : { result: {} }) as never)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Read', file_path: '/x/a.md' })
  await $.tool.call({ tool: 'Write', file_path: '/x/b.md', content: 'b' })
  await $.tool.call({ tool: 'Read', file_path: '/x/no.md' })
  await $.tool.call({ tool: 'Edit', file_path: '/x/c.md', old_string: 'c', new_string: 'c' })
  await $.tool.call({ tool: 'Read', file_path: '/x/b.md' })
  // /view with nothing viewed yet opens the file Claude touched last.
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '', ...typed }))).toContain('Showing /x/b.md')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const label = async (p: string) => String((await ui.find({ key: `recent:${p}` }))?.props.label ?? '').trim()
  expect(await label('/x/b.md')).toBe('✎ b.md')     // written once, so it stays marked
  expect(await label('/x/c.md')).toBe('✎ c.md')
  expect(await label('/x/a.md')).toBe('a.md')
  expect(await ui.find({ key: 'recent:/x/no.md' })).toBeUndefined()
  await ui.press({ key: 'recent:/x/a.md' })
  expect((await ui.find({ key: 'copy-path' }))?.props.label).toBe('/x/a.md')
})

test('a reply that names real files gets buttons that open them', async ($, on) => {
  seat(on, { '/work/docs/plan.md': 'p', '/x/My Notes/a.md': 'n', '/work/README.md': 'r', '/home/u/t.txt': 't', '/work/pic.png': 'x' })
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', () => ({ value: '/home/u' }))
  on('ui.render', ($$, e) => { const { Text } = $$.ui.resolve(e); return <Text>the reply</Text> })
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const reply = (text: string, isFullscreen = true) => $.ui.mount({
    plugin: 'file-viewer', component: 'AssistantMessage', requestId: 'm1', surface: 'terminal',
    props: { text, isFirstOfReply: true }, viewport: { columns: 120, rows: 40, isFullscreen },
  })
  const text = 'See docs/plan.md:12, `/x/My Notes/a.md`, [read me](README.md) and ~/t.txt. Not /nope.md, pic.png or https://a.b/c.md'
  const ui = await reply(text)
  expect(await ui.find({ type: 'Text', text: /the reply/ })).toBeDefined()
  for (const p of ['/work/docs/plan.md', '/x/My Notes/a.md', '/work/README.md', '/home/u/t.txt']) {
    expect(await ui.find({ key: `open:${p}` })).toBeDefined()
  }
  for (const p of ['/nope.md', '/work/nope.md', '/work/pic.png']) expect(await ui.find({ key: `open:${p}` })).toBeUndefined()
  await ui.press({ key: 'open:/work/docs/plan.md' })
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await pane.find({ key: 'copy-path' }))?.props.label).toBe('/work/docs/plan.md')
  await ui.unmount()
  // Without clicks (not the fullscreen layout) the reply is left alone.
  const plain = await reply('see docs/plan.md', false)
  expect(await plain.find({ key: 'open:/work/docs/plan.md' })).toBeUndefined()
})

test('paragraphs are their own blocks, with their lines, and a list item keeps its indented part', () => {
  const segs = segments('# T\n\none\ntwo\n\n\nthree\n\n- item\n\n  more of it\n\n## U')
  expect(segs.map(x => [x.kind, x.start, x.end])).toEqual([
    ['heading', 0, 1], ['md', 2, 4], ['md', 6, 7], ['md', 8, 11], ['heading', 12, 13],
  ])
  expect(segs[3]?.raw).toBe('- item\n\n  more of it')
  // A level-1 section runs past its level-2 headings to the end.
  expect(sectionEnd(segs, 0)).toBe(13)
  expect(sectionEnd(segs, 4)).toBe(13)
  expect(findLines('a\nNeedle\nb needle', 'needle')).toEqual([1, 2])
  expect(findLines('a', '  ')).toEqual([])
  expect(around('xx find me yy', 'FIND', 40)).toEqual(['xx ', 'find', ' me yy'])
  expect(shortTokens(400)).toBe('~100')
  expect(shortTokens(4800)).toBe('~1.2k')
  // Where a jump to a line lands: its block, or its run of 20 lines when not formatted.
  expect([2, 3, 6, 10, 12].map(line => blockIndex(segs, line))).toEqual([1, 1, 2, 3, 4])
  expect(blockIndex(segs, 99)).toBe(4)
  expect(blockIndex(undefined, 45)).toBe(2)
  expect(changesSince(['a', 'b', 'c', 'd'], ['a', 'x'])).toEqual({ changed: [1], removed: 2 })
  expect(changesSince(['a', 'b', 'c'], ['a', 'x', 'c', 'y'])).toEqual({ changed: [1, 3], removed: 0 })
})

const DOC = '# Plan\n\nintro needle\n\n## Steps\n\nfirst\n\nsecond needle\n\n## End\n\nbye'

test('the outline lists the headings with their sizes, and a click jumps to one', async ($, on) => {
  seat(on, { '/x/a.md': DOC })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'ol:2' })).toBeUndefined()
  await ui.press({ key: 'key-outline' })
  expect(String((await ui.find({ key: 'ol:0' }))?.props.label)).toBe('Plan')
  expect(String((await ui.find({ key: 'ol:2' }))?.props.label)).toBe('  Steps')
  expect(await ui.find({ type: 'Text', text: /~\d+/ })).toBeDefined()
  await ui.press({ key: 'ol:2' })
  expect(await ui.find({ key: 'ol:2' })).toBeUndefined()   // it closes to make room
  await ui.unmount()
})

test('find walks the matching lines and brings each into view', async ($, on) => {
  seat(on, { '/x/a.md': DOC, '/x/b.txt': Array.from({ length: 50 }, (_, k) => `row ${k}`).join('\n') })
  on('ui.focus', () => ({}))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-find' })
  await $.ui.input({ plugin: 'file-viewer', key: 'find-input', text: 'NEEDLE', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: /2 lines/ })).toBeDefined()
  await $.ui.input({ plugin: 'file-viewer', key: 'find-input', text: 'NEEDLE' })
  expect(await ui.find({ type: 'Text', text: /"NEEDLE" 1\/2/ })).toBeDefined()
  expect(await ui.find({ key: 'hit:2' })).toBeDefined()
  await ui.press({ key: 'key-find-next' })
  expect(await ui.find({ key: 'hit:8' })).toBeDefined()
  await ui.press({ key: 'key-find-next' })      // round to the first again
  expect(await ui.find({ key: 'hit:2' })).toBeDefined()
  // A file that is not Markdown is drawn in runs of lines, so a jump still lands close.
  await $.command.run({ command: 'view', args: '/x/b.txt', ...typed })
  await $.ui.input({ plugin: 'file-viewer', key: 'find-input', text: 'row 45', kind: 'change' })
  await ui.press({ key: 'key-find-next' })
  expect(await ui.find({ key: 'hit:45' })).toBeDefined()
  await ui.unmount()
})

test('a section copies as written, and ask puts its file and lines in the prompt', async ($, on) => {
  const copied: string[] = []
  const filled: string[] = []
  seat(on, { '/x/a.md': DOC })
  on('ui.copy', (_, e) => { copied.push(e.text); return { value: { isCopied: true } } })
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.fill', (_, e) => { filled.push(e.text); return { isFilled: true, text: e.text } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'sec-copy:2' })
  expect(copied).toEqual(['## Steps\n\nfirst\n\nsecond needle'])
  await ui.press({ key: 'sec-ask:2' })
  await ui.press({ key: 'ask-file' })
  expect(filled).toEqual(['/x/a.md:5-9 (section "Steps") ', '/x/a.md '])
  await ui.unmount()
})

test('blocks changed since the file was opened are marked until seen', async ($, on) => {
  const files: Record<string, string> = { '/x/a.md': DOC }
  seat(on, files)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'gutter' })).toBeUndefined()
  expect(await ui.find({ key: 'seen' })).toBeUndefined()
  ui.unmount()
  files['/x/a.md'] = DOC.replace('first', 'first, now longer').replace('\n\nbye', '')
  const again = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await again.find({ type: 'Text', text: /1 changed, 1 removed since you looked/ })).toBeDefined()
  expect(await again.find({ key: 'gutter' })).toBeDefined()
  await again.press({ key: 'next-change' })
  // Opening it again keeps the marks; only "seen" clears them.
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  expect(await again.find({ key: 'gutter' })).toBeDefined()
  await again.press({ key: 'seen' })
  expect(await again.find({ key: 'gutter' })).toBeUndefined()
  expect(await again.find({ key: 'seen' })).toBeUndefined()
  await again.unmount()
})

test('a long outline takes the page instead of nesting a second scroll box, and a click on ⌕ asks for the keyboard', async ($, on) => {
  const doc = Array.from({ length: 13 }, (_, k) => `## Part ${k}\n\ntext ${k}`).join('\n\n')
  const asked: unknown[] = []
  on('command.register', () => ({ value: { command: 'view' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: doc }))
  on('ui.open', (_, e) => { asked.push(e.focus ?? false); return { value: { isPlaced: true } } })
  on('ui.focus', () => ({}))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'outline' })
  const outline = await ui.find({ key: 'outline' })
  expect(outline?.props.overflowY).toBeUndefined()
  expect(await ui.find({ key: 'ol:24' })).toBeDefined()           // the 13th heading
  expect(await prose(ui, /text 3/)).toBeUndefined()   // the page waits behind it
  await ui.press({ key: 'outline' })
  expect(await prose(ui, /text 3/)).toBeDefined()
  asked.length = 0
  await ui.press({ key: 'find' })
  expect(asked).toEqual([true])
  await ui.unmount()
})

const MESSAGES = [
  { role: 'user', text: 'first question', toolUses: [] },
  { role: 'assistant', text: 'Looking.', toolUses: [], uuid: 'a1' },
  { role: 'user', text: '', toolUses: [], toolResults: [{}] },
  { role: 'assistant', text: '# Answer one\n\nIt **works**.', toolUses: [], uuid: 'a2' },
  { role: 'user', text: 'second question', toolUses: [] },
  { role: 'assistant', text: '## Plan\n\nStep one is\nsplit over lines.\n\n- a\n- b', toolUses: [], uuid: 'a3' },
]

test('replies, plain text, anchors, line targets and links are worked out right', () => {
  expect(groupReplies(MESSAGES as never)).toEqual([
    { uuid: 'a1', text: 'Looking.\n\n# Answer one\n\nIt **works**.' },
    { uuid: 'a3', text: '## Plan\n\nStep one is\nsplit over lines.\n\n- a\n- b' },
  ])
  expect(asText('## Plan\n\nStep **one** is\nsplit `over` lines, see [docs](https://x.y/d).\n\n- a\n  more a\n- b\n\n```sh\nnpm  test\n```'))
    .toBe('Plan\n\nStep one is split over lines, see docs (https://x.y/d).\n\n- a more a\n- b\n\nnpm  test')
  expect(slug('Plans, tasks and **Claude\'s** own files')).toBe('plans-tasks-and-claudes-own-files')
  expect(splitTarget('a.md:12')).toEqual({ path: 'a.md', line: 12 })
  expect(splitTarget('a.md:12-20')).toEqual({ path: 'a.md', line: 12 })
  expect(splitTarget('a.md#L7-L9')).toEqual({ path: 'a.md', line: 7 })
  expect(splitTarget('a.md#set-up')).toEqual({ path: 'a.md', anchor: 'set-up' })
  expect(splitTarget('a.md')).toEqual({ path: 'a.md' })
  expect(linksIn('See [b](b.md#x), [up](#plan), [web](https://a.b) and ![pic](p.png).'))
    .toEqual([{ label: 'b', target: 'b.md#x' }, { label: 'up', target: '#plan' }])
  expect(anchorLine('# T\n\n## Set up\n\nx', 'set-up')).toBe(2)
  expect(targetsIn('Edit docs/plan.md:12 and `a.md#setup`.')).toEqual([{ path: 'a.md', anchor: 'setup' }, { path: 'docs/plan.md', line: 12 }])
})

// The ⧉ text buttons are there with click to copy off.
test("the reply view shows Claude's replies, steps between them and copies one as plain text", { options: { clickToCopy: false } }, async ($, on) => {
  const copied: string[] = []
  seat(on, {})
  on('session.messages', () => ({ value: MESSAGES }) as never)
  on('ui.copy', (_, e) => { copied.push(e.text); return { value: { isCopied: true } } })
  on('ui.toast', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/w' }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '--reply', ...typed }))).toContain('latest reply')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /reply 2 of 2 \(latest\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Plan$/ })).toBeDefined()
  await ui.press({ key: 'reply-text' })
  expect(copied).toEqual(['Plan\n\nStep one is split over lines.\n\n- a\n- b'])
  await ui.press({ key: 'reply-prev' })
  expect(await ui.find({ type: 'Text', text: /reply 1 of 2$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Answer one$/ })).toBeDefined()
  expect(await ui.find({ key: 'bookmark' })).toBeUndefined()   // nothing to bookmark
  await ui.unmount()
})

test('a question from Claude opens its reply in the pane, unless turned off', async ($, on) => {
  let follow: unknown
  const opened: string[] = []
  on('command.register', () => ({ value: { command: 'view' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', (_, e) => { opened.push(e.title ?? ''); return { value: { isPlaced: true } } })
  on('session.messages', () => ({ value: MESSAGES }) as never)
  on('store.get', (_, e) => ({ value: e.key === 'followQuestions' ? follow : undefined }))
  on('store.set', (_, e) => { if (e.key === 'followQuestions') follow = e.value; return { value: undefined } })
  on('tool.call', () => ({ result: {} }) as never)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)
  expect(opened).toEqual(["Claude's reply"])
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '--questions', ...typed }))).toContain('no longer')
  await $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)
  expect(opened).toEqual(["Claude's reply"])
})

test('a file opens at path:line or path#heading, and its links lead on', async ($, on) => {
  const files = {
    '/x/a.md': '# Top\n\nSee [b](b.md#later) and [down](#steps).\n\n## Steps\n\none\n\ntwo',
    '/x/b.md': '# B\n\n## Later\n\nhere',
  }
  seat(on, files)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '/x/a.md:9', ...typed }))).toContain('at line 9')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /▶ line 9$/ })).toBeDefined()
  expect(String((await ui.find({ key: 'link:1:0' }))?.props.label)).toBe('↗ b')
  expect(String((await ui.find({ key: 'link:1:1' }))?.props.label)).toBe('↓ down')
  await ui.press({ key: 'link:1:0' })
  expect((await ui.find({ key: 'copy-path' }))?.props.label).toBe('/x/b.md')
  expect(await ui.find({ type: 'Text', text: /▶ line 3$/ })).toBeDefined()              // at "Later"
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '/x/a.md#steps', ...typed }))).toContain('at \\"steps\\"')
  expect(await ui.find({ type: 'Text', text: /▶ line 5$/ })).toBeDefined()
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '/x/a.md#nope', ...typed }))).toContain('No heading')
  await ui.unmount()
})

test('a file with terminal escapes, Windows line ends or a broken link still draws, cleaned', async ($, on) => {
  const files: Record<string, string> = {
    '/x/a.log': 'plain\n\u001b[31mred\u001b[0m line\n\u001b]0;title\u0007done\u0001',
    '/x/b.md': '# Title\r\n\r\nline one\r\nline two\r\n\r\nSee [x](%E0%A4%A.md) and [y](#%E0%A4%A).',
  }
  seat(on, files)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.log', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ key: 'doc' }))?.text).toBe('plain\nred line\ndone\ufffd')
  // Code is drawn by the engine's highlighter, numbered from 1, its language from the name.
  expect((await ui.find({ type: 'Code' }))?.props).toMatchObject({ startLine: 1, path: '/x/a.log' })
  await $.command.run({ command: 'view', args: '/x/b.md', ...typed })
  expect((await ui.find({ key: 'doc' }))?.text).toContain('line one\nline two')
  expect((await ui.find({ key: 'doc' }))?.text).not.toContain('\r')
  await ui.unmount()
})

test('front matter, callouts and the memory page are read right', () => {
  const segs = segments('---\ntitle: "Plan"\ntags: a, b\n---\n\n# Head\n\ntext')
  expect(segs[0]).toMatchObject({ kind: 'meta', pairs: [['title', 'Plan'], ['tags', 'a, b']], start: 0, end: 4 })
  expect(segs.map(x => x.kind)).toEqual(['meta', 'heading', 'md'])
  expect(segments('---\n\ntext')[0]?.kind).toBe('md')        // a rule, not front matter
  expect(calloutOf('> [!WARNING] Careful\n> it **bites**')).toMatchObject({ label: '⚠ Warning', color: 'warning', title: 'Careful', body: 'it **bites**' })
  expect(calloutOf('> just a quote')).toBeUndefined()
  const page = memoryPage([
    { path: '/w/CLAUDE.md', kind: 'project', loadedChars: 400, diskChars: 400, lines: 10 },
    { path: '/h/.claude/projects/x/memory/MEMORY.md', kind: 'memory', loadedChars: 100, diskChars: 1000, lines: 300 },
    { path: '/h/.claude/CLAUDE.md', kind: 'user', loadedChars: 40, parent: '/w/CLAUDE.md' },
  ], true)
  expect(page.indexOf('## User')).toBeLessThan(page.indexOf('## Project'))
  expect(page).toContain('[MEMORY.md](/h/.claude/projects/x/memory/MEMORY.md) · 300 lines · ~25 tokens · ⚠ only 10% of it was loaded')
  expect(page).toContain('imported by CLAUDE.md')
  expect(page).toContain('[CLAUDE.md](/w/CLAUDE.md) · 10 lines')
})

test('front matter and a callout draw as blocks, and a missing link is marked', async ($, on) => {
  seat(on, { '/x/a.md': '---\ntitle: Plan\n---\n\n> [!TIP]\n> Use **f**.\n\nSee [gone](gone.md).' })
  on('ui.toast', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^title: $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^✦ Tip$/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: /\[!TIP\]/ })).toBeUndefined()
  expect(String((await ui.find({ key: 'link:2:0' }))?.props.label)).toBe('✗ gone (missing)')
  await ui.unmount()
})

test('a new Markdown file Claude writes opens in the pane, unless off or one of its own', async ($, on) => {
  const files: Record<string, string> = { '/x/old.md': 'old' }
  const opened: string[] = []
  let follow: unknown
  on('command.register', () => ({ value: { command: 'view' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', (_, e) => { opened.push(e.title ?? ''); return { value: { isPlaced: true } } })
  on('fs.stat', (_, e) => { if (!(e.path in files)) throw new Error('ENOENT'); return { value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } } })
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))
  on('store.get', (_, e) => ({ value: e.key === 'followWrites' ? follow : undefined }))
  on('store.set', (_, e) => { if (e.key === 'followWrites') follow = e.value; return { value: undefined } })
  on('tool.call', (_, e) => { if ('file_path' in e) files[e.file_path as string] = 'x'; return { result: {} } as never })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const write = (p: string) => $.tool.call({ tool: 'Write', file_path: p, content: 'x' })
  await write('/x/report.md')
  await write('/x/old.md')                                   // not new
  await write('/x/code.ts')                                  // not Markdown
  await write('/h/.claude/projects/p/memory/note.md')        // Claude's own
  expect(opened).toEqual(['report.md'])
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '--follow', ...typed }))).toContain('no longer')
  await write('/x/second.md')
  expect(opened).toEqual(['report.md'])
})

test('/view --memory lists what the session loaded; f fills the window', async ($, on) => {
  const opens: unknown[] = []
  const files: Record<string, string> = { '/w/CLAUDE.md': 'a\nb', '/h/.claude/CLAUDE.md': 'u' }
  on('command.register', () => ({ value: { command: 'view' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', (_, e) => { if (!(e.path in files)) throw new Error('ENOENT'); return { value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } } })
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))
  on('ui.open', (_, e) => { opens.push(e.placement ?? 'ordinary'); return { value: { isPlaced: true } } })
  on('prompt.context', (_, e) => ({ blocks: e.blocks }))
  on('session.cwd', () => ({ value: '/w' }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.prompt.context({ blocks: [], instructionFiles: [
    { path: '/w/CLAUDE.md', kind: 'project', content: 'a\nb' },
    { path: '/h/.claude/CLAUDE.md', kind: 'user', content: 'u' },
  ] } as never)
  await $.command.run({ command: 'view', args: '--memory', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^Instructions this session loads$/ })).toBeDefined()
  const links = await ui.findAll({ type: 'Button', text: /^↗ CLAUDE\.md$/ })
  expect(links.length).toBe(2)
  await ui.press({ key: 'key-full' })
  expect(opens.at(-1)).toBe('full')
  await ui.unmount()
})

test('/view --help lists everything; an update shows its note once', async ($, on) => {
  const toasts: string[] = []
  const kept: Record<string, unknown> = { seenVersion: '0.7.0' }
  on('command.register', () => ({ value: { command: 'view' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.toast', (_, e) => { toasts.push(String(e.text ?? e)); return { value: undefined } })
  on('store.get', (_, e) => ({ value: kept[e.key] }))
  on('store.set', (_, e) => { kept[e.key] = e.value; return { value: undefined } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toContain(`file-viewer ${VERSION}:`)
  expect(kept.seenVersion).toBe(VERSION)
  const help = JSON.stringify(await $.command.run({ command: 'view', args: '--help', ...typed }))
  for (const flag of ['--reply', '--memory', '--history', '--full', '--follow', '--questions', '--bookmark', '--close', 'outline']) expect(help).toContain(flag)
  expect(help).not.toContain('**')
  // Click to copy, the setting that turns it off, and the buttons that come back then.
  expect(help).toContain('a click on a paragraph, list item or quote copies it as plain text')
  expect(help).toContain('Click to copy')
  expect(help).toContain('⧉ text buttons come back')
  expect(help).toContain('Tab walks the table cells and the click-to-copy blocks, Enter copies the one it is on')
  expect(help).toContain('Mermaid: ◇ diagram / ‹› code under each diagram; .mmd files draw, r shows the code')
  expect(help).toContain('Version 0.15.0')
  expect(help).toContain('/view <folder>')
  expect(help).toContain('previous')
  expect(help).toContain('CSV and TSV files open as a table: scroll the rows, < and > move the columns, click a cell to copy all of it; r shows the plain file')
  expect(help).toContain('pictures: /view photo.jpg shows it fitted to the pane; local pictures in a Markdown file show in place, with the alt text or the file\'s name under them')
  expect(VERSION).toBe('0.15.0')
  expect(toasts[0]).toContain('/view --status shows what Claude needs from you, and where things are')
  expect(help).toContain('/view --status')
})

test('paths under the home folder show from ~', () => {
  expect(tilde('/h/u/code/a.md', '/h/u')).toBe('~/code/a.md')
  expect(tilde('/h/user2/a.md', '/h/u')).toBe('/h/user2/a.md')
  expect(tilde('/h/u', '/h/u')).toBe('~')
  expect(tilde('/x/a.md', undefined)).toBe('/x/a.md')
  expect(memoryPage([{ path: '/h/u/.claude/CLAUDE.md', kind: 'user', loadedChars: 4 }], true, '/h/u')).toContain('[CLAUDE.md](~/.claude/CLAUDE.md)')
})

// Transcripts for /view --history: one JSON entry a line, served by byte range like the host does.
const J = (o: unknown) => JSON.stringify(o)
const at = (m: number) => new Date(2026, 11, 3, 10, m).toISOString()
const Pr = (uuid: string, parent: string | null, text: string, m: number) => J({ type: 'user', uuid, parentUuid: parent, timestamp: at(m), message: { content: text } })
const Re = (uuid: string, parent: string, text: string, m: number) => J({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(m), message: { content: [{ type: 'text', text }] } })
const Cut = (uuid: string, logical: string, m: number) => J({ type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, logicalParentUuid: logical, timestamp: at(m), compactMetadata: { trigger: 'auto', preTokens: 142000, postTokens: 18000 } })
const From = (id: string, via: string) => J({ type: 'derived-from', sessions: [{ id, via }] })
const jsonl = (...lines: string[]) => lines.join('\n') + '\n'

// The host's fs for transcripts: bytes as base64, text decoded (a cut character as U+FFFD).
// `page` is the page size the viewer reads, through FILE_VIEWER_PAGE_BYTES; `fails` makes
// the text reads it matches reject. Both can change during a test.
type HistoryOptions = {
  page?: number; transcriptPath?: string; scratchpadDir?: string; list?: unknown[]; fails?: (offset: number, path: string) => boolean; bytes?: number[]
  home?: string; tries?: Record<string, number>
}
const history = (on: On, files: Record<string, string>, options: HistoryOptions = {}) => {
  const reads: Record<string, number> = {}
  const { transcriptPath = '/p/s1.jsonl' } = options
  const enc = new TextEncoder()
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/w' }))
  on('session.info', () => ({ value: { transcriptPath, scratchpadDir: options.scratchpadDir } }) as never)
  on('fs.list', () => ({ value: options.list ?? [] }) as never)
  on('env.get', (_, e) => ({ value: e.name === 'FILE_VIEWER_PAGE_BYTES' && options.page ? String(options.page) : e.name === 'HOME' ? options.home : undefined }))
  on('fs.stat', (_, e) => {
    const text = files[e.path]
    if (text === undefined) throw new Error(`stat ${e.path} failed: ENOENT`)
    return { value: { kind: 'file', size: enc.encode(text).length, mtimeMs: 1, isLink: false } }
  })
  on('fs.read', (_, e) => {
    const text = files[e.path]
    if (text === undefined) throw new Error(`read ${e.path} failed: ENOENT`)
    const from = e.offset ?? 0
    if (e.as !== 'bytes' && options.tries) options.tries[e.path] = (options.tries[e.path] ?? 0) + 1
    if (e.as !== 'bytes' && options.fails?.(from, e.path)) throw new Error('EIO')
    if (e.as !== 'bytes') reads[e.path] = (reads[e.path] ?? 0) + 1   // text reads
    const all = enc.encode(text)
    const part = all.subarray(from, e.length === undefined ? all.length : from + e.length)
    if (e.as === 'bytes') {
      options.bytes?.push(part.length)
      let bin = ''
      for (const b of part) bin += String.fromCharCode(b)
      return { value: { base64: btoa(bin) } }
    }
    return { value: new TextDecoder().decode(part) }
  })
  return reads
}

test('--history opens at the latest compaction, and ↑ earlier loads more', async ($, on) => {
  const file = jsonl(
    Pr('u1', null, 'earliest question', 1), Re('a1', 'u1', 'first answer', 2),
    Cut('c1', 'a1', 3), Pr('u2', 'c1', 'after the cut', 4), Re('a2', 'u2', 'done', 5))
  // Two pages: the newest starts on the newline just before the compaction point.
  history(on, { '/p/s1.jsonl': file }, { page: file.length - file.indexOf('{"type":"system"') + 1 })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  // Opened at the ✂ heading: the anchor was found in the page, so it says where.
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '--history', ...typed })))
    .toContain('Showing this session at the latest compaction (3 Dec 10:03), what compaction hid included, beside the chat.')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /✂ Compacted · 3 Dec 10:03 \(auto\) · Claude's context went from 142k to 18k tokens/ })).toBeDefined()
  expect(await prose(ui, /after the cut/)).toBeDefined()
  expect(await prose(ui, /earliest question/)).toBeUndefined()
  expect(String((await ui.find({ key: 'hist-earlier' }))?.props.label)).toMatch(/^↑ earlier \(\d+ B more\)$/)
  await ui.press({ key: 'hist-earlier' })
  expect(await prose(ui, /earliest question/)).toBeDefined()
  expect(await ui.find({ key: 'hist-earlier' })).toBeUndefined()      // the whole file is read
  await ui.unmount()
})

test('a character split by a page edge is shown whole', async ($, on) => {
  const file = jsonl(Pr('u1', null, 'naïve café 🎉', 1), Re('a1', 'u1', 'ok', 2))
  const bytes = new TextEncoder().encode(file)
  const emoji = new TextEncoder().encode(file.slice(0, file.indexOf('🎉'))).length
  history(on, { '/p/s1.jsonl': file }, { page: bytes.length - (emoji + 2) })   // the first page starts inside 🎉
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await prose(ui, /naïve/))?.text).toContain('▎  naïve café 🎉')
  expect((await ui.find({ key: 'doc' }))?.text).not.toContain('�')
  await ui.unmount()
})

test('a line longer than a page is read whole', async ($, on) => {
  const long = `start ${'x'.repeat(140)} finish`
  const file = jsonl(Pr('u1', null, long, 1))
  expect(file.length).toBeGreaterThan(250)
  history(on, { '/p/s1.jsonl': file }, { page: 150 })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await prose(ui, /finish/))?.text).toContain(`▎  ${long}`)
  await ui.unmount()
})

test('history continues into the parent file, and a loop stops', async ($, on) => {
  const files = {
    '/p/s1.jsonl': jsonl(From('s0', 'compact'), Cut('c1', 'b0', 5), Pr('u1', 'c1', 'in the child', 6), Re('a1', 'u1', 'ok', 7)),
    '/p/s0.jsonl': jsonl(From('s1', 'compact'), Pr('p0', null, 'from the parent file', 1), Re('b0', 'p0', 'parent answer', 2)),
  }
  const reads = history(on, files)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await prose(ui, /in the child/)).toBeDefined()
  await ui.press({ key: 'hist-earlier' })
  expect(await prose(ui, /from the parent file/)).toBeDefined()
  expect(await prose(ui, /— continued from the session file before \(compacted\) —/)).toBeDefined()
  expect(await ui.find({ key: 'hist-earlier' })).toBeUndefined()      // done: s0 leads back to s1
  expect(reads).toEqual({ '/p/s1.jsonl': 1, '/p/s0.jsonl': 1 })
  await ui.unmount()
})

test('a missing parent says so', async ($, on) => {
  history(on, { '/p/s1.jsonl': jsonl(From('s0', 'compact'), Cut('c1', 'b0', 5), Pr('u1', 'c1', 'still here', 6)) })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await prose(ui, /still here/)).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /no longer exists/ }))?.text)
    .toBe("The earlier part of this session was in a file that no longer exists (Claude Code's cleanup may have deleted it).")
  expect(await ui.find({ key: 'hist-earlier' })).toBeUndefined()
  await ui.unmount()
})

test('an empty session says so', async ($, on) => {
  history(on, {}, { transcriptPath: '' })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^Nothing in this session yet\.$/ })).toBeDefined()
  await ui.unmount()
})

test('a forked session links to the one it came from', async ($, on) => {
  history(on, {
    '/p/s1.jsonl': jsonl(From('s0', 'fork'), Pr('u1', null, 'the fork', 1)),
    '/p/s0.jsonl': jsonl(Pr('p0', null, 'parent', 0), J({ type: 'custom-title', customTitle: 'Cart [fix]' })),
  })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '--history', ...typed }))).toContain('at its end')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await prose(ui, /forked from/))?.text).toBe('↖ forked from "Cart fix"')
  // The link's label, underlined; the ↗ under it opens the session.
  expect((await ui.findAll({ type: 'Text', text: /forked from/ })).some(t => t.props.underline === true)).toBe(true)
  expect(await prose(ui, /parent/)).toBeUndefined()
  await ui.unmount()
})

// A two-page session that went on from a cleared one: the newest page starts on the
// newline before the compaction point.
const CHILD = jsonl(From('s0', 'clear'), Pr('e1', null, 'earliest in the child', 3), Re('e2', 'e1', 'child answer', 4),
  Cut('c1', 'e2', 5), Pr('u1', 'c1', 'after the cut', 6), Re('a1', 'u1', 'ok', 7))
const CHILD_PAGE = CHILD.length - CHILD.indexOf('{"type":"system"') + 1
const PARENT = jsonl(Pr('p0', null, 'from the parent file', 1), Re('b0', 'p0', 'parent answer', 2))

test('two presses of ↑ earlier at once still read the parent file', async ($, on) => {
  const reads = history(on, { '/p/s1.jsonl': CHILD, '/p/s0.jsonl': PARENT }, { page: CHILD_PAGE })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await Promise.all([ui.press({ key: 'hist-earlier' }), ui.press({ key: 'hist-earlier' })])
  expect(await prose(ui, /from the parent file/)).toBeDefined()
  expect((await ui.findAll({ type: 'Button', text: /earliest in the child/ })).length).toBe(1)
  expect(await prose(ui, /continued from the session file before \(cleared\)/)).toBeDefined()
  expect(reads).toEqual({ '/p/s1.jsonl': 2, '/p/s0.jsonl': 1 })
  await ui.unmount()
})

test('a failed read says so and stops', async ($, on) => {
  const options: HistoryOptions = { page: CHILD_PAGE, fails: offset => offset === 0 }
  history(on, { '/p/s1.jsonl': CHILD }, options)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'hist-earlier' })                  // the older page's read fails
  // A stub that throws is skipped, so the host's own refusal is the reason given.
  expect((await ui.find({ type: 'Text', text: /Couldn't read/ }))?.text).toMatch(/^Couldn't read further back: \S.*fs\.read/)
  expect(await ui.find({ key: 'hist-earlier' })).toBeUndefined()
  expect(await prose(ui, /after the cut/)).toBeDefined()
  // Failing on the first view: the command still answers, and the pane says why.
  options.page = undefined
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '--history', ...typed }))).toContain('at its end')
  expect((await ui.find({ type: 'Text', text: /Couldn't read/ }))?.text).toMatch(/^Couldn't read further back: \S/)
  expect(await prose(ui, /after the cut/)).toBeUndefined()
  await ui.unmount()
})

test('a line too large to read is skipped with a note', async ($, on) => {
  // Page 100: a text read holds at most 200 bytes, and the middle prompt's line is longer.
  const file = jsonl(Pr('u1', null, 'first prompt', 1), Pr('u2', 'u1', `big ${'y'.repeat(300)}`, 2), Re('a2', 'u2', 'after big', 3))
  history(on, { '/p/s1.jsonl': file }, { page: 100 })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await prose(ui, /after big/)).toBeDefined()
  expect(await prose(ui, /first prompt/)).toBeDefined()   // the walk went on past it
  expect(await prose(ui, /yyyy/)).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /too large to show/ }))?.text).toBe('One entry too large to show was skipped.')
  await ui.unmount()
})

const Lineage = (...sessions: [string, string][]) => J({ type: 'derived-from', sessions: sessions.map(([id, via]) => ({ id, via })) })
const Sys = (uuid: string, parent: string, m: number) => J({ type: 'system', subtype: 'informational', uuid, parentUuid: parent, timestamp: at(m), content: 'note' })

test('a lineage list continues into the nearest ancestor, not the oldest', async ($, on) => {
  const reads = history(on, {
    '/p/s1.jsonl': jsonl(Lineage(['s0', 'resume'], ['s0', 'compact'], ['s0', 'fork'], ['s2', 'compact'], ['s1', 'compact']),
      Cut('c1', 'b2', 5), Pr('u1', 'c1', 'in the child', 6)),
    '/p/s2.jsonl': jsonl(Pr('p2', null, 'from the nearest file', 1), Re('b2', 'p2', 'nearest answer', 2)),
    '/p/s0.jsonl': jsonl(Pr('p0', null, 'from the oldest file', 0)),
  })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'hist-earlier' })
  expect(await prose(ui, /from the nearest file/)).toBeDefined()
  expect(await prose(ui, /from the oldest file/)).toBeUndefined()
  expect(Object.keys(reads)).not.toContain('/p/s0.jsonl')
  await ui.unmount()
})

test('an earlier part missing from the file before stops after a budget, with a sentence', async ($, on) => {
  const filler = Array.from({ length: 200 }, (_, k) => Pr(`q${k}`, k ? `q${k - 1}` : null, `unrelated ${k}`, 1))
  const reads = history(on, {
    '/p/s1.jsonl': jsonl(From('s0', 'compact'), Cut('c1', 'gone', 5), Pr('u1', 'c1', 'in the child', 6)),
    '/p/s0.jsonl': jsonl(...filler),
  }, { page: 400 })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'hist-earlier' })
  expect((await ui.find({ type: 'Text', text: /could not be found/ }))?.text).toBe('The earlier part could not be found in the file before.')
  expect(await ui.find({ key: 'hist-earlier' })).toBeUndefined()
  expect(await prose(ui, /continued from the session file before/)).toBeUndefined()
  expect(await prose(ui, /in the child/)).toBeDefined()
  // 16 pages of 400 bytes, not the whole 20 KB file.
  expect(reads['/p/s0.jsonl']).toBeGreaterThan(10)
  expect(reads['/p/s0.jsonl']).toBeLessThanOrEqual(18)
  await ui.unmount()
})

test('a press of ↑ earlier that finds nothing on the first page keeps reading', async ($, on) => {
  const chain = Array.from({ length: 24 }, (_, k) => Sys(`s${k}`, k ? `s${k - 1}` : 'u0', 2))
  const file = jsonl(Pr('u0', null, 'the oldest words', 1), ...chain, Cut('c1', 's23', 3), Pr('u1', 'c1', 'after the cut', 4), Re('a1', 'u1', 'ok', 5))
  history(on, { '/p/s1.jsonl': file }, { page: 200 })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await prose(ui, /the oldest words/)).toBeUndefined()
  await ui.press({ key: 'hist-earlier' })
  expect(await prose(ui, /the oldest words/)).toBeDefined()
  await ui.unmount()
})

test('a long history draws its newest part, says so and offers no more', async ($, on) => {
  const n = 120
  const lines = [Pr('u0', null, 'the very first prompt', 0)]
  for (let k = 1; k <= n; k++) lines.push(Re(`a${k}`, k === 1 ? 'u0' : `a${k - 1}`, `reply ${k} ${'z'.repeat(1500)}`, 1))
  lines.push(Cut('c1', `a${n}`, 2), Pr('u1', 'c1', 'after the cut', 3), Re('r1', 'u1', 'the newest reply', 4))
  const file = jsonl(...lines)
  history(on, { '/p/s1.jsonl': file }, { page: 16 * 1024 })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (let k = 0; k < 20 && await ui.find({ key: 'hist-earlier' }); k++) await ui.press({ key: 'hist-earlier' })
  const doc = (await ui.find({ key: 'doc' }))?.text ?? ''
  expect(doc).toMatch(/Older part not drawn \([\d.]+ KB\)/)
  // All of it is drawn: one drawing holds 100000 characters, the buttons included.
  expect(doc).toContain('the newest reply')
  expect(doc).not.toContain('the very first prompt')
  expect(doc.length).toBeLessThan(100_000)
  expect(await ui.find({ key: 'hist-earlier' })).toBeUndefined()
  await ui.unmount()
})

test('a page finds its first line start from a small window of bytes', async ($, on) => {
  const chain = Array.from({ length: 100 }, (_, k) => Sys(`s${k}`, k ? `s${k - 1}` : 'big', 2))
  const head = jsonl(Pr('u0', null, 'first words', 0))
  const big = Pr('big', 'u0', `big start ${'y'.repeat(70 * 1024)} big end`, 1)
  const file = head + jsonl(big, ...chain, Re('r1', 's99', 'last reply', 3))
  // The newest page starts 2 KB into the big line: the first 64 KiB hold no newline.
  const page = file.length - head.length - 2 * 1024
  const bytes: number[] = []
  history(on, { '/p/s1.jsonl': file }, { page, bytes })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await prose(ui, /last reply/)).toBeDefined()
  expect(await prose(ui, /first words/)).toBeDefined()
  expect((await prose(ui, /big end/))?.text).toContain('▎  big start y')
  expect(bytes[0]).toBe(64 * 1024)
  expect(Math.max(...bytes)).toBeLessThan(page)
  await ui.unmount()
})

// Put back: a part of the history goes into the prompt.
const putBack = async ($: any, on: On, file: string, scratch: string | undefined = '/scratch') => {
  const filled: string[] = []
  const written: { path: string; text: string }[] = []
  const toasts: string[] = []
  history(on, { '/p/s1.jsonl': file }, { scratchpadDir: scratch })
  on('prompt.fill', (_, e) => { filled.push(e.text); return { isFilled: true, text: e.text } })
  on('fs.write', (_, e) => { written.push({ path: e.path, text: e.text }); return { value: { version: 1 } } as never })
  on('ui.toast', (_, e) => { toasts.push(e.text); return { value: undefined } })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  return { ui, filled, written, toasts }
}

test('put back inserts a short section as text', async ($, on) => {
  const { ui, filled } = await putBack($, on, jsonl(Pr('u1', null, 'why is the sky blue', 1), Re('a1', 'u1', 'scattering', 2)))
  expect(await ui.find({ key: 'sec-ask:1' })).toBeUndefined()   // no meaningless "claude:history:a-b" ask
  await ui.press({ key: 'sec-back:1' })
  expect(filled).toHaveLength(1)
  expect(filled[0]).toMatch(/^From earlier in this session:\n\n/)
  expect(filled[0]).toContain('why is the sky blue')
  expect(filled[0]).not.toContain('> ')
  expect(filled[0]).toMatch(/\n\n$/)
  await ui.unmount()
})

test('put back hands a long section over as a file', async ($, on) => {
  const { ui, filled, written, toasts } = await putBack($, on, jsonl(Pr('u1', null, 'q', 1), Re('a1', 'u1', 'x'.repeat(5000), 2)))
  await ui.press({ key: 'sec-back:1' })
  expect(written).toHaveLength(1)
  expect(written[0]!.path).toMatch(/^\/scratch\/earlier-\d{6}-\d{3}(-\d+)?\.md$/)
  expect(written[0]!.text).toContain('x'.repeat(5000))
  expect(filled).toEqual([`@${written[0]!.path} `])
  expect(toasts.join('\n')).toContain(`Put back as a file: ${written[0]!.path}`)
  await ui.unmount()
})

test('two put-backs in the same second go to two files', async ($, on) => {
  const { ui, written, filled } = await putBack($, on, jsonl(Pr('u1', null, 'q', 1), Re('a1', 'u1', 'x'.repeat(5000), 2)))
  await ui.press({ key: 'sec-back:1' })
  await ui.press({ key: 'sec-back:1' })
  expect(written).toHaveLength(2)
  expect(written[0]!.path).not.toBe(written[1]!.path)
  expect(filled).toEqual(written.map(w => `@${w.path} `))
  await ui.unmount()
})

test('put back is not offered on ordinary files', async ($, on) => {
  seat(on, { '/x/a.md': DOC })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'sec-copy:2' })).toBeDefined()
  expect(await ui.find({ key: 'sec-back:2' })).toBeUndefined()
  await ui.unmount()
})

test("put back keeps a reply's own quote lines", async ($, on) => {
  const reply = 'Here:\n\n> quoted line\n\n```\n> in code\n```'
  const { ui, filled } = await putBack($, on, jsonl(Pr('u1', null, 'line one\n\n> mine\nline three', 1), Re('a1', 'u1', reply, 2)))
  await ui.press({ key: 'sec-back:1' })
  expect(filled).toHaveLength(1)
  expect(filled[0]).toContain('\n\nline one\n\n> mine\nline three\n\n')   // prompt unquoted once, blank line kept
  expect(filled[0]).not.toContain('> line one')
  expect(filled[0]).toContain('\n\n> quoted line\n\n')
  expect(filled[0]).toContain('```\n> in code\n```')
  await ui.unmount()
})

test('a history page copies a prompt by a click, and its headings are not blocks', async ($, on) => {
  const copied: string[] = []
  on('ui.copy', (_, e) => { copied.push(e.text); return { value: { isCopied: true } } })
  const { ui, filled } = await putBack($, on, jsonl(Pr('u1', null, 'why is the **sky** blue', 1), Re('a1', 'u1', 'Because of scattering.\n\n- short waves', 2)))
  const keys = await blockKeys(ui)
  expect(keys.length).toBeGreaterThanOrEqual(3)
  const prompt = (await ui.findAll({ type: 'Button' })).find((b: { key?: string; text: string }) => (b.key ?? '').startsWith('blk:') && b.text.includes('sky'))
  expect(prompt).toBeDefined()
  await ui.press({ key: prompt!.key! })
  expect(copied).toEqual(['why is the sky blue'])
  // The "## You · …" heading keeps its buttons and is no block; ⧉ text is gone.
  expect((await ui.findAll({ type: 'Button' })).filter((b: { key?: string }) => (b.key ?? '').startsWith('sec-text:'))).toEqual([])
  expect(await ui.find({ key: 'sec-copy:1' })).toBeDefined()
  expect(keys.some(k => k.startsWith('blk:1:'))).toBe(false)
  await ui.press({ key: 'sec-back:1' })
  expect(filled[0]).toContain('why is the **sky** blue')
  await ui.unmount()
})

test('a history prompt containing a fenced code block is drawn as code with its indentation', async ($, on) => {
  const { ui } = await putBack($, on, jsonl(Pr('u1', null, 'look:\n```\n  File "a.py", line 3\n```\ncan you fix it?', 1), Re('a1', 'u1', 'Yes.', 2)))
  expect((await ui.find({ type: 'Markdown', text: /File "a.py"/ }))?.text).toContain('> ```\n>   File "a.py", line 3\n> ```')
  expect((await ui.findAll({ type: 'Button', text: /File "a.py"/ })).filter((b: { key?: string }) => (b.key ?? '').startsWith('blk:'))).toEqual([])
  expect((await blockKeys(ui)).length).toBeGreaterThan(0)   // the reply still is one
  await ui.unmount()
})

// /view --sessions: the project's sessions with the days left before cleanup.
const sessionsSetup = (on: On, files: Record<string, string>, mtimes: Record<string, number>, days?: number) => {
  const list = [
    ...Object.keys(files).map(p => ({ name: p.split('/').pop()!, kind: 'file', size: files[p]!.length, mtimeMs: mtimes[p] ?? Date.now() })),
    { name: 'subagents', kind: 'directory', size: 0, mtimeMs: Date.now() },
  ]
  const reads = history(on, files, { list })
  on('settings.read', () => ({ value: days === undefined ? {} : { cleanupPeriodDays: days } }) as never)
  return reads
}

test('/view --sessions lists sessions and opens one', async ($, on) => {
  const day = 86_400_000
  sessionsSetup(on, {
    '/p/s1.jsonl': jsonl(Pr('u1', null, 'this one prompt', 1)),
    '/p/s2.jsonl': jsonl(Pr('v1', null, 'the other prompt', 1), Re('v2', 'v1', 'an answer', 2)),
  }, { '/p/s1.jsonl': Date.now(), '/p/s2.jsonl': Date.now() - 25 * day })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--sessions', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'sess:s1' })).toBeDefined()
  expect(await ui.find({ key: 'sess:s2' })).toBeDefined()
  expect(await ui.find({ key: 'sess:subagents' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /cleanupPeriodDays/ }))?.text).toContain('now 30, the default')
  expect((await ui.find({ type: 'Text', text: /this one prompt/ }))?.text).toContain('(this one)')
  await ui.press({ key: 'sess:s2' })
  expect((await prose(ui, /the other prompt/))?.text).toContain('the other prompt')
  await ui.unmount()
})

test('the sessions page holds the current session a while, and a failed read is not tried again', async ($, on) => {
  const tries: Record<string, number> = {}
  const files: Record<string, string> = {
    '/p/s1.jsonl': jsonl(Pr('u1', null, 'this one prompt', 1)),
    '/p/s2.jsonl': jsonl(Pr('v1', null, 'the other prompt', 1)),
    '/p/s3.jsonl': jsonl(Pr('w1', null, 'unreadable', 1)),
  }
  const list = Object.entries(files).map(([p, text]) => ({ name: p.slice(3), kind: 'file', size: text.length, mtimeMs: 1000 }))
  history(on, files, { list, tries, fails: (_, path) => path === '/p/s3.jsonl' })
  on('settings.read', () => ({ value: {} }) as never)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--sessions', ...typed })
  const first = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await first.find({ type: 'Text', text: /this one prompt/ })).toBeDefined()
  await first.unmount()
  const after = { ...tries }
  // The current session grew and the other changed: only the other is read again.
  list[0]!.mtimeMs = 2000
  list[1]!.mtimeMs = 2000
  const second = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await second.find({ type: 'Text', text: /this one prompt/ })).toBeDefined()
  await second.unmount()
  expect(tries['/p/s1.jsonl']).toBe(after['/p/s1.jsonl'])
  expect(tries['/p/s2.jsonl']).toBe((after['/p/s2.jsonl'] ?? 0) + 1)
  expect(tries['/p/s3.jsonl'] ?? 0).toBe(after['/p/s3.jsonl'] ?? 0)
})

test('the current session opens as this session, and a cleanup period of 0 counts as set', async ($, on) => {
  sessionsSetup(on, {
    '/p/s1.jsonl': jsonl(Pr('u1', null, 'this one prompt', 1)),
    '/p/s2.jsonl': jsonl(Pr('v1', null, 'the other prompt', 1)),
  }, { '/p/s2.jsonl': Date.now() - 86_400_000 }, 0)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  const said = JSON.stringify(await $.command.run({ command: 'view', args: '--sessions', ...typed }))
  expect(said).toContain('beside the chat.')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /cleanupPeriodDays/ }))?.text).toContain('(now 0).')
  await ui.press({ key: 'sess:s1' })
  expect(await ui.find({ type: 'Text', text: /^This session as it was/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Session: / })).toBeUndefined()
  await ui.unmount()
})

test('--history says where the pane is, as /view does', async ($, on) => {
  history(on, { '/p/s1.jsonl': jsonl(Pr('u1', null, 'hello', 1)) })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '--history', ...typed }))).toContain('beside the chat.')
  const inline = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 160 } } as const
  expect(JSON.stringify(await $.command.run({ command: 'view', args: '--history', ...inline }))).toContain('inline above the prompt')
})

test('tool lines in the history show home paths from ~', async ($, on) => {
  const tool = J({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: at(2), message: { content: [
    { type: 'tool_use', name: 'Read', input: { file_path: '/h/me/code/README.md' } },
    { type: 'tool_use', name: 'Bash', input: { command: 'W=/h/me/x && cat /h/me/y /h/meme/z' } }] } })
  history(on, { '/p/s1.jsonl': jsonl(Pr('u1', null, 'look', 1), tool) }, { home: '/h/me' })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const text = (await prose(ui, /● Read/))?.text ?? ''
  expect(text).toContain('● Read(~/code/README.md)')
  expect(text).toContain('● Bash(W=~/x && cat ~/y /h/meme/z)')
  await ui.unmount()
})

test('a session link with an odd id reads no file', async ($, on) => {
  const reads = sessionsSetup(on, { '/p/s1.jsonl': jsonl(Pr('u1', null, 'hello', 1)) }, {})
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const before = { ...reads }
  for (const bad of ['../x', 'a/b', 'a)b', '']) {
    expect(await openHistory($ as never, bad)).toMatch(/Not a session id/)
  }
  expect(reads).toEqual(before)
  expect(Object.keys(reads)).toEqual(['/p/s1.jsonl'])
})

test('a fork link opens its session, and an odd id in the file is no link', async ($, on) => {
  const reads = history(on, {
    '/p/s1.jsonl': jsonl(From('s0', 'fork'), Pr('u1', null, 'the fork', 1)),
    '/p/s0.jsonl': jsonl(Pr('v1', null, 'the original prompt', 1)),
    '/p/s2.jsonl': jsonl(From('../x', 'fork'), Pr('w1', null, 'sneaky', 1)),
  })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'link:0:0' })
  expect((await prose(ui, /the original prompt/))?.text).toContain('the original prompt')
  await ui.unmount()
  expect(Object.keys(reads).some(p => p.includes('..'))).toBe(false)
})

test('a fork from an odd id in the file is not followed', async ($, on) => {
  const reads = history(on, {
    '/p/s2.jsonl': jsonl(From('../x', 'fork'), Pr('w1', null, 'sneaky', 1)),
    '/x.jsonl': jsonl(Pr('z1', null, 'outside', 1)),
  }, { transcriptPath: '/p/s2.jsonl' })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--history', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await prose(ui, /forked from/)).toBeUndefined()
  expect(await prose(ui, /sneaky/)).toBeDefined()
  await ui.unmount()
  expect(Object.keys(reads)).toEqual(['/p/s2.jsonl'])
})

test('groupTargets takes files and patterns, not folders', () => {
  const got = groupTargets([
    { tool: 'Read', input: { file_path: '/a/x.ts' } },
    { tool: 'Read', input: { file_path: '/a/x.ts' } },
    { tool: 'NotebookEdit', input: { notebook_path: '/a/n.ipynb' } },
    { tool: 'Grep', input: { pattern: 'foo', path: '/a/src' } },
    { tool: 'Glob', input: { pattern: '**/*.md', path: '/a/docs' } },
    { tool: 'Bash', input: { command: 'ls', pattern: 'no' } },
    { tool: 'Read', input: null },
    null as never,   // the hook's other guards (calls not a list, nothing drawn beneath) cannot be staged: the engine refuses both
  ])
  expect(got).toEqual({ files: ['/a/x.ts', '/a/n.ipynb'], patterns: ['foo', '**/*.md'] })
})

const groupOf = ($: any, calls: unknown[], extra: Record<string, unknown> = {}, isFullscreen = true) => $.ui.mount({
  plugin: 'file-viewer', component: 'ToolGroup', requestId: 'g1', surface: 'terminal',
  props: { calls, isActive: false, isExpanded: false, ...extra }, viewport: { columns: 120, rows: 40, isFullscreen },
} as never)

test('a folded row lists its files as buttons that open them', async ($, on) => {
  const paths = Array.from({ length: 8 }, (_, k) => `/w/d${k}/f${k}.ts`)
  seat(on, Object.fromEntries(paths.map(p => [p, 'x'])))
  on('session.cwd', () => ({ value: '/w' }))
  on('ui.render', ($$, e) => { const { Text } = $$.ui.resolve(e); return <Text>Read 8 files</Text> })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  const calls = [...paths.map(file_path => ({ tool: 'Read', input: { file_path }, isRunning: false })),
    { tool: 'Grep', input: { pattern: 'needle' }, isRunning: false }]
  const ui = await groupOf($, calls)
  expect(await ui.find({ type: 'Text', text: /Read 8 files/ })).toBeDefined()
  for (let k = 0; k < 6; k++) expect(String((await ui.find({ key: `grp:${k}` }))?.props.label)).toBe(`↗ f${k}.ts`)
  expect(await ui.find({ key: 'grp:6' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /\+2 more/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /needle/ })).toBeDefined()
  await ui.press({ key: 'grp:0' })
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await pane.find({ key: 'copy-path' }))?.props.label).toBe('/w/d0/f0.ts')
})

test('files that share a name show their folder, and a relative path is under the session folder', async ($, on) => {
  seat(on, { '/w/a/index.ts': 'x', '/w/b/index.ts': 'x', '/w/src/z.ts': 'x' })
  on('session.cwd', () => ({ value: '/w' }))
  on('ui.render', ($$, e) => { const { Text } = $$.ui.resolve(e); return <Text>row</Text> })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  const ui = await groupOf($, ['/w/a/index.ts', '/w/b/index.ts', 'src/z.ts'].map(file_path => ({ tool: 'Read', input: { file_path }, isRunning: false })))
  expect(String((await ui.find({ key: 'grp:0' }))?.props.label)).toBe('↗ a/index.ts')
  expect(String((await ui.find({ key: 'grp:1' }))?.props.label)).toBe('↗ b/index.ts')
  expect(String((await ui.find({ key: 'grp:2' }))?.props.label)).toBe('↗ z.ts')
  await ui.press({ key: 'grp:2' })
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await pane.find({ key: 'copy-path' }))?.props.label).toBe('/w/src/z.ts')
})

test('outside fullscreen the names show as text', async ($, on) => {
  seat(on, {})
  on('session.cwd', () => ({ value: '/w' }))
  on('ui.render', ($$, e) => { const { Text } = $$.ui.resolve(e); return <Text>row</Text> })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  const ui = await groupOf($, [{ tool: 'Read', input: { file_path: '/w/a.ts' }, isRunning: false }, { tool: 'Glob', input: { pattern: '*.md' }, isRunning: false }], {}, false)
  expect(await ui.find({ key: 'grp:0' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /a\.ts/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\*\.md/ })).toBeDefined()
})

test('an expanded group is left alone', async ($, on) => {
  seat(on, {})
  on('ui.render', ($$, e) => { const { Text } = $$.ui.resolve(e); return <Text>row</Text> })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  const calls = [{ tool: 'Read', input: { file_path: '/w/a.ts' }, isRunning: false }]
  const open = await groupOf($, calls, { isExpanded: true })
  expect(await open.find({ key: 'grp:0' })).toBeUndefined()
  await open.unmount()
  const none = await groupOf($, [{ tool: 'Bash', input: { command: 'ls' }, isRunning: false }])
  expect(await none.find({ key: 'grp:0' })).toBeUndefined()
})

// Mermaid fences.
const FLOW = '```mermaid\nflowchart LR\n  A[Alpha] --> B[Beta]\n```'
const FLOW_SRC = 'flowchart LR\n  A[Alpha] --> B[Beta]'
const mmdKeys = async (ui: { findAll: (q: { type: string }) => Promise<{ key: string | undefined }[]> }) =>
  (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '').filter(k => k.startsWith('mmd-'))

test('a mermaid fence draws as a diagram', async ($, on) => {
  seat(on, { '/x/a.md': `intro\n\n${FLOW}\n\nafter` })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Alpha/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Beta/ })).toBeDefined()
  const keys = await mmdKeys(ui)
  expect(keys.some(k => k.startsWith('mmd-d:'))).toBe(true)
  expect(keys.some(k => k.startsWith('mmd-c:'))).toBe(true)
  expect(await ui.find({ type: 'Markdown', text: /flowchart LR/ })).toBeUndefined()
  await ui.unmount()
})

test('a mermaid fence draws as a diagram with click to copy off', { options: { clickToCopy: false } }, async ($, on) => {
  seat(on, { '/x/a.md': FLOW })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Alpha/ })).toBeDefined()
  expect((await mmdKeys(ui)).length).toBeGreaterThan(0)
  await ui.unmount()
})

test('‹› code shows the source and ◇ diagram goes back', async ($, on) => {
  seat(on, { '/x/a.md': FLOW })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const keys = await mmdKeys(ui)
  const code = keys.find(k => k.startsWith('mmd-c:'))!
  const dia = keys.find(k => k.startsWith('mmd-d:'))!
  await ui.press({ key: code })
  expect((await ui.find({ type: 'Markdown', text: /flowchart LR/ }))?.text).toContain('flowchart LR')
  expect(await ui.find({ type: 'Text', text: /Alpha.*Beta|─/ })).toBeUndefined()
  await ui.press({ key: dia })
  expect(await ui.find({ type: 'Text', text: /Alpha/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: /flowchart LR/ })).toBeUndefined()
  await ui.unmount()
})

test('⧉ copy copies the diagram source', async ($, on) => {
  seat(on, { '/x/a.md': FLOW })
  const { copied, toasts } = clipboard(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const copy = (await mmdKeys(ui)).find(k => k.startsWith('mmd-copy:'))!
  await ui.press({ key: copy })
  expect(copied).toEqual([FLOW_SRC])
  expect(toasts).toEqual(['Copied the diagram source'])
  await ui.unmount()
})

test('the same diagram twice switches one at a time', async ($, on) => {
  seat(on, { '/x/a.md': `${FLOW}\n\nbetween\n\n${FLOW}` })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const codes = (await mmdKeys(ui)).filter(k => k.startsWith('mmd-c:'))
  expect(codes.length).toBe(2)
  expect(new Set(codes).size).toBe(2)
  await ui.press({ key: codes[0]! })
  expect((await ui.findAll({ type: 'Markdown', text: /flowchart LR/ })).length).toBe(1)
  expect((await ui.findAll({ type: 'Text', text: /Alpha/ })).length).toBeGreaterThan(0)
  await ui.unmount()
})

test('an unclosed mermaid fence in a reply shows the code and why', async ($, on) => {
  seat(on, {})
  const messages = [
    { role: 'user', text: 'draw', toolUses: [] },
    { role: 'assistant', text: 'Here:\n\n```mermaid\nflowchart TD\n  A -->', toolUses: [], uuid: 'z1' },
  ]
  on('session.messages', () => ({ value: messages }) as never)
  on('ui.toast', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/w' }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '--reply', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'doc' })).toBeDefined()
  const shown = (await ui.find({ key: 'doc' }))?.text ?? ''
  // The fence is closed for the reader: the drawing is a node with the label A, not code.
  expect(shown).toContain('┌───┐')
  expect(shown).toContain('│ A │')
  expect(await ui.find({ type: 'Markdown', text: /flowchart TD/ })).toBeUndefined()
  await ui.unmount()
})

test('pie shows its code with the reason', async ($, on) => {
  seat(on, { '/x/a.md': '```mermaid\npie\n  "a" : 1\n```' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Couldn't draw this diagram: pie diagrams aren't drawn yet/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: /"a" : 1/ })).toBeDefined()
  expect(await ui.find({ key: 'code:0' })).toBeUndefined()
  await ui.unmount()
})

test('other code blocks are unchanged by mermaid', async ($, on) => {
  seat(on, { '/x/a.md': '```js\nlet a = 1\n```' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'code:0' })).toBeDefined()
  expect(await mmdKeys(ui)).toEqual([])
  await ui.unmount()
})

// Distinct diagrams, so that each one is an engine call.
const distinct = (count: number, steps = 12) => Array.from({ length: count }, (_, i) =>
  '```mermaid\nflowchart TD\n' + Array.from({ length: steps }, (_, k) => `  N${k}[D${i} step ${k}] --> N${k + 1}[D${i} step ${k + 1}]`).join('\n') + '\n```').join('\n\n')

// Wait for the pane to stop saying drawing…, a tick of the clock at a time.
const settle = async (ui: { findAll: (q: { type: string; text: RegExp }) => Promise<unknown[]> }) => {
  for (let k = 0; k < 400 && (await ui.findAll({ type: 'Text', text: /^drawing…$/ })).length > 0; k++)
    await new Promise(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(() => r(undefined), 5))
}

test('diagrams join the budget', async ($, on) => {
  seat(on, { '/x/a.md': distinct(160) })
  on('clock.after', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(ui)
  expect(await ui.find({ key: 'doc' })).toBeDefined()
  // The first blocks drew; the drawn ones used the budget up, and the rest say so.
  expect(await ui.find({ type: 'Text', text: /D0 step 0/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Couldn't draw this diagram: the pane is full/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^drawing…$/ })).toBeUndefined()
  await ui.unmount()
})

test('only one diagram is drawn on the first render', async ($, on) => {
  // As many as a file the pane draws whole holds (95 KB; the test's file reports 10 bytes).
  const doc = distinct(150)
  expect(doc.length).toBeLessThan(95000)
  seat(on, { '/x/a.md': doc })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.findAll({ type: 'Text', text: /^drawing…$/ })).length).toBe(149)
  await ui.unmount()
})

// With the cache too small to hold what is drawn, a block is drawn once and then says so:
// nothing keeps drawing, and no tick is left pending.
const tiny = (name: string, count: number, steps: number) =>
  test(name, { options: { mermaidCacheChars: 50 } }, async ($, on) => {
    seat(on, { '/x/a.md': distinct(count, steps) })
    let pending = 0
    let asked = 0
    on('clock.after', () => { asked++; pending++; return Promise.resolve({ value: undefined }).finally(() => { pending-- }) })
    on('clock.every', () => ({ value: undefined }))
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await settle(ui)
    expect(await ui.find({ type: 'Text', text: /^drawing…$/ })).toBeUndefined()
    const before = asked
    for (let k = 0; k < 5; k++) await new Promise(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(() => r(undefined), 20))
    expect(asked).toBe(before)
    expect(pending).toBe(0)
    expect(await ui.find({ key: 'doc' })).toBeDefined()
    await ui.unmount()
  })
tiny('a diagram bigger than the cache is not drawn again and again', 3, 8)
tiny("many big diagrams that don't all fit in the cache settle", 12, 3)

test('a file with many diagrams draws one per render and fills in', async ($, on) => {
  seat(on, { '/x/a.md': distinct(4, 2) })
  // The clock waits until the test lets a tick go; the callback then runs and a render follows.
  const ticks: (() => void)[] = []
  on('clock.after', () => new Promise(done => { ticks.push(() => done({ value: undefined })) }))
  on('clock.every', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.findAll({ type: 'Text', text: /^drawing…$/ })).length).toBe(3)
  // Each tick of the clock draws the next one.
  const left = async () => (await ui.findAll({ type: 'Text', text: /^drawing…$/ })).length
  for (const want of [2, 1, 0]) {
    expect(ticks.length).toBe(1)      // one tick waits at a time
    ticks.shift()!()
    await new Promise(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(() => r(undefined), 20))
    expect(await left()).toBe(want)
  }
  expect((await ui.findAll({ type: 'Text', text: /^drawing…$/ })).length).toBe(0)
  for (const i of [0, 1, 2, 3]) expect(await ui.find({ type: 'Text', text: new RegExp(`D${i} step 0`) })).toBeDefined()
  await ui.unmount()
})

test('a diagram in code view is never drawn', async ($, on) => {
  seat(on, { '/x/a.md': distinct(3, 2) })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // The first render drew block 0; 1 and 2 wait. Switching 1 to code leaves the one
  // engine call of the next render to block 2, which a drawn block 1 would have taken.
  expect((await ui.findAll({ type: 'Text', text: /^drawing…$/ })).length).toBe(2)
  const keys = await mmdKeys(ui)
  await ui.press({ key: keys.filter(k => k.startsWith('mmd-c:'))[1]! })
  expect(await ui.find({ type: 'Text', text: /^drawing…$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /D2 step 0/ })).toBeDefined()
  expect((await ui.find({ type: 'Markdown', text: /D1 step 0/ }))?.text).toContain('flowchart TD')
  await ui.unmount()
})

test('the cache keeps recently used diagrams', () => {
  const src = (k: number) => `flowchart LR\n  A${k} --> B${k}`
  const width = 59
  // Measure one drawing: the cap that holds two of them (and not three) follows from it.
  setCacheLimit(1_000_000)
  const one = drawMermaid(src(0), width)
  expect(one.ok).toBe(true)
  const per = `${width}\u0000${src(0)}`.length + (one.ok ? one.lines.reduce((a, l) => a + l.length + 1, 0) : 0)
  setCacheLimit(per * 2 + 8)
  drawMermaid(src(1), width)
  drawMermaid(src(2), width)       // holds 1 and 2 (0 went)
  drawMermaid(src(1), width)       // 1 used again: 2 is now the oldest
  drawMermaid(src(3), width)       // evicts the oldest
  expect(isCached(src(1), width)).toBe(true)
  expect(isCached(src(2), width)).toBe(false)
  expect(isCached(src(3), width)).toBe(true)
  expect(isCached(src(1), width + 1)).toBe(false)
  // A drawing over the cap alone stays: it is the newest.
  setCacheLimit(1)
  drawMermaid(src(4), width)
  expect(isCached(src(4), width)).toBe(true)
  setCacheLimit(2_000_000)
})

// .mmd and .mermaid files.
const MMD = 'graph TD\n  X[Ex] --> Y[Why]'

test('a .mmd file draws as a diagram', async ($, on) => {
  seat(on, { '/w/a.mmd': MMD })
  on('clock.after', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/w/a.mmd', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(ui)
  expect(await ui.find({ type: 'Text', text: /Ex/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Why/ })).toBeDefined()
  expect(await ui.find({ key: 'raw' })).toBeDefined()
  expect(await mmdKeys(ui)).toEqual(['mmd-copy:file'])
  expect(await ui.find({ key: 'outline' })).toBeUndefined()
  await ui.unmount()
})

test('raw on a .mmd file shows the code', async ($, on) => {
  seat(on, { '/w/a.mmd': MMD })
  on('clock.after', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/w/a.mmd', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(ui)
  await ui.press({ key: 'raw' })
  const code = await ui.find({ type: 'Code', text: /graph TD/ })
  expect(code).toBeDefined()
  expect(await mmdKeys(ui)).toEqual([])
  await ui.press({ key: 'raw' })
  await settle(ui)
  expect(await ui.find({ type: 'Text', text: /Why/ })).toBeDefined()
  await ui.unmount()
})

test('a .mermaid file with an error shows why', async ($, on) => {
  seat(on, { '/w/a.mermaid': 'flowchart XX\nnonsense --> B' })
  on('clock.after', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/w/a.mermaid', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(ui)
  expect(await ui.find({ type: 'Text', text: /Couldn't draw this diagram: syntax error: / })).toBeDefined()
  expect(await ui.find({ type: 'Code', text: /nonsense/ })).toBeDefined()
  await ui.unmount()
})

test('an empty .mmd file says its first line names no kind', async ($, on) => {
  seat(on, { '/w/a.mmd': '' })
  on('clock.after', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/w/a.mmd', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(ui)
  expect(await ui.find({ type: 'Text', text: /the first line doesn't name a diagram kind/ })).toBeDefined()
  await ui.unmount()
})

test('a changed .mmd file redraws', async ($, on) => {
  const files: Record<string, string> = { '/w/a.mmd': MMD }
  let mtime = 1
  on('command.register', () => ({ value: { command: 'view' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: mtime, isLink: false } }))
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.after', () => ({ value: undefined }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/w/a.mmd', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(ui)
  expect(await ui.find({ type: 'Text', text: /Why/ })).toBeDefined()
  // The test kit cannot fire the refresh timer, so the file is opened again: the new source
  // misses the cache, draws (through drawing…), and the final state is the new label.
  files['/w/a.mmd'] = 'graph TD\n  X[Ex] --> Y[Changed]'
  mtime = 2
  await $.command.run({ command: 'view', args: '/w/a.mmd', ...typed })
  await settle(ui)
  expect(await ui.find({ type: 'Text', text: /Changed/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Why/ })).toBeUndefined()
  await ui.unmount()
})

// Fix round 1: lines, find and the outline on diagram files.
const calm = (on: On) => { on('clock.after', () => ({ value: undefined })); on('clock.every', () => ({ value: undefined })) }

test('/view a.mmd:2 opens the code at that line', async ($, on) => {
  seat(on, { '/w/a.mmd': MMD })
  calm(on)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await $.command.run({ command: 'view', args: '/w/a.mmd:2', ...typed })
  await settle(ui)
  expect(await ui.find({ type: 'Code', text: /graph TD/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▶ line 2$/ })).toBeDefined()
  expect(await mmdKeys(ui)).toEqual([])
  await ui.unmount()
})

test('find on a .mmd file shows the code with the match', async ($, on) => {
  seat(on, { '/w/a.mmd': MMD })
  calm(on)
  on('ui.focus', () => ({}))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/w/a.mmd', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(ui)
  await ui.press({ key: 'key-find' })
  await $.ui.input({ plugin: 'file-viewer', key: 'find-input', text: 'Why', kind: 'change' })
  await $.ui.input({ plugin: 'file-viewer', key: 'find-input', text: 'Why' })
  expect(await ui.find({ type: 'Code', text: /graph TD/ })).toBeDefined()
  expect(await ui.find({ key: 'hit:1' })).toBeDefined()
  await ui.unmount()
})

test('o does nothing on a .mmd file, even after an outline was open on a .md', async ($, on) => {
  seat(on, { '/w/a.md': '# One\n\ntext', '/w/b.mmd': MMD })
  calm(on)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/w/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-outline' })
  expect(await ui.find({ key: 'outline' })).toBeDefined()
  await $.command.run({ command: 'view', args: '/w/b.mmd', ...typed })
  await settle(ui)
  expect(await ui.find({ key: 'outline' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Why/ })).toBeDefined()
  await ui.press({ key: 'key-outline' })
  await settle(ui)
  expect(await ui.find({ key: 'outline' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Why/ })).toBeDefined()
  await ui.unmount()
})

test('a .mmd drawing over the budget says the pane is full and shows the code', async ($, on) => {
  // 13.6 KB of source (under the 20 KB limit) that draws as about 365,000 characters.
  const big = 'sequenceDiagram\nparticipant ' + 'P'.repeat(60) + ' as ' + 'Q'.repeat(60) + '\n' + Array.from({ length: 1500 }, () => 'A->>B: m').join('\n')
  seat(on, { '/w/a.mmd': big })
  calm(on)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/w/a.mmd', ...typed })
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 }, surface: 'terminal' })
  await settle(ui)
  expect(await ui.find({ key: 'doc' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Couldn't draw this diagram: the pane is full/ })).toBeDefined()
  expect(await ui.find({ type: 'Code', text: /sequenceDiagram/ })).toBeDefined()
  await ui.unmount()
})

// Final fix wave.
const wait = (ms: number) => new Promise(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(() => r(undefined), ms))
const rawChip = async (ui: { find: (q: { key: string }) => Promise<{ props: Record<string, unknown> } | undefined> }) => (await ui.find({ key: 'raw' }))?.props.label

test('a line jump on a .mmd shows the code for that file only', async ($, on) => {
  seat(on, { '/w/a.mmd': MMD, '/w/b.md': '# Bee\n\ntext' })
  calm(on)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await $.command.run({ command: 'view', args: '/w/a.mmd:2', ...typed })
  await settle(ui)
  expect(await ui.find({ type: 'Code', text: /graph TD/ })).toBeDefined()
  // The next file draws formatted, and its chip offers raw.
  await $.command.run({ command: 'view', args: '/w/b.md', ...typed })
  expect(await ui.find({ type: 'Code' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Bee$/ })).toBeDefined()
  expect(await rawChip(ui)).toBe('raw')
  // A plain /view of the diagram file shows the diagram again.
  await $.command.run({ command: 'view', args: '/w/a.mmd', ...typed })
  await settle(ui)
  expect(await ui.find({ type: 'Code' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Why/ })).toBeDefined()
  expect(await rawChip(ui)).toBe('raw')
  await ui.unmount()
})

test('find on a .mmd shows the code for that file only; open on the way to a .mmd, it shows the code there', async ($, on) => {
  seat(on, { '/w/a.mmd': MMD, '/w/b.md': '# Bee\n\ntext', '/w/c.mmd': 'graph TD\n  P[Pea] --> Q[Queue]' })
  calm(on)
  on('ui.focus', () => ({}))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/w/a.mmd', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(ui)
  await ui.press({ key: 'key-find' })
  expect(await ui.find({ type: 'Code', text: /graph TD/ })).toBeDefined()
  await $.command.run({ command: 'view', args: '/w/b.md', ...typed })
  expect(await ui.find({ type: 'Code' })).toBeUndefined()
  expect(await rawChip(ui)).toBe('raw')
  // Find is still open: another diagram file opens at its code, where find has lines to mark.
  await $.command.run({ command: 'view', args: '/w/c.mmd', ...typed })
  await $.ui.input({ plugin: 'file-viewer', key: 'find-input', text: 'Queue', kind: 'change' })
  await $.ui.input({ plugin: 'file-viewer', key: 'find-input', text: 'Queue' })
  expect(await ui.find({ type: 'Code', text: /Queue/ })).toBeDefined()
  expect(await ui.find({ key: 'hit:1' })).toBeDefined()
  await ui.unmount()
})

test('a thousand and a half small fences stay within the drawing limits', async ($, on) => {
  seat(on, { '/x/a.md': Array.from({ length: 1500 }, () => '```mermaid\npie\n```').join('\n\n') })
  calm(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(ui)
  const tree = await ui.drawn()
  expect(JSON.stringify(tree).includes('not drawn')).toBe(false)
  expect(nodeCount(tree)).toBeLessThan(20000)
  expect(await ui.find({ type: 'Text', text: /Couldn't draw this diagram: pie diagrams aren't drawn yet/ })).toBeDefined()
  await ui.unmount()
})

test('a changed diagram is drawn as narrow as a changed table, beside the change bar', async ($, on) => {
  const width = PANE.props.bodyColumns - 4
  // A box exactly as wide as the pane: it fits at full width, not 2 columns narrower.
  const box = (k: number) => `flowchart TD\n  A[${'x'.repeat(k)}]`
  let k = 1
  while (k < width) { const r = drawMermaid(box(k), 1000); if (r.ok && Math.max(...r.lines.map(l => l.length)) === width) break; k++ }
  expect(drawMermaid(box(k), width).ok).toBe(true)
  const files: Record<string, string> = { '/x/a.md': 'intro' }
  seat(on, files)
  calm(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.unmount()
  files['/x/a.md'] = 'intro\n\n```mermaid\n' + box(k) + '\n```'
  const again = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await settle(again)
  expect(await again.find({ key: 'gutter' })).toBeDefined()
  expect(await again.find({ type: 'Text', text: new RegExp(`too wide for the pane \\(${width} columns, the pane has ${width - 2}\\)`) })).toBeDefined()
  await again.unmount()
})

test('a redraw tick that never comes back is asked for again after a second', async ($, on) => {
  // Each view of a.md draws one more diagram; two are still waiting at the last.
  seat(on, { '/x/a.md': distinct(5, 2), '/x/b.md': 'bee' })
  let asked = 0
  on('clock.after', () => { asked++; return new Promise(() => {}) })
  on('clock.every', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const again = async () => {
    await $.command.run({ command: 'view', args: '/x/b.md', ...typed })
    await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
    expect(await ui.find({ type: 'Text', text: /^drawing…$/ })).toBeDefined()
  }
  const first = asked
  await again()
  expect(asked).toBe(first)            // one tick waits at a time
  await wait(1100)
  await again()
  expect(asked).toBe(first + 1)        // a tick gone for over a second no longer counts
  await ui.unmount()
})

// With the cache holding only the newest drawing: block 0 draws, then block 1 draws and the
// cache lets block 0 go. The next render can't draw block 0 again on its own.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const evicted = async ($: any, on: On, files: Record<string, string>) => {
  seat(on, files)
  const ticks: (() => void)[] = []
  on('clock.after', () => new Promise(done => { ticks.push(() => done({ value: undefined })) }))
  on('clock.every', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  ticks.shift()!()
  await wait(20)
  expect(await ui.find({ type: 'Text', text: /D0 step 0/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /D1 step 0/ })).toBeDefined()
  return ui
}

test('a diagram the cache let go says it was drawn before; a path change draws it again', { options: { mermaidCacheChars: 50 } }, async ($, on) => {
  const ui = await evicted($, on, { '/x/a.md': distinct(2, 2), '/x/b.md': 'bee' })
  // Block 1 to code: the render that follows finds block 0 gone from the cache.
  await ui.press({ key: (await mmdKeys(ui)).filter(k => k.startsWith('mmd-c:'))[1]! })
  expect(await ui.find({ type: 'Text', text: /Couldn't draw this diagram: drawn before; reopen the file to draw it again/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /the pane is full/ })).toBeUndefined()
  await $.command.run({ command: 'view', args: '/x/b.md', ...typed })
  await $.command.run({ command: 'view', args: '/x/a.md', ...typed })
  expect(await ui.find({ type: 'Text', text: /D0 step 0/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /drawn before/ })).toBeUndefined()
  await ui.unmount()
})

test('a diagram switched to code and back draws again, even after the cache let it go', { options: { mermaidCacheChars: 50 } }, async ($, on) => {
  const ui = await evicted($, on, { '/x/a.md': distinct(2, 2) })
  const keys = await mmdKeys(ui)
  await ui.press({ key: keys.filter(k => k.startsWith('mmd-c:'))[0]! })
  expect((await ui.find({ type: 'Markdown', text: /D0 step 0/ }))?.text).toContain('flowchart TD')
  await ui.press({ key: keys.filter(k => k.startsWith('mmd-d:'))[0]! })
  // Drawn, not refused (a refused block shows its code as Markdown).
  expect(await ui.find({ type: 'Text', text: /D0 step 0/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: /D0 step 0/ })).toBeUndefined()
  await ui.unmount()
})
