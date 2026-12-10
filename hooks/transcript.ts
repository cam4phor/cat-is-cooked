// Pure transcript parsing: JSONL lines in, nodes/turns/Markdown out. No I/O.

export type Turn = (
  | { kind: 'prompt'; uuid: string; at: string; text: string }
  | { kind: 'reply'; uuid: string; at: string; text: string; tools: string[] }
  | { kind: 'compact'; uuid: string; at: string; trigger: string; pre: number; post: number; keptFrom?: string }
  | { kind: 'summary'; uuid: string; at: string; text: string }
) & { aliases?: string[] } // aliases: uuids of turn-less path nodes just before this turn
export type Node = { uuid: string; parent?: string; turn?: Turn }
export type Parent = { id: string; via: 'compact' | 'clear' | 'fork' | 'launch' }
// lineage: from a "derived-from" entry, the file this session went on from (`parent`, a
// compact or clear) and the one it was forked or launched from (`link`).
export type Lineage = { parent?: Parent; link?: Parent }
export type Parsed = { nodes: Node[]; lineage?: Lineage; title?: string; leaf?: string }

// Session ids go into a file path: only UUID-like ones are ever followed or opened.
export const isSessionId = (id: string) => /^[A-Za-z0-9-]{1,64}$/.test(id)

const VIA = ['compact', 'clear', 'fork', 'launch'] as const
const ARG_KEYS = ['file_path', 'path', 'pattern', 'command']
// A tool line keeps this much of its argument; it is cut shorter when drawn, after home
// paths are shortened, so a cut never leaves part of the home folder showing.
const ARG_KEPT = 400
export const TOOL_ARG_SHOWN = 60
const SHORT = 80

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
// The first n characters, never half of one (an emoji is two UTF-16 units).
export const cutChars = (s: string, n: number) => (s.length <= n ? s : Array.from(s).slice(0, n).join(''))
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

// What a call is about: a path, pattern or command; an agent's description; a message's
// recipient (and its summary when short); else the input's first short text. Nothing: no parens.
function toolLine(b: any): string {
  const input = b?.input && typeof b.input === 'object' ? b.input : {}
  const name = String(b?.name ?? 'Tool')
  let arg: string | undefined
  if (name === 'Agent' || name === 'Task') arg = str(input.description)
  else if (name === 'SendMessage') {
    const to = str(input.to)
    const summary = str(input.summary)
    arg = to && summary && oneLine(summary).length <= 40 ? `${to} · ${summary}` : to
  }
  if (arg === undefined) for (const k of ARG_KEYS) if ((arg = str(input[k])) !== undefined) break
  if (arg === undefined) arg = Object.values(input).find((v): v is string => typeof v === 'string' && !!v.trim() && v.length <= SHORT)
  const shown = arg === undefined ? '' : cutChars(oneLine(arg), ARG_KEPT)
  return shown ? `${name}(${shown})` : name
}

// What the person typed, from a user entry: undefined for anything else (a notification,
// a tool's result, a command's output). A slash command shows as typed ("/model sonnet"),
// a shell command as "! ls"; an image as "[image]".
const NOT_TYPED = /^\s*<(?:task-notification|bash-stdout|bash-stderr|local-command-stdout|local-command-stderr)>/
const INTERRUPTED = /^\[Request interrupted by user/
export function typedPrompt(e: any): string | undefined {
  if (!e || e.type !== 'user' || e.isMeta || e.isSidechain || e.isCompactSummary) return undefined
  const origin = e.origin?.kind
  if (origin !== undefined && origin !== 'human') return undefined
  const content = e.message?.content
  let text: string
  if (typeof content === 'string') text = content
  else if (Array.isArray(content) && content.length && content[0]?.type !== 'tool_result') {
    const texts = content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text as string)
    const images = content.filter((b: any) => b?.type === 'image').map(() => '[image]')
    text = [...texts, ...(images.length ? [images.join(' ')] : [])].join('\n\n')
  } else return undefined
  if (NOT_TYPED.test(text) || INTERRUPTED.test(text.trim())) return undefined
  if (/^\s*<command-(?:name|message)>/.test(text)) {
    const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]?.trim()
    if (!name) return undefined
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim()
    return args ? `${name} ${args}` : name
  }
  const bash = /^\s*<bash-input>([\s\S]*?)<\/bash-input>/.exec(text)
  if (bash) return `! ${bash[1]}`
  return text.trim() ? text : undefined
}

