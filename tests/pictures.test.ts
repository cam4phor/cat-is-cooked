import { expect, test } from 'claude-code/testing'
import {
  fitCells, formatName, isPicturePath, localTarget, pictureLine, pngInfo, sipsSize, turned,
  type Turn,
} from '../hooks/pictures'

// ---- building a PNG's first bytes ----

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const ascii = (s: string) => [...s].map(c => c.charCodeAt(0))
// The checksum is never read, so it is left zero.
const chunk = (type: string, data: number[]) => [...u32(data.length), ...ascii(type), ...data, 0, 0, 0, 0]
const ihdr = (w: number, h: number) => chunk('IHDR', [...u32(w), ...u32(h), 8, 6, 0, 0, 0])
// A TIFF block with one directory holding the given (tag, short value) entries.
const tiff = (isBig: boolean, entries: [number, number][]) => {
  const u16 = (n: number) => (isBig ? [n >> 8, n & 255] : [n & 255, n >> 8])
  const w32 = (n: number) => (isBig ? u32(n) : u32(n).reverse())
  return [
    ...ascii(isBig ? 'MM' : 'II'), ...u16(42), ...w32(8), ...u16(entries.length),
    ...entries.flatMap(([tag, value]) => [...u16(tag), ...u16(3), ...w32(1), ...u16(value), 0, 0]),
    0, 0, 0, 0,
  ]
}
const png = (w: number, h: number, ...rest: number[][]) => new Uint8Array([...SIGNATURE, ...ihdr(w, h), ...rest.flat()])
const withOrientation = (value: number, isBig = true) => png(40, 20, chunk('eXIf', tiff(isBig, [[256, 1], [274, value]])), chunk('IDAT', [1, 2, 3]))
const turnOf = (bytes: Uint8Array) => pngInfo(bytes)?.turn
const none: Turn = { degrees: 0, mirror: false }

// ---- file names ----

test('picture files are known by extension in any case', () => {
  for (const name of ['a.png', 'a.JPG', 'a.jpeg', 'a.Gif', 'a.webp', 'a.heic', 'a.svg', 'a.bmp', 'a.tif', 'a.TIFF', 'a.ico', '/x/y.z/pic.PnG'])
    expect(isPicturePath(name)).toBe(true)
  for (const name of ['a.txt', 'png', 'a.png.txt', 'a.pngx', 'dir.png/readme', 'a.', ''])
    expect(isPicturePath(name)).toBe(false)
})

test('format names are upper case, with jpeg and tif folded', () => {
  expect(formatName('a.png')).toBe('PNG')
  expect(formatName('a.jpg')).toBe('JPG')
  expect(formatName('/x/a.JPEG')).toBe('JPG')
  expect(formatName('a.tif')).toBe('TIFF')
  expect(formatName('a.tiff')).toBe('TIFF')
  expect(formatName('a.heic')).toBe('HEIC')
  expect(formatName('a.webp')).toBe('WEBP')
  expect(formatName('a.svg')).toBe('SVG')
})

// ---- png header ----

test('a PNG header gives its size, with no turn', () => {
  expect(pngInfo(png(400, 300))).toEqual({ width: 400, height: 300, turn: none })
  expect(pngInfo(png(1, 1))).toEqual({ width: 1, height: 1, turn: none })
  expect(pngInfo(png(10_000, 10))).toEqual({ width: 10_000, height: 10, turn: none })
})

test('all eight orientations, in both byte orders', () => {
  const want: Turn[] = [
    none,
    { degrees: 0, mirror: true },
    { degrees: 180, mirror: false },
    { degrees: 180, mirror: true },
    { degrees: 270, mirror: true },
    { degrees: 90, mirror: false },
    { degrees: 90, mirror: true },
    { degrees: 270, mirror: false },
  ]
  for (const isBig of [true, false])
    want.forEach((turn, i) => expect(turnOf(withOrientation(i + 1, isBig))).toEqual(turn))
})

test('the size is read from IHDR whatever follows', () => {
  expect(pngInfo(withOrientation(6))).toEqual({ width: 40, height: 20, turn: { degrees: 90, mirror: false } })
})

