// Pure folder-tree model: turns folder listings into the rows of a tree, within a row and
// character budget. Reads nothing itself; callers pass in the listings they already have.

export type Entry = { name: string; kind: 'dir' | 'file' | 'broken' | 'other'; size: number; isLink: boolean }
export type Listing = { status: 'ok' | 'loading' | 'slow' | 'refused'; entries: Entry[]; mtimeMs: number }
// Raw absolute paths. `more` is the number of extra pages of PAGE entries per folder.
export type TreeState = { open: string[]; more: Record<string, number>; at: string }
export type Row =
  | { type: 'dir'; path: string; name: string; depth: number; isOpen: boolean; isLink: boolean; count?: number }
  | { type: 'file'; path: string; name: string; depth: number; size: number; isLink: boolean }
  | { type: 'dead'; path: string; name: string; depth: number; why: string }
  | { type: 'note'; path: string; depth: number; text: string }
  | { type: 'more'; path: string; depth: number; left: number }
export type Tree = { rows: Row[]; folders: number; files: number; hidden: number }

export const PAGE = 300
export const MAX_ROWS = 2000
export const MAX_CHARS = 80_000

const HIDDEN_NAMES: ReadonlySet<string> = new Set(['node_modules', '__pycache__', 'dist'])
const FOLD = '… folded to fit; collapse something'
// Fold notes draw from their own pool so a budget that runs out can still say so.
const FOLD_POOL = 50

export const isHiddenName = (name: string): boolean => name.startsWith('.') || HIDDEN_NAMES.has(name)

// ---- ordering: folders first, then natural case-insensitive, ties by raw name ----

type Key = { dir: boolean; parts: string[]; name: string }
const keyOf = (e: Pick<Entry, 'name' | 'kind'>): Key => ({
  dir: e.kind === 'dir',
  parts: e.name.toLowerCase().match(/\d+|\D+/g) ?? [],
  name: e.name,
})
const isDigits = (s: string) => s.charCodeAt(0) >= 48 && s.charCodeAt(0) <= 57
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const cmpKeys = (a: Key, b: Key): number => {
  if (a.dir !== b.dir) return a.dir ? -1 : 1
  const n = Math.min(a.parts.length, b.parts.length)
  for (let i = 0; i < n; i++) {
    const x = a.parts[i] ?? '', y = b.parts[i] ?? ''
    let c: number
    if (isDigits(x) && isDigits(y)) {
      const p = x.replace(/^0+/, ''), q = y.replace(/^0+/, '')
      c = p.length !== q.length ? p.length - q.length : cmpStr(p, q)
    } else c = cmpStr(x, y)
    if (c) return c < 0 ? -1 : 1
  }
  if (a.parts.length !== b.parts.length) return a.parts.length < b.parts.length ? -1 : 1
  return cmpStr(a.name, b.name)
}

export const sortEntries = (entries: Entry[]): Entry[] => {
  const keyed = entries.map(e => ({ e, k: keyOf(e) })) // keys once, not once per comparison
  keyed.sort((a, b) => cmpKeys(a.k, b.k))
  return keyed.map(x => x.e)
}

// ---- paths ----

export const joinPath = (dir: string, name: string): string => (dir === '/' ? `/${name}` : `${dir}/${name}`)
export const parentOf = (path: string): string => {
  const i = path.lastIndexOf('/')
  return i <= 0 ? '/' : path.slice(0, i)
}
export const isUnder = (path: string, root: string): boolean =>
  root === '/' ? path !== '/' && path.startsWith('/') : path.startsWith(`${root}/`)

// ---- cost ----

