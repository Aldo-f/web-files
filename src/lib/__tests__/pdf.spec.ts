// @vitest-environment node
import { inflateSync } from 'node:zlib'
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, type PDFPage } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'
import { densityOf, imageTurn, withoutDetails } from '../imageHead'
import {
  changePages, checkPdf, combine, extractPages, fitsInPdf, formatPages, moveItems, parsePages,
  needsPicture, type MissingPages, type PageChoice, type Stamp,
} from '../pdf'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
// Node has no canvas. This picture starts 1 point left of the line, and goes from 8 points above it to 2 below it.
vi.mock('../textPicture', () => ({
  pictureOfLine: (text: string) => (text.trim() ? { image: `data:image/png;base64,${PNG}`, left: -1, up: 8, width: 20, height: 10 } : null),
}))
const bytesOf = (base64: string) => Uint8Array.from(Buffer.from(base64, 'base64'))
const asFile = (bytes: Uint8Array, name = 'test.pdf') => new File([bytes as Uint8Array<ArrayBuffer>], name)
const source = (file: File) => ({ name: file.name, read: async () => file })
const keep = (...pages: number[]): PageChoice[] => pages.map((index) => ({ index, turn: 0 }))

/** Every page has its own width, so it can be recognized: 101, 102 and so on. */
async function makePdf(count: number, name = 'test.pdf', first = 101): Promise<File> {
  const doc = await PDFDocument.create()
  for (let index = 0; index < count; index++) {
    doc.addPage([first + index, 200]).drawText(`Secret ${first + index}`, { x: 5, y: 100, size: 10 })
  }
  return asFile(await doc.save(), name)
}

const load = async (file: Blob) => PDFDocument.load(await file.arrayBuffer())
const widths = async (file: Blob) => (await load(file)).getPages().map((page) => page.getWidth())

/** All drawing instructions in the file, also those that no page uses. */
async function drawings(file: Blob): Promise<string> {
  const doc = await load(file)
  return doc.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) => (object instanceof PDFRawStream ? [Buffer.from(object.contents)] : []))
    .map((contents) => {
      try {
        return inflateSync(contents).toString('latin1')
      } catch {
        return contents.toString('latin1')
      }
    })
    .join('\n')
}
const hex = (text: string) => Buffer.from(text, 'latin1').toString('hex').toUpperCase()

/** Damages the start of the third of six pages, so libraries can't find it. */
async function pdfWithDamagedPage(): Promise<File> {
  const doc = await load(await makePdf(6))
  const { objectNumber } = doc.getPage(2).ref
  const text = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1')
  const damaged = text.replace(`\n${objectNumber} 0 obj`, (start) => 'x'.repeat(start.length))
  expect(damaged).not.toBe(text)
  return asFile(Buffer.from(damaged, 'latin1'), 'midbad.pdf')
}

async function cutOffPdf(): Promise<File> {
  const bytes = await (await load(await makePdf(6))).save({ useObjectStreams: false })
  return asFile(bytes.slice(0, bytes.length * 0.75), 'cutoff.pdf')
}

/** Links the first page to the last one. */
async function linkedPdf(): Promise<File> {
  const doc = await load(await makePdf(3))
  const [first, , last] = doc.getPages()
  const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], Dest: [last!.ref, 'Fit'] })
  first!.node.addAnnot(doc.context.register(link))
  return asFile(await doc.save())
}

/** Lists the first page again at the end. The pages share a link and an indirect list of drawings. */
async function repeatingPdf(): Promise<File> {
  const doc = await load(await makePdf(3))
  const [first, offer] = doc.getPages()
  const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], P: first!.ref, Dest: [offer!.ref, 'Fit'] })
  first!.node.addAnnot(doc.context.register(link))
  first!.node.set(PDFName.Contents, doc.context.register(first!.node.Contents()!))
  doc.catalog.Pages().pushTreeNode(first!.ref)
  doc.catalog.Pages().set(PDFName.of('Count'), doc.context.obj(4))
  return asFile(await doc.save({ addDefaultPage: false }))
}

const linksOf = (doc: PDFDocument, index: number) =>
  doc.getPage(index).node.Annots()!.asArray().map((note) => doc.context.lookup(note, PDFDict))

