import { expect, test } from 'claude-code/testing'
import { drawMermaid, isMermaidPath, kindOf, mermaidKey } from '../hooks/mermaid'

const cp = (s: string) => Array.from(s).length

test('kindOf reads the header', () => {
  expect(kindOf('flowchart TD\nA-->B')).toBe('flowchart')
  expect(kindOf('%%{init: {"theme":"dark"}}%%\n%% hi\ngraph LR\nA-->B')).toBe('graph')
  expect(kindOf('---\ntitle: x\n---\nsequenceDiagram\nA->>B: hi')).toBe('sequenceDiagram')
  expect(kindOf('')).toBeUndefined()
})

test('a flowchart draws within the width', () => {
  const r = drawMermaid('flowchart TD\n  A[Start] --> B[End]', 60)
  expect(r.ok).toBe(true)
  if (!r.ok) return
  expect(r.lines.every(l => cp(l) <= 60)).toBe(true)
  const text = r.lines.join('\n')
  expect(text).toContain('Start')
  expect(text).toContain('End')
})

test('a diagram with front matter and init lines draws', () => {
  const r = drawMermaid('---\ntitle: x\n---\n%%{init: {"theme":"dark"}}%%\nflowchart LR\n A --> B', 80)
  expect(r.ok).toBe(true)
})

test('pie is not drawn yet', () => {
  expect(drawMermaid('pie\n "a": 1', 80)).toEqual({ ok: false, kind: 'pie', reason: "pie diagrams aren't drawn yet" })
})

test('a syntax error says so', () => {
  const r = drawMermaid('flowchart XX\nA-->B', 80)
  expect(r.ok).toBe(false)
  if (r.ok) return
  expect(r.kind).toBe('flowchart')
  expect(r.reason.startsWith('syntax error: ')).toBe(true)
  expect(r.reason.includes('\n')).toBe(false)
  expect(r.reason.length).toBeLessThanOrEqual(134)
})

test('no kind says so', () => {
  const r = drawMermaid('hello', 80)
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.reason).toBe("the first line doesn't name a diagram kind")
})

test('a wide LR flowchart is drawn top-down to fit', () => {
  const src = 'flowchart LR\n' + Array.from({ length: 7 }, (_, i) => `  N${i}[Node number ${i + 1}] --> N${i + 1}[Node number ${i + 2}]`).join('\n')
  const r = drawMermaid(src, 60)
  expect(r.ok).toBe(true)
  if (r.ok) {
    expect(r.note).toBe('drawn top-down to fit')
    expect(r.lines.every(l => cp(l) <= 60)).toBe(true)
  }
})

test('too wide says how wide', () => {
  const r = drawMermaid(`flowchart TD\n  A[${'x'.repeat(120)}]`, 40)
  expect(r.ok).toBe(false)
  if (!r.ok) expect(/^too wide for the pane \(\d+ columns, the pane has 40\) — f gives it the whole window$/.test(r.reason)).toBe(true)
})

test('too long is not drawn', () => {
  const r = drawMermaid('flowchart TD\n' + 'a'.repeat(20_001 - 13), 80)
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.reason).toBe('too long to draw (over 20 KB)')
})

test('emoji and CJK labels never throw', () => {
  const r = drawMermaid('flowchart LR\n A[🚀 起動] --> B[終了 ✅]', 80)
  expect(typeof r).toBe('object')
})

const chain = (n: number) =>
  ['flowchart TD', ...Array.from({ length: n - 1 }, (_, i) => `  N${i}[n${i}] --> N${i + 1}[n${i + 1}]`)].join('\n')
const chainWithCross = (n: number) =>
  [chain(n), ...Array.from({ length: 50 }, (_, i) => `  N${i} --> N${i + 40}`)].join('\n')

test('diagrams that used to hang the engine return within a second', () => {
  const cases: [string, string][] = [['26-node chain', chain(26)], ['40-node chain', chain(40)], ['120-node chain', chain(120)],
    ['120-node chain with cross edges', chainWithCross(120)]]
  for (const [name, src] of cases) {
    const t0 = Date.now()
    const r = drawMermaid(src, 80)
    const ms = Date.now() - t0
    expect(`${name}: ${ms < 1000 ? 'in time' : `${ms} ms`}`).toBe(`${name}: in time`)
    expect(`${name}: ${r.ok || r.reason === 'too big to draw' ? 'ok or too big' : (r as { reason: string }).reason}`)
      .toBe(`${name}: ok or too big`)
  }
})

test('a diagram past the work limit is too big to draw', () => {
  expect(drawMermaid(chainWithCross(120), 80)).toEqual({ ok: false, kind: 'flowchart', reason: 'too big to draw' })
})

test('when the work limit cuts the retries short, the reason still says how wide', () => {
  const classes = Array.from({ length: 60 }, (_, i) => `  class C${i} {\n    +int a${i}\n    +m${i}()\n  }`)
  const links = Array.from({ length: 59 }, (_, i) => `  C${i} --> C${(i * 7 + 3) % 60}`)
  const r = drawMermaid(['classDiagram', ...classes, ...links].join('\n'), 24)
  expect(r.ok).toBe(false)
  if (!r.ok) expect(/^too wide for the pane \(\d+ columns, the pane has 24\) — f gives it the whole window$/.test(r.reason)).toBe(true)
})

test('a 20-node chain draws, then comes from the cache', () => {
  const a = drawMermaid(chain(20), 80)
  expect(a.ok).toBe(true)
  if (a.ok) expect(a.lines.join('\n')).toContain('n19')
  expect(drawMermaid(chain(20), 80)).toBe(a)
})

test('mermaidKey is stable and differs by source', () => {
  expect(mermaidKey('a.md', 'x')).toBe(mermaidKey('a.md', 'x'))
  expect(mermaidKey('a.md', 'x')).not.toBe(mermaidKey('a.md', 'y'))
  expect(/^a\.md#[0-9a-f]{8}$/.test(mermaidKey('a.md', 'x'))).toBe(true)
})

test('isMermaidPath matches .mmd and .mermaid', () => {
  expect(isMermaidPath('a/b.MMD')).toBe(true)
  expect(isMermaidPath('b.mermaid')).toBe(true)
  expect(isMermaidPath('b.md')).toBe(false)
})
