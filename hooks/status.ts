// The status page: what Claude needs from the person, what must stay in view, and where things are.
// What it holds and the rules for changing it; nothing here reads, writes or draws.
import type { Need, Place, Progress, Repo, StatusPage } from '../types'
import { clean, oneLine } from './text'

export const STATUS = 'claude:status'
export const EMPTY_STATUS: StatusPage = { sticky: [], needs: [], places: [], now: '', progress: null, dropped: [], written: [], dirs: [] }

const LINE = 120
const STICKY = 3
const NEEDS = 20
const PLACES = 8
const DROPPED = 50
const WRITTEN = 30
const DIRS = 8

// What Claude reads of the tool in every request, so it is short.
export const STATUS_SPEC = {
  name: 'status',
  title: 'Status page',
  description: "The person's status page, beside the chat: they look there instead of scrolling. A field you send replaces that part; one you leave out stays. "
    + 'Before you end a turn that waits on them, list it in needs; drop it once settled. '
    + 'For work of several steps, or a long wait, send progress as each step lands instead of writing progress messages. Plain short lines, no secrets.',
  inputSchema: {
    type: 'object',
    properties: {
      needs: { type: 'array', description: 'All you wait on them for: decisions, approvals, things to try', items: {
        type: 'object', properties: { text: { type: 'string' }, sticky: { type: 'boolean' } }, required: ['text'] } },
      sticky: { type: 'array', items: { type: 'string' }, description: 'Up to 3 lines always in view: the goal, a rule they set, a decision or deadline that still matters' },
      where: { type: 'array', description: 'Pull requests, links, key files', items: {
        type: 'object', properties: { label: { type: 'string' }, target: { type: 'string', description: 'https address or path' } }, required: ['label', 'target'] } },
      now: { type: 'string', description: 'What you are doing, in a few words' },
      progress: { type: 'object', properties: { done: { type: 'integer' }, total: { type: 'integer' } }, required: ['done', 'total'],
        description: 'Real steps done of all there are; total 0 takes the bar away' },
    },
  },
}

const cut = (text: string, most: number) => {
  const all = Array.from(text)
  return all.length <= most ? text : `${all.slice(0, most - 1).join('').trimEnd()}…`
}
export const statusLine = (text: unknown, most = LINE): string =>
  typeof text === 'string' ? cut(oneLine(clean(text)).replace(/\s+/g, ' ').trim(), most) : ''

// Two lines are the same when their words are.
const sameAs = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || text
const isIn = (text: string, list: readonly string[]) => list.some(t => sameAs(t) === sameAs(text))

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// What Claude sent, put on the page, and what it should know of the result.
export function applyReport(page: StatusPage, input: unknown, time = 0): { page: StatusPage; notes: string[] } {
  const notes: string[] = []
  if (!isRecord(input)) return { page, notes }
  const next = { ...page }
  const takenDown: string[] = []
  const unique = <T extends { text: string }>(items: T[]): T[] => {
    const kept: T[] = []
    for (const item of items) {
      if (!item.text || isIn(item.text, kept.map(k => k.text))) continue
      if (isIn(item.text, page.dropped)) takenDown.push(item.text)
      else kept.push(item)
    }
    return kept
  }
  if (Array.isArray(input.sticky)) {
    const lines = unique(input.sticky.map(text => ({ text: statusLine(text) }))).map(l => l.text)
    next.sticky = lines.slice(0, STICKY)
    if (lines.length > STICKY) notes.push(`Only ${STICKY} lines can be sticky. Left out: ${lines.slice(STICKY).join(' | ')}`)
  }
  if (Array.isArray(input.needs)) {
    next.needs = unique(input.needs.map((n): Need => {
      const text = statusLine(isRecord(n) ? n.text : n)
      return isRecord(n) && n.sticky === true ? { text, isSticky: true } : { text }
    })).slice(0, NEEDS)
  }
  if (Array.isArray(input.where)) {
    next.places = input.where.flatMap((p): Place[] => {
      const target = isRecord(p) && typeof p.target === 'string' ? oneLine(clean(p.target)).trim().slice(0, 500) : ''
      if (!target || (/^[a-z][a-z0-9+.-]*:/i.test(target) && !isWeb(target))) return []
      const label = statusLine((p as Record<string, unknown>).label, 40)
      return [{ label: label || target.replace(/\/+$/, '').split('/').pop() || target, target }]
    }).slice(0, PLACES)
  }
  if (typeof input.now === 'string') next.now = statusLine(input.now)
  if (isRecord(input.progress)) next.progress = progressOf(page.progress, input.progress, time)
  // A question is worth more than a line: it keeps its place first.
  const asks = next.needs.filter(n => n.isSticky)
  const room = STICKY - next.sticky.length
  if (asks.length > room) {
    const held = Math.max(room, 0)
    const loose = new Set(asks.slice(held).map(n => n.text))
    next.needs = next.needs.map(n => (loose.has(n.text) ? { text: n.text } : n))
    notes.push(`Only ${STICKY} lines can be sticky. Listed but not sticky: ${[...loose].join(' | ')}`)
  }
  if (takenDown.length) notes.push(`The person took down, so left out: ${takenDown.join(' | ')}`)
  return { page: next, notes }
}

