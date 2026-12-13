import { expect, test } from 'claude-code/testing'
import {
  buildTree, firstMatch, isHiddenName, isUnder, joinPath, MAX_CHARS, MAX_ROWS, nameOnDisk, parentOf, prepare, rowCost, sortEntries, stepFile,
  type Entry, type Listing, type Row, type TreeState,
} from '../hooks/tree'

const f = (name: string, size = 1): Entry => ({ name, kind: 'file', size, isLink: false })
const d = (name: string, isLink = false): Entry => ({ name, kind: 'dir', size: 0, isLink })
const ok = (entries: Entry[]): Listing => ({ status: 'ok', entries, mtimeMs: 0 })
const st = (over: Partial<TreeState> = {}): TreeState => ({ open: [], more: {}, at: '', ...over })
const O = { showHidden: false, query: '', width: 80 }
const names = (rows: Row[]) => rows.map(r => ('name' in r ? r.name : r.type === 'note' ? r.text : `more ${r.left}`))
const files = (n: number, prefix = 'f') => Array.from({ length: n }, (_, i) => f(`${prefix}${String(i).padStart(5, '0')}`))
const lst = (o: Record<string, Listing>) => new Map(Object.entries(o))
const FOLD = '… folded to fit; collapse something'

test('sortEntries puts folders first, then natural case-insensitive order', () => {
  const input = [f('file10'), d('b'), f('File2'), d('a'), f('file1')]
  const want = ['a', 'b', 'file1', 'File2', 'file10']
  expect(sortEntries(input).map(e => e.name)).toEqual(want)
  expect(sortEntries([...input].reverse()).map(e => e.name)).toEqual(want)
  expect(sortEntries([f('File2'), f('file1'), f('file10'), d('a'), d('b')]).map(e => e.name)).toEqual(want)
})

test('isHiddenName', () => {
  for (const n of ['.git', '.DS_Store', 'node_modules', '__pycache__', 'dist']) expect(isHiddenName(n)).toBe(true)
  for (const n of ['out', 'build', 'distance', 'src']) expect(isHiddenName(n)).toBe(false)
})

test('path helpers', () => {
  expect(joinPath('/', 'a')).toBe('/a')
  expect(joinPath('/a', 'b')).toBe('/a/b')
  expect(parentOf('/a/b')).toBe('/a')
  expect(parentOf('/a')).toBe('/')
  expect(parentOf('/')).toBe('/')
  expect(isUnder('/ab', '/a')).toBe(false)
  expect(isUnder('/a', '/a')).toBe(false)
  expect(isUnder('/a/b', '/a')).toBe(true)
  expect(isUnder('/x', '/')).toBe(true)
})

test('an open folder shows its count and children, then the files after it', () => {
  const t = buildTree('/r', st({ open: ['/r/src'] }), lst({ '/r': ok([f('README.md'), d('src')]), '/r/src': ok([f('a.ts'), f('b.ts')]) }), O)
  expect(t.rows).toEqual([
    { type: 'dir', path: '/r/src', name: 'src', depth: 0, isOpen: true, isLink: false, count: 2 },
    { type: 'file', path: '/r/src/a.ts', name: 'a.ts', depth: 1, size: 1, isLink: false },
    { type: 'file', path: '/r/src/b.ts', name: 'b.ts', depth: 1, size: 1, isLink: false },
    { type: 'file', path: '/r/README.md', name: 'README.md', depth: 0, size: 1, isLink: false },
  ])
  expect([t.folders, t.files, t.hidden]).toEqual([1, 3, 0])
})

test('a collapsed folder has no count until its listing is ok, and no children', () => {
  const t = buildTree('/r', st(), lst({ '/r': ok([d('a'), d('b')]), '/r/b': ok([f('x')]) }), O)
  expect(t.rows.map(r => r.type === 'dir' && [r.isOpen, r.count])).toEqual([[false, undefined], [false, 1]])
})

test('listing states give notes', () => {
  const open = st({ open: ['/r/a'] })
  const one = (l?: Listing) => buildTree('/r', open, lst({ '/r': ok([d('a')]), ...(l ? { '/r/a': l } : {}) }), O).rows[1]
  const note = (text: string) => ({ type: 'note', path: '/r/a', depth: 1, text })
  expect(one()).toEqual(note('listing…'))
  expect(one({ status: 'loading', entries: [], mtimeMs: 0 })).toEqual(note('listing…'))
  expect(one({ status: 'slow', entries: [], mtimeMs: 0 })).toEqual(note("couldn't list this folder (took too long)"))
  expect(one({ status: 'refused', entries: [], mtimeMs: 0 })).toEqual(note("couldn't list this folder"))
  expect(one(ok([]))).toEqual(note('empty'))
})

