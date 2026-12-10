import { expect, test } from 'claude-code/testing'
import { drawMermaid, failureReason, fitToWidth, isMermaidPath, kindOf, mermaidKey } from '../hooks/mermaid'

const cp = (s: string) => Array.from(s).length

test('kindOf reads the header', () => {
  expect(kindOf('flowchart TD\nA-->B')).toBe('flowchart')
  expect(kindOf('%%{init: {"theme":"dark"}}%%\n%% hi\ngraph LR\nA-->B')).toBe('graph')
  expect(kindOf('---\ntitle: x\n---\nsequenceDiagram\nA->>B: hi')).toBe('sequenceDiagram')
  expect(kindOf('')).toBeUndefined()
  expect(kindOf('\n\n---\ntitle: x\n---\nflowchart TD\nA-->B')).toBe('flowchart')
  expect(kindOf('%%{init: {\n  "theme": "dark"\n}}%%\ngraph LR\nA-->B')).toBe('graph')
})

test('a diagram after blank lines, front matter and a multi-line init draws', () => {
  const r = drawMermaid('\n\n---\ntitle: x\n---\n%%{init: {\n  "theme": "dark"\n}}%%\nflowchart LR\n A --> B', 80)
  expect(r.ok).toBe(true)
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

const chain = (n: number, dir = 'TD') =>
  [`flowchart ${dir}`, ...Array.from({ length: n - 1 }, (_, i) => `  N${i}[n${i}] --> N${i + 1}[n${i + 1}]`)].join('\n')
const chainWithCross = (n: number) =>
  [chain(n), ...Array.from({ length: 50 }, (_, i) => `  N${i} --> N${i + 40}`)].join('\n')
const timed = (src: string, w: number) => {
  const t0 = Date.now()
  const r = drawMermaid(src, w)
  return { r, ms: Date.now() - t0 }
}

test('diagrams that used to hang the engine draw within a second', () => {
  const cases: [string, string][] = [['26-node chain', chain(26)], ['40-node chain', chain(40)], ['120-node chain', chain(120)],
    ['120-node chain with cross edges', chainWithCross(120)]]
  for (const [name, src] of cases) {
    const { r, ms } = timed(src, 80)
    expect(`${name}: ${ms < 1000 ? 'in time' : `${ms} ms`}`).toBe(`${name}: in time`)
    expect(`${name}: ${r.ok ? 'ok' : r.reason}`).toBe(`${name}: ok`)
  }
})

test('a large diagram draws once, then comes from the cache', () => {
  const src = chainWithCross(120)
  const { r: a, ms } = timed(src, 200)
  expect(ms).toBeLessThan(1000)
  expect(a.ok).toBe(true)
  expect(drawMermaid(src, 200)).toBe(a)
})

test('a 100-node LR chain is drawn top-down to fit 80 columns', () => {
  const r = drawMermaid(chain(100, 'LR'), 80)
  expect(r.ok ? r.note : r.reason).toBe('drawn top-down to fit')
})

test('a diagram past the work limit is too big to draw', () => {
  const src = [chain(120), ...Array.from({ length: 100 }, (_, i) => `  N${i} --> N${i + 20}`)].join('\n')
  const { r, ms } = timed(src, 80)
  expect(ms).toBeLessThan(1000)
  expect(r).toEqual({ ok: false, kind: 'flowchart', reason: 'too big to draw' })
})

test('long lines are too big to draw before the engine sees them', () => {
  const cases: [string, string][] = [
    ['a 1001-character line', `flowchart TD\n  A[${'x'.repeat(1001 - 5)}]`],
    ['a sequence line with no colon', 'sequenceDiagram\nA->>B: ' + 'x'.repeat(200) + '\nA' + '->'.repeat(9850)],
    ['a label of long inner spaces', 'flowchart TD\n A["' + 'a<br/>'.repeat(20) + 'x'.repeat(18880) + '"]'],
    ['many 900-character lines', 'classDiagram\n' + Array.from({ length: 6 }, (_, i) => `C${i} : ` + '('.repeat(895)).join('\n')],
  ]
  for (const [name, src] of cases) {
    const { r, ms } = timed(src, 80)
    expect(`${name}: ${r.ok ? 'ok' : r.reason} ${ms < 100 ? 'fast' : `${ms} ms`}`).toBe(`${name}: too big to draw fast`)
  }
  expect(drawMermaid('flowchart TD\n  A[' + 'word '.repeat(150) + '] --> B', 80).ok).toBe(false) // one 750-char line: drawn (too wide), not refused
  expect((drawMermaid('flowchart TD\n  A[' + 'word '.repeat(150) + '] --> B', 80) as { reason: string }).reason.startsWith('too wide')).toBe(true)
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

test('running out of work or stack is too big; other errors are syntax errors', () => {
  expect(failureReason(new Error('mermaid: work limit'))).toBe('too big to draw')
  expect(failureReason(new RangeError('Maximum call stack size exceeded'))).toBe('too big to draw')
  expect(failureReason(new Error('Invalid mermaid header: "x"\nmore'))).toBe('syntax error: Invalid mermaid header: "x"')
})

test('a self-loop that once crashed tight padding is too wide, not a syntax error', () => {
  const r = drawMermaid('flowchart TD\n A[Receive request] --> B[Validate input]\n B --> C[Store record]\n B -->|retry| B', 20)
  expect(r.ok ? 'ok' : r.reason).toMatch(/^too wide for the pane \(\d+ columns, the pane has 20\) — f gives it the whole window$/)
})

test('an LR diagram that once crashed tight padding still fits', () => {
  expect(drawMermaid('flowchart LR\n N2 --> N0\n N2 --> N1\n N2 --> N3\n N3 --> N0', 18).ok).toBe(true)
})

// fitToWidth with a fake engine: `layout` maps "<header> <pad index>" to a width, or 'throw'.
const PAD_INDEX = (pad: object) => JSON.stringify(pad) === '{}' ? 0 : 'paddingY' in pad ? 2 : 1
const fake = (layout: Record<string, number | 'throw' | 'limit'>) => (src: string, pad: object) => {
  const v = layout[`${src.split('\n')[0]} ${PAD_INDEX(pad)}`]
  if (v === 'throw') throw new TypeError('Cannot set properties of undefined')
  if (v === 'limit') throw new Error('mermaid: work limit')
  return `${'x'.repeat(v ?? 1)}\n`
}

test('fitToWidth: a crash after the first render counts as "doesn\'t fit"', () => {
  expect(fitToWidth('flowchart TD\nA', 20, fake({ 'flowchart TD 0': 27, 'flowchart TD 1': 'throw', 'flowchart TD 2': 'throw' })))
    .toEqual({ narrowest: 27 })
  expect(fitToWidth('flowchart LR\nA', 18, fake({ 'flowchart LR 0': 19, 'flowchart LR 1': 'throw', 'flowchart LR 2': 'throw', 'flowchart TD 0': 14 })))
    .toEqual({ lines: ['x'.repeat(14)], note: 'drawn top-down to fit' })
  expect(fitToWidth('flowchart LR\nA', 18, fake({ 'flowchart LR 0': 19, 'flowchart LR 1': 25, 'flowchart LR 2': 30, 'flowchart TD 0': 'throw', 'flowchart TD 1': 12 })))
    .toEqual({ lines: ['x'.repeat(12)], note: 'drawn top-down to fit' })
})

test('fitToWidth: when the middle set crashes, the tightest set that fits is drawn', () => {
  expect(fitToWidth('flowchart TD\nA', 20, fake({ 'flowchart TD 0': 30, 'flowchart TD 1': 'throw', 'flowchart TD 2': 18 })))
    .toEqual({ lines: ['x'.repeat(18)] })
})

test('fitToWidth: padding sets go strictly in order, even when a tighter one is wider', () => {
  expect(fitToWidth('flowchart TD\nA', 8, fake({ 'flowchart TD 0': 9, 'flowchart TD 1': 8, 'flowchart TD 2': 9 })))
    .toEqual({ lines: ['x'.repeat(8)] })
})

test('fitToWidth: only the first render\'s crash is an error; the work limit keeps the width seen', () => {
  expect(() => fitToWidth('flowchart TD\nA', 20, fake({ 'flowchart TD 0': 'throw' }))).toThrow('Cannot set properties')
  expect(fitToWidth('flowchart LR\nA', 20, fake({ 'flowchart LR 0': 40, 'flowchart LR 1': 'limit' }))).toEqual({ narrowest: 40 })
  expect(() => fitToWidth('flowchart TD\nA', 20, fake({ 'flowchart TD 0': 'limit' }))).toThrow('mermaid: work limit')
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
