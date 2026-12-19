// The status page: what Claude needs from the person, what must stay in view, and where things are.
// What it holds and the rules for changing it; nothing here reads, writes or draws.
import type { Need, Place, Progress, StatusPage } from '../types'
import { clean, oneLine } from './text'

export const STATUS = 'claude:status'
export const EMPTY_STATUS: StatusPage = { sticky: [], needs: [], places: [], now: '', progress: null, dropped: [], settled: [], written: [], dirs: [] }

const LINE = 120
const STICKY = 3
const NEEDS = 20
const PLACES = 8
const DROPPED = 50
const WRITTEN = 30
const DIRS = 24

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

// Two lines are the same when their words are. "C", "C++" and "C#" are three words.
const sameAs = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').replace(/(^|\s)[+#]+/g, '$1').trim() || text
const isIn = (text: string, list: readonly string[]) => list.some(t => sameAs(t) === sameAs(text))

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// What Claude sent, put on the page, and what it should know of the result.
export function applyReport(page: StatusPage, input: unknown, time = 0): { page: StatusPage; notes: string[] } {
  const notes: string[] = []
  if (!isRecord(input)) return { page, notes }
  const next = { ...page }
  const takenDown: string[] = []
  const unique = <T extends { text: string }>(items: T[], gone: readonly string[]): T[] => {
    const kept: T[] = []
    for (const item of items) {
      if (!item.text || isIn(item.text, kept.map(k => k.text))) continue
      if (isIn(item.text, gone)) takenDown.push(item.text)
      else kept.push(item)
    }
    return kept
  }
  if (Array.isArray(input.sticky)) {
    const lines = unique(input.sticky.map(text => ({ text: statusLine(text) })), page.dropped).map(l => l.text)
    next.sticky = lines.slice(0, STICKY)
    if (lines.length > STICKY) notes.push(`Only ${STICKY} lines can be sticky. Left out: ${lines.slice(STICKY).join(' | ')}`)
  }
  if (Array.isArray(input.needs)) {
    const before = takenDown.length
    next.needs = unique(input.needs.map((n): Need => {
      const text = statusLine(isRecord(n) ? n.text : n)
      return isRecord(n) && n.sticky === true ? { text, isSticky: true } : { text }
    }), page.settled).slice(0, NEEDS)
    // Left out once, and Claude is told: from then on, the same words are a new question.
    next.settled = []
    const asked = takenDown.splice(before)
    if (asked.length) notes.push(`The person took down, so left out: ${asked.join(' | ')}. List it again only if you ask it anew`)
  }
  if (Array.isArray(input.where)) {
    const odd: string[] = []
    next.places = input.where.flatMap((p): Place[] => {
      const target = isRecord(p) && typeof p.target === 'string' ? oneLine(clean(p.target)).trim().slice(0, 500) : ''
      if (!target || (!isWeb(target) && !isPath(target))) {
        if (target) odd.push(target)
        return []
      }
      const label = statusLine((p as Record<string, unknown>).label, 40)
      return [{ label: label || target.replace(/\/+$/, '').split('/').pop() || target, target }]
    }).slice(0, PLACES)
    if (odd.length) notes.push(`Not a web address or a path, so left out: ${odd.map(t => cut(t, 60)).join(' | ')}`)
  }
  if (typeof input.now === 'string') next.now = statusLine(input.now)
  if (isRecord(input.progress)) next.progress = progressOf(page.progress, input.progress, time)
  // The lines take their room first. A question without any still shows, in the list.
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
  return { done: Math.min(done, total), total, since: isSame ? was.since : time, at: time }
}
export const isDone = (p: Progress | null) => p !== null && p.done >= p.total
// The work is over, so its full bar goes, and what was under way with it. A bar that isn't full
// stays: the work may go on in the background.
export const clearDone = (page: StatusPage): StatusPage => (isDone(page.progress) ? clearBar(page) : page)
export const clearBar = (page: StatusPage): StatusPage => (page.progress || page.now ? { ...page, progress: null, now: '' } : page)