test('hidden entries give one last note, or rows with showHidden', () => {
  const l = lst({ '/r': ok([f('.a'), f('b'), f('.c'), f('dist')]) })
  const t = buildTree('/r', st(), l, O)
  expect(names(t.rows)).toEqual(['b', '… 3 hidden (h shows them)'])
  expect(t.hidden).toBe(3)
  const s = buildTree('/r', st(), l, { ...O, showHidden: true })
  expect(names(s.rows)).toEqual(['.a', '.c', 'b', 'dist'])
  expect(s.hidden).toBe(0)
})

test('a folder holding only hidden entries gives just the hidden note', () => {
  const t = buildTree('/r', st(), lst({ '/r': ok([f('.a'), f('.b')]) }), O)
  expect(names(t.rows)).toEqual(['… 2 hidden (h shows them)'])
})

test('650 files page by 300', () => {
  const l = lst({ '/r': ok(files(650)) })
  const a = buildTree('/r', st(), l, O).rows
  expect(a.length).toBe(301)
  expect(a[300]).toEqual({ type: 'more', path: '/r', depth: 0, left: 350 })
  const b = buildTree('/r', st({ more: { '/r': 1 } }), l, O).rows
  expect(b.length).toBe(601)
  expect(b[600]).toEqual({ type: 'more', path: '/r', depth: 0, left: 50 })
  const c = buildTree('/r', st({ more: { '/r': 2 } }), l, O).rows
  expect(c.length).toBe(650)
  expect(c.some(r => r.type === 'more')).toBe(false)
})

test('the page note comes before the hidden note', () => {
  const t = buildTree('/r', st(), lst({ '/r': ok([...files(301), f('.x')]) }), O)
  expect(names(t.rows).slice(-2)).toEqual(['more 1', '… 1 hidden (h shows them)'])
})

test('at shows a hidden file, an entry past the page, and a file inside an open hidden folder', () => {
  const big = lst({ '/r': ok([...files(650), f('.env')]) })
  expect(buildTree('/r', st({ at: '/r/.env' }), big, O).rows.some(r => 'name' in r && r.name === '.env')).toBe(true)
  const past = buildTree('/r', st({ at: '/r/f00640' }), big, O)
  expect(names(past.rows).filter(n => n === 'f00640').length).toBe(1)
  expect(past.rows[past.rows.length - 3]).toMatchObject({ name: 'f00640' })
  expect(past.rows[past.rows.length - 2]).toMatchObject({ type: 'more', left: 349 })
  const hid = lst({ '/r': ok([d('.git'), f('a')]), '/r/.git': ok([f('config')]) })
  const t = buildTree('/r', st({ open: ['/r/.git'], at: '/r/.git/config' }), hid, O)
  expect(names(t.rows)).toEqual(['.git', 'config', 'a'])
})

test('a collapsed folder holding at stays collapsed', () => {
  const l = lst({ '/r': ok([d('src')]), '/r/src': ok([f('x')]) })
  const t = buildTree('/r', st({ at: '/r/src/x' }), l, O)
  expect(names(t.rows)).toEqual(['src'])
  expect(t.rows[0]).toMatchObject({ isOpen: false })
})

test('5 open folders of 1000 files fold to fit', () => {
  const dirs = ['a', 'b', 'c', 'd', 'e']
  const l: Record<string, Listing> = { '/r': ok(dirs.map(n => d(n))) }
  for (const n of dirs) l[`/r/${n}`] = ok(files(1000))
  const t = buildTree('/r', st({ open: dirs.map(n => `/r/${n}`), more: Object.fromEntries(dirs.map(n => [`/r/${n}`, 3])) }), lst(l), O)
  expect(t.rows.length).toBeLessThanOrEqual(MAX_ROWS)
  expect(t.rows.filter(r => r.depth === 0 && r.type === 'dir').length).toBe(5)
  expect(t.rows.some(r => r.type === 'note' && r.text === FOLD)).toBe(true)
})

