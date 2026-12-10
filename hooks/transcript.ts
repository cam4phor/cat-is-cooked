// Pure transcript parsing: JSONL lines in, nodes/turns/Markdown out. No I/O.

export type Turn = (
  | { kind: 'prompt'; uuid: string; at: string; text: string }
  | { kind: 'reply'; uuid: string; at: string; text: string; tools: string[] }
  | { kind: 'compact'; uuid: string; at: string; trigger: string; pre: number; post: number; keptFrom?: string }
  | { kind: 'summary'; uuid: string; at: string; text: string }
) & { aliases?: string[] } // aliases: uuids of turn-less path nodes just before this turn
export type Node = { uuid: string; parent?: string; turn?: Turn }
export type Parent = { id: string; via: 'compact' | 'clear' | 'fork' | 'launch' }
export type Parsed = { nodes: Node[]; parents: Parent[]; title?: string; leaf?: string }

// Session ids go into a file path: only UUID-like ones are ever followed or opened.
export const isSessionId = (id: string) => /^[A-Za-z0-9-]{1,64}$/.test(id)

const VIA = ['compact', 'clear', 'fork', 'launch'] as const
const ARG_KEYS = ['file_path', 'path', 'pattern', 'command']

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

function toolLine(b: any): string {
  const input = b?.input ?? {}
  let arg = ''
  for (const k of ARG_KEYS) {
    const v = str(input[k])
    if (v !== undefined) { arg = v; break }
  }
  return `${String(b?.name ?? 'Tool')}(${arg.replace(/\s+/g, ' ').slice(0, 60)})`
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
    if (typeof content !== 'string') return undefined
    if (e.isCompactSummary) return { kind: 'summary', uuid, at, text: content }
    return { kind: 'prompt', uuid, at, text: content }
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
  let parents: Parent[] | undefined
  let custom: string | undefined
  let ai: string | undefined
  let leaf: string | undefined
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let e: any
    try { e = JSON.parse(line) } catch { continue }
    if (!e || typeof e !== 'object') continue
    if (e.type === 'custom-title' && str(e.customTitle)) custom = e.customTitle
    else if (e.type === 'ai-title' && str(e.aiTitle)) ai = e.aiTitle
    else if (e.type === 'last-prompt' && str(e.leafUuid)) leaf = e.leafUuid
    else if (e.type === 'derived-from' && !parents && Array.isArray(e.sessions)) {
      const list = e.sessions.filter((s: any) => s && typeof s.id === 'string' && isSessionId(s.id) && s.id !== selfId && (VIA as readonly string[]).includes(s.via))
      parents = list.map((s: any) => ({ id: String(s.id), via: s.via }))
    }
    const uuid = str(e.uuid)
    if (!uuid) continue
    nodes.push({ uuid, parent: str(e.parentUuid) ?? str(e.logicalParentUuid), turn: turnOf(e, uuid) })
  }
  return { nodes, parents: parents ?? [], title: custom ?? ai, leaf: leaf ?? nodes[nodes.length - 1]?.uuid }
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
const REWOUND = '*↺ rewound here · an earlier attempt is not shown*'
const KEPT = "*kept in Claude's memory*"

export function historyMarkdown(turns: Turn[], rewoundAt: string[], _now: number): string {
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
  const rewindMark = (...ids: string[]) => { if (ids.some(i => rewoundAt.includes(i))) out.push(REWOUND) }
  const cut = (c: Extract<Turn, { kind: 'compact' }>) => { dayHeading(c.at); out.push('---', `## ${compactHeading(c)}`) }

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]
    if (!t) continue
    for (const c of cutBefore.get(t.uuid) ?? []) cut(c)
    const kept = keptMark.has(t.uuid) ? [KEPT] : []
    if (t.kind === 'compact') {
      if (!placed.has(t.uuid)) cut(t)
    } else if (t.kind === 'summary') {
      out.push(`*Summary written at this point (${t.text.length} characters)*`)
    } else if (t.kind === 'prompt') {
      dayHeading(t.at)
      const first = t.text.split('\n').find(l => l.trim()) ?? ''
      out.push([`## You · ${hhmm(new Date(t.at))} · ${first.slice(0, 50)}`, ...kept, quote(t.text)].join('\n\n'))
      rewindMark(t.uuid)
    } else {
      dayHeading(t.at)
      const group: Extract<Turn, { kind: 'reply' }>[] = [t]
      while (i + 1 < turns.length && turns[i + 1]?.kind === 'reply' && !cutBefore.has(turns[i + 1]!.uuid) && !keptMark.has(turns[i + 1]!.uuid)) {
        group.push(turns[++i] as Extract<Turn, { kind: 'reply' }>)
      }
      const body: string[] = [`**Claude** · ${hhmm(new Date(t.at))}`, ...kept]
      for (const r of group) {
        if (r.text) body.push(r.text)
        if (r.tools.length) body.push(r.tools.map(x => `\`● ${x}\``).join('\n'))
      }
      out.push(body.join('\n\n'))
      rewindMark(...group.map(g => g.uuid))
    }
  }
  return out.join('\n\n')
}