test('orientation values outside 1 to 8 mean no turn', () => {
  expect(turnOf(withOrientation(0))).toEqual(none)
  expect(turnOf(withOrientation(9))).toEqual(none)
})

test('an eXIf after IDAT is not looked at', () => {
  const bytes = png(40, 20, chunk('IDAT', [1]), chunk('eXIf', tiff(true, [[274, 6]])))
  expect(turnOf(bytes)).toEqual(none)
})

test('an eXIf chunk without tag 274 means no turn; tag 274 may follow other tags', () => {
  expect(turnOf(png(4, 4, chunk('eXIf', tiff(true, [[256, 7]])), chunk('IDAT', [])))).toEqual(none)
  expect(turnOf(png(4, 4, chunk('gAMA', [0, 0, 0, 1]), chunk('eXIf', tiff(false, [[256, 7], [274, 8]]))))).toEqual({ degrees: 270, mirror: false })
})

test('what is not a PNG, or is cut short, is null or turnless; nothing throws', () => {
  expect(pngInfo(new Uint8Array([]))).toBe(null)
  expect(pngInfo(new Uint8Array([...SIGNATURE]))).toBe(null)
  expect(pngInfo(new Uint8Array([71, 73, 70, 56, 57, 97, ...new Array(30).fill(0)]))).toBe(null)
  const good = png(400, 300)
  // Cut anywhere before the end of IHDR's size, it is not a picture header.
  for (let n = 0; n < 24; n++) expect(pngInfo(good.slice(0, n))).toBe(null)
  expect(pngInfo(png(0, 5))).toBe(null)
  // The eXIf chunk cut short: the size stays, the turn is gone.
  const exif = withOrientation(6)
  const dataEnd = exif.length - chunk('IDAT', [1, 2, 3]).length - 4
  for (let n = 33; n < exif.length; n++) {
    const info = pngInfo(exif.slice(0, n))
    expect(info?.width).toBe(40)
    if (n < dataEnd) expect(info?.turn).toEqual(none)
  }
  // A chunk that claims more than there is, and a directory that claims more entries.
  expect(turnOf(png(4, 4, [...u32(0xffffffff), ...ascii('eXIf'), 1, 2]))).toEqual(none)
  const bad = tiff(true, [[256, 1]])
  bad[9] = 200
  expect(turnOf(png(4, 4, chunk('eXIf', bad)))).toEqual(none)
  // The first directory points outside the block.
  const far = tiff(true, [[274, 6]])
  far[7] = 250
  expect(turnOf(png(4, 4, chunk('eXIf', far)))).toEqual(none)
  // Not a TIFF byte order.
  const odd = tiff(true, [[274, 6]])
  odd[0] = 88
  expect(turnOf(png(4, 4, chunk('eXIf', odd)))).toEqual(none)
})

// ---- sips ----

test('sips output gives whole pixel sizes', () => {
  expect(sipsSize('/tmp/a.jpg\n  pixelWidth: 400\n  pixelHeight: 300\n')).toEqual({ width: 400, height: 300 })
  expect(sipsSize('/tmp/a.svg\n  pixelWidth: 200.000\n  pixelHeight: 100.000\n')).toEqual({ width: 200, height: 100 })
  expect(sipsSize('  pixelHeight: 7\n  pixelWidth: 9\n')).toEqual({ width: 9, height: 7 })
  expect(sipsSize('  pixelWidth: 10.6\n  pixelHeight: 3.4\n')).toEqual({ width: 11, height: 3 })
})

test('sips output without both sizes, or with a size under 1, is null', () => {
  expect(sipsSize('')).toBe(null)
  expect(sipsSize('  pixelWidth: 400\n')).toBe(null)
  expect(sipsSize('  pixelWidth: <nil>\n  pixelHeight: <nil>\n')).toBe(null)
  expect(sipsSize('  pixelWidth: 0\n  pixelHeight: 5\n')).toBe(null)
  expect(sipsSize('  pixelWidth: -4\n  pixelHeight: 5\n')).toBe(null)
})

// ---- turning ----

