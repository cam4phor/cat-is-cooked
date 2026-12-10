import { expect, test } from 'claude-code/testing'
import { compactHeading, historyMarkdown, parseLines, tildeAll, walkBack } from '../hooks/transcript'
import type { Node, Turn } from '../hooks/transcript'

const L = (o: unknown) => JSON.stringify(o)
const T = (m: number) => new Date(2026, 11, 3, 10, m).toISOString()

test('parseLines keeps the chain and picks turns', () => {
  const lines = [
    L({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: T(52), message: { role: 'user', content: 'fix the cart' } }),
    L({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: T(53), message: { content: [
      { type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'On it.' },
      { type: 'tool_use', name: 'Read', input: { file_path: 'src/a.ts' } }] } }),
    L({ type: 'user', uuid: 'u2', parentUuid: 'a1', timestamp: T(54), message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } }),
    L({ type: 'user', uuid: 'u3', parentUuid: 'u2', isMeta: true, timestamp: T(54), message: { role: 'user', content: 'meta' } }),
    L({ type: 'assistant', uuid: 's1', parentUuid: 'u3', isSidechain: true, timestamp: T(54), message: { content: [{ type: 'text', text: 'sub' }] } }),
    L({ type: 'last-prompt', leafUuid: 's1' }),
    L({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: null, logicalParentUuid: 's1', timestamp: T(55), compactMetadata: { trigger: 'auto', preTokens: 1, postTokens: 1 } }),
    '{"type":"user"',
  ]
  const p = parseLines(lines.join('\n'), 'self')
  expect(p.nodes.length).toBe(lines.filter(l => l.includes('"uuid"')).length)
  const turns = p.nodes.map(n => n.turn).filter(Boolean) as Turn[]
  expect(turns.map(t => t.kind)).toEqual(['prompt', 'reply', 'compact'])
  const reply = turns[1] as Extract<Turn, { kind: 'reply' }>
  expect(reply.tools).toEqual(['Read(src/a.ts)'])
  expect(reply.text).toBe('On it.')
  expect(p.nodes.find(n => n.uuid === 'c1')?.parent).toBe('s1')
})

test('parseLines reads parents, title and leaf', () => {
  const p = parseLines([
    L({ type: 'derived-from', sessions: [{ id: 'self', via: 'resume' }, { id: 'p1', via: 'fork' }, { id: 'p2', via: 'compact' }] }),
    L({ type: 'ai-title', aiTitle: 'AI' }),
    L({ type: 'custom-title', customTitle: 'Mine' }),
    L({ type: 'ai-title', aiTitle: 'AI2' }),
    L({ type: 'user', uuid: 'u1', message: { content: 'hi' }, timestamp: T(1) }),
    L({ type: 'last-prompt', leafUuid: 'u1' }),
    L({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { content: [{ type: 'text', text: 'hello' }] }, timestamp: T(2) }),
  ].join('\n'), 'self')
  expect(p.lineage).toEqual({ parent: { id: 'p2', via: 'compact' }, link: { id: 'p1', via: 'fork' } })
  expect(p.title).toBe('Mine')
  expect(p.leaf).toBe('a1')   // where the path ends, not where last-prompt points
})

