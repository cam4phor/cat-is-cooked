import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren, RenderSurface } from 'claude-code'

import type { Viewed, Touched, Finder, Seen, ReplyAt, Goto, Instruction, Trees, TableAt, Repo, StatusPage } from '../types'
import { SESSIONS, isSessionId, metaFrom, sessionRows, sessionsBanner, DEFAULT_PERIOD, type SessionMeta } from './sessions'
import { CACHE_CHARS, drawMermaid, isCached, setCacheLimit, kindOf, mermaidKey, isMermaidPath, type Drawn } from './mermaid'
import { buildTree, firstMatch, isUnder, joinPath, moreText, nameOnDisk, parentOf, prepare, reachable, REFUSED, sizeText, SLOW, stepFile, treeIndent, type Entry, type Listing, type Row, type TreeState } from './tree'
import { clean, cutCells, oneLine } from './text'
import { EMPTY_STATUS, STATUS, STATUS_SPEC, addAsked, applyReport, clearBar, clearDone, foldersIn, isPath, isWeb, noteWork, ownFilters, progressText, reportLine, reportText, settleAsked, splitStatus, statusHint, takeDown } from './status'
import { fitCells, formatName, isPicturePath, localTarget, pictureLine, pngInfo, sipsSize, turned, type Size } from './pictures'
import { cellText, columnsOf, delimiterOf, findCells, lastFirst, layout, padCell, parseTable, rowAtLine, type Column, type Hit, type Parsed, type Slot, type Table } from './csv'
import { parseLines, walkBack, historyMarkdown, compactHeading, dayOf, hhmm, type Turn, type Lineage } from './transcript'

export { clean, cutCells }

const PANE = 'file-viewer'
const viewed = atom({ plugin: 'file-viewer', key: 'viewed' } as const, { path: '', mtimeMs: 0 } as Viewed, {
  shape: 'viewed-1',
})


const cells = (line: string) =>
  line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
const isSep = (line: string) => line.length < 4000 && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)
const plain = (t: string) => t.replace(/\*\*|`/g, '')
const lineAt = (lines: string[], i: number) => lines[i] ?? ''

// A path under the home folder written from "~", for showing: shorter, and a screenshot
// or a stream doesn't carry the user's name. Copying a path still copies it whole.
export const tilde = (path: string, home: string | undefined) =>
  home && home !== '/' && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path
// The home folder, read once a session for showing paths.
let homeDir: string | undefined
const showPath = (path: string) => clean(tilde(path, homeDir))

// "%20" and the like in a link, or the text as it is when it is not valid escaping.
export const decoded = (text: string) => {
  try { return decodeURIComponent(text) } catch { return text }
}

// A markdown table starting at line i: its header cells, its rows, and the index of
// the first line after it. Undefined when line i does not start a table.
const mdTableAt = (lines: string[], i: number) => {
  const first = lineAt(lines, i)
  if (!(first.trim().startsWith('|') && i + 1 < lines.length && isSep(lineAt(lines, i + 1)))) return undefined
  const rows: string[][] = []
  let end = i + 2
  while (end < lines.length && lineAt(lines, end).trim().startsWith('|')) rows.push(cells(lineAt(lines, end++)))
  return { head: cells(first), rows, end }
}

// Markdown tables draw at the terminal's width, not the pane's. Any table wider than
// the pane becomes a stacked list: one block per row, "Header: value" lines.
export const fitTables = (md: string, width: number): string => {
  const lines = md.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const table = mdTableAt(lines, i)
    if (!table) { out.push(lineAt(lines, i)); continue }
    const { head, rows, end } = table
    const widths = head.map((h, k) => Math.max(plain(h).length, ...rows.map(r => plain(r[k] ?? '').length)))
    const tableWidth = widths.reduce((a, b) => a + b, 0) + 3 * head.length + 1
    if (tableWidth <= width) {
      out.push(...lines.slice(i, end))
    } else {
      for (const r of rows) {
        out.push(`- **${plain(r[0] ?? '')}**`)
        for (let k = 1; k < head.length; k++) if ((r[k] ?? '') !== '') out.push(`  - ${plain(head[k] ?? '')}: ${r[k]}`)
      }
      out.push('')
    }
    i = end - 1
  }
  return out.join('\n')
}

// Every block knows its lines in the file, [start, end) counted from 0, and its source.
type Span = { start: number; end: number; raw: string }
type Segment = Span & (
  | { kind: 'md'; text: string }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'meta'; pairs: [string, string][] }
  | { kind: 'code'; text: string; code: string })

const FENCE = /^( *)(`{3,}|~{3,})/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(\s+#+)?\s*$/

// A fenced block whose info string is "mermaid" (any case, trimmed) is a diagram.
export const isMermaidFence = (seg: Segment) =>
  seg.kind === 'code' && /^ *(?:`{3,}|~{3,})\s*mermaid\s*$/i.test(seg.text.split('\n', 1)[0] ?? '')

// "[ ]" and "[x]" at the start of a list item, as boxes the eye can scan.
const checkbox = (line: string) =>
  line.replace(/^(\s*(?:[-*+]|\d+\.)\s+)\[([ xX])\](?=\s|$)/, (_, lead: string, mark: string) => lead + (mark === ' ' ? '☐' : '☑'))

// Split markdown into paragraphs, tables, ATX headings ("## Title") and fenced code
// blocks. Inside a fence nothing else is split out, so a "#" comment there stays code.
// Plain text splits at a blank line only when what follows starts at the margin, so an
// indented continuation (a list item's second paragraph) stays with what it belongs to.
export const segments = (md: string): Segment[] => {
  const lines = md.split('\n')
  const out: Segment[] = []
  let buf: string[] = []
  let from = 0
  // YAML front matter: "---" on the first line, closed by "---" or "..." within 60 lines.
  if (lineAt(lines, 0).trim() === '---') {
    const close = lines.slice(1, 61).findIndex(l => /^(---|\.\.\.)\s*$/.test(l))
    if (close >= 0) {
      const inner = lines.slice(1, close + 1)
      const pairs = inner.flatMap(l => {
        const m = /^([\w.-]+)\s*:\s*(.*)$/.exec(l)
        return m ? [[m[1] ?? '', (m[2] ?? '').replace(/^["']|["']$/g, '')] as [string, string]] : []
      })
      out.push({ kind: 'meta', pairs, start: 0, end: close + 2, raw: lines.slice(0, close + 2).join('\n') })
      from = close + 2
    }
  }
  const flush = (end: number) => {
    while (buf.length && (buf[buf.length - 1] ?? '').trim() === '') buf.pop()
    if (buf.length) out.push({ kind: 'md', text: buf.join('\n'), start: from, end: from + buf.length, raw: lines.slice(from, from + buf.length).join('\n') })
    buf = []
    from = end
  }
  for (let i = from; i < lines.length; i++) {
    const line = lineAt(lines, i)
    if (line.trim() === '') {
      let j = i + 1
      while (j < lines.length && lineAt(lines, j).trim() === '') j++
      if (buf.length === 0 || /^\S/.test(lineAt(lines, j))) { flush(i + 1); from = i + 1; continue }
      buf.push(line)
      continue
    }
    if (buf.length === 0) from = i
    const open = FENCE.exec(line)
    if (open) {
      flush(i)
      const [, indent = '', mark = ''] = open
      // The fence closes on the same character, at least as long, with nothing after it.
      const closes = (l: string) => {
        const end = l.trim()
        return end.length >= mark.length && end === (mark[0] ?? '').repeat(end.length)
      }
      let end = i + 1
      while (end < lines.length && !closes(lineAt(lines, end))) end++
      const outdent = (l: string) => l.slice(Math.min(indent.length, l.length - l.trimStart().length))
      const stop = Math.min(end + 1, lines.length)
      out.push({
        kind: 'code',
        text: lines.slice(i, end + 1).map(outdent).join('\n'),
        code: lines.slice(i + 1, end).map(outdent).join('\n'),
        start: i, end: stop, raw: lines.slice(i, stop).join('\n'),
      })
      i = end
      from = stop
      continue
    }
    const heading = HEADING.exec(line)
    const table = heading ? undefined : mdTableAt(lines, i)
    if (heading) {
      flush(i)
      out.push({ kind: 'heading', level: heading[1]?.length ?? 1, text: heading[2] ?? '', start: i, end: i + 1, raw: line })
      from = i + 1
    } else if (table) {
      flush(i)
      out.push({ kind: 'table', head: table.head, rows: table.rows, start: i, end: table.end, raw: lines.slice(i, table.end).join('\n') })
      i = table.end - 1
      from = table.end
    } else buf.push(checkbox(line))
  }
  flush(lines.length)
  return out
}

// A section: a heading and everything up to the next heading of its level or higher.
export const sectionEnd = (segs: Segment[], n: number): number => {
  const head = segs[n]
  if (!head || head.kind !== 'heading') return head?.end ?? 0
  for (let k = n + 1; k < segs.length; k++) {
    const s = segs[k]
    if (s && s.kind === 'heading' && s.level <= head.level) return s.start
  }
  return segs[segs.length - 1]?.end ?? head.end
}

// The lines [start, end) as written, without the blank lines at the end.
export const sourceOf = (body: string, start: number, end: number) =>
  body.split('\n').slice(start, end).join('\n').replace(/\s+$/, '')

// The lines holding `query`, any case, counted from 0.
export const findLines = (body: string, query: string): number[] => {
  const q = query.toLowerCase()
  if (!q.trim()) return []
  const hits: number[] = []
  body.split('\n').forEach((l, k) => { if (l.toLowerCase().includes(q)) hits.push(k) })
  return hits
}

// The block a line is drawn in: its paragraph, table, heading or code block when the
// page is formatted (`segs`), its run of RAW_CHUNK lines when it is not.
export const blockIndex = (segs: Segment[] | undefined, line: number) => {
  if (!segs) return Math.floor(line / RAW_CHUNK)
  const k = segs.findIndex(s => s.end > line)
  return k < 0 ? Math.max(0, segs.length - 1) : k
}

// A short fingerprint of a block's source, to tell later whether it changed.
export const fingerprint = (text: string) => {
  let h = 5381
  for (let k = 0; k < text.length; k++) h = ((h * 33) ^ text.charCodeAt(k)) >>> 0
  return `${h.toString(36)}.${text.length}`
}

// Which blocks are new or changed against what was seen, and how many seen ones are gone.
export const changesSince = (seen: string[], now: string[]) => {
  const left = new Map<string, number>()
  for (const f of seen) left.set(f, (left.get(f) ?? 0) + 1)
  const changed: number[] = []
  now.forEach((f, k) => {
    const n = left.get(f) ?? 0
    if (n > 0) left.set(f, n - 1)
    else changed.push(k)
  })
  // An edited block shows up as one new and one gone: count it once, as changed.
  const gone = [...left.values()].reduce((a, b) => a + b, 0)
  return { changed, removed: Math.max(0, gone - changed.length) }
}

// The matched line cut to `width` around the match: before, the match, after.
export const around = (line: string, query: string, width: number): [string, string, string] => {
  const text = line.trim()
  const at = text.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return [text.slice(0, width), '', '']
  const room = Math.max(0, width - query.length)
  const lead = Math.min(at, Math.floor(room / 3))
  const before = (at - lead > 0 ? '…' : '') + text.slice(at - lead, at)
  const afterRoom = Math.max(0, room - before.length)
  const rest = text.slice(at + query.length)
  const after = rest.length > afterRoom ? `${rest.slice(0, Math.max(0, afterRoom - 1))}…` : rest
  return [before, text.slice(at, at + query.length), after]
}

// The pane's name for "Claude's reply" where a file's path would be.
export const REPLY = 'claude:reply'
// And for the list of instruction files this session loaded.
export const MEMORY = 'claude:memory'
// And for a session's whole conversation: this one, or another by its id.
export const HISTORY = 'claude:history'
export const SESSION_PREFIX = 'claude:session:'
export { SESSIONS }
const isHistoryPage = (p: string) => p === HISTORY || p.startsWith(SESSION_PREFIX)
const sessionIdOf = (p: string) => (p.startsWith(SESSION_PREFIX) ? p.slice(SESSION_PREFIX.length) : undefined)
const isPage = (p: string) => p === REPLY || p === MEMORY || p === SESSIONS || p === STATUS || isHistoryPage(p)

type Message = { role: 'user' | 'assistant'; text: string; uuid?: string; toolResults?: unknown[] }

// Claude's replies: everything it wrote between one prompt of the person's and the next,
// its text joined, tool calls and their results left out. Oldest first.
export const groupReplies = (messages: readonly Message[]): { uuid: string; text: string }[] => {
  const out: { uuid: string; text: string }[] = []
  let open: { uuid: string; parts: string[] } | undefined
  const close = () => { if (open?.parts.length) out.push({ uuid: open.uuid, text: open.parts.join('\n\n') }); open = undefined }
  for (const m of messages) {
    if (m.role === 'user') {
      if (m.text.trim() && !(m.toolResults?.length)) close()
      continue
    }
    if (!m.text.trim()) continue
    if (!open) open = { uuid: m.uuid ?? `reply-${out.length}`, parts: [] }
    open.parts.push(clean(m.text.trim()))
  }
  close()
  return out
}

// Markdown as plain text to paste anywhere: a paragraph's lines joined into one, list
// items one to a line, code kept as it is, and the marks (**, `, #, >, links) taken off.
export const asText = (md: string): string => {
  const out: string[] = []
  let inCode = ''
  // How many quote marks the open fence's line had: its code lines lose that many, no more.
  let codeDepth = 0
  // Whether a line of prose goes on the one before: not after code or a blank line.
  let joins = false
  const inline = (t: string) => t
    .replace(/!?\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)[^)]*\)/g, (_, label: string, url: string) => (/^[a-z]+:\/\//i.test(url) && label !== url ? `${label} (${url})` : label))
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|\W)[*_](\S[^*_]*\S|\S)[*_](?=\W|$)/g, '$1$2')
  for (const source of md.split('\n')) {
    if (inCode) {
      // Code keeps its own ">" (a prompt, a redirect): only the quote around the fence comes off.
      let code = source
      for (let d = 0; d < codeDepth; d++) code = code.replace(/^\s*> ?/, '')
      const close = FENCE.exec(code)
      if (close && code.trim().startsWith(inCode)) { inCode = ''; continue }
      out.push(code)
      continue
    }
    // A quote's marks come off first, so code quoted in a prompt is found and kept as code.
    const marks = /^(\s*> ?)*/.exec(source)?.[0] ?? ''
    const line = source.slice(marks.length)
    const fence = FENCE.exec(line)
    if (fence) { inCode = fence[2] ?? '```'; codeDepth = (marks.match(/>/g) ?? []).length; joins = false; continue }
    const quote = line.trim()
    if (!quote) { if (out.length && out[out.length - 1] !== '') out.push(''); joins = false; continue }
    const heading = HEADING.exec(quote)
    if (heading) { out.push(inline(heading[2] ?? '')); joins = true; continue }
    const isItem = /^([-*+]|\d+[.)])\s/.test(quote) || quote.startsWith('|')
    const last = out[out.length - 1]
    // A line that is not a new item continues the line before, unless that one was blank or code.
    if (!isItem && joins && last !== undefined) out[out.length - 1] = `${last} ${inline(quote)}`
    else out.push(inline(checkbox(quote)))
    joins = true
  }
  while (out[out.length - 1] === '') out.pop()
  return out.join('\n')
}

// Click to copy draws prose itself, as styled Text in a Button, since a Button cannot hold
// Markdown. A run of inline text with the marks it was written with, the marks taken off.
export type Run = { text: string; bold?: true; italic?: true; code?: true; strike?: true; link?: true; href?: string }
type Style = Omit<Run, 'text'>
const STYLES = ['bold', 'italic', 'code', 'strike', 'link'] as const
// `code`, **bold**, __bold__, ~~strike~~, *em*, _em_, [label](url) and ![alt](url), and a
// backslash escape. Lengths are capped so a long run of stray marks cannot make it slow.
const INLINE = new RegExp([
  /(`+)([^`]|[^`][\s\S]{0,1000}?[^`])\1(?!`)/.source,
  /\*\*(?=\S)([\s\S]{0,1000}?\S)\*\*(?!\*)/.source,
  /(?<!\w)__(?=\S)([\s\S]{0,1000}?\S)__(?!\w)/.source,
  /~~(?=\S)([\s\S]{0,1000}?\S)~~/.source,
  /(?<!\*)\*(?=[^\s*])([\s\S]{0,1000}?[^\s*])\*(?!\*)/.source,
  /(?<!\w)_(?=[^\s_])([\s\S]{0,1000}?[^\s_])_(?!\w)/.source,
  /!?\[([^\]\n]{0,500})\]\(<?((?:[^()<>\s]|\([^()\s]{0,2048}\)){0,2048})>?(?:\s+"[^"\n]{0,500}")?\)/.source,
  /\\([!-/:-@[-`{-~])/.source,
].join('|'), 'g')
export const inlineRuns = (text: string, style: Style = {}): Run[] => {
  const out: Run[] = []
  const push = (t: string, s: Style) => {
    if (!t) return
    const last = out[out.length - 1]
    if (last && STYLES.every(k => last[k] === s[k]) && last.href === s.href) last.text += t
    else out.push({ text: t, ...s })
  }
  const nest = (inner: string, add: Style) => { for (const { text: t, ...s } of inlineRuns(inner, { ...style, ...add })) push(t, s) }
  let at = 0
  for (const m of text.matchAll(INLINE)) {
    push(text.slice(at, m.index), style)
    const [, fence, code, bold, bold2, strike, em, em2, label, href, escaped] = m
    // Code keeps its text as written, one space trimmed from each end when both have one.
    if (fence !== undefined) push(/^ .*\S.* $/s.test(code ?? '') ? (code ?? '').slice(1, -1) : (code ?? ''), { ...style, code: true })
    else if (bold !== undefined || bold2 !== undefined) nest(bold ?? bold2 ?? '', { bold: true })
    else if (strike !== undefined) nest(strike, { strike: true })
    else if (em !== undefined || em2 !== undefined) nest(em ?? em2 ?? '', { italic: true })
    else if (label !== undefined) nest(label, { link: true, href: href ?? '' })
    else push(escaped ?? '', style)
    at = (m.index ?? 0) + m[0].length
  }
  push(text.slice(at), style)
  return out
}

// A paragraph's lines as the pane draws them: each trimmed, a hard break's backslash gone.
const proseLines = (lines: string[]) => lines.map(l => l.trim().replace(/\\$/, '')).join('\n')
// A quote's line without its marks.
const quoteLine = (line: string) => checkbox(line.replace(/^\s*(>\s?)+/, '').trim()).replace(/\\$/, '')
// Inline Markdown as the plain text the pane draws for it, with a web link's address after
// its label, as asText writes one.
export const inlineText = (text: string): string => {
  const runs = inlineRuns(clean(text))
  let out = ''
  let label = ''
  runs.forEach((r, k) => {
    out += r.text
    label = r.href !== undefined && runs[k - 1]?.href === r.href ? label + r.text : r.text
    if (r.href && runs[k + 1]?.href !== r.href && /^[a-z]+:\/\//i.test(r.href) && label !== r.href) out += ` (${r.href})`
  })
  return out
}

// What only Markdown draws: a fence, a heading or a table line. A quote or callout holding
// one stays Markdown, so quoted code keeps its marks and indentation as in 0.9.0.
const isNotProse = (line: string) => FENCE.test(line) || HEADING.test(line) || /^\s*\|/.test(line)
// Lists deeper than this stay Markdown: each level nests two boxes, and a tree has 32 levels.
const ITEM_DEPTH = 6

// Prose as the blocks a click copies: a paragraph, one list item with the sub-items under
// it, or a quote. `raw` is what the pane leaves to Markdown and no click copies: a rule, a
// heading underlined with = or -, or indented code. Lines [start, end) of the text.
export type Block = { kind: 'para' | 'item' | 'quote' | 'raw'; lines: string[]; start: number; end: number }
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+|$)/
const QUOTE = /^ {0,3}>/
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/
const indentOf = (line: string) => (/^[ \t]*/.exec(line)?.[0] ?? '').replace(/\t/g, '    ').length
const widthOf = (text: string) => text.replace(/\t/g, '    ').length
export const proseBlocks = (text: string): Block[] => {
  const lines = text.split('\n')
  const out: (Block & { indent: number; isCode: boolean })[] = []
  let blank = false
  for (let i = 0; i < lines.length; i++) {
    const line = lineAt(lines, i)
    if (!line.trim()) { blank = true; continue }
    const cur = out[out.length - 1]
    const ind = indentOf(line)
    const item = ITEM.exec(line)
    const add = () => { if (cur) { cur.lines.push(...lines.slice(cur.end, i + 1)); cur.end = i + 1 } }
    const open = (kind: Block['kind'], indent = 0, isCode = false) => out.push({ kind, lines: [line], start: i, end: i + 1, indent, isCode })
    // A numbered line other than 1. inside a paragraph goes on with it, as in CommonMark.
    const startsList = item && !(cur?.kind === 'para' && !blank && /^\d/.test(item[2] ?? '') && parseInt(item[2] ?? '', 10) !== 1)
    if (cur?.kind === 'raw' && cur.isCode && ind >= 4) add()
    else if (cur?.kind === 'para' && !blank && UNDERLINE.test(line)) { cur.kind = 'raw'; add() }
    else if (cur?.kind === 'item' && ind > cur.indent) add()
    else if (RULE.test(line)) open('raw')
    else if (startsList) open('item', ind)
    else if (QUOTE.test(line)) { if (cur?.kind === 'quote' && !blank) add(); else open('quote') }
    else if (!blank && cur && cur.kind !== 'raw') add()
    else if ((blank || !cur) && ind >= 4) open('raw', 0, true)
    else open('para')
    blank = false
  }
  return out.map(({ kind, lines: l, start, end }) => ({
    kind: (kind === 'quote' && l.some(x => isNotProse(x.replace(/^\s*(>\s?)+/, ''))))
      || (kind === 'item' && depthOf(itemTree(l)) > ITEM_DEPTH) ? 'raw' : kind,
    lines: l, start, end,
  }))
}

// The local pictures of a Markdown document. A paragraph that holds one is cut into parts: each
// picture's line, and the text between. Lines [start, end) of the document, as a Segment's.
// `isLate`: past the first PICTURES_DRAWN, so only its caption shows.
type DocPicture = { path: string; alt: string; isLate: boolean }
export type DocPart = { start: number; end: number; text: string; picture?: DocPicture }
const PICTURES_DRAWN = 20
// How often a document's pictures were worked out; only tests read it.
export const pictureLooks = { times: 0 }
const COMMENT = /^ {0,3}<!--/
// By segment, those that hold a picture alone. A picture's line counts where the paragraph it is in
// holds nothing but such lines, with a blank line, a heading or an end of the text on both sides.
// It starts in the first column: an indented one belongs to a list item, or is code. What an HTML
// comment holds is left alone. A paragraph without one costs a look at the start of each of its lines.
export const pictureParts = (segs: Segment[], dir: string, home: string): Map<number, DocPart[]> => {
  pictureLooks.times++
  const out = new Map<number, DocPart[]>()
  let count = 0
  let isInComment = false
  segs.forEach((seg, n) => {
    if (seg.kind === 'meta') return
    if (seg.kind === 'code') {
      if (seg.raw.includes('-->')) isInComment = false
      return
    }
    const lines = seg.raw.split('\n')
    const refs = lines.map(l => {
      if (!isInComment && !COMMENT.test(l)) return seg.kind === 'md' && /^\S/.test(l) ? pictureLine(l) : null
      isInComment = !l.includes('-->')
      return null
    })
    if (seg.kind !== 'md') return
    const paths = refs.map(ref => {
      const path = ref && localTarget(ref.target, dir, home)
      return path && isPicturePath(path) ? path : undefined
    })
    if (!paths.some(Boolean)) return
    const blocks = proseBlocks(seg.text)
    const before = segs[n - 1], after = segs[n + 1]
    // A heading underlined with = or - is a raw block, as a rule and indented code are.
    const isUnderlined = (b: Block) => b.kind === 'raw' && b.lines.length > 1 && UNDERLINE.test(b.lines.at(-1) ?? '')
    const isFree = (b: Block, k: number) => {
      const above = blocks[k - 1], below = blocks[k + 1]
      return (above ? above.end < b.start || isUnderlined(above) : !before || before.end < seg.start || before.kind === 'heading' || before.kind === 'meta')
        && (below ? below.start > b.end : !after || after.start > seg.end || after.kind === 'heading')
    }
    const parts: DocPart[] = []
    const text = seg.text.split('\n')
    let from = 0
    const addText = (to: number) => {
      while (from < to && !lineAt(lines, from).trim()) from++
      while (to > from && !lineAt(lines, to - 1).trim()) to--
      if (to > from) parts.push({ start: seg.start + from, end: seg.start + to, text: text.slice(from, to).join('\n') })
    }
    blocks.forEach((b, k) => {
      if (b.kind !== 'para' || !isFree(b, k) || refs.slice(b.start, b.end).includes(null)) return
      for (let i = b.start; i < b.end; i++) {
        const path = paths[i]
        if (!path) continue
        addText(i)
        parts.push({ start: seg.start + i, end: seg.start + i + 1, text: lineAt(lines, i), picture: { path, alt: refs[i]?.alt ?? '', isLate: count++ >= PICTURES_DRAWN } })
        from = i + 1
      }
    })
    if (parts.length === 0) return
    addText(lines.length)
    out.set(n, parts)
  })
  return out
}
// The part a line is in, or the one before it.
const partAt = (parts: DocPart[], line: number) => Math.max(0, parts.findLastIndex(p => p.start <= line))
const partKey = (n: number, k: number) => `p${n}:${k}`
// Where a line of a document is drawn inside its block, when that isn't at the block's top.
const partKeyAt = (parts: Map<number, DocPart[]>, n: number, line: number): string | undefined => {
  const k = partAt(parts.get(n) ?? [], line)
  return k > 0 ? partKey(n, k) : undefined
}
// Worked out once for each text: the document drawn last.
let pictured: { path: string; body: string; home: string; parts: Map<number, DocPart[]> } | undefined
const partsOf = (path: string, body: string, segs: Segment[]): Map<number, DocPart[]> => {
  const home = homeDir ?? ''
  if (pictured?.path !== path || pictured.body !== body || pictured.home !== home) {
    pictured = { path, body, home, parts: pictureParts(segs, path.slice(0, path.lastIndexOf('/')), home) }
    forgetOthers(path, shownPictures(pictured.parts).map(p => p.path))
  }
  return pictured.parts
}
// Those that are prepared and drawn, in order.
const shownPictures = (parts: Map<number, DocPart[]>): DocPicture[] =>
  [...parts.values()].flat().flatMap(p => (p.picture && !p.picture.isLate ? [p.picture] : []))

// A list item as a tree: its marker, then its text lines and sub-items in order ('' where a
// blank line parts two paragraphs).
type ItemNode = { marker: string; parts: (string | ItemNode)[] }
export const itemTree = (lines: string[]): ItemNode => {
  // Task boxes ("[ ]", "[x]") as ☐ and ☑, as segments() draws them in a file.
  const top = checkbox(lineAt(lines, 0))
  const first = ITEM.exec(top)
  const root: ItemNode = { marker: first?.[2] ?? '-', parts: [top.slice(first?.[0].length ?? 0).trim()] }
  const stack = [{ node: root, indent: indentOf(lineAt(lines, 0)), col: widthOf(first?.[0] ?? '') }]
  let blank = false
  for (const source of lines.slice(1)) {
    if (!source.trim()) { blank = true; continue }
    const line = checkbox(source)
    const ind = indentOf(line)
    const m = ITEM.exec(line)
    if (m && ind > (stack[0]?.indent ?? 0)) {
      while (stack.length > 1 && (stack[stack.length - 1]?.indent ?? 0) >= ind) stack.pop()
      const node: ItemNode = { marker: m[2] ?? '-', parts: [line.slice(m[0].length).trim()] }
      stack[stack.length - 1]?.node.parts.push(node)
      stack.push({ node, indent: ind, col: widthOf(m[0]) })
    } else {
      // After a blank line, text belongs to the item whose text it lines up under.
      if (blank) while (stack.length > 1 && ind < (stack[stack.length - 1]?.col ?? 0)) stack.pop()
      stack[stack.length - 1]?.node.parts.push(...(blank ? [''] : []), line.trim())
    }
    blank = false
  }
  return root
}

const depthOf = (node: ItemNode): number =>
  1 + Math.max(0, ...node.parts.map(p => (typeof p === 'string' ? 0 : depthOf(p))))

// An item's text parts as paragraphs, and its sub-items, in order.
const itemPieces = (node: ItemNode): (string[] | ItemNode)[] => {
  const out: (string[] | ItemNode)[] = []
  for (const part of node.parts) {
    const last = out[out.length - 1]
    if (typeof part !== 'string') out.push(part)
    else if (part === '') out.push([])
    else if (Array.isArray(last)) last.push(part)
    else out.push([part])
  }
  return out.filter(p => !Array.isArray(p) || p.length > 0)
}

// A list item as plain text, as drawn: without its own bullet or number (unless `isMarked`),
// its sub-items under it, indented, each with its own; its lines kept.
const itemLines = (node: ItemNode, depth: number, isMarked = false): string[] => {
  const pad = '  '.repeat(depth)
  const mark = isMarked || depth > 0 ? `${/^\d/.test(node.marker) ? node.marker : '-'} ` : ''
  const hang = ' '.repeat(mark.length)
  const out: string[] = []
  let isFirst = true
  for (const piece of itemPieces(node)) {
    if (!Array.isArray(piece)) { out.push(...itemLines(piece, depth + 1)); continue }
    if (!isFirst && depth === 0) out.push('')
    inlineText(proseLines(piece)).split('\n').forEach((line, q) => out.push(`${pad}${isFirst && q === 0 ? mark : hang}${line}`))
    isFirst = false
  }
  if (isFirst && mark) out.unshift(`${pad}${mark.trimEnd()}`)
  return out
}

// What a click on a block copies: plain text, as asText makes it. A quote loses its own
// ">" first, so a ">" line alone parts two of its paragraphs as a blank line does.
export const blockText = (block: Block, isMarked = false): string =>
  block.kind === 'raw' ? block.lines.join('\n')
  : block.kind === 'item' ? itemLines(itemTree(block.lines), 0, isMarked).join('\n')
  : block.kind === 'quote' ? block.lines.map(l => inlineText(quoteLine(l))).join('\n').replace(/\n+$/, '')
  : inlineText(proseLines(block.lines))
// Blocks drawn together (a callout's body) as one text, a blank line where the source has one.
export const blocksText = (blocks: Block[]): string =>
  blocks.map((b, k) => (k > 0 && b.start > (blocks[k - 1]?.end ?? 0) ? '\n' : '') + blockText(b, true)).join('\n')

// A heading's anchor as GitHub spells it: lower case, punctuation dropped, spaces as "-".
export const slug = (text: string) =>
  plain(text).trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')

