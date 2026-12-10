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

test('a wide class diagram says how wide', () => {
  const classes = Array.from({ length: 60 }, (_, i) => `  class C${i} {\n    +int a${i}\n    +m${i}()\n  }`)
  const links = Array.from({ length: 59 }, (_, i) => `  C${i} --> C${(i * 7 + 3) % 60}`)
  const r = drawMermaid(['classDiagram', ...classes, ...links].join('\n'), 24)
  expect(r.ok).toBe(false)
  if (!r.ok) expect(/^too wide for the pane \(\d+ columns, the pane has 24\) — f gives it the whole window$/.test(r.reason)).toBe(true)
})

test('a sequence diagram as big as the work limit is too big, within 600 ms', () => {
  // 420 participants each message P0, and P0 replies: a 4,207 × 2,527 canvas.
  const msgs = Array.from({ length: 420 }, (_, i) => `  P${i + 1}->>P0: m${i + 1}\n  P0-->>P${i + 1}: r${i + 1}`)
  const { r, ms } = timed(['sequenceDiagram', ...msgs].join('\n'), 80)
  expect(r).toEqual({ ok: false, kind: 'sequenceDiagram', reason: 'too big to draw' })
  expect(ms).toBeLessThan(600)
})

// The costliest shapes at the work limit's cliff: `under` is the largest size within WORK_LIMIT (98–100% of it),
// `over` the next size up (sizes found by measuring units at WORK_LIMIT = 41.5M). A drawMermaid call runs synchronously in Claude Code's UI, so each must return in 600 ms.
const seqFan = (n: number) => ['sequenceDiagram', ...Array.from({ length: n }, (_, i) => `  P${i + 1}->>P0: m${i + 1}\n  P0-->>P${i + 1}: r${i + 1}`)].join('\n')
const NEAR_LIMIT: [string, (n: number) => string, number][] = [
  ['a sequence fan-out and fan-in', seqFan, 370],
  ['a class tree with members', n => ['classDiagram', ...Array.from({ length: n }, (_, i) => `  class C${i} {\n    +int a${i}\n    +m${i}()\n  }`),
    ...Array.from({ length: n - 1 }, (_, i) => `  C${(i + 1) >> 1} --> C${i + 1} : r${i}`)].join('\n'), 107],
  ['a class inheritance chain', n => ['classDiagram', ...Array.from({ length: n }, (_, i) => `  C${i} <|-- C${i + 1}`)].join('\n'), 654],
  ['an ER chain', n => ['erDiagram', ...Array.from({ length: n - 1 }, (_, i) => `  E${i} ||--o{ E${i + 1} : r${i}`)].join('\n'), 242],
  ['a chain of subgraphs', n => ['flowchart TD', ...Array.from({ length: n }, (_, i) => `  subgraph S${i}\n    A${i} --> B${i}\n  end`),
    ...Array.from({ length: n - 1 }, (_, i) => `  B${i} --> A${i + 1}`)].join('\n'), 69],
  ['a stack of nested subgraphs', n => ['flowchart TD', ...Array.from({ length: n }, (_, i) => `  subgraph S${i}`), '  A --> B', ...Array.from({ length: n }, () => '  end')].join('\n'), 65],
  ['a state chain', n => ['stateDiagram-v2', '  [*] --> S0', ...Array.from({ length: n - 1 }, (_, i) => `  S${i} --> S${i + 1}`), `  S${n - 1} --> [*]`].join('\n'), 189],
  ['a chain with cross edges', n => [chain(120), ...Array.from({ length: n }, (_, i) => `  N${i % 80} --> N${(i % 80) + 40}`)].join('\n'), 87],
  ['a flowchart fan-out', n => ['flowchart TD', ...Array.from({ length: n }, (_, i) => `  R --> C${i}`)].join('\n'), 106],
  ['a flowchart fan-in', n => ['flowchart TD', ...Array.from({ length: n }, (_, i) => `  C${i} --> R`)].join('\n'), 116],
]
for (const [name, gen, under] of NEAR_LIMIT) {
  test(`at the work limit's cliff, ${name} returns within 600 ms`, () => {
    for (const n of [under, under + 1]) {
      const { r, ms } = timed(gen(n), 80)
      const status = r.ok || r.reason.startsWith('too wide') ? 'drawn' : r.reason === 'too big to draw' ? 'too big' : r.reason // drawn: ok, or drawn and too wide
      expect(`${name} ${n}: ${status}, ${ms <= 600 ? 'in time' : `${ms} ms`}`).toBe(`${name} ${n}: ${n === under ? 'drawn' : 'too big'}, in time`)
    }
  })
}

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
  expect(r.ok ? 'ok' : r.reason).toBe('too wide for the pane (27 columns, the pane has 20) — f gives it the whole window')
})

