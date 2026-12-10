// Pure wrapper around the vendored beautiful-mermaid text engine: detects the kind,
// fits the drawing to the pane's width, caches results, and never throws.
import { renderMermaidASCII } from './vendor/beautiful-mermaid/ascii/index'
import { WORK_LIMIT, WORK_LIMIT_MESSAGE, withWorkBudget } from './vendor/beautiful-mermaid/ascii/work'

export const MERMAID_KINDS: readonly string[] = [
  'flowchart', 'graph', 'stateDiagram', 'stateDiagram-v2', 'sequenceDiagram',
  'classDiagram', 'erDiagram', 'xychart-beta', 'xychart',
]
export const MERMAID_MAX = 20_000

// Parsing isn't charged to the engine's work budget, and some of its regexes take
// time quadratic in a line's length (V8: ~5 ns per character squared). Up to six
// renders parse the source, so these bounds keep all the parsing at most ~125 ms.
const LINE_MAX = 1_000
const SQUARES_MAX = 4_000_000 // Σ (line length)²

/** Mermaid's other diagram kinds: named, but not drawn by the text engine. */
const OTHER_KINDS: readonly string[] = [
  'pie', 'gantt', 'journey', 'gitGraph', 'mindmap', 'timeline', 'quadrantChart', 'requirementDiagram',
  'C4Context', 'C4Container', 'C4Component', 'C4Dynamic', 'C4Deployment', 'sankey', 'sankey-beta',
  'block', 'block-beta', 'packet', 'packet-beta', 'architecture-beta', 'kanban', 'radar-beta',
  'treemap-beta', 'zenuml', 'flowchart-elk', 'info',
]

export type Drawn =
  | { ok: true; kind: string; lines: string[]; note?: 'drawn top-down to fit' }
  | { ok: false; kind?: string; reason: string }

type Pad = { paddingX?: number; paddingY?: number; boxBorderPadding?: number }
const PADS: Pad[] = [{}, { paddingX: 1 }, { paddingX: 1, paddingY: 0, boxBorderPadding: 0 }]

/** Index of the header line, after front matter, blank, %% and %%{…}%% lines. */
function headerIndex(lines: string[]): number {
  let i = 0
  while (i < lines.length && lines[i]!.trim() === '') i++
  if (lines[i]?.trim() === '---') {
    let j = i + 1
    while (j < lines.length && lines[j]!.trim() !== '---') j++
    if (j < lines.length) i = j + 1
  }
  for (; i < lines.length; i++) {
    const t = lines[i]!.trim()
    if (t.startsWith('%%{') && !t.includes('}%%')) {
      // A directive split across lines runs to the line that closes it
      while (i + 1 < lines.length && !lines[i]!.includes('}%%')) i++
      continue
    }
    if (t === '' || t.startsWith('%%')) continue
    return i
  }
  return -1
}

export function kindOf(source: string): string | undefined {
  const lines = source.split(/\r?\n/)
  const i = headerIndex(lines)
  if (i < 0) return undefined
  const word = lines[i]!.trim().match(/^[A-Za-z][\w-]*/)?.[0]
  return word && (MERMAID_KINDS.includes(word) || OTHER_KINDS.includes(word)) ? word : undefined
}

const width = (lines: string[]) => lines.reduce((m, l) => Math.max(m, Array.from(l).length), 0)

function tidy(out: string): string[] {
  const lines = out.split('\n').map(l => l.trimEnd())
  while (lines.length && lines[0] === '') lines.shift()
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** The source from its header line on: the engine reads the first line as the header. */
function fromHeader(source: string): string {
  const lines = source.split(/\r?\n/)
  return lines.slice(Math.max(0, headerIndex(lines))).join('\n')
}

/** `body` (header first) with an LR/RL flowchart header turned to TD, or undefined. */
function topDown(body: string): string | undefined {
  const m = body.match(/^(\s*(?:flowchart|graph)\s+)(LR|RL)\b/)
  if (!m) return undefined
  return m[1] + 'TD' + body.slice(m[0].length)
}

const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 120)

const cache = new Map<string, Drawn>()