function turnOf(e: any, uuid: string): Turn | undefined {
  if (e.isSidechain || e.isMeta) return undefined
  const at = str(e.timestamp) ?? ''
  if (e.type === 'system' && e.subtype === 'compact_boundary') {
    const m = e.compactMetadata ?? {}
    return {
      kind: 'compact', uuid, at, trigger: str(m.trigger) ?? 'auto',
      pre: Number(m.preTokens) || 0, post: Number(m.postTokens) || 0,
      keptFrom: str(m.preservedSegment?.headUuid),
    }
  }
  const content = e.message?.content
  if (e.type === 'user') {
    if (e.isCompactSummary) return typeof content === 'string' ? { kind: 'summary', uuid, at, text: content } : undefined
    const text = typedPrompt(e)
    return text === undefined ? undefined : { kind: 'prompt', uuid, at, text }
  }
  if (e.type === 'assistant' && Array.isArray(content)) {
    const text = content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n\n')
    const tools = content.filter((b: any) => b?.type === 'tool_use').map(toolLine)
    if (!text && !tools.length) return undefined
    return { kind: 'reply', uuid, at, text, tools }
  }
  return undefined
}

export function parseLines(text: string, selfId: string): Parsed {
  const nodes: Node[] = []
  let lineage: Lineage | undefined
  let custom: string | undefined
  let ai: string | undefined
  let leaf: string | undefined   // the last entry on the main path, in file order
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let e: any
    try { e = JSON.parse(line) } catch { continue }
    if (!e || typeof e !== 'object') continue
    if (e.type === 'custom-title' && str(e.customTitle)) custom = e.customTitle
    else if (e.type === 'ai-title' && str(e.aiTitle)) ai = e.aiTitle
    else if (e.type === 'derived-from' && !lineage && Array.isArray(e.sessions)) {
      // The list grows with each move, oldest first: the nearest ancestor is the last one.
      const list: Parent[] = e.sessions
        .filter((s: any) => s && typeof s.id === 'string' && isSessionId(s.id) && s.id !== selfId && (VIA as readonly string[]).includes(s.via))
        .map((s: any) => ({ id: String(s.id), via: s.via }))
      lineage = {
        parent: list.findLast(p => p.via === 'compact' || p.via === 'clear'),
        link: list.findLast(p => p.via === 'fork' || p.via === 'launch'),
      }
    }
    const uuid = str(e.uuid)
    if (!uuid) continue
    nodes.push({ uuid, parent: str(e.parentUuid) ?? str(e.logicalParentUuid), turn: turnOf(e, uuid) })
    if (!e.isSidechain) leaf = uuid
  }
  // Not "last-prompt": its leafUuid is the prompt, and the replies after it go on past it.
  return { nodes, lineage, title: custom ?? ai, leaf }
}

export function walkBack(nodes: Node[], from: string | undefined, strays: Set<string> = new Set()) {
  const shown: Turn[] = []
  const rewound: string[] = []
  let target = from
  let pending: string[] = [] // turn-less path nodes seen since the last shown turn (newest first)
  const flush = () => {
    const last = shown[shown.length - 1]
    if (last && pending.length) last.aliases = [...pending].reverse()
    pending = []
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]
    if (!n) continue
    if (target !== undefined && n.uuid === target) {
      if (n.turn) { flush(); shown.push(n.turn) } else pending.push(n.uuid)
      if (strays.has(n.uuid) && !rewound.includes(n.uuid)) rewound.push(n.uuid)
      target = n.parent
    } else if (n.turn?.kind === 'prompt' && n.parent) {
      strays.add(n.parent)
    }
  }
  flush()
  return { shown: shown.reverse(), next: target, rewoundAt: rewound.reverse() }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const p2 = (n: number) => String(n).padStart(2, '0')
export const hhmm = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}`
export const dayOf = (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()]}`
const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

export const compactHeading = (t: Extract<Turn, { kind: 'compact' }>): string => {
  const d = new Date(t.at)
  return `\`✂ Compacted · ${dayOf(d)} ${hhmm(d)} (${t.trigger}) · Claude's context went from ${k(t.pre)} to ${k(t.post)} tokens\``
}

const quote = (s: string) => s.split('\n').map(l => `> ${l}`).join('\n')

