import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren, RenderSurface } from 'claude-code'

import type { Viewed, Touched, Finder, Seen } from '../types'

const PANE = 'file-viewer'
const viewed = atom({ plugin: 'file-viewer', key: 'viewed' } as const, { path: '', mtimeMs: 0 }, {
  shape: 'viewed-1',
})


const cells = (line: string) =>
  line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
const isSep = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)
const plain = (t: string) => t.replace(/\*\*|`/g, '')
const lineAt = (lines: string[], i: number) => lines[i] ?? ''

// A markdown table starting at line i: its header cells, its rows, and the index of
// the first line after it. Undefined when line i does not start a table.
const tableAt = (lines: string[], i: number) => {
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
    const table = tableAt(lines, i)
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
  | { kind: 'code'; text: string; code: string })

const FENCE = /^( *)(`{3,}|~{3,})/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(\s+#+)?\s*$/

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
  const flush = (end: number) => {
    while (buf.length && (buf[buf.length - 1] ?? '').trim() === '') buf.pop()
    if (buf.length) out.push({ kind: 'md', text: buf.join('\n'), start: from, end: from + buf.length, raw: lines.slice(from, from + buf.length).join('\n') })
    buf = []
    from = end
  }
  for (let i = 0; i < lines.length; i++) {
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
    const table = heading ? undefined : tableAt(lines, i)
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

// Text as one code block, fenced longer than any run of backticks inside it.
const fenced = (text: string) => {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}\n${text}\n${fence}`
}

// What in a reply looks like a file: `inline code`, [link](targets) and bare paths. Only
// candidates; a button is drawn for those that turn out to be files.
export const pathsIn = (text: string): string[] => {
  const found: string[] = []
  const add = (raw: string) => {
    const path = raw.trim().replace(/^file:\/\//, '').replace(/[.,;:]+$/, '').replace(/(:\d+)+(-\d+)?$/, '').replace(/#.*$/, '')
    const looksLike = /^(~\/|\.{0,2}\/)?[^\n<>|*?"]*\.[A-Za-z0-9]{1,8}$/.test(path)
    // "//host/share" and URLs are never touched.
    if (looksLike && !path.startsWith('//') && !/^[a-z]+:\/\//i.test(path) && !found.includes(path)) found.push(path)
  }
  const prose = text.replace(/^ *(`{3,}|~{3,})[\s\S]*?^ *\1 *$/gm, ' ')
  const rest = prose
    .replace(/`([^`\n]+)`/g, (_, inside: string) => { add(inside); return ' ' })
    .replace(/\[[^\]\n]*\]\(<?([^)>\n]+)>?\)/g, (_, target: string) => { add(target); return ' ' })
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

const baseName = (p: string) => p.split('/').pop() || p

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
// key list (?). Hovering the icon shows the bookmark list without pinning it.
const overlays = atom({ plugin: 'file-viewer', key: 'overlays' } as const, { list: false, help: false, raw: false, outline: false }, {
  shape: 'overlays-3',
})
const finder = atom({ plugin: 'file-viewer', key: 'finder' } as const, { isOpen: false, query: '', at: 0 } as Finder, {
  shape: 'finder-1',
})
// What each file's blocks were when the person last looked: set on first opening this
// session, and again by "seen". Blocks not among them are marked as changed.
const seen = atom({ plugin: 'file-viewer', key: 'seen' } as const, {} as Seen, {
  shape: 'seen-1',
})
const SEEN_FILES = 30
// Lines per block in the raw view and in files that are not Markdown, so a jump lands close.
const RAW_CHUNK = 20
// The files Claude read or changed in this session, newest first.
const recent = atom({ plugin: 'file-viewer', key: 'recent' } as const, [] as Touched[], {
  shape: 'recent-1',
})
const RECENT_LENGTH = 8
const OPEN_BUTTONS = 4
const HOVER_SCOPE = 'file-viewer-bookmarks'

// The files opened in this session, either side of the one on screen, as a browser keeps them.
const trail = atom({ plugin: 'file-viewer', key: 'trail' } as const, { back: [] as string[], forward: [] as string[] }, {
  shape: 'trail-1',
})
const TRAIL_LENGTH = 50

// A path cut from the left to `width`, so the file name stays.
export const cutLeft = (text: string, width: number) =>
  text.length <= width ? text : `…${text.slice(text.length - width + 1)}`

const KEYS = [
  '- **o** outline: every heading with its size in tokens; click one to jump there',
  '- **/** find in this file, **Enter** or **n** next match, **p** the one before',
  '- hover a heading for **⧉ copy** (the section as written) and **@ ask** (puts its file and lines in your prompt)',
  '- a green bar marks paragraphs changed since you opened the file; **↓ next** visits them, **✓ seen** clears them',
  '- **c** copy the file path (or click it), **r** switch between the raw source and the formatted page',
  '- **[** back to the file before, **]** forward again (the arrows at the top left)',
  '- **b** bookmark or unbookmark this file (the star at the top right)',
  '- **l** show or hide the bookmark list (the bookmark at the top left), **1-9** open bookmark 1 to 9',
  '- the arrows, **PageUp** / **PageDown** and **Home** / **End** scroll',
  '- **Tab** walks the table cells, **Enter** copies the one it is on',
  '- **q** close the pane, **?** show or hide this list',
  '',
  'Keys work while the pane has the keyboard: click in it first. Esc goes back to the prompt.',
].join('\n')

// Names for the list: the file name, or with its folders where two files share a name,
// cut from the left to fit `width` so the end of the name stays readable.
export const bookmarkLabels = (paths: string[], width: number): string[] =>
  paths.map(p => {
    const parts = p.split('/').filter(Boolean)
    let depth = 1
    const tailOf = (q: string, d: number) => q.split('/').filter(Boolean).slice(-d).join('/')
    while (depth < parts.length && paths.some(o => o !== p && tailOf(o, depth) === tailOf(p, depth))) depth++
    const name = parts[parts.length - 1] ?? p
    // Two folders up or more: the folder that tells them apart, then the name.
    const label = depth <= 2 ? tailOf(p, depth) : `${parts[parts.length - depth]}/…/${name}`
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
  const body = size > MAX_BYTES
    ? tail(await $.fs.read(path, { as: 'text', offset: size - MAX_BYTES, length: MAX_BYTES }))
    : await $.fs.read(path)
  return { size, mtimeMs, body }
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

// Point the pane at a file: undefined once shown, else why not.
async function show($: EngineInterface, path: string): Promise<string | undefined> {
  let mtimeMs = 0
  try {
    const st = await $.fs.stat(path)
    if (st.kind !== 'file') return `Not a file: ${path}`
    mtimeMs = st.mtimeMs
  } catch {
    return `File not found: ${path}`
  }
  const { path: before } = await read($, viewed)
  if (before && before !== path) {
    await update($, trail, t => ({ back: [...t.back, before].slice(-TRAIL_LENGTH), forward: [] }))
  }
  await update($, viewed, (): Viewed => ({ path, mtimeMs }))
  await markSeen($, path, false)
  return undefined
}

// One step back or forward. A file that has gone since is dropped and the next one tried.
async function step($: EngineInterface, way: 'back' | 'forward'): Promise<void> {
  const other = way === 'back' ? 'forward' : 'back'
  const now = await read($, trail)
  const left = [...now[way]]
  const { path: current } = await read($, viewed)
  while (left.length > 0) {
    const target = left.pop()!
    if (target === current) continue
    let mtimeMs = 0
    try {
      const st = await $.fs.stat(target)
      if (st.kind !== 'file') continue
      mtimeMs = st.mtimeMs
    } catch {
      continue
    }
    const kept = current ? [...now[other], current] : now[other]
    await update($, trail, t => ({ ...t, [way]: left, [other]: kept }))
    await update($, viewed, (): Viewed => ({ path: target, mtimeMs }))
    await markSeen($, target, false)
    await $.ui.open({ id: PANE, title: baseName(target) })
    return
  }
  await update($, trail, t => ({ ...t, [way]: left }))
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
  return isMarked ? `Removed the bookmark for ${path}` : `Bookmarked ${path}`
}

// Remember a file a tool call worked on. A file once changed keeps its mark.
async function note($: EngineInterface, path: string, isWrite: boolean): Promise<void> {
  await update($, recent, list => {
    const before = list.find(f => f.path === path)
    return [{ path, isWrite: isWrite || (before?.isWrite ?? false) }, ...list.filter(f => f.path !== path)].slice(0, RECENT_LENGTH)
  })
}

async function copyText($: EngineInterface, text: string, surface: RenderSurface, said: string): Promise<void> {
  const done = await $.ui.copy({ text, surface })
  $.ui.toast(done.isCopied ? said : `Could not copy (${done.reason})`)
}

async function openInPane($: EngineInterface, path: string): Promise<void> {
  await update($, overlays, o => ({ ...o, list: false }))
  const failed = await show($, path)
  if (failed) $.ui.toast(failed)
  else await $.ui.open({ id: PANE, title: baseName(path) })
}

export const register: Register = on => {
  // Note what Claude reads and changes. The call itself is passed on untouched.
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) await note($, e.file_path, false).catch(() => {})
    return ran
  })
  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) await note($, e.file_path, true).catch(() => {})
    return ran
  })
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) await note($, e.file_path, true).catch(() => {})
    return ran
  })

  // Under a reply that names files, a button for each opens it here. The reply itself is
  // drawn as ever. Only where a click can land: not outside the fullscreen terminal.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const row = await next(e)
    if (e.viewport?.isFullscreen === false) return row
    const candidates = pathsIn(e.props.text)
    if (candidates.length === 0) return row
    const cwd = await $.session.cwd()
    const home = candidates.some(c => c.startsWith('~/')) ? await $.env.get('HOME') : undefined
    const files: string[] = []
    for (const candidate of candidates) {
      const path = resolvePath(candidate, cwd, home)
      if (!path || BINARY_EXT.test(path) || files.includes(path)) continue
      const isFile = await $.fs.stat(path).then(st => st.kind === 'file', () => false)
      if (isFile) files.push(path)
      if (files.length === OPEN_BUTTONS) break
    }
    if (files.length === 0) return row
    const { Box, Button } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {row}
        <Box flexDirection="row" flexWrap="wrap" paddingLeft={2} columnGap={3}>
          {files.map(path => (
            <Button key={`open:${path}`} plain dimColor label={`↗ ${baseName(path)}`} onPress={() => openInPane($, path)} />
          ))}
        </Box>
      </Box>
    )
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'view',
      description: 'Show a file in the side pane: /view path/to/file.md (relative, ~ or absolute)',
      argumentHint: '<path> | --bookmark | --close',
    })
    await loadBookmarks($)
    // Refresh the pane when the viewed file changes on disk.
    $.clock.every(1500, async () => {
      await loadBookmarks($)   // another session may have changed them
      const now = await read($, viewed)
      if (!now.path) return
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
      await $.ui.close({ id: PANE })
      const { path: last } = await read($, viewed)
      return { text: last ? `Closed the pane. /view reopens ${last}` : 'Closed the pane.' }
    }
    if (typed === '--bookmark') {
      const { path: current } = await read($, viewed)
      return { text: current ? await toggleBookmark($, current) : 'Nothing to bookmark yet: /view a file first.' }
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
    await loadBookmarks($)
    const failed = await show($, path)
    if (failed) return { text: failed }
    const opened = await $.ui.open({ id: PANE, title: baseName(path) })

    const pres = e.presentation as { isFullscreen?: boolean; columns?: number } | undefined
    const where = placementNote(pres?.isFullscreen ?? false, pres?.columns ?? 0)
    const why = opened.isPlaced ? '' : ` Not drawn yet: ${(opened as { reason?: string }).reason ?? 'no reason given'}.`

    return { text: `Showing ${path} ${where}${why}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Markdown, Button, Input } = $.ui.resolve(e)
    const { path } = await read($, viewed)
    if (!path) return <Text dimColor>Nothing to show. Type /view path/to/file</Text>

    const columns = (e.props as { bodyColumns?: number }).bodyColumns ?? e.viewport?.columns ?? 80
    const marks = await read($, bookmarks)
    const pinned = await read($, overlays)
    const find = await read($, finder)
    const isMarked = marks.includes(path)
    const open = (target: string) => openInPane($, target)
    const touched = await read($, recent)
    const isMarkdown = isMarkdownPath(path)
    const isFormatted = isMarkdown && !pinned.raw
    const copyPath = (surface: RenderSurface) => copyText($, path, surface, `Copied the path: ${baseName(path)}`)
    const toggleRaw = () => update($, overlays, o => ({ ...o, raw: !o.raw }))
    const toggleList = () => update($, overlays, o => ({ ...o, list: !o.list }))
    const toggleHelp = () => update($, overlays, o => ({ ...o, help: !o.help }))
    const toggleOutline = () => update($, overlays, o => ({ ...o, outline: !o.outline }))
    const toggleMark = () => toggleBookmark($, path)
    // The target may only appear with the redraw an update just asked for: try a few times.
    const jump = async (key: string, block: 'start' | 'center') => {
      for (let tries = 0; tries < 5; tries++) {
        const moved = await $.ui.scroll({ to: { key }, in: PANE, block }).catch(() => ({ deny: 'failed' }))
        if (!('deny' in moved) || moved.deny === undefined) return
        await $.clock.sleep(80).catch(() => undefined)
      }
    }
    // A click on ⌕ leaves the keyboard with the prompt: ask for it, then put it in the field.
    const openFind = async () => {
      await update($, finder, f => ({ ...f, isOpen: true }))
      await $.ui.open({ id: PANE, title: baseName(path), focus: true }).catch(() => undefined)
      const moved = await $.ui.focus({ requestId: PANE, key: 'find-input' }).catch(() => ({ deny: 'failed' }))
      if ('deny' in moved && moved.deny !== undefined) $.ui.toast('Click the find field to type in it')
    }
    const toggleFind = () => (find.isOpen ? update($, finder, f => ({ ...f, isOpen: false })) : openFind())
    // Text for the prompt box, at the cursor, for the person to finish and send.
    const ask = async (text: string) => {
      const filled = await $.prompt.fill({ text, mode: 'insert' }).catch(() => ({ isFilled: false }))
      $.ui.toast(filled.isFilled ? 'Added to your prompt. Esc goes back to it.' : 'Could not reach the prompt box')
    }
    // Top row: the bookmark icon (hover shows the list, a click pins it), back and forward,
    // outline and find, then star, key hint and close at the right. Symbols are one cell
    // tall in a terminal, so each button is padded and shaded to give the pointer something to hit.
    const chip = (key: string, symbol: string, onPress: () => unknown, isOff = false) => (
      <Box key={`chip-${key}`} backgroundColor="userMessageBackground">
        <Button key={key} plain dimColor={isOff} label={`  ${symbol}  `} onPress={onPress} />
      </Box>
    )
    const steps = await read($, trail)
    const goBack = () => step($, 'back')
    const goForward = () => step($, 'forward')
    // The buttons have the first row to themselves; the path gets the whole of the second.
    const header = (
      <Box flexDirection="column">
      <Box key="toolbar" flexDirection="row" justifyContent="space-between">
        <Box flexDirection="row">
          <Box key="bm-icon" hover={{ scope: HOVER_SCOPE }}>{chip('bookmarks', '🔖', toggleList)}</Box>
          <Text> </Text>
          {chip('back', '←', goBack, steps.back.length === 0)}
          <Text> </Text>
          {chip('forward', '→', goForward, steps.forward.length === 0)}
          <Text> </Text>
          {isFormatted && chip('outline', '≡', toggleOutline)}
          {isFormatted && <Text> </Text>}
          {chip('find', '⌕', toggleFind)}
        </Box>
        <Box flexDirection="row">
          {chip('bookmark', isMarked ? '★' : '☆', toggleMark)}
          <Text> </Text>
          {chip('help', '?', toggleHelp)}
          <Text> </Text>
          {chip('close-chip', '✕', () => $.ui.close({ id: PANE }))}
        </Box>
      </Box>
      <Box key="path" flexDirection="row" justifyContent="space-between" paddingX={1}>
        <Button key="copy-path" plain dimColor label={cutLeft(path, columns - 26)} onPress={press => copyPath(press.surface)} />
        <Box flexDirection="row" columnGap={2}>
          <Button key="ask-file" plain dimColor label="@ ask" onPress={() => ask(`${path} `)} />
          {isMarkdown && <Button key="raw" plain dimColor label={pinned.raw ? 'formatted' : 'raw'} onPress={toggleRaw} />}
        </Box>
      </Box>
      </Box>
    )
    const labels = bookmarkLabels(marks, 40).map((l, k) => (k < 9 ? l : `   ${l}`))
    // The list is drawn over the document, and only the cells it writes cover what is
    // under it: so every row is padded with spaces to one width, instead of Box padding.
    const EMPTY = 'No bookmarks yet: ☆ or b adds this file.'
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
        {...(pinned.list ? { display: 'flex' } : { display: 'none', hover: { scope: HOVER_SCOPE, display: 'flex' } })}>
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

    const binary = <Text dimColor>{path}: a binary file (an image, archive or the like); the pane shows text only.</Text>
    const bare = (content: RenderChildren) => (
      <Box flexDirection="column">
        {header}
        {help}
        <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingX={1} marginTop={1}>{content}</Box>
        {list}
      </Box>
    )
    if (BINARY_EXT.test(path)) return bare(binary)
    let size = 0
    let mtimeMs = 0
    let body = ''
    try {
      ;({ size, mtimeMs, body } = await readBody($, path))
    } catch {
      return bare(<Text dimColor>File not found: {path}</Text>)
    }
    if (looksBinary(body)) return bare(binary)
    const isCut = size > MAX_BYTES
    const lines = body.split('\n')
    const segs = isFormatted ? segments(body) : []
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
      await jump(blockKey(hits[next] ?? 0), 'center')
    }
    // Enter empties the field, so the count says what it counts.
    const count = !find.query.trim() ? ''
      : hits.length === 0 ? 'none'
      : at < 0 ? `${hits.length} ${hits.length === 1 ? 'line' : 'lines'}`
      : `"${preview(find.query)}" ${at + 1}/${hits.length}`
    const findBar = find.isOpen ? (
      <Box key="findbar" flexDirection="row" marginTop={1} paddingX={1}>
        <Box flexGrow={1}>
          <Input key="find-input" label="find" placeholder="text in this file" value={find.query}
            autoFocus submitLabel="next"
            onInput={v => { void update($, finder, f => ({ ...f, query: v, at: -1 })) }}
            onSubmit={() => { void moveFind(1) }} />
        </Box>
        <Text dimColor>{` ${count} `}</Text>
        <Button key="find-prev" plain label=" ↑ " onPress={() => moveFind(-1)} />
        <Button key="find-next" plain label=" ↓ " onPress={() => moveFind(1)} />
        <Button key="find-close" plain dimColor label=" ✕ " onPress={toggleFind} />
      </Box>
    ) : null
    const hitMark = (line: number) => {
      const [before, match, after] = around(lineAt(lines, line), find.query, columns - 22)
      return (
        <Box key={`hit:${line}`} flexDirection="row">
          <Text color="warning">{isCut ? '▶ ' : `▶ line ${line + 1}  `}</Text>
          <Text>{before}</Text><Text inverse>{match}</Text><Text>{after}</Text>
        </Box>
      )
    }

    // The keys, on hidden twins of the controls: a Button drawn with a hotkey shows it
    // ("b: ☆"), which crowds the top row.
    const keyOnly = (
      <Box display="none">
        <Button key="key-bookmark" plain hotkey="b" label="bookmark" onPress={toggleMark} />
        <Button key="key-bookmarks" plain hotkey="l" label="bookmarks" onPress={toggleList} />
        <Button key="key-help" plain hotkey="?" label="keys" onPress={toggleHelp} />
        <Button key="key-copy-path" plain hotkey="c" label="copy path" onPress={press => copyPath(press.surface)} />
        <Button key="key-raw" plain hotkey="r" label="raw" onPress={toggleRaw} />
        <Button key="key-back" plain hotkey="[" label="back" onPress={goBack} />
        <Button key="key-forward" plain hotkey="]" label="forward" onPress={goForward} />
        <Button key="key-outline" plain hotkey="o" label="outline" onPress={toggleOutline} />
        <Button key="key-find" plain hotkey="/" label="find" onPress={openFind} />
        <Button key="key-find-next" plain hotkey="n" label="next match" onPress={() => moveFind(1)} />
        <Button key="key-find-prev" plain hotkey="p" label="previous match" onPress={() => moveFind(-1)} />
        <Button key="close" plain hotkey="q" label="close" onPress={() => $.ui.close({ id: PANE })} />
      </Box>
    )

    // Changes since the person last looked, by block.
    const was = isFormatted ? (await read($, seen))[path] : undefined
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
    // Asked once for each modified time; year-month-day wherever the system cannot be asked.
    let when = systemDates.get(mtimeMs)
    if (when === undefined) {
      try {
        const ran = await $.process.run([...SYSTEM_DATE, String(Math.floor(mtimeMs / 1000))], { timeoutMs: 3000 })
        when = (ran.exitCode === 0 && ran.stdout.trim()) || formatTime(mtimeMs)
      } catch {
        when = formatTime(mtimeMs)
      }
      systemDates.set(mtimeMs, when)
    }
    // A long file is only read in part, so its estimate comes from the size of the whole file.
    const tokens = formatTokens(isCut ? size : Array.from(body).length)
    const footer = (
      <Box key="footer" flexDirection="column">
        {changeBar}
        <Text dimColor>{formatSize(size)} · {chars} · {tokens} · modified {when}</Text>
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
        <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingX={1} marginTop={1}>{content}</Box>
        {footer}
        {keyOnly}
        {list}
      </Box>
    )

    if (!isFormatted) {
      // Runs of lines, each its own code block, so find can bring any of them into view.
      const runs: string[] = []
      for (let k = 0; k < lines.length; k += RAW_CHUNK) runs.push(lines.slice(k, k + RAW_CHUNK).join('\n'))
      const hitRun = hitLine === undefined ? -1 : blockOf(hitLine)
      return frame(null, runs.map((run, k) => (
        <Box key={`r${k}`} flexDirection="column">
          {k === hitRun && hitLine !== undefined && hitMark(hitLine)}
          <Markdown text={fenced(run)} />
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
    const drawCode = (text: string, code: string, n: number) => {
      const key = `code:${blocks++}`
      return (
        <Box key={`c${n}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="flex-end">
            <Button key={key} plain dimColor label="⧉ copy" onPress={press => copyText($, code, press.surface, `Copied: ${preview(code.split('\n')[0] ?? '')}`)} />
          </Box>
          <Markdown text={text} />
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
            <Button key={`sec-ask:${n}`} plain dimColor label="@ ask"
              onPress={() => ask(isCut ? `${path} (section "${title}") ` : `${path}:${seg.start + 1}-${last} (section "${title}") `)} />
          </Box>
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
    const outline = pinned.outline ? (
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

    const hitBlock = hitLine === undefined ? -1 : blockOf(hitLine)
    const content = segs.map((seg, n) => {
      const drawn =
        seg.kind === 'md' ? <Markdown key={`m${n}`} text={seg.text} />
        : seg.kind === 'code' ? drawCode(seg.text, seg.code, n)
        : seg.kind === 'heading' ? drawHeading(seg, n)
        : drawTable(seg.head, seg.rows, n, changed.has(n) ? width - 2 : width)
      // A paragraph sits right under its heading; every other block keeps a line above it.
      const top = n === 0 || (seg.kind === 'md' && segs[n - 1]?.kind === 'heading') ? 0 : 1
      return (
        <Box key={`b${n}`} flexDirection="row" marginTop={top}>
          {changed.has(n) && <Box key="gutter" width={1} flexShrink={0} backgroundColor="diffAdded" marginRight={1} />}
          <Box flexDirection="column" flexGrow={1}>
            {n === hitBlock && hitLine !== undefined && hitMark(hitLine)}
            {drawn}
          </Box>
        </Box>
      )
    })
    return pinned.outline ? frame(null, outline) : frame(null, content)
  })
}
