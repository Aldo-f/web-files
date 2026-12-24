// @vitest-environment node
import { inflateSync } from 'node:zlib'
import { degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, type PDFPage, type PDFRawStream } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { pagesWithSameField, replaceByPictures, shownArea, splitText } from '../pdfBlackOut'
import { pagesWithSamePicture } from '../pdfRepeats'
import { usedNames } from '../pdfResources'

/** Only the start of a JPG, which is all that the library reads. */
const JPG = Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 4, 0, 4, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0, 0xff, 0xd9)
const picture = { image: JPG, width: 200, height: 200 }

const load = async (file: Blob) => PDFDocument.load(await file.arrayBuffer())
const text = (value: string) => PDFHexString.fromText(value)
const saveAs = async (doc: PDFDocument, options = {}) =>
  new File([(await doc.save({ updateFieldAppearances: false, ...options })) as Uint8Array<ArrayBuffer>], 'test.pdf')

/** Everything in the file, with all compressed streams unpacked. Only the picture is not compressed. */
async function unpacked(file: Blob): Promise<string> {
  const contents = Buffer.from(await file.arrayBuffer()).toString('latin1')
  const streams = [...contents.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(([, stream]) => {
    const bytes = Buffer.from(stream!, 'latin1')
    return bytes.equals(JPG) ? '' : inflateSync(bytes).toString('latin1')
  })
  return [contents, ...streams].join('\n')
}

async function found(file: Blob, words: string[]): Promise<string[]> {
  const contents = await unpacked(file)
  const ways = (word: string) => {
    const wide = Buffer.from(word, 'utf16le').swap16()
    const plain = Buffer.from(word, 'latin1')
    return [word, wide.toString('latin1'), ...[wide, plain].map((bytes) => bytes.toString('hex').toUpperCase())]
  }
  return words.filter((word) => ways(word).some((way) => contents.includes(way)))
}

async function makePages(count: number) {
  const doc = await PDFDocument.create()
  for (let page = 1; page <= count; page++) doc.addPage([200, 200]).drawText(`Words ${page}`)
  return doc
}

const stream = (doc: PDFDocument, contents: string, entries = {}) =>
  doc.context.register(doc.context.flateStream(contents, entries))
const setIn = (dict: PDFDict, key: string, value: unknown) => dict.set(PDFName.of(key), dict.context.obj(value as never))
const imageOf = (doc: PDFDocument, contents: string) =>
  stream(doc, contents, { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 })
const addNote = (page: PDFPage, note: object) =>
  page.node.addAnnot(page.doc.context.register(page.doc.context.obj({ Type: 'Annot', Rect: [0, 0, 9, 9], ...note } as never)))

const secrets = [
  'Words 2', 'PICTURE', 'UNUSED', 'NOTE', 'LOOK', 'FIELDNAME', 'ANSWER', 'XFAFORM', 'ATTACHED', 'PINNED', 'AUTHOR', 'XMPDATA',
  'BOOKMARK', 'PLACENAME', 'SPOKEN', 'LOOSE', 'SCRIPT', 'THUMBNAIL', 'WORKDATA', 'LINKED', 'LABEL', 'ARTICLE', 'ORPHAN',
  'SPANNING', 'SECTION', 'LAYER', 'REPLY', 'PROPERTY', 'SETTINGS',
]

/** The second page has something private in every place that a PDF has for it. */
async function makePrivate() {
  const doc = await makePages(3)
  const { context, catalog } = doc
  const [first, second, last] = doc.getPages() as [PDFPage, PDFPage, PDFPage]
  // A list that all pages share, as many programs make it.
  const names = first.node.Resources()!.lookup(PDFName.of('Font'), PDFDict)
  const shared = context.obj({ ExtGState: {}, XObject: { Photo: imageOf(doc, 'PICTURE'), Never: imageOf(doc, 'UNUSED'), Logo: imageOf(doc, 'STAYS') } })
  const font = names.values()[0]!
  shared.set(PDFName.of('Font'), context.obj(Object.fromEntries(
    doc.getPages().flatMap(({ node }) => node.Resources()!.lookup(PDFName.of('Font'), PDFDict).keys()).map((key) => [key.decodeText(), font]),
  )))
  const list = context.register(shared)
  for (const { node } of doc.getPages()) node.set(PDFName.of('Resources'), list)
  const draw = (page: PDFPage, contents: string) => {
    const before = page.node.Contents()!
    page.node.set(PDFName.Contents, context.obj([...(before instanceof PDFArray ? before.asArray() : [page.node.get(PDFName.Contents)!]), stream(doc, contents)]))
  }
  draw(second, '/Photo Do (/Never Do) Tj')
  draw(last, '/Logo Do')

  addNote(second, { Subtype: 'Text', Contents: text('NOTE'), AP: { N: stream(doc, 'LOOK', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] }) } })
  addNote(second, { Subtype: 'Link', A: { S: 'URI', URI: PDFString.of('https://example.org/LINKED') } })
  addNote(second, { Subtype: 'FileAttachment', FS: { Type: 'Filespec', UF: text('PINNED'), EF: { F: stream(doc, 'PINNED') } } })
  const field = context.register(context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: text('FIELDNAME'), V: text('ANSWER'), Rect: [0, 0, 9, 9] } as never))
  second.node.addAnnot(field)
  const stays = context.register(context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: text('OTHERFIELD'), V: text('OTHERVALUE'), Rect: [0, 0, 9, 9] } as never))
  last.node.addAnnot(stays)
  setIn(catalog, 'AcroForm', { Fields: [field, stays], XFA: stream(doc, 'XFAFORM') })

  // The window of a note, and an answer to it, are on the next page.
  const note = second.node.Annots()!.get(0)
  addNote(last, { Subtype: 'Popup', Parent: note })
  addNote(last, { Subtype: 'Text', IRT: note, Contents: text('Answer to a note') })
  addNote(second, { Subtype: 'Text', IRT: note, Contents: text('REPLY') })
  const layer = context.register(context.obj({ Type: 'OCG', Name: text('LAYER') } as never))
  setIn(catalog, 'OCProperties', { OCGs: [layer], D: { Name: text('SETTINGS'), Order: [layer], ON: [layer] } })
  shared.set(PDFName.of('Properties'), context.obj({ Layer: layer, Spoken: { ActualText: text('PROPERTY') } } as never))
  draw(second, '/OC /Layer BDC /Span /Spoken BDC EMC EMC')
  setIn(second.node, 'Thumb', imageOf(doc, 'THUMBNAIL'))
  setIn(second.node, 'PieceInfo', { Program: { Private: text('WORKDATA') } })
  setIn(second.node, 'AA', { O: { S: 'JavaScript', JS: text('SCRIPT') } })
  setIn(first.node, 'B', [context.register(context.obj({ T: { Type: 'Thread', I: { Title: text('ARTICLE') } } } as never))])
  setIn(catalog, 'PageLabels', { Nums: [0, { P: text('LABEL') }] })
  setIn(catalog, 'Metadata', stream(doc, 'XMPDATA'))
  setIn(catalog, 'Dests', { PLACENAME: [second.ref, 'Fit'] })
  // A paragraph that starts on the second page and ends on the third.
  const parts = [{ Type: 'MCR', Pg: second.ref, MCID: 5 }, { Type: 'MCR', Pg: last.ref, MCID: 5 }]
  const spanning = { S: 'Sect', T: text('SECTION'), K: [{ S: 'P', Pg: last.ref, ActualText: text('SPANNING'), K: parts }] }
  setIn(catalog, 'StructTreeRoot', { Type: 'StructTreeRoot', K: [{ S: 'P', Pg: second.ref, ActualText: text('SPOKEN') }, { S: 'P', ActualText: text('LOOSE') }, { S: 'P', Pg: last.ref, Alt: text('HEARD') }, spanning] })
  const outlines = context.nextRef()
  const item = context.register(context.obj({ Title: text('BOOKMARK'), Parent: outlines, Dest: [second.ref, 'Fit'] } as never))
  context.assign(outlines, context.obj({ First: item, Last: item, Count: 1 }))
  setIn(catalog, 'Outlines', outlines)
  doc.setAuthor('AUTHOR')
  await doc.attach(Buffer.from('ATTACHED'), 'ATTACHED.txt')
  stream(doc, 'ORPHAN')
  return doc
}

