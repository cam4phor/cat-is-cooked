// Pure model of picture files and of pictures in Markdown: which files are pictures, their size
// and turn, how many cells they take, and which lines of Markdown are a picture and where it
// lives. Reads nothing itself, and draws nothing. Every scan walks a line once, left to right,
// so a very long line costs time in proportion to its length.

export type Size = { width: number; height: number }
// `mirror` is applied first, left to right; then the clockwise turn.
export type Turn = { degrees: 0 | 90 | 180 | 270; mirror: boolean }
// `target` is as the Markdown wrote it, maybe percent-encoded: only ever input for `localTarget`.
export type PictureRef = { alt: string; target: string }

const FORMATS: Record<string, string> = {
  png: 'PNG', jpg: 'JPG', jpeg: 'JPG', gif: 'GIF', webp: 'WEBP', heic: 'HEIC', svg: 'SVG', bmp: 'BMP',
  tif: 'TIFF', tiff: 'TIFF', ico: 'ICO',
}
const MAX_CELLS = 255
const NO_TURN: Turn = { degrees: 0, mirror: false }
// EXIF orientation 1 to 8, as the mirror and clockwise turn that put the picture upright.
const ORIENTATIONS: Turn[] = [
  NO_TURN,
  { degrees: 0, mirror: true },
  { degrees: 180, mirror: false },
  { degrees: 180, mirror: true },
  { degrees: 270, mirror: true },
  { degrees: 90, mirror: false },
  { degrees: 90, mirror: true },
  { degrees: 270, mirror: false },
]

// ---- files ----

const extensionOf = (path: string) => {
  const dot = path.lastIndexOf('.')
  return dot < 0 || dot < path.lastIndexOf('/') ? '' : path.slice(dot + 1).toLowerCase()
}

export const isPicturePath = (path: string): boolean => Object.hasOwn(FORMATS, extensionOf(path))

export const formatName = (path: string): string => {
  const ext = extensionOf(path)
  return (Object.hasOwn(FORMATS, ext) && FORMATS[ext]) || ext.toUpperCase()
}

// ---- size and turn ----

// Bytes past the end read as 0; callers check lengths before they trust what they read.
const u8 = (b: Uint8Array, at: number) => b[at] ?? 0
const u32 = (b: Uint8Array, at: number) => ((u8(b, at) << 24) | (u8(b, at + 1) << 16) | (u8(b, at + 2) << 8) | u8(b, at + 3)) >>> 0
const tag = (b: Uint8Array, at: number) => String.fromCharCode(u8(b, at), u8(b, at + 1), u8(b, at + 2), u8(b, at + 3))
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

// The turn that the first directory of an Exif block asks for; none when anything is off.
const exifTurn = (b: Uint8Array, from: number, to: number): Turn => {
  const len = to - from
  if (len < 8) return NO_TURN
  const isBig = u8(b, from) === 77 && u8(b, from + 1) === 77
  if (!isBig && !(u8(b, from) === 73 && u8(b, from + 1) === 73)) return NO_TURN
  const u16 = (at: number) => (isBig ? (u8(b, from + at) << 8) | u8(b, from + at + 1) : (u8(b, from + at + 1) << 8) | u8(b, from + at))
  const w32 = (at: number) => (isBig ? u16(at) * 65536 + u16(at + 2) : u16(at + 2) * 65536 + u16(at))
  if (u16(2) !== 42) return NO_TURN
  const dir = w32(4)
  if (dir + 2 > len) return NO_TURN
  const count = u16(dir)
  for (let i = 0; i < count; i++) {
    const at = dir + 2 + i * 12
    if (at + 12 > len) return NO_TURN
    if (u16(at) !== 274) continue
    // A short, once.
    if (u16(at + 2) !== 3 || w32(at + 4) !== 1) return NO_TURN
    return ORIENTATIONS[u16(at + 8) - 1] ?? NO_TURN
  }
  return NO_TURN
}

