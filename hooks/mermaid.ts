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
// time quadratic in a line's length (V8: ~5 ns per character squared). Up to two
// renders parse the source, so these bounds keep all the parsing at most ~40 ms.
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

/** Code points in `l`, as Array.from counts them: UTF-16 units minus the low halves of surrogate pairs. A lone surrogate (the engine splits pairs) counts as one. */
function codePoints(l: string): number {
  let n = l.length
  for (let i = 1; i < l.length; i++) {
    const c = l.charCodeAt(i)
    if (c >= 0xdc00 && c <= 0xdfff) {
      const prev = l.charCodeAt(i - 1)
      if (prev >= 0xd800 && prev <= 0xdbff) n--
    }
  }
  return n
}

/** The widest line in code points. A line no longer in UTF-16 units than the widest so far can't be wider, so it isn't counted. */
const width = (lines: string[]) => lines.reduce((m, l) => (l.length > m ? Math.max(m, codePoints(l)) : m), 0)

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

  try {
    const fit = withWorkBudget(WORK_LIMIT, () => fitToWidth(fromHeader(source), w, src =>
      renderMermaidASCII(src, { useAscii: false, colorMode: 'none' })))
    if ('lines' in fit) return fit.note ? { ok: true, kind, lines: fit.lines, note: fit.note } : { ok: true, kind, lines: fit.lines }
    return { ok: false, kind, reason: `too wide for the pane (${fit.narrowest} columns, the pane has ${w}) — f gives it the whole window` }
  } catch (e) {
    return { ok: false, kind, reason: failureReason(e) }
  }
}

export type Fit = { lines: string[]; note?: 'drawn top-down to fit' } | { narrowest: number }

/**
 * Fit a diagram (`body`, header first) to `w` columns, always at the engine's default padding:
 * tighter padding drew edge marks over labels and broke box borders. An LR/RL flowchart that is
 * too wide is drawn once more, top-down. Every other diagram is drawn once. Only the first
 * render's error is the diagram's error: if the top-down render throws (a crash or the work
 * limit), the diagram just doesn't fit, and the reason gives the width already drawn.
 */
export function fitToWidth(body: string, w: number, render: (src: string) => string): Fit {
  const measure = (src: string) => {
    const lines = tidy(render(src))
    if (!lines.length) throw new Error('nothing to draw')
    return { lines, width: width(lines) }
  }
  const first = measure(body)
  if (first.width <= w) return { lines: first.lines }
  const td = topDown(body)
  if (!td) return { narrowest: first.width }
  let second
  try {
    second = measure(td)
  } catch {
    return { narrowest: first.width }
  }
  if (second.width <= w) return { lines: second.lines, note: 'drawn top-down to fit' }
  return { narrowest: Math.min(first.width, second.width) }
}

// An LRU of drawings, bounded by the characters it holds, so a few dozen widths of a few
// dozen diagrams stay without thrashing. A hit moves its entry to the newest end.
/** The most characters the cache holds, unless a test sets less. */
export const CACHE_CHARS = 2_000_000
let cacheChars = CACHE_CHARS
const sizes = new Map<string, number>()
let held = 0
/** For tests: the most characters the cache holds. */
export function setCacheLimit(chars: number): void {
  cacheChars = chars
  trim()
}
// The newest entry stays, even when it alone is over the cap.
function trim(): void {
  const newest = [...cache.keys()].pop()
  for (const k of [...cache.keys()]) {
    if (held <= cacheChars || k === newest) break
    held -= sizes.get(k) ?? 0
    sizes.delete(k)
    cache.delete(k)
  }
}
const weigh = (key: string, r: Drawn) => key.length + (r.ok ? r.lines.reduce((a, l) => a + l.length + 1, 0) : r.reason.length)

/** Whether drawMermaid(source, width) would answer from the cache. Pure: it leaves the order alone. */
export function isCached(source: string, width: number): boolean {
  return cache.has(`${width}\u0000${source}`)
}

export function drawMermaid(source: string, w: number): Drawn {
  const key = `${w}\u0000${source}`
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  let r: Drawn
  try { r = draw(source, w) } catch (e) {
    r = { ok: false, reason: failureReason(e) }
  }
  const size = weigh(key, r)
  cache.set(key, r)
  sizes.set(key, size)
  held += size
  trim()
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