// UTF-16 units: what the engine's limit on a drawing counts (an emoji is two).
const units = (s: string) => s.length
export const treeIndent = (depth: number, width: number) => Math.min(depth * 2, Math.floor(width / 2))
export const sizeText = (n: number) => {
  if (n < 1024) return ` ${n} B`
  if (n < 1024 * 1024) return ` ${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return ` ${(n / 1024 ** 2).toFixed(1)} MB`
  return ` ${(n / 1024 ** 3).toFixed(1)} GB`
}
export const moreText = (left: number) => `… ${left} more`

/** The characters a row costs: indent + marker + name cut to width + size or count text + 8. */
export const rowCost = (row: Row, width: number): number => {
  const ind = treeIndent(row.depth, width)
  switch (row.type) {
    case 'note': return ind + units(row.text) + 8
    case 'more': return ind + units(moreText(row.left)) + 8
    case 'dir': return ind + 2 + Math.min(units(row.name), width) + (row.isLink ? 2 : 0) + (row.count === undefined ? 0 : ` ${row.count}`.length) + 8
    case 'file': return ind + 2 + Math.min(units(row.name), width) + (row.isLink ? 2 : 0) + sizeText(row.size).length + 8
    case 'dead': return ind + 2 + Math.min(units(row.name), width) + (row.why ? row.why.length + 1 : 0) + 8
  }
}
// Upper bounds for rows we must reserve room for before seeing them.
const rowMax = (depth: number, width: number) => treeIndent(depth, width) + 2 + width + 2 + 14 + 8
const noteMax = (depth: number, width: number) => treeIndent(depth, width) + units(FOLD) + 8

// ---- building ----

type Slot = { row: Row; forced?: boolean }
type Opts = { showHidden: boolean; query: string; width: number }

const entryRow = (folder: string, depth: number, e: Entry, isOpen: boolean, count: number | undefined): Row => {
  const path = joinPath(folder, e.name)
  if (e.kind === 'dir') return { type: 'dir', path, name: e.name, depth, isOpen, isLink: e.isLink, ...(count === undefined ? {} : { count }) }
  if (e.kind === 'file') return { type: 'file', path, name: e.name, depth, size: e.size, isLink: e.isLink }
  return { type: 'dead', path, name: e.name, depth, why: e.kind === 'broken' ? '(broken link)' : '' }
}

export const buildTree = (root: string, state: TreeState, listings: ReadonlyMap<string, Listing>, opts: Opts): Tree => {
  const { showHidden, width } = opts
  const q = opts.query.trim().toLowerCase()
  const open = new Set(state.open)
  const countOf = (path: string) => {
    const l = listings.get(path)
    return l && l.status === 'ok' ? l.entries.length : undefined
  }
  const note = (path: string, depth: number, text: string): Slot => ({ row: { type: 'note', path, depth, text } })

  // Entries a query keeps: matches plus folders with matches below, over ok listings only.
  const kept = new Map<string, { e: Entry; sub: boolean }[]>()
  const visit = (folder: string): boolean => {
    const hit = kept.get(folder)
    if (hit) return hit.length > 0
    const l = listings.get(folder)
    const out: { e: Entry; sub: boolean }[] = []
    kept.set(folder, out) // set first: a path can't recur, but never recurse into a folder twice
    if (!l || l.status !== 'ok') return false
    for (const e of sortEntries(l.entries)) {
      if (!showHidden && isHiddenName(e.name)) continue
      const path = joinPath(folder, e.name)
      const sub = e.kind === 'dir' && (!e.isLink || open.has(path)) ? visit(path) : false
      if (sub || e.name.toLowerCase().includes(q)) out.push({ e, sub })
    }
    return out.length > 0
  }
  if (q) visit(root)

  // The entry on the way to `at`, if this folder holds it.
  const onPath = (path: string) => path === state.at || (!!state.at && isUnder(state.at, path))

  const slotsFor = (folder: string, depth: number): { slots: Slot[]; hidden: number } => {
    if (q) {
      const slots = (kept.get(folder) ?? []).map(({ e, sub }) => ({ row: entryRow(folder, depth, e, sub, countOf(joinPath(folder, e.name))) }))
      return { slots, hidden: 0 }
    }
    const l = listings.get(folder)
    if (!l || l.status === 'loading') return { slots: [note(folder, depth, 'listing…')], hidden: 0 }
    if (l.status === 'slow') return { slots: [note(folder, depth, "couldn't list this folder (took too long)")], hidden: 0 }
    if (l.status === 'refused') return { slots: [note(folder, depth, "couldn't list this folder")], hidden: 0 }
    if (l.entries.length === 0) return { slots: [note(folder, depth, 'empty')], hidden: 0 }
    const sorted = sortEntries(l.entries)
    // `at` and the folders on the way to it escape the hidden rule and the page limit.
    const visible = showHidden ? sorted : sorted.filter(e => !isHiddenName(e.name) || onPath(joinPath(folder, e.name)))
    const limit = PAGE * (1 + (state.more[folder] ?? 0))
    const rowOf = (e: Entry) => { const p = joinPath(folder, e.name); return entryRow(folder, depth, e, open.has(p), countOf(p)) }
    const slots: Slot[] = visible.slice(0, limit).map(e => ({ row: rowOf(e), forced: onPath(joinPath(folder, e.name)) }))
    const past = visible.slice(limit).find(e => onPath(joinPath(folder, e.name)))
    if (past) slots.push({ row: rowOf(past), forced: true })
    const left = visible.length - limit - (past ? 1 : 0)
    if (left > 0) slots.push({ row: { type: 'more', path: folder, depth, left } })
    const hidden = sorted.length - visible.length
    if (hidden > 0) slots.push(note(folder, depth, `… ${hidden} hidden (h shows them)`))
    return { slots, hidden }
  }

  // Room kept back for what must be drawn after the budget runs out: the way to `at` in
  // each folder on its path, and a pool of fold notes.
  let chainRows = 0, chainChars = 0
  if (!q && state.at && isUnder(state.at, root)) {
    let p = root, depth = 0
    while (p !== state.at && isUnder(state.at, p) && (p === root || open.has(p))) {
      chainRows++
      chainChars += rowMax(depth, width)
      const seg = state.at.slice(p === '/' ? 1 : p.length + 1).split('/')[0] ?? ''
      p =joinPath(p, seg)
      depth++
    }
  }
  const rowLimit = Math.max(0, MAX_ROWS - FOLD_POOL - chainRows)
  const charLimit = Math.max(0, MAX_CHARS - FOLD_POOL * noteMax(Math.floor(width / 4), width) - chainChars)

  // Spend the budget shallowest folder first: the queue is in level order.
  const plans = new Map<string, Row[]>()
  const queue: { path: string; depth: number }[] = [{ path: root, depth: 0 }]
  let rows = 0, chars = 0, folds = 0, hiddenTotal = 0
  const take = (items: Row[], row: Row, depth: number) => {
    items.push(row)
    rows++
    chars += rowCost(row, width)
    if (row.type === 'dir' && row.isOpen) queue.push({ path: row.path, depth: depth + 1 })
  }
  for (let i = 0; i < queue.length; i++) {
    const { path, depth } = queue[i]!
    const { slots, hidden } = slotsFor(path, depth)
    hiddenTotal += hidden
    const items: Row[] = []
    let cut = false
    for (const s of slots) {
      const c = rowCost(s.row, width)
      if (!cut && rows < rowLimit && chars + c <= charLimit) take(items, s.row, depth)
      else {
        cut = true
        if (s.forced && rows < MAX_ROWS && chars + c <= MAX_CHARS) take(items, s.row, depth)
      }
    }
    if (cut && folds < FOLD_POOL) {
      const n = note(path, depth, FOLD).row
      if (rows < MAX_ROWS && chars + rowCost(n, width) <= MAX_CHARS) { items.push(n); rows++; chars += rowCost(n, width); folds++ }
    }
    plans.set(path, items)
  }

  const out: Row[] = []
  const emit = (path: string) => {
    for (const r of plans.get(path) ?? []) {
      out.push(r)
      if (r.type === 'dir' && r.isOpen) emit(r.path)
    }
  }
  emit(root)
  let folders = 0, files = 0
  for (const r of out) { if (r.type === 'dir') folders++; else if (r.type === 'file') files++ }
  return { rows: out, folders, files, hidden: hiddenTotal }
}

/** The file next to `name` in this folder's order, skipping what the viewer can't open. */
export const stepFile = (
  entries: Entry[], name: string, way: 1 | -1, opts: { showHidden: boolean; skip: (name: string) => boolean },
): string | undefined => {
  const sorted = sortEntries(entries)
  const here = sorted.find(e => e.name === name)
  const target = keyOf(here ?? { name, kind: 'file' }) // a name that is gone sorts where it would
  const ok = (e: Entry) => e.kind === 'file' && !opts.skip(e.name) && (opts.showHidden || !isHiddenName(e.name))
  const cands = sorted.filter(ok)
  if (way === 1) return cands.find(e => cmpKeys(keyOf(e), target) > 0)?.name
  for (const e of cands.reverse()) if (cmpKeys(keyOf(e), target) < 0) return e.name
  return undefined
}

/** Path of the first file row whose name matches the query. */
export const firstMatch = (tree: Tree, query: string): string | undefined => {
  const q = query.trim().toLowerCase()
  if (!q) return undefined
  return tree.rows.find(r => r.type === 'file' && r.name.toLowerCase().includes(q))?.path
}