export const pngInfo = (bytes: Uint8Array): (Size & { turn: Turn }) | null => {
  if (bytes.length < 33 || SIGNATURE.some((v, i) => u8(bytes, i) !== v)) return null
  if (u32(bytes, 8) !== 13 || tag(bytes, 12) !== 'IHDR') return null
  const width = u32(bytes, 16), height = u32(bytes, 20)
  if (width < 1 || height < 1) return null
  let turn = NO_TURN
  // Chunks up to the pixel data; a length that runs past the bytes given ends the walk.
  for (let at = 33; at + 8 <= bytes.length;) {
    const type = tag(bytes, at + 4)
    if (type === 'IDAT') break
    const len = u32(bytes, at)
    const end = at + 8 + len
    if (end > bytes.length) break
    if (type === 'eXIf') {
      turn = exifTurn(bytes, at + 8, end)
      break
    }
    at = end + 4
  }
  return { width, height, turn }
}

export const sipsSize = (stdout: string): Size | null => {
  // Only at the start of a line, so that a file name holding the key can't pass for it.
  const read = (key: string) => {
    for (const line of stdout.split('\n')) {
      const rest = line.trimStart()
      if (!rest.startsWith(key)) continue
      const m = /^\s*(-?\d+(?:\.\d+)?)/.exec(rest.slice(key.length, key.length + 40))
      const n = m ? Math.round(Number(m[1])) : 0
      return n >= 1 ? n : null
    }
    return null
  }
  const width = read('pixelWidth:'), height = read('pixelHeight:')
  return width === null || height === null ? null : { width, height }
}

export const turned = (size: Size, turn: Turn): Size =>
  turn.degrees === 90 || turn.degrees === 270 ? { width: size.height, height: size.width } : size

// ---- cells ----

export const fitCells = (size: Size, room: { columns: number; rows: number }, cell: Size): { columns: number; rows: number } => {
  const isGood = (n: number) => Number.isFinite(n) && n > 0
  if (!isGood(size.width) || !isGood(size.height)) return { columns: 1, rows: 1 }
  if (!isGood(cell.width) || !isGood(cell.height)) cell = { width: 8, height: 16 }
  const maxC = Math.max(1, Math.min(Math.floor(room.columns) || 0, MAX_CELLS))
  const maxR = Math.max(1, Math.min(Math.floor(room.rows) || 0, MAX_CELLS))
  // The largest box that fits: the scale is the smallest of the real size and what the room's
  // width and height allow; the side that sets it takes whole cells, the other is rounded.
  const byWidth = (maxC * cell.width) / size.width
  const byHeight = (maxR * cell.height) / size.height
  const scale = Math.min(1, byWidth, byHeight)
  // At the real size the width sets the box, so that it is the same in every room it fits.
  const isWidthSetting = scale === 1 || byWidth <= byHeight
  // The setting side's cells: all the room's, or at the real size the whole cells it holds.
  const set = (pixels: number, cellPixels: number, max: number) => (scale < 1 ? max : Math.floor(pixels / cellPixels))
  const other = (pixels: number, cellPixels: number) => Math.round((pixels * scale) / cellPixels)
  const columns = isWidthSetting ? set(size.width, cell.width, maxC) : other(size.width, cell.width)
  const rows = isWidthSetting ? other(size.height, cell.height) : set(size.height, cell.height, maxR)
  return { columns: Math.min(maxC, Math.max(1, columns)), rows: Math.min(maxR, Math.max(1, rows)) }
}

// ---- picture lines ----

const isSpace = (ch: string | undefined) => ch === ' ' || ch === '\t'

// A balanced run of text from `at`, up to a closing `close` that nothing is open at; the index
// of that closer, or -1. A backslash takes the next character with it.
const balanced = (s: string, at: number, open: string, close: string): number => {
  let depth = 0
  for (let i = at; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\\') i++
    else if (ch === open) depth++
    else if (ch === close) {
      if (depth === 0) return i
      depth--
    }
  }
  return -1
}

