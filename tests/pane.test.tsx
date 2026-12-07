import { columnWidths } from '../hooks/register'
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
