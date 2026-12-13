// Pure folder-tree model: turns folder listings into the rows of a tree, within a row and
// character budget. Reads nothing itself; callers pass in the listings they already have.

export type Entry = { name: string; kind: 'dir' | 'file' | 'broken' | 'other'; size: number; isLink: boolean }
// `entries` may be in any order, but must not change once a tree was built from them: what is
// worked out about a folder (its order, what is hidden) is kept for as long as the array is.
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
export const SLOW = "couldn't list this folder (took too long)"
export const REFUSED = "couldn't list this folder"
// Fold notes draw from their own pool so a budget that runs out can still say so.
const FOLD_POOL = 50

export const isHiddenName = (name: string): boolean => name.startsWith('.') || HIDDEN_NAMES.has(name)

// ---- ordering: folders first, then natural case-insensitive, ties by raw name ----

// The order as one string per entry, so that sorting compares plain strings. A run of digits
// becomes "0", its length without leading zeros, and its digits; a NUL before it ends the text
// ahead of it, so "a1" comes before "a-". Two NULs, less than any of that, then the raw name.
const keyOf = (e: Pick<Entry, 'name' | 'kind'>): string =>
  `${e.kind === 'dir' ? 0 : 1}${e.name.toLowerCase().replace(/\d+/g, (run, at: number) => {
    const digits = run.replace(/^0+/, '')
    return `${at > 0 ? '\0' : ''}0${String.fromCharCode(digits.length)}${digits}`
  })}\0\0${e.name}`

export const sortEntries = (entries: Entry[]): Entry[] => {
  // Each key carries its entry's index at its end, two characters of 15 bits, for the way back.
  const keys = entries.map((e, i) => `${keyOf(e)}\0${String.fromCharCode(i >> 15, i & 0x7fff)}`)
  return keys.sort().map(k => entries[(k.charCodeAt(k.length - 2) << 15) | k.charCodeAt(k.length - 1)]!)
}

// What is worked out once for a folder's entries, however often its tree is drawn: their
// order, the places in it of those not hidden, and the places the last query matched.
type Prepared = { sorted: Entry[]; shown: number[]; found?: { q: string; at: number[] } }
const preparedOf = new WeakMap<Entry[], Prepared>()
const prepared = (entries: Entry[]): Prepared => {
  const known = preparedOf.get(entries)
  if (known) return known
  const sorted = sortEntries(entries)
  const shown: number[] = []
  sorted.forEach((e, i) => { if (!isHiddenName(e.name)) shown.push(i) })
  const made = { sorted, shown }
  preparedOf.set(entries, made)
  return made
}
/** Do a folder's sorting now (when its listing lands), so that no drawing has to. */
export const prepare = (entries: Entry[]): void => { prepared(entries) }

// The first of `n` places where `isBefore` no longer holds.
const firstPlace = (n: number, isBefore: (i: number) => boolean): number => {
  let lo = 0, hi = n
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (isBefore(mid)) lo = mid + 1
    else hi = mid
  }
  return lo
}
const placeFor = (sorted: Entry[], e: Pick<Entry, 'name' | 'kind'>): number => {
  const key = keyOf(e)
  return firstPlace(sorted.length, i => keyOf(sorted[i]!) < key)
}
// Where a name is among sorted entries: -1 when it is not there.
const placeOf = (sorted: Entry[], name: string): number => {
  for (const kind of ['dir', 'file'] as const) {
    const i = placeFor(sorted, { name, kind })
    if (sorted[i]?.name === name) return i
  }
  return -1
}

// ---- paths ----

export const joinPath = (dir: string, name: string): string => (dir === '/' ? `/${name}` : `${dir}/${name}`)
export const parentOf = (path: string): string => {
  const i = path.lastIndexOf('/')
  return i <= 0 ? '/' : path.slice(0, i)
}
export const isUnder = (path: string, root: string): boolean =>
  root === '/' ? path !== '/' && path.startsWith('/') : path.startsWith(`${root}/`)

// The name of the entry of `folder` that `path`, somewhere under it, is or is in.
const nameTowards = (folder: string, path: string): string => path.slice(folder === '/' ? 1 : folder.length + 1).split('/')[0] ?? ''

const folded = (name: string): string => name.normalize('NFC').toLowerCase()
/** How a folder spells `name`: a disk may ignore case, and compose accents another way. The
 *  exact name wins; else the one entry that differs only so; else `name` as it came. */
export const nameOnDisk = (entries: Entry[], name: string): string => {
  if (entries.some(e => e.name === name)) return name
  const wanted = folded(name)
  const alike = entries.filter(e => folded(e.name) === wanted)
  return alike.length === 1 ? alike[0]!.name : name
}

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

/** The listed folders a query looks through, each with its listed subfolders that are looked
 *  through in turn (path and place in its order). A link only while it is open. */