test('one flat folder of 5000 files ends in the fold note', () => {
  const t = buildTree('/r', st({ more: { '/r': 20 } }), lst({ '/r': ok(files(5000)) }), O)
  expect(t.rows.length).toBeLessThanOrEqual(MAX_ROWS)
  expect(t.rows[t.rows.length - 1]).toMatchObject({ type: 'note', text: FOLD })
})

test('at past the budget is still drawn, before the fold note', () => {
  const t = buildTree('/r', st({ more: { '/r': 20 }, at: '/r/f04000' }), lst({ '/r': ok(files(5000)) }), O)
  expect(t.rows.length).toBeLessThanOrEqual(MAX_ROWS)
  const n = t.rows.length
  expect(t.rows[n - 2]).toMatchObject({ name: 'f04000' })
  expect(t.rows[n - 1]).toMatchObject({ type: 'note', text: FOLD })
})

test('at deep in a cut chain keeps every ancestor and stays under the caps', () => {
  const l: Record<string, Listing> = { '/r': ok([...files(3000, 'a'), d('z')]), '/r/z': ok([...files(3000, 'a'), d('y')]), '/r/z/y': ok([...files(10, 'a'), f('target')]) }
  const t = buildTree('/r', st({ open: ['/r/z', '/r/z/y'], more: { '/r': 20, '/r/z': 20 }, at: '/r/z/y/target' }), lst(l), O)
  expect(t.rows.length).toBeLessThanOrEqual(MAX_ROWS)
  expect(t.rows.some(r => r.path === '/r/z/y/target')).toBe(true)
  expect(t.rows.reduce((s, r) => s + rowCost(r, 80), 0)).toBeLessThanOrEqual(MAX_CHARS)
})

test('long names stay inside the character budget', () => {
  const long = Array.from({ length: 2000 }, (_, i) => f(`${String(i).padStart(4, '0')}${'x'.repeat(196)}`))
  const t = buildTree('/r', st({ more: { '/r': 10 } }), lst({ '/r': ok(long) }), { ...O, width: 120 })
  expect(t.rows.reduce((s, r) => s + rowCost(r, 120), 0)).toBeLessThanOrEqual(MAX_CHARS)
  expect(t.rows.length).toBeGreaterThan(100)
})

test('a query draws matches in unexpanded listed folders, parents open', () => {
  const l = lst({ '/r': ok([d('docs'), f('zzz')]), '/r/docs': ok([f('README.md'), f('x.md')]) })
  const t = buildTree('/r', st(), l, { ...O, query: 'read' })
  expect(t.rows).toEqual([
    { type: 'dir', path: '/r/docs', name: 'docs', depth: 0, isOpen: true, isLink: false, count: 2 },
    { type: 'file', path: '/r/docs/README.md', name: 'README.md', depth: 1, size: 1, isLink: false },
  ])
  expect(firstMatch(t, 'read')).toBe('/r/docs/README.md')
})

test('a query that matches only a folder has no first match', () => {
  const t = buildTree('/r', st(), lst({ '/r': ok([d('readers')]) }), { ...O, query: 'read' })
  expect(t.rows.length).toBe(1)
  expect(firstMatch(t, 'read')).toBeUndefined()
})

test('a query still applies the hidden rule', () => {
  const l = lst({ '/r': ok([d('.git'), f('read')]), '/r/.git': ok([f('read2')]) })
  expect(names(buildTree('/r', st(), l, { ...O, query: 'read' }).rows)).toEqual(['read'])
  expect(names(buildTree('/r', st(), l, { ...O, query: 'read', showHidden: true }).rows)).toEqual(['.git', 'read2', 'read'])
})

test('a link cycle with a query finishes', () => {
  const l = lst({ '/r': ok([d('loop', true), f('a')]), '/r/loop': ok([d('loop', true), f('a')]), '/r/loop/loop': ok([d('loop', true), f('a')]) })
  const t = buildTree('/r', st({ open: [] }), l, { ...O, query: 'a' })
  expect(t.rows.length).toBeLessThanOrEqual(MAX_ROWS)
  const u = buildTree('/r', st({ open: ['/r/loop', '/r/loop/loop'] }), l, { ...O, query: 'a' })
  expect(u.rows.length).toBeLessThanOrEqual(MAX_ROWS)
  expect(buildTree('/r', st({ open: ['/r/loop', '/r/loop/loop'] }), l, O).rows.length).toBeLessThanOrEqual(MAX_ROWS)
})