const span = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`)
const QUIET = 60

// "▰▰▰▱▱▱ 3 of 6 · 4 min". Full only when all is done, and never empty once a step is. After an hour
// without a report it says so, as the work may have stopped.
export function progressText(p: Progress, width: number, time: number): string {
  const raw = Math.round((p.done / p.total) * width)
  const full = p.done >= p.total ? width : p.done === 0 ? 0 : Math.min(width - 1, Math.max(1, raw))
  const since = (from: number) => Math.max(0, Math.floor((time - from) / 60000))
  const quiet = since(p.at), minutes = since(p.since)
  const took = quiet >= QUIET ? ` · last step ${span(quiet)} ago` : minutes < 1 ? '' : ` · ${span(minutes)}`
  return `${'▰'.repeat(full)}${'▱'.repeat(width - full)} ${p.done} of ${p.total}${took}`
}

export const isWeb = (target: string) => /^https?:\/\//i.test(target)
// "a.md:40" is a file at a line; "javascript:…" and "localhost:3000" are addresses of another kind.
export const isPath = (target: string) => !/^[a-z][a-z0-9+.-]*:/i.test(target) || /^[^:/]*\.[^:/]*:\d+$/.test(target)

// The lines that stay in view, questions first, and the questions that scroll.
export const splitStatus = (page: StatusPage): { top: { text: string; isNeed: boolean }[]; rest: Need[] } => ({
  top: [...page.needs.filter(n => n.isSticky).map(n => ({ text: n.text, isNeed: true })), ...page.sticky.map(text => ({ text, isNeed: false }))],
  rest: page.needs.filter(n => !n.isSticky),
})

// The person is done with a line. A sticky line is not put back. A question is kept out of the next
// list only, which Claude may still send from memory: the same words later are a new question.
export const takeDown = (page: StatusPage, text: string, isNeed: boolean): StatusPage => {
  const gone = (list: readonly string[]) => [text, ...list.filter(t => t !== text)].slice(0, DROPPED)
  return isNeed
    ? { ...page, needs: page.needs.filter(n => n.text !== text), settled: gone(page.settled) }
    : { ...page, sticky: page.sticky.filter(t => t !== text), dropped: gone(page.dropped) }
}

// The questions that a reply ends with: in its last paragraph, in a closing list of them, or in the
// paragraph above a closing list of choices, a table or a code block.
export function askedIn(reply: string): string[] {
  const blocks = clean(reply).replace(/？/g, '? ').replace(/^(`{3,}|~{3,})[\s\S]*?^\1[^\n]*$/gm, '\n\n\u0000\n\n').split(/\n\s*\n/)
    .map(b => b.trim()).filter(b => b && !/^(result|failed):/i.test(b))
  const plain = (text: string) => oneLine(text).replace(/\*\*|__|`/g, '').replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1').replace(/\s+/g, ' ').trim()
  const isItem = (l: string) => /^\s*([-*+]|\d+[.)])\s/.test(l)
  // Steps over what can follow a question without being one: code, a rule, a table, a quote.
  const isAside = (b: string) => b === '\u0000' || /^([-*_])(\s*\1){2,}$/.test(b) || b.split('\n').every(l => /^\s*[|>]/.test(l))
  let last = blocks.pop() ?? ''
  while (last && isAside(last)) last = blocks.pop() ?? ''
  // A list: its items, with those of the blocks above that go on with it.
  const items: string[] = []
  while (last && last.split('\n').every(l => isItem(l) || /^\s{2,}/.test(l)) && isItem(last)) {
    items.unshift(...last.split(/\n(?=\s*(?:[-*+]|\d+[.)])\s)/).map(l => plain(l.replace(/^\s*([-*+]|\d+[.)])\s+/, ''))))
    last = blocks.pop() ?? ''
  }
  const listed = items.filter(t => /\?$/.test(t))
  if (listed.length) return listed.slice(-LISTED).map(t => statusLine(t))
  // A lead-in and its list without a blank line between.
  const lines = last.split('\n'), first = lines.findIndex(isItem)
  if (first > 0 && lines.slice(first).every(l => isItem(l) || /^\s{2,}/.test(l))) {
    const own = lines.slice(first).filter(isItem).map(l => plain(l.replace(/^\s*([-*+]|\d+[.)])\s+/, ''))).filter(t => /\?$/.test(t))
    if (own.length) return own.slice(-LISTED).map(t => statusLine(t))
    last = lines.slice(0, first).join('\n')
  }
  // A sentence ends at a mark with a space after it: "0.15.0" and "a.md" go on.
  const sentences = plain(last).replace(/^needs input:\s*/i, '').split(/(?<=[.!?]["')\]]?)\s+/)
  // With more said after it, it may be Claude's own: "Why did it fail? The cache was stale." asks
  // nobody, nor does one within quotes. One of that kind counts if it speaks to the person.
  const isOwn = (s: string) => /^(why|how|what|who|where|when|is|are|was|were|does|did|has|have)\b/i.test(s)
    && !/\b(you|your)\b|\b(should|shall|can|may|are) (I|we)\b|\b(ok|okay)\b/i.test(s)
  const ask = sentences.filter((s, k) => (k === sentences.length - 1 ? /\?["')\]]?$/.test(s) : /\?[)\]]?$/.test(s) && !isOwn(s))).pop()
  const line = ask ? statusLine(ask) : ''
  return line ? [line] : []
}
const LISTED = 5

// Words that say that something is asked, not what.
const ASKING = new Set(('a an the this that these those it its is are be do does did to of on in into for with and or so now then please ok okay '
  + 'i me my we us our you your want wants would like should shall could can may will let need needs know tell think if').split(' '))
// Whether a question is on the list already, in much the same words. Unsure, no: one too many on the
// list is better than one that is missing.
export function isAsked(ask: string, needs: readonly Need[]): boolean {
  const words = (t: string) => new Set(sameAs(t).split(' ').filter(w => w && !ASKING.has(w)))
  const asked = words(ask)
  const numbers = (of: Set<string>) => [...of].filter(w => /\d/.test(w)).sort().join(' ')
  return needs.some(n => {
    if (sameAs(n.text) === sameAs(ask)) return true
    const listed = words(n.text)
    const shared = [...listed].filter(w => asked.has(w)).length
    // One says all that the other says: "push the docs branch" and "delete the docs branch" are two.
    const least = Math.min(listed.size, asked.size)
    return least > 0 && shared === least && numbers(listed) === numbers(asked) && (least >= 2 || listed.size === asked.size)
  })
}

// The questions a finished reply ends with, when Claude didn't list any. `didList`: it listed some in this turn.
export function addAsked(page: StatusPage, reply: string, didList: boolean): StatusPage {
  if (didList) return page
  const needs = [...page.needs]
  for (const text of askedIn(reply)) if (!isAsked(text, needs)) needs.push({ text, isAuto: true })
  return needs.length === page.needs.length ? page : { ...page, needs: needs.slice(-NEEDS) }
}
// The person wrote back: the questions that the viewer added by itself go.
export const settleAsked = (page: StatusPage): StatusPage =>
  page.needs.some(n => n.isAuto) ? { ...page, needs: page.needs.filter(n => !n.isAuto) } : page

// The folders a shell command goes to, as far as its text says.
export const foldersIn = (command: string): string[] =>
  [...command.matchAll(/(?:^|[\n;&|(])[ \t]*(?:cd|git[ \t]+-C)[ \t]+(?:"([^"$`\n]+)"|'([^'\n]+)'|([^\s;&|()"'$`]+))(?=\s|[;&|)]|$)/g)]
    .map(m => m[1] ?? m[2] ?? m[3] ?? '').filter(p => /^(\/|~\/)/.test(p))