export const reachable = (
  root: string, opened: Iterable<string>, listings: ReadonlyMap<string, Listing>, showHidden: boolean,
): Map<string, { path: string; i: number }[]> => {
  const open = new Set(opened)
  const listedIn = new Map<string, string[]>()
  for (const [path, l] of listings) {
    if (path === '/' || l.status !== 'ok') continue
    const among = listedIn.get(parentOf(path))
    if (among) among.push(path)
    else listedIn.set(parentOf(path), [path])
  }
  const found = new Map<string, { path: string; i: number }[]>()
  const visit = (folder: string) => {
    const l = listings.get(folder)
    if (l?.status !== 'ok') return
    const { sorted } = prepared(l.entries)
    const subs: { path: string; i: number }[] = []
    found.set(folder, subs)
    for (const path of listedIn.get(folder) ?? []) {
      const i = placeOf(sorted, nameTowards(folder, path))
      const e = sorted[i]
      if (e?.kind !== 'dir' || (!showHidden && isHiddenName(e.name)) || (e.isLink && !open.has(path))) continue
      subs.push({ path, i })
      visit(path)
    }
  }
  visit(root)
  return found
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
  // Never more of one folder than could be drawn.
  const kept = new Map<string, { e: Entry; sub: boolean }[]>()
  const within = q ? reachable(root, state.open, listings, showHidden) : undefined
  const visit = (folder: string): boolean => {
    const out: { e: Entry; sub: boolean }[] = []
    kept.set(folder, out)
    const l = listings.get(folder)
    const listed = within?.get(folder)
    if (!l || !listed) return false
    const p = prepared(l.entries)
    const isOut = (e: Entry) => !showHidden && isHiddenName(e.name)
    const subs = listed.filter(({ path }) => visit(path)).map(({ i }) => i)
    if (p.found?.q !== q) {
      const at: number[] = []
      p.sorted.forEach((e, i) => { if (e.name.toLowerCase().includes(q)) at.push(i) })
      p.found = { q, at }
    }
    subs.sort((a, b) => a - b)
    const { at } = p.found
    for (let s = 0, m = 0; (s < subs.length || m < at.length) && out.length <= MAX_ROWS;) {
      const i = Math.min(subs[s] ?? Infinity, at[m] ?? Infinity)
      const sub = subs[s] === i
      if (sub) s++
      if (at[m] === i) m++
      const e = p.sorted[i]!
      if (!isOut(e)) out.push({ e, sub })
    }
    return out.length > 0
  }
  if (q) visit(root)

  const slotsFor = (folder: string, depth: number): { slots: Slot[]; hidden: number } => {
    if (q) {
      const slots = (kept.get(folder) ?? []).map(({ e, sub }) => ({ row: entryRow(folder, depth, e, sub, countOf(joinPath(folder, e.name))) }))
      return { slots, hidden: 0 }
    }
    const l = listings.get(folder)
    if (!l || l.status === 'loading') return { slots: [note(folder, depth, 'listing…')], hidden: 0 }
    if (l.status === 'slow') return { slots: [note(folder, depth, SLOW)], hidden: 0 }
    if (l.status === 'refused') return { slots: [note(folder, depth, REFUSED)], hidden: 0 }
    if (l.entries.length === 0) return { slots: [note(folder, depth, 'empty')], hidden: 0 }
    const { sorted, shown } = prepared(l.entries)
    // `at` and the folders on the way to it escape the hidden rule and the page limit. `at`'s
    // place among what is shown; `extra` when only that rule's exception shows it.
    const own = state.at && isUnder(state.at, folder) ? placeOf(sorted, nameTowards(folder, state.at)) : -1
    const pos = own < 0 ? -1 : showHidden ? own : firstPlace(shown.length, k => shown[k]! < own)
    const extra = pos >= 0 && !showHidden && shown[pos] !== own ? 1 : 0
    const total = showHidden ? sorted.length : shown.length + extra
    const entryAt = (k: number) => sorted[showHidden ? k : k === pos ? own : shown[extra && k > pos ? k - 1 : k]!]!
    const limit = PAGE * (1 + (state.more[folder] ?? 0))
    const slotAt = (k: number): Slot => {
      const e = entryAt(k)
      const p = joinPath(folder, e.name)
      return { row: entryRow(folder, depth, e, open.has(p), countOf(p)), forced: k === pos }
    }
    const slots: Slot[] = []
    // One more than can be drawn is enough to know that they don't all fit.
    const upTo = Math.min(limit, total, MAX_ROWS + 1)
    for (let k = 0; k < upTo; k++) slots.push(slotAt(k))
    if (pos >= upTo) slots.push(slotAt(pos))
    const left = total - limit - (pos >= limit ? 1 : 0)
    if (left > 0) slots.push({ row: { type: 'more', path: folder, depth, left } })
    const hidden = sorted.length - total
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
      p = joinPath(p, nameTowards(p, state.at))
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
  const { sorted } = prepared(entries)
  const here = placeOf(sorted, name)
  // A name that is gone steps from where it would sort.
  const from = here >= 0 ? here : placeFor(sorted, { name, kind: 'file' })
  for (let i = way === 1 ? from + (here >= 0 ? 1 : 0) : from - 1; i >= 0 && i < sorted.length; i += way) {
    const e = sorted[i]!
    if (e.kind === 'file' && !opts.skip(e.name) && (opts.showHidden || !isHiddenName(e.name))) return e.name
  }
  return undefined
}

/** Path of the first file row whose name matches the query. */
export const firstMatch = (tree: Tree, query: string): string | undefined => {
  const q = query.trim().toLowerCase()
  if (!q) return undefined
  return tree.rows.find(r => r.type === 'file' && r.name.toLowerCase().includes(q))?.path
}