describe('a page that becomes a picture', () => {
  it.each([true, false])('leaves nothing of it in the file, with packed objects: %s', async (useObjectStreams) => {
    const file = await saveAs(await makePrivate(), { useObjectStreams })
    expect(await found(file, secrets)).toEqual(secrets)
    const result = await replaceByPictures(file, 'new.pdf', new Map([[1, picture]]))
    expect(result.name).toBe('new.pdf')
    expect(await found(result, secrets)).toEqual([])
  })

  it('keeps the text, pictures and fields of the other pages', async () => {
    const result = await replaceByPictures(await saveAs(await makePrivate()), 'new.pdf', new Map([[1, picture]]))
    const others = ['Words 1', 'Words 3', 'STAYS', 'OTHERFIELD', 'OTHERVALUE', 'HEARD']
    expect(await found(result, others)).toEqual(others)
    const doc = await load(result)
    expect(doc.getPageCount()).toBe(3)
    expect(doc.getPage(1).getSize()).toEqual({ width: 200, height: 200 })
    const images = doc.getPage(1).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).values()
    expect(images.map((image) => Buffer.from((doc.context.lookup(image) as PDFRawStream).contents))).toEqual([Buffer.from(JPG)])
  })

  it('leaves nothing of an older version of the file', async () => {
    const file = await saveAs(await makePages(2), { useObjectStreams: false })
    const old = Buffer.from(await file.arrayBuffer())
    const contents = old.toString('latin1')
    const start = /startxref\s+(\d+)/.exec(contents)![1]
    const { largestObjectNumber } = (await load(file)).context
    const number = largestObjectNumber + 1
    const added = `\n${number} 0 obj\n(OLDVERSION)\nendobj\n`
    const xref = `xref\n${number} 1\n${String(old.length + 1).padStart(10, '0')} 00000 n \n`
    const root = /\/Root (\d+ 0 R)/.exec(contents)![1]
    const update = `${added}${xref}trailer\n<</Size ${number + 1}/Root ${root}/Prev ${start}>>\nstartxref\n${old.length + added.length}\n%%EOF`
    const updated = new File([old, update], 'test.pdf')
    expect(await found(updated, ['OLDVERSION'])).toEqual(['OLDVERSION'])
    const result = await replaceByPictures(updated, 'new.pdf', new Map([[0, picture]]))
    expect(await found(result, ['OLDVERSION', 'Words 1', 'Words 2'])).toEqual(['Words 2'])
  })

  it('refuses when a cropped page has the same drawing', async () => {
    const doc = await makePages(2)
    const [first, second] = doc.getPages() as [PDFPage, PDFPage]
    second.node.set(PDFName.Contents, first.node.get(PDFName.Contents)!)
    second.setCropBox(0, 100, 200, 100)
    await expect(replaceByPictures(await saveAs(doc), 'new.pdf', new Map([[0, picture]]))).rejects.toMatchObject({ problem: 'unsure' })
  })

  it('refuses when another page can not be read', async () => {
    const doc = await makePages(2)
    doc.getPage(1).node.set(PDFName.Contents, doc.context.register(doc.context.stream('??', { Filter: 'Unknown' })))
    await expect(replaceByPictures(await saveAs(doc), 'new.pdf', new Map([[0, picture]]))).rejects.toMatchObject({ problem: 'unsure' })
  })

  it('tells which other pages show the same form field', async () => {
    const doc = await makePages(3)
    const field = doc.getForm().createTextField('group.shared')
    for (const index of [0, 2]) field.addToPage(doc.getPage(index))
    doc.getForm().createTextField('group.other').addToPage(doc.getPage(1))
    expect(await pagesWithSameField(await saveAs(doc), (index) => index === 0)).toEqual([2])
  })
})

