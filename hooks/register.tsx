import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Viewed } from '../types'

const PANE = 'file-viewer'
const viewed = atom({ plugin: 'file-viewer', key: 'viewed' } as const, { path: '', mtimeMs: 0 }, {
  shape: 'viewed-1',
})


const cells = (line: string) =>
  line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
const isSep = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)
const plain = (t: string) => t.replace(/\*\*|`/g, '')

// Markdown tables draw at the terminal's width, not the pane's. Any table wider than
// the pane becomes a stacked list: one block per row, "Header: value" lines.
export const fitTables = (md: string, width: number): string => {
  const lines = md.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!(lines[i].trim().startsWith('|') && i + 1 < lines.length && isSep(lines[i + 1]))) {
      out.push(lines[i]); continue
    }
    const head = cells(lines[i])
    const rows: string[][] = []
    let j = i + 2
    while (j < lines.length && lines[j].trim().startsWith('|')) rows.push(cells(lines[j++]))
    const widths = head.map((h, k) => Math.max(plain(h).length, ...rows.map(r => plain(r[k] ?? '').length)))
    const tableWidth = widths.reduce((a, b) => a + b, 0) + 3 * head.length + 1
    if (tableWidth <= width) {
      out.push(...lines.slice(i, j))
    } else {
      for (const r of rows) {
        out.push(`- **${plain(r[0] ?? '')}**`)
        for (let k = 1; k < head.length; k++) if ((r[k] ?? '') !== '') out.push(`  - ${plain(head[k])}: ${r[k]}`)
      }
      out.push('')
    }
    i = j - 1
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
    if (lines[i].trim().startsWith('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      flush()
      const head = cells(lines[i])
      const rows: string[][] = []
      let j = i + 2
      while (j < lines.length && lines[j].trim().startsWith('|')) rows.push(cells(lines[j++]))
      out.push({ kind: 'table', head, rows })
      i = j - 1
    } else buf.push(lines[i])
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
  const need = natural.map((n, k) => n - base[k])
  const needSum = need.reduce((a, b) => a + b, 0) || 1
  const w = base.map((b, k) => b + Math.floor((need[k] * left) / needSum))
  left = room - w.reduce((a, b) => a + b, 0)
  for (let k = 0; left > 0; k = (k + 1) % w.length) if (w[k] < natural[k]) { w[k]++; left-- } else if (w.every((x, q) => x >= natural[q])) break
  return w
}

const baseName = (p: string) => p.split('/').pop() || p

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'view',
      description: 'Show a file in the side pane: /view /full/path/to/file.md',
      argumentHint: '<path>',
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
    const asked = e.args.trim().replace(/^['"]|['"]$/g, '')
    const current = await read($, viewed)
    const path = asked || current.path
    if (!path) return { text: 'Usage: /view /full/path/to/file' }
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
    const { Box, Text, Markdown } = $.ui.resolve(e)
    const { path } = await read($, viewed)
    if (!path) return <Text dimColor>Nothing to show. Type /view /full/path/to/file</Text>

    let body = ''
    try {
      body = await $.fs.read(path)
    } catch {
      return <Text dimColor>File not found: {path}</Text>
    }
    if (body.length > 95000) body = body.slice(0, 95000) + '\n\n… (cut: file is longer than the pane can draw)'
    const isMarkdown = /\.(md|markdown|txt)$/i.test(path)
    const width = ((e.props as { bodyColumns?: number }).bodyColumns ?? e.viewport?.columns ?? 80) - 2
    if (!isMarkdown) {
      return (
        <Box flexDirection="column">
          <Text dimColor>{path}</Text>
          <Box overflowY="scroll"><Markdown text={'```\n' + body + '\n```'} /></Box>
        </Box>
      )
    }

    const drawTable = (head: string[], rows: string[][], n: number) => {
      const natural = head.map((h, k) => Math.max(plain(h).length, ...rows.map(r => plain(r[k] ?? '').length)))
      const w = columnWidths(natural, width)
      if (!w) return <Markdown key={`t${n}`} text={fitTables([`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n'), 0)} />
      const line = '─'.repeat(Math.min(width, w.reduce((a, b) => a + b, 0) + 3 * (w.length - 1)))
      const row = (r: string[], isHead: boolean, key: string) => (
        <Box key={key} flexDirection="row">
          {w.map((cw, k) => (
            <Box key={`${key}c${k}`} width={cw + (k < w.length - 1 ? 3 : 0)} paddingRight={k < w.length - 1 ? 3 : 0}>
              <Text bold={isHead || /^\*\*.*\*\*$/.test((r[k] ?? '').trim())}>{plain(r[k] ?? '')}</Text>
            </Box>
          ))}
        </Box>
      )
      return (
        <Box key={`t${n}`} flexDirection="column" marginY={1}>
          {row(head, true, `t${n}h`)}
          <Text dimColor>{line}</Text>
          {rows.map((r, q) => (
            <Box key={`t${n}r${q}`} flexDirection="column">
              {row(r, false, `t${n}r${q}x`)}
              {q < rows.length - 1 && <Text dimColor>{line}</Text>}
            </Box>
          ))}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Text dimColor>{path}</Text>
        <Box overflowY="scroll" flexDirection="column">
          {segments(body).map((seg, n) =>
            seg.kind === 'md' ? <Markdown key={`m${n}`} text={seg.text} /> : drawTable(seg.head, seg.rows, n),
          )}
        </Box>
      </Box>
    )
  })
}