test('width and height swap at 90 and 270 only', () => {
  const size = { width: 40, height: 20 }
  expect(turned(size, none)).toEqual(size)
  expect(turned(size, { degrees: 180, mirror: true })).toEqual(size)
  expect(turned(size, { degrees: 90, mirror: false })).toEqual({ width: 20, height: 40 })
  expect(turned(size, { degrees: 270, mirror: true })).toEqual({ width: 20, height: 40 })
})

// Worked through a small asymmetric grid, so that the table in pngInfo is checked against what
// EXIF says each value does to the pixels, not against itself.
type Grid = string[][]
const grid: Grid = [['a', 'b', 'c'], ['d', 'e', 'f']]
const mirror = (g: Grid): Grid => g.map(r => [...r].reverse())
const clockwise = (g: Grid): Grid => (g[0] ?? []).map((_, c) => g.map((_, r) => g[g.length - 1 - r]?.[c] ?? '?'))
const apply = (g: Grid, t: Turn): Grid => {
  let out = t.mirror ? mirror(g) : g
  for (let i = 0; i < t.degrees / 90; i++) out = clockwise(out)
  return out
}
const flat = (g: Grid) => g.map(r => r.join('')).join('/')

test('the turn of values 5 and 7 does what EXIF says: transpose and transverse', () => {
  // Transpose: mirrored along the top-left to bottom-right diagonal; the stored top row becomes the left column.
  expect(flat(apply(grid, turnOf(withOrientation(5))!))).toBe('ad/be/cf')
  // Transverse: mirrored along the other diagonal; the stored top row becomes the right column, bottom to top.
  expect(flat(apply(grid, turnOf(withOrientation(7))!))).toBe('fc/eb/da')
  // The others, for the same worked grid.
  expect(flat(apply(grid, turnOf(withOrientation(2))!))).toBe('cba/fed')
  expect(flat(apply(grid, turnOf(withOrientation(3))!))).toBe('fed/cba')
  expect(flat(apply(grid, turnOf(withOrientation(4))!))).toBe('def/abc')
  expect(flat(apply(grid, turnOf(withOrientation(6))!))).toBe('da/eb/fc')
  expect(flat(apply(grid, turnOf(withOrientation(8))!))).toBe('cf/be/ad')
})

// ---- fitting into cells ----

const cell = { width: 8, height: 16 }

test('the largest box that fits, with the other side rounded to the nearest cell', () => {
  // The two examples of the rule: 1920 x 1080 with 8 x 16 cells.
  expect(fitCells({ width: 1920, height: 1080 }, { columns: 60, rows: 40 }, cell)).toEqual({ columns: 60, rows: 17 })
  expect(fitCells({ width: 1920, height: 1080 }, { columns: 100, rows: 20 }, cell)).toEqual({ columns: 71, rows: 20 })
  // A tall photo: the rows set the scale; 20 rows are 320 pixels, 1170 * 320 / 2532 = 147.9 pixels, 18.5 cells.
  // 1748 x 496: 60 columns are 480 pixels, 496 * 480 / 1748 = 136.2 pixels, 8.5 rows.
  expect(fitCells({ width: 1170, height: 2532 }, { columns: 100, rows: 20 }, cell)).toEqual({ columns: 18, rows: 20 })
  expect(fitCells({ width: 1748, height: 496 }, { columns: 60, rows: 40 }, cell)).toEqual({ columns: 60, rows: 9 })
  expect(fitCells({ width: 800, height: 800 }, { columns: 100, rows: 20 }, cell)).toEqual({ columns: 40, rows: 20 })
  expect(fitCells({ width: 800, height: 400 }, { columns: 60, rows: 40 }, cell)).toEqual({ columns: 60, rows: 15 })
  // 10 x 21 pixel cells: 800 x 800 in 100 x 20 is 420 pixels high, 42 columns.
  expect(fitCells({ width: 800, height: 800 }, { columns: 100, rows: 20 }, { width: 10, height: 21 })).toEqual({ columns: 42, rows: 20 })
  expect(fitCells({ width: 1920, height: 1080 }, { columns: 60, rows: 40 }, { width: 10, height: 21 })).toEqual({ columns: 60, rows: 16 })
})