describe('a picture that is on more pages', () => {
  const box = (x: number, y: number) => [{ x, y, width: 0.1, height: 0.1 }]
  /** Draws at the top left (20 to 60 of 200 points) of a page, and at the bottom right (140 to 180). */
  const TOP = 'q 40 0 0 40 20 140 cm /Pic Do Q'
  const BOTTOM = 'q 40 0 0 40 140 20 cm /Pic Do Q'

  async function check(contents: string[], areas: [number, ReturnType<typeof box>][], change: (doc: PDFDocument) => void = () => {}) {
    const doc = await PDFDocument.create()
    // Every page has its own copy, as programs that join files make it.
    for (const content of contents) {
      const page = doc.addPage([200, 200])
      page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Pic: imageOf(doc, 'SCAN'), Other: imageOf(doc, 'LOGO') } }))
      page.node.set(PDFName.Contents, stream(doc, content))
    }
    change(doc)
    const file = await saveAs(doc)
    const result = await replaceByPictures(file, 'new.pdf', new Map(areas.map(([index]) => [index, picture])))
    return pagesWithSamePicture(file, result, new Map(areas))
  }

  it('is found on the other pages, but only when it is under a box', async () => {
    expect(await check([TOP, BOTTOM, '/Other Do', TOP], [[0, box(0.2, 0.2)]])).toEqual([1, 3])
    expect(await check([TOP, BOTTOM], [[0, box(0.8, 0.8)]])).toEqual([])
  })

  it('is found next to the box, and on another page with a box somewhere else', async () => {
    expect(await check([`${TOP} ${BOTTOM}`, '/Other Do'], [[0, box(0.2, 0.2)]])).toEqual([0])
    expect(await check([TOP, BOTTOM], [[0, box(0.2, 0.2)], [1, box(0.2, 0.2)]])).toEqual([1])
    expect(await check([TOP, BOTTOM], [[0, box(0.2, 0.2)], [1, box(0.8, 0.8)]])).toEqual([])
  })

  it('is found on a turned page, in a group, in a note and between the instructions', async () => {
    expect(await check([TOP, TOP], [[0, box(0.7, 0.2)]], (doc) => doc.getPage(0).setRotation(degrees(90)))).toEqual([1])
    const group = (doc: PDFDocument) => {
      const list = doc.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict)
      const inner = { XObject: { Pic: list.get(PDFName.of('Pic'))! } }
      list.set(PDFName.of('Group'), stream(doc, TOP, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200], Matrix: [1, 0, 0, 1, 100, 0], Resources: inner }))
    }
    expect(await check(['/Group Do', TOP], [[0, box(0.7, 0.2)]], group)).toEqual([1])
    expect(await check(['/Group Do', TOP], [[0, box(0.2, 0.2)]], group)).toEqual([])
    const note = (doc: PDFDocument) => {
      const page = doc.getPage(0)
      const look = stream(doc, 'q /Pic Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: { XObject: { Pic: imageOf(doc, 'SCAN') } } })
      page.node.set(PDFName.Annots, doc.context.obj([{ Type: 'Annot', Subtype: 'Stamp', Rect: [20, 140, 60, 180], AP: { N: look } }] as never))
    }
    expect(await check(['', TOP], [[0, box(0.2, 0.2)]], note)).toEqual([1])
    const inline = 'q 40 0 0 40 20 140 cm BI /W 1 /H 1 /BPC 8 /CS /G ID x EI Q'
    expect(await check([inline, `1 w ${inline}`], [[0, box(0.2, 0.2)]])).toEqual([1])
  })

  it('is found when it is drawn with lines', async () => {
    expect(await check(['0 0 m 9 9 l S', '0 0 m 9 9 l S', '1 w'], [[0, box(0.2, 0.2)]])).toEqual([1])
  })
})