/** The second page has a font whose name has a space, which the library can't read. */
async function pdfWithUnreadableFont(): Promise<File> {
  const doc = await load(await makePdf(3))
  const file = doc.context.register(doc.context.flateStream('FONTFILE'))
  const descriptor = doc.context.register(doc.context.obj({ Type: 'FontDescriptor', FontFile2: file }))
  const font = doc.context.register(
    doc.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial_Unicode', FontDescriptor: descriptor }),
  )
  doc.getPage(1).node.setFontDictionary(PDFName.of('Odd'), font)
  const text = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1')
  return asFile(Buffer.from(text.replace('/Arial_Unicode', '/Arial,U code'), 'latin1'), 'space.pdf')
}

describe('a part that can not be read', () => {
  const unreadable = { problem: 'unreadable' }

  it('stops when the page that uses it would lose text', async () => {
    const file = await pdfWithUnreadableFont()
    await expect(changePages(file, 'a.pdf', keep(1, 2))).rejects.toMatchObject(unreadable)
    await expect(extractPages(file, 'a.pdf', keep(1))).rejects.toMatchObject(unreadable)
    await expect(combine([source(file)], 'a.pdf')).rejects.toMatchObject({ ...unreadable, file: 'space.pdf' })
  })

  it('does not matter for other pages, or when everything stays', async () => {
    const file = await pdfWithUnreadableFont()
    expect(await widths(await changePages(file, 'a.pdf', keep(0, 2)))).toEqual([101, 103])
    const turned = await changePages(file, 'a.pdf', [{ index: 0, turn: 1 }, ...keep(1, 2)])
    expect(await drawings(turned)).toContain('FONTFILE')
  })
})

describe('combining', () => {
  it('keeps the order of the files', async () => {
    const files = [await makePdf(2, 'b.pdf', 301), await makePdf(1, 'a.pdf', 101)]
    const result = await combine(files.map(source), 'all.pdf')
    expect(result.name).toBe('all.pdf')
    expect(await widths(result)).toEqual([301, 302, 101])
  })

  it('gives every image its own page', async () => {
    const image = asFile(bytesOf(PNG), 'photo.png')
    const result = await combine([source(image), source(await makePdf(1))], 'all.pdf')
    expect(await widths(result)).toEqual([595.28, 101])
  })

  it('keeps links between pages working', async () => {
    const doc = await load(await combine([source(await makePdf(1)), source(await linkedPdf())], 'all.pdf'))
    const pages = doc.getPages()
    const link = pages[1]!.node.Annots()!.lookup(0, PDFDict)
    expect(link.lookup(PDFName.of('Dest'), PDFArray).get(0)).toBe(pages[3]!.ref)
  })

  it('tells which file is the problem', async () => {
    const good = source(await makePdf(1))
    const broken = source(asFile(new TextEncoder().encode('not a pdf'), 'broken.pdf'))
    const image = source(asFile(new TextEncoder().encode('not an image'), 'broken.jpg'))
    await expect(combine([good, broken], 'a.pdf')).rejects.toMatchObject({ problem: 'damaged', file: 'broken.pdf' })
    await expect(combine([good, image], 'a.pdf')).rejects.toMatchObject({ problem: 'image', file: 'broken.jpg' })
  })

  it.each([['damaged page', pdfWithDamagedPage], ['cut off file', cutOffPdf]])('names a PDF with a %s', async (_, make) => {
    const file = await make()
    await expect(combine([source(file)], 'a.pdf')).rejects.toMatchObject({ problem: 'damaged', file: file.name })
  })

  it('can go on without the pages of a damaged PDF', async () => {
    const asked: MissingPages[] = []
    const acceptsMissing = async (missing: MissingPages) => asked.push(missing) > 0
    const result = await combine([source(await pdfWithDamagedPage())], 'a.pdf', { acceptsMissing })
    expect(asked).toEqual([{ name: 'midbad.pdf', readable: 5, total: 6 }])
    expect(await widths(result)).toEqual([101, 102, 104, 105, 106])
  })

  it('accepts a PDF with a wrong list of positions', async () => {
    const bytes = await (await load(await makePdf(3))).save({ useObjectStreams: false })
    const text = Buffer.from(bytes).toString('latin1').replace(/startxref\n\d+/, 'startxref\n9')
    const file = asFile(Buffer.from(text, 'latin1'))
    expect(await checkPdf(file)).toMatchObject({ signed: false, count: 3 })
    expect(await widths(await combine([source(file)], 'a.pdf'))).toEqual([101, 102, 103])
  })

  it('stops when asked', async () => {
    const signal = AbortSignal.abort()
    await expect(combine([source(await makePdf(1))], 'a.pdf', { signal })).rejects.toThrow()
  })

  it('accepts only PDF, JPG and PNG', () => {
    expect(['a.PDF', 'b.jpg', 'c.jpeg', 'd.png', 'e.jfif'].every(fitsInPdf)).toBe(true)
    expect(['a.webp', 'b.docx', 'pdf'].some(fitsInPdf)).toBe(false)
  })
})