test('a picture smaller than the room is shown at its real size, in whole cells', () => {
  expect(fitCells({ width: 80, height: 160 }, { columns: 100, rows: 100 }, cell)).toEqual({ columns: 10, rows: 10 })
  expect(fitCells({ width: 100, height: 100 }, { columns: 100, rows: 100 }, cell)).toEqual({ columns: 12, rows: 6 })
  expect(fitCells({ width: 1, height: 1 }, { columns: 100, rows: 100 }, cell)).toEqual({ columns: 1, rows: 1 })
})

test('the room is limited to 255 by 255 cells', () => {
  expect(fitCells({ width: 100_000, height: 100_000 }, { columns: 1000, rows: 1000 }, cell)).toEqual({ columns: 255, rows: 128 })
})

test('a very wide picture takes one row and as many columns as the room has', () => {
  expect(fitCells({ width: 10_000, height: 10 }, { columns: 80, rows: 30 }, cell)).toEqual({ columns: 80, rows: 1 })
  expect(fitCells({ width: 10_000, height: 10 }, { columns: 1000, rows: 30 }, cell)).toEqual({ columns: 255, rows: 1 })
})

test('a room of one column gives a column of cells', () => {
  expect(fitCells({ width: 800, height: 800 }, { columns: 1, rows: 40 }, cell)).toEqual({ columns: 1, rows: 1 })
  expect(fitCells({ width: 8, height: 640 }, { columns: 1, rows: 40 }, cell)).toEqual({ columns: 1, rows: 40 })
})

test('a room with nothing in it still gives 1 by 1', () => {
  expect(fitCells({ width: 800, height: 800 }, { columns: 0, rows: 0 }, cell)).toEqual({ columns: 1, rows: 1 })
})

test('over many sizes and rooms: inside the room, and the side that sets the scale is full', () => {
  let seed = 12345
  const next = (max: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return 1 + (seed >> 8) % max
  }
  for (let n = 0; n < 2000; n++) {
    const size = { width: next(n % 3 === 0 ? 20_000 : 3000), height: next(n % 5 === 0 ? 20_000 : 3000) }
    const room = { columns: next(300), rows: next(80) }
    const c = n % 2 ? cell : { width: 10, height: 21 }
    const got = fitCells(size, room, c)
    const maxC = Math.min(room.columns, 255), maxR = Math.min(room.rows, 255)
    expect(got.columns >= 1 && got.columns <= maxC && got.rows >= 1 && got.rows <= maxR).toBe(true)
    // Scales as fractions, compared by cross-multiplying: the room's width over the picture's is
    // maxC*cw/w; the real size is 1.
    const widthFull = maxC * c.width <= size.width && maxC * c.width * size.height <= maxR * c.height * size.width
    const heightFull = maxR * c.height <= size.height && maxR * c.height * size.width < maxC * c.width * size.height
    if (widthFull) expect(got.columns).toBe(maxC)
    if (heightFull) expect(got.rows).toBe(maxR)
    if (!widthFull && !heightFull) {
      // The real size: the side with less room to spare takes its whole cells.
      const isWidth = maxC * c.width * size.height <= maxR * c.height * size.width
      if (isWidth) expect(got.columns).toBe(Math.max(1, Math.floor(size.width / c.width)))
      else expect(got.rows).toBe(Math.max(1, Math.floor(size.height / c.height)))
    }
    // The other side is the nearest cell to the picture's proportion, unless held at 1 or at its room.
    const exactRows = (got.columns * c.width * size.height) / (size.width * c.height)
    const exactColumns = (got.rows * c.height * size.width) / (size.height * c.width)
    if (widthFull) expect(got.rows === 1 || got.rows === maxR || Math.abs(got.rows - exactRows) <= 0.5 + 1e-9).toBe(true)
    if (heightFull) expect(got.columns === 1 || got.columns === maxC || Math.abs(got.columns - exactColumns) <= 0.5 + 1e-9).toBe(true)
  }
})

// ---- picture lines ----

