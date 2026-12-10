// Pure wrapper around the vendored beautiful-mermaid text engine: detects the kind,
// fits the drawing to the pane's width, caches results, and never throws.
import { renderMermaidASCII } from './vendor/beautiful-mermaid/ascii/index'
import { WORK_LIMIT, WORK_LIMIT_MESSAGE, withWorkBudget } from './vendor/beautiful-mermaid/ascii/work'

export const MERMAID_KINDS: readonly string[] = [
  'flowchart', 'graph', 'stateDiagram', 'stateDiagram-v2', 'sequenceDiagram',
  'classDiagram', 'erDiagram', 'xychart-beta', 'xychart',
]
export const MERMAID_MAX = 20_000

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
  if (lines[0]?.trim() === '---') {
    let j = 1
    while (j < lines.length && lines[j]!.trim() !== '---') j++
    if (j < lines.length) i = j + 1
  }
  for (; i < lines.length; i++) {
    const t = lines[i]!.trim()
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
  const lines = out.split('\n').map(l => l.replace(/\s+$/, ''))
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

function draw(source: string, w: number): Drawn {
  if (source.length > MERMAID_MAX) return { ok: false, reason: 'too long to draw (over 20 KB)' }
  const kind = kindOf(source)
  if (!kind) return { ok: false, reason: "the first line doesn't name a diagram kind" }
  if (!MERMAID_KINDS.includes(kind)) return { ok: false, kind, reason: `${kind} diagrams aren't drawn yet` }

  let narrowest = Infinity
  const attempt = (src: string): string[] | undefined => {
    for (const pad of PADS) {
      const lines = tidy(renderMermaidASCII(src, { useAscii: false, colorMode: 'none', ...pad }))
      if (!lines.length) throw new Error('nothing to draw')
      const lw = width(lines)
      narrowest = Math.min(narrowest, lw)
      if (lw <= w) return lines
    }
    return undefined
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
    if ((e as Error)?.message === WORK_LIMIT_MESSAGE) return narrowest < Infinity ? tooWide() : { ok: false, kind, reason: 'too big to draw' }
    return { ok: false, kind, reason: `syntax error: ${firstLine(e)}` }
  }
}

export function drawMermaid(source: string, w: number): Drawn {
  const key = `${w}\u0000${source}`
  const hit = cache.get(key)
  if (hit) return hit
  let r: Drawn
  try { r = draw(source, w) } catch (e) {
    r = { ok: false, reason: `syntax error: ${firstLine(e)}` }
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
