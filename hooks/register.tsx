import { atom, read, update } from 'claude-code'
import type { Register, RenderSurface } from 'claude-code'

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

type Segment = { kind: 'md'; text: string } | { kind: 'table'; head: string[]; rows: string[][] }

// Split markdown into plain stretches and tables.
export const segments = (md: string): Segment[] => {
  const lines = md.split('\n')
  const out: Segment[] = []
  let buf: string[] = []
  const flush = () => { if (buf.length) out.push({ kind: 'md', text: buf.join('\n') }); buf = [] }
  for (let i = 0; i < lines.length; i++) {
    const table = tableAt(lines, i)
    if (table) {
      flush()
      out.push({ kind: 'table', head: table.head, rows: table.rows })
      i = table.end - 1
    } else buf.push(lineAt(lines, i))
  }
  flush()
  return out
}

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

// Characters as a person counts them (code points, not UTF-16 units), with a thousands comma.
export const formatCount = (text: string) =>
  String(Array.from(text).length).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'view',
      description: 'Show a file in the side pane: /view path/to/file.md (relative, ~ or absolute)',
      argumentHint: '<path> | --close',
    })
    // Refresh the pane when the viewed file changes on disk.
    $.clock.every(1500, async () => {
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
    const cwd = typed && isRelative(typed) ? await $.session.cwd() : '/'
    const home = isHomeRelative(typed) ? await $.env.get('HOME') : undefined
    const asked = resolvePath(typed, cwd, home)
    const current = await read($, viewed)
    const path = asked || current.path
    if (!path) return { text: 'Usage: /view path/to/file' }
    let mtimeMs = 0
    try {
      const st = await $.fs.stat(path)
      if (st.kind !== 'file') return { text: `Not a file: ${path}` }
      mtimeMs = st.mtimeMs
    } catch {
      return { text: `File not found: ${path}` }
    }
    await update($, viewed, (): Viewed => ({ path, mtimeMs }))
    const opened = await $.ui.open({ id: PANE, title: baseName(path) })

    const pres = e.presentation as { isFullscreen?: boolean; columns?: number } | undefined
    const cols = pres?.columns ?? 0
    const where = pres?.isFullscreen
      ? (cols >= 110 ? 'docked beside the chat' : `waiting: terminal is ${cols} columns, needs 110`)
      : 'inline above the prompt (main-screen layout)'
    const why = opened.isPlaced ? '' : ` Not placed: ${(opened as { reason?: string }).reason ?? 'no reason given'}.`

    return {
      text: `Showing ${path}: ${where} [fullscreen=${pres?.isFullscreen}, columns=${cols}, placed=${opened.isPlaced}].${why}`,
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Markdown, Button } = $.ui.resolve(e)
    const { path } = await read($, viewed)
    if (!path) return <Text dimColor>Nothing to show. Type /view path/to/file</Text>

    const binary = <Text dimColor>{path}: a binary file (an image, archive or the like); the pane shows text only.</Text>
    if (BINARY_EXT.test(path)) return binary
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
      return <Text dimColor>File not found: {path}</Text>
    }
    if (looksBinary(body)) return binary
    const cutNote = size > MAX_BYTES
      ? <Text dimColor>… showing the last {formatSize(MAX_BYTES)} of {formatSize(size)}</Text>
      : null
    // Changes as the file does, so it doubles as the cue that the pane just redrew.
    const chars = `${formatCount(body)} characters${size > MAX_BYTES ? ' shown' : ''}`
    const footer = <Text dimColor>{formatSize(size)} · {chars} · modified {formatTime(mtimeMs)}</Text>
    const isMarkdown = /\.(md|markdown|txt)$/i.test(path)
    const width = ((e.props as { bodyColumns?: number }).bodyColumns ?? e.viewport?.columns ?? 80) - 2
    if (!isMarkdown) {
      return (
        <Box flexDirection="column">
          <Text dimColor>{path}</Text>
          {cutNote}
          <Box overflowY="scroll"><Markdown text={'```\n' + body + '\n```'} /></Box>
          {footer}
        </Box>
      )
    }

    const drawTable = (head: string[], rows: string[][], n: number) => {
      const natural = head.map((h, k) => Math.max(plain(h).length, ...rows.map(r => plain(r[k] ?? '').length)))
      const w = columnWidths(natural, width)
      if (!w) return <Markdown key={`t${n}`} text={fitTables([`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n'), 0)} />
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
        <Box key={`t${n}`} flexDirection="column" marginY={1}>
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

    return (
      <Box flexDirection="column">
        <Text dimColor>{path}</Text>
        {cutNote}
        <Box overflowY="scroll" flexDirection="column">
          {segments(body).map((seg, n) =>
            seg.kind === 'md' ? <Markdown key={`m${n}`} text={seg.text} /> : drawTable(seg.head, seg.rows, n),
          )}
        </Box>
        {footer}
      </Box>
    )
  })
}