test('a plain Markdown picture, with and without a title or angle brackets', () => {
  expect(pictureLine('![logo](a.png)')).toEqual({ alt: 'logo', target: 'a.png' })
  expect(pictureLine('  ![](a.png)  ')).toEqual({ alt: '', target: 'a.png' })
  expect(pictureLine('![logo](a.png "The logo")')).toEqual({ alt: 'logo', target: 'a.png' })
  expect(pictureLine("![logo](a.png 'The logo')")).toEqual({ alt: 'logo', target: 'a.png' })
  expect(pictureLine('![logo](a.png (The logo))')).toEqual({ alt: 'logo', target: 'a.png' })
  expect(pictureLine('![my logo](<my dir/a b.png>)')).toEqual({ alt: 'my logo', target: 'my dir/a b.png' })
  expect(pictureLine('![x](<a.png> "t")')).toEqual({ alt: 'x', target: 'a.png' })
  expect(pictureLine('![x](a_(1).png)')).toEqual({ alt: 'x', target: 'a_(1).png' })
  expect(pictureLine('![a [b] c](a.png)')).toEqual({ alt: 'a [b] c', target: 'a.png' })
})

test('a picture inside a link', () => {
  expect(pictureLine('[![logo](a.png)](https://example.com)')).toEqual({ alt: 'logo', target: 'a.png' })
  expect(pictureLine('[![logo](a.png "t")](https://example.com/x_(1) "title")')).toEqual({ alt: 'logo', target: 'a.png' })
  expect(pictureLine('[![logo](a.png)](<b c>)')).toEqual({ alt: 'logo', target: 'a.png' })
})

test('an img tag, with attributes in any order and either quote', () => {
  expect(pictureLine('<img src="a.png" alt="logo">')).toEqual({ alt: 'logo', target: 'a.png' })
  expect(pictureLine("<img alt='logo' src='a.png' width=\"50\" />")).toEqual({ alt: 'logo', target: 'a.png' })
  expect(pictureLine('<IMG width=50 SRC=a.png>')).toEqual({ alt: '', target: 'a.png' })
  expect(pictureLine('<img src="a.png" alt="it\'s">')).toEqual({ alt: "it's", target: 'a.png' })
  expect(pictureLine('<img src="a>b.png">')).toEqual({ alt: '', target: 'a>b.png' })
})

test('an img tag inside one-line wrappers', () => {
  const want = { alt: 'logo', target: 'a.png' }
  const img = '<img src="a.png" alt="logo">'
  expect(pictureLine(`<p>${img}</p>`)).toEqual(want)
  expect(pictureLine(`<p align="center">${img}</p>`)).toEqual(want)
  expect(pictureLine(`<a href="https://example.com">${img}</a>`)).toEqual(want)
  expect(pictureLine(`<picture>${img}</picture>`)).toEqual(want)
  expect(pictureLine(`<div class="x" align='center'>${img}</div>`)).toEqual(want)
  expect(pictureLine(`<p align="center"><a href="https://example.com/?a>b">${img}</a></p>`)).toEqual(want)
  expect(pictureLine(`  <DIV>  ${img}  </DIV>  `)).toEqual(want)
})

test('anything else on the line gives null', () => {
  for (const line of [
    '', 'text', 'text ![a](b.png)', '![a](b.png) text', '![a](b.png) ![c](d.png)', '![a](b.png)![c](d.png)',
    '![a](b.png', '![a]', '![a] (b.png)', '[a](b.png)', '![a]()', '![a](<b.png)', '![a](b.png "t" x)',
    '[![a](b.png)](c) text', '[x ![a](b.png)](c)', '[![a](b.png)]',
    '<img alt="a">', '<img src="">', '<img src="a.png"> text', '<img src="a.png"><img src="b.png">',
    '<p><img src="a.png">', '<img src="a.png"></p>', '<p><img src="a.png"></div>', '<p>text <img src="a.png"></p>',
    '<span><img src="a.png"></span>', '<picture><source srcset="a.webp"><img src="a.png"></picture>',
    '<img src="a.png', '<img src=\'a.png">', '<imgx src="a.png">',
  ]) expect(pictureLine(line)).toBe(null)
})

test('a very long line is read in time that grows with its length', () => {
  const start = Date.now()
  for (const piece of ['![', '[![', '![a](', '<p><a ', '<img src="', '![a](<', '[![a](b)](']) {
    expect(pictureLine(piece.repeat(Math.ceil(100_000 / piece.length)))).toBe(null)
  }
  expect(pictureLine('![' + 'a'.repeat(100_000) + '](b.png)')?.target).toBe('b.png')
  expect(Date.now() - start < 3000).toBe(true)
})