// The bar's numbers. Its clock starts over with other work: another total, or fewer steps done.
function progressOf(was: Progress | null, sent: Record<string, unknown>, time: number): Progress | null {
  const whole = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : undefined)
  const total = whole(sent.total), done = whole(sent.done)
  if (total === undefined || done === undefined) return was
  if (total === 0) return null
  const isSame = was !== null && was.total === total && done >= was.done
  return { done: Math.min(done, total), total, since: isSame ? was.since : time }
}
export const isDone = (p: Progress | null) => p !== null && p.done >= p.total
// The work is over, so its full bar goes. One that isn't full stays: the work may go on in the background.
export const clearDone = (page: StatusPage): StatusPage => (isDone(page.progress) ? { ...page, progress: null } : page)

// "▰▰▰▱▱▱ 3 of 6 · 4 min". Full only when all is done, and never empty once a step is.
export function progressText(p: Progress, width: number, time: number): string {
  const raw = Math.round((p.done / p.total) * width)
  const full = p.done >= p.total ? width : p.done === 0 ? 0 : Math.min(width - 1, Math.max(1, raw))
  const minutes = Math.max(0, Math.floor((time - p.since) / 60000))
  const took = minutes < 1 ? '' : minutes < 60 ? ` · ${minutes} min` : ` · ${Math.floor(minutes / 60)} h ${minutes % 60} min`
  return `${'▰'.repeat(full)}${'▱'.repeat(width - full)} ${p.done} of ${p.total}${took}`
}

export const isWeb = (target: string) => /^https?:\/\//i.test(target)

// The lines that stay in view, questions first, and the questions that scroll.
export const splitStatus = (page: StatusPage): { top: { text: string; isNeed: boolean }[]; rest: Need[] } => ({
  top: [...page.needs.filter(n => n.isSticky).map(n => ({ text: n.text, isNeed: true })), ...page.sticky.map(text => ({ text, isNeed: false }))],
  rest: page.needs.filter(n => !n.isSticky),
})

// The person is done with a line: it goes, and is not put back.
export const takeDown = (page: StatusPage, text: string): StatusPage => ({
  ...page,
  sticky: page.sticky.filter(t => t !== text),
  needs: page.needs.filter(n => n.text !== text),
  dropped: [text, ...page.dropped.filter(t => t !== text)].slice(0, DROPPED),
})

