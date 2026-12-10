import { expect, test } from 'claude-code/testing'
import { renderMermaidASCII } from '../hooks/vendor/beautiful-mermaid/ascii/index'
import { canvasToString, increaseRoleCanvasSize, increaseSize, mergeCanvases, mkCanvas, mkRoleCanvas } from '../hooks/vendor/beautiful-mermaid/ascii/canvas'
import { COLUMN_COST, COPY_CELL_COST, MERGE_CELL_COST, TEXT_CELL_COST, WORK_LIMIT, withWorkBudget, workLeft } from '../hooks/vendor/beautiful-mermaid/ascii/work'

test('the vendored engine draws a flowchart', () => {
  const out = renderMermaidASCII('flowchart LR\n  A --> B', { colorMode: 'none' })
  expect(out).toContain('A')
  expect(out).toContain('B')
  expect(/[─►]/.test(out)).toBe(true)
  expect(out).not.toContain('\x1b')
})

// Golden pairs ported from beautiful-mermaid src/__tests__/testdata (unicode/ and ascii/), same options as upstream's loader (default padding 5/5).
// The state case has no upstream golden, so it is a snapshot of the vendored engine's own output.
const trim = (s: string) => s.split('\n').map(l => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '')
const GOLDENS: [string, string, string, boolean][] = [
  ["flowchart TD", "graph TD\nA[Server] --> B[Client]\nC[Server] --> D[Client]\n", "┌────────┐     ┌────────┐\n│        │     │        │\n│ Server │     │ Server │\n│        │     │        │\n└────┬───┘     └────┬───┘\n     │              │    \n     │              │    \n     │              │    \n     │              │    \n     ▼              ▼    \n┌────────┐     ┌────────┐\n│        │     │        │\n│ Client │     │ Client │\n│        │     │        │\n└────────┘     └────────┘", false],
  ["flowchart LR", "graph LR\nA --> B\n", "┌───┐     ┌───┐\n│   │     │   │\n│ A ├────►│ B │\n│   │     │   │\n└───┘     └───┘", false],
  ["flowchart subgraph (ascii)", "graph LR\nsubgraph outer\n    subgraph inner\n        A\n    end\nend\n", "+-----------+\n|   outer   |\n|           |\n|           |\n| +-------+ |\n| | inner | |\n| |       | |\n| |       | |\n| | +---+ | |\n| | |   | | |\n| | | A | | |\n| | |   | | |\n| | +---+ | |\n| |       | |\n| +-------+ |\n|           |\n+-----------+", true],
  ["flowchart edge labels (ascii)", "graph LR\nsubgraph one\n    A -->|sends| B\nend\nsubgraph two\n    C -->|receives| D\nend\nB -->|data| C\n", "+-------------------+  +----------------------+\n|        one        |  |         two          |\n|                   |  |                      |\n|                   |  |                      |\n| +---+       +---+ |  | +---+          +---+ |\n| |   |       |   | |  | |   |          |   | |\n| | A |-sends>| B |data->| C |receives->| D | |\n| |   |       |   | |  | |   |          |   | |\n| +---+       +---+ |  | +---+          +---+ |\n|                   |  |                      |\n+-------------------+  +----------------------+", true],
  ["sequence", "sequenceDiagram\n  Alice->>Bob: Hello Bob\n  Bob-->>Alice: Hi Alice\n", " ┌───────┐       ┌─────┐   \n │ Alice │       │ Bob │   \n └───┬───┘       └──┬──┘   \n     │              │      \n     │  Hello Bob   │      \n     │──────────────▶      \n     │              │      \n     │  Hi Alice    │      \n     ◀╌╌╌╌╌╌╌╌╌╌╌╌╌╌│      \n     │              │      \n ┌───┴───┐       ┌──┴──┐   \n │ Alice │       │ Bob │   \n └───────┘       └─────┘   ", false],
  ["class", "classDiagram\n  class Animal {\n    +String name\n    +eat() void\n  }\n", "┌───────────────┐    \n│ Animal        │    \n├───────────────┤    \n│ +name: String │    \n├───────────────┤    \n│ +eat: void    │    \n└───────────────┘    \n                     \n                     ", false],
  ["er", "erDiagram\n  CUSTOMER ||--o{ ORDER : places\n", "┌──────────┐      ┌───────┐\n│ CUSTOMER ││───○╟│ ORDER │\n└──────────┘places└───────┘\n\n", false],
  ["state (snapshot, not upstream)", "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy\n  Busy --> [*]\n", "●──────●\n│      │\n●──────●\n    │\n    │\n    │\n    │\n    ▼\n╭──────╮\n│      │\n│ Idle │\n│      │\n╰───┬──╯\n    │\n    │\n    │\n    │\n    ▼\n╭──────╮\n│      │\n│ Busy │\n│      │\n╰───┬──╯\n    │\n    │\n    │\n    │\n    ▼\n╔══════╗\n║      ║\n╚══════╝", false],
]