// "file.md:12", "file.md:12-20", "file.md#L12" and "file.md#some-heading": the file and
// where in it. Only when what follows the name looks like one of those.
export const splitTarget = (raw: string): { path: string; line?: number; anchor?: string } => {
  const lined = /^(.*?)(?::(\d+)(?:[-:]\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(raw)
  if (lined && lined[1]) return { path: lined[1], line: Number(lined[2] ?? lined[3]) }
  const anchored = /^(.*?\.[A-Za-z0-9]{1,8})#([^#\s]+)$/.exec(raw)
  if (anchored && anchored[1]) return { path: anchored[1], anchor: decoded(anchored[2] ?? '') }
  return { path: raw }
}

// Links in a stretch of Markdown that lead somewhere the pane can go: another file
// (relative or absolute, with any #anchor) or a heading here (#anchor). Web links are left.
export const linksIn = (text: string): { label: string; target: string }[] => {
  const found: { label: string; target: string }[] = []
  // Lengths are capped so a long run of "[a](" cannot make the search slow.
  for (const m of text.matchAll(/(?<!!)\[([^\]\n]{1,500})\]\(<?([^)>\s]{1,2048})>?(?:\s+"[^"\n]{0,500}")?\)/g)) {
    const target = m[2] ?? ''
    if (!target || (/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith(SESSION_PREFIX)) || target.startsWith('//')) continue
    if (!found.some(f => f.target === target)) found.push({ label: plain(m[1] ?? target), target })
  }
  return found
}

// The line a heading anchor points at, or undefined.
export const anchorLine = (body: string, anchor: string): number | undefined => {
  const want = anchor.replace(/^#/, '').toLowerCase()
  const seg = segments(body).find(s => s.kind === 'heading' && slug(s.text) === want)
  return seg?.start
}

// A GitHub callout ("> [!NOTE]" and the quote under it): its kind and its text, quote
// marks taken off. Undefined for any other stretch.
const CALLOUTS: Record<string, { label: string; color: 'suggestion' | 'success' | 'merged' | 'warning' | 'error' }> = {
  NOTE: { label: 'ℹ Note', color: 'suggestion' },
  TIP: { label: '✦ Tip', color: 'success' },
  IMPORTANT: { label: '❢ Important', color: 'merged' },
  WARNING: { label: '⚠ Warning', color: 'warning' },
  CAUTION: { label: '⛔ Caution', color: 'error' },
}
export const calloutOf = (text: string) => {
  const m = /^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(.*)$/im.exec(text.split('\n')[0] ?? '')
  if (!m || !text.split('\n').every(l => l.trimStart().startsWith('>'))) return undefined
  const kind = CALLOUTS[(m[1] ?? 'NOTE').toUpperCase()] ?? CALLOUTS.NOTE!
  const rest = text.split('\n').slice(1).map(l => l.trimStart().replace(/^>\s?/, ''))
  return { ...kind, title: m[2] ?? '', body: rest.join('\n').trim() }
}

// The instruction-files page: what each file is, its size, and a link that opens it.
export const memoryPage = (files: { path: string; kind: string; parent?: string; loadedChars?: number; diskChars?: number; lines?: number }[], isExact: boolean, home?: string) => {
  const total = files.reduce((a, f) => a + (f.loadedChars ?? f.diskChars ?? 0), 0)
  const out = [
    '# Instructions this session loads',
    '',
    isExact
      ? `${files.length} files · ${formatTokens(total)} in all, as the session read them at its start.`
      : `${files.length} files · ${formatTokens(total)} in all, found on disk. The session's own list arrives with its next start (a new session or /clear).`,
  ]
  const order = ['managed', 'user', 'project', 'local', 'memory']
  const kinds = [...new Set(files.map(f => f.kind))].sort((a, b) => order.indexOf(a) - order.indexOf(b))
  for (const kind of kinds) {
    out.push('', `## ${kind[0]?.toUpperCase()}${kind.slice(1)}`)
    for (const f of files.filter(x => x.kind === kind)) {
      const size = f.loadedChars ?? f.diskChars ?? 0
      const facts = [f.lines !== undefined ? `${f.lines} lines` : '', formatTokens(size)]
      // Loaded shorter than the file on disk: the rest never reached Claude.
      const cut = f.loadedChars !== undefined && f.diskChars !== undefined && f.loadedChars < f.diskChars * 0.95
        ? `⚠ only ${Math.round((100 * f.loadedChars) / f.diskChars)}% of it was loaded` : ''
      // One line: the link (drawn as its path, and as a ↗ button under the section) and its facts.
      out.push('', `[${baseName(f.path)}](${tilde(f.path, home)}) · ${facts.filter(Boolean).join(' · ')}${f.parent ? ` · imported by ${baseName(f.parent)}` : ''}${cut ? ` · ${cut}` : ''}`)
    }
  }
  return out.join('\n')
}

// Text as one code block, fenced longer than any run of backticks inside it.
const fenced = (text: string) => {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}\n${text}\n${fence}`
}

// What in a reply looks like a file: `inline code`, [link](targets) and bare paths. Only
// candidates; a button is drawn for those that turn out to be files.
export const pathsIn = (text: string): string[] => targetsIn(text).map(t => t.path)

// The same, each with the line or heading it names (docs/plan.md:12, a.md#setup).
export const targetsIn = (text: string): { path: string; line?: number; anchor?: string }[] => {
  const found: { path: string; line?: number; anchor?: string }[] = []
  const add = (raw: string) => {
    const where = splitTarget(raw.trim().replace(/^file:\/\//, '').replace(/[.,;:]+$/, ''))
    const path = where.path.replace(/(:\d+)+(-\d+)?$/, '').replace(/#.*$/, '')
    const looksLike = /^(~\/|\.{0,2}\/)?[^\n<>|*?"]*\.[A-Za-z0-9]{1,8}$/.test(path)
    // "//host/share" and URLs are never touched.
    if (looksLike && !path.startsWith('//') && !/^[a-z]+:\/\//i.test(path) && !found.some(f => f.path === path)) {
      found.push({ path, ...(where.line !== undefined ? { line: where.line } : {}), ...(where.anchor ? { anchor: where.anchor } : {}) })
    }
  }
  const prose = text.replace(/^ *(`{3,}|~{3,})[\s\S]*?^ *\1 *$/gm, ' ')
  const rest = prose
    .replace(/`([^`\n]+)`/g, (_, inside: string) => { add(inside); return ' ' })
    .replace(/\[[^\]\n]{0,500}\]\(<?([^)>\n]{1,2048})>?\)/g, (_, target: string) => { add(target); return ' ' })
    .replace(/\b[a-z]+:\/\/\S+/gi, ' ')
  for (const word of rest.split(/[\s()\[\]{}"']+/)) add(word.replace(/^\*+|\*+$/g, ''))
  return found.slice(0, 20)
}

// Heading colours by level, from the theme so light and dark terminals both read well.
export const headingColor = (level: number) =>
  level === 1 ? 'claude' : level === 2 ? 'suggestion' : level === 3 ? 'success' : undefined

// Column widths that fit `width`, like a browser's auto table layout: natural widths
// when they fit, else every column gets a floor and the rest is shared by need.
export const columnWidths = (natural: number[], width: number, floor = 8): number[] | null => {
  const gaps = 3 * (natural.length - 1)
  const room = width - gaps
  const total = natural.reduce((a, b) => a + b, 0)
  if (total <= room) return natural
  if (room < floor * natural.length) return null
  const base = natural.map(n => Math.min(n, floor))
  let left = room - base.reduce((a, b) => a + b, 0)
  const need = natural.map((n, k) => n - (base[k] ?? 0))
  const needSum = need.reduce((a, b) => a + b, 0) || 1
  const w = base.map((b, k) => b + Math.floor(((need[k] ?? 0) * left) / needSum))
  left = room - w.reduce((a, b) => a + b, 0)
  // Hand out what rounding left over, one cell at a time, to columns still short of natural.
  while (left > 0) {
    const short = w.findIndex((x, k) => x < (natural[k] ?? 0))
    if (short < 0) break
    for (let k = short; k < w.length && left > 0; k++) {
      const cur = w[k] ?? 0
      if (cur < (natural[k] ?? 0)) { w[k] = cur + 1; left-- }
    }
  }
  return w
}

const baseName = (p: string) => clean(p.split('/').pop() || p)

// Fold "." and ".." out of an absolute path.
const normalise = (p: string): string => {
  const parts: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return '/' + parts.join('/')
}

// What the person typed after /view, as an absolute path: an "@" mention, quotes and
// backslash-escaped spaces are taken off, "~" is the home folder, and anything else
// relative is under the session's folder. "" when nothing was typed.
export const resolvePath = (typed: string, cwd: string, home: string | undefined): string => {
  let p = typed.trim().replace(/^@/, '')
  const quoted = /^(['"])(.*)\1$/.exec(p)
  p = quoted ? (quoted[2] ?? '') : p.replace(/\\ /g, ' ')
  if (!p) return ''
  if (home && (p === '~' || p.startsWith('~/'))) p = home + p.slice(1)
  else if (!p.startsWith('/')) p = `${cwd}/${p}`
  return normalise(p)
}

// Files that are never text, known by name so they are not read at all; anything else
// is read and called binary when its start holds a NUL character, as `grep` and `git` do.
const BINARY_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|tiff?|heic|psd|pdf|zip|gz|tgz|bz2|xz|7z|rar|tar|jar|mp3|mp4|m4a|mov|avi|mkv|wav|flac|ogg|woff2?|ttf|otf|exe|dll|dylib|so|o|a|class|wasm|pyc|sqlite|db)$/i
export const looksBinary = (text: string) => text.slice(0, 8000).includes('\u0000')

// The most of a file the pane draws.
const MAX_BYTES = 95000
// What click-to-copy blocks may use of a drawing's 20,000 nodes (a string counts as one),
// less what the rest of the document draws (segmentNodes); the frame keeps the remainder.
const CARD_NODES = 15_000
// About what a block draws outside click to copy: a table 4 nodes a cell and 4 a row (a cell
// is a Box, a Button, a Text and its string), anything else about 6.
const segmentNodes = (seg: Segment) =>
  seg.kind === 'table' ? 4 * (seg.rows.length + 1) * (seg.head.length + 1) + 20 : 6
// And about the characters: a table draws each cell's text twice (the cell and its Button's
// label) and a rule under each row, about 4 times its source; anything else about its source.
const segmentChars = (seg: Segment) => (seg.kind === 'table' ? 4 : 1) * seg.raw.length

// A read that starts mid-file starts mid-line: keep only the whole lines after it.
export const tail = (text: string) => {
  const cut = text.indexOf('\n')
  return cut < 0 ? text : text.slice(cut + 1)
}

export const formatSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B`
  : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB`
  : `${(bytes / 1024 / 1024).toFixed(1)} MB`

const two = (n: number) => String(n).padStart(2, '0')

// A modified time in the local clock: 2026-01-02 03:04:05.
export const formatTime = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

// macOS keeps the person's date and time format in System Settings, which only its own
// formatter reads. Short date (the one the setting changes) with seconds in the time.
const SYSTEM_DATE = [
  '/usr/bin/osascript', '-l', 'JavaScript', '-e',
  'ObjC.import("Foundation"); function run(argv) { var f = $.NSDateFormatter.alloc.init; ' +
    'f.dateStyle = $.NSDateFormatterShortStyle; f.timeStyle = $.NSDateFormatterMediumStyle; ' +
    'return ObjC.unwrap(f.stringFromDate($.NSDate.dateWithTimeIntervalSince1970(Number(argv[0])))) }',
]
const systemDates = new Map<number, string>()

// Asked once for each modified time; year-month-day wherever the system cannot be asked.
async function modifiedAt($: EngineInterface, mtimeMs: number): Promise<string> {
  let when = systemDates.get(mtimeMs)
  if (when === undefined) {
    try {
      const ran = await $.process.run([...SYSTEM_DATE, String(Math.floor(mtimeMs / 1000))], { timeoutMs: 3000 })
      when = (ran.exitCode === 0 && ran.stdout.trim()) || formatTime(mtimeMs)
    } catch (error) {
      // A drawing that a newer one replaced has its calls aborted: the newer one asks for itself.
      if (/\baborted\b/.test(String(error))) return formatTime(mtimeMs)
      when = formatTime(mtimeMs)
    }
    systemDates.set(mtimeMs, when)
  }
  return when
}

// Characters as a person counts them (code points, not UTF-16 units), with a thousands comma.
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

export const formatCount = (text: string) => grouped(Array.from(text).length)

// A rough rule of thumb, about four characters to a token. Real counts depend on the model
// and the text (code and non-English text run higher), so the footer marks it with "~".
export const formatTokens = (characters: number) => `~${grouped(Math.ceil(characters / 4))} tokens`

// The same estimate, short, for the outline: ~80, ~1.2k.
export const shortTokens = (characters: number) => {
  const n = Math.ceil(characters / 4)
  return n < 1000 ? `~${n}` : `~${(n / 1000).toFixed(1)}k`
}

// Per file, the changed block "↓ next" last brought into view.
const changeCursor = new Map<string, number>()

// A copied cell's text for a toast: whole words up to 40 characters.
export const preview = (text: string) => {
  if (text.length <= 40) return text
  let out = ''
  for (const word of text.split(' ')) {
    const next = out ? `${out} ${word}` : word
    if (next.length > 40) break
    out = next
  }
  return `${out || text.slice(0, 40)}…`
}

// Whether resolving needs the session's folder or the home folder at all.
const isRelative = (typed: string) => !/^@?['"]?\//.test(typed.trim())
const isHomeRelative = (typed: string) => /^@?['"]?~(\/|['"]?$)/.test(typed.trim())

// Bookmarks: absolute paths, kept across sessions in $.store and mirrored in $.state
// so the pane redraws when they change.
const STORE_KEY = 'bookmarks'
const bookmarks = atom({ plugin: 'file-viewer', key: 'bookmarks' } as const, [] as string[], {
  shape: 'bookmarks-1',
})
// Which overlays are pinned open: the bookmark list (a click on its icon, or l) and the
// key list (?). A move to anything else in the pane closes the bookmark list. `rawFor` is the
// diagram file a line jump or find opened at its code: that file only, until another opens.
const overlays = atom({ plugin: 'file-viewer', key: 'overlays' } as const, { list: false, help: false, raw: false, outline: false, rawFor: '' }, {
  shape: 'overlays-4',
})
// The ```mermaid blocks switched from the diagram to their code, by mermaidKey (absent: the diagram).
const mermaidCode = atom({ plugin: 'file-viewer', key: 'mermaidCode' } as const, {} as Record<string, true>, {
  shape: 'mermaidCode-1',
})
// Bumped to draw again: a file with many diagrams draws one new one per render.
const mermaidTick = atom({ plugin: 'file-viewer', key: 'mermaidTick' } as const, 0, { shape: 'mermaidTick-1' })
// The diagrams the engine has drawn once in the view now open, by path, state key and width.
// One that misses the cache again (the cache is full of others) says so rather than being
// drawn again and again; so the engine's calls in a view are at most its diagrams. A view
// starts each time a file opens (`opened` counts them), and a block switched back to its
// diagram may draw once more.
const drawnOnce = new Set<string>()
let drawnPath = ''
let drawnView = -1
let opened = 0
const DRAWN_MAX = 5000
// When the redraw now waiting on the clock was asked for (0: none). One older than
// TICK_STALE_MS is taken as lost, should the clock never call back, and another is asked for.
let tickPendingSince = 0
const TICK_STALE_MS = 1000
// Why a diagram drawn once in this view is not drawn again (the cache let it go since).
const DRAWN_BEFORE = 'drawn before; reopen the file to draw it again'
const finder = atom({ plugin: 'file-viewer', key: 'finder' } as const, { isOpen: false, query: '', at: 0 } as Finder, {
  shape: 'finder-1',
})
// What each file's blocks were when the person last looked: set on first opening this
// session, and again by "seen". Blocks not among them are marked as changed.
const seen = atom({ plugin: 'file-viewer', key: 'seen' } as const, {} as Seen, {
  shape: 'seen-1',
})
const SEEN_FILES = 30
const replyAt = atom({ plugin: 'file-viewer', key: 'replyAt' } as const, { uuid: '' } as ReplyAt, { shape: 'replyAt-1' })
// Bumped when a turn ends, so the reply view reads the transcript again.
const replyTick = atom({ plugin: 'file-viewer', key: 'replyTick' } as const, 0, { shape: 'replyTick-1' })
// Bumped when a session's history has read more, so its page draws again.
const histTick = atom({ plugin: 'file-viewer', key: 'histTick' } as const, 0, { shape: 'histTick-1' })
const goto = atom({ plugin: 'file-viewer', key: 'goto' } as const, { path: '', line: -1 } as Goto, { shape: 'goto-1' })
// Whether a question from Claude opens its reply in the pane; kept across sessions.
const FOLLOW_KEY = 'followQuestions'
// Whether a new Markdown file Claude writes opens in the pane; kept across sessions.
const FOLLOW_WRITES_KEY = 'followWrites'
// The instruction files the session loaded, as its first prompt carried them.
const instructions = atom({ plugin: 'file-viewer', key: 'instructions' } as const, [] as Instruction[], { shape: 'instructions-1' })
const REPLY_ROWS = 400
// Lines per block in the raw view and in files that are not Markdown, so a jump lands close.
const RAW_CHUNK = 20
// The files Claude read or changed in this session, newest first.
const recent = atom({ plugin: 'file-viewer', key: 'recent' } as const, [] as Touched[], {
  shape: 'recent-1',
})
const RECENT_LENGTH = 8
const OPEN_BUTTONS = 4
const GROUP_BUTTONS = 6

// The bookmark list's own elements: its button and its key (l), its rows, and the star and its key (b),
// whose change the open list shows at once. Another top-row button, a copy, or a move by Tab closes it.
const LIST_OWN = new Set(['bookmarks', 'key-bookmarks', 'bookmark', 'key-bookmark'])
export const isInBookmarkList = (element: string | undefined) =>
  !!element && (LIST_OWN.has(element) || element.startsWith('bm:') || element.startsWith('recent:'))
const closeList = async ($: EngineInterface) => {
  if ((await read($, overlays)).list) await update($, overlays, o => ({ ...o, list: false }))
}

// The files opened in this session, either side of the one on screen, as a browser keeps them.
const trail = atom({ plugin: 'file-viewer', key: 'trail' } as const, { back: [] as string[], forward: [] as string[] }, {
  shape: 'trail-1',
})
const TRAIL_LENGTH = 50

// The folder trees. Their state lasts the session; what the folders hold is only in `listings`.
const trees = atom({ plugin: 'file-viewer', key: 'trees' } as const, { showHidden: false, last: '', roots: {} } as Trees, { shape: 'trees-1' })
const TREES_KEPT = 20
const NEW_TREE: TreeState = { open: [], more: {}, at: '' }
// Bumped when a folder's listing lands, so the tree draws again.
const treeTick = atom({ plugin: 'file-viewer', key: 'treeTick' } as const, 0, { shape: 'treeTick-1' })
// Bumped when a picture is ready, or can't be shown, so what asked for it draws again.
const pictureTick = atom({ plugin: 'file-viewer', key: 'pictureTick' } as const, 0, { shape: 'pictureTick-1' })
// When the worker that prepares the pictures started: one from before a reload sees a later time here.
const pictureWorker = atom({ plugin: 'file-viewer', key: 'pictureWorker' } as const, 0, { shape: 'pictureWorker-1' })

// The status page, kept with the conversation; the repositories it names, as git last told; which of
// its file lists are open; and whether Claude is in a turn.
const status = atom({ plugin: 'file-viewer', key: 'status' } as const, EMPTY_STATUS, { shape: 'status-2' })
const statusRepos = atom({ plugin: 'file-viewer', key: 'statusRepos' } as const, [] as Repo[], { shape: 'statusRepos-1' })
const statusOpen = atom({ plugin: 'file-viewer', key: 'statusOpen' } as const, [] as string[], { shape: 'statusOpen-1' })
const isWorking = atom({ plugin: 'file-viewer', key: 'isWorking' } as const, false, { shape: 'isWorking-1' })
// The minute it is, while a bar's clock runs: a change draws the page again.
const statusMinute = atom({ plugin: 'file-viewer', key: 'statusMinute' } as const, 0, { shape: 'statusMinute-1' })
const STATUS_TOOL = 'mcp__file-viewer__status'
// Whether Claude listed a question itself in the turn under way.
let didListNeeds = false

// Change the status page, and the line under the prompt with it. A change that is none writes nothing.
async function editStatus($: EngineInterface, change: (page: StatusPage) => StatusPage): Promise<StatusPage> {
  const before = await read($, status)
  if (change(before) === before) return before
  const page = await update($, status, change, { lasts: 'transcript' })
  showHint($, page)
  return page
}
let lastHint: string | undefined
// Without the tool (off in the plugin's settings) nothing would ever end the line.
let hasHint = true
const hintOf = (page: StatusPage) => (hasHint ? statusHint(page, Date.now()) : undefined)
const showHint = ($: EngineInterface, page: StatusPage) => {
  lastHint = hintOf(page)
  try { $.ui.status(lastHint) } catch { /* a surface without one */ }
}