// A backslash before ASCII punctuation is dropped. In a target, # ? and % become %-escapes
// first, so that localTarget finds them as characters of the name, not as a suffix or an escape.
const PUNCT = /\\([!-/:-@[-`{-~])/g
const unescape = (s: string) => (s.includes('\\') ? s.replace(PUNCT, '$1') : s)
const ESCAPED = new Map([['#', '%23'], ['?', '%3F'], ['%', '%25']])
const unescapeTarget = (s: string) => (s.includes('\\') ? s.replace(PUNCT, (_, ch: string) => ESCAPED.get(ch) ?? ch) : s)

// `(target "title")` from the `(` at `at`: where it ends, just past the `)`, and its target.
const destination = (s: string, at: number): { end: number; target: string } | null => {
  let i = at + 1
  while (isSpace(s[i])) i++
  let target: string
  if (s[i] === '<') {
    const close = s.indexOf('>', i + 1)
    if (close < 0 || s.slice(i + 1, close).includes('<')) return null
    target = unescapeTarget(s.slice(i + 1, close))
    i = close + 1
  } else {
    const from = i
    for (let depth = 0; i < s.length && !isSpace(s[i]); i++) {
      if (s[i] === '\\') i++
      else if (s[i] === '(') depth++
      else if (s[i] === ')') {
        if (depth === 0) break
        depth--
      }
    }
    target = unescapeTarget(s.slice(from, i))
  }
  if (target === '') return null
  while (isSpace(s[i])) i++
  const quote = s[i]
  if (quote === '"' || quote === "'" || quote === '(') {
    const close = quote === '(' ? balanced(s, i + 1, '(', ')') : balanced(s, i + 1, '\0', quote)
    if (close < 0) return null
    i = close + 1
    while (isSpace(s[i])) i++
  }
  return s[i] === ')' ? { end: i + 1, target } : null
}

// `![alt](target)` starting at `at`.
const markdownImage = (s: string, at: number): { end: number; ref: PictureRef } | null => {
  if (s[at] !== '!' || s[at + 1] !== '[') return null
  const close = balanced(s, at + 2, '[', ']')
  if (close < 0 || s[close + 1] !== '(') return null
  const dest = destination(s, close + 1)
  return dest && { end: dest.end, ref: { alt: unescape(s.slice(at + 2, close)), target: dest.target } }
}

const markdownPicture = (s: string): PictureRef | null => {
  const image = markdownImage(s, 0)
  if (image) return image.end === s.length ? image.ref : null
  if (s[0] !== '[') return null
  const inner = markdownImage(s, 1)
  if (!inner || s[inner.end] !== ']' || s[inner.end + 1] !== '(') return null
  const href = destination(s, inner.end + 1)
  return href && href.end === s.length ? inner.ref : null
}

type Tag = { name: string; isClosing: boolean; attrs: Map<string, string>; end: number }

// The HTML tag at `at`, where `s[at]` is `<`; attributes may be quoted either way or bare.
const htmlTag = (s: string, at: number): Tag | null => {
  let i = at + 1
  const isClosing = s[i] === '/'
  if (isClosing) i++
  const nameFrom = i
  while (i < s.length && /[A-Za-z0-9]/.test(s[i] ?? '')) i++
  if (i === nameFrom) return null
  const name = s.slice(nameFrom, i).toLowerCase()
  const attrs = new Map<string, string>()
  for (;;) {
    while (isSpace(s[i]) || s[i] === '/') i++
    if (i >= s.length) return null
    if (s[i] === '>') return { name, isClosing, attrs, end: i + 1 }
    const from = i
    while (i < s.length && !isSpace(s[i]) && s[i] !== '=' && s[i] !== '>' && s[i] !== '/') i++
    if (i === from) return null
    const key = s.slice(from, i).toLowerCase()
    while (isSpace(s[i])) i++
    let value = ''
    if (s[i] === '=') {
      i++
      while (isSpace(s[i])) i++
      if (s[i] === '"' || s[i] === "'") {
        const close = s.indexOf(s[i] ?? '', i + 1)
        if (close < 0) return null
        value = s.slice(i + 1, close)
        i = close + 1
      } else {
        const bare = i
        while (i < s.length && !isSpace(s[i]) && s[i] !== '>') i++
        value = s.slice(bare, i)
      }
    }
    if (!attrs.has(key)) attrs.set(key, value)
  }
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' }
const decodeEntities = (s: string) => (s.includes('&') ? s.replace(/&(?:amp|quot|#39|lt|gt);/g, e => ENTITIES[e] ?? e) : s)

const WRAPPERS = new Set(['p', 'a', 'picture', 'div'])

const htmlPicture = (line: string): PictureRef | null => {
  // Opening wrappers from the left; each must be closed, innermost first, at the right.
  const open: string[] = []
  let at = 0
  for (;;) {
    while (isSpace(line[at])) at++
    const t = line[at] === '<' ? htmlTag(line, at) : null
    if (!t || t.isClosing) return null
    at = t.end
    if (t.name === 'img') {
      const target = decodeEntities(t.attrs.get('src') ?? '')
      if (!target) return null
      let i = at
      for (let n = open.length - 1; n >= 0; n--) {
        while (isSpace(line[i])) i++
        const c = line[i] === '<' ? htmlTag(line, i) : null
        if (!c || !c.isClosing || c.name !== open[n] || c.attrs.size > 0) return null
        i = c.end
      }
      while (isSpace(line[i])) i++
      return i === line.length ? { alt: decodeEntities(t.attrs.get('alt') ?? ''), target } : null
    }
    if (!WRAPPERS.has(t.name) || open.length >= 8) return null
    open.push(t.name)
  }
}

export const pictureLine = (line: string): PictureRef | null => {
  const s = line.trim()
  if (s[0] === '<') return htmlPicture(s)
  return markdownPicture(s)
}

// ---- local targets ----

const HEX_RUN = /(?:%[0-9A-Fa-f]{2})+/g

// One %xx at a time where a whole run won't decode (an invalid byte in it): a letter of several
// bytes is decoded whole, and a byte that is not part of one stays as written.
const decodeRun = (run: string): string => {
  try { return decodeURIComponent(run) } catch { /* go byte by byte */ }
  let out = ''
  for (let i = 0; i < run.length;) {
    const lead = parseInt(run.slice(i + 1, i + 3), 16)
    const bytes = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
    let piece = run.slice(i, i + 3 * bytes)
    try { piece = decodeURIComponent(piece) } catch { piece = run.slice(i, i + 3) }
    out += piece
    i += piece.startsWith('%') ? 3 : 3 * bytes
  }
  return out
}

const decode = (s: string) => (s.includes('%') ? s.replace(HEX_RUN, decodeRun) : s)

const hasControl = (s: string) => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 32 || (c >= 127 && c < 160)) return true
  }
  return false
}

const hasScheme = (s: string) => {
  if (!/[A-Za-z]/.test(s[0] ?? '')) return false
  for (let i = 1; i < s.length; i++) {
    if (s[i] === ':') return true
    if (!/[A-Za-z0-9+.-]/.test(s[i] ?? '')) return false
  }
  return false
}

export const localTarget = (target: string, dir: string, home: string): string | null => {
  let t = target.trim()
  if (t.startsWith('//') || hasScheme(t)) return null
  const hash = t.indexOf('#')
  if (hash >= 0) t = t.slice(0, hash)
  const query = t.indexOf('?')
  if (query >= 0) t = t.slice(0, query)
  if (t === '') return null
  t = decode(t)
  if (hasControl(t)) return null
  const full = t.startsWith('~/') ? `${home}/${t.slice(2)}` : t.startsWith('/') ? t : `${dir}/${t}`
  const parts: string[] = []
  for (const part of full.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}