/** Too costly to parse: a line over LINE_MAX, or Σ (line length)² over SQUARES_MAX. */
function tooCostlyToParse(source: string): boolean {
  let squares = 0
  for (const line of source.split('\n')) {
    if (line.length > LINE_MAX) return true
    squares += line.length * line.length
  }
  return squares > SQUARES_MAX
}

const TOO_BIG = 'too big to draw'

/** The reason for an engine error: running out of work or of stack is "too big"; anything else is the parser's message. */
export function failureReason(e: unknown): string {
  if ((e as Error)?.message === WORK_LIMIT_MESSAGE || e instanceof RangeError) return TOO_BIG
  return `syntax error: ${firstLine(e)}`
}

function draw(source: string, w: number): Drawn {
  if (source.length > MERMAID_MAX) return { ok: false, reason: 'too long to draw (over 20 KB)' }
  const kind = kindOf(source)
  if (!kind) return { ok: false, reason: "the first line doesn't name a diagram kind" }
  if (!MERMAID_KINDS.includes(kind)) return { ok: false, kind, reason: `${kind} diagrams aren't drawn yet` }
  if (tooCostlyToParse(source)) return { ok: false, kind, reason: TOO_BIG }

  let narrowest = Infinity
  const render = (src: string, pad: Pad): { lines: string[]; fits: boolean } => {
    const lines = tidy(renderMermaidASCII(src, { useAscii: false, colorMode: 'none', ...pad }))
    if (!lines.length) throw new Error('nothing to draw')
    const lw = width(lines)
    narrowest = Math.min(narrowest, lw)
    return { lines, fits: lw <= w }
  }
  // The padding sets, tried in order, with the first that fits winning. A smaller
  // padding never draws wider, so when the default doesn't fit, the tightest set
  // goes next: if it doesn't fit either, the middle one is skipped. If it fits,
  // the middle one is tried before settling for it, unless the budget is spent.
  const attempt = (src: string): string[] | undefined => {
    const first = render(src, PADS[0]!)
    if (first.fits) return first.lines
    let tightest: { lines: string[]; fits: boolean }
    try {
      tightest = render(src, PADS[2]!)
    } catch (e) {
      // In order, the middle set would have been tried before the tightest one failed
      if ((e as Error)?.message === WORK_LIMIT_MESSAGE) throw e
      const middle = render(src, PADS[1]!)
      if (middle.fits) return middle.lines
      throw e
    }
    if (!tightest.fits) return undefined
    try {
      const middle = render(src, PADS[1]!)
      if (middle.fits) return middle.lines
    } catch (e) {
      if ((e as Error)?.message !== WORK_LIMIT_MESSAGE) throw e
    }
    return tightest.lines
  }

  const tooWide = (): Drawn =>
    ({ ok: false, kind, reason: `too wide for the pane (${narrowest} columns, the pane has ${w}) — f gives it the whole window` })

  // One work budget covers every attempt, so a diagram the engine can't afford
  // stops early instead of freezing the UI (see vendor/.../ascii/work.ts). When an
  // earlier attempt already drew but was too wide, that is the more useful reason.
  try {
    return withWorkBudget(WORK_LIMIT, (): Drawn => {
      const body = fromHeader(source)
      const first = attempt(body)
      if (first) return { ok: true, kind, lines: first }
      const td = topDown(body)
      if (td) {
        const lines = attempt(td)
        if (lines) return { ok: true, kind, lines, note: 'drawn top-down to fit' }
      }
      return tooWide()
    })
  } catch (e) {
    const reason = failureReason(e)
    return reason === TOO_BIG && narrowest < Infinity ? tooWide() : { ok: false, kind, reason }
  }
}

export function drawMermaid(source: string, w: number): Drawn {
  const key = `${w}\u0000${source}`
  const hit = cache.get(key)
  if (hit) return hit
  let r: Drawn
  try { r = draw(source, w) } catch (e) {
    r = { ok: false, reason: failureReason(e) }
  }
  cache.set(key, r)
  if (cache.size > 64) cache.delete(cache.keys().next().value as string)
  return r
}

function fnv1a32hex(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

export function mermaidKey(where: string, source: string): string {
  return `${where}#${fnv1a32hex(source)}`
}

export function isMermaidPath(path: string): boolean {
  return /\.(mmd|mermaid)$/i.test(path)
}
