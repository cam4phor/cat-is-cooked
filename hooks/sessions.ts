// The project's sessions as a list: title, date, size and the days left before Claude Code's
// cleanup deletes each. Pure: file contents and times in, rows out. No I/O.

import { dayOf, isSessionId } from './transcript'

export { isSessionId }

export const SESSIONS = 'claude:sessions'


export const DAY_MS = 86_400_000
// A session with this many days left or fewer is shown as close to deletion.
export const CLOSE_DAYS = 7
export const DEFAULT_PERIOD = 30

export type SessionMeta = { id: string; path: string; title: string; start?: string; end?: string; size: number; mtimeMs: number }
export type SessionRow = { id: string; label: string; isClose: boolean; isCurrent: boolean }

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

// What a head and a tail of a session file say: its title (a custom one over an AI one, the
// last wins), else its first prompt's first 60 characters, and its first and last times.
export function metaFrom(head: string, tail: string): { title?: string; firstPrompt?: string; start?: string; end?: string } {
  let custom: string | undefined
  let ai: string | undefined
  let firstPrompt: string | undefined
  let start: string | undefined
  let end: string | undefined
  for (const text of [head, tail]) {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let e: any
      try { e = JSON.parse(line) } catch { continue }
      if (!e || typeof e !== 'object') continue
      if (e.type === 'custom-title' && str(e.customTitle)) custom = e.customTitle
      else if (e.type === 'ai-title' && str(e.aiTitle)) ai = e.aiTitle
      const at = str(e.timestamp)
      if (at && !isNaN(Date.parse(at))) { start ??= at; end = at }
      if (!firstPrompt && e.type === 'user' && !e.isMeta && !e.isSidechain && !e.isCompactSummary && typeof e.message?.content === 'string') {
        const p = oneLine(e.message.content)
        if (p) firstPrompt = p.slice(0, 60)
      }
    }
  }
  const title = custom ?? ai
  return { title: title ? oneLine(title) : undefined, firstPrompt, start, end }
}

export const daysLeft = (mtimeMs: number, now: number, period: number): number =>
  Math.max(0, Math.ceil(period - (now - mtimeMs) / DAY_MS))

const sizeOf = (n: number) =>
  n < 1024 ? `${n} B`
  : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`
  : n < 1024 ** 3 ? `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`
  : `${(n / 1024 ** 3).toFixed(1)} GB`

export function sessionRows(list: SessionMeta[], period: number, current: string, now: number): SessionRow[] {
  return [...list].sort((a, b) => b.mtimeMs - a.mtimeMs).map(s => {
    const isCurrent = s.id === current
    const left = daysLeft(s.mtimeMs, now, period)
    const when = isCurrent ? '(this one)' : `${left} day${left === 1 ? '' : 's'} left`
    return {
      id: s.id,
      label: `${s.title} · ${dayOf(new Date(s.mtimeMs))} · ${sizeOf(s.size)} · ${when}`,
      isClose: !isCurrent && left <= CLOSE_DAYS,
      isCurrent,
    }
  })
}

export function sessionsBanner(rows: SessionRow[], period: number, isDefault: boolean): string | undefined {
  const n = rows.filter(r => r.isClose).length
  if (!n) return undefined
  return `⚠ ${n} session${n === 1 ? '' : 's'} will be deleted by Claude Code within a week. "cleanupPeriodDays" in settings keeps them longer (now ${period}${isDefault ? ', the default' : ''}).`
}