describe('changing pages', () => {
  it('reorders and deletes', async () => {
    expect(await widths(await changePages(await makePdf(4), 'a.pdf', keep(3, 0, 2)))).toEqual([104, 101, 103])
  })

  it('adds a turn to the turn a page already has', async () => {
    const doc = await load(await makePdf(2))
    doc.getPage(0).setRotation(degrees(270))
    const choices = [{ index: 0, turn: 2 }, { index: 1, turn: -1 }]
    const result = await load(await changePages(asFile(await doc.save()), 'a.pdf', choices))
    expect(result.getPages().map((page) => page.getRotation().angle)).toEqual([90, 270])
  })

  it('removes the contents of deleted pages from the file, also when linked', async () => {
    const file = await linkedPdf()
    expect(await drawings(file)).toContain(hex('Secret 103'))
    for (const change of [changePages, extractPages]) {
      const result = await drawings(await change(file, 'a.pdf', keep(0, 1)))
      expect(result).toContain(hex('Secret 101'))
      expect(result).not.toContain(hex('Secret 103'))
    }
  })

  it('keeps sizes that pages inherit from a group', async () => {
    const doc = await load(await makePdf(2))
    const [page] = doc.getPages()
    const box = page!.node.MediaBox()
    page!.node.delete(PDFName.of('MediaBox'))
    const group = doc.context.obj({ Type: 'Pages', Kids: [page!.ref], Count: 1, MediaBox: box })
    const groupRef = doc.context.register(group)
    const root = doc.catalog.Pages()
    group.set(PDFName.of('Parent'), doc.catalog.get(PDFName.of('Pages')) as PDFRef)
    root.Kids().set(0, groupRef)
    page!.node.setParent(groupRef)
    expect(await widths(await changePages(asFile(await doc.save()), 'a.pdf', keep(1, 0)))).toEqual([102, 101])
  })

  describe.each([['changing', changePages], ['extracting', extractPages]])('a page that is listed twice, when %s', (_, change) => {
    it('stays when the other one is deleted, with its link', async () => {
      for (const [choices, sizes] of [[keep(0, 1, 2), [101, 102, 103]], [keep(1, 2, 3), [102, 103, 101]]] as const) {
        const result = await change(await repeatingPdf(), 'a.pdf', [...choices])
        expect(await widths(result)).toEqual(sizes)
        const doc = await load(result)
        const position = sizes.indexOf(101 as never)
        const [link] = linksOf(doc, position)
        expect(link!.get(PDFName.of('P'))).toBe(doc.getPage(position).ref)
        expect(link!.lookup(PDFName.of('Dest'), PDFArray).get(0)).toBe(doc.getPage(sizes.indexOf(102 as never)).ref)
      }
    })

    it('turns and gets text alone', async () => {
      const choices = keep(0, 1, 2, 3).map((choice) => (choice.index === 3 ? { ...choice, turn: 1 } : choice))
      const stamp: Stamp = { id: 1, page: 3, turn: 0, x: 0, y: 0, kind: 'text', text: 'Only here', size: 10 }
      const result = await change(await repeatingPdf(), 'a.pdf', choices, [stamp])
      const pages = (await load(result)).getPages()
      expect(pages.map((page) => page.getRotation().angle)).toEqual([0, 0, 0, 90])
      const [first, last] = [pages[0]!, pages[3]!].map(({ node }) => node.Contents() as PDFArray)
      expect(first!.size()).toBe(3)
      expect(last!.size()).toBeGreaterThan(3)
      expect(last!.asArray()).toContain(first!.get(0))
      expect((await drawings(result)).split(hex('Secret 101'))).toHaveLength(2)
    })
  })

  it('separates a group of pages that is listed twice', async () => {
    const doc = await load(await makePdf(2))
    const root = doc.catalog.get(PDFName.of('Pages')) as PDFRef
    const group = doc.context.obj({ Type: 'Pages', Parent: root, Kids: doc.catalog.Pages().Kids(), Count: 2 })
    const ref = doc.context.register(group)
    for (const page of doc.getPages()) page.node.setParent(ref)
    doc.catalog.Pages().set(PDFName.of('Kids'), doc.context.obj([ref, ref]))
    doc.catalog.Pages().set(PDFName.of('Count'), doc.context.obj(4))
    const file = asFile(await doc.save({ addDefaultPage: false }))
    expect(await widths(await changePages(file, 'a.pdf', keep(0, 1, 3)))).toEqual([101, 102, 102])

    group.set(PDFName.of('Kids'), doc.context.obj([ref]))
    const circular = asFile(await doc.save({ addDefaultPage: false }))
    await expect(checkPdf(circular)).rejects.toMatchObject({ problem: 'damaged' })
  })

  it('extracts pages into a new file', async () => {
    expect(await widths(await extractPages(await makePdf(5), 'a.pdf', keep(1, 3)))).toEqual([102, 104])
  })

  it('refuses files with a password and finds digital signatures', async () => {
    const doc = await load(await makePdf(1))
    doc.context.register(doc.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3] }))
    expect(await checkPdf(asFile(await doc.save()))).toMatchObject({ signed: true, count: 1 })
    expect(await checkPdf(await makePdf(1))).toMatchObject({ signed: false, count: 1 })
    doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: 'Standard', O: PDFString.of('x') }))
    const locked = asFile(await doc.save({ useObjectStreams: false }))
    await expect(checkPdf(locked)).rejects.toMatchObject({ problem: 'password' })
    await expect(changePages(locked, 'a.pdf', keep(0))).rejects.toMatchObject({ problem: 'password' })
  })
})