// The question that a reply ends with: in its last paragraph, or in the one above a closing list of choices.
export function askedIn(reply: string): string | undefined {
  const blocks = clean(reply).replace(/^(`{3,}|~{3,})[\s\S]*?^\1[^\n]*$/gm, '\u0000').split(/\n\s*\n/)
    .map(b => b.trim()).filter(b => b && !/^(result|failed):/i.test(b))
  let last = blocks.pop() ?? ''
  if (last.split('\n').every(l => /^\s*([-*+]|\d+[.)])\s|^\s{2,}/.test(l))) last = blocks.pop() ?? ''
  const text = oneLine(last).replace(/^\s*needs input:\s*/i, '').replace(/\*\*|__|`/g, '').replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1')
  // A sentence ends at a mark with a space after it: "0.15.0" and "a.md" go on.
  const ask = text.split(/(?<=[.!?]["')\]]?)\s+/).filter(s => /\?["')\]]?$/.test(s)).pop()
  return ask ? statusLine(ask) || undefined : undefined
}

// Whether a question is on the list already, in much the same words.
export function isAsked(ask: string, needs: readonly Need[]): boolean {
  const words = (t: string) => new Set(sameAs(t).split(' ').filter(w => w.length > 2 || /\d/.test(w)))
  const asked = words(ask)
  return needs.some(n => {
    const listed = words(n.text)
    const shared = [...listed].filter(w => asked.has(w)).length
    return sameAs(n.text) === sameAs(ask) || (shared >= 2 && shared * 2 >= Math.min(listed.size, asked.size))
  })
}

// The question a finished reply ends with, when Claude didn't list it. `didList`: it listed some in this turn.
export function addAsked(page: StatusPage, reply: string, didList: boolean): StatusPage {
  const ask = didList ? undefined : askedIn(reply)
  if (!ask || isAsked(ask, page.needs) || isIn(ask, page.dropped)) return page
  return { ...page, needs: [...page.needs, { text: ask, isAuto: true as const }].slice(-NEEDS) }
}
// The person wrote back: the questions that the viewer added by itself go.
export const settleAsked = (page: StatusPage): StatusPage =>
  page.needs.some(n => n.isAuto) ? { ...page, needs: page.needs.filter(n => !n.isAuto) } : page

// The folders a shell command goes to, as far as its text says.
export const foldersIn = (command: string): string[] =>
  [...command.matchAll(/(?:^|[\n;&|(])\s*(?:cd|git\s+-C)\s+(?:"([^"$`\n]+)"|'([^'\n]+)'|([^\s;&|()"'$`]+))(?=\s|[;&|)]|$)/g)]
    .map(m => m[1] ?? m[2] ?? m[3] ?? '').filter(p => /^(\/|~\/)/.test(p))

// Where Claude works, newest first: a file it wrote, or folders its commands went to.
export function noteWork(page: StatusPage, work: { file?: string; dirs?: readonly string[] }): StatusPage {
  const dirs = work.file ? [work.file.slice(0, work.file.lastIndexOf('/')) || '/'] : [...(work.dirs ?? [])].reverse()
  const front = (list: readonly string[], items: readonly string[], most: number) =>
    (items.every((t, k) => list[k] === t) ? list as string[] : [...new Set([...items, ...list])].slice(0, most))
  const next = { ...page, written: front(page.written, work.file ? [work.file] : [], WRITTEN), dirs: front(page.dirs, dirs, DIRS) }
  return next.written === page.written && next.dirs === page.dirs ? page : next
}

// `git status --porcelain --branch`, as one line of the page.
export function repoFrom(root: string, status: string): Repo {
  const lines = status.split('\n').filter(Boolean)
  const head = lines.find(l => l.startsWith('## '))?.slice(3) ?? ''
  const branch = head.startsWith('HEAD (no branch)') ? 'no branch'
    : head.replace(/^(No commits yet on|Initial commit on) /, '').replace(/\.\.\..*$/, '').replace(/ \[.*\]$/, '')
  return { root, branch, changed: lines.filter(l => !l.startsWith('## ')).length }
}

// A report's row in the chat: one line of what it changed.
export function reportLine(input: unknown): string {
  if (!isRecord(input)) return 'status page'
  const p = isRecord(input.progress) && Number(input.progress.total) > 0 ? `${statusLine(String(input.progress.done), 8)} of ${statusLine(String(input.progress.total), 8)}` : ''
  const needs = Array.isArray(input.needs) && input.needs.length ? `needs you: ${input.needs.length}` : ''
  return ['status page', p, statusLine(input.now, 60), needs].filter(Boolean).join(' · ')
}

// The line under the prompt: the bar with what is under way, and how much waits on the person.
export const statusHint = (page: StatusPage, time = 0): string | undefined => {
  const parts = [
    ...(page.progress ? [`${progressText(page.progress, 10, time)}${page.now ? ` · ${cut(page.now, 40)}` : ''}`] : []),
    ...(page.needs.length ? [`● ${page.needs.length} need${page.needs.length === 1 ? 's' : ''} you · /view --status`] : []),
  ]
  return parts.join('   ') || undefined
}

// The page as Claude reads it back, so that it knows what stands.
export const reportText = (page: StatusPage, notes: readonly string[]): string => [
  'On the page now:',
  `needs: ${page.needs.map(n => `${n.text}${n.isSticky ? ' (sticky)' : ''}`).join(' | ') || 'none'}`,
  `sticky: ${page.sticky.join(' | ') || 'none'}`,
  `where: ${page.places.map(p => `${p.label} ${p.target}`).join(' | ') || 'none'}`,
  ...(page.progress ? [`progress: ${page.progress.done} of ${page.progress.total}`] : []),
  ...notes,
].join('\n')