test('stepFile', () => {
  const es = [f('a.md'), f('b.png'), f('c.md'), f('.env')]
  const o = { showHidden: false, skip: (n: string) => n.endsWith('.png') }
  expect(stepFile(es, 'a.md', 1, o)).toBe('c.md')
  expect(stepFile(es, 'c.md', 1, o)).toBeUndefined()
  expect(stepFile(es, 'a.md', -1, o)).toBeUndefined()
  expect(stepFile(es, 'c.md', -1, o)).toBe('a.md')
  expect(stepFile(es, 'b.md', 1, o)).toBe('c.md')
  expect(stepFile(es, 'b.md', -1, o)).toBe('a.md')
  expect(stepFile(es, '.env', 1, o)).toBe('a.md')
  expect(stepFile(es, 'b.png', 1, o)).toBe('c.md')
})

test('nameOnDisk', () => {
  const es = [f('README.md'), f('e\u0301te.md'), d('Src'), f('a.md'), f('A.md')]
  expect(nameOnDisk(es, 'README.md')).toBe('README.md')
  expect(nameOnDisk(es, 'readme.MD')).toBe('README.md')
  expect(nameOnDisk(es, '\u00c9te.md')).toBe('e\u0301te.md')
  expect(nameOnDisk(es, 'src')).toBe('Src')
  // The exact name wins; of two that would do, neither.
  expect(nameOnDisk(es, 'a.md')).toBe('a.md')
  expect(nameOnDisk(es, 'A.md')).toBe('A.md')
  expect(nameOnDisk(es, 'a.MD')).toBe('a.MD')
  // Gone, or an empty folder: the name as it was.
  expect(nameOnDisk(es, 'gone.md')).toBe('gone.md')
  expect(nameOnDisk([], 'a.md')).toBe('a.md')
})

// Entries that count how often a name is read: what a drawing does, without a clock.
const counted = (n: number) => {
  const reads = { count: 0 }
  const entries = Array.from({ length: n }, (_, i) => {
    const name = `${i % 10 === 0 ? '.' : ''}f${(i * 7919) % n}`
    return { get name() { reads.count++; return name }, kind: 'file', size: 1, isLink: false } as Entry
  })
  return { entries, reads }
}

test('a big folder is gone through once, not on each build or step', () => {
  const { entries, reads } = counted(100_000)
  const l = lst({ '/r': ok(entries) })
  prepare(entries)
  for (const [state, opts] of [
    [st(), O], [st({ at: '/r/f99999' }), O], [st({ at: '/r/.f50000' }), O], [st(), { ...O, showHidden: true }], [st({ more: { '/r': 400 } }), O],
  ] as const) {
    reads.count = 0
    expect(buildTree('/r', state, l, opts).rows.length).toBeGreaterThan(300)
    expect(reads.count).toBeLessThan(30_000)
  }
  reads.count = 0
  expect(stepFile(entries, 'f5', 1, { showHidden: false, skip: () => false })).toBe('f6')
  expect(stepFile(entries, 'f5.gone', -1, { showHidden: false, skip: () => false })).toBe('f5')
  expect(reads.count).toBeLessThan(1000)
})

test('at keeps its place among the rest, hidden or not', () => {
  const es = [f('b'), f('.c'), f('a'), f('.a'), d('.z'), f('d')]
  const seen = (at: string, showHidden = false) => names(buildTree('/r', st({ at }), lst({ '/r': ok(es) }), { ...O, showHidden }).rows)
  expect(seen('/r/.c')).toEqual(['.c', 'a', 'b', 'd', '… 2 hidden (h shows them)'])
  expect(seen('/r/.z/deep')).toEqual(['.z', 'a', 'b', 'd', '… 2 hidden (h shows them)'])
  expect(seen('/r/a')).toEqual(['a', 'b', 'd', '… 3 hidden (h shows them)'])
  expect(seen('/r/.c', true)).toEqual(['.z', '.a', '.c', 'a', 'b', 'd'])
})

test('20,000 entries build within the row cap', () => {
  const t = buildTree('/r', st({ more: { '/r': 100 } }), lst({ '/r': ok(files(20000)) }), O)
  expect(t.rows.length).toBeLessThanOrEqual(MAX_ROWS)
})