describe('text and signatures', () => {
  const place = { id: 1, page: 0, turn: 0, x: 0.1, y: 0.5 }
  const text: Stamp = { ...place, kind: 'text', text: 'Caf\u00e9\nline', size: 10 }

  it('puts them on the page', async () => {
    const signature: Stamp = { ...place, kind: 'signature', image: `data:image/png;base64,${PNG}`, width: 0.5, ratio: 0.4 }
    const result = await drawings(await changePages(await makePdf(1), 'a.pdf', keep(0), [text, signature]))
    expect(result).toContain(hex('Caf\u00e9'))
    expect(result).toContain(hex('line'))
    expect(result).toMatch(/\/Image\S* Do/)
  })

  it.each([0, 1, 2, 3])('stands upright at the right place after %i quarter turns', async (turn) => {
    // The page is 101 by 200 points.
    const stamp: Stamp = { ...place, turn, kind: 'text', text: 'X', size: 10 }
    const result = await drawings(await changePages(await makePdf(1), 'a.pdf', [{ index: 0, turn }], [stamp]))
    const [, a, b, , , x, y] = /(\S+) (\S+) (\S+) (\S+) (\S+) (\S+) Tm\s*<58> Tj/.exec(result)!.map(Number)
    const onItsSide = turn % 2 === 1
    const right = 0.1 * (onItsSide ? 200 : 101)
    const down = 0.5 * (onItsSide ? 101 : 200) + 9.465
    const expected = [[right, 200 - down], [down, right], [101 - right, down], [101 - down, 200 - right]][turn]!
    expect(x).toBeCloseTo(expected[0]!, 3)
    expect(y).toBeCloseTo(expected[1]!, 3)
    expect([a, b].map((value) => Math.round(value!) + 0)).toEqual([[1, 0], [0, 1], [-1, 0], [0, -1]][turn])
  })

  it('leaves out what is on pages that are not chosen', async () => {
    const result = await extractPages(await makePdf(2), 'a.pdf', keep(1), [text])
    expect(await drawings(result)).not.toContain(hex('line'))
  })

  /** Where the text is on the shown page of 400 x 600, and how large, according to the other library. */
  async function shownText(change: (page: PDFPage) => void, turn: number) {
    const doc = await PDFDocument.create()
    change(doc.addPage([400, 600]))
    const stamp: Stamp = { id: 1, page: 0, turn, x: 0.1, y: 0.2, kind: 'text', text: 'X', size: 20 }
    const file = asFile(await doc.save(), 'a.pdf')
    const result = await changePages(file, 'a.pdf', [{ index: 0, turn }], [stamp])
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: await result.arrayBuffer(), verbosity: 0 })
    const page = await (await task.promise).getPage(1)
    const viewport = page.getViewport({ scale: 1 })
    const [item] = (await page.getTextContent()).items as { transform: number[] }[]
    const [a, b, , , x, y] = item!.transform
    const place = viewport.convertToViewportPoint(x!, y!)
    await task.destroy()
    return [viewport.width, viewport.height, ...place, Math.hypot(a!, b!) * viewport.userUnit].map((value) => Math.round(value * 100) / 100)
  }

  it.each([
    ['a crop box around the page', (page: PDFPage) => page.setCropBox(-50, -50, 500, 700)],
    ['a crop box that is partly outside', (page: PDFPage) => (page.setMediaBox(0, 0, 900, 600), page.setCropBox(500, -100, 900, 900))],
    ['a crop box next to the page', (page: PDFPage) => page.setCropBox(1000, 1000, 50, 50)],
    ['a crop box with its corners swapped', (page: PDFPage) => (page.setMediaBox(0, 0, 900, 900), page.setCropBox(450, 650, -400, -600))],
    ['units of 2 points', (page: PDFPage) => (page.setSize(200, 300), page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2)))],
  ])('puts text where it was shown, with %s', async (_, change) => {
    for (const turn of [0, 1]) expect(await shownText(change, turn)).toEqual(await shownText(() => {}, turn))
  })

  it('makes a picture only of lines with letters the font does not have', async () => {
    expect(await needsPicture('Caf\u00e9 \u20ac\t5\nline')).toBe(false)
    expect(await needsPicture('Caf\u00e9\n\u4f60')).toBe(true)
    const stamp: Stamp = { ...text, text: 'Caf\u00e9\n\u4f60\nline' }
    const result = await drawings(await changePages(await makePdf(1), 'a.pdf', keep(0), [stamp]))
    expect(result).toContain(hex('Caf\u00e9'))
    expect(result).toContain(hex('line'))
    expect(result.match(/\/Image\S* Do/g)).toHaveLength(1)
  })

  it('has the picture of a line that is on every page only once', async () => {
    const stamps = [0, 1, 2].map((page): Stamp => ({ ...text, page, text: '\u4f60' }))
    const pictures = async (count: number) => {
      const doc = await load(await changePages(await makePdf(3), 'a.pdf', keep(0, 1, 2), stamps.slice(0, count)))
      return doc.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFRawStream && String(object.dict).includes('/Image')).length
    }
    expect(await pictures(1)).toBeGreaterThan(0)
    expect(await pictures(3)).toBe(await pictures(1))
  })

  it.each([0, 1, 2, 3])('puts a picture of a line at the place of the text after %i quarter turns', async (turn) => {
    const placeOf = async (letter: string, find: RegExp) => {
      const stamp: Stamp = { ...place, turn, kind: 'text', text: letter, size: 10 }
      const result = await drawings(await changePages(await makePdf(1), 'a.pdf', [{ index: 0, turn }], [stamp]))
      return find.exec(result)!.slice(1).map(Number)
    }
    const [x, y] = await placeOf('X', /(\S+) (\S+) Tm\s*<58> Tj/)
    const [left, bottom, cos, sin] = await placeOf('\u4f60', /1 0 0 1 (\S+) (\S+) cm\s+(\S+) (\S+) \S+ \S+ 0 0 cm[^Q]*\/Image\S* Do/)
    // The corner is 1 point to the left and 2 points down, seen along the text.
    expect(left).toBeCloseTo(x! - cos! + 2 * sin!, 3)
    expect(bottom).toBeCloseTo(y! - sin! - 2 * cos!, 3)
    expect([cos, sin].map((value) => Math.round(value!) + 0)).toEqual([[1, 0], [0, 1], [-1, 0], [0, -1]][turn])
  })
})