describe('names in drawing instructions', () => {
  it('skips texts, comments and pictures between them', () => {
    const { names, drawn } = usedNames('/F1 12 Tf (a \\) /No Do (x)) Tj % /No Do\n/A#42 Do BI /W 1 ID /No Do \x01 EI /Last Do')
    expect([...names]).toEqual(['F1', 'AB', 'W', 'Last'])
    expect([...drawn]).toEqual(['AB', 'Last'])
  })
})

describe('boxes', () => {
  const box = { id: 1, page: 0, turn: 0, kind: 'box' as const, x: 0.1, y: 0.2, width: 0.3, height: 0.05 }

  it('turn along with the page', () => {
    const area = shownArea(box, 1)
    expect(area.x).toBeCloseTo(0.75)
    expect(area.y).toBeCloseTo(0.1)
    expect([area.width, area.height]).toEqual([0.05, 0.3])
    const back = shownArea({ ...box, turn: 1 }, 1)
    expect(back).toEqual({ x: 0.1, y: 0.2, width: 0.3, height: 0.05 })
  })

  it('cover the words that are mostly under them', () => {
    const line = { text: 'Account 12345678 end', start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } }
    expect(splitText(line, [{ x: 0.42, y: 0.45, width: 0.36, height: 0.1 }])).toEqual({ covered: '12345678', visible: 'account end' })
    expect(splitText(line, [{ x: 0.42, y: 0.6, width: 0.36, height: 0.1 }])).toEqual({ covered: '', visible: 'account 12345678 end' })
  })
})
