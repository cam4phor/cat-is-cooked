import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

type Any = any
const PANE = {
  plugin: 'file-viewer', component: 'Pane', requestId: 'file-viewer',
  props: { title: 'Status', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const
const typed = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

const seat = (on: On) => {
  const s = { hints: [] as (string | undefined)[], filled: [] as string[], copied: [] as string[], tools: [] as Any[], kept: [] as Any[] }
  on('command.register', () => ({ value: { command: 'view' } }))
  on('tool.register', (_, e: Any) => { s.tools.push(e); return { value: { tool: 'mcp__file-viewer__status' } } } )
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', (_, e: Any) => { s.hints.push(e.text); return { value: undefined } })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.copy', (_, e: Any) => { s.copied.push(e.text); return { value: { isCopied: true } } })
  on('prompt.fill', (_, e: Any) => { s.filled.push(e.text); return { isFilled: true } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/w/app' }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: 'text' }))
  on('tool.call', { tool: 'Write' }, () => ({ result: {} }) as Any)
  on('tool.call', { tool: 'Bash' }, () => ({ result: {} }) as Any)
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e: Any) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e: Any) => ({ text: e.answer }))
  on('state.set', (_, e: Any, next: Any) => { if (e.key === 'status') s.kept.push(e.lasts); return next(e) })
  on('process.run', (_, e: Any) => {
    const out = e.argv.includes('rev-parse') ? '/w/app\n' : '## feat/x...origin/feat/x\n M a.ts\n'
    return { value: { exitCode: 0, stdout: out, stderr: '' } } as Any
  })
  return s
}
const start = async ($: Any) => {
  await $.session.start({ cwd: '/w/app', surface: 'terminal', isInteractive: true })
}
const report = ($: Any, input: Any) => $.tool.call({ tool: 'mcp__file-viewer__status', ...input })
const turn = async ($: Any, text: string) => {
  await $.turn.start({ text: 'go', turnId: 't' })
  return () => $.turn.complete({ answer: text, turnId: 't', reason: 'answer' })
}

test('the page draws what Claude reported: sticky lines above the part that scrolls', async ($, on) => {
  const s = seat(on)
  await start($)
  expect(s.tools.map(t => [t.name, t.isDeferred])).toEqual([['status', false]])
  await report($, { sticky: ['Goal: ship it'], needs: ['Pick A or B?', { text: 'Merge it?', sticky: true }], where: [{ label: 'PR', target: 'https://x.test/17' }], progress: { done: 1, total: 4 } })
  await $.command.run({ command: 'view', args: '--status', ...typed })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface } as Any)
    const sticky = await ui.find({ key: 'sticky' }), doc = await ui.find({ key: 'doc' })
    if (surface === 'terminal') expect(doc?.props.overflowY).toBe('scroll')
    for (const t of ['Goal: ship it', 'Merge it?', '1 of 4']) expect(sticky?.text).toContain(t)
    for (const t of ['NEEDS YOU (2)', 'Pick A or B?', 'WHERE THINGS ARE']) expect(doc?.text).toContain(t)
    expect(doc?.text).not.toContain('Goal: ship it')
    expect((await ui.find({ key: 'repo0:open' }))?.props.label).toBe('app · feat/x · 1 not committed')
    expect((await ui.find({ key: 'place0:open' }))?.props.label).toBe('x.test/17')
    expect((await ui.find({ key: 'footer' }))?.text).toContain('waiting for you')
    expect(await ui.find({ key: 'find' })).toBeUndefined()
    await ui.unmount()
  }
  expect(s.hints.at(-1)).toBe('▰▰▰▱▱▱▱▱▱▱ 1 of 4   ● 2 need you · /view --status')
  expect(s.kept.every(k => k === 'transcript')).toBe(true)
})

test('answer, ✓ and ✕, and a link', async ($, on) => {
  const s = seat(on)
  await start($)
  await report($, { sticky: ['Goal'], needs: ['Pick A or B?'], where: [{ label: 'PR', target: 'https://x.test/17' }] })
  await $.command.run({ command: 'view', args: '--status', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' } as Any)
  await ui.press({ key: 'need0:answer' })
  expect(s.filled).toEqual(['About "Pick A or B?": '])
  await ui.press({ key: 'place0:open' })
  expect(s.copied).toEqual(['https://x.test/17'])
  await ui.press({ key: 'need0:done' })
  await ui.press({ key: 'top0:done' })
  expect((await ui.find({ key: 'doc' }))?.text).toContain('Nothing right now')
  expect(await ui.find({ key: 'sticky' })).toBeUndefined()
  expect(s.hints.at(-1)).toBeUndefined()
  const again = await report($, { sticky: ['Goal'], needs: ['Pick A or B?'] })
  expect(JSON.stringify(again)).toContain('took down')
  expect(await ui.find({ key: 'need0' })).toBeUndefined()
  await ui.unmount()
})

test('a question Claude did not list shows up, and goes with the next message of the person only', async ($, on) => {
  const s = seat(on)
  await start($)
  await (await turn($, 'Done.\n\nWant me to merge it?'))()
  expect(s.hints.at(-1)).toContain('1 needs you')
  await $.prompt.submit({ text: 'a task ended', origin: { kind: 'task-notification' } } as Any)
  expect(s.hints.at(-1)).toContain('1 needs you')
  await $.prompt.submit({ text: 'yes', origin: { kind: 'composer' } } as Any)
  expect(s.hints.at(-1)).toBeUndefined()
  // One it did list in this turn is not added in other words.
  const end = await turn($, 'Done.\n\nShall I go on?')
  await report($, { needs: ['Approve the plan?'] })
  await end()
  expect(s.hints.at(-1)).toContain('1 needs you')
})

test('a full bar goes when the turn ends; one that is not full stays', async ($, on) => {
  const s = seat(on)
  await start($)
  let end = await turn($, 'Waiting for the build.')
  await report($, { progress: { done: 2, total: 5 } })
  await end()
  expect(s.hints.at(-1)).toContain('2 of 5')
  end = await turn($, 'All done.')
  await report($, { progress: { done: 5, total: 5 } })
  await end()
  expect(s.hints.at(-1)).toBeUndefined()
})

test('files Claude wrote fold out, and its own folder is left out', async ($, on) => {
  seat(on)
  await start($)
  for (const f of ['/w/app/plan.md', '/w/app/a.ts', '/h/.claude/jobs/x/note.ts']) await $.tool.call({ tool: 'Write', file_path: f, content: '' } as Any)
  await $.command.run({ command: 'view', args: '--status', ...typed })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' } as Any)
  expect((await ui.find({ key: 'docs-fold:open' }))?.props.label).toBe('1 file ▸')
  expect((await ui.find({ key: 'changed-fold:open' }))?.props.label).toBe('1 file ▸')
  await ui.press({ key: 'docs-fold:open' })
  expect(await ui.find({ key: 'docs:/w/app/plan.md' })).toBeDefined()
  await ui.unmount()
})

test('a helper of Claude\'s cannot write the page', async ($, on) => {
  const s = seat(on)
  await start($)
  const said = await $.tool.call({ tool: 'mcp__file-viewer__status', needs: ['Mine?'], agentId: 'a1' } as Any)
  expect(JSON.stringify(said)).toContain('Only the main conversation')
  expect(s.hints.at(-1)).toBeUndefined()
})