describe('choosing pages', () => {
  it('reads and writes page ranges', () => {
    expect(parsePages('1-3, 5', 5)).toEqual([0, 1, 2, 4])
    expect(parsePages('4,2', 5)).toEqual([3, 1])
    for (const wrong of ['', '0', '6', '3-1', '1-', 'a', '1,,2']) expect(parsePages(wrong, 5), wrong).toBeNull()
    expect(formatPages([4, 0, 2, 1])).toBe('1-3, 5')
  })

  it('moves items together', () => {
    const moving = (item: string) => 'bd'.includes(item)
    expect(moveItems([...'abcde'], moving, 0).join('')).toBe('bdace')
    expect(moveItems([...'abcde'], moving, 5).join('')).toBe('acebd')
    expect(moveItems([...'abcde'], moving, 3).join('')).toBe('acbde')
  })
})

describe('the page of a picture', () => {
  const short = (...values: number[]) => values.flatMap((value) => [value >> 8, value & 255])
  const long = (value: number) => [...short(value >>> 16), ...short(value & 0xffff)]
  const part = (marker: number, contents: number[]) => [0xff, marker, ...short(contents.length + 2), ...contents]
  const jfif = (unit: number, across: number, down = across) => part(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, unit, ...short(across, down), 0, 0])
  const field = (tag: number, kind: number, value: number[]) => [...short(tag, kind), ...long(1), ...value]
  /** Orientation, and the density with its unit. */
  const exif = (turned: number, density: number, unit = 2) => part(0xe1, [
    0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, ...long(8), ...short(4),
    ...field(0x0112, 3, [...short(turned), 0, 0]), ...field(0x011a, 5, long(62)), ...field(0x011b, 5, long(62)),
    ...field(0x0128, 3, [...short(unit), 0, 0]), ...long(0), ...long(density), ...long(1),
  ])
  const jpg = (width: number, height: number, ...details: number[][]) =>
    Uint8Array.from([0xff, 0xd8, ...details.flat(), ...part(0xc0, [8, ...short(height, width), 3, 1, 17, 0, 2, 17, 0, 3, 17, 0]), 0xff, 0xd9])
  const png = (density?: number) => {
    const chunk = (kind: string, contents: number[]) => [...long(contents.length), ...Buffer.from(kind), ...contents, 0, 0, 0, 0]
    const size = density ? chunk('pHYs', [...long(density), ...long(density), 1]) : []
    return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...chunk('IHDR', Array(13).fill(0)), ...size, ...chunk('IDAT', [])])
  }

  async function pageOf(bytes: Uint8Array, pageSize?: 'a4' | 'image') {
    const file = await combine([source(asFile(bytes, 'photo.jpg'))], 'a.pdf', { pageSize })
    const doc = await load(file)
    const page = doc.getPage(0)
    const steps = [...(await drawings(file)).matchAll(/([\d.]+) 0 0 ([\d.]+) 0 0 cm/g)]
    // The other steps only move the picture.
    const [, across, down] = steps.find(([, scale]) => scale !== '1')!
    const scale = [across, down].map((value) => Math.round(Number(value)))
    const { width, height } = page.getSize()
    return { page: [width, height].map(Math.round), image: scale, turn: page.getRotation().angle }
  }

  it('is A4 for an A4 scan of 300 dots per inch', async () => {
    const scans = [jpg(2480, 3508, jfif(1, 300)), jpg(2480, 3508, jfif(2, 118)), jpg(2480, 3508, exif(1, 300)), jpg(2480, 3508, jfif(0, 1), exif(1, 300))]
    for (const scan of scans) {
      const { page } = await pageOf(scan)
      expect(page[0]).toBeCloseTo(595, -1)
      expect(page[1]).toBeCloseTo(842, -1)
    }
    expect((await pageOf(jpg(4961, 3508, jfif(1, 300)))).page).toEqual([1191, 842])
  })

  it('is A4 for a photo without a size, lying or standing like the photo', async () => {
    expect(await pageOf(jpg(3000, 4000))).toEqual({ page: [595, 842], image: [595, 794], turn: 0 })
    expect(await pageOf(jpg(12000, 9000, jfif(1, 72)))).toEqual({ page: [842, 595], image: [794, 595], turn: 0 })
    // Not stretched.
    expect(await pageOf(jpg(400, 400))).toEqual({ page: [595, 842], image: [300, 300], turn: 0 })
  })

  it('can be as large as the picture', async () => {
    expect(await pageOf(jpg(1200, 800), 'image')).toEqual({ page: [900, 600], image: [900, 600], turn: 0 })
    expect((await pageOf(jpg(2480, 3508, jfif(1, 300)), 'image')).page).toEqual([595, 842])
  })

  it('still turns photos upright', async () => {
    expect(await pageOf(jpg(4000, 3000, exif(6, 72)))).toEqual({ page: [842, 595], image: [794, 595], turn: 90 })
  })

  it('adds a chosen turn to the turn of the photo', async () => {
    const sources = [1, 3].map((turn) => ({ ...source(asFile(jpg(4000, 3000, exif(6, 72)), 'photo.jpg')), turn }))
    const doc = await load(await combine(sources, 'a.pdf'))
    expect(doc.getPages().map((page) => page.getRotation().angle)).toEqual([180, 0])
  })

  it('uses the size in a PNG, and ignores a damaged or unlikely one', () => {
    expect(densityOf(png(11811))!.across).toBeCloseTo(300)
    expect(densityOf(png(3780))).toBeNull()
    expect(densityOf(png())).toBeNull()
    expect(densityOf(jpg(10, 10, exif(1, 300)).slice(0, 60))).toBeNull()
    expect(densityOf(jpg(10, 10, jfif(1, 300, 0)))).toBeNull()
    expect(densityOf(new Uint8Array())).toBeNull()
  })
})