test('the vendored engine matches upstream goldens', () => {
  expect(GOLDENS.length).toBe(8)
  for (const [name, source, expected, useAscii] of GOLDENS) {
    const actual = renderMermaidASCII(source, { useAscii, colorMode: 'none' })
    expect(`${name}\n${trim(actual)}`).toBe(`${name}\n${trim(expected)}`)
  }
})

test('the vendored engine throws on a bad header', () => {
  expect(() => renderMermaidASCII('nonsense')).toThrow()
})

// Hang guards (see VENDORED.md, edits 3–6). Each input below ran forever in the upstream engine.
const chain = (dir: string, n: number) =>
  [`flowchart ${dir}`, ...Array.from({ length: n - 1 }, (_, i) => `  N${i}[n${i}] --> N${i + 1}[n${i + 1}]`)].join('\n')

test('a chain more than 25 nodes deep draws', () => {
  for (const dir of ['TD', 'LR']) {
    const out = renderMermaidASCII(chain(dir, 26), { colorMode: 'none' })
    expect(out).toContain('n25')
  }
})

test('an edge back to a top-row node draws without crossing it', () => {
  const out = renderMermaidASCII('flowchart TD\n  A --> B\n  B --> C\n  B --> A', { colorMode: 'none' })
  expect(out).toContain('│ A │')
  expect(out).toContain('│ B │')
  expect(out).toContain('│ C │')
})

test('the work limit throws instead of running on', () => {
  const wide = ['flowchart TD', ...Array.from({ length: 299 }, (_, i) => `  R --> C${i}`)].join('\n')
  expect(() => renderMermaidASCII(wide, { colorMode: 'none' })).toThrow('mermaid: work limit')
})

test('one work budget spans every render inside withWorkBudget', () => {
  const src = chain('TD', 60) // about 4.0M units per render
  expect(renderMermaidASCII(src, { colorMode: 'none' })).toContain('n59')
  expect(() => withWorkBudget(5_000_000, () => {
    renderMermaidASCII(src, { colorMode: 'none' })
    renderMermaidASCII(src, { colorMode: 'none' })
  })).toThrow('mermaid: work limit')
  expect(renderMermaidASCII(src, { colorMode: 'none' })).toContain('n59') // a fresh budget again afterwards
})

test('a nested withWorkBudget gives the outer budget back', () => {
  const src = chain('TD', 60) // about 4.0M units per render
  expect(() => withWorkBudget(5_000_000, () => {
    withWorkBudget(100_000_000, () => {
      renderMermaidASCII(src, { colorMode: 'none' })
      renderMermaidASCII(src, { colorMode: 'none' })
    })
    renderMermaidASCII(src, { colorMode: 'none' }) // the outer 5M budget still holds
    renderMermaidASCII(src, { colorMode: 'none' })
  })).toThrow('mermaid: work limit')
})

test('a long class chain hits the work limit instead of running on', () => {
  const src = ['classDiagram', ...Array.from({ length: 1599 }, (_, i) => `  C${i} <|-- C${i + 1}`)].join('\n')
  expect(() => renderMermaidASCII(src, { colorMode: 'none' })).toThrow('mermaid: work limit')
})

test('LR flowcharts are drawn exactly as upstream draws them', () => {
  // Bundling only runs for TD layouts, so the top-row bundle skip (VENDORED.md edit 4) never touches LR.
  expect(renderMermaidASCII('flowchart LR\n  A --> B\n  B --> C\n  B --> A', { colorMode: 'none' }))
    .toBe('┌───┐     ┌───┐     ┌───┐\n│   │     │   │     │   │\n│ A ├◄───►┤ B ├────►│ C │\n│   │     │   │     │   │\n└───┘     └───┘     └───┘')
  expect(renderMermaidASCII('flowchart LR\n  A --> B & C\n  D --> A', { colorMode: 'none' }))
    .toBe('┌───┐     ┌───┐\n│   │     │   │\n│ A ├────►│ B │\n│   │     │   │\n└─┬─┘     └───┘\n  ▲            \n  │            \n  ├────┐       \n  │    │       \n  │    │       \n┌─┴─┐  │  ┌───┐\n│   │  │  │   │\n│ D │  └─►│ C │\n│   │     │   │\n└───┘     └───┘')
})