test('the walk starts at the last main-path entry, so a reply written after last-prompt shows', () => {
  const lines = [
    L({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: T(1), message: { content: 'read three files, reply ok' } }),
    L({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: T(2), message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a.md' } }] } }),
    L({ type: 'user', uuid: 't1', parentUuid: 'a1', timestamp: T(2), message: { content: [{ type: 'tool_result', content: 'x' }] } }),
    L({ type: 'last-prompt', leafUuid: 'u1' }),
    L({ type: 'attachment', uuid: 'at1', parentUuid: 't1', timestamp: T(3) }),
    L({ type: 'assistant', uuid: 'a2', parentUuid: 'at1', timestamp: T(3), message: { content: [{ type: 'text', text: 'ok' }] } }),
    L({ type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a2', timestamp: T(3) }),
    L({ type: 'assistant', uuid: 's1', parentUuid: 'd1', isSidechain: true, timestamp: T(4), message: { content: [{ type: 'text', text: 'sub' }] } }),
    L({ type: 'last-prompt', leafUuid: 'u1' }),
  ]
  const p = parseLines(lines.join('\n'), 'self')
  expect(p.leaf).toBe('d1')
  const { shown } = walkBack(p.nodes, p.leaf)
  expect(shown.map(t => t.uuid)).toEqual(['u1', 'a1', 'a2'])
  expect(historyMarkdown(shown, [], 0)).toContain('ok')
})

test('a lineage list names the nearest ancestor: the last compact or clear, and the last fork or launch', () => {
  const p = parseLines(L({ type: 'derived-from', sessions: [
    { id: 'a', via: 'resume' }, { id: 'a', via: 'compact' }, { id: 'a', via: 'fork' }, { id: 'b', via: 'compact' },
    { id: 'c', via: 'launch' }, { id: 'b', via: 'fork' }, { id: 'self', via: 'compact' }, { id: '../x', via: 'clear' },
  ] }), 'self')
  expect(p.lineage).toEqual({ parent: { id: 'b', via: 'compact' }, link: { id: 'b', via: 'fork' } })
  expect(parseLines(L({ type: 'user', uuid: 'u', message: { content: 'x' } }), 'self').lineage).toBeUndefined()
})

const user = (uuid: string, content: unknown, extra: Record<string, unknown> = {}) =>
  L({ type: 'user', uuid, parentUuid: null, timestamp: T(1), message: { role: 'user', content }, ...extra })
const promptsOf = (...lines: string[]) =>
  parseLines(lines.join('\n'), 'self').nodes.flatMap(n => (n.turn?.kind === 'prompt' ? [n.turn.text] : []))

test('only what the person typed is a prompt: notifications and command output are not', () => {
  expect(promptsOf(
    user('n1', '<task-notification>\n<task-id>x</task-id>\n</task-notification>', { origin: { kind: 'task-notification' } }),
    user('n2', 'from a peer', { origin: { kind: 'peer' } }),
    user('h1', 'typed by hand', { origin: { kind: 'human' } }),
    user('c1', '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>sonnet</command-args>'),
    user('c2', '<command-message>exit</command-message>\n<command-name>/exit</command-name>\n<command-args></command-args>', { origin: { kind: 'human' } }),
    user('b1', '<bash-input>ls -la</bash-input>'),
    user('b2', '<bash-stdout>a\nb</bash-stdout><bash-stderr></bash-stderr>'),
    user('b3', '<bash-stderr>oops</bash-stderr>'),
    user('o1', '<local-command-stdout>Set model to sonnet</local-command-stdout>'),
    user('m1', 'mentions <command-name>/x</command-name> mid-sentence'),
  )).toEqual(['typed by hand', '/model sonnet', '/exit', '! ls -la', 'mentions <command-name>/x</command-name> mid-sentence'])
})

test('a prompt with an image keeps its text and marks the image', () => {
  expect(promptsOf(
    user('i1', [{ type: 'text', text: 'look at this' }, { type: 'image', source: {} }], { origin: { kind: 'human' } }),
    user('i2', [{ type: 'image', source: {} }, { type: 'image', source: {} }, { type: 'text', text: 'and these' }]),
    user('t1', [{ type: 'tool_result', content: 'x' }, { type: 'text', text: 'not a prompt' }]),
    user('r1', [{ type: 'text', text: '[Request interrupted by user for tool use]' }]),
  )).toEqual(['look at this\n\n[image]', 'and these\n\n[image] [image]'])
})

test("Claude's own headings sit below the history's, and code is left alone", () => {
  const reply = '# Plan\n\nintro\n\n## Steps\n\n```sh\n# a comment\n## another\n```\n\n~~~\n# tilde fence\n~~~\n\n#### Four\n\n###### Six'
  const md = historyMarkdown([
    { kind: 'prompt', uuid: 'p', at: T(1), text: 'go' },
    { kind: 'reply', uuid: 'r', at: T(2), text: reply, tools: [] },
  ], [], 0)
  expect(md).toContain('\n### Plan\n')
  expect(md).toContain('\n#### Steps\n')
  expect(md).toContain('```sh\n# a comment\n## another\n```')
  expect(md).toContain('~~~\n# tilde fence\n~~~')
  expect(md).toContain('\n###### Four\n')
  expect(md).toContain('\n###### Six')
  // Outside the code, the only top two levels are the history's own.
  const outside = md.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '')
  expect(outside.split('\n').filter(l => /^#{1,2} /.test(l)).every(l => /^# \d+ \w{3}$|^## You · /.test(l))).toBe(true)
})

const toolsOf = (...blocks: unknown[]) => {
  const p = parseLines(L({ type: 'assistant', uuid: 'a', timestamp: T(1), message: { content: blocks } }), 'self')
  return (p.nodes[0]?.turn as Extract<Turn, { kind: 'reply' }>).tools
}

test('a tool line names what the call is about, or has no parens', () => {
  expect(toolsOf(
    { type: 'tool_use', name: 'Agent', input: { description: 'Find the bug', prompt: 'a long brief '.repeat(20), subagent_type: 'general-purpose' } },
    { type: 'tool_use', name: 'SendMessage', input: { to: 'reviewer', message: 'a long message '.repeat(20), summary: 'status' } },
    { type: 'tool_use', name: 'SendMessage', input: { to: 'reviewer', message: 'm', summary: 'a summary far too long to sit in a tool line at all' } },
    { type: 'tool_use', name: 'Custom', input: { n: 5, long: 'z'.repeat(200), mode: 'fast' } },
    { type: 'tool_use', name: 'TodoWrite', input: { todos: [{ content: 'x' }] } },
    { type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } },
  )).toEqual(['Agent(Find the bug)', 'SendMessage(reviewer · status)', 'SendMessage(reviewer)', 'Custom(fast)', 'TodoWrite', 'Bash(npm test)'])
})

test('a rewind from a turn-less entry is marked where the earlier attempt branched off', () => {
  const lines = [
    L({ type: 'user', uuid: 'p1', parentUuid: null, timestamp: T(1), message: { content: 'first' } }),
    L({ type: 'assistant', uuid: 'r1', parentUuid: 'p1', timestamp: T(2), message: { content: [{ type: 'text', text: 'one' }] } }),
    L({ type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'r1', timestamp: T(2) }),
    L({ type: 'user', uuid: 'x1', parentUuid: 'd1', timestamp: T(3), message: { content: 'abandoned' } }),
    L({ type: 'assistant', uuid: 'xr', parentUuid: 'x1', timestamp: T(3), message: { content: [{ type: 'text', text: 'gone' }] } }),
    L({ type: 'user', uuid: 'p2', parentUuid: 'd1', timestamp: T(4), message: { content: 'second' } }),
    L({ type: 'assistant', uuid: 'r2', parentUuid: 'p2', timestamp: T(5), message: { content: [{ type: 'text', text: 'two' }] } }),
  ]
  const p = parseLines(lines.join('\n'), 'self')
  const w = walkBack(p.nodes, p.leaf)
  expect(w.rewoundAt).toEqual(['d1'])
  const md = historyMarkdown(w.shown, w.rewoundAt, 0)
  const mark = md.indexOf('↺ rewound here')
  expect(mark).toBeGreaterThan(md.indexOf('one'))
  expect(mark).toBeLessThan(md.search(/## You · \d\d:\d\d · second/))
  expect(md).not.toContain('abandoned')
})

test('a cut heading never splits a character', () => {
  const text = `${'a'.repeat(49)}🎉 and more`
  const md = historyMarkdown([{ kind: 'prompt', uuid: 'p', at: T(1), text }], [], 0)
  const heading = md.split('\n').find(l => l.startsWith('## You'))!
  expect(heading.endsWith(`${'a'.repeat(49)}🎉`)).toBe(true)
  const long = toolsOf({ type: 'tool_use', name: 'Bash', input: { command: `${'b'.repeat(59)}🎉 tail` } })[0]!
  expect(historyMarkdown([{ kind: 'reply', uuid: 'r', at: T(1), text: '', tools: [long] }], [], 0)).toContain(`Bash(${'b'.repeat(59)}🎉)`)
})

const prompt = (uuid: string, parent?: string): Node => ({ uuid, parent, turn: { kind: 'prompt', uuid, at: T(1), text: uuid } })
const reply = (uuid: string, parent?: string): Node => ({ uuid, parent, turn: { kind: 'reply', uuid, at: T(2), text: uuid, tools: [] } })

test('walkBack follows the path and marks a rewind', () => {
  const nodes = [prompt('a'), reply('b', 'a'), prompt('x', 'a'), reply('c', 'b')]
  const r = walkBack(nodes, 'c')
  expect(r.shown.map(t => t.uuid)).toEqual(['a', 'b', 'c'])
  expect(r.rewoundAt).toEqual(['a'])
  expect(r.next).toBeUndefined()
  expect(walkBack([reply('b', 'gone')], 'b').next).toBe('gone')
})

test('walkBack finds a rewind when the stray and its parent are in separate pages', () => {
  const strays = new Set<string>()
  const late = walkBack([prompt('x', 'a'), reply('c', 'b')], 'c', strays)
  expect(late.rewoundAt).toEqual([])
  expect(late.next).toBe('b')
  const early = walkBack([prompt('a'), reply('b', 'a')], late.next, strays)
  expect(early.shown.map(t => t.uuid)).toEqual(['a', 'b'])
  expect(early.rewoundAt).toEqual(['a'])
})

test("the cut line goes where Claude's memory starts", () => {
  const turns: Turn[] = [
    { kind: 'prompt', uuid: 'p1', at: T(1), text: 'first' },
    { kind: 'reply', uuid: 'r1', at: T(2), text: 'one', tools: [] },
    { kind: 'prompt', uuid: 'p2', at: T(3), text: 'second' },
    { kind: 'reply', uuid: 'r2', at: T(4), text: 'two', tools: ['Read(a)'] },
    { kind: 'compact', uuid: 'c', at: T(5), trigger: 'auto', pre: 142000, post: 18000, keptFrom: 'p2' },
  ]
  const md = historyMarkdown(turns, [], Date.now())
  const cut = md.indexOf('✂ Compacted')
  expect(cut).toBeGreaterThan(-1)
  expect(cut).toBeLessThan(md.search(/## You · \d\d:\d\d · second/))
  expect(md.split("*kept in Claude's memory*").length).toBe(2)
  expect(md.indexOf("*kept in Claude's memory*")).toBeGreaterThan(md.search(/## You · \d\d:\d\d · second/))
  expect(md).toContain('from 142k to 18k tokens')
  expect(md).toContain('`● Read(a)`')
  expect(md).toMatch(/> second/)
  expect(compactHeading(turns[4] as never)).toContain('(auto)')
})

test('the cut line finds a head that is a thinking-only entry', () => {
  const lines = [
    L({ type: 'user', uuid: 'p1', timestamp: T(1), message: { content: 'first' } }),
    L({ type: 'assistant', uuid: 'r1', parentUuid: 'p1', timestamp: T(2), message: { content: [{ type: 'text', text: 'one' }] } }),
    L({ type: 'assistant', uuid: 'th', parentUuid: 'r1', timestamp: T(3), message: { content: [{ type: 'thinking', thinking: 'hm' }] } }),
    L({ type: 'assistant', uuid: 'r2', parentUuid: 'th', timestamp: T(4), message: { content: [{ type: 'text', text: 'two' }] } }),
    L({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: 'r2', timestamp: T(5),
      compactMetadata: { trigger: 'auto', preTokens: 142000, postTokens: 18000, preservedSegment: { headUuid: 'th', anchorUuid: 'x', tailUuid: 'r2' } } }),
  ]
  const nodes = parseLines(lines.join('\n'), 'self').nodes
  const { shown } = walkBack(nodes, 'c1')
  const md = historyMarkdown(shown, [], Date.now())
  const cut = md.indexOf('✂ Compacted')
  expect(cut).toBeGreaterThan(md.indexOf('**Claude**'))
  expect(cut).toBeLessThan(md.indexOf('two'))
  expect(md.indexOf('one')).toBeLessThan(cut)
  expect(md.indexOf('first')).toBeLessThan(cut)
  expect(md.split("*kept in Claude's memory*").length).toBe(2)
  expect(md.indexOf("*kept in Claude's memory*")).toBeGreaterThan(cut)
  expect(md.indexOf("*kept in Claude's memory*")).toBeLessThan(md.indexOf('two'))
})

test('a head after the boundary keeps the cut at the boundary', () => {
  const turns: Turn[] = [
    { kind: 'prompt', uuid: 'p1', at: T(1), text: 'first' },
    { kind: 'compact', uuid: 'c', at: T(2), trigger: 'auto', pre: 2000, post: 1000, keptFrom: 'later' },
    { kind: 'prompt', uuid: 'later', at: T(3), text: 'after' },
  ]
  const md = historyMarkdown(turns, [], Date.now())
  expect(md.indexOf('first')).toBeLessThan(md.indexOf('✂ Compacted'))
  expect(md.indexOf('✂ Compacted')).toBeLessThan(md.indexOf('after'))
  expect(md).not.toContain("kept in Claude's memory")
})

test('tool lines write home paths from ~, every one, and only whole ones', () => {
  const md = historyMarkdown([{ kind: 'reply', uuid: 'r', at: T(1), text: '', tools: ['Bash(W=/h/me/x && cat "/h/me" /h/meme/z)'] }], [], 0, '/h/me')
  expect(md).toContain('● Bash(W=~/x && cat "~" /h/meme/z)')
  expect(tildeAll('/h/me/a /x/h/me/b', '/h/me')).toBe('~/a /x/h/me/b')
  expect(tildeAll('/h/me/a', undefined)).toBe('/h/me/a')
})