// ---- local targets ----

const dir = '/docs/notes'
const home = '/Users/me'

test('relative and absolute paths', () => {
  expect(localTarget('a.png', dir, home)).toBe('/docs/notes/a.png')
  expect(localTarget('./img/a.png', dir, home)).toBe('/docs/notes/img/a.png')
  expect(localTarget('../img/a.png', dir, home)).toBe('/docs/img/a.png')
  expect(localTarget('../../../../a.png', dir, home)).toBe('/a.png')
  expect(localTarget('a/./b/../c.png', dir, home)).toBe('/docs/notes/a/c.png')
  expect(localTarget('/abs/a.png', dir, home)).toBe('/abs/a.png')
  expect(localTarget('/abs//x/../a.png', dir, home)).toBe('/abs/a.png')
  expect(localTarget('~/pics/a.png', dir, home)).toBe('/Users/me/pics/a.png')
})

test('spaces, non-Latin letters and percent escapes', () => {
  expect(localTarget('my pics/a b.png', dir, home)).toBe('/docs/notes/my pics/a b.png')
  expect(localTarget('my%20pics/a%20b.png', dir, home)).toBe('/docs/notes/my pics/a b.png')
  expect(localTarget('картинки/日本語.png', dir, home)).toBe('/docs/notes/картинки/日本語.png')
  expect(localTarget('%D0%BA%D0%B0%D1%80%D1%82.png', dir, home)).toBe('/docs/notes/карт.png')
  expect(localTarget('a%2Fb.png', dir, home)).toBe('/docs/notes/a/b.png')
})

test('? and # are cut off before decoding, so %23 stays a # in the name', () => {
  expect(localTarget('a.png#top', dir, home)).toBe('/docs/notes/a.png')
  expect(localTarget('a.png?raw=true', dir, home)).toBe('/docs/notes/a.png')
  expect(localTarget('a.png?x=1#top', dir, home)).toBe('/docs/notes/a.png')
  expect(localTarget('a.png#x?y', dir, home)).toBe('/docs/notes/a.png')
  expect(localTarget('a%23b.png', dir, home)).toBe('/docs/notes/a#b.png')
  expect(localTarget('a%23b.png#frag', dir, home)).toBe('/docs/notes/a#b.png')
  expect(localTarget('a%3Fb.png', dir, home)).toBe('/docs/notes/a?b.png')
  expect(localTarget('dir#1/a.png', dir, home)).toBe('/docs/notes/dir')
})

test('an escape that is not valid stays as it is', () => {
  expect(localTarget('a%zz.png', dir, home)).toBe('/docs/notes/a%zz.png')
  expect(localTarget('100%.png', dir, home)).toBe('/docs/notes/100%.png')
  expect(localTarget('a%2.png', dir, home)).toBe('/docs/notes/a%2.png')
  expect(localTarget('a%ff.png', dir, home)).toBe('/docs/notes/a%ff.png')
  expect(localTarget('a%20%zz%20b.png', dir, home)).toBe('/docs/notes/a %zz b.png')
})

test('any scheme address, and //host, is not a local file', () => {
  for (const target of [
    'https://example.com/a.png', 'http://example.com/a.png', 'HTTPS://example.com/a.png', 'data:image/png;base64,AAAA',
    'file:///etc/a.png', 'file:a.png', 'ftp://h/a.png', 'javascript:alert(1)', 'x-y.z+w:a.png', '//host/x.png', '  //host/x.png',
  ]) expect(localTarget(target, dir, home)).toBe(null)
})

test('an empty target, or one with only a suffix, is not a file', () => {
  expect(localTarget('', dir, home)).toBe(null)
  expect(localTarget('   ', dir, home)).toBe(null)
  expect(localTarget('#top', dir, home)).toBe(null)
  expect(localTarget('?x=1', dir, home)).toBe(null)
})

test('a colon after a slash is part of the name', () => {
  expect(localTarget('a/b:c.png', dir, home)).toBe('/docs/notes/a/b:c.png')
  expect(localTarget('./a:b.png', dir, home)).toBe('/docs/notes/a:b.png')
})