describe('photo orientation', () => {
  const photo = (value: number) => {
    const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0]
    return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2, ...exif, 0xff, 0xda])
  }

  const part = (marker: number, text: string) => {
    const bytes = Buffer.from(text, 'latin1')
    return Buffer.from([0xff, marker, 0, bytes.length + 2, ...bytes])
  }
  const orientation = Buffer.from(photo(6)).subarray(2, -2)
  const size = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 20, 0, 10, 1, 1, 0x11, 0])
  // With an ordinary 255, a divider, and a comment between two passes over the picture.
  const firstScan = Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0xff, 0, 0xff, 0xd0, 0x34])
  const secondScan = Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x56])
  const end = Buffer.from([0xff, 0xd9])
  const colours = [part(0xe0, 'JFIF\0'), part(0xe2, 'ICC_PROFILE\0'), part(0xee, 'Adobe\0')]
  const picture = [size, firstScan, secondScan, end]
  const start = Buffer.from([0xff, 0xd8])
  const detailed = Buffer.concat([
    start, colours[0]!, orientation, part(0xe1, 'http://ns.adobe.com/xap GPS'), part(0xe2, 'MPF\0'), ...colours.slice(1),
    part(0xed, 'Photoshop AUTHOR'), part(0xfe, 'COMMENT'), size, firstScan, part(0xfe, 'BETWEEN'), secondScan, end,
    start, part(0xe1, 'Exif SECOND PHOTO'), end,
  ])

  it('removes the details of a photo, and what comes after it', () => {
    expect(Buffer.from(withoutDetails(detailed))).toEqual(Buffer.concat([start, ...colours, ...picture]))
  })

  it('puts no details of a photo in a PDF', async () => {
    const doc = await load(await combine([source(asFile(detailed, 'photo.jpg'))], 'a.pdf'))
    expect(doc.getPage(0).getRotation().angle).toBe(90)
    const contents = doc.context
      .enumerateIndirectObjects()
      .map(([, object]) => (object instanceof PDFRawStream ? Buffer.from(object.contents).toString('latin1') : ''))
      .join()
    expect(contents).toContain('Adobe')
    for (const word of ['Exif', 'GPS', 'MPF', 'AUTHOR', 'COMMENT', 'BETWEEN', 'SECOND']) expect(contents).not.toContain(word)
  })

  it('turns photos upright', () => {
    expect([1, 3, 6, 8, 9].map((value) => imageTurn(photo(value)))).toEqual([0, 2, 1, 3, 0])
    expect(imageTurn(photo(6).slice(0, 20))).toBe(0)
    expect(imageTurn(bytesOf(PNG))).toBe(0)
  })
})