test('a diagram a little too wide is not squeezed into tighter padding', () => {
  // Tighter padding drew '│Receive┬request│': the edge mark lands on the label.
  const r = drawMermaid('flowchart TD\n A[Receive request] --> B[Validate input]\n B --> C[Store record]', 18)
  expect(r.ok ? r.lines.join('\n') : r.reason).toMatch(/^too wide for the pane \(\d+ columns, the pane has 18\)/)
})

test('an LR diagram too wide both ways gives the narrower width', () => {
  // 19 columns LR, 28 top-down. Tighter padding once crashed on it.
  const r = drawMermaid('flowchart LR\n N2 --> N0\n N2 --> N1\n N2 --> N3\n N3 --> N0', 18)
  expect(r.ok ? 'ok' : r.reason).toBe('too wide for the pane (19 columns, the pane has 18) — f gives it the whole window')
})

// fitToWidth with a fake engine: `layout` maps a header line to a width, 'throw' or 'limit'.
const fake = (layout: Record<string, number | 'throw' | 'limit'>) => {
  const calls: string[] = []
  const render = (src: string) => {
    const header = src.split('\n')[0]!
    calls.push(header)
    const v = layout[header]
    if (v === 'throw') throw new TypeError('Cannot set properties of undefined')
    if (v === 'limit') throw new Error('mermaid: work limit')
    return `${'x'.repeat(v ?? 1)}\n`
  }
  return { render, calls }
}

test('fitToWidth: every diagram but an LR/RL flowchart is drawn once, at default padding', () => {
  for (const header of ['sequenceDiagram', 'classDiagram', 'erDiagram', 'stateDiagram-v2', 'flowchart TD', 'graph BT', 'xychart-beta']) {
    const f = fake({ [header]: 30 })
    expect(fitToWidth(`${header}\nA`, 20, f.render)).toEqual({ narrowest: 30 })
    expect(f.calls).toEqual([header])
  }
})

test('fitToWidth: an LR/RL flowchart that is too wide is drawn once more, top-down', () => {
  let f = fake({ 'flowchart LR': 19, 'flowchart TD': 14 })
  expect(fitToWidth('flowchart LR\nA', 18, f.render)).toEqual({ lines: ['x'.repeat(14)], note: 'drawn top-down to fit' })
  expect(f.calls).toEqual(['flowchart LR', 'flowchart TD'])
  f = fake({ 'graph RL': 30, 'graph TD': 25 })
  expect(fitToWidth('graph RL\nA', 18, f.render)).toEqual({ narrowest: 25 })
  expect(f.calls).toEqual(['graph RL', 'graph TD'])
  f = fake({ 'flowchart LR': 12 })
  expect(fitToWidth('flowchart LR\nA', 18, f.render)).toEqual({ lines: ['x'.repeat(12)] })
  expect(f.calls).toEqual(['flowchart LR'])
})

test('fitToWidth: only the first render\'s crash is an error; a top-down crash or work limit just doesn\'t fit', () => {
  expect(fitToWidth('flowchart LR\nA', 18, fake({ 'flowchart LR': 19, 'flowchart TD': 'throw' }).render)).toEqual({ narrowest: 19 })
  expect(fitToWidth('flowchart LR\nA', 18, fake({ 'flowchart LR': 40, 'flowchart TD': 'limit' }).render)).toEqual({ narrowest: 40 })
  expect(() => fitToWidth('flowchart LR\nA', 20, fake({ 'flowchart LR': 'throw' }).render)).toThrow('Cannot set properties')
  expect(() => fitToWidth('flowchart TD\nA', 20, fake({ 'flowchart TD': 'limit' }).render)).toThrow('mermaid: work limit')
})

test('a lone surrogate the engine splits off counts as one column', () => {
  // The ER engine cuts "😀😀" mid-pair: a line of 20 code points (Array.from) that once measured 19.
  const src = 'erDiagram\n E0 ||--o{ E1 : "𝔸"\n E1 ||--o{ E2 : "😀😀"\n E2 ||--o{ E1 : "a"'
  const at = (w: number) => { const r = drawMermaid(src, w); return r.ok ? `ok, widest ${Math.max(...r.lines.map(cp))}` : r.reason }
  expect(at(19)).toBe('too wide for the pane (20 columns, the pane has 19) — f gives it the whole window')
  expect(at(20)).toBe('ok, widest 20')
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
