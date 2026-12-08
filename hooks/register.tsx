import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren, RenderSurface } from 'claude-code'

import type { Viewed } from '../types'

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

type Segment =
  | { kind: 'md'; text: string }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'heading'; level: number; text: string }

const FENCE = /^ {0,3}(```|~~~)/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(\s+#+)?\s*$/

// Split markdown into plain stretches, tables and ATX headings ("## Title"). Inside a
// code fence nothing is split out, so a "#" comment there stays code.
export const segments = (md: string): Segment[] => {
  const lines = md.split('\n')
  const out: Segment[] = []
  let buf: string[] = []
  let fence = ''
  const flush = () => { if (buf.length) out.push({ kind: 'md', text: buf.join('\n') }); buf = [] }
  for (let i = 0; i < lines.length; i++) {
    const line = lineAt(lines, i)
    const mark = FENCE.exec(line)?.[1]
    if (fence) {
      if (mark === fence) fence = ''
      buf.push(line)
      continue
    }
    if (mark) { fence = mark; buf.push(line); continue }
    const heading = HEADING.exec(line)
    const table = heading ? undefined : tableAt(lines, i)
    if (heading) {
      flush()
      out.push({ kind: 'heading', level: heading[1]?.length ?? 1, text: heading[2] ?? '' })
    } else if (table) {
      flush()
      out.push({ kind: 'table', head: table.head, rows: table.rows })
      i = table.end - 1
    } else buf.push(line)
  }
  flush()
  return out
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
const overlays = atom({ plugin: 'file-viewer', key: 'overlays' } as const, { list: false, help: false }, {
  shape: 'overlays-1',
})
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

export const register: Register = on => {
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
    let path = asked || current.path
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
    const { Box, Text, Markdown, Button } = $.ui.resolve(e)
    const { path } = await read($, viewed)
    if (!path) return <Text dimColor>Nothing to show. Type /view path/to/file</Text>

    const columns = (e.props as { bodyColumns?: number }).bodyColumns ?? e.viewport?.columns ?? 80
    const marks = await read($, bookmarks)
    const pinned = await read($, overlays)
    const isMarked = marks.includes(path)
    const open = async (target: string) => {
      await update($, overlays, o => ({ ...o, list: false }))
      const failed = await show($, target)
      if (failed) $.ui.toast(failed)
      else await $.ui.open({ id: PANE, title: baseName(target) })
    }
    const toggleList = () => update($, overlays, o => ({ ...o, list: !o.list }))
    const toggleHelp = () => update($, overlays, o => ({ ...o, help: !o.help }))
    const toggleMark = () => toggleBookmark($, path)
    // Top row: the bookmark icon (hover shows the list, a click pins it), back and forward,
    // then star, key hint and close at the right. Symbols are one cell tall in a
    // terminal, so each button is padded and shaded to give the pointer something to hit.
    const chip = (key: string, symbol: string, onPress: () => unknown) => (
      <Box key={`chip-${key}`} backgroundColor="userMessageBackground">
        <Button key={key} plain label={`  ${symbol}  `} onPress={onPress} />
      </Box>
    )
    const steps = await read($, trail)
    const goBack = () => step($, 'back')
    const goForward = () => step($, 'forward')
    const arrow = (key: string, symbol: string, isOff: boolean, onPress: () => unknown) => (
      <Box key={`chip-${key}`} backgroundColor="userMessageBackground">
        <Button key={key} plain dimColor={isOff} label={`  ${symbol}  `} onPress={onPress} />
      </Box>
    )
    // The buttons have the first row to themselves; the path gets the whole of the second.
    const header = (
      <Box flexDirection="column">
      <Box key="toolbar" flexDirection="row" justifyContent="space-between">
        <Box flexDirection="row">
          <Box key="bm-icon" hover={{ scope: HOVER_SCOPE }}>{chip('bookmarks', '🔖', toggleList)}</Box>
          <Text> </Text>
          {arrow('back', '←', steps.back.length === 0, goBack)}
          <Text> </Text>
          {arrow('forward', '→', steps.forward.length === 0, goForward)}
        </Box>
        <Box flexDirection="row">
          {chip('bookmark', isMarked ? '★' : '☆', toggleMark)}
          <Text> </Text>
          {chip('help', '?', toggleHelp)}
          <Text> </Text>
          {chip('close-chip', '✕', () => $.ui.close({ id: PANE }))}
        </Box>
      </Box>
      <Box key="path" paddingX={1}><Text dimColor>{cutLeft(path, columns - 4)}</Text></Box>
      </Box>
    )
    const labels = bookmarkLabels(marks, 40).map((l, k) => (k < 9 ? l : `   ${l}`))
    // The list is drawn over the document, and only the cells it writes cover what is
    // under it: so every row is padded with spaces to one width, instead of Box padding.
    const EMPTY = 'No bookmarks yet: ☆ or b adds this file.'
    const inner = Math.max(EMPTY.length * (marks.length === 0 ? 1 : 0), ...labels.map(l => l.length + 3))
    const list = (
      <Box key="bm-list" position="absolute" top={1} left={0} flexDirection="column"
        borderStyle="round" borderDimColor
        {...(pinned.list ? { display: 'flex' } : { display: 'none', hover: { scope: HOVER_SCOPE, display: 'flex' } })}>
        {marks.length === 0 && <Text dimColor>{` ${EMPTY} `}</Text>}
        {marks.map((p, k) => (
          <Box key={`bmrow:${p}`} flexDirection="row">
            <Text> </Text>
            <Button key={`bm:${p}`} plain dimColor={p !== path} hover={{ bold: true }}
              hotkey={k < 9 ? String(k + 1) : undefined}
              label={(labels[k] ?? baseName(p)).padEnd(inner - 3)} onPress={() => open(p)} />
            <Text> </Text>
          </Box>
        ))}
      </Box>
    )
    // The keys, on hidden twins of the controls: a Button drawn with a hotkey shows it
    // ("b: ☆"), which crowds the top row.
    const keyOnly = (
      <Box display="none">
        <Button key="key-bookmark" plain hotkey="b" label="bookmark" onPress={toggleMark} />
        <Button key="key-bookmarks" plain hotkey="l" label="bookmarks" onPress={toggleList} />
        <Button key="key-help" plain hotkey="?" label="keys" onPress={toggleHelp} />
        <Button key="key-back" plain hotkey="[" label="back" onPress={goBack} />
        <Button key="key-forward" plain hotkey="]" label="forward" onPress={goForward} />
        <Button key="close" plain hotkey="q" label="close" onPress={() => $.ui.close({ id: PANE })} />
      </Box>
    )
    const help = pinned.help
      ? <Box borderStyle="round" borderDimColor paddingX={1} marginTop={1}><Markdown key="help-list" text={KEYS} /></Box>
      : null
    // The frame: top row, the key list when asked, any note, the padded scrolling
    // document, the footer, and the bookmark list drawn over the document.
    const frame = (note: RenderChildren, content: RenderChildren, footer: RenderChildren) => (
      <Box flexDirection="column">
        {header}
        {help}
        {note}
        <Box key="doc" overflowY="scroll" flexDirection="column" flexGrow={1} paddingX={1} marginTop={1}>{content}</Box>
        {footer}
        {keyOnly}
        {list}
      </Box>
    )

    const binary = <Text dimColor>{path}: a binary file (an image, archive or the like); the pane shows text only.</Text>
    if (BINARY_EXT.test(path)) return frame(null, binary, null)
    let size = 0
    let mtimeMs = 0
    let body = ''
    try {
      ;({ size, mtimeMs } = await $.fs.stat(path))
      // A file too long to draw whole shows its end, where a growing file's news is.
      body = size > MAX_BYTES
        ? tail(await $.fs.read(path, { as: 'text', offset: size - MAX_BYTES, length: MAX_BYTES }))
        : await $.fs.read(path)
    } catch {
      return frame(null, <Text dimColor>File not found: {path}</Text>, null)
    }
    if (looksBinary(body)) return frame(null, binary, null)
    const cutNote = size > MAX_BYTES
      ? <Text dimColor>… showing the last {formatSize(MAX_BYTES)} of {formatSize(size)}</Text>
      : null
    // Changes as the file does, so it doubles as the cue that the pane just redrew.
    const chars = `${formatCount(body)} characters${size > MAX_BYTES ? ' shown' : ''}`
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
    const tokens = formatTokens(size > MAX_BYTES ? size : Array.from(body).length)
    const footer = <Text dimColor>{formatSize(size)} · {chars} · {tokens} · modified {when}</Text>
    const isMarkdown = /\.(md|markdown|txt)$/i.test(path)
    // What the document has: the pane less its edge and the padding.
    const width = columns - 4
    if (!isMarkdown) return frame(cutNote, <Markdown text={'```\n' + body + '\n```'} />, footer)

    const drawTable = (head: string[], rows: string[][], n: number) => {
      const natural = head.map((h, k) => Math.max(plain(h).length, ...rows.map(r => plain(r[k] ?? '').length)))
      const w = columnWidths(natural, width)
      if (!w) return <Markdown key={`table:${n}`} text={fitTables([`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n'), 0)} />
      const line = '─'.repeat(Math.min(width, w.reduce((a, b) => a + b, 0) + 3 * (w.length - 1)))
      // Terminal selection takes whole screen lines, so a cell that wraps cannot be selected
      // alone. Each body cell is a plain Button instead: a click copies just its text.
      const copyCell = async (text: string, surface: RenderSurface) => {
        const done = await $.ui.copy({ text, surface })
        $.ui.toast(done.isCopied ? `Copied: ${preview(text)}` : `Could not copy (${done.reason})`)
      }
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
        <Box key={`table:${n}`} flexDirection="column" marginY={1} width={width}>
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

    const content = segments(body).map((seg, n) =>
      seg.kind === 'md' ? <Markdown key={`m${n}`} text={seg.text} />
      : seg.kind === 'heading'
        ? <Box key={`h${n}`} marginTop={n === 0 ? 0 : 1}><Text bold color={headingColor(seg.level)} underline={seg.level === 1}>{plain(seg.text)}</Text></Box>
        : drawTable(seg.head, seg.rows, n),
    )
    return frame(cutNote, content, footer)
  })
}