// The repositories Claude works in, newest first, the session's own always among them.
// A repository's own settings can name programs for git to run, and the folder may be one that
// nobody vouched for. So: no lock, no monitor, no hooks, nothing fetched, no look inside submodules.
// Where the repository brings a filter along, or may, git isn't asked what changed; the person's own
// filters are blanked, as a repository can set what those run in turn.
const REPOS = 4
const GIT_ENV = { GIT_ALLOW_PROTOCOL: 'none', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
const GIT = ['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']
const gitRoots = new Map<string, string>()
// Set where a look is wanted. The session's tick does it: what a drawing starts, a newer one may cut off.
let isLookDue = false
let lookingSince = 0
async function lookAtRepos($: EngineInterface): Promise<void> {
  // One at a time, so that an older answer can't land last.
  if (Date.now() - lookingSince < 15000) return
  const started = lookingSince = Date.now()
  isLookDue = false
  try {
    const { dirs } = await read($, status)
    const cwd = await $.session.cwd()
    // What git says, or undefined when it fails, is too slow, or says too much to be whole.
    const git = async (dir: string, args: string[], env: Record<string, string> = {}) => {
      const ran = await $.process.run([...GIT, '-C', dir, ...args], { timeoutMs: 3000, env: { ...GIT_ENV, ...env } }).catch(() => undefined)
      return ran && ran.exitCode === 0 && !ran.isStdoutTruncated ? ran.stdout : undefined
    }
    const rootOf = async (dir: string) => {
      const known = gitRoots.get(dir)
      if (known !== undefined) return known
      const root = (await git(dir.replace(/^~(?=\/)/, homeDir ?? '~'), ['rev-parse', '--show-toplevel']))?.replace(/\n$/, '') ?? ''
      if (root) gitRoots.set(dir, root)
      return root
    }
    const look = async (root: string): Promise<Repo | undefined> => {
      if (await git(root, ['rev-parse', '--git-dir']) === undefined) {
        // Gone, or too slow just now: the next look asks for it anew.
        for (const [dir, known] of gitRoots) if (known === root) gitRoots.delete(dir)
        return undefined
      }
      const branch = (await git(root, ['symbolic-ref', '-q', 'HEAD']))?.trim().replace(/^refs\/heads\//, '') || 'no branch'
      const list = await git(root, ['config', '--list', '--show-scope', '--name-only', '-z'])
      const filters = list === undefined ? undefined : ownFilters(list)
      if (filters === undefined) return { root, branch }
      const blanks = filters.flatMap(f => [[`${f}.clean`, ''], [`${f}.process`, ''], [`${f}.required`, 'false']] as const)
      // By the environment, which takes a name as it is; `-c` would cut one that holds a "=".
      const env: Record<string, string> = { GIT_CONFIG_COUNT: String(blanks.length) }
      blanks.forEach(([key, value], k) => { env[`GIT_CONFIG_KEY_${k}`] = key; env[`GIT_CONFIG_VALUE_${k}`] = value })
      const changes = await git(root, ['status', '--porcelain', '--ignore-submodules=dirty', '--no-renames'], env)
      return changes === undefined ? { root, branch } : { root, branch, changed: changes.split('\n').filter(Boolean).length }
    }
    const [own = '', ...roots] = await Promise.all([cwd, ...dirs].map(rootOf))
    const all = [...new Set([...roots, own].filter(Boolean))]
    const shown = all.slice(0, REPOS)
    if (own && !shown.includes(own)) shown[REPOS - 1] = own
    const found = (await Promise.all(shown.map(look))).filter((r): r is Repo => r !== undefined)
    if (JSON.stringify(found) !== JSON.stringify(await read($, statusRepos))) await update($, statusRepos, () => found)
  } finally {
    if (lookingSince === started) lookingSince = 0
  }
}
const openStatus = async ($: EngineInterface): Promise<void> => {
  isLookDue = true
  await openPage($, STATUS)
}

// Where the table on screen stands: set back to its start whenever a page lands.
const TABLE_ROWS = 200
const tableStart = (path: string): TableAt => ({ path, row: 0, col: 1, shown: TABLE_ROWS, mark: null })
const tableAt = atom({ plugin: 'file-viewer', key: 'tableAt' } as const, tableStart(''), { shape: 'tableAt-1' })

// A path cut from the left to `width`, so the file name stays.
export const cutLeft = (text: string, width: number) =>
  text.length <= width ? text : `…${text.slice(text.length - width + 1)}`

// This build's version (bump it with .claude-plugin/plugin.json's; checked at release), and
// the one-line note the first session after an update shows.
export const VERSION = '0.15.0'
export const WHATS_NEW = '/view --status shows what Claude needs from you, and where things are'
const SEEN_VERSION_KEY = 'seenVersion'

// Everything the viewer does, for /view --help: the pane's own list, without its emphasis.
const helpText = () => [
  `Version ${VERSION}. /view <path> shows a file beside the chat.`,
  '',
  '/view <path>[:line|#heading]  open a file (at a line or heading)',
  '/view <folder>                browse a folder as a tree',
  '/view                         reopen the last file',
  '/view --status                what Claude needs from you, and where things are',
  '/view --reply                 Claude\'s latest reply in the pane',
  '/view --memory                the instruction files this session loaded',
  '/view --history               this whole session, what compaction hid included',
  '/view --sessions              this project\'s sessions, with the days left before cleanup deletes each',
  '/view --full                  the pane fills the window (Esc goes back)',
  '/view --follow                new Markdown files Claude writes open here: off or on',
  '/view --questions             the reply behind a question opens here: off or on',
  '/view --bookmark              bookmark this file, or unbookmark it',
  '/view --close                 close the pane',
  '',
  'In the pane:',
  KEYS.replace(/\*\*/g, '').replace(/`/g, ''),
].join('\n')

const KEYS = [
  '- **s** (or `/view --status`) the status page: what Claude needs from you, the lines it keeps in view, and where things are; **answer** puts a question in your prompt, **✓** and **✕** take a line down; **s** again goes back',
  '- folders: `/view <folder>` shows a tree (click or Enter opens); **.** next file, **,** previous, **-** up to the tree, **h** hidden files, **/** filter by name',
  '- pictures: `/view photo.jpg` shows it fitted to the pane; local pictures in a Markdown file show in place, with the alt text or the file\'s name under them; click that to open one (**←** comes back, or **[** after a click in the pane)',
  '- an HTML `<img>` on one line shows too, alone or inside a one-line `<p>`, `<a>`, `<div>` or `<picture>`; spread over several lines it stays text',
  '- CSV and TSV files open as a table: scroll the rows, **<** and **>** move the columns, click a cell to copy all of it; **r** shows the plain file',
  '- **❝** shows Claude\'s latest reply here (‹ › for earlier ones, ⧉ md copies it as Markdown); it also opens by itself when Claude asks you a question',
  '- a click on a paragraph, list item or quote copies it as plain text (code blocks, tables and headings keep their own buttons); turn **Click to copy** off in the plugin\'s settings and the **⧉ text** buttons come back (a section or a reply as plain text)',
  '- Mermaid: ◇ diagram / ‹› code under each diagram; .mmd files draw, r shows the code',
  '- links in a file open here (↗ another file, ↓ a heading); `/view file.md:40` or `/view file.md#heading` opens at that spot',
  '- **f** fills the window with the pane for reading (Esc goes back); `/view --full` does the same',
  '- `/view --history` shows this whole session, from before each compaction too; **↑ earlier** at the top reads further back (a very long history draws its newest part)',
  '- `/view --sessions` lists this project\'s sessions with the days left before Claude Code deletes each; click one to read it',
  '- in the history, hover a heading for **↩ put back**: it puts that part back into your prompt (a long part goes in as an @file)',
  '- in the fullscreen layout, a folded tool row ("Read 8 files") lists its files as **↗** buttons that open here',
  '- `/view --memory` lists the instruction files this session loads (CLAUDE.md, memory, imports) with their sizes',
  '- a new Markdown file Claude writes opens here by itself; `/view --follow` turns that off or on',
  '- **o** outline: every heading with its size in tokens; click one to jump there',
  '- **/** find in this file, **Enter** or **n** next match, **p** the one before',
  '- hover a heading for **⧉ copy** (the section as written) and **@ ask** (puts its file and lines in your prompt); with Click to copy off, **⧉ text** too (plain text, paragraphs joined)',
  '- a green bar marks paragraphs changed since you opened the file; **↓ next** visits them, **✓ seen** clears them',
  '- **c** copy the file path (or click it), **r** switch between raw and formatted, for every file that has both',
  '- **[** back to the file before, **]** forward again (the arrows at the top left)',
  '- **b** bookmark or unbookmark this file (the star at the top right)',
  '- **l** show or hide the bookmark list (the bookmark at the top left), **1-9** open bookmark 1 to 9',
  '- the arrows, **PageUp** / **PageDown** and **Home** / **End** scroll',
  '- **Tab** walks the table cells and the click-to-copy blocks, **Enter** copies the one it is on',
  '- **q** close the pane, **?** show or hide this list',
  '',
  'Keys work while the pane has the keyboard: click in it first. Esc goes back to the prompt.',
].join('\n')

// Names for the list: the file name, or with its folders where two files share a name,
// cut from the left to fit `width` so the end of the name stays readable.
export const bookmarkLabels = (paths: string[], width: number): string[] =>
  paths.map(clean).map((p, _, paths) => {
    const parts = p.split('/').filter(Boolean)
    let depth = 1
    const tailOf = (q: string, d: number) => q.split('/').filter(Boolean).slice(-d).join('/')
    while (depth < parts.length && paths.some(o => o !== p && tailOf(o, depth) === tailOf(p, depth))) depth++
    const name = parts[parts.length - 1] ?? p
    // Two folders up or more: the folder that tells them apart, then the name.
    const label = depth <= 2 ? tailOf(p, depth) || p : `${parts[parts.length - depth]}/…/${name}`
    return label.length <= width ? label : `…${label.slice(label.length - width + 1)}`
  })

// Why the pane sits where it does, and how to dock it beside the chat when it does not.
// Fullscreen and docking facts from the mod API; the switch from Claude Code's docs.
export const placementNote = (isFullscreen: boolean, columns: number) =>
  !isFullscreen
    ? 'inline above the prompt. To dock it beside the chat, run /tui fullscreen (Claude Code relaunches in the fullscreen layout and keeps this conversation), then /view again.'
    : columns < 110
      ? `in a ${columns}-column terminal. It docks beside the chat when the terminal is at least 110 columns wide.`
      : 'beside the chat.'

const isMarkdownPath = (p: string) => /\.(md|markdown|txt)$/i.test(p)

// The text the pane draws: the whole file, or its end when it is too long.
async function readBody($: EngineInterface, path: string) {
  const { size, mtimeMs } = await $.fs.stat(path)
  const read = size > MAX_BYTES
    ? tail(await $.fs.read(path, { as: 'text', offset: size - MAX_BYTES, length: MAX_BYTES }))
    : await $.fs.read(path)
  // A NUL marks a binary file: keep it for that test; everything else is made safe to draw.
  const body = looksBinary(read) ? read : clean(read)
  return { size, mtimeMs, body }
}

// ---- tables (.csv and .tsv files) ----

const isTablePath = (p: string) => /\.(csv|tsv)$/i.test(p)
// The most of a table file that is read, from its start.
const TABLE_BYTES = 2 * 1024 * 1024
type Loaded = { size: number; mtimeMs: number; isWhole: boolean; parsed: Parsed | { kind: 'binary' } }
// The table files used last, oldest first, each as it was at one size and time. Three of at most
// 2 MB hold less than the 8 MB of source text allowed. `loaded`: what is on screen, so the read
// before this one until `work` is done.
type HeldTable = { size: number; mtimeMs: number; work: Promise<Loaded>; loaded?: Loaded }
const tables = new Map<string, HeldTable>()
const TABLES_KEPT = 3

async function readTable($: EngineInterface, path: string, size: number, mtimeMs: number): Promise<Loaded> {
  const text = await $.fs.read(path, { as: 'text', offset: 0, length: TABLE_BYTES })
  const isWhole = size <= TABLE_BYTES
  return { size, mtimeMs, isWhole, parsed: looksBinary(text) ? { kind: 'binary' } : parseTable(text, delimiterOf(path, text), isWhole) }
}

// A table file as it is on disk now, read and parsed only when it changed. Throws when it can't be read.
async function loadTable($: EngineInterface, path: string): Promise<Loaded> {
  let entry: HeldTable | undefined
  try {
    const { size, mtimeMs } = await $.fs.stat(path)
    const held = tables.get(path)
    entry = held && held.size === size && held.mtimeMs === mtimeMs ? held
      : { size, mtimeMs, work: readTable($, path, size, mtimeMs), ...(held?.loaded ? { loaded: held.loaded } : {}) }
    tables.delete(path)
    tables.set(path, entry)
    for (const old of tables.keys()) if (tables.size > TABLES_KEPT) tables.delete(old)
    return (entry.loaded = await entry.work)
  } catch (error) {
    if (!entry || tables.get(path) === entry) tables.delete(path)
    throw error
  }
}

// The columns of a table in `room`, and the last one that may come first: worked out once per width.
type Fit = { room: number; columns: Column[]; last: number }
const fits = new WeakMap<Table, Fit>()
const fitOf = (table: Table, room: number): Fit => {
  const known = fits.get(table)
  if (known?.room === room) return known
  const columns = columnsOf(table, room)
  const fit = { room, columns, last: lastFirst(columns, room) }
  fits.set(table, fit)
  return fit
}

// The cells of a table that hold a text: looked for once per text and contents, not per drawing.
const finds = new WeakMap<Table, { query: string; hits: Hit[] }>()
// How often that was, for the tests.
export const searched = { times: 0 }
const hitsOf = (table: Table, query: string): Hit[] => {
  const known = finds.get(table)
  if (known?.query === query) return known.hits
  searched.times++
  const hits = findCells(table, query)
  finds.set(table, { query, hits })
  return hits
}
// Which hit is the current one: the marked cell, or the hit nearest to it when the file has changed
// since. -1 before the first jump for this text, when no cell is marked for it.
const hitAt = (hits: Hit[], query: string, mark: TableAt['mark']): number => {
  if (!mark || mark.col < 0 || mark.query !== query || hits.length === 0) return -1
  let lo = 0, hi = hits.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const { row, col } = hits[mid]!
    if (row < mark.row || (row === mark.row && col < mark.col)) lo = mid + 1
    else hi = mid
  }
  // The first at or after the mark, against the last before it.
  const after = hits[lo], before = hits[lo - 1]
  if (!after || !before) return after ? lo : lo - 1
  const rows = (after.row - mark.row) - (mark.row - before.row)
  return rows < 0 || (rows === 0 && (after.row !== mark.row || after.col - mark.col <= mark.col - before.col)) ? lo : lo - 1
}

// The first scrolling column that has `col` whole on screen, the nearest to `first` there is.
const firstFor = ({ columns, last }: Fit, room: number, first: number, col: number): number => {
  const isWhole = (from: number) => layout(columns, from, room).some(s => s.col === col && !s.isCut)
  if (col < 1 || isWhole(first)) return first
  let from = Math.min(col, last)
  while (from - 1 > first && isWhole(from - 1)) from--
  return from
}

// The table as the terminal drew it last: the columns it has for cells, and the rows that show.
// `guess` is what was left for them after the lines around them, or less than 1. The engine's own
// number comes with each scroll; how far off the guess was (`rowsOff`) holds for drawings of the
// same width.
type TableBox = { path: string; room: number; rows: number; guess: number; width: number }
let tableBox: TableBox | undefined
let rowsOff = { width: 0, by: 0 }

// Blank or not, 3 rows are drawn past those that show: with nothing left to scroll, the engine
// would keep the arrow keys to itself.
const SPARE_ROWS = 3
// Under them, a blank Box this tall. Home and End ask for as many rows as the Box holds, and the
// engine sums presses that come quickly: with few rows there, five Page Downs would read as End.
const TALL_ROWS = 1000
// About what the rows may use of a drawing's 100,000 characters.
const TABLE_CHARS = 80_000

const within = (n: number, least: number, most: number) => Math.max(least, Math.min(n, most))
// The first row on screen that puts `row` in the middle of `rows`.
const firstAround = (row: number, rows: number) => row - Math.floor((rows - 1) / 2)
// A position that the table still has, with `rows` rows on screen. Without `rows` (not known yet, or
// another surface, which draws all from the first) a row to be centred stays so for the terminal.
const clampTable = ({ isCentred, ...at }: TableAt, table: Table, room: number, rows?: number): TableAt => ({
  ...at,
  ...(isCentred && rows === undefined ? { isCentred } : {}),
  row: within(isCentred && rows !== undefined ? firstAround(at.row, rows) : at.row, 0, Math.max(0, table.rows.length - (rows ?? 1))),
  col: within(at.col, 1, fitOf(table, room).last),
})

// Move the table on screen, from where it stands. `request`: the landing this is for; with another
// page on its way or on screen, nothing happens. `change` gets the position within bounds, and the
// table.
type TableChange = (at: TableAt, table: Table) => Partial<TableAt>
async function editTable($: EngineInterface, path: string, box: { room: number; rows?: number }, change: TableChange, request = landingFor): Promise<TableAt | undefined> {
  const parsed = tables.get(path)?.loaded?.parsed
  if (parsed?.kind !== 'table' || !(await isOnScreen($, path))) return undefined
  const { table } = parsed
  const clamped = (at: TableAt) => clampTable(at, table, box.room, box.rows)
  return update($, tableAt, was => {
    if (landingFor !== request) return was
    const now = clamped(was.path === path ? was : tableStart(path))
    const next: TableAt = { ...now, ...change(now, table) }
    // Which row comes first is for the terminal's drawing to say: it knows how many show.
    return next.isCentred ? clampTable(next, table, box.room) : clamped(next)
  })
}

// Put a row or a column of the table first, or mark a cell. Not drawn yet, any may be first: the
// drawing puts it within bounds. `request`: the landing this is for.
export async function moveTable($: EngineInterface, path: string, to: Partial<Pick<TableAt, 'row' | 'col' | 'mark' | 'isCentred' | 'isAwaited'>>, request = landingFor): Promise<void> {
  if (!(await isOnScreen($, path)) || !(await loadTable($, path).catch(() => undefined))) return
  await editTable($, path, tableBox?.path === path ? tableBox : { room: 1 }, () => to, request)
}

// Mark the row that holds a line of the file, from 1, and put it in the middle of the rows.
async function jumpToLine($: EngineInterface, path: string, table: Table, isWhole: boolean, line: number, request: number): Promise<void> {
  const row = rowAtLine(table, line)
  await moveTable($, path, { row, mark: { row, col: -1 }, isCentred: true, isAwaited: true }, request)
  const isPast = !isWhole && line > (table.rows.at(-1) ?? table.head).to
  if (isPast && landingFor === request && (await isOnScreen($, path))) $.ui.toast(`Line ${line} is past the part of this file that was read`)
}

// The line a heading points at, from 0, in the part of a file its table was made from: the plain text
// of a long file is its end. Each line is cleaned by itself, so that they count as the parser's do.
async function headingLine($: EngineInterface, path: string, table: Table, anchor: string): Promise<number | undefined> {
  const text = await $.fs.read(path, { as: 'text', offset: 0, length: TABLE_BYTES }).catch(() => '')
  const lines = text.replace(/\r\n?/g, '\n').split('\n').slice(0, (table.rows.at(-1) ?? table.head).to)
  return anchorLine(lines.map(clean).join('\n'), anchor)
}

// ---- pictures ----

// An SVG is a picture and a text: the raw switch shows its code. The others have no text at all.
const isSvgPath = (p: string) => /\.svg$/i.test(p)
const hasNoText = (p: string) => isPicturePath(p) && !isSvgPath(p)

// macOS's own converter; how long one run of it may take, and one picture in all.
const SIPS = '/usr/bin/sips'
const SIPS_MS = 15_000
const PICTURE_MS = 30_000
// What sips ends with when a file is no picture; also when it can't write, so it counts only where
// nothing is written. Whatever else goes wrong is tried again, this many times in all.
const NO_PICTURE = 13
const PICTURE_TRIES = 3
// The largest file that is looked at; the largest PNG the terminal gets as it is, in bytes and
// pixels a side; and the longer side of a converted copy, at most.
const PICTURE_BYTES = 50 * 1024 * 1024
const PNG_BYTES = 20 * 1024 * 1024
const PNG_SIDE = 4096
const COPY_SIDE = 1600
// An SVG with a longer side under the first has no size of its own ("1em"): it is drawn at the second.
const SVG_LEAST = 16
const SVG_SIDE = 256
// What is read of a PNG for its size and turn. Where a colour profile longer than this comes before
// the turn, the turn isn't found, and the picture shows as it is.
const PNG_HEAD = 256 * 1024
const PICTURES_KEPT = 100

const UNREADABLE = "the file can't be read as a picture"
const PNG_ONLY = 'only PNG pictures can be shown on this system'
const NEEDS_MACOS = 'this PNG needs converting, which works only on macOS'
const OVER_SSH = "Pictures don't show over ssh"
// The terminal is on another machine then, and can't read this one's files. Read once a session.
let isOverSsh = false
// macOS's own Terminal draws no pictures. Of the others that don't, none says so for sure.
const NO_PICTURES = "Pictures can't show here"
let isPlainTerminal = false
// Why this session's terminal shows no picture at all, if it doesn't: nothing is read or run for one.
const noPictures = () => (isOverSsh ? OVER_SSH : isPlainTerminal ? NO_PICTURES : undefined)
// Without it, an SVG can't be drawn. Looked up once a session.
let hasSips = true

// `file`: the PNG to show, the original or a converted copy. `size`: the original's, put upright.
// `generation`: another number for each picture prepared, so that the terminal reads a path again.
type Shown = { state: 'ready'; file: string; generation: number; size: Size } | { state: 'failed'; reason: string }
export type Picture = Shown | { state: 'pending' }
// A picture file as it was at one size and time.
type Version = { path: string; size: number; mtimeMs: number }
// `page`: the page that asked for it last. `again`: a version that is to be tried again on a later
// look, and how often it was: this one, or a newer one whose file may still be being written.
type HeldPicture = Version & { picture: Shown; page: string; again?: Version & { tries: number } }
// The pictures used last, oldest first, by path.
const pictures = new Map<string, HeldPicture>()
// Those still to be prepared, the newest request last, and the one that is: a drawing only adds to
// them. `isAskedAgain`: asked for while it was looked up whether anyone still wants it.
type PictureJob = Version & { page: string; isAskedAgain?: boolean }
let wantedPictures: PictureJob[] = []
let preparing: PictureJob | undefined
let wakePictures = () => {}
let workerToken = 0
let isRedrawDue = false
// The person, or a key of the pane, has closed it: nothing is prepared until it is drawn again.
let isPaneClosed = false
// What was drawn before its picture was there, with the page. A drawing that was under way when the
// picture landed may have missed the redraw; and a request can be lost with the worker that had it.
const drawnWithout = new Map<string, string>()
// What was drawn as not found, or as a file that can't be looked at, with the page: it may still come.
const unseen = new Map<string, string>()
// From the clock, so that numbers given before a reload don't come again.
let generations = Date.now()

const isSameVersion = (a: Version | undefined, b: Version) => a?.path === b.path && a.size === b.size && a.mtimeMs === b.mtimeMs
const versionOf = ({ path, size, mtimeMs }: Version): Version => ({ path, size, mtimeMs })
const cantShow = (reason: string): Shown => ({ state: 'failed', reason })

// A picture, for a drawing: from memory after one stat. What isn't there is asked for and lands in a
// later drawing; a file that has changed shows its old picture until then. `page`: the path of the
// page being drawn, else the one on screen; once that page is left, its requests are dropped.
export const pictureOf = async ($: EngineInterface, path: string, page?: string): Promise<Picture> => (await lookAtPicture($, path, page)).picture

// The same, with the size and time of the file that the picture was made from; none when it is gone.
// `isAwaited`: the file as it is now has yet to land, whatever is shown until then.
type Look = { picture: Picture; from?: Version; isAwaited?: true }
const lookAtPicture = async ($: EngineInterface, path: string, page?: string, isReplaced?: () => boolean): Promise<Look> =>
  (await lookAtPictures($, [path], page, isReplaced))[0] ?? { picture: { state: 'pending' } }

// Several at once, as a document has them, in the order given. What isn't there is asked for from the
// last to the first, so that the first is prepared first. `isReplaced`: whether a newer drawing has
// taken this one's place: its calls were aborted then, and it notes and asks for nothing.
async function lookAtPictures($: EngineInterface, paths: string[], page?: string, isReplaced = () => false): Promise<Look[]> {
  await read($, pictureTick)
  const asker = page ?? (await read($, viewed)).path
  const files = new Map<string, Version | NoAnswer>()
  await Promise.all([...new Set(paths)].map(async path => {
    const st = await $.fs.stat(path).catch(noAnswer)
    if (typeof st === 'string') files.set(path, st)
    else if (st?.kind === 'file') files.set(path, { path, size: st.size, mtimeMs: st.mtimeMs })
  }))
  if (isReplaced()) return paths.map(() => ({ picture: { state: 'pending' }, isAwaited: true }))
  return [...paths].reverse().map(path => lookUp(path, files.get(path), asker)).reverse()
}

// Why a file's size and time aren't known, where it isn't that there is no file. An abort says
// nothing of the file.
type NoAnswer = 'aborted' | 'refused'
const noAnswer = (error: unknown): NoAnswer | undefined => {
  const text = error instanceof Error ? error.message : String(error)
  return / aborted$/.test(text) ? 'aborted' : / failed: E(?!NOENT$|NOTDIR$)[A-Z]+$/.test(text) ? 'refused' : undefined
}
// `now`: the file as it is, if there is one. After an abort the next look at the files has it drawn again.
function lookUp(path: string, now: Version | NoAnswer | undefined, asker: string): Look {
  if (now === 'aborted') {
    drawnWithout.set(path, asker)
    const { picture } = pictures.get(path) ?? {}
    return { picture: picture?.state === 'ready' ? picture : { state: 'pending' }, isAwaited: true }
  }
  if (!now || now === 'refused') {
    unseen.set(path, asker)
    return { picture: cantShow(now ? UNREADABLE : 'file not found') }
  }
  unseen.delete(path)
  const without = noPictures()
  if (without) return { picture: cantShow(`${without[0]?.toLowerCase()}${without.slice(1)}`), from: now }
  const held = pictures.get(path)
  if (held) {
    held.page = asker
    pictures.delete(path)
    pictures.set(path, held)
    if (isSameVersion(held, now)) {
      drawnWithout.delete(path)
      return { picture: held.picture, from: held }
    }
  }
  drawnWithout.set(path, asker)
  // One to be tried again waits for the next look at the files, whatever is drawn until then.
  if (!isSameVersion(held?.again, now)) askPicture(now, asker)
  return held?.picture.state === 'ready' ? { picture: held.picture, from: held, isAwaited: true } : { picture: { state: 'pending' }, from: now, isAwaited: true }
}

// A document's pictures are these now: what it held before isn't looked at for it any more.
function forgetOthers(page: string, paths: string[]): void {
  const kept = new Set(paths)
  for (const held of pictures.values()) if (held.page === page && !kept.has(held.path)) held.page = ''
  for (const notes of [drawnWithout, unseen]) for (const [path, on] of notes) if (on === page && !kept.has(path)) notes.delete(path)
}

// Have a picture prepared, the newest request first; one that is being prepared isn't started twice.
function askPicture(version: Version, page: string): void {
  wantedPictures = wantedPictures.filter(w => w.path !== version.path)
  if (preparing && isSameVersion(preparing, version)) {
    preparing.page = page
    preparing.isAskedAgain = true
    return
  }
  wantedPictures.push({ ...versionOf(version), page })
  wakePictures()
}

// Draw again what shows pictures. The engine refuses a write made while a drawing is under way:
// tried again shortly, and at each look at the files until it is done.
async function redrawPictures($: EngineInterface): Promise<void> {
  isRedrawDue = true
  for (let tries = 0; tries < 5 && isRedrawDue; tries++) {
    try {
      await update($, pictureTick, n => n + 1)
      isRedrawDue = false
    } catch {
      await $.clock.sleep(80).catch(() => undefined)
    }
  }
}

// Prepares what is wanted, one picture at a time, for as long as the session lasts. It runs on the
// session's own `$`: a drawing's ends with the drawing, and takes its calls along. It looks at the
// queue and starts to wait in one go, so no request falls between. Once a newer one has started (the
// module was loaded again), it ends.
async function runPictures($: EngineInterface): Promise<void> {
  // Later than any before it, also where the clock went back.
  const last = await read($, pictureWorker).catch(() => 0)
  const token = (workerToken = Math.max(Date.now(), last + 1, workerToken + 1))
  wakePictures()
  const isMine = async () => token === workerToken && (await read($, pictureWorker).catch(() => 0)) <= token
  await update($, pictureWorker, was => Math.max(was, token)).catch(() => {})
  for (;;) {
    while (wantedPictures.length === 0 && token === workerToken) await new Promise<void>(done => { wakePictures = done })
    if (!(await isMine())) return
    const job = wantedPictures.pop()
    if (!job) continue
    preparing = job
    // Whatever goes wrong with one is its own: the next is waiting.
    await preparePicture($, job, isMine).catch(() => {})
    if (preparing === job) preparing = undefined
  }
}

async function preparePicture($: EngineInterface, job: PictureJob, isMine: () => Promise<boolean>): Promise<void> {
  let isOver = false
  // Whether to go on: the page that asked is still on screen, or it was asked for again just now.
  const isWanted = async () => {
    if (isOver || !(await isMine())) return false
    job.isAskedAgain = false
    if (((await isOnScreen($, job.page).catch(() => true)) && !isPaneClosed) || job.isAskedAgain) return !isOver
    // From here on, a request for it is a new one.
    if (preparing === job) preparing = undefined
    return false
  }
  if (!(await isWanted())) return
  // Undefined when there was no answer about the file: an abort, or too long.
  const made = await inTime($, makePicture($, job, isWanted), PICTURE_MS).catch(() => undefined)
  isOver = true
  if (made === LEFT) return

  const version = versionOf(job)
  const held = pictures.get(job.path)
  const tries = isSameVersion(held?.again, job) ? (held?.again?.tries ?? 0) + 1 : 1
  // A file that was a picture may be in the middle of being written: the old one stays for another look.
  const isOldShown = held?.picture.state === 'ready' && !isSameVersion(held, job)
  const isSettled = made?.state === 'ready' || tries >= (made ? (isOldShown ? 2 : 1) : PICTURE_TRIES)
  if (held && isOldShown && !isSettled && tries < 2) {
    held.again = { ...version, tries }
    return
  }
  pictures.delete(job.path)
  pictures.set(job.path, { ...version, picture: made ?? cantShow(UNREADABLE), page: job.page, ...(isSettled ? {} : { again: { ...version, tries } }) })
  for (const old of pictures.keys()) if (pictures.size > PICTURES_KEPT) pictures.delete(old)
  await redrawPictures($)
  void keepPlace($, 5)
  dropUnnamedCopies($)
}

// A look at the pictures of the page on screen, every second and a half: prepare again what changed,
// what is to be tried again, and what has lost its copy, for which the terminal draws a blank box.
// A file that went, or came, is drawn again.
let isLooking = false
async function refreshPictures($: EngineInterface, page: string): Promise<void> {
  if (isPaneClosed) return
  for (const [path, on] of drawnWithout) {
    const held = pictures.get(path)
    if (on === page && (held?.again || preparing?.path === path || wantedPictures.some(w => w.path === path))) continue
    // Once is enough: a drawing that still shows it notes it again.
    drawnWithout.delete(path)
    if (on === page) isRedrawDue = true
  }
  if (isRedrawDue) void redrawPictures($)
  if (isLooking) return
  isLooking = true
  try {
    for (const [path, on] of unseen) if (on !== page) unseen.delete(path)
    const paths = new Set([...[...pictures.values()].filter(h => h.page === page).map(h => h.path), ...unseen.keys()])
    let isStale = false
    await Promise.all([...paths].map(async path => {
      const st = await inTime($, $.fs.stat(path).catch(() => null))
      if (st === undefined) return
      if (st?.kind !== 'file') {
        if (!unseen.has(path)) isStale = true
        unseen.set(path, page)
        return
      }
      if (unseen.delete(path)) isStale = true
      const held = pictures.get(path)
      if (!held) return
      const now = { path, size: st.size, mtimeMs: st.mtimeMs }
      if (!isSameVersion(held, now) || isSameVersion(held.again, now)) askPicture(now, page)
      else if (held.picture.state === 'ready' && held.picture.file !== path
        && (await inTime($, $.fs.exists(held.picture.file).catch(() => true))) === false && pictures.get(path) === held) {
        pictures.delete(path)
        isStale = true
      }
    }))
    if (isStale) await redrawPictures($)
  } finally {
    isLooking = false
  }
}

// Copies made here that couldn't get a name to be found by: no use once no picture is held with them.
const unnamedCopies = new Set<string>()
function dropUnnamedCopies($: EngineInterface): void {
  const used = new Set([...pictures.values()].map(h => h.picture.state === 'ready' ? h.picture.file : undefined))
  for (const file of unnamedCopies) {
    if (used.has(file)) continue
    unnamedCopies.delete(file)
    void $.fs.remove(file).catch(() => {})
  }
}

// Whether a PNG has its last chunk: the terminal draws nothing of one that was cut short.
const IEND = [0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]
const readBytes = async ($: EngineInterface, path: string, offset: number, length: number): Promise<Uint8Array> => {
  const got = await inTime($, $.fs.read(path, { as: 'bytes', offset, length }))
  if (!got) throw new Error('the read took too long')
  return fromBase64(got.base64)
}
const readPng = async ($: EngineInterface, path: string) => pngInfo(await readBytes($, path, 0, PNG_HEAD))
const isWholePng = async ($: EngineInterface, path: string, size: number): Promise<boolean> => {
  const end = await readBytes($, path, Math.max(0, size - IEND.length), IEND.length)
  return IEND.every((v, k) => end[k] === v)
}

// The folder for the copies, or undefined where the session has no place for one.
async function copiesFolder($: EngineInterface): Promise<string | undefined> {
  const base = (await $.session.info().catch(() => undefined))?.scratchpadDir ?? (await $.env.get('TMPDIR'))
  return base?.startsWith('/') ? `${base.replace(/\/+$/, '')}/file-viewer-pictures` : undefined
}

// The finished copy of a version, by the start of its name; the rest is the picture's upright size.
async function findCopy($: EngineInterface, folder: string, start: string): Promise<{ file: string; size: Size } | undefined> {
  for (const { name, kind, size } of (await inTime($, $.fs.list(folder).catch(() => []))) ?? []) {
    const m = kind === 'file' && name.startsWith(start) ? /^(\d+)x(\d+)\.png$/.exec(name.slice(start.length)) : null
    const file = `${folder}/${name}`
    if (m && (await isWholePng($, file, size).catch(() => false))) return { file, size: { width: Number(m[1]), height: Number(m[2]) } }
  }
  return undefined
}

// A picture as a PNG that the terminal can read: the file itself, or a copy that is converted, made
// smaller and turned upright. LEFT once nobody wants it. Throws when there was no answer about the
// file, as when a run was aborted or took too long.
const LEFT = Symbol('left')
async function makePicture($: EngineInterface, job: PictureJob, isWanted: () => Promise<boolean>): Promise<Shown | typeof LEFT> {
  const { path, size, mtimeMs } = job
  const until = Date.now() + PICTURE_MS
  if (size === 0) return cantShow(UNREADABLE)
  if (size > PICTURE_BYTES) return cantShow('it is larger than 50 MB')
  const isPng = formatName(path) === 'PNG'
  const own = isPng ? await readPng($, path) : null
  const isWhole = own !== null && (await isWholePng($, path, size))
  const ready = (file: string, of: Size): Shown => ({ state: 'ready', file, generation: ++generations, size: { width: of.width, height: of.height } })
  if (own && isWhole && size <= PNG_BYTES && Math.max(own.width, own.height) <= PNG_SIDE && !own.turn.degrees && !own.turn.mirror) return ready(path, own)

  // Why not, where there is no sips: a .png that is no whole PNG shows nowhere.
  const without = async () => cantShow(!isPng ? PNG_ONLY : !isWhole ? UNREADABLE : (await $.fs.exists(SIPS)) ? PNG_ONLY : NEEDS_MACOS)
  const folder = await copiesFolder($)
  if (!folder) return without()
  // A finished copy has a name of its own for each version of a file, and is there only once it is
  // whole. Until then each step writes a name that nothing else uses.
  const start = `${fingerprint(path)}-${size}-${mtimeMs}-`
  const found = await findCopy($, folder, start)
  if (found) return ready(found.file, found.size)
  const draft = `${folder}/draft-${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  const drafts: string[] = []
  let file = path
  let kept: string | undefined

  const run = async (...argv: string[]) => {
    if (!(await isWanted())) throw LEFT
    return $.process.run(argv, { timeoutMs: Math.max(1, Math.min(SIPS_MS, until - Date.now())) })
  }
  // Each step is the next one's source. sips can also end with 0 and have written nothing.
  const step = async (...args: string[]): Promise<void> => {
    const out = `${draft}-${drafts.length + 1}.png`
    drafts.push(out)
    const { exitCode } = await run(SIPS, ...args, file, '--out', out)
    if (exitCode !== 0 || !(await $.fs.exists(out))) throw new Error(`sips made no copy (${exitCode})`)
    file = out
  }
  try {
    const asked = own ? undefined : await run(SIPS, '-g', 'pixelWidth', '-g', 'pixelHeight', path)
    if (asked && asked.exitCode !== 0 && asked.exitCode !== NO_PICTURE) throw new Error(`sips exited with ${asked.exitCode}`)
    const was = own ?? sipsSize(asked?.stdout ?? '')
    if (!was) return cantShow(UNREADABLE)
    // Without its folder, sips would write a file by the folder's name.
    if (!(await $.fs.exists(folder)) && (await run('/bin/mkdir', '-p', '-m', '700', folder)).exitCode !== 0) throw new Error('no folder for the copies')
    const longer = Math.max(was.width, was.height)
    const isTiny = isSvgPath(path) && longer < SVG_LEAST
    // -Z makes a small picture larger, too; and it fails where the shorter side would come to nothing.
    const side = isTiny ? SVG_SIDE : longer > COPY_SIDE && Math.min(was.width, was.height) * COPY_SIDE >= longer ? COPY_SIDE : 0
    await step('-s', 'format', 'png', ...(side ? ['-Z', String(side)] : []))
    // sips leaves the turn to whoever draws the copy, as a tag. It stays in the turned copy as well, so
    // it is read once, here. Two runs: in one, sips doesn't mirror and turn in the order given.
    const copy = await readPng($, file)
    if (!copy) throw new Error('the copy is no PNG')
    if (copy.turn.mirror) await step('-f', 'horizontal')
    if (copy.turn.degrees) await step('-r', String(copy.turn.degrees))
    const upright = turned(isTiny ? copy : was, copy.turn)
    // Changed while it was converted: this copy isn't that version's, so it doesn't get its name.
    const st = await inTime($, $.fs.stat(path).catch(() => undefined))
    if (st?.size === size && st.mtimeMs === mtimeMs) {
      const finished = `${folder}/${start}${upright.width}x${upright.height}.png`
      if (await $.fs.rename(file, finished).then(() => true, () => false)) { drafts.pop(); file = finished }
    }
    kept = file
    if (file.startsWith(draft)) unnamedCopies.add(file)
    return ready(file, upright)
  } catch (error) {
    if (error === LEFT) return LEFT
    if (await $.fs.exists(SIPS)) throw error
    return without()
  } finally {
    // Only what was written here, and not the copy that is used.
    for (const old of drafts) if (old !== kept) void $.fs.remove(old).catch(() => {})
  }
}

const fingerprints = (body: string) => segments(body).map(s => fingerprint(s.raw))

// Note what a Markdown file holds now, as what the person has seen. `always` for "seen";
// otherwise only the first time this session, so changes since then stay marked.
async function markSeen($: EngineInterface, path: string, always: boolean): Promise<void> {
  if (!isMarkdownPath(path) || BINARY_EXT.test(path)) return
  if (!always && (await read($, seen))[path]) return
  try {
    const { body } = await readBody($, path)
    const prints = fingerprints(body)
    await update($, seen, s => Object.fromEntries([...Object.entries(s).filter(([p]) => p !== path), [path, prints]].slice(-SEEN_FILES)))
  } catch {
    // unreadable now: nothing to compare against later
  }
}

// Each thing asked to be shown takes the next number, and only the newest lands: an older one
// whose disk was slower must not replace it. `landing` ends when the one now landing has landed,
// so that two never mix their updates.
let requests = 0
let landing: Promise<unknown> | undefined
let landingFor = 0
// How long a folder may take to list, and one thing may hold back the next.
const LIST_MS = 5000

// What `work` gives, or undefined once it has taken `ms`.
const inTime = <T,>($: EngineInterface, work: Promise<T>, ms = LIST_MS): Promise<T | undefined> =>
  Promise.race([work, $.clock.sleep(ms).then(() => undefined, () => work)])

// How the pane is opened beside its title: asking for the keyboard, or filling the window
// (an open that does not say so takes a full pane back to the side).
type Seat = { focus?: true; placement?: 'full' }
const openPane = ($: EngineInterface, path: string, seat: Seat = {}) => $.ui.open({ id: PANE, title: titleOf(path), ...seat })

// Point the pane at a file or folder: undefined once shown (or once something newer was asked
// for), else why not. `request`: its number, where the caller took one. `isListed`: a folder was
// just listed for it, so a listing that failed is not tried again.
async function show($: EngineInterface, path: string, request = ++requests, isListed = false): Promise<string | undefined> {
  let mtimeMs = 0
  let isDir = false
  if (!isPage(path)) try {
    const st = await $.fs.stat(path)
    if (st.kind !== 'file' && st.kind !== 'dir') return request === requests ? `Not a file: ${showPath(path)}` : undefined
    mtimeMs = st.mtimeMs
    isDir = st.kind === 'dir'
  } catch {
    return request === requests ? `File not found: ${showPath(path)}` : undefined
  }
  if (isDir && !isListed) forgetFailed(path)
  await land($, request, path, mtimeMs, isDir, async (before, isMine) => {
    // The document is left, or opened, in another way than through its picture's caption.
    if (cameFrom && (cameFrom.path === before || cameFrom.path === path)) cameFrom = undefined
    await addToTrail($, before, path, isMine)
    await forgetLine($, isMine)
  })
  return undefined
}

// What a landing writes. A write can stall until the landing has lost its turn and go through
// then, so each looks at `isMine` as it is made, not before.
type IsMine = () => boolean
async function addToTrail($: EngineInterface, before: string, path: string, isMine: IsMine): Promise<void> {
  if (before && before !== path) await update($, trail, t => (isMine() ? { back: [...t.back, before].slice(-TRAIL_LENGTH), forward: [] } : t))
}
const forgetLine = ($: EngineInterface, isMine: IsMine) => update($, goto, (g): Goto => (isMine() ? { path: '', line: -1 } : g))

// Put a file or folder on screen, unless something newer was asked for: what `show` and `step`
// share once they know what it is. `moveTrail` gets the path on screen until now, and whether
// the turn is still its own. Whether it landed.
async function land($: EngineInterface, request: number, path: string, mtimeMs: number, isDir: boolean, moveTrail: (before: string, isMine: IsMine) => Promise<void>): Promise<boolean> {
  const earlier = landing
  // One whose state calls don't answer holds the next back for LIST_MS, then has lost its turn.
  const isMine: IsMine = () => landingFor === request
  const turn = (async () => {
    if (earlier) await inTime($, earlier)
    if (request !== requests) return false
    landingFor = request
    const before = await read($, viewed)
    if (!isMine()) return false
    opened++
    await moveTrail(before.path, isMine)
    // Find looks through a file's text, or filters one tree's names: only from file to file
    // does it stay.
    if (isMine() && (before.kind === 'dir' || isDir)) await update($, finder, (f): Finder => (isMine() ? { isOpen: false, query: '', at: 0 } : f))
    if (isMine() && isDir) await editTree($, path, t => t, true, isMine)
    await update($, viewed, (v): Viewed => (isMine() ? { path, mtimeMs, ...(isDir ? { kind: 'dir' as const } : {}) } : v))
    if (!isMine()) return false
    // After the page itself, so that a table on its way out doesn't jump to its first row.
    await update($, tableAt, t => (isMine() ? tableStart(path) : t))
    await scopeRaw($, path, isDir, isMine)
    // The engine keeps its scroll position from the page before, and a table moves its own rows.
    if (!isDir && isTablePath(path) && !(await read($, overlays)).raw) treeToTop($, request)
    return true
  })()
  const ended = turn.then(() => {}, () => {}).then(() => { if (landing === ended) landing = undefined })
  landing = ended
  const isLanded = await turn
  if (isLanded && !isDir) await markSeen($, path, false)
  return isLanded
}

// Whether a path is what the pane shows: an opening may have been overtaken by a newer one.
const isOnScreen = async ($: EngineInterface, path: string) => (await read($, viewed)).path === path

// Code forced for another diagram file is not this one's. With find open, a diagram file
// opens at its code, as if find had been opened there.
async function scopeRaw($: EngineInterface, path: string, isDir: boolean, isMine: IsMine): Promise<void> {
  const rawFor = !isDir && isMermaidPath(path) && !isPage(path) && (await read($, finder)).isOpen ? path : ''
  await update($, overlays, o => (!isMine() || o.rawFor === rawFor ? o : { ...o, rawFor }))
}

// The keys that move on from what is on screen ([ ] . , -) take turns, so each starts from
// where the one before it led. Such a press takes its request number with `claim`, only once it
// knows where it goes: one that leads nowhere stops no opening on its way. Once anything else
// was asked for after the press, `isNewest` is false and `claim` gives undefined.
// `number`: the newest request when the first of these was pressed, then the last one claimed.
type Moves = { number: number; turn?: object; done?: Promise<void> }
let moves: Moves = { number: -1 }
type MoveTurn = { isNewest: () => boolean; claim: () => number | undefined }
async function move($: EngineInterface, work: (turn: MoveTurn) => Promise<void>): Promise<void> {
  const run: Moves = moves.number === requests ? moves : { number: requests }
  moves = run
  const earlier = run.done
  const working = (async () => {
    if (earlier) await inTime($, earlier)
    const mine = run.turn = {}
    const isNewest = () => run.turn === mine && run.number === requests
    await work({ isNewest, claim: () => (isNewest() ? (run.number = ++requests) : undefined) })
  })()
  const done: Promise<void> = working.then(() => {}, () => {}).then(() => { if (run.done === done) run.done = undefined })
  run.done = done
  await working
}

// One step back or forward. A file that has gone since is dropped and the next one tried.
// `fromTop` false (❝): no scroll is asked for, as in 0.11.0.
export const step = ($: EngineInterface, way: 'back' | 'forward', seat: Seat = {}, fromTop = true): Promise<void> => move($, async ({ claim }) => {
  const other = way === 'back' ? 'forward' : 'back'
  const now = await read($, trail)
  const left = [...now[way]]
  const gone = new Set<string>()
  const { path: current } = await read($, viewed)
  while (left.length > 0) {
    const target = left.pop()!
    if (target === current) continue
    let mtimeMs = 0
    let isDir = false
    if (!isPage(target)) try {
      const st = await $.fs.stat(target)
      if (st.kind !== 'file' && st.kind !== 'dir') continue
      mtimeMs = st.mtimeMs
      isDir = st.kind === 'dir'
    } catch {
      gone.add(target)
      continue
    }
    const request = claim()
    if (request === undefined) return
    const caption = way === 'back' && cameFrom?.path === target ? cameFrom : undefined
    const kept = current ? [...now[other], current] : now[other]
    if (isDir) forgetFailed(target)
    const isLanded = await land($, request, target, mtimeMs, isDir, async (before, isMine) => {
      // An opening that was on its way landed meanwhile: the trail is not the one read above.
      if (before !== current) await addToTrail($, before, target, isMine)
      else await update($, trail, t => (isMine() ? { ...t, [way]: left, [other]: kept } : t))
    })
    if (!isLanded || landingFor !== request) return
    await openPane($, target, seat)
    if (!fromTop || isPage(target)) return
    if (caption) { backToCaption($, caption, request).catch(() => {}); return }
    if (!isDir) return toTop($, request)
    const row = rowAt(target, (await read($, trees)).roots[target])
    if (row) scrollTo($, { key: `t:${row}` }, 'center', request).catch(() => {})
    else treeToTop($, request)
    return
  }
  // Nowhere to go: what is gone leaves the trail.
  if (gone.size > 0) await update($, trail, t => ({ ...t, [way]: t[way].filter(p => !gone.has(p)) }))
})

// The next file of the folder the file on screen is in, or the one before. The trail stays as it
// is, so ← still leads to where the stepping started.
export const stepInFolder = ($: EngineInterface, way: 1 | -1, seat: Seat = {}): Promise<void> => move($, async ({ isNewest, claim }) => {
  const { path, kind } = await read($, viewed)
  if (!path || kind === 'dir' || isPage(path)) return
  const say = (text: string) => { if (isNewest()) $.ui.toast(text) }
  const dir = parentOf(path)
  const { status, entries } = await listFolder($, dir)
  if (status !== 'ok') return say(status === 'slow' ? SLOW : REFUSED)
  const { showHidden } = await read($, trees)
  let name: string | undefined = nameOnDisk(entries, nameOf(path))
  while ((name = stepFile(entries, name, way, { showHidden, skip: n => BINARY_EXT.test(n) && !isPicturePath(n) })) !== undefined) {
    const target = joinPath(dir, name)
    const st = await inTime($, $.fs.stat(target).catch(() => null))
    if (st === undefined) return say(`couldn't open ${titleOf(target)} (took too long)`)
    // Gone since it was listed: the one after it.
    if (st?.kind !== 'file') continue
    const request = claim()
    if (request === undefined) return
    const isLanded = await land($, request, target, st.mtimeMs, false, async (before, isMine) => {
      // An opening that was on its way landed meanwhile: ← leads back to it.
      if (before !== path) await addToTrail($, before, target, isMine)
      await forgetLine($, isMine)
      const { last } = await read($, trees)
      if (last && isUnder(target, last)) await editTree($, last, t => ({ ...t, at: target }), false, isMine)
    })
    if (!isLanded || landingFor !== request) return
    await openPane($, target, seat)
    toTop($, request)
    return
  }
  say(way === 1 ? 'Last file in this folder' : 'First file in this folder')
})