test('plain output is the coloured output without its colours', () => {
  // Role tracking is skipped for colorMode 'none' (VENDORED.md edit 7); the text must not change.
  const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')
  for (const src of [
    'flowchart TD\n  A[Start] --> B{Ok?}\n  B -->|yes| C\n  B -->|no| D\n  subgraph S\n    C --> E\n  end\n  D --> E',
    'classDiagram\n  Animal <|-- Dog\n  Animal : +name\n  Dog : +bark()',
    'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE : has',
    'sequenceDiagram\n  Alice->>Bob: Hi\n  Note over Alice,Bob: talk\n  Bob-->>Alice: Bye',
    'stateDiagram-v2\n  [*] --> A\n  A --> B\n  B --> [*]',
  ]) {
    expect(renderMermaidASCII(src, { colorMode: 'none' })).toBe(strip(renderMermaidASCII(src, { colorMode: 'ansi16' })))
  }
})

test('self-loops draw at tight padding', () => {
  // paddingX 1 used to give a self-loop's return column width 0, one past the canvas (VENDORED.md edit 8)
  const looped = 'flowchart TD\n A[Receive request] --> B[Validate input]\n B --> C[Store record]\n B -->|retry| B'
  for (const pad of [{ paddingX: 1 }, { paddingX: 1, paddingY: 0, boxBorderPadding: 0 }]) {
    expect(renderMermaidASCII('flowchart TD\n  A --> A', { colorMode: 'none', ...pad })).toContain('◄')
    expect(renderMermaidASCII(looped, { colorMode: 'none', ...pad })).toContain('retry')
  }
})

test("the plan's large diagram leaves 15% of the work limit spare", () => {
  const src = [chain('TD', 120), ...Array.from({ length: 50 }, (_, i) => `  N${i} --> N${i + 40}`)].join('\n')
  expect(withWorkBudget(Math.floor(WORK_LIMIT * 0.85), () => renderMermaidASCII(src, { colorMode: 'none' }))).toContain('n119')
})

test('each kind of canvas work is charged what it costs in the mod', () => {
  // Units are calibrated to time (VENDORED.md edit 6): a new cell is 1, reading a cell into text TEXT_CELL_COST,
  // copying a cell (a canvas grows, or a merge copies its base) COPY_CELL_COST, and reading an overlay cell MERGE_CELL_COST.
  const spent = (fn: () => unknown) => withWorkBudget(1e12, () => { fn(); return 1e12 - workLeft() })
  const fresh = () => withWorkBudget(1e12, () => mkCanvas(99, 49)) // 100 columns × 50 rows
  const cells = 100 * 50
  expect(spent(() => mkCanvas(99, 49))).toBe(cells + 100 * COLUMN_COST)
  expect(spent(() => canvasToString(fresh()))).toBe(cells * TEXT_CELL_COST)
  const grown = 101 * 50 // one column wider
  expect(spent(() => increaseSize(fresh(), 100, 49))).toBe(grown + 101 * COLUMN_COST + grown * COPY_CELL_COST)
  const roles = withWorkBudget(1e12, () => mkRoleCanvas(99, 49))
  expect(spent(() => increaseRoleCanvasSize(roles, 100, 49))).toBe(grown + 101 * COLUMN_COST + grown * COPY_CELL_COST)
  const c = fresh()
  // merging: the merged canvas, the base's cells copied, and each overlay's cells read
  expect(spent(() => mergeCanvases(c, { x: 0, y: 0 }, false, c, c))).toBe(cells + 100 * COLUMN_COST + cells * COPY_CELL_COST + 2 * cells * MERGE_CELL_COST)
  expect([TEXT_CELL_COST, COPY_CELL_COST, MERGE_CELL_COST].every(n => n >= 1)).toBe(true)
})

test('the work limit throws while turning a canvas into text', () => {
  const canvas = withWorkBudget(1e9, () => mkCanvas(999, 999)) // 1,000 × 1,000 cells
  expect(() => withWorkBudget(1_000_000 * TEXT_CELL_COST - 1, () => canvasToString(canvas))).toThrow('mermaid: work limit')
  expect(withWorkBudget(1_000_000 * TEXT_CELL_COST, () => canvasToString(canvas)).length).toBe(1000 * 1000 + 999)
})

test('xychart charges its canvases to the work budget', () => {
  const spent = (src: string) => withWorkBudget(1e12, () => { renderMermaidASCII(src, { colorMode: 'none' }); return 1e12 - workLeft() })
  // At least 60 × 22 cells, three canvases (characters, roles, colours) plus the text: 60 × 22 × (3 + TEXT_CELL_COST).
  expect(spent('xychart-beta\n y-axis 0 --> 1\n bar [1]')).toBeGreaterThanOrEqual(60 * 22 * (3 + TEXT_CELL_COST))
  const many = 'xychart-beta\n line [' + Array.from({ length: 300 }, (_, i) => i % 7).join(',') + ']' // a 1,800-column plot
  expect(spent(many)).toBeGreaterThan(spent('xychart-beta\n line [1, 2]') * 20)
})