// Claude's own headings go two levels down (# becomes ###, at most ######), so a reply never
// ends the "## You" section it belongs to or crowds the outline. Lines in code fences stay.
export function demoteHeadings(text: string): string {
  let fence: string | undefined
  return text.split('\n').map(line => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (f) {
      if (fence === undefined) fence = f
      else if (f[0] === fence[0] && f.length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) fence = undefined
      return line
    }
    if (fence !== undefined) return line
    const h = /^( {0,3})(#{1,6})(?=\s|$)/.exec(line)
    return h ? `${h[1]}${'#'.repeat(Math.min(6, h[2]!.length + 2))}${line.slice(h[0].length)}` : line
  }).join('\n')
}

// Every home-folder path in a text written from "~" (the user's name stays off the screen).
export function tildeAll(text: string, home: string | undefined): string {
  if (!home || home === '/' || !text.includes(home)) return text
  const at = new RegExp(`(?<![\\w.-])${home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|$|[^\\w.-])`, 'g')
  return text.replace(at, '~')
}

// A tool line as drawn: home paths shortened first, then its argument cut.
const toolShown = (line: string, home: string | undefined): string => {
  const open = line.indexOf('(')
  if (open < 0 || !line.endsWith(')')) return line
  return `${line.slice(0, open)}(${cutChars(tildeAll(line.slice(open + 1, -1), home), TOOL_ARG_SHOWN)})`
}
const REWOUND = '*↺ rewound here · an earlier attempt is not shown*'
const KEPT = "*kept in Claude's memory*"

export function historyMarkdown(turns: Turn[], rewoundAt: string[], _now: number, home?: string): string {
  // Where each compact's cut line goes: before its keptFrom turn when that is shown earlier.
  const cutBefore = new Map<string, Extract<Turn, { kind: 'compact' }>[]>()
  const placed = new Set<string>()
  const keptMark = new Set<string>()
  turns.forEach((t, i) => {
    if (t.kind !== 'compact' || !t.keptFrom) return
    const ki = turns.findIndex(x => x.uuid === t.keptFrom || x.aliases?.includes(t.keptFrom!))
    const head = turns[ki]
    if (!head || ki >= i) return
    cutBefore.set(head.uuid, [...(cutBefore.get(head.uuid) ?? []), t])
    placed.add(t.uuid)
    keptMark.add(head.uuid)
  })

  const out: string[] = []
  let day = ''
  const dayHeading = (at: string) => {
    const d = new Date(at)
    if (isNaN(d.getTime())) return
    const s = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    if (s !== day) { day = s; out.push(`# ${dayOf(d)}`) }
  }
  // A rewind from a turn's own entry is marked after it; from a turn-less entry just before
  // a turn (one of its aliases), before that turn: where the earlier attempt branched off.
  const rewindMark = (...ids: string[]) => { if (ids.some(i => rewoundAt.includes(i))) out.push(REWOUND) }
  const cut = (c: Extract<Turn, { kind: 'compact' }>) => { dayHeading(c.at); out.push('---', `## ${compactHeading(c)}`) }

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]
    if (!t) continue
    rewindMark(...(t.aliases ?? []))
    for (const c of cutBefore.get(t.uuid) ?? []) cut(c)
    const kept = keptMark.has(t.uuid) ? [KEPT] : []
    if (t.kind === 'compact') {
      if (!placed.has(t.uuid)) cut(t)
    } else if (t.kind === 'summary') {
      out.push(`*Summary written at this point (${t.text.length} characters)*`)
    } else if (t.kind === 'prompt') {
      dayHeading(t.at)
      const first = t.text.split('\n').find(l => l.trim()) ?? ''
      out.push([`## You · ${hhmm(new Date(t.at))} · ${cutChars(first, 50)}`, ...kept, quote(t.text)].join('\n\n'))
      rewindMark(t.uuid)
    } else {
      dayHeading(t.at)
      const group: Extract<Turn, { kind: 'reply' }>[] = [t]
      while (i + 1 < turns.length && turns[i + 1]?.kind === 'reply' && !cutBefore.has(turns[i + 1]!.uuid) && !keptMark.has(turns[i + 1]!.uuid)) {
        group.push(turns[++i] as Extract<Turn, { kind: 'reply' }>)
      }
      const body: string[] = [`**Claude** · ${hhmm(new Date(t.at))}`, ...kept]
      for (const r of group) {
        if (r.text) body.push(demoteHeadings(r.text))
        if (r.tools.length) body.push(r.tools.map(x => `\`● ${toolShown(x, home)}\``).join('\n'))
      }
      out.push(body.join('\n\n'))
      rewindMark(...group.flatMap((g, k) => (k === 0 ? [g.uuid] : [g.uuid, ...(g.aliases ?? [])])))
    }
  }
  return out.join('\n\n')
}