// Up from a file to its tree: the one shown last when the file is in it, else its folder's.
// Up from a tree to the folder above, with the tree open inside it as it was.
export async function goUp($: EngineInterface, seat: Seat = {}): Promise<void> {
  let from: { path: string; request: number } | undefined
  await move($, async ({ isNewest, claim }) => {
    const { path, kind } = await read($, viewed)
    if (!path || isPage(path)) return
    const say = (text: string) => { if (isNewest()) $.ui.toast(text) }
    if (path === '/') return say('Already at the top')
    const { last } = await read($, trees)
    const root = kind !== 'dir' && last && isUnder(path, last) ? last : parentOf(path)
    const isThere = await inTime($, $.fs.stat(root).then(st => st.kind === 'dir', () => false))
    if (!isThere) return say(isThere === undefined ? SLOW : `Folder not found: ${showPath(root)}`)
    const request = claim()
    if (request === undefined) return
    if (kind === 'dir') {
      const { open, more } = (await read($, trees)).roots[path] ?? NEW_TREE
      await editTree($, root, t => ({ ...t, open: [...new Set([...t.open, path, ...open])], more: { ...t.more, ...more } }), false, () => request === requests)
    }
    const failed = await showFolder($, root, path, request)
    if (failed) $.ui.toast(failed)
    // Not shown, or something else was opened while its folders were listed.
    if (landingFor !== request) return
    await openPane($, root, seat)
    // The row as the tree has it: the folder may spell the name otherwise.
    from = { path: (await read($, trees)).roots[root]?.at ?? path, request }
  })
  // After its turn, so that a scroll that has to wait holds up no press.
  if (from) await scrollTo($, { key: `t:${from.path}` }, 'center', from.request)
}

// What the folders hold, as last listed, oldest first. A drawing only reads it: listing
// happens outside one, and each listing that lands asks for another drawing.
type Held = Listing & { call: number }
const listings = new Map<string, Held>()
const LISTINGS_KEPT = 500
// Links looked up, and folders looked at or listed, at a time.
const AT_ONCE = 32
// The listings under way, so two askers share one; `listCalls` tells an older answer from a newer.
const listingNow = new Map<string, Promise<Listing>>()
let listCalls = 0
// When a drawing asked the clock for a folder's listing. As with a diagram's tick, one older
// than TICK_STALE_MS that has not started is taken as lost: the next drawing asks again, or
// the timer lists it, since nothing may draw an idle pane.
const askedAt = new Map<string, number>()

// `fn` over the items, `width` of them at a time.
async function inTurns<T>(items: T[], width: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!)
  }))
}

// A path's last name as it is on disk (`baseName` is for drawing).
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

// A listing that failed is let go, so opening the folder again tries again.
const forgetFailed = (dir: string) => { if (listings.get(dir)?.status !== 'ok') listings.delete(dir) }

// The root and the folders expanded in its tree: those every folder above is expanded too.
const expandedIn = (root: string, state: TreeState | undefined): string[] => {
  const open = new Set(state?.open)
  const isDrawn = (dir: string): boolean => dir === root || (isUnder(dir, root) && open.has(dir) && isDrawn(parentOf(dir)))
  return [root, ...[...open].filter(dir => dir !== root && isDrawn(dir))]
}

// The highlighted entry of a tree, where its row is drawn: not in a folder closed since.
const rowAt = (root: string, state: TreeState | undefined): string | undefined =>
  state && isUnder(state.at, root) && expandedIn(root, state).includes(parentOf(state.at)) ? state.at : undefined

// Change one tree's state. It becomes the newest; the oldest past TREES_KEPT go.
async function editTree($: EngineInterface, root: string, change: (state: TreeState) => TreeState, isShown = false, isMine: IsMine = () => true): Promise<void> {
  await update($, trees, t => {
    if (!isMine()) return t
    const { [root]: was = NEW_TREE, ...others } = t.roots
    const roots = Object.fromEntries([...Object.entries(others), [root, change(was)] as const].slice(-TREES_KEPT))
    return { ...t, ...(isShown ? { last: root } : {}), roots }
  })
}

// List a folder, whatever the cache holds: at most LIST_MS, links looked up within it. Never
// throws: a folder that can't be listed says why in its status.
export async function listFolder($: EngineInterface, dir: string): Promise<Listing> {
  const running = listingNow.get(dir)
  if (running) return running
  const work = listOnce($, dir).finally(() => { listingNow.delete(dir) })
  listingNow.set(dir, work)
  return work
}

async function listOnce($: EngineInterface, dir: string): Promise<Listing> {
  const call = ++listCalls
  let mtimeMs = 0
  let found: Entry[] | undefined
  const listed = (async (): Promise<Listing> => {
    try {
      // Its time first: a change while it is being listed then shows as a newer time.
      mtimeMs = (await $.fs.stat(dir)).mtimeMs
      const entries = (await $.fs.list(dir)).map(({ name, kind, size, isLink }): Entry => ({ name, kind, size, isLink }))
      found = entries
      await inTurns(entries.filter(e => e.isLink), AT_ONCE, async e => {
        const st = await $.fs.stat(joinPath(dir, e.name), { resolve: true }).catch(() => undefined)
        // A link that leads nowhere answers `other`, as one to a device does, but has no real path.
        e.kind = !st || (st.kind === 'other' && st.realPath === undefined) ? 'broken' : st.kind
        e.size = st?.kind === 'file' ? st.size : 0
      })
      return { status: 'ok', entries, mtimeMs }
    } catch {
      return { status: 'refused', entries: [], mtimeMs }
    }
  })()
  const answer = await inTime($, listed)
  if (answer) return keepListing($, dir, call, answer)
  // Too long. An answer that comes later still lands; until then, what there is: the entries
  // without what some link leads to, or the rows from before, or that it took too long.
  void listed.then(late => keepListing($, dir, call, late))
  const before = listings.get(dir)
  return keepListing($, dir, call, found ? { status: 'ok', entries: found.map(e => ({ ...e })), mtimeMs }
    : before?.status === 'ok' ? { ...before, mtimeMs: mtimeMs || before.mtimeMs }
    : { status: 'slow', entries: [], mtimeMs })
}

// Put a listing in the cache and draw again, unless a newer one is there already.
async function keepListing($: EngineInterface, dir: string, call: number, listing: Listing): Promise<Listing> {
  const held = listings.get(dir)
  if (held && held.call > call && held.status !== 'slow') return held
  // Sorted here, once: a drawing then costs about the rows it draws, not the folder's size.
  prepare(listing.entries)
  listings.delete(dir)
  listings.set(dir, { ...listing, call })
  try {
    if (listings.size > LISTINGS_KEPT) {
      const { path } = await read($, viewed)
      const onScreen = new Set(expandedIn(path, (await read($, trees)).roots[path]))
      for (const old of [...listings.keys()]) {
        if (listings.size <= LISTINGS_KEPT) break
        if (old !== dir && !onScreen.has(old)) listings.delete(old)
      }
    }
    await update($, treeTick, n => n + 1)
  } catch { /* the session is going: nothing to draw */ }
  return listing
}

// Whether nobody is getting this folder's listing: none under way, none asked for lately.
const isUnasked = (dir: string) => !listingNow.has(dir) && Date.now() - (askedAt.get(dir) ?? 0) > TICK_STALE_MS

// From a drawing: have these folders listed right after it, each asked for once until it lands.
function askListings($: EngineInterface, dirs: string[]): void {
  const wanted = dirs.filter(isUnasked)
  if (wanted.length === 0) return
  for (const dir of wanted) askedAt.set(dir, Date.now())
  $.clock.after(0, () => {
    void inTurns(wanted, AT_ONCE, async dir => {
      askedAt.delete(dir)
      if (!listings.has(dir)) await listFolder($, dir)
    })
  })
}

// List again the folders on screen whose modified time changed, and any whose first listing was
// asked for and lost. One whose last look has not come back is not looked at again.
const lookingAt = new Set<string>()
async function refreshTree($: EngineInterface, root: string): Promise<void> {
  const dirs = expandedIn(root, (await read($, trees)).roots[root])
    .filter(dir => (listings.has(dir) ? !lookingAt.has(dir) : isUnasked(dir)))
  for (const dir of dirs) if (listings.has(dir)) lookingAt.add(dir)
  await inTurns(dirs, AT_ONCE, async dir => {
    if (!listings.has(dir)) {
      lookingAt.delete(dir)
      askedAt.delete(dir)
      await listFolder($, dir)
      return
    }
    const mtimeMs = await $.fs.stat(dir).then(st => st.mtimeMs, () => undefined)
    lookingAt.delete(dir)
    const held = listings.get(dir)
    // Gone: listed once more, to say so.
    if (held && (mtimeMs === undefined ? held.status === 'ok' : mtimeMs !== held.mtimeMs)) await listFolder($, dir)
  })
}

// Show a folder's tree, with `at` (a path under it) highlighted and the folders above `at`
// expanded. Those folders are listed first, so its row is there to scroll to. Undefined when
// shown, or when the person opened something else meanwhile; else why not. `request`: its number,
// where the caller took one.
export async function showFolder($: EngineInterface, root: string, at?: string, request = ++requests): Promise<string | undefined> {
  const above: string[] = []
  if (at !== undefined && isUnder(at, root)) for (let p = parentOf(at); p !== root; p = parentOf(p)) above.unshift(p)
  if (at !== undefined) await editTree($, root, t => ({ ...t, at, open: [...new Set([...t.open, ...above])] }), false, () => request === requests)
  const steps = [root, ...above, ...(at !== undefined && isUnder(at, root) ? [at] : [])]
  const needed = [root, ...above].filter((dir, k) => {
    const held = listings.get(dir)
    const next = steps[k + 1]
    // A cached listing without the next step down is from before that was made.
    return held?.status !== 'ok' || (next !== undefined && !held.entries.some(e => e.name === nameOf(next)))
  })
  await Promise.all(needed.map(dir => listFolder($, dir)))
  if (at !== undefined && isUnder(at, root)) {
    const row = joinPath(parentOf(at), nameOnDisk(listings.get(parentOf(at))?.entries ?? [], nameOf(at)))
    if (row !== at) await editTree($, root, t => ({ ...t, at: row }), false, () => request === requests)
  }
  return request === requests ? show($, root, request, true) : undefined
}

// The store is one file that every session shares, so it is the truth; `$.state` is only
// this session's copy for drawing. Reading refreshes that copy when another session wrote.
async function loadBookmarks($: EngineInterface): Promise<string[]> {
  const shown = await read($, bookmarks)
  let saved: unknown
  try {
    saved = await $.store.get(STORE_KEY)
  } catch {
    return shown   // an unreadable store must not stop the viewer
  }
  const paths = Array.isArray(saved) ? saved.filter((p): p is string => typeof p === 'string') : []
  if (JSON.stringify(shown) !== JSON.stringify(paths)) await update($, bookmarks, () => paths)
  return paths
}

// Add the file to the bookmarks, or take it out; says which.
async function toggleBookmark($: EngineInterface, path: string): Promise<string> {
  // What the person saw decides add or remove; the list it applies to is the newest one.
  const isMarked = (await read($, bookmarks)).includes(path)
  const others = (await loadBookmarks($)).filter(p => p !== path)
  const next = isMarked ? others : [...others, path]
  await update($, bookmarks, () => next)
  await $.store.set(STORE_KEY, next)
  return isMarked ? `Removed the bookmark for ${showPath(path)}` : `Bookmarked ${showPath(path)}`
}

// Remember a file a tool call worked on. A file once changed keeps its mark.
async function note($: EngineInterface, path: string, isWrite: boolean): Promise<void> {
  await update($, recent, list => {
    const before = list.find(f => f.path === path)
    return [{ path, isWrite: isWrite || (before?.isWrite ?? false) }, ...list.filter(f => f.path !== path)].slice(0, RECENT_LENGTH)
  })
}

// A copy is the person's press elsewhere in the pane: a click on text is one, and moves no focus, so it
// closes the bookmark list here. (A hook on every press would make presses wait on one another.)
async function copyText($: EngineInterface, text: string, surface: RenderSurface, said: string): Promise<void> {
  await closeList($)
  const done = await $.ui.copy({ text, surface })
  $.ui.toast(done.isCopied ? said : `Could not copy (${done.reason})`)
}