// Where Claude works, newest first: a file it wrote, or folders its commands went to.
export function noteWork(page: StatusPage, work: { file?: string; dirs?: readonly string[] }): StatusPage {
  const dirs = work.file ? [work.file.slice(0, work.file.lastIndexOf('/')) || '/'] : [...(work.dirs ?? [])].reverse()
  const front = (list: readonly string[], items: readonly string[], most: number) =>
    (items.every((t, k) => list[k] === t) ? list as string[] : [...new Set([...items, ...list])].slice(0, most))
  const next = { ...page, written: front(page.written, work.file ? [work.file] : [], WRITTEN), dirs: front(page.dirs, dirs, DIRS) }
  return next.written === page.written && next.dirs === page.dirs ? page : next
}

// The filters in `git config --list --show-scope --name-only -z`: those the person set for all
// their repositories, by name, or undefined when there may be one that a repository brought along.
export function ownFilters(list: string): string[] | undefined {
  const parts = list.split('\0')
  if (parts.pop() !== '' || parts.length % 2) return undefined
  const names = new Set<string>()
  for (let k = 0; k < parts.length; k += 2) {
    const key = parts[k + 1] ?? ''
    if (!/^filter\./i.test(key)) continue
    if (!/^(system|global)$/.test(parts[k] ?? '') || key.includes('\uFFFD')) return undefined
    names.add(key.replace(/\.[^.]*$/, ''))
  }
  return [...names]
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
