import { expect, test } from 'claude-code/testing'
import { compactHeading, historyMarkdown, parseLines, walkBack } from '../hooks/transcript'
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
  ].join('\n'), 'self')
  expect(p.parents).toEqual([{ id: 'p1', via: 'fork' }, { id: 'p2', via: 'compact' }])
  expect(p.title).toBe('Mine')
  expect(p.leaf).toBe('u1')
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