// A part of the history goes into the prompt: as text when short, else as a file in the
// session's scratchpad (or the temp folder) that the prompt points at. Never sent.
export const PUT_BACK_INLINE = 4000
// Takes off only the "> " the history put on a prompt's lines: the run of quoted lines after
// a "## You ·" heading. A reply's own blockquotes and code lines stay as written.
export const unquotePrompts = (source: string): string => {
  let state: 'none' | 'waiting' | 'inside' = 'none'
  return source.split('\n').map(line => {
    if (/^## You · /.test(line)) { state = 'waiting'; return line }
    if (state === 'none') return line
    if (line.startsWith('>')) { state = 'inside'; return line.replace(/^> ?/, '') }
    if (state === 'inside') { state = 'none'; return line }
    if (line.trim() !== '' && line !== "*kept in Claude's memory*") state = 'none'
    return line
  }).join('\n')
}
// The files put back this session, so no two share a name.
const putBackPaths = new Set<string>()
async function putBack($: EngineInterface, source: string): Promise<void> {
  const text = unquotePrompts(source)
  const toast = (said: string) => { try { $.ui.toast(clean(said)) } catch { /* nothing to tell */ } }
  const fill = (what: string) => $.prompt.fill({ text: what, mode: 'insert' }).catch(() => ({ isFilled: false }))
  if (Array.from(text).length <= PUT_BACK_INLINE) {
    const filled = await fill(`From earlier in this session:\n\n${text}\n\n`)
    toast(filled.isFilled ? 'Added to your prompt. Esc goes back to it.' : 'Could not reach the prompt box')
    return
  }
  try {
    const dir = ((await $.session.info()).scratchpadDir ?? (await $.env.get('TMPDIR')) ?? '/tmp').replace(/\/+$/, '') || '/tmp'
    const now = new Date()
    const stamp = [now.getHours(), now.getMinutes(), now.getSeconds()].map(n => String(n).padStart(2, '0')).join('')
    // Milliseconds, and a count when even those match, so a second put-back keeps the first.
    let path = `${dir}/earlier-${stamp}-${String(now.getMilliseconds()).padStart(3, '0')}.md`
    if (putBackPaths.has(path)) path = path.replace(/\.md$/, `-${putBackPaths.size}.md`)
    putBackPaths.add(path)
    await $.fs.write(path, text)
    const filled = await fill(`@${path} `)
    toast(filled.isFilled ? `Put back as a file: ${showPath(path)}` : 'Could not reach the prompt box')
  } catch (error) {
    toast(`Could not write the file (${error instanceof Error ? error.message : 'error'})`)
  }
}

const titleOf = (path: string) => (path === REPLY ? "Claude's reply" : path === MEMORY ? 'Instructions'
  : path === HISTORY ? 'This session'
  : path === SESSIONS ? 'Sessions'
  : path === STATUS ? 'Status'
  : path.startsWith(SESSION_PREFIX) ? clean(readers.get(path)?.title ?? path.slice(SESSION_PREFIX.length))
  : path === homeDir ? '~'
  : baseName(path))

// Where a jump brought the window while pictures of its document were still to come: one above it
// that lands pushes it down, and it is brought there again. It ends with the first drawing made for
// the same landing that has them all as their files are now, or when the person moves or another page
// lands. `rows`: how tall the document's pictures were when the terminal drew it last, if it has.
type Place = { key: string; block: 'start' | 'center'; request: number; body: string; rows?: string }
let place: Place | undefined
// The document with pictures that the terminal drew last: for which landing, since when it is on
// screen (0 where it came without a picture), how tall its pictures are, whether any is still to
// come, and the keys of its parts. `rows` is missing while its outline has its place. There is none
// once its raw text, another page or no pane is there instead.
type DrawnDoc = { path: string; body: string; request: number; since: number; rows?: string; isPending: boolean; keys: Set<string> }
let drawnDoc: DrawnDoc | undefined
// The terminal's drawings of the pane so far.
let drawings = 0
// A document that comes back brings its pictures back: the engine can answer a scroll before they have
// their height, also when none of them is still to come. They have it this long after the drawing.
const LAID_OUT_MS = 100
const placeOf = (key: string, block: Place['block'], request: number): Place | undefined => {
  // Only a document's blocks and their parts have pictures among them.
  if (!pictured?.parts.size || noPictures() || !/^[bp]\d/.test(key)) return undefined
  const { body } = pictured
  const drawn = drawnDoc?.body === body && drawnDoc.rows !== undefined && Date.now() - drawnDoc.since >= LAID_OUT_MS ? drawnDoc : undefined
  return drawn?.request === request && !drawn.isPending ? undefined : { key, block, request, body, ...(drawn ? { rows: drawn.rows } : {}) }
}
// The person moved the window. A click moves the ring to what it presses, maybe after the press has
// made its jump: a move of the ring this soon after one is that click's, not a move away.
const CLICK_MS = 300
let personMoves = 0
let jumpedAt = 0
const personMoved = (by: 'scroll' | 'ring') => {
  if (by === 'ring' && Date.now() - jumpedAt < CLICK_MS) return
  place = undefined
  personMoves++
}

// Bring an element of the pane, or its top, into view. It may only appear with the redraw an
// update just asked for, so a refusal is tried again a few times. `request`: the landing this is
// for; once another has started, that page's scroll is not this one's to move.
async function scrollTo($: EngineInterface, to: 'start' | { key: string }, block: 'start' | 'center', request = landingFor, most = 8): Promise<void> {
  for (let tries = 0; tries < most && landingFor === request; tries++) {
    const next = to === 'start' ? undefined : placeOf(to.key, block, request)
    // From here on, so that the ring of the click that asked doesn't count as a move.
    jumpedAt = Date.now()
    const moves = personMoves
    const moved = await $.ui.scroll({ to, in: PANE, block }).catch(() => ({ deny: 'failed' }))
    if (!('deny' in moved) || moved.deny === undefined) {
      // Not for a person who moved on while the scroll was answered.
      place = personMoves === moves ? next : undefined
      jumpedAt = Date.now()
      if (place) void keepPlace($, 5)
      return
    }
    await $.clock.sleep(80).catch(() => undefined)
  }
}
// To a line: its block, then the part of it the line is in, where a block of pictures has parts.
// Once: the block is there, and a surface that draws no pictures has no such part.
async function scrollToLine($: EngineInterface, block: string, part: string | undefined, request = landingFor): Promise<void> {
  await scrollTo($, { key: block }, 'center', request)
  if (part) await scrollTo($, { key: part }, 'center', request, 1)
}
// Back to the place where it was, once the pictures above it have another height. `looks`: how often
// to see whether they have, a moment apart: the drawing follows the redraw that was asked for.
// One at a time for a place: a newer one takes over, with the looks that the other had left. (That
// one's `$` can be a drawing's, and end with it.)
let keeping: { place: Place; looks: number } | undefined
async function keepPlace($: EngineInterface, looks = 1): Promise<void> {
  const was = place
  if (!was) return
  const mine = keeping = { place: was, looks: Math.max(looks, keeping?.place === was ? keeping.looks : 0) }
  const isOver = () => keeping !== mine || place !== was || was.request !== landingFor
  const pause = () => $.clock.sleep(80).catch(() => undefined)
  for (let k = 0; mine.looks > 0; k++, mine.looks--) {
    if (k > 0) await pause()
    if (isOver()) return
    // Not on screen: there is nothing to scroll to.
    if (drawnDoc?.body !== was.body || drawnDoc.request !== was.request || drawnDoc.rows === undefined) continue
    const { rows, isPending } = drawnDoc
    const isLast = !isPending
    const isMoved = rows !== was.rows
    if (isMoved) {
      // Until that drawing is on screen.
      await pause()
      if (isOver()) return
      const moved = await $.ui.scroll({ to: { key: was.key }, in: PANE, block: was.block }).catch(() => ({ deny: 'failed' }))
      if ('deny' in moved && moved.deny !== undefined) break
      was.rows = rows
    }
    if (isLast && place === was) place = undefined
    if (isLast || isMoved) break
  }
  if (keeping === mine) keeping = undefined
}

// While the pane closes, and once it has: what is queued for it is dropped, and no jump is kept.
// Where something keeps it open, all goes on.
async function closing<T>(close: () => Promise<T>): Promise<T> {
  isPaneClosed = true
  let isKept = true
  try {
    const done = await close()
    isKept = (done as { deny?: string } | undefined)?.deny !== undefined
    return done
  } finally {
    if (isKept) isPaneClosed = false
    // Unless it was drawn again meanwhile.
    if (isPaneClosed) {
      wantedPictures = []
      place = undefined
      drawnDoc = undefined
    }
  }
}
const closePane = ($: EngineInterface): Promise<void> => closing(() => $.ui.close({ id: PANE }))

// The caption that a picture was opened from as a page, and its document's text then: [ leads back
// to it, until the document is left or opened in another way.
type Caption = { path: string; body: string; key: string }
let cameFrom: Caption | undefined
// To the document's top where the caption isn't drawn: its text is another one, or shown raw, or the
// drawing had no room for it. A scroll to a key that isn't there would wait for it to appear.
async function backToCaption($: EngineInterface, { path, body, key }: Caption, request: number): Promise<void> {
  jumpedAt = Date.now()
  const moves = personMoves
  const isRaw = (await read($, overlays)).raw
  if (isRaw || (await readBody($, path).then(r => r.body, () => undefined)) !== body) return toTop($, request)
  await scrollTo($, { key }, 'center', request)
  // About five seconds: a drawing can wait for the Mac's date.
  for (let tries = 0; tries < 60 && landingFor === request && personMoves === moves; tries++) {
    if (drawnDoc?.request === request) {
      if (!drawnDoc.keys.has(key)) toTop($, request)
      return
    }
    await $.clock.sleep(80).catch(() => undefined)
  }
  if (personMoves === moves) toTop($, request)
}
// The pane keeps its scroll position from one file to the next: a file just opened starts at
// its top. Not waited for, so that the next press is not held up.
const toTop = ($: EngineInterface, request: number): void => { scrollTo($, 'start', 'start', request).catch(() => {}) }
// So does a tree with no row to show, and a table. Asked for once: a pane always has a top,
// unlike a row still to be drawn, so a refusal means the person has scrolled since, or sees no pane.
const treeToTop = ($: EngineInterface, request: number): void => {
  if (landingFor === request) $.ui.scroll({ to: 'start', in: PANE, block: 'start' }).catch(() => {})
}

// The replies, read once per finished turn.
let replyCache: { tick: number; list: { uuid: string; text: string }[] } | undefined
async function loadReplies($: EngineInterface): Promise<{ uuid: string; text: string }[]> {
  const tick = await read($, replyTick)
  if (replyCache?.tick === tick) return replyCache.list
  const rows = await $.session.messages({ last: REPLY_ROWS }).catch(() => [])
  const list = Array.isArray(rows) ? groupReplies(rows as Message[]) : []
  replyCache = { tick, list }
  return list
}

// Show one of Claude's replies: '' the latest.
async function openReply($: EngineInterface, uuid: string, focus = false): Promise<void> {
  await update($, replyAt, () => ({ uuid }))
  await update($, replyTick, n => n + 1)
  await update($, overlays, o => ({ ...o, list: false, raw: false }))
  await show($, REPLY)
  await $.ui.open({ id: PANE, title: titleOf(REPLY), ...(focus ? { focus: true as const } : {}) })
}

// Open a file at a line or heading: the line is marked and brought into view.
// `seat` false where the caller opens the pane itself. `fromTop`: without a line or heading, a
// file is scrolled to its top.
export async function openAt($: EngineInterface, path: string, where: { line?: number; anchor?: string }, seat: Seat | false = {}, fromTop = false): Promise<string | undefined> {
  await update($, overlays, o => ({ ...o, list: false }))
  const request = ++requests
  const failed = await show($, path, request)
  if (failed) return failed
  // Overtaken by a newer opening, which has the pane now.
  if (!(await isOnScreen($, path))) return undefined
  if (seat) await openPane($, path, seat)
  // A folder has no lines or headings to land on: its tree starts at its top.
  if ((await read($, viewed)).kind === 'dir') {
    treeToTop($, request)
    return undefined
  }
  if (fromTop && (hasNoText(path) || (where.line === undefined && !where.anchor))) toTop($, request)
  // Neither has a picture without text.
  if (hasNoText(path)) return undefined
  const bodyOf = () => (isHistoryPage(path) ? Promise.resolve(pageBody(path)) : readBody($, path).then(r => r.body, () => ''))
  const { raw } = await read($, overlays)
  // A table has rows, not lines, and moves them itself. One that can't be read as a table shows
  // its plain text.
  const loaded = isTablePath(path) && !raw && (where.line !== undefined || where.anchor) ? await loadTable($, path).catch(() => undefined) : undefined
  const table = loaded?.parsed.kind === 'table' ? loaded.parsed.table : undefined
  let line = where.line !== undefined ? where.line - 1 : undefined
  if (line === undefined && where.anchor) {
    line = table ? await headingLine($, path, table, where.anchor) : anchorLine(await bodyOf(), where.anchor)
    if (line === undefined) return `No heading "${where.anchor}" in ${titleOf(path)}`
  }
  if (loaded && table && line !== undefined) {
    // Shown raw later, a long file is only its end, where this line has another number or none.
    if (loaded.size <= MAX_BYTES) await update($, goto, (g): Goto => (landingFor === request ? { path, line: line ?? -1 } : g))
    await jumpToLine($, path, table, loaded.isWhole, line + 1, request)
    return undefined
  }
  await update($, goto, (): Goto => ({ path, line: line ?? -1 }))
  if (line === undefined) return undefined
  // A diagram or an SVG has no lines to land on: the code opens, where the mark and the scroll work.
  if (isMermaidPath(path) || isSvgPath(path)) await update($, overlays, o => ({ ...o, rawFor: path }))
  // Empty, binary or gone: no line is drawn.
  if (isTablePath(path) && !raw && loaded?.parsed.kind !== 'unclosed') return undefined
  const body = await bodyOf()
  const formatted = (isPage(path) || isMarkdownPath(path)) && !raw
  const segs = formatted ? segments(body) : undefined
  const n = blockIndex(segs, line)
  const part = segs && !isPage(path) ? partKeyAt(partsOf(path, body, segs), n, line) : undefined
  await scrollToLine($, `${formatted ? 'b' : 'r'}${n}`, part, request)
  return undefined
}

// The instruction files: the session's own list when it has one, else the usual places
// on disk (each folder from here up, the user's, and this project's memory index).
async function loadMemory($: EngineInterface) {
  const known = await read($, instructions)
  const sized = async (f: { path: string; kind: string; parent?: string; loadedChars?: number }) => {
    const text = await $.fs.read(f.path).catch(() => undefined)
    return text === undefined ? undefined : { ...f, diskChars: text.length, lines: text.split('\n').length }
  }
  if (known.length > 0) {
    const files = await Promise.all(known.map(f => sized(f).then(x => x ?? f)))
    return { files, isExact: true }
  }
  const cwd = await $.session.cwd()
  const home = (await $.env.get('HOME')) ?? ''
  const found: { path: string; kind: string }[] = []
  const parts = cwd.split('/').filter(Boolean)
  for (let k = parts.length; k >= 0; k--) {
    const dir = '/' + parts.slice(0, k).join('/')
    if (home && dir === home) break
    for (const name of ['CLAUDE.md', '.claude/CLAUDE.md']) found.push({ path: `${dir === '/' ? '' : dir}/${name}`, kind: 'project' })
    found.push({ path: `${dir === '/' ? '' : dir}/CLAUDE.local.md`, kind: 'local' })
  }
  if (home) {
    found.push({ path: `${home}/.claude/CLAUDE.md`, kind: 'user' })
    found.push({ path: `${home}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}/memory/MEMORY.md`, kind: 'memory' })
  }
  const files = (await Promise.all(found.map(f => sized(f)))).filter((f): f is NonNullable<typeof f> => f !== undefined)
  return { files, isExact: false }
}

// Session transcripts are read from the end a page at a time, so a session of any size
// opens at once. The first view reads on until it shows the latest compaction, up to a cap.
export const PAGE_BYTES = 2 * 1024 * 1024
const FIRST_VIEW_BYTES = 8 * 1024 * 1024
// FILE_VIEWER_PAGE_BYTES reads smaller pages (tests: the hooks run in a module of their
// own, so only something they read through $ reaches them).
async function pageSize($: EngineInterface): Promise<number> {
  const asked = Number(await $.env.get('FILE_VIEWER_PAGE_BYTES').catch(() => undefined))
  return Number.isInteger(asked) && asked > 0 ? Math.min(asked, PAGE_BYTES) : PAGE_BYTES
}
// Looking for the path's next entry in the file before reads at most this many pages (32 MB
// at 2 MiB) before it gives up; a press of ↑ earlier reads on, up to as many, until it adds a turn.
const SEARCH_PAGES = 16
// The first newline of a page is looked for in this many bytes first, then in twice as many.
const PROBE_BYTES = 64 * 1024
// A history draws at most this many characters, its newest; ↑ earlier is not offered past it.
// One drawing draws 100000 characters in all (the rest is cut, the newest part with it), and
// the buttons by each heading count too: so less than a file's MAX_BYTES.
const HISTORY_DRAWN = 90_000
const LOST = 'The earlier part could not be found in the file before.'
const MISSING = "The earlier part of this session was in a file that no longer exists (Claude Code's cleanup may have deleted it)."
const NOTHING_YET = 'Nothing in this session yet.'
const couldNotRead = (reason: string) => `Couldn't read further back: ${reason}`
const skippedNote = (n: number) => (n === 1 ? 'One entry too large to show was skipped.' : `${n} entries too large to show were skipped.`)

// One session read backwards. Its files are parts, oldest first; the oldest is the one
// being read, from `end` back. `target` is the next entry on the conversation's path to
// find; `fresh` until a page names where the path ends. `searching`: the bytes left to read
// in the file before while its next entry is not found yet; `lost` once they ran out.
type Part = { via?: 'compact' | 'clear'; turns: Turn[] }
type Reader = {
  pageBytes: number; files: string[]; file: string; end: number; fresh: boolean; target?: string
  parts: Part[]; lineage: Lineage; rewoundAt: string[]; strays: Set<string>
  done: boolean; missing: boolean; seen: Set<string>; loadedAt: number; fileSize: number
  searching?: number; lost?: boolean
  title?: string; forkedFrom?: { id: string; title: string }; grew?: boolean
  // The load under way, so a second press joins it; why reading stopped, if it failed;
  // how many lines were too large to read.
  busy?: Promise<void>; failed?: string; skipped: number
}
// By page id. Kept here, not in state: they hold a whole conversation's text. Only the
// last few opened are kept, so reading many sessions does not add up.
const readers = new Map<string, Reader>()
const READERS_KEPT = 4

const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/'))
const idOf = (p: string) => (p.split('/').pop() ?? '').replace(/\.jsonl$/, '')
const turnsOf = (r: Reader) => r.parts.flatMap(part => part.turns)
// Base64 to bytes, by hand where the runtime has no Uint8Array.fromBase64 (no atob needed).
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const fromBase64 = (base64: string): Uint8Array => {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64
  if (native) return native.call(Uint8Array, base64)
  const clean64 = base64.replace(/[^A-Za-z0-9+/]/g, '')
  const out = new Uint8Array(Math.floor((clean64.length * 3) / 4))
  let bits = 0
  let held = 0
  let n = 0
  for (const ch of clean64) {
    bits = (bits << 6) | B64.indexOf(ch)
    held += 6
    if (held >= 8) { held -= 8; out[n++] = (bits >> held) & 0xff }
  }
  return out.subarray(0, n)
}

// The whole lines before `end`. The bytes only find where they start: just after the
// page's first newline, looked for in a small window first and a wider one only when it
// holds none; the part line before it is read again with the next page, and a line longer
// than a page reads on back. The text read then runs from one line start to another, so no
// character is ever cut. A text read is at most two pages (4 MiB, the host's limit): a
// single line larger than that is skipped.
async function readPage($: EngineInterface, r: Reader): Promise<{ text: string; read: number }> {
  const from = r.end
  let end = from
  let lineStart = 0
  pages: for (;;) {
    const start = Math.max(0, end - r.pageBytes)
    if (start === 0) break
    for (let at = start, size = PROBE_BYTES; at < end; at += size, size *= 2) {
      const length = Math.min(size, end - at)
      const bytes = fromBase64((await $.fs.read(r.file, { as: 'bytes', offset: at, length })).base64)
      // The newline that ends the newest piece starts nothing in it: its line began earlier.
      const k = bytes.indexOf(10)
      if (k >= 0 && at + k + 1 < from) { lineStart = at + k + 1; break pages }
    }
    end = start
  }
  const read = from - lineStart
  if (read > 2 * r.pageBytes) {
    await skipLine($, r, lineStart, from)
    r.end = lineStart
    return { text: '', read }
  }
  const text = await $.fs.read(r.file, { as: 'text', offset: lineStart, length: read })
  r.end = lineStart
  return { text, read }
}

// A line too large to read, [start, end): counted, and its ids read from its two ends so
// the walk keeps to the conversation's path past it.
async function skipLine($: EngineInterface, r: Reader, start: number, end: number): Promise<void> {
  r.skipped++
  const edge = Math.min(2048, end - start)
  const head = await $.fs.read(r.file, { as: 'text', offset: start, length: edge })
  const tail = await $.fs.read(r.file, { as: 'text', offset: end - edge, length: edge })
  const uuid = [...tail.matchAll(/"uuid":"([^"]+)"/g)].pop()?.[1] ?? /"uuid":"([^"]+)"/.exec(head)?.[1]
  const parent = /"(?:parentUuid|logicalParentUuid)":"([^"]+)"/.exec(`${head}${tail}`)?.[1]
  if (!uuid) return
  if (r.fresh) { r.fresh = false; r.target = parent }
  else if (uuid === r.target) r.target = parent
}

// One load at a time per reader: a second asks for the one under way. A read that fails
// stops the reader, which then says why instead of offering more.
const reasonOf = (err: unknown) => clean(err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 160)
function serial(r: Reader, work: () => Promise<void>): Promise<void> {
  if (r.busy) return r.busy
  const run = work()
    .catch(err => { r.done = true; r.failed = reasonOf(err) })
    .finally(() => { r.busy = undefined })
  r.busy = run
  return run
}

// A session's title from the end of its file, where Claude Code writes it.
async function sessionTitleOf($: EngineInterface, file: string): Promise<string | undefined> {
  try {
    const { size } = await $.fs.stat(file)
    const start = Math.max(0, size - 256 * 1024)
    // A part first line fails to parse and is skipped, cut character and all.
    return parseLines(await $.fs.read(file, { as: 'text', offset: start, length: size - start }), idOf(file)).title
  } catch {
    return undefined
  }
}

// At the start of a file: a compacted or cleared session goes on in the file it came
// from, read as part of it. Each file once, so a chain that loops stops. A fork or a
// launch is only named, as a link. With an entry to find there, only so much is read.
async function nextFile($: EngineInterface, r: Reader): Promise<void> {
  const on = r.lineage.parent
  if (on && !r.seen.has(on.id)) {
    r.seen.add(on.id)
    const file = `${dirOf(r.file)}/${on.id}.jsonl`
    const size = await $.fs.stat(file).then(st => st.size, () => -1)
    if (size < 0) { r.missing = true; r.done = true; return }
    r.parts.unshift({ via: on.via === 'clear' ? 'clear' : 'compact', turns: [] })
    r.files.push(file)
    r.file = file
    r.end = size
    r.lineage = {}
    r.fresh = r.target === undefined
    r.searching = r.fresh ? undefined : SEARCH_PAGES * r.pageBytes
    return
  }
  r.done = true
  const link = on ? undefined : r.lineage.link
  if (link) r.forkedFrom = { id: link.id, title: (await sessionTitleOf($, `${dirOf(r.file)}/${link.id}.jsonl`)) ?? link.id }
}

// The search for the path's next entry in the file before gave up.
const giveUp = (r: Reader) => { r.lost = true; r.done = true; r.searching = undefined }

// One page further back; the bytes it read.
async function loadPage($: EngineInterface, r: Reader): Promise<number> {
  if (r.done) return 0
  let read = 0
  if (r.end > 0) {
    const looking = r.target
    const page = await readPage($, r)
    read = page.read
    const parsed = parseLines(page.text, idOf(r.file))
    if (r.files.length === 1 && r.title === undefined && parsed.title) r.title = parsed.title
    // The first "derived-from" in the file counts: pages come in from the end.
    if (parsed.lineage) r.lineage = parsed.lineage
    if (r.fresh && parsed.leaf) { r.target = parsed.leaf; r.fresh = false }
    if (!r.fresh) {
      const walked = walkBack(parsed.nodes, r.target, r.strays)
      const part = r.parts[0]
      if (part) part.turns = [...walked.shown, ...part.turns]
      r.rewoundAt = [...walked.rewoundAt, ...r.rewoundAt]
      r.target = walked.next
    }
    if (r.searching !== undefined) {
      if (r.target !== looking || parsed.nodes.some(n => n.uuid === looking)) r.searching = undefined
      else if ((r.searching -= read) <= 0) { giveUp(r); return read }
    }
  }
  // The file's start, or the start of the path in it.
  if (r.end === 0 || (!r.fresh && r.target === undefined)) {
    if (r.searching !== undefined) giveUp(r)
    else await nextFile($, r)
  }
  const first = turnsOf(r)[0]
  const t = first ? Date.parse(first.at) : NaN
  if (!isNaN(t)) r.loadedAt = t
  return read
}

// The page's Markdown: a fork's link, then each file's turns, oldest first. A file that
// added no turns gets no line saying where it starts.
const historyBody = (r: Reader): string => {
  const out: string[] = []
  if (r.forkedFrom) {
    const title = r.forkedFrom.title.replace(/[\s\[\]"]+/g, ' ').trim()
    out.push(`[↖ forked from "${title}"](${SESSION_PREFIX}${r.forkedFrom.id})`)
  }
  r.parts.forEach((part, k) => {
    const md = historyMarkdown(part.turns, r.rewoundAt, Date.now(), homeDir)
    if (md) out.push(md)
    if (md && k < r.parts.length - 1) out.push(`— continued from the session file before (${part.via === 'clear' ? 'cleared' : 'compacted'}) —`)
  })
  return clean(out.join('\n\n'))
}
// What a history page draws: its newest HISTORY_DRAWN characters at most, from a prompt or
// paragraph start, under a line saying how much older text is not drawn.
const historyView = (r: Reader): { body: string; isCut: boolean } => {
  const full = historyBody(r)
  if (full.length <= HISTORY_DRAWN) return { body: full, isCut: false }
  const from = full.length - HISTORY_DRAWN
  const you = full.indexOf('\n## You · ', from)
  const para = full.indexOf('\n\n', from)
  const start = you >= 0 && you - from < HISTORY_DRAWN / 4 ? you + 1 : para >= 0 ? para + 2 : from
  const older = formatSize(new TextEncoder().encode(full.slice(0, start)).length)
  return { body: `*Older part not drawn (${older}). The pane draws the newest part of a long history.*\n\n${full.slice(start)}`, isCut: true }
}
const pageBody = (page: string) => {
  const r = readers.get(page)
  return r ? historyView(r).body : ''
}

// Read more of a session's history: at least a page, and on until a turn is added, up
// to SEARCH_PAGES pages, so a press always shows something or reads that much further.
async function loadEarlier($: EngineInterface, page: string): Promise<void> {
  const r = readers.get(page)
  if (!r) return
  await serial(r, async () => {
    const before = turnsOf(r).length
    let read = 0
    while (!r.done) {
      read += await loadPage($, r)
      if (turnsOf(r).length > before && read >= r.pageBytes) break
      if (read >= SEARCH_PAGES * r.pageBytes) break
    }
  })
  await update($, histTick, n => n + 1)
}

async function scrollToEnd($: EngineInterface): Promise<void> {
  for (let tries = 0; tries < 8; tries++) {
    const moved = await $.ui.scroll({ to: 'end', in: PANE }).catch(() => ({ deny: 'failed' }))
    if (!('deny' in moved) || moved.deny === undefined) return
    await $.clock.sleep(80).catch(() => undefined)
  }
}

// A session's history in the pane: this one, or another by id. It opens at the latest
// compaction, so what it hid is on screen first; with none, or `atEnd`, at the end.
// Says where it opened.
export async function openHistory($: EngineInterface, sessionId?: string, atEnd = false): Promise<string> {
  if (sessionId !== undefined && !isSessionId(sessionId)) return 'Not a session id.'
  const page = sessionId ? `${SESSION_PREFIX}${sessionId}` : HISTORY
  await readers.get(page)?.busy
  const own = await $.session.info().then(i => i.transcriptPath ?? '', () => '')
  const file = !sessionId ? own : own ? `${dirOf(own)}/${sessionId}.jsonl` : ''
  const r: Reader = {
    pageBytes: await pageSize($), files: file ? [file] : [], file, end: 0, fresh: true, parts: [{ turns: [] }], lineage: {}, rewoundAt: [],
    strays: new Set(), done: !file, missing: false, seen: new Set(file ? [idOf(file)] : []), loadedAt: 0, fileSize: 0,
    skipped: 0,
  }
  if (file) {
    const size = await $.fs.stat(file).then(st => st.size, () => -1)
    if (size < 0) r.done = true
    else { r.end = size; r.fileSize = size }
  }
  readers.delete(page)
  readers.set(page, r)
  for (const old of readers.keys()) if (readers.size > READERS_KEPT) readers.delete(old)
  await serial(r, async () => {
    let read = 0
    while (!r.done && read < FIRST_VIEW_BYTES && !turnsOf(r).some(t => t.kind === 'compact')) read += await loadPage($, r)
  })
  await update($, histTick, n => n + 1)
  await update($, overlays, o => ({ ...o, list: false, raw: false }))
  const latest = turnsOf(r).filter((t): t is Extract<Turn, { kind: 'compact' }> => t.kind === 'compact').pop()
  if (latest && !atEnd && !(await openAt($, page, { anchor: slug(compactHeading(latest)) }))) {
    const d = new Date(latest.at)
    return `at the latest compaction (${dayOf(d)} ${hhmm(d)})`
  }
  await openPage($, page)
  await scrollToEnd($)
  return 'at its end'
}

// The project's sessions: each file's title and times from its first 64 KiB and last 256 KiB,
// cached until the file changes. Only the newest SESSION_READS are read; a read that fails
// leaves that row with the fallback title.
const SESSION_HEAD = 64 * 1024
const SESSION_TAIL = 256 * 1024
const SESSION_READS = 200
const sessionCache = new Map<string, { title: string; start?: string; end?: string }>()
// The current session grows all the time: what was read of it is kept this long.
const CURRENT_HOLD_MS = 10_000
let currentHeld: { id: string; at: number; found: { title: string; start?: string; end?: string } } | undefined

// Whole lines of a part cut from a file: the partial line at a cut edge is dropped.
const wholeLines = (text: string, cutStart: boolean, cutEnd: boolean) => {
  let out = text
  if (cutEnd) out = out.slice(0, out.lastIndexOf('\n') + 1)
  if (cutStart) out = out.slice(out.indexOf('\n') + 1)
  return out
}

async function sessionMeta($: EngineInterface, dir: string, id: string, size: number, mtimeMs: number, isRead: boolean, isCurrent: boolean): Promise<SessionMeta> {
  const path = `${dir}/${id}.jsonl`
  const base = { id, path, size, mtimeMs }
  if (!isRead) return { ...base, title: '(not read)' }
  const key = `${id}:${mtimeMs}`
  const hit = sessionCache.get(key)
  if (hit) return { ...base, ...hit }
  if (isCurrent && currentHeld?.id === id && Date.now() - currentHeld.at < CURRENT_HOLD_MS) return { ...base, ...currentHeld.found }
  const keep = (found: { title: string; start?: string; end?: string }) => {
    sessionCache.set(key, found)
    if (sessionCache.size > 2000) sessionCache.delete(sessionCache.keys().next().value as string)
    if (isCurrent) currentHeld = { id, at: Date.now(), found }
    return { ...base, ...found }
  }
  try {
    let head: string
    let tail: string
    if (size <= SESSION_HEAD + SESSION_TAIL) {
      head = tail = await $.fs.read(path, { as: 'text', offset: 0, length: size })
    } else {
      head = wholeLines(await $.fs.read(path, { as: 'text', offset: 0, length: SESSION_HEAD }), false, true)
      tail = wholeLines(await $.fs.read(path, { as: 'text', offset: size - SESSION_TAIL, length: SESSION_TAIL }), true, false)
    }
    const m = metaFrom(head, tail)
    return keep({ title: m.title ?? m.firstPrompt ?? '(untitled)', start: m.start, end: m.end })
  } catch {
    // A failed read is not tried again until the file changes.
    return keep({ title: '(untitled)' })
  }
}

async function loadSessions($: EngineInterface): Promise<{ list: SessionMeta[]; current: string; period: number; isDefault: boolean }> {
  const own = await $.session.info().then(i => i.transcriptPath ?? '', () => '')
  const dir = own ? dirOf(own) : ''
  const setting = await $.settings.read({ key: 'cleanupPeriodDays' }).catch(() => undefined)
  // 0 is a value too: only an absent (or not numeric) setting means the default.
  const isSet = typeof setting === 'number' && isFinite(setting) && setting >= 0
  const entries = dir ? await $.fs.list(dir).catch(() => []) : []
  const files = entries
    .filter(f => f.kind === 'file' && f.name.endsWith('.jsonl') && isSessionId(f.name.slice(0, -6)))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  const current = idOf(own)
  const list: SessionMeta[] = []
  for (let i = 0; i < files.length; i += 8) {
    list.push(...await Promise.all(files.slice(i, i + 8).map((f, k) => {
      const id = f.name.slice(0, -6)
      return sessionMeta($, dir, id, f.size, f.mtimeMs, i + k < SESSION_READS, id === current)
    })))
  }
  return { list, current, period: isSet ? (setting as number) : DEFAULT_PERIOD, isDefault: !isSet }
}

async function openPage($: EngineInterface, page: string): Promise<void> {
  await update($, overlays, o => ({ ...o, list: false, raw: false }))
  await show($, page)
  await $.ui.open({ id: PANE, title: titleOf(page) })
}

// Files under Claude's own folder (memory notes, job scratch) never open by themselves;
// its plans do.
// A worktree in there is a project like any other.
const isOwnFile = (path: string) => {
  const within = path.replace(/^.*\/\.claude\/worktrees\/[^/]+(?=\/)/, '')
  return /\/\.claude\//.test(within) && !/\/\.claude\/plans\//.test(within)
}

const noteWritten = ($: EngineInterface, file: string) =>
  (isOwnFile(file) ? Promise.resolve() : editStatus($, page => noteWork(page, { file })).then(() => undefined))

// The files and search patterns a group of tool calls holds. A file is a call's
// "file_path" or "notebook_path"; "path" is not used, since on Grep and Glob it is a folder.
export function groupTargets(calls: ReadonlyArray<{ tool: string; input: unknown }>): { files: string[]; patterns: string[] } {
  const files: string[] = []
  const patterns: string[] = []
  for (const call of calls) {
    if (!call || typeof call !== 'object') continue
    const { tool, input } = call
    if (!input || typeof input !== 'object') continue
    const i = input as Record<string, unknown>
    for (const key of ['file_path', 'notebook_path']) {
      const f = i[key]
      if (typeof f === 'string' && f && !files.includes(f)) files.push(f)
    }
    const pattern = i.pattern
    if ((tool === 'Glob' || tool === 'Grep') && typeof pattern === 'string' && pattern && !patterns.includes(pattern)) patterns.push(pattern)
  }
  return { files, patterns }
}

// Labels for paths: the base name, with the parent folder added where two share one.
const groupLabels = (paths: string[]): string[] => {
  const count = new Map<string, number>()
  for (const p of paths) count.set(baseName(p), (count.get(baseName(p)) ?? 0) + 1)
  return paths.map(p => {
    const name = baseName(p)
    if ((count.get(name) ?? 0) < 2) return name
    const parent = p.split('/').filter(Boolean).slice(-2, -1)[0]
    return parent ? `${clean(parent)}/${name}` : name
  })
}

async function openInPane($: EngineInterface, path: string, where: { line?: number; anchor?: string } = {}, seat: Seat = {}, fromTop = false): Promise<void> {
  const failed = await openAt($, path, where, seat, fromTop)
  if (failed) $.ui.toast(failed)
}

export const register: Register = (on, options) => {
  // Click to copy (the plugin's settings): a click on a paragraph, list item or quote copies
  // it as plain text, and the ⧉ text buttons go. Off, the pane draws as 0.9.0 did.
  const isClickToCopy = options.clickToCopy !== false
  // Not a setting in the manifest: a test shrinks the diagram cache to see what happens when it is full.
  // Absent, the default: a module loaded once keeps what an earlier registration set.
  setCacheLimit(typeof options.mermaidCacheChars === 'number' ? options.mermaidCacheChars : CACHE_CHARS)
  // Note what Claude reads and changes. The call itself is passed on untouched.
  // The status page (off in the plugin's settings): Claude fills it with a tool of its own.
  const hasStatusTool = options.statusTool !== false
  hasHint = hasStatusTool
  on('tool.call', { tool: /^mcp__file-viewer__status$/ }, async ($, e) => {
    if (e.agentId !== undefined) return { deny: 'Only the main conversation writes the status page. Put it in your report.' }
    const input = e as unknown as Record<string, unknown>
    if (Array.isArray(input.needs) && input.needs.length > 0) didListNeeds = true
    // A path is meant from where Claude is now, not from where it is at a later click.
    const cwd = await $.session.cwd().catch(() => undefined)
    const sent = cwd === undefined || !Array.isArray(input.where) ? input : { ...input, where: input.where.map(p =>
      (p && typeof p.target === 'string' && p.target.trim() && isPath(p.target.trim()) ? { ...p, target: resolvePath(p.target, cwd, homeDir) } : p)) }
    let notes: string[] = []
    const page = await editStatus($, was => { const done = applyReport(was, sent, Date.now()); notes = done.notes; return done.page })
    return { result: reportText(page, notes) }
  })
  // A report is for the page: in the chat it is one dim line, and ctrl+o shows it whole. A failed one shows.
  on('ui.render', { component: 'ToolUse' }, ($, e, next) => {
    if (e.props.tool !== STATUS_TOOL || e.props.isExpanded || e.props.isErrored) return next(e)
    const { Text } = $.ui.resolve(e)
    return <Text dimColor wrap="truncate-end">{`  ◦ ${reportLine(e.props.input)}`}</Text>
  })
  on('ui.render', { component: 'ToolResult' }, ($, e, next) => {
    if (e.props.tool !== STATUS_TOOL || e.props.isExpanded || e.props.isErrored) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
  // Where its commands go, for the repositories on that page. The call itself is passed on untouched.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    const dirs = typeof e.command === 'string' ? foldersIn(e.command).filter(d => !isOwnFile(`${d}/`)) : []
    if (dirs.length && ran.deny === undefined) await editStatus($, page => noteWork(page, { dirs })).catch(() => {})
    return ran
  })
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      didListNeeds = false
      await update($, isWorking, () => true).catch(() => {})
    }
    return next(e)
  })
  // The person wrote back, so a question that the viewer listed by itself is answered.
  on('prompt.submit', async ($, e, next) => {
    // Typed while Claude works, it waits its turn, and what is under way goes on. Asked before the
    // message goes in, as that starts a turn.
    const isBusy = await read($, isWorking).catch(() => false)
    const done = await next(e)
    const isPerson = !e.isMeta && (e.origin === undefined || ['composer', 'bridge', 'sdk', 'unclassified'].includes(e.origin.kind))
    if (isPerson && done.drop === undefined) {
      await editStatus($, was => { const page = settleAsked(was); return page.progress || isBusy ? page : clearBar(page) }).catch(() => {})
    }
    return done
  })

  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) await note($, e.file_path, false).catch(() => {})
    return ran
  })
  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const isNew = await $.fs.stat(e.file_path).then(() => false, () => true)
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) {
      await note($, e.file_path, true).catch(() => {})
      await noteWritten($, e.file_path).catch(() => {})
      // A new Markdown file (a report, a plan) opens in the pane, unless turned off.
      if (isNew && isMarkdownPath(e.file_path) && !isOwnFile(e.file_path)) {
        const follow = await $.store.get(FOLLOW_WRITES_KEY).catch(() => undefined)
        if (follow !== false) await openInPane($, e.file_path).catch(() => {})
      }
    }
    return ran
  })

  // The instruction files behind CLAUDE.md, as the session's first prompt carries them,
  // for the /view --memory page. Read only: the context goes on unchanged.
  on('prompt.context', async ($, e, next) => {
    if (e.instructionFiles) {
      const files = e.instructionFiles.map((f): Instruction => ({
        path: f.path, kind: f.kind, loadedChars: f.content.length, ...(f.parent ? { parent: f.parent } : {}),
      }))
      await update($, instructions, () => files).catch(() => {})
    }
    return next(e)
  })
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) {
      await note($, e.file_path, true).catch(() => {})
      await noteWritten($, e.file_path).catch(() => {})
    }
    return ran
  })

  // Under a reply that names files, a button for each opens it here. The reply itself is
  // drawn as ever. Only where a click can land: not outside the fullscreen terminal.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const row = await next(e)
    if (e.viewport?.isFullscreen === false) return row
    const candidates = targetsIn(e.props.text)
    if (candidates.length === 0) return row
    const cwd = await $.session.cwd()
    const home = candidates.some(c => c.path.startsWith('~/')) ? await $.env.get('HOME') : undefined
    const files: { path: string; line?: number; anchor?: string }[] = []
    for (const candidate of candidates) {
      const path = resolvePath(candidate.path, cwd, home)
      if (!path || BINARY_EXT.test(path) || files.some(f => f.path === path)) continue
      const isFile = await $.fs.stat(path).then(st => st.kind === 'file', () => false)
      if (isFile) files.push({ ...candidate, path })
      if (files.length === OPEN_BUTTONS) break
    }
    if (files.length === 0) return row
    const { Box, Button } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {row}
        <Box flexDirection="row" flexWrap="wrap" paddingLeft={2} columnGap={3}>
          {files.map(({ path, line, anchor }) => (
            <Button key={`open:${path}`} plain dimColor label={`↗ ${baseName(path)}${line ? `:${line}` : anchor ? `#${clean(anchor)}` : ''}`}
              onPress={() => openInPane($, path, { line, anchor })} />
          ))}
        </Box>
      </Box>
    )
  })

  // Under a folded run of tool calls ("Read 3 files"), which files and patterns it holds.
  // Buttons where a click can land, dim text elsewhere. Nothing here touches the disk.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    if (!Array.isArray(e.props.calls)) return next(e)
    const row = await next(e)
    if (row === null || row === undefined || e.props.isExpanded) return row
    const { files, patterns } = groupTargets(e.props.calls)
    if (files.length === 0 && patterns.length === 0) return row
    const { Box, Text, Button } = $.ui.resolve(e)
    const shown = files.slice(0, GROUP_BUTTONS)
    const more = files.length - shown.length
    const patternText = clean(patterns.join('  '))
    if (e.viewport?.isFullscreen === false) {
      const line = [...groupLabels(shown), ...(more > 0 ? [`+${more} more`] : []), ...(patternText ? [patternText] : [])].join('  ')
      return (
        <Box flexDirection="column">
          {row}
          <Box paddingLeft={2}><Text dimColor>{line}</Text></Box>
        </Box>
      )
    }
    const cwd = shown.some(f => !f.startsWith('/')) ? await $.session.cwd() : '/'
    const paths = shown.map(f => resolvePath(f, cwd, undefined))
    const labels = groupLabels(paths)
    return (
      <Box flexDirection="column">
        {row}
        <Box flexDirection="row" flexWrap="wrap" paddingLeft={2} columnGap={3}>
          {paths.map((path, k) => (
            <Button key={`grp:${k}`} plain dimColor label={`↗ ${labels[k]}`}
              onPress={() => { openInPane($, path).catch(() => {}) }} />
          ))}
          {more > 0 ? <Text dimColor>{`+${more} more`}</Text> : null}
          {patternText ? <Text dimColor>{patternText}</Text> : null}
        </Box>
      </Box>
    )
  })

  // A finished turn may hold a new reply: the reply view reads the transcript again.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      await update($, replyTick, n => n + 1).catch(() => {})
      await update($, isWorking, () => false).catch(() => {})
      if (hasStatusTool && e.reason === 'answer') await editStatus($, page => addAsked(page, e.answer, didListNeeds)).catch(() => {})
      if (e.reason === 'answer') await editStatus($, clearDone).catch(() => {})
      // Not waited for: the session's next tick looks, if the page is on screen.
      isLookDue = true
    }
    return done
  })

  // A question from Claude hides what it wrote before it; the pane shows that reply
  // beside the question, unless the person turned this off (/view --questions).
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    try {
      const follow = await $.store.get(FOLLOW_KEY).catch(() => undefined)
      if (follow !== false && e.agentId === undefined) await openReply($, '')
    } catch {
      // the question goes on whatever the pane does
    }
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    isOverSsh = !!((await $.env.get('SSH_CONNECTION').catch(() => undefined)) || (await $.env.get('SSH_TTY').catch(() => undefined)))
    // One started from it, as kitty can be, may have kept its name.
    isPlainTerminal = (await $.env.get('TERM_PROGRAM').catch(() => undefined)) === 'Apple_Terminal'
      && !(await $.env.get('TERM').catch(() => undefined))?.includes('kitty')
    hasSips = await $.fs.exists(SIPS).catch(() => true)
    // Once this hook is over. Raised again after a reload, for the module that was loaded.
    const startPictures = () => { void runPictures($) }
    void $.clock.sleep(0).then(startPictures, startPictures)
    await $.command.register({
      name: 'view',
      description: 'Show a file or a folder in the side pane: /view path/to/file.md or /view . (relative, ~ or absolute)',
      argumentHint: '<path|folder>[:line|#heading] | --help | --status | --reply | --history | --sessions | --memory | --full | --follow | --questions | --bookmark | --close',
    })
    // In the prompt's tool list from the start: behind a search, Claude would not think of it.
    // Not where nobody looks at a page (`claude -p`), which would pay for it all the same.
    if (hasStatusTool && e.isInteractive) await $.tool.register({ ...STATUS_SPEC, isDeferred: false }).then(() => {}, () => {})
    showHint($, await read($, status))
    // Once per new version: a line on what it added (or, on a first install, how to start).
    if (e.isInteractive) {
      const seen = await $.store.get(SEEN_VERSION_KEY).catch(() => VERSION)
      if (seen !== VERSION) {
        await $.store.set(SEEN_VERSION_KEY, VERSION).catch(() => {})
        try {
          $.ui.toast(seen === undefined
            ? 'file-viewer: /view <path> shows a file beside the chat · /view --help for all it does'
            : `file-viewer ${VERSION}: ${WHATS_NEW} · /view --help`,
          // The bar by the prompt: it waits until the screen is up, unlike a floating box.
          { place: 'bar', key: 'whats-new', priority: 'low', timeoutMs: 15000 })
        } catch { /* a surface without toasts */ }
      }
    }
    homeDir = (await $.env.get('HOME').catch(() => undefined)) ?? undefined
    await loadBookmarks($)
    // Refresh the pane when the viewed file changes on disk.
    let folderTicks = 0
    let statusTicks = 0
    $.clock.every(1500, async () => {
      await loadBookmarks($)   // another session may have changed them
      const now = await read($, viewed)
      // The bar's clock, and a page that the engine changed: /clear starts an empty one, a rewind an older.
      const page = await read($, status)
      if (hintOf(page) !== lastHint) {
        showHint($, page)
        if (page.progress) await update($, statusMinute, () => Math.floor(Date.now() / 60000))
      }
      if (!now.path) return
      if (now.path === STATUS) {
        if (!isPaneClosed && (++statusTicks % 6 === 0 || isLookDue)) void lookAtRepos($).catch(() => {})
        return
      }
      void refreshPictures($, now.path).catch(() => {})
      void keepPlace($)
      // A tree: every second tick, its expanded folders. Only that lists; the look below
      // at the root's own time redraws at most.
      folderTicks = now.kind === 'dir' ? folderTicks + 1 : 0
      if (folderTicks > 0 && folderTicks % 2 === 0) void refreshTree($, now.path).catch(() => {})
      if (isHistoryPage(now.path)) {
        const r = readers.get(now.path)
        const own = r?.files[0]
        if (r && own && !r.grew && (await $.fs.stat(own).then(st => st.size, () => 0)) > r.fileSize) {
          r.grew = true
          await update($, histTick, n => n + 1)
        }
        return
      }
      // A drawing that a newer one replaced may have lost its word on which row comes first (see
      // `isCentred`): said here, before the file's new rows could move the table.
      if (tableBox?.path === now.path && tableBox.rows !== undefined && (await read($, tableAt)).isCentred) await editTable($, now.path, tableBox, () => ({})).catch(() => {})
      try {
        const { mtimeMs } = await $.fs.stat(now.path)
        if (mtimeMs !== now.mtimeMs) await update($, viewed, v => ({ ...v, mtimeMs }))
      } catch {
        // file missing for now: the pane says so on its next draw
      }
    })

    return next(e)
  })

  on('command.run', { command: 'view' }, async ($, e) => {
    const typed = e.args.trim()
    if (typed === '--close') {
      await closePane($)
      const { path: last } = await read($, viewed)
      return { text: last ? `Closed the pane. /view reopens ${last}` : 'Closed the pane.' }
    }
    if (typed === '--reply') {
      await openReply($, '')
      return { text: "Showing Claude's latest reply in the pane. ‹ and › step through the earlier ones." }
    }
    if (typed === '--status') {
      await openStatus($)
      return { text: 'Showing what Claude needs from you, and where things are.' }
    }
    if (typed === '--help' || typed === '-h') return { text: helpText() }
    if (typed === '--memory') {
      await openPage($, MEMORY)
      return { text: 'Showing the instruction files this session loads (CLAUDE.md, memory, imports).' }
    }
    if (typed === '--full') {
      const { path: current } = await read($, viewed)
      if (!current) return { text: 'Nothing to show yet: /view a file first.' }
      await $.ui.open({ id: PANE, title: titleOf(current), placement: 'full', focus: true })
      return { text: 'The pane fills the window. Esc goes back.' }
    }
    if (typed === '--follow') {
      const now = (await $.store.get(FOLLOW_WRITES_KEY).catch(() => undefined)) !== false
      await $.store.set(FOLLOW_WRITES_KEY, !now)
      return { text: now ? 'New Markdown files Claude writes no longer open in the pane. /view --follow turns it back on.'
        : 'New Markdown files Claude writes open in the pane again.' }
    }
    if (typed === '--questions') {
      const now = (await $.store.get(FOLLOW_KEY).catch(() => undefined)) !== false
      await $.store.set(FOLLOW_KEY, !now)
      return { text: now ? 'Questions from Claude no longer open its reply in the pane. /view --questions turns it back on.'
        : 'Questions from Claude open its reply in the pane again.' }
    }
    if (typed === '--bookmark') {
      const { path: current } = await read($, viewed)
      return { text: current ? await toggleBookmark($, current) : 'Nothing to bookmark yet: /view a file first.' }
    }
    const pres = e.presentation as { isFullscreen?: boolean; columns?: number } | undefined
    const place = placementNote(pres?.isFullscreen ?? false, pres?.columns ?? 0)
    if (typed === '--history') {
      const where = await openHistory($)
      return { text: `Showing this session ${where}, what compaction hid included, ${place} ↑ earlier at the top reads further back.` }
    }
    if (typed === '--sessions') {
      await openPage($, SESSIONS)
      return { text: `Showing this project's sessions, with the days left before Claude Code deletes each, ${place}` }
    }
    // Every known flag is handled above: a leftover --word is a typo, not a file.
    if (typed.startsWith('--') && !typed.includes('/')) {
      return { text: `Unknown option ${typed}. /view --help lists them.` }
    }
    const cwd = typed && isRelative(typed) ? await $.session.cwd() : '/'
    const home = isHomeRelative(typed) ? await $.env.get('HOME') : undefined
    const asked = resolvePath(typed, cwd, home)
    const current = await read($, viewed)
    // With nothing typed and nothing viewed yet, the file Claude touched last.
    let path = asked || current.path || (await read($, recent))[0]?.path || ''
    if (!path) return { text: 'Usage: /view path/to/file' }
    // A path copied from a sentence often brings its full stop or comma along.
    const trimmed = path.replace(/[.,;:]+$/, '')
    if (trimmed && trimmed !== path) {
      const exists = (p: string) => $.fs.stat(p).then(() => true, () => false)
      if (!(await exists(path)) && (await exists(trimmed))) path = trimmed
    }
    // "file.md:40" or "file.md#setup": the file, opened at that line or heading.
    const exists = (p: string) => $.fs.stat(p).then(() => true, () => false)
    const where = splitTarget(path)
    if (where.path !== path && !(await exists(path)) && (await exists(where.path))) path = where.path
    else { where.line = undefined; where.anchor = undefined }
    await loadBookmarks($)
    const request = ++requests
    const failed = await show($, path, request)
    if (failed) return { text: failed }
    if (!(await isOnScreen($, path))) return { text: `Something else was opened before ${showPath(path)} could be shown.` }
    // A folder has no lines or headings, nor has a picture without text.
    const isFolder = (await read($, viewed)).kind === 'dir'
    if (isFolder || hasNoText(path)) { where.line = undefined; where.anchor = undefined }
    const opened = await $.ui.open({ id: PANE, title: titleOf(path) })
    // Its tree starts at its top. With no path typed it is the one on screen, and stays put.
    if (isFolder && asked) treeToTop($, request)
    if ((where.line !== undefined || where.anchor) && (await isOnScreen($, path))) {
      const missed = await openAt($, path, where, false)
      if (missed) return { text: missed }
    }

    const why = opened.isPlaced ? '' : ` Not drawn yet: ${(opened as { reason?: string }).reason ?? 'no reason given'}.`

    const at = where.line ? ` at line ${where.line}` : where.anchor ? ` at "${where.anchor}"` : ''
    return { text: `Showing ${showPath(path)}${at} ${place}${why}` }
  })

  // The ring that the person moves takes the window along.
  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') {
      personMoved('ring')
      // The person moved on from the bookmark list: it closes, as a menu does.
      if (!isInBookmarkList(e.element)) await closeList($)
    }
    return next(e)
  })

  // The person's own close. A plugin may not hear of those it makes itself: those go through `closePane`.
  on('ui.close', { id: PANE }, ($, e, next) => closing(() => next(e)))

  // A table draws only the rows on screen: a scroll moves which ones those are, and the engine's
  // own window stays at its top. Every other page's scroll is the engine's, as it came.
  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') personMoved('scroll')
    const request = landingFor
    const { path } = await read($, viewed)
    const box = tableBox
    const parsed = tables.get(path)?.loaded?.parsed
    const { raw, help } = await read($, overlays)
    if (box?.path !== path || parsed?.kind !== 'table' || raw || help) return next(e)
    // What is on screen, by its length: the rows with the blank Box under them, or without it,
    // where the window only has to go back to the top. Anything else isn't the terminal's table:
    // the page before it, or the same file on another surface.
    const isTable = e.contentRows > TALL_ROWS
    if (!isTable && e.contentRows > e.bodyRows + SPARE_ROWS) return next(e)
    // A plugin's scroll is this one's own, when a table lands. It moves no rows.
    if (isTable && e.origin.kind === 'person') {
      const rows = Math.max(1, e.bodyRows)
      rowsOff = { width: box.width, by: rows - box.guess }
      box.rows = rows
      // Wheel ticks say where the pointer is; summed, they could reach as far as Home and End.
      const isEdge = !e.pointer && Math.abs(e.by) > e.contentRows / 2
      const by = isEdge ? Math.sign(e.by) * parsed.table.rows.length : e.by
      await editTable($, path, box, t => ({ row: t.row + by }), request)
    }
    return next({ ...e, offset: 0 })
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Markdown, Button, Input, Code, Image } = $.ui.resolve(e)
    const drawnFor = landingFor
    const drawing = e.surface === 'terminal' ? ++drawings : 0
    isPaneClosed = false
    const isReplaced = () => drawing > 0 && drawing !== drawings
    const { path, kind } = await read($, viewed)
    const isDir = kind === 'dir'
    if (!path) return <Text dimColor>Nothing to show. Type /view path/to/file</Text>

    const columns = (e.props as { bodyColumns?: number }).bodyColumns ?? e.viewport?.columns ?? 80
    const marks = await read($, bookmarks)
    const pinned = await read($, overlays)
    const find = await read($, finder)
    const isMarked = marks.includes(path)
    const open = (target: string) => openInPane($, target)
    const touched = await read($, recent)
    const isReply = path === REPLY
    const isMemory = path === MEMORY
    const isSessions = path === SESSIONS
    const isStatus = path === STATUS
    const isHistory = isHistoryPage(path)
    const reader = isHistory ? readers.get(path) : undefined
    if (isHistory) await read($, histTick)
    const isMarkdown = !isDir && !isStatus && (isPage(path) || isMarkdownPath(path))
    // Raw: the switch, or this diagram file opened at its code by a line jump or find.
    const isRaw = pinned.raw || pinned.rawFor === path
    const isFormatted = isMarkdown && !isRaw
    // A .mmd / .mermaid file is one diagram: it has the raw / formatted switch, but is not Markdown
    // (no outline, no cards, no change marks).
    const isDiagramFile = !isDir && !isPage(path) && isMermaidPath(path)
    const showsDiagram = isDiagramFile && !isRaw
    const isTableFile = !isDir && !isPage(path) && isTablePath(path)
    const isSvgFile = !isDir && !isPage(path) && isSvgPath(path)
    // Where an SVG can't be drawn it is a file of code, with no switch.
    const isSvgDrawn = isSvgFile && e.surface === 'terminal' && !noPictures() && hasSips
    const showsPicture = !isDir && !isPage(path) && isPicturePath(path) && (!isSvgFile || (isSvgDrawn && !isRaw))
    // Another page, or the raw text, has the place of the document drawn before.
    if (drawing && !isReplaced() && (drawnDoc?.path !== path || isRaw)) drawnDoc = undefined
    // VS Code and the phone draw a Button card as its label alone, which would hide the text:
    // there prose stays Markdown, and the ⧉ text buttons stay.
    const isClickCopy = isClickToCopy && (e.surface === 'terminal' || e.surface === 'desktop')
    const copyPath = (surface: RenderSurface) => copyText($, path, surface, `Copied the path: ${isDir ? titleOf(path) : baseName(path)}`)
    const toggleRaw = () => update($, overlays, o => (o.raw || o.rawFor === path ? { ...o, raw: false, rawFor: '' } : { ...o, raw: true }))
    const toggleList = () => update($, overlays, o => ({ ...o, list: !o.list }))
    const toggleHelp = () => update($, overlays, o => ({ ...o, help: !o.help }))
    const toggleOutline = () => (isFormatted ? update($, overlays, o => ({ ...o, outline: !o.outline })) : undefined)
    const toggleMark = () => (isPage(path) ? undefined : toggleBookmark($, path))
    const jump = (key: string, block: 'start' | 'center') => scrollTo($, { key }, block)
    const isFull = (e.props as { placement?: string }).placement === 'full'
    // What the tree and the keys through it open stays in the seat the pane has.
    const seat: Seat = isFull ? { placement: 'full' } : {}
    // ❝ shows Claude's latest reply, and from there goes back to the file before.
    const toggleReply = () => (isReply ? step($, 'back', seat, false) : openReply($, ''))
    // A click on ⌕ leaves the keyboard with the prompt: ask for it, then put it in the field.
    const openFind = async () => {
      // Find marks lines, which a diagram has none of: show the code.
      if (isDiagramFile) await update($, overlays, o => ({ ...o, rawFor: path }))
      await update($, finder, f => ({ ...f, isOpen: true }))
      await openPane($, path, { ...seat, focus: true }).catch(() => undefined)
      const moved = await $.ui.focus({ requestId: PANE, key: 'find-input' }).catch(() => ({ deny: 'failed' }))
      if ('deny' in moved && moved.deny !== undefined) $.ui.toast('Click the find field to type in it')
    }
    // f: the whole window for reading, and back. Esc leaves it too.
    const toggleFull = () => $.ui.open({ id: PANE, title: titleOf(path), ...(isFull ? {} : { placement: 'full' as const, focus: true as const }) })
    const toggleFind = () => (find.isOpen ? update($, finder, f => ({ ...f, isOpen: false })) : openFind())
    // Text for the prompt box, at the cursor, for the person to finish and send.
    const ask = async (text: string) => {
      const filled = await $.prompt.fill({ text, mode: 'insert' }).catch(() => ({ isFilled: false }))
      $.ui.toast(filled.isFilled ? 'Added to your prompt. Esc goes back to it.' : 'Could not reach the prompt box')
    }
    // Top row: the bookmark icon (a click opens the list, another closes it), back and forward,
    // outline and find, then star, key hint and close at the right. Symbols are one cell
    // tall in a terminal, so each button is padded and shaded to give the pointer something to hit.
    // Any other button of the top row closes the bookmark list as it does its own work: a click gives
    // the pane no focus, so the focus hook never hears it.
    const chip = (key: string, symbol: string, onPress: () => unknown, isOff = false) => (
      <Box key={`chip-${key}`} backgroundColor="userMessageBackground">
        <Button key={key} plain dimColor={isOff} label={`  ${symbol}  `}
          onPress={isInBookmarkList(key) || !pinned.list ? onPress : () => Promise.all([closeList($), onPress()])} />
      </Box>
    )
    // In the reply view: every reply, which one shows, and its text.
    const replies = isReply ? await loadReplies($) : []
    const wanted = isReply ? (await read($, replyAt)).uuid : ''
    const shown = !isReply ? -1 : wanted ? replies.findIndex(r => r.uuid === wanted) : replies.length - 1
    const replyIndex = shown < 0 ? replies.length - 1 : shown
    const replyText = replies[replyIndex]?.text ?? ''
    const toReply = (k: number) => { const r = replies[k]; return r ? update($, replyAt, () => ({ uuid: k === replies.length - 1 ? '' : r.uuid })) : undefined }
    const steps = await read($, trail)
    const goBack = () => step($, 'back', seat)
    const goForward = () => step($, 'forward', seat)
    // The buttons have the first row to themselves; the path gets the whole of the second.
    const header = (
      <Box flexDirection="column">
      <Box key="toolbar" flexDirection="row" justifyContent="space-between">
        <Box flexDirection="row">
          <Box key="bm-icon">{chip('bookmarks', '🔖', toggleList)}</Box>
          <Text> </Text>
          {chip('back', '←', goBack, steps.back.length === 0)}
          <Text> </Text>
          {chip('forward', '→', goForward, steps.forward.length === 0)}
          <Text> </Text>
          {isFormatted && chip('outline', '≡', toggleOutline)}
          {isFormatted && <Text> </Text>}
          {!showsPicture && !isStatus && chip('find', '⌕', toggleFind)}
          {!showsPicture && !isStatus && <Text> </Text>}
          {chip('reply', '❝', toggleReply)}
        </Box>
        <Box flexDirection="row">
          {!isPage(path) && chip('bookmark', isMarked ? '★' : '☆', toggleMark)}
          {!isPage(path) && <Text> </Text>}
          {chip('help', '?', toggleHelp)}
          <Text> </Text>
          {chip('close-chip', '✕', () => closePane($))}
        </Box>
      </Box>
      {isMemory ? (
        <Box key="path" flexDirection="row" paddingX={1}>
          <Text dimColor>Instruction files: CLAUDE.md, memory and their imports</Text>
        </Box>
      ) : isSessions ? (
        <Box key="path" flexDirection="row" paddingX={1}>
          <Text dimColor>Sessions of this project, and the days each has left before cleanup</Text>
        </Box>
      ) : isStatus ? (
        <Box key="path" flexDirection="row" paddingX={1}>
          <Text dimColor>What Claude needs from you, and where things are</Text>
        </Box>
      ) : isHistory ? (
        <Box key="path" flexDirection="row" paddingX={1}>
          <Text dimColor>{path === HISTORY ? 'This session as it was, what compaction hid included' : `Session: ${titleOf(path)}`}</Text>
        </Box>
      ) : isReply ? (
        <Box key="path" flexDirection="row" justifyContent="space-between" paddingX={1}>
          <Box flexDirection="row" columnGap={2}>
            <Button key="reply-prev" plain dimColor={replyIndex <= 0} label="‹" onPress={() => toReply(replyIndex - 1)} />
            <Text dimColor>{replies.length === 0 ? 'No reply yet' : `Claude's reply ${replyIndex + 1} of ${replies.length}${replyIndex === replies.length - 1 ? ' (latest)' : ''}`}</Text>
            <Button key="reply-next" plain dimColor={replyIndex >= replies.length - 1} label="›" onPress={() => toReply(replyIndex + 1)} />
          </Box>
          <Box flexDirection="row" columnGap={2}>
            {!isClickCopy && <Button key="reply-text" plain dimColor label="⧉ text" onPress={press => copyText($, asText(replyText), press.surface, 'Copied the reply as plain text')} />}
            <Button key="reply-md" plain dimColor label="⧉ md" onPress={press => copyText($, replyText, press.surface, 'Copied the reply as Markdown')} />
          </Box>
        </Box>
      ) : (
      <Box key="path" flexDirection="row" justifyContent="space-between" paddingX={1}>
        <Button key="copy-path" plain dimColor label={isDir ? cutLeft(oneLine(showPath(path)).replace(/\/?$/, '/'), columns - 4) : cutLeft(showPath(path), columns - 26)} onPress={press => copyPath(press.surface)} />
        {!isDir && (
          <Box flexDirection="row" columnGap={2}>
            <Button key="ask-file" plain dimColor label="@ ask" onPress={() => ask(`${path} `)} />
            {(isMarkdown || isDiagramFile || isTableFile || isSvgDrawn) && <Button key="raw" plain dimColor label={isRaw ? 'formatted' : 'raw'} onPress={toggleRaw} />}
          </Box>
        )}
      </Box>
      )}
      </Box>
    )
    const labels = bookmarkLabels(marks, 40).map((l, k) => (marks[k] === homeDir ? '~' : l)).map((l, k) => (k < 9 ? l : `   ${l}`))
    // The list is drawn over the document, and only the cells it writes cover what is
    // under it: so every row is padded with spaces to one width, instead of Box padding.
    const EMPTY = `No bookmarks yet: ☆ or b adds this ${isDir ? 'folder' : 'file'}.`
    // Below the bookmarks, what Claude touched, the changed ones marked.
    const names = bookmarkLabels(touched.map(f => f.path), 38)
    const touchedLabels = touched.map((f, k) => `${f.isWrite ? '✎ ' : '  '}${names[k] ?? baseName(f.path)}`)
    const TOUCHED = 'Claude touched'
    const inner = Math.max(
      EMPTY.length * (marks.length === 0 ? 1 : 0),
      TOUCHED.length * (touched.length > 0 ? 1 : 0),
      ...labels.map(l => l.length + 3),
      ...touchedLabels.map(l => l.length + 2),
    )
    const list = (
      <Box key="bm-list" position="absolute" top={1} left={0} flexDirection="column"
        borderStyle="round" borderDimColor
        display={pinned.list ? 'flex' : 'none'}>
        {marks.length === 0 && <Text dimColor>{` ${EMPTY.padEnd(inner - 2)} `}</Text>}
        {marks.map((p, k) => (
          <Box key={`bmrow:${p}`} flexDirection="row">
            <Text> </Text>
            <Button key={`bm:${p}`} plain dimColor={p !== path} hover={{ bold: true }}
              hotkey={k < 9 ? String(k + 1) : undefined}
              label={(labels[k] ?? baseName(p)).padEnd(inner - 3)} onPress={() => open(p)} />
            <Text> </Text>
          </Box>
        ))}
        {touched.length > 0 && <Text dimColor>{` ${TOUCHED}`.padEnd(inner)}</Text>}
        {touched.map((f, k) => (
          <Box key={`recentrow:${f.path}`} flexDirection="row">
            <Text> </Text>
            <Button key={`recent:${f.path}`} plain dimColor={f.path !== path} hover={{ bold: true }}
              label={(touchedLabels[k] ?? baseName(f.path)).padEnd(inner - 2)} onPress={() => open(f.path)} />
            <Text> </Text>
          </Box>
        ))}
      </Box>
    )
    const help = pinned.help
      ? <Box borderStyle="round" borderDimColor paddingX={1} marginTop={1}><Markdown key="help-list" text={KEYS} /></Box>
      : null

    // A table's current hit is the cell it has marked: another text has none yet.
    const forgetHit = async () => {
      if (((await read($, tableAt)).mark?.col ?? -1) < 0) return
      await update($, tableAt, t => (t.mark && t.mark.col >= 0 ? { ...t, mark: null } : t))
    }
    // Enter empties the field, so the count says what it counts.
    const countText = (total: number, at: number, unit: string) => !find.query.trim() ? ''
      : total === 0 ? 'none'
      : at < 0 ? `${total} ${unit}${total === 1 ? '' : 's'}`
      : `"${preview(find.query)}" ${at + 1}/${total}`
    const findArrows = (move: (by: number) => Promise<void>) => [
      <Button key="find-prev" plain label=" ↑ " onPress={() => move(-1)} />,
      <Button key="find-next" plain label=" ↓ " onPress={() => move(1)} />,
    ]
    const findKeys = (move: (by: number) => Promise<void>) => [
      <Button key="key-find-next" plain hotkey="n" label="next match" onPress={() => move(1)} />,
      <Button key="key-find-prev" plain hotkey="p" label="previous match" onPress={() => move(-1)} />,
    ]
    // The bar for a file's text and for a tree's names. `arrows`: the buttons between matches.
    const drawFind = (placeholder: string, count: string, submitLabel: string, onSubmit: (text: string) => void, arrows: RenderChildren = null) => find.isOpen ? (
      <Box key="findbar" flexDirection="row" marginTop={1} paddingX={1}>
        <Box flexGrow={1}>
          <Input key="find-input" label="find" placeholder={placeholder} value={find.query}
            autoFocus submitLabel={submitLabel}
            onInput={v => {
              if (isTableFile) void forgetHit()
              void update($, finder, f => ({ ...f, query: v, at: -1 }))
            }}
            onSubmit={onSubmit} />
        </Box>
        <Text dimColor>{` ${count} `}</Text>
        {arrows}
        <Button key="find-close" plain dimColor label=" ✕ " onPress={toggleFind} />
      </Box>
    ) : null

    // The keys, on hidden twins of the controls: a Button drawn with a hotkey shows it
    // ("b: ☆"), which crowds the top row. These work on files and folders alike.
    // `moveKeys` are all that a page with nothing to read has.
    const moveKeys = [
      <Button key="key-back" plain hotkey="[" label="back" onPress={goBack} />,
      <Button key="key-forward" plain hotkey="]" label="forward" onPress={goForward} />,
      !isPage(path) && <Button key="key-up" plain hotkey="-" label="up to the folder" onPress={() => goUp($, seat)} />,
      !isPage(path) && !isDir && <Button key="key-next-file" plain hotkey="." label="next file" onPress={() => stepInFolder($, 1, seat)} />,
      !isPage(path) && !isDir && <Button key="key-prev-file" plain hotkey="," label="previous file" onPress={() => stepInFolder($, -1, seat)} />,
      <Button key="key-status" plain hotkey="s" label="status page" onPress={() => (isStatus ? step($, 'back', seat, false) : openStatus($))} />,
      <Button key="close" plain hotkey="q" label="close" onPress={() => closePane($)} />,
    ]
    const sharedKeys = [
      <Button key="key-bookmark" plain hotkey="b" label="bookmark" onPress={toggleMark} />,
      <Button key="key-bookmarks" plain hotkey="l" label="bookmarks" onPress={toggleList} />,
      <Button key="key-help" plain hotkey="?" label="keys" onPress={toggleHelp} />,
      <Button key="key-copy-path" plain hotkey="c" label="copy path" onPress={press => copyPath(press.surface)} />,
      !showsPicture && !isStatus && <Button key="key-find" plain hotkey="/" label="find" onPress={openFind} />,
      <Button key="key-full" plain hotkey="f" label="full window" onPress={toggleFull} />,
      ...moveKeys,
    ]
    const rawKey = <Button key="key-raw" plain hotkey="r" label="raw" onPress={toggleRaw} />

    // A folder: its tree, drawn from the listings there are. What is missing is asked for
    // and lands in a later drawing.
    const treePage = async () => {
      await read($, treeTick)
      const { showHidden, roots } = await read($, trees)
      const state = roots[path] ?? NEW_TREE
      const width = Math.max(20, columns - 4)
      // A folder not listed yet, or that can't be, says so: there is nothing to filter.
      const query = find.isOpen && listings.get(path)?.status === 'ok' ? find.query : ''
      const isFiltered = query.trim() !== ''
      const treeFor = (query: string) => buildTree(path, state, listings, { showHidden, query, width })
      const tree = treeFor(query)
      askListings($, [...new Set(tree.rows.filter(r => r.type === 'note').map(r => r.path))].filter(dir => !listings.has(dir)))
      const searched = reachable(path, state.open, listings, showHidden)
      const changeTree = (change: (state: TreeState) => TreeState) => editTree($, path, change)
      // A click leaves the keyboard with the prompt: ask for it, so that the keys work next.
      // `key`: the row to put the ring on.
      const takeKeys = async (key?: string) => {
        if (!(await isOnScreen($, path))) return
        await openPane($, path, { ...seat, focus: true }).catch(() => undefined)
        if (key) await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
      }
      const toggle = async (dir: string) => {
        forgetFailed(dir)
        // The filter opens and closes the folders it looks through by itself. A click on
        // another one has it looked through too.
        if (isFiltered) {
          if (!searched.has(dir)) {
            await changeTree(t => ({ ...t, open: [...new Set([...t.open, dir])] }))
            if (!listings.has(dir)) void listFolder($, dir)
          }
        } else await changeTree(t => ({ ...t, open: t.open.includes(dir) ? t.open.filter(p => p !== dir) : [...t.open, dir] }))
        await takeKeys(`t:${dir}`)
      }
      const openFile = async (file: string) => {
        await changeTree(t => ({ ...t, at: file }))
        await openInPane($, file, {}, { ...seat, focus: true }, true)
        // It could not be opened: the tree is still here.
        await takeKeys()
      }
      const openMatch = (text: string) => {
        const file = firstMatch(treeFor(text), text)
        // Enter empties the field on screen: with no file to open, the filter goes with it.
        const done = file ? openFile(file) : update($, finder, f => ({ ...f, query: '', at: -1 }))
        Promise.resolve(done).catch(() => {})
      }
      const touchedPaths = new Set(touched.map(f => f.path))
      // No keys on the Boxes: theirs count towards the drawing's characters (a Button's do not).
      const drawRow = (row: Row) => {
        const indent = ' '.repeat(treeIndent(row.depth, width))
        if (row.type === 'note') return <Text dimColor wrap="truncate-end">{indent + row.text}</Text>
        if (row.type === 'more') {
          // The ring stays off this button: it moves 300 rows down, and the page would follow.
          const addPage = async () => {
            await changeTree(t => ({ ...t, more: { ...t.more, [row.path]: (t.more[row.path] ?? 0) + 1 } }))
            await takeKeys()
          }
          return <Button key={`more:${row.path}`} plain dimColor label={indent + moreText(row.left)} onPress={addPage} />
        }
        const tail = row.type === 'dead' ? (row.why ? ` ${row.why}` : '')
          : row.type === 'file' ? sizeText(row.size)
          : row.count === undefined ? '' : ` ${row.count}`
        const mark = row.type === 'dir' ? (row.isOpen ? '▾ ' : '▸ ') : touchedPaths.has(row.path) ? '✎ ' : '  '
        const end = `${row.type === 'dir' ? '/' : ''}${row.type !== 'dead' && row.isLink ? ' ↪' : ''}`
        const name = cutCells(oneLine(clean(row.name)), Math.max(4, width - indent.length - mark.length - end.length - tail.length))
        const label = indent + mark + name + end
        if (row.type === 'dead') return <Text dimColor wrap="truncate-end">{label + tail}</Text>
        const press = () => (row.type === 'dir' ? toggle(row.path) : openFile(row.path))
        return (
          <Box flexDirection="row" justifyContent="space-between">
            {row.path === state.at
              // The one row drawn twice, as its label and in bold: VS Code and the phone draw the label.
              ? <Button key={`t:${row.path}`} plain label={label} onPress={press}><Text bold>{label}</Text></Button>
              : <Button key={`t:${row.path}`} plain label={label} onPress={press} />}
            {tail && <Text dimColor>{tail}</Text>}
          </Box>
        )
      }
      return (
        <Box flexDirection="column">
          {header}
          {help}
          {drawFind('name in this folder', `searching ${searched.size} listed folders`, 'open', openMatch)}
          <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingX={1} marginTop={1}>
            {isFiltered && tree.rows.length === 0 ? <Text dimColor>no names match</Text> : tree.rows.map(drawRow)}
          </Box>
          <Box key="footer" flexDirection="column">
            <Text dimColor>{`${tree.folders} folders · ${tree.files} files shown${isFiltered ? '' : ` · ${tree.hidden} hidden`}`}</Text>
          </Box>
          <Box display="none">
            {sharedKeys}
            <Button key="key-hidden" plain hotkey="h" label="hidden entries" onPress={() => update($, trees, t => ({ ...t, showHidden: !t.showHidden }))} />
          </Box>
          {list}
        </Box>
      )
    }
    if (isDir) return treePage()

    // What Claude needs, under the lines that stay in view: those are above the part that scrolls.
    const statusPage = async () => {
      const page = await read($, status)
      const repos = await read($, statusRepos)
      const unfolded = await read($, statusOpen)
      const works = await read($, isWorking)
      await read($, statusMinute)
      const { top, rest } = splitStatus(page)
      const width = Math.max(20, columns - 2)
      const down = (text: string, isNeed: boolean) => editStatus($, was => takeDown(was, text, isNeed))
      // A long line wraps beside its buttons, which keep their place at the right.
      const drawLine = (id: string, mark: string, text: string, isNeed: boolean) => (
        <Box key={id} flexDirection="row" columnGap={2}>
          <Box flexDirection="row" flexGrow={1} flexShrink={1}>
            <Text color={isNeed ? 'warning' : undefined}>{mark}</Text>
            <Box flexShrink={1}><Text bold={isNeed} wrap="wrap">{text}</Text></Box>
          </Box>
          {isNeed && <Box flexShrink={0}><Button key={`${id}:answer`} plain dimColor hover={{ bold: true }} label="answer" onPress={() => ask(`About "${text}": `)} /></Box>}
          <Box flexShrink={0}><Button key={`${id}:done`} plain dimColor hover={{ bold: true }} label={isNeed ? ' ✓ ' : ' ✕ '} onPress={() => down(text, isNeed)} /></Box>
        </Box>
      )
      const fold = (name: string) => update($, statusOpen, open => (open.includes(name) ? open.filter(n => n !== name) : [...open, name]))
      const LABEL = 13
      const name = (label: string) => `${cutCells(label, LABEL - 2)}${' '.repeat(Math.max(2, LABEL - Math.min(LABEL - 2, label.length)))}`
      const row = (id: string, label: string, text: string, onPress: (press: { surface: RenderSurface }) => unknown) => (
        <Box key={id} flexDirection="row">
          <Text dimColor>{` ${name(label)}`}</Text>
          <Button key={`${id}:open`} plain hover={{ bold: true }} label={cutCells(text, Math.max(8, width - LABEL - 2))} onPress={onPress} />
        </Box>
      )
      const goPlace = async (target: string, surface: RenderSurface) => {
        if (isWeb(target)) return copyText($, target, surface, 'Copied the link')
        const cwd = isRelative(target) ? await $.session.cwd() : '/'
        const whole = resolvePath(target, cwd, homeDir)
        // A name may end like a line number.
        if (await $.fs.exists(whole).catch(() => false)) return openInPane($, whole, {}, seat)
        const { path, ...where } = splitTarget(target)
        return openInPane($, resolvePath(path, cwd, homeDir), where, seat)
      }
      const files = (id: string, label: string, paths: string[]) => {
        if (!paths.length) return null
        const isOpen = unfolded.includes(id)
        const names = bookmarkLabels(paths, Math.max(10, width - 8))
        return (
          <Box key={id} flexDirection="column">
            {row(`${id}-fold`, label, `${paths.length} file${paths.length === 1 ? '' : 's'} ${isOpen ? '▾' : '▸'}`, () => fold(id))}
            {isOpen && paths.map((p, k) => <Button key={`${id}:${p}`} plain hover={{ bold: true }} label={`     ↗ ${names[k] ?? baseName(p)}`} onPress={() => open(p)} />)}
          </Box>
        )
      }
      const NEEDS_SHOWN = 7
      const isAll = unfolded.includes('needs')
      const shownNeeds = isAll ? rest : rest.slice(0, NEEDS_SHOWN)
      const hasWhere = repos.length + page.places.length + page.written.length > 0
      const now = works ? page.now || 'working' : page.needs.length ? 'waiting for you' : 'not working right now'
      return (
        <Box flexDirection="column">
          {header}
          {help}
          {(top.length > 0 || page.progress) && (
            <Box key="sticky" flexDirection="column" paddingX={1} marginTop={1}>
              {page.progress && (
                <Box flexDirection="row" columnGap={2}>
                  <Box flexGrow={1} flexShrink={1}><Text key="progress" color="success" wrap="truncate-end">{progressText(page.progress, Math.max(8, Math.min(40, width - 34)), Date.now())}</Text></Box>
                  <Box flexShrink={0}><Button key="progress:done" plain dimColor hover={{ bold: true }} label=" ✕ " onPress={() => editStatus($, clearBar)} /></Box>
                </Box>
              )}
              {top.map((l, k) => drawLine(`top${k}`, l.isNeed ? '● ' : '📌 ', l.text, l.isNeed))}
              <Text dimColor>{'─'.repeat(width)}</Text>
            </Box>
          )}
          <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingX={1} marginTop={top.length || page.progress ? 0 : 1}>
            <Text bold color="claude">{`NEEDS YOU (${page.needs.length})`}</Text>
            {page.needs.length === 0 && <Text dimColor> Nothing right now.</Text>}
            {rest.length === 0 && page.needs.length > 0 && <Text dimColor> Only what is above.</Text>}
            {shownNeeds.map((n, k) => drawLine(`need${k}`, ' ● ', n.text, true))}
            {rest.length > NEEDS_SHOWN && <Button key="needs-more" plain dimColor label={isAll ? ' show fewer' : ` … ${rest.length - NEEDS_SHOWN} more`} onPress={() => fold('needs')} />}
            <Text> </Text>
            <Text bold color="suggestion">WHERE THINGS ARE</Text>
            {!hasWhere && <Text dimColor> Nothing yet.</Text>}
            {repos.map((r, k) => row(`repo${k}`, k ? '' : 'Code', `${oneLine(clean(baseName(r.root)))} · ${oneLine(clean(r.branch))}${r.changed === undefined ? ' · changes not counted' : r.changed ? ` · ${r.changed} not committed` : ''}`, () => open(r.root)))}
            {page.places.map((p, k) => row(`place${k}`, p.label, isWeb(p.target) ? p.target.replace(/^https?:\/\//i, '') : cutLeft(oneLine(showPath(p.target)), Math.max(8, width - LABEL - 2)), press => goPlace(p.target, press.surface)))}
            {files('docs', 'Docs', page.written.filter(isMarkdownPath))}
            {files('changed', 'Files', page.written.filter(p => !isMarkdownPath(p)))}
          </Box>
          <Box key="footer"><Text dimColor wrap="truncate-end">{` now: ${now}`}</Text></Box>
          <Box display="none">{sharedKeys}</Box>
          {list}
        </Box>
      )
    }
    if (isStatus) return statusPage()

    // A picture file, fitted to the rows and columns there are. It is prepared outside the drawing.
    const picturePage = async () => {
      const look = await lookAtPicture($, path, path, isReplaced)
      const { from } = look
      let { picture } = look
      const when = from && (await modifiedAt($, from.mtimeMs))
      // The date can take longer than the picture.
      const landed = picture.state === 'pending' ? pictures.get(path) : undefined
      if (landed && from && isSameVersion(landed, from)) {
        drawnWithout.delete(path)
        picture = landed.picture
      }
      const isTerminal = e.surface === 'terminal'
      const dims = picture.state === 'ready' ? `${picture.size.width} × ${picture.size.height} · ` : ''
      const facts = from && <Text dimColor wrap="truncate-end">{`${dims}${formatName(path)} · ${formatSize(from.size)} · modified ${when}`}</Text>
      const drawPicture = async ({ file, generation, size }: Extract<Picture, { state: 'ready' }>) => {
        // Each time: it changes with the terminal's font.
        const { value: cell } = await $.state.get({ plugin: 'engine', key: 'cellPixels' })
        // The lines that aren't the picture's: the top row and the path, a blank line, the footer.
        const { bodyRows = 0 } = (e.props as { scroll?: { bodyRows?: number } }).scroll ?? {}
        const box = fitCells(size, { columns: columns - 4, rows: (bodyRows || 24) - 4 }, cell ?? { width: 8, height: 16 })
        return (
          <Box key="picture-box" flexDirection="column" flexGrow={1} alignItems="center" justifyContent="center">
            <Image key="picture" source={{ file, format: 'png', generation }} columns={box.columns} rows={box.rows}
              alt={`${baseName(path)} · ${size.width} × ${size.height} · pictures can't show here`} />
          </Box>
        )
      }
      const elsewhere = <Text dimColor>Pictures show only in the terminal</Text>
      const without = noPictures()
      const content = without && from ? (isTerminal ? <Text dimColor>{without}</Text> : elsewhere)
        : picture.state === 'pending' ? <Text dimColor>loading picture…</Text>
        : picture.state === 'failed' ? <Text color="warning">{`Couldn't show this picture: ${picture.reason}`}</Text>
        : isTerminal ? await drawPicture(picture)
        : elsewhere
      return (
        <Box flexDirection="column">
          {header}
          <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingX={1} marginTop={1}>
            {help ?? (isTerminal ? content : [facts, content])}
          </Box>
          {isTerminal && facts && <Box key="footer" flexDirection="column">{facts}</Box>}
          <Box display="none">{sharedKeys}{isSvgFile && rawKey}</Box>
          {list}
        </Box>
      )
    }
    if (showsPicture) return picturePage()

    const binary = <Text dimColor>{showPath(path)}: a binary file (an archive, a video or the like); the pane shows text only.</Text>
    const bare = (content: RenderChildren) => (
      <Box flexDirection="column">
        {header}
        {help}
        <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingX={1} marginTop={1}>{content}</Box>
        {!isPage(path) && <Box display="none">{moveKeys}</Box>}
        {list}
      </Box>
    )
    const missing = <Text dimColor>File not found: {showPath(path)}</Text>
    if (!isPage(path) && BINARY_EXT.test(path)) return bare(binary)

    // A .csv or .tsv file: its rows in lined-up columns, one line each. The terminal gets the rows
    // on screen alone, under a header that stays, and `ui.scroll` moves them; elsewhere the whole
    // page scrolls, so it gets the first rows and a button for more.
    const tablePage = async ({ size, mtimeMs, isWhole }: Loaded, table: Table | undefined, request: number) => {
      const facts = `${formatSize(size)} · modified ${await modifiedAt($, mtimeMs)}`
      if (!table) {
        const findBar = drawFind('text in this file', countText(0, -1, 'cell'), 'next', () => {}, findArrows(async () => {}))
        return (
          <Box flexDirection="column">
            {header}
            {findBar}
            <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingX={1} marginTop={1}>{help ?? <Text dimColor>This file is empty</Text>}</Box>
            <Box key="footer" flexDirection="column"><Text dimColor>{facts}</Text></Box>
            <Box display="none">{sharedKeys}{rawKey}</Box>
            {list}
          </Box>
        )
      }
      const isTerminal = e.surface === 'terminal'
      const room = Math.max(1, columns - 4)
      const saved = await read($, tableAt)
      const { columns: cols, last } = fitOf(table, room)
      const total = table.rows.length
      const stands = saved.path === path ? saved : tableStart(path)
      const col = within(stands.col, 1, last)
      const slots = layout(cols, col, room)
      const widthOfLine = (slots: Slot[]) => slots.reduce((a, s) => a + s.width, 0) + 3 * (slots.length - 1)
      const lineWidth = widthOfLine(slots)

      // ‹ cols 2–5 of 11 ›, when some column isn't fully on screen. (The first always is.)
      const a = (slots[1]?.col ?? 0) + 1
      const b = (slots.at(-1)?.col ?? 0) + 1
      const colsText = `cols ${a}–${b} of ${cols.length}`
      const hasMoreCols = slots.length > 1 && (slots.length < cols.length || slots.some(s => s.isCut))
      const isBeside = lineWidth + 2 + colsText.length + 4 <= room
      const moveCols = (by: number) => editTable($, path, box, t => ({ col: t.col + by }))
      const controls = hasMoreCols ? (
        <Box key="cols" flexDirection="row" flexShrink={0}>
          <Button key="cols-prev" plain dimColor={col <= 1} label="‹ " onPress={() => moveCols(-1)} />
          <Text dimColor>{colsText}</Text>
          <Button key="cols-next" plain dimColor={col >= last} label=" ›" onPress={() => moveCols(1)} />
        </Box>
      ) : null

      // The lines that aren't rows: the top row and the path, the find bar, a blank line, the
      // controls, the header and its rule, and two in the footer.
      const outside = 7 + (find.isOpen ? 2 : 0) + (controls && !isBeside ? 1 : 0)
      const { offset = 0, bodyRows = 0 } = (e.props as { scroll?: { offset?: number; bodyRows?: number } }).scroll ?? {}
      const guess = (bodyRows || 24) - outside
      const visible = Math.max(1, guess + (rowsOff.width === columns ? rowsOff.by : 0))
      const box = isTerminal ? { room, rows: visible } : { room }
      // The engine's window can be further down when a table is drawn: where the page before, the
      // plain file or the key list left it. The rows would be out of sight, so it is asked back to
      // its top, and this one drawing has nothing under the spare rows for the window to be in.
      // A refusal draws nothing, so it asks no more; the person's next scroll brings it back.
      const isAstray = isTerminal && !help && offset > 0
      // Loading may have taken a while: another page may be the one on screen by now.
      if (isTerminal && (await isOnScreen($, path))) {
        tableBox = { path, room, rows: visible, guess, width: columns }
        if (isAstray) treeToTop($, request)
      }

      // What a drawing holds is limited: in nodes, 3 a cell (5 elsewhere, where a Box sets its
      // width), and in characters, which a cell full of accents has more of than columns.
      const nodesOf = (slots: Slot[]) => slots.length * (isTerminal ? 3 : 5) + 1
      const mostRows = (slots: Slot[]) => Math.min(Math.floor(CARD_NODES / nodesOf(slots)), Math.floor(TABLE_CHARS / widthOfLine(slots)))
      const lineNodes = nodesOf(slots)
      const drawnRows = isTerminal ? visible + SPARE_ROWS : Math.min(stands.shown, total, mostRows(slots))
      const isPressable = lineNodes * drawnRows <= CARD_NODES
      const lineChars = Math.max(lineWidth, Math.floor(TABLE_CHARS / Math.max(1, drawnRows)))
      // What is marked: the cell find has jumped to, and the row of a line jump. Row -1 is the header.
      const hits = find.isOpen ? hitsOf(table, find.query) : []
      const at = hitAt(hits, find.query, stands.mark)
      const hit = hits[at]
      const lineRow = stands.mark?.col === -1 ? stands.mark.row : undefined
      const markedRow = hit ? hit.row : lineRow
      const cellAt = (row: number, c: number) => (row < 0 ? cols[c]?.name : table.rows[row]?.cells[c]) ?? ''
      const textsOf = (row: number): string[] => {
        const texts = slots.map(s => padCell(cellAt(row, s.col), s.width, cols[s.col]?.isNumber ?? false))
        return texts.reduce((n, t) => n + t.length + 3, 0) - 3 <= lineChars ? texts
          : texts.map((t, k) => (t.trim() === '' ? t : padCell('…', slots[k]?.width ?? 1, false)))
      }
      // Each line of the table leaves the pane's left margin itself: there goes the mark of a line
      // jump, and the cells stay whole. Off the terminal the page scrolls to a marked row, by its key.
      const inMargin = (line: RenderChildren, row?: number) => {
        const key = !isTerminal && row !== undefined && row === markedRow ? { key: `row:${row}` } : {}
        return row !== undefined && row === lineRow
          ? <Box {...key} flexDirection="row"><Box width={1} flexShrink={0}><Text color="suggestion">▶</Text></Box>{line}</Box>
          : <Box {...key} flexDirection="row" paddingLeft={1}>{line}</Box>
      }
      // One line: a Button for each cell that says something, Text for what is between them. Each
      // Button copies the cell it was drawn for, whatever has scrolled since.
      const drawLine = (row: number) => {
        const parts: RenderChildren[] = []
        let gap = ''
        const endGap = () => { if (gap) parts.push(<Text dimColor>{gap}</Text>); gap = '' }
        textsOf(row).forEach((text, k) => {
          const slot = slots[k]!
          if (k > 0) gap += ' │ '
          if (text.trim() === '') { gap += text; return }
          endGap()
          const raw = cellAt(row, slot.col)
          const isHit = hit?.row === row && hit.col === slot.col
          const key = `${row < 0 ? 'head' : `cell:${row}`}:${slot.col}`
          const copy = (press: { surface: RenderSurface }) => copyText($, clean(raw), press.surface, `Copied: ${preview(cellText(raw))}`)
          const button = isHit ? <Button key={key} plain label={text} onPress={copy}><Text inverse>{text}</Text></Button>
            : <Button key={key} plain label={text} onPress={copy} />
          // Off the terminal a Button has its own measure: a Box keeps the columns lined up.
          parts.push(isTerminal ? button : <Box width={slot.width} flexShrink={0}>{button}</Box>)
        })
        endGap()
        return inMargin(parts, row)
      }

      // Off the terminal the rows down to a marked one are drawn, as far as one drawing goes, and the
      // page scrolls there.
      const downTo = (t: TableAt, row: number) => Math.max(t.shown, Math.ceil((row + 1) / TABLE_ROWS) * TABLE_ROWS)
      const reveal = async (row: number, col: number, request: number) => {
        if (row < mostRows(layout(cols, col, room))) await scrollTo($, { key: `row:${row}` }, 'center', request)
        else $.ui.toast(`Row ${grouped(row + 1)} is past what this pane can draw; the terminal shows it`)
      }
      // Mark the next hit, or the one before, and bring it on screen. It goes from the one that is
      // current when pressed: quick presses come before the next drawing.
      const moveHit = async (by: number) => {
        const { isOpen, query } = await read($, finder)
        if (!isOpen) return
        const request = landingFor
        let hit: Hit | undefined
        const now = await editTable($, path, box, (t, table) => {
          const hits = hitsOf(table, query)
          const k = hitAt(hits, query, t.mark)
          hit = hits[k < 0 ? (by > 0 ? 0 : hits.length - 1) : (k + by + hits.length) % hits.length]
          if (!hit) return {}
          return {
            mark: { ...hit, query },
            col: firstFor(fitOf(table, room), room, t.col, hit.col),
            ...(hit.row < 0 ? {} : isTerminal ? { row: firstAround(hit.row, visible) } : { row: hit.row, isCentred: true }),
            ...(isTerminal ? {} : { shown: downTo(t, hit.row) }),
            isAwaited: false,
          }
        }, request)
        if (!isTerminal && now && hit) await reveal(hit.row, now.col, request)
      }
      const findBar = drawFind('text in this file', countText(hits.length, at, 'cell'), 'next', () => { void moveHit(1) }, findArrows(moveHit))
      // A jump only said which row. The terminal, once it knows how many show, puts it in the middle;
      // another surface draws down to it and scrolls there. Once each, so that the table stays put
      // when the file or the pane changes.
      if (isTerminal && stands.isCentred && bodyRows > 0) void editTable($, path, box, () => ({}), request).catch(() => {})
      if (!isTerminal && stands.isAwaited) void (async () => {
        let row: number | undefined
        const now = await editTable($, path, box, t => {
          row = t.isAwaited ? t.mark?.row : undefined
          return row === undefined ? {} : { shown: downTo(t, row), isAwaited: false }
        }, request)
        if (now && row !== undefined) await reveal(row, now.col, request)
      })().catch(() => {})

      const head = drawLine(-1)
      const rule = <Text dimColor>{slots.map(s => '─'.repeat(s.width)).join('─┼─')}</Text>
      const noRows = total === 0 ? <Text dimColor>no rows</Text> : null
      const plainLine = (r: number) => inMargin(<Text>{r < total ? textsOf(r).join(' │ ') : ' '}</Text>, r)
      const countRows = (from: number, to: number) =>
        `${total ? `rows ${grouped(from + 1)}–${grouped(to)} of ${grouped(total)}` : '0 rows'}${isWhole ? '' : ` loaded · first 2 MB of ${formatSize(size)}`}`
      // A whole file with no rows has none to count.
      const hasCount = total > 0 || !isWhole
      const keys = (
        <Box display="none">
          {sharedKeys}
          {rawKey}
          {findKeys(moveHit)}
          <Button key="key-cols-prev" plain hotkey="<" label="columns to the left" onPress={() => moveCols(-1)} />
          <Button key="key-cols-next" plain hotkey=">" label="columns to the right" onPress={() => moveCols(1)} />
        </Box>
      )

      if (!isTerminal) {
        const left = total - drawnRows
        const more = `… ${grouped(left)} more rows`
        return (
          <Box flexDirection="column">
            {header}
            {help}
            {findBar}
            <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingRight={1} marginTop={1}>
              {controls && inMargin(controls)}
              <Box mono flexDirection="column">
                {head}
                {inMargin(rule)}
                {noRows && inMargin(noRows)}
                {Array.from({ length: drawnRows }, (_, r) => drawLine(r))}
              </Box>
              {left <= 0 ? null : inMargin(
                drawnRows < stands.shown ? <Text dimColor>{`${more}; the pane is full, the terminal shows them all`}</Text>
                : <Button key="more-rows" plain dimColor label={more} onPress={() => editTable($, path, box, t => ({ shown: t.shown + TABLE_ROWS }))} />)}
            </Box>
            <Box key="footer" flexDirection="column">
              {hasCount && <Text dimColor>{countRows(0, drawnRows)}</Text>}
              <Text dimColor>{facts}</Text>
            </Box>
            {keys}
            {list}
          </Box>
        )
      }
      const { row } = clampTable(stands, table, room, visible)
      // The key list, longer than most panes, takes the rows' place and scrolls as any page does.
      const isRows = !help && total > 0
      const inside = help ?? noRows ?? [
        ...Array.from({ length: drawnRows }, (_, k) =>
          k < visible && row + k < total && (isPressable || row + k === markedRow) ? drawLine(row + k) : plainLine(row + k)),
        !isAstray && <Box height={TALL_ROWS} flexShrink={0} />,
      ]
      // The engine counts the rows left in a line under the Box, and here it is wrong: it knows
      // only of the blank ones. The footer's first line is drawn over it. Its scrollbar, as wrong,
      // shows in the Box's right padding: the rows' Box has none.
      return (
        <Box flexDirection="column">
          {header}
          {findBar}
          <Box key="table-head" flexDirection="column" paddingRight={1} marginTop={1}>
            {!isBeside && controls && <Box flexDirection="row" justifyContent="flex-end">{controls}</Box>}
            {isBeside && controls ? <Box flexDirection="row" justifyContent="space-between">{head}{controls}</Box> : head}
            {inMargin(rule)}
          </Box>
          <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} {...(isRows ? {} : { paddingLeft: 1 })} {...(help ? { paddingRight: 1 } : {})}>{inside}</Box>
          <Box key="footer" flexDirection="column" {...(isRows ? { marginTop: -1 } : {})}>
            {hasCount && !help && <Text dimColor wrap="truncate-end">{countRows(row, Math.min(row + visible, total)).padEnd(columns)}</Text>}
            <Text dimColor wrap="truncate-end">{facts}</Text>
          </Box>
          {keys}
          {list}
        </Box>
      )
    }
    // Why a table file is drawn as its plain text.
    let unclosed: RenderChildren = null
    if (isTableFile && !isRaw) {
      const request = landingFor
      const loaded = await loadTable($, path).catch(() => undefined)
      if (!loaded) return bare(missing)
      const { parsed } = loaded
      if (parsed.kind === 'binary') return bare(binary)
      if (parsed.kind !== 'unclosed') return tablePage(loaded, parsed.kind === 'table' ? parsed.table : undefined, request)
      unclosed = <Text color="warning">{`Couldn't read this as a table: a quote on line ${parsed.line} is never closed`}</Text>
    }
    if (isSessions) {
      const { list, current, period, isDefault } = await loadSessions($)
      const rows = sessionRows(list, period, current, Date.now())
      const banner = sessionsBanner(rows, period, isDefault)
      if (!rows.length) return bare(<Text dimColor>No sessions found for this project.</Text>)
      return bare(
        <Box flexDirection="column">
          {banner && <Text key="sess-banner" color="warning">{clean(banner)}</Text>}
          {rows.map(row => (
            <Button key={`sess:${row.id}`} plain onPress={() => (row.isCurrent ? openHistory($) : openHistory($, row.id))}>
              <Text color={row.isClose ? 'warning' : undefined} dimColor={!row.isClose && !row.isCurrent}>{clean(`↗ ${row.label}`)}</Text>
            </Button>
          ))}
        </Box>,
      )
    }
    let size = 0
    let mtimeMs = 0
    let body = ''
    let historyCut = false
    if (isMemory) {
      const { files, isExact } = await loadMemory($)
      body = memoryPage(files, isExact, homeDir)
      size = Array.from(body).length
    } else if (isHistory) {
      if (!reader) return bare(<Button key="hist-reopen" plain dimColor label="↻ read this session again" onPress={() => openHistory($, sessionIdOf(path))} />)
      const view = historyView(reader)
      body = view.body
      historyCut = view.isCut
      if (!body.trim() && reader.done) {
        return bare(<Text dimColor>{reader.failed ? couldNotRead(reader.failed) : reader.missing ? MISSING : reader.lost ? LOST : NOTHING_YET}</Text>)
      }
      size = Array.from(body).length
    } else if (isReply) {
      if (!replyText) return bare(<Text dimColor>Claude has not replied yet in this session.</Text>)
      body = replyText
      size = Array.from(body).length
    } else try {
      ;({ size, mtimeMs, body } = await readBody($, path))
    } catch {
      return bare(missing)
    }
    if (looksBinary(body)) return bare(binary)
    const isCut = !isPage(path) && size > MAX_BYTES
    // Opened as path:line or path#heading: that line is marked until another file opens.
    const landed = await read($, goto)
    const landing = !isPage(path) && landed.path === path && landed.line >= 0 ? landed.line : undefined
    const landMark = (line: number) => (
      <Text key={`land:${line}`} color="suggestion">{`▶ line ${line + 1}`}</Text>
    )
    const lines = body.split('\n')
    const segs = isFormatted ? segments(body) : []
    const isDiagram = segs.map(isMermaidFence)
    // The local pictures of a document, drawn in the terminal alone.
    const parts: Map<number, DocPart[]> = isFormatted && !isPage(path) ? partsOf(path, body, segs) : new Map()
    const hasPictures = e.surface === 'terminal' && parts.size > 0
    // The block a line is drawn in: its paragraph, table, heading or code block when
    // formatted, its run of RAW_CHUNK lines otherwise.
    const blockOf = (line: number) => blockIndex(isFormatted ? segs : undefined, line)
    const blockKey = (line: number) => `${isFormatted ? 'b' : 'r'}${blockOf(line)}`

    // Find: the lines holding the text, and which one is current (-1 before the first jump).
    const hits = find.isOpen ? findLines(body, find.query) : []
    const at = find.at < 0 || hits.length === 0 ? -1 : find.at % hits.length
    const hitLine = at >= 0 ? hits[at] : undefined
    const moveFind = async (by: number) => {
      if (hits.length === 0) return
      const next = at < 0 ? (by > 0 ? 0 : hits.length - 1) : (at + by + hits.length) % hits.length
      await update($, finder, f => ({ ...f, at: next }))
      const line = hits[next] ?? 0
      await scrollToLine($, blockKey(line), hasPictures ? partKeyAt(parts, blockOf(line), line) : undefined)
    }
    const count = countText(hits.length, at, 'line')
    // How far back a history page has read, since find sees only that.
    const loadedBack = reader?.loadedAt
      ? `loaded back to ${dayOf(new Date(reader.loadedAt))} ${hhmm(new Date(reader.loadedAt))}` : ''
    const findBar = drawFind('text in this file', [count, loadedBack].filter(Boolean).join(' · '), 'next', () => { void moveFind(1) }, findArrows(moveFind))
    const hitMark = (line: number) => {
      const [before, match, after] = around(lineAt(lines, line), find.query, columns - 22)
      return (
        <Box key={`hit:${line}`} flexDirection="row">
          <Text color="warning">{isCut ? '▶ ' : `▶ line ${line + 1}  `}</Text>
          <Text>{before}</Text><Text inverse>{match}</Text><Text>{after}</Text>
        </Box>
      )
    }

    // The keys only a file or a page of text has.
    const keyOnly = (
      <Box display="none">
        {sharedKeys}
        {(!isSvgFile || isSvgDrawn) && rawKey}
        <Button key="key-outline" plain hotkey="o" label="outline" onPress={toggleOutline} />
        {findKeys(moveFind)}
      </Box>
    )

    // Changes since the person last looked, by block.
    const was = isFormatted ? (await read($, seen))[path] : undefined
    const switched = await read($, mermaidCode)
    await read($, mermaidTick)
    const changes = was ? changesSince(was, segs.map(s => fingerprint(s.raw))) : { changed: [], removed: 0 }
    const changed = new Set(changes.changed)
    const nextChange = async () => {
      if (changes.changed.length === 0) return
      const k = ((changeCursor.get(path) ?? -1) + 1) % changes.changed.length
      changeCursor.set(path, k)
      await jump(`b${changes.changed[k] ?? 0}`, 'center')
    }
    const what = [
      changes.changed.length ? `${changes.changed.length} changed` : '',
      changes.removed ? `${changes.removed} removed` : '',
    ].filter(Boolean).join(', ')
    const changeBar = what ? (
      <Box key="changes" flexDirection="row" columnGap={2}>
        <Text color="diffAdded">{`▌ ${what} since you looked`}</Text>
        {changes.changed.length > 0 && <Button key="next-change" plain label="↓ next" onPress={nextChange} />}
        <Button key="seen" plain dimColor label="✓ seen" onPress={() => markSeen($, path, true)} />
      </Box>
    ) : null

    const cutNote = isCut ? <Text dimColor>… showing the last {formatSize(MAX_BYTES)} of {formatSize(size)}</Text> : null
    // Changes as the file does, so it doubles as the cue that the pane just redrew.
    const chars = `${formatCount(body)} characters${isCut ? ' shown' : ''}`
    const when = isPage(path) ? '' : await modifiedAt($, mtimeMs)
    // A long file is only read in part, so its estimate comes from the size of the whole file.
    const tokens = formatTokens(isCut ? size : Array.from(body).length)
    // A history page's file that grew since it was read: ↻ reads it again, at its end.
    const own = reader?.files[0]
    const grew = reader && own ? await $.fs.stat(own).then(st => st.size > reader.fileSize, () => false) : false
    const facts = <Text dimColor>{isPage(path) ? `${chars} · ${tokens}` : `${formatSize(size)} · ${chars} · ${tokens} · modified ${when}`}</Text>
    const footer = (
      <Box key="footer" flexDirection="column">
        {changeBar}
        {grew ? (
          <Box flexDirection="row" columnGap={2}>
            {facts}
            <Button key="hist-refresh" plain label=" ↻ " onPress={() => openHistory($, sessionIdOf(path), true)} />
          </Box>
        ) : facts}
      </Box>
    )
    // At the top of a history page: read further back, or why it cannot.
    const histTop = !reader ? null : (
      <Box key="hist-top" flexDirection="column">
        {reader.failed ? <Text key="hist-failed" dimColor>{couldNotRead(reader.failed)}</Text>
          : reader.missing ? <Text key="hist-missing" dimColor>{MISSING}</Text>
          : reader.lost ? <Text key="hist-lost" dimColor>{LOST}</Text>
          : !reader.done && !historyCut ? <Button key="hist-earlier" plain dimColor label={`↑ earlier (${formatSize(reader.end)} more)`} onPress={() => loadEarlier($, path)} />
          : null}
        {reader.skipped > 0 && <Text key="hist-skipped" dimColor>{skippedNote(reader.skipped)}</Text>}
      </Box>
    )
    // The frame: top row, the key list, outline and find bar when asked, any note, the
    // padded scrolling document, the footer, and the bookmark list drawn over the document.
    const frame = (outline: RenderChildren, content: RenderChildren) => (
      <Box flexDirection="column">
        {header}
        {help}
        {outline}
        {findBar}
        {cutNote}
        {unclosed}
        <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingX={1} marginTop={1}>{histTop}{content}</Box>
        {footer}
        {keyOnly}
        {list}
      </Box>
    )

    if (!isFormatted && !showsDiagram) {
      // Runs of lines, each drawn by the engine's own highlighter with line numbers, so
      // find and path:line can bring any of them into view. A file shown only in part
      // is not numbered: its first line is not the file's.
      const runs: string[] = []
      for (let k = 0; k < lines.length; k += RAW_CHUNK) runs.push(lines.slice(k, k + RAW_CHUNK).join('\n'))
      const hitRun = hitLine === undefined ? -1 : blockOf(hitLine)
      const landRun = landing === undefined ? -1 : blockOf(landing)
      return frame(null, runs.map((run, k) => (
        <Box key={`r${k}`} flexDirection="column">
          {k === landRun && landing !== undefined && landMark(landing)}
          {k === hitRun && hitLine !== undefined && hitMark(hitLine)}
          <Code source={run} {...(isPage(path) ? { language: 'markdown' } : { path })} {...(isCut ? {} : { startLine: k * RAW_CHUNK + 1 })} />
        </Box>
      )))
    }

    // What the document has: the pane less its edge and the padding.
    const width = columns - 4
    const drawTable = (head: string[], rows: string[][], n: number, room: number) => {
      const natural = head.map((h, k) => Math.max(plain(h).length, ...rows.map(r => plain(r[k] ?? '').length)))
      const w = columnWidths(natural, room)
      if (!w) return <Markdown key={`table:${n}`} text={fitTables([`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n'), 0)} />
      const line = '─'.repeat(Math.min(room, w.reduce((a, b) => a + b, 0) + 3 * (w.length - 1)))
      // Terminal selection takes whole screen lines, so a cell that wraps cannot be selected
      // alone. Each body cell is a plain Button instead: a click copies just its text.
      const copyCell = (text: string, surface: RenderSurface) => copyText($, text, surface, `Copied: ${preview(text)}`)
      const row = (r: string[], isHead: boolean, key: string, q: number) => (
        <Box key={key} flexDirection="row">
          {w.map((cw, k) => {
            const raw = r[k] ?? ''
            const text = <Text bold={isHead || /^\*\*.*\*\*$/.test(raw.trim())}>{plain(raw)}</Text>
            return (
              <Box key={`${key}c${k}`} width={cw + (k < w.length - 1 ? 3 : 0)} paddingRight={k < w.length - 1 ? 3 : 0}>
                {isHead || plain(raw).trim() === ''
                  ? text
                  : <Button key={`cell:${n}:${q}:${k}`} plain label={plain(raw)} onPress={press => copyCell(plain(raw), press.surface)}>{text}</Button>}
              </Box>
            )
          })}
        </Box>
      )
      return (
        <Box key={`table:${n}`} flexDirection="column" width={room}>
          {row(head, true, `t${n}h`, -1)}
          <Text dimColor>{line}</Text>
          {rows.map((r, q) => (
            <Box key={`t${n}r${q}`} flexDirection="column">
              {row(r, false, `t${n}r${q}x`, q)}
              {q < rows.length - 1 && <Text dimColor>{line}</Text>}
            </Box>
          ))}
        </Box>
      )
    }

    let blocks = 0
    // A code block gets its own copy button: the code alone, with none of the pane's indent.
    // `copy` off leaves the button to the caller (a diagram's row has its own).
    const drawCode = (text: string, code: string, n: number, copy = true) => {
      const key = `code:${blocks++}`
      return (
        <Box key={`c${n}`} flexDirection="column">
          {copy && (
            <Box flexDirection="row" justifyContent="flex-end">
              <Button key={key} plain dimColor label="⧉ copy" onPress={press => copyText($, code, press.surface, `Copied: ${preview(code.split('\n')[0] ?? '')}`)} />
            </Box>
          )}
          <Markdown text={text} />
        </Box>
      )
    }
    const fileCode = (source: string) => {
      const all = source.split('\n')
      const runs: string[] = []
      for (let k = 0; k < all.length; k += RAW_CHUNK) runs.push(all.slice(k, k + RAW_CHUNK).join('\n'))
      return (
        <Box key="fc" flexDirection="column">
          {runs.map((run, k) => (
            <Box key={`fc${k}`} flexDirection="column">
              <Code source={run} path={path} {...(isCut ? {} : { startLine: k * RAW_CHUNK + 1 })} />
            </Box>
          ))}
        </Box>
      )
    }
    // What the budget pass settled for each ```mermaid block, by segment: the drawing, or why
    // there is none. Two identical diagrams get a state key each (the occurrence counts).
    if (drawnPath !== path || drawnView !== opened) { drawnOnce.clear(); drawnPath = path; drawnView = opened }
    // 'plain': drawn as a plain code block, with no row, once the budget has no room for more.
    const planned = new Map<number | 'file', Drawn | 'pending' | 'plain'>()
    // The engine draws one diagram that is not cached per render; the others say so and wait
    // for the next render (a tick later), so a file of many diagrams never stalls a frame.
    let missed = false
    const attempt = (source: string, id: string, w: number): Drawn | 'pending' => {
      if (!isCached(source, w)) {
        const was = `${id}\u0000${w}`
        if (drawnOnce.has(was)) return { ok: false, reason: DRAWN_BEFORE }
        if (missed) return 'pending'
        missed = true
        if (drawnOnce.size >= DRAWN_MAX) drawnOnce.clear()
        drawnOnce.add(was)
      }
      return drawMermaid(source, w)
    }
    let waiting = false
    const stateKeys = new Map<number, string>()
    // A diagram, or the reason it is not one and its code; switchable ones have the
    // ◇ diagram / ‹› code switch, which a diagram file has no use for.
    // `text` is the fence as written, for the code; without it one is made that the code cannot close.
    // `w`: the columns it may use (2 fewer beside the change bar).
    const drawDiagram = (source: string, n: number | 'file', opts: { stateKey: string; switchable: boolean; text?: string; w: number }) => {
      const view = opts.switchable && switched[opts.stateKey] ? 'code' : 'diagram'
      // The code view never asks the engine; the diagram view asks it later.
      const planOf = planned.get(n)
      const drawn: Drawn | 'pending' = view === 'code' ? { ok: false, reason: '' } : planOf !== undefined && planOf !== 'plain' ? planOf : attempt(source, opts.stateKey, opts.w)
      if (drawn === 'pending') waiting = true
      const kind = drawn !== 'pending' && drawn.kind ? drawn.kind : kindOf(source) ?? 'diagram'
      const note = drawn !== 'pending' && drawn.ok && drawn.note ? ` · ${drawn.note}` : ''
      const mark = '`'.repeat(Math.max(3, ...(source.match(/`+/g) ?? []).map(r => r.length + 1)))
      const fence = opts.text ?? `${mark}mermaid\n${source}\n${mark}`
      const setView = (to: 'code' | 'diagram') => async () => {
        // Switched back to its diagram, a block may be drawn once more.
        if (to === 'diagram') for (const k of drawnOnce) if (k.startsWith(`${opts.stateKey}\u0000`)) drawnOnce.delete(k)
        await update($, mermaidCode, m => {
          const { [opts.stateKey]: _gone, ...rest } = m
          return to === 'code' ? { ...rest, [opts.stateKey]: true as const } : rest
        })
      }
      // A diagram file's code is drawn as a code file is: lines in runs, numbered.
      const codeOf = () => n === 'file' ? fileCode(source) : drawCode(fence, source, n, false)
      const body = view === 'code'
        ? codeOf()
        : drawn === 'pending' ? <Text key={`mmd:${n}`} dimColor>drawing…</Text>
        : drawn.ok
          ? <Box key={`mmd:${n}`} flexDirection="column">{drawn.lines.map(line => <Text wrap="truncate-end">{clean(line)}</Text>)}</Box>
          : (
            <Box key={`mmd:${n}`} flexDirection="column">
              <Text color="warning">{clean(`Couldn't draw this diagram: ${drawn.reason}`)}</Text>
              {codeOf()}
            </Box>
          )
      return (
        <Box key={`m${n}`} flexDirection="column">
          <Box flexDirection="row" columnGap={2}>
            <Text dimColor>{clean(kind + note)}</Text>
            {opts.switchable && <Button key={`mmd-d:${n}`} plain onPress={setView('diagram')}><Text bold={view === 'diagram'} dimColor={view !== 'diagram'}>◇ diagram</Text></Button>}
            {opts.switchable && <Button key={`mmd-c:${n}`} plain onPress={setView('code')}><Text bold={view === 'code'} dimColor={view !== 'code'}>‹› code</Text></Button>}
            <Button key={`mmd-copy:${n}`} plain dimColor label="⧉ copy" onPress={press => copyText($, source, press.surface, 'Copied the diagram source')} />
          </Box>
          {body}
        </Box>
      )
    }
    // A heading, and on hover the section's own buttons: copy it as written, or point
    // Claude at it by file and lines.
    const drawHeading = (seg: Segment & { kind: 'heading' }, n: number) => {
      const source = sourceOf(body, seg.start, sectionEnd(segs, n))
      const last = seg.start + source.split('\n').length
      const title = plain(seg.text)
      const scope = `file-viewer-h${n}`
      return (
        <Box key={`h${n}`} flexDirection="row" justifyContent="space-between" hover={{ scope }}>
          <Text bold color={headingColor(seg.level)} underline={seg.level === 1}>{title}</Text>
          <Box flexDirection="row" columnGap={2} flexShrink={0} display="none" hover={{ scope, display: 'flex' }}>
            <Button key={`sec-copy:${n}`} plain dimColor label="⧉ copy" onPress={press => copyText($, source, press.surface, `Copied the section: ${preview(title)}`)} />
            {!isClickCopy && <Button key={`sec-text:${n}`} plain dimColor label="⧉ text" onPress={press => copyText($, asText(source), press.surface, `Copied the section as plain text: ${preview(title)}`)} />}
            {isHistory
              ? <Button key={`sec-back:${n}`} plain dimColor label="↩ put back" onPress={() => putBack($, source)} />
              : <Button key={`sec-ask:${n}`} plain dimColor label="@ ask"
                onPress={() => ask(isReply ? `About the "${title}" part of your reply: `
                  : isCut ? `${path} (section "${title}") ` : `${path}:${seg.start + 1}-${last} (section "${title}") `)} />}
          </Box>
        </Box>
      )
    }

    // Front matter: a small dim block of its keys and values, not a stray rule and text.
    const drawMeta = (pairs: [string, string][], n: number) => (
      <Box key={`meta${n}`} flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
        {pairs.length === 0 && <Text dimColor>front matter</Text>}
        {pairs.map(([k, v], q) => (
          <Box key={`meta${n}:${q}`} flexDirection="row">
            <Text dimColor bold>{`${k}: `}</Text>
            <Text dimColor>{v}</Text>
          </Box>
        ))}
      </Box>
    )
    // With click to copy, each paragraph, list item and quote is a Button card holding styled
    // Text (a Button cannot hold Markdown); a click copies the block as plain text. What the
    // cards draw is counted so the drawing keeps inside the engine's limits (100,000
    // characters, which Box and Markdown keys count towards, and 20,000 nodes): what the rest
    // of the document draws is charged first, and a block that would not fit is Markdown.
    // The elements inside a card carry no keys, so they add no characters.
    const order = [...segs.keys()]
    if (isHistory) order.reverse()
    const tally = { chars: 0, nodes: 0 }
    // Every block is charged up front, a diagram as the plain code block it can always fall
    // back to, so the diagrams settled first can't spend what the later ones need.
    let charsLeft = MAX_BYTES - segs.reduce((a, seg) => a + segmentChars(seg), 0)
    let nodesLeft = CARD_NODES - segs.reduce((a, seg) => a + segmentNodes(seg), 0)
    // The columns a block may use: 2 fewer beside the change bar.
    const widthAt = (n: number) => (changed.has(n) ? width - 2 : width)
    // Diagrams spend the same budget as the cards, in document order (a history page's is
    // newest first): what is left after the rest of the document, and after the ones before.
    // Each costs what it shows over its up-front charge (a wait costs less than its code); with
    // no room for that, it is plain code.
    {
      const seenSource = new Map<string, number>()
      segs.forEach((seg, n) => {
        if (!isDiagram[n] || seg.kind !== 'code') return
        const at = seenSource.get(seg.code) ?? 0
        seenSource.set(seg.code, at + 1)
        stateKeys.set(n, `${mermaidKey(path, seg.code)}:${at}`)
      })
      // Beyond what it shows, a block's row, three buttons and keys: about this much.
      const rowChars = 120
      const rowNodes = 16
      const full: Drawn = { ok: false, reason: 'the pane is full' }
      for (const n of order) {
        const seg = segs[n]
        if (!seg || !isDiagram[n] || seg.kind !== 'code') continue
        const base = { chars: segmentChars(seg), nodes: segmentNodes(seg) }
        const fits = (c: { chars: number; nodes: number }) =>
          (c.chars <= base.chars || c.chars - base.chars <= charsLeft) && (c.nodes <= base.nodes || c.nodes - base.nodes <= nodesLeft)
        // The code with its row: the code view, or a fallback that says why.
        const withRow = (reason: string) => ({ chars: seg.raw.length + reason.length + 60 + rowChars, nodes: 12 + rowNodes })
        let cost = withRow('')
        if (!switched[stateKeys.get(n) ?? '']) {
          // What is shown is charged: the diagram, the fallback, or a one-line wait.
          // An uncached one that turns out too big costs its draw, and no more; with no room
          // even to say the pane is full, the engine isn't asked.
          const wait = { chars: 24 + rowChars, nodes: 8 + rowNodes }
          const drawn: Drawn | 'pending' = fits(withRow(full.reason)) ? attempt(seg.code, stateKeys.get(n) ?? '', widthAt(n)) : full
          cost = drawn === 'pending' ? wait
            : drawn.ok ? { chars: drawn.lines.join('\n').length + rowChars, nodes: drawn.lines.length + 4 + rowNodes }
            : withRow(drawn.reason)
          planned.set(n, drawn)
          if (!fits(cost)) { planned.set(n, full); cost = withRow(full.reason) }
        }
        if (!fits(cost)) { planned.set(n, 'plain'); cost = base }
        charsLeft -= cost.chars - base.chars
        nodesLeft -= cost.nodes - base.nodes
      }
    }
    const runsOf = (text: string): RenderChildren[] => inlineRuns(clean(text)).map(r => {
      tally.chars += r.text.length
      if (!STYLES.some(s => r[s])) { tally.nodes += 1; return r.text }
      tally.nodes += 2
      return (
        <Text {...(r.bold ? { bold: true } : {})} {...(r.italic ? { italic: true } : {})}
          {...(r.strike ? { strikethrough: true } : {})} {...(r.link ? { underline: true } : {})}
          {...(r.code ? { color: 'permission' as const } : {})}>{r.text}</Text>
      )
    })
    // A paragraph's lines stay lines, as the Markdown element keeps them; a hard break's
    // trailing backslash goes (proseLines, which the copy uses too).
    const drawPara = (lines: string[]) => {
      tally.nodes += 1
      return <Text>{runsOf(proseLines(lines))}</Text>
    }
    // Each line of a quote behind a dim bar; the bar is kept out of the copy.
    const drawQuote = (lines: string[]) => {
      tally.nodes += 1 + 5 * lines.length
      tally.chars += 2 * lines.length
      return (
        <Box flexDirection="column">
          {lines.map(l => (
            <Box flexDirection="row">
              <Box flexShrink={0}><Text dimColor>▎ </Text></Box>
              <Text>{runsOf(quoteLine(l))}</Text>
            </Box>
          ))}
        </Box>
      )
    }
    // A list item: its bullet or number, then its text and sub-items in a column, so a
    // wrapped line and each level sit further in (at most ITEM_DEPTH levels: proseBlocks
    // leaves a deeper list to Markdown).
    const drawItem = (node: ItemNode): RenderChildren => {
      const mark = /^\d/.test(node.marker) ? node.marker : '-'
      const pieces = itemPieces(node)
      tally.nodes += 6
      tally.chars += mark.length + 1
      return (
        <Box flexDirection="row">
          <Box flexShrink={0}><Text>{`${mark} `}</Text></Box>
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            {pieces.map((piece, k) => {
              if (!Array.isArray(piece)) return drawItem(piece)
              const text = drawPara(piece)
              return k > 0 && Array.isArray(pieces[k - 1]) ? <Box marginTop={1}>{text}</Box> : text
            })}
          </Box>
        </Box>
      )
    }
    const drawBlock = (b: Block): RenderChildren =>
      b.kind === 'quote' ? drawQuote(b.lines)
      : b.kind === 'item' ? drawItem(itemTree(b.lines))
      : drawPara(b.lines)
    // Blocks one under another, a line between those a blank line parted in the source.
    const stacked = (blocks: Block[], draw: (b: Block, k: number) => RenderChildren) => blocks.map((b, k) => {
      const drawn = draw(b, k)
      return k > 0 && b.start > (blocks[k - 1]?.end ?? 0) ? <Box marginTop={1}>{drawn}</Box> : drawn
    })
    const card = (key: string, copy: string, content: RenderChildren) => {
      const flat = clean(copy.replace(/\s+/g, ' ').trim())
      if (!flat) return content
      // A short label: with none, the engine makes one of the whole text and counts it twice.
      const label = preview(flat)
      tally.nodes += 2
      tally.chars += label.length
      return (
        <Button key={key} plain label={label} onPress={press => copyText($, copy, press.surface, `Copied: ${preview(flat)}`)}>
          <Box flexDirection="column">{content}</Box>
        </Button>
      )
    }
    // The card, when the drawing has room for what it adds over the Markdown it replaces;
    // undefined when it has not.
    const fit = (raw: string, build: () => RenderChildren): RenderChildren | undefined => {
      if (charsLeft <= 0 || nodesLeft <= 0) return undefined
      const before = { ...tally }
      const drawn = build()
      const chars = tally.chars - before.chars - raw.length
      const nodes = tally.nodes - before.nodes
      if (chars > charsLeft || nodes > nodesLeft) return undefined
      charsLeft -= chars
      nodesLeft -= nodes
      return drawn
    }
    // A paragraph, list or quote; or a GitHub callout drawn as a coloured box with its kind.
    // `n`: the block's number, or a part's of it, for the keys.
    const drawProse = (text: string, n: number | string) => {
      const callout = calloutOf(text)
      if (!callout) {
        if (!isClickCopy) return <Markdown key={`m${n}`} text={text} />
        // From the first block the drawing has no room for, the rest is one Markdown; with
        // room for none (a big table, a long list before it), it draws as in 0.9.0.
        const blocks = proseBlocks(text)
        const cards: RenderChildren[] = []
        for (const [k, b] of blocks.entries()) {
          const drawn = b.kind === 'raw' ? <Markdown key={`raw:${n}:${k}`} text={b.lines.join('\n')} />
            : fit(b.lines.join('\n'), () => card(`blk:${n}:${k}`, blockText(b), drawBlock(b)))
          if (drawn === undefined) break
          cards.push(drawn)
        }
        if (!blocks.slice(0, cards.length).some(b => b.kind !== 'raw')) return <Markdown key={`m${n}`} text={text} />
        const kept = blocks.slice(0, cards.length)
        const rest = cards.length < blocks.length ? text.split('\n').slice(blocks[cards.length]?.start ?? 0).join('\n') : ''
        nodesLeft -= 1 + 2 * kept.length + (rest ? 2 : 0)
        return (
          <Box key={`m${n}`} flexDirection="column">
            {stacked(kept, (_, k) => cards[k])}
            {rest ? <Box marginTop={kept.length && (blocks[kept.length]?.start ?? 0) > (blocks[kept.length - 1]?.end ?? 0) ? 1 : 0}><Markdown key={`rest:${n}`} text={rest} /></Box> : null}
          </Box>
        )
      }
      // The callout's body is one block. One holding what only Markdown draws stays Markdown.
      const inside = callout.body ? proseBlocks(callout.body) : []
      const isCard = isClickCopy && inside.length > 0 && inside.every(b => b.kind !== 'raw')
        && !callout.body.split('\n').some(isNotProse)
      return (
        <Box key={`m${n}`} flexDirection="column" borderStyle="round" borderColor={callout.color} paddingX={1}>
          <Text bold color={callout.color}>{callout.title ? `${callout.label} · ${plain(callout.title)}` : callout.label}</Text>
          {callout.body && (isCard
            ? fit(callout.body, () => card(`blk:${n}:0`, blocksText(inside), stacked(inside, b => drawBlock(b))))
              ?? <Markdown text={callout.body} />
            : <Markdown text={callout.body} />)}
        </Box>
      )
    }

    // The outline: every heading, indented by level, with its section's rough size.
    const heads = segs.flatMap((s, n) => (s.kind === 'heading' ? [{ seg: s, n }] : []))
    const goTo = async (n: number) => {
      await update($, overlays, o => ({ ...o, outline: false }))
      await jump(`b${n}`, 'start')
    }
    // A scroll box inside the pane's own leaves the pane blank, so the outline takes the
    // document's place instead and scrolls as the document does.
    const outline = pinned.outline && isFormatted ? (
      <Box key="outline" flexDirection="column">
        <Text dimColor>{`Outline · ${heads.length} headings · sizes in tokens · ≡ or o goes back`}</Text>
        {heads.length === 0 && <Text dimColor>No headings in this file.</Text>}
        {heads.map(({ seg, n }) => (
          <Box key={`ol-row:${n}`} flexDirection="row" justifyContent="space-between">
            <Button key={`ol:${n}`} plain hover={{ bold: true }} label={`${'  '.repeat(seg.level - 1)}${plain(seg.text)}`} onPress={() => goTo(n)} />
            <Text dimColor>{` ${shortTokens(sourceOf(body, seg.start, sectionEnd(segs, n)).length)}`}</Text>
          </Box>
        ))}
      </Box>
    ) : null

    // Links under the paragraph that holds them: another file opens here, a #heading jumps.
    type Hop = { label: string; key: string; go: () => unknown }
    const hops = new Map<number, Hop[]>()
    const base = isReply || isHistory ? await $.session.cwd() : path.slice(0, path.lastIndexOf('/')) || '/'
    const headLine = new Map(heads.map(({ seg, n }) => [slug(seg.text), n]))
    for (const [n, seg] of segs.entries()) {
      if (seg.kind !== 'md') continue
      const row: Hop[] = []
      // A picture's caption opens it: no link for it, nor for what it is wrapped in.
      const own = hasPictures ? parts.get(n) : undefined
      const text = own ? own.filter(p => !p.picture).map(p => p.text).join('\n') : seg.text
      for (const [k, link] of linksIn(text).entries()) {
        if (link.target.startsWith(SESSION_PREFIX)) {
          const id = link.target.slice(SESSION_PREFIX.length)
          if (isSessionId(id)) row.push({ label: `↗ ${link.label}`, key: `link:${n}:${k}`, go: () => openHistory($, id) })
          continue
        }
        const [file = '', anchor] = link.target.split('#')
        if (!file) {
          const to = headLine.get(decoded(anchor ?? '').toLowerCase())
          if (to !== undefined) row.push({ label: `↓ ${link.label}`, key: `link:${n}:${k}`, go: () => jump(`b${to}`, 'start') })
          continue
        }
        const target = resolvePath(decoded(file), base, homeDir)
        // A picture opens as one. One that is itself a link's label isn't what that link leads to.
        if (isPicturePath(target) ? link.label.startsWith('![') : BINARY_EXT.test(target)) continue
        if (!(await $.fs.stat(target).then(st => st.kind === 'file' || st.kind === 'dir', () => false))) {
          row.push({ label: `✗ ${link.label} (missing)`, key: `link:${n}:${k}`, go: () => $.ui.toast(`Not found: ${showPath(target)}`) })
          continue
        }
        row.push({ label: `↗ ${link.label}`, key: `link:${n}:${k}`, go: () => openInPane($, target, anchor ? { anchor: decoded(anchor) } : {}) })
      }
      if (row.length) hops.set(n, row)
    }

    // The document's pictures: looks at the first ones, and gives what draws a paragraph that holds
    // some, part by part. It gives undefined when the drawing has no room for even the first part.
    // From the part there is no room for, the rest of the paragraph is text, as it is without pictures.
    const inParts = new Set<number>()
    const heights: number[] = []
    let hasImages = false
    const keys = new Set<string>()
    let isPending = false
    const documentPictures = async () => {
      const first = shownPictures(parts)
      const without = noPictures()
      const { value: cell } = await $.state.get({ plugin: 'engine', key: 'cellPixels' })
      // Last, so that nothing is waited for between this look and the drawing.
      const looks = without ? [] : await lookAtPictures($, first.map(p => p.path), path, isReplaced)
      isPending = looks.some(l => l.isAwaited)
      const lookOf = new Map(first.map((p, k) => [p, looks[k]?.picture]))
      const { bodyRows = 0 } = (e.props as { scroll?: { bodyRows?: number } }).scroll ?? {}
      const most = Math.max(3, Math.floor((bodyRows || 24) / 2))
      const pictureOn = (p: DocPicture, id: string, room: number) => {
        const picture = lookOf.get(p)
        const ready = picture?.state === 'ready' ? picture : undefined
        const dims = ready ? ` · ${ready.size.width} × ${ready.size.height}` : ''
        // At most three lines: alt text has no limit of its own.
        const name = cutCells(oneLine(p.alt).trim() || oneLine(baseName(p.path)), Math.max(8, 3 * room - dims.length))
        const alt = `${name} · pictures can't show here`
        if (ready) hasImages = true
        const box = ready && fitCells(ready.size, { columns: room, rows: most }, cell ?? { width: 8, height: 16 })
        const note = p.isLate ? '' : without ?? (picture?.state === 'failed' ? `Couldn't show this picture: ${picture.reason}` : '')
        const isLoading = !p.isLate && !without && (!picture || picture.state === 'pending')
        const openPicture = async () => {
          const failed = await openAt($, p.path, {}, seat, true)
          if (failed) $.ui.toast(failed)
          // Not when something newer was opened meanwhile.
          else if (await isOnScreen($, p.path)) cameFrom = { path, body, key: id }
        }
        return {
          height: box?.rows ?? (note || isLoading ? 1 : 0),
          chars: 2 * (name.length + dims.length) + (box ? alt.length : 0) + note.length + 40,
          content: [
            ready && box && <Image key={`picture:${id}`} source={{ file: ready.file, format: 'png', generation: ready.generation }} columns={box.columns} rows={box.rows} alt={alt} />,
            isLoading && <Text dimColor>loading picture…</Text>,
            <Button key={`open-picture:${id}`} plain label={name + dims} onPress={openPicture}><Text dimColor>{name + dims}</Text></Button>,
            note !== '' && <Text {...(without ? { dimColor: true } : { color: 'warning' as const })}>{note}</Text>,
          ],
        }
      }
      return (own: DocPart[], n: number, seg: Span & { text: string }): RenderChildren | undefined => {
        const drawn: RenderChildren[] = []
        const add = (k: number, isLast: boolean, content: RenderChildren, isPicture = false) => {
          const isHere = (line: number) => (isLast ? partAt(own, line) >= k : partAt(own, line) === k)
          keys.add(partKey(n, k))
          drawn.push(
            <Box key={partKey(n, k)} flexDirection="column" marginTop={k === 0 ? 0 : 1} {...(isPicture ? { alignItems: 'flex-start' as const } : {})}>
              {n === landBlock && landing !== undefined && isHere(landing) && landMark(landing)}
              {n === hitBlock && hitLine !== undefined && isHere(hitLine) && hitMark(hitLine)}
              {content}
            </Box>,
          )
        }
        for (const [k, part] of own.entries()) {
          const picture = part.picture && pictureOn(part.picture, partKey(n, k), widthAt(n))
          // What the line as text was charged up front is its own.
          const chars = picture ? picture.chars - part.text.length : 10
          const nodes = picture ? 9 : 3
          if (chars > charsLeft || nodes > nodesLeft) {
            if (k === 0) return undefined
            const rest = seg.text.split('\n').slice(part.start - seg.start).join('\n')
            add(k, true, drawProse(rest, partKey(n, k)))
            break
          }
          charsLeft -= chars
          nodesLeft -= nodes
          if (picture) heights.push(picture.height)
          add(k, k === own.length - 1, picture ? picture.content : drawProse(part.text, partKey(n, k)), !!picture)
        }
        return drawn
      }
    }

    // Prose first, the newest first on a history page, so what the drawing has room for
    // goes to the end a history opens at.
    const prose = new Map<number, RenderChildren>()
    const hitBlock = hitLine === undefined ? -1 : blockOf(hitLine)
    const landBlock = landing === undefined ? -1 : blockOf(landing)
    const draw = hasPictures ? await documentPictures() : undefined
    for (const n of order) {
      const seg = segs[n]
      if (seg?.kind !== 'md') continue
      const own = draw && parts.get(n)
      const drawn = own && draw(own, n, seg)
      if (drawn) inParts.add(n)
      prose.set(n, drawn ?? drawProse(seg.text, n))
    }
    if (draw && !isReplaced()) {
      const was = drawnDoc?.body === body && drawnDoc.rows !== undefined ? drawnDoc : undefined
      drawnDoc = pinned.outline ? { path, body, request: drawnFor, since: 0, isPending: true, keys: new Set() }
        : { path, body, request: drawnFor, since: was?.since ?? (hasImages ? Date.now() : 0), rows: heights.join(), isPending, keys }
    }
    // A diagram file is one diagram, charged like a block of a page: what it draws must fit
    // the engine's limits (MAX_BYTES characters, CARD_NODES nodes), or it says the pane is full.
    let fileDrawing: RenderChildren = null
    if (showsDiagram) {
      let d = attempt(body, mermaidKey(path, body), width)
      if (d !== 'pending' && d.ok && (d.lines.join('\n').length + 400 > MAX_BYTES || d.lines.length + 40 > CARD_NODES)) {
        d = { ok: false, reason: 'the pane is full' }
      }
      planned.set('file', d)
      fileDrawing = drawDiagram(body, 'file', { stateKey: mermaidKey(path, body), switchable: false, w: width })
    }
    const content = showsDiagram ? fileDrawing : segs.map((seg, n) => {
      const drawn =
        seg.kind === 'meta' ? drawMeta(seg.pairs, n)
        : seg.kind === 'md' ? prose.get(n)
        : seg.kind === 'code' && isDiagram[n] && planned.get(n) !== 'plain'
          ? drawDiagram(seg.code, n, { stateKey: stateKeys.get(n) ?? mermaidKey(path, seg.code), switchable: true, text: seg.text, w: widthAt(n) })
        : seg.kind === 'code' ? drawCode(seg.text, seg.code, n)
        : seg.kind === 'heading' ? drawHeading(seg, n)
        : drawTable(seg.head, seg.rows, n, changed.has(n) ? width - 2 : width)
      // A paragraph sits right under its heading; every other block keeps a line above it.
      const top = n === 0 || (seg.kind === 'md' && segs[n - 1]?.kind === 'heading') ? 0 : 1
      return (
        <Box key={`b${n}`} flexDirection="row" marginTop={top}>
          {changed.has(n) && <Box key="gutter" width={1} flexShrink={0} backgroundColor="diffAdded" marginRight={1} />}
          <Box flexDirection="column" flexGrow={1}>
            {n === landBlock && landing !== undefined && !inParts.has(n) && landMark(landing)}
            {n === hitBlock && hitLine !== undefined && !inParts.has(n) && hitMark(hitLine)}
            {drawn}
            {hops.has(n) && (
              <Box key={`links:${n}`} flexDirection="row" flexWrap="wrap" columnGap={3}>
                {(hops.get(n) ?? []).map(hop => <Button key={hop.key} plain dimColor label={hop.label} onPress={hop.go} />)}
              </Box>
            )}
          </Box>
        </Box>
      )
    })
    // Diagrams left waiting draw on the next render: ask for it once, a moment from now.
    if (waiting && Date.now() - tickPendingSince > TICK_STALE_MS) {
      const since = Date.now()
      tickPendingSince = since
      $.clock.after(30, () => {
        if (tickPendingSince === since) tickPendingSince = 0
        update($, mermaidTick, n => n + 1).catch(() => {})
      })
    }
    return pinned.outline && isFormatted ? frame(null, outline) : frame(null, content)
  })
}
