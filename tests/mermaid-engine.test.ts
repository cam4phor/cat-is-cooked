import { expect, test } from 'claude-code/testing'
import { renderMermaidASCII } from '../hooks/vendor/beautiful-mermaid/ascii/index'
import { withWorkBudget } from '../hooks/vendor/beautiful-mermaid/ascii/work'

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
  ["state", "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy\n  Busy --> [*]\n", "●──────●\n│      │\n●──────●\n    │\n    │\n    │\n    │\n    ▼\n╭──────╮\n│      │\n│ Idle │\n│      │\n╰───┬──╯\n    │\n    │\n    │\n    │\n    ▼\n╭──────╮\n│      │\n│ Busy │\n│      │\n╰───┬──╯\n    │\n    │\n    │\n    │\n    ▼\n╔══════╗\n║      ║\n╚══════╝", false],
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
    const t0 = Date.now()
    const out = renderMermaidASCII(chain(dir, 26), { colorMode: 'none' })
    expect(Date.now() - t0).toBeLessThan(1000)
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
  const t0 = Date.now()
  expect(() => renderMermaidASCII(wide, { colorMode: 'none' })).toThrow('mermaid: work limit')
  expect(Date.now() - t0).toBeLessThan(1000)
})

test('one work budget spans every render inside withWorkBudget', () => {
  const src = chain('TD', 60) // about 1.8M units per render
  expect(renderMermaidASCII(src, { colorMode: 'none' })).toContain('n59')
  expect(() => withWorkBudget(3_000_000, () => {
    renderMermaidASCII(src, { colorMode: 'none' })
    renderMermaidASCII(src, { colorMode: 'none' })
  })).toThrow('mermaid: work limit')
  expect(renderMermaidASCII(src, { colorMode: 'none' })).toContain('n59') // a fresh budget again afterwards
})
