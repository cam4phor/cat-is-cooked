import { expect, test } from 'claude-code/testing'
import { renderMermaidASCII } from '../hooks/vendor/beautiful-mermaid/ascii/index'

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
