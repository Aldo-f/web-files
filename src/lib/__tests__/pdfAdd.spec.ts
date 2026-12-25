// @vitest-environment node
import { decodePDFRawStream, degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { changePages, extractPages } from '../pdf'
import { addToEnd, numberStamps, type Numbering, type SizedPage } from '../pdfAdd'

const asFile = async (doc: PDFDocument, name = 'test.pdf') => new File([(await doc.save()) as Uint8Array<ArrayBuffer>], name)
const load = async (file: Blob) => PDFDocument.load(await file.arrayBuffer())

/** Every page has its own width, so it can be recognized. */
async function makePages(...widths: number[]) {
  const doc = await PDFDocument.create()
  for (const width of widths) doc.addPage([width, 200]).drawText(`Words ${width}`, { x: 5, y: 100, size: 10 })
  return doc
}
const widths = async (file: Blob) => (await load(file)).getPages().map((page) => page.getWidth())

describe('added pages', () => {
  it('go after the last page, and can then get any place', async () => {
    const base = await asFile(await makePages(101, 102))
    const added = await addToEnd(base, 'a.pdf', await asFile(await makePages(301, 302), 'other.pdf'))
    expect(added.name).toBe('a.pdf')
    expect(await widths(added)).toEqual([101, 102, 301, 302])
    const saved = await changePages(added, 'a.pdf', [0, 3, 1].map((index) => ({ index, turn: 0 })))
    expect(await widths(saved)).toEqual([101, 302, 102])
  })

  it('can be blank, as large as another page is shown', async () => {
    const doc = await makePages(101)
    doc.getPage(0).setRotation(degrees(90))
    const base = await asFile(doc)
    for (const [turn, size] of [[0, [200, 101]], [1, [101, 200]]] as const) {
      const page = (await load(await addToEnd(base, 'a.pdf', { sameAs: { index: 0, turn } }))).getPage(1)
      expect([page.getWidth(), page.getHeight(), page.getRotation().angle]).toEqual([...size, 0])
    }
  })

  it('leave the bookmarks and links of the original working', async () => {
    const doc = await makePages(101, 102)
    const { context, catalog } = doc
    const second = doc.getPage(1).ref
    const outlines = context.nextRef()
    const item = context.register(context.obj({ Title: PDFHexString.fromText('Chapter'), Parent: outlines, Dest: [second, 'Fit'] } as never))
    context.assign(outlines, context.obj({ First: item, Last: item, Count: 1 }))
    catalog.set(PDFName.of('Outlines'), outlines)
    doc.getPage(0).node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], Dest: [second, 'Fit'] })))
    const added = await addToEnd(await asFile(doc), 'a.pdf', await asFile(await makePages(301)))
    const saved = await load(await changePages(added, 'a.pdf', [2, 0, 1].map((index) => ({ index, turn: 0 }))))
    const bookmark = saved.catalog.lookup(PDFName.of('Outlines'), PDFDict).lookup(PDFName.of('First'), PDFDict)
    const link = saved.context.lookup(saved.getPage(1).node.Annots()!.get(0), PDFDict)
    for (const dict of [bookmark, link]) {
      expect(dict.lookup(PDFName.of('Dest'), PDFArray).get(0)).toBe(saved.getPage(2).ref)
    }
  })

  it('do not get the text for screen readers of the original', async () => {
    const [doc, other] = [await makePages(101), await makePages(301)]
    for (const { node } of [doc.getPage(0), other.getPage(0)]) node.set(PDFName.of('StructParents'), PDFNumber.of(0))
    const pages = (await load(await addToEnd(await asFile(doc), 'a.pdf', await asFile(other)))).getPages()
    expect(pages.map(({ node }) => node.has(PDFName.of('StructParents')))).toEqual([true, false])
  })

  it('tell which file is damaged or has a password', async () => {
    const base = await asFile(await makePages(101))
    const bad = { problem: 'damaged', file: 'bad.pdf' }
    await expect(addToEnd(base, 'a.pdf', new File(['%PDF-1.7 nothing'], 'bad.pdf'))).rejects.toMatchObject(bad)
    await expect(addToEnd(base, 'a.pdf', new File(['?'], 'x.png'))).rejects.toMatchObject({ problem: 'image', file: 'x.png' })
    const doc = await makePages(301)
    doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: 'Standard', O: PDFString.of('x') }))
    const locked = new File([(await doc.save({ useObjectStreams: false })) as Uint8Array<ArrayBuffer>], 'locked.pdf')
    await expect(addToEnd(base, 'a.pdf', locked)).rejects.toMatchObject({ problem: 'password', file: 'locked.pdf' })
  })
})

describe('page numbers', () => {
  const page = (index: number, turn = 0): SizedPage => ({ index, turn, width: 400, height: 200 })
  const settings: Numbering = { place: 'bottom', first: 1, withTotal: false, text: '' }
  const measure = (text: string) => text.length * 5
  const number = (pages: SizedPage[], change: Partial<Numbering> = {}) => numberStamps(pages, { ...settings, ...change }, measure)

  it('follow the order of the pages', () => {
    expect(number([page(4), page(0)], { first: 9 }).map(({ page: index, text }) => [index, text])).toEqual([[4, '9'], [0, '10']])
    expect(number([page(4), page(0)], { withTotal: true }).map(({ text }) => text)).toEqual(['1 / 2', '2 / 2'])
  })

  it('go to the chosen place, with a text next to them', () => {
    const at = (change: Partial<Numbering>) => number([page(0)], change).map(({ x, y }) => [Math.round(x * 4000) / 10, Math.round(y * 200)])
    expect(at({})).toEqual([[197.5, 162]])
    expect(at({ place: 'bottomRight' })).toEqual([[367, 162]])
    expect(at({ place: 'topRight' })).toEqual([[367, 28]])
    expect(at({ place: null, text: ' Name ' })).toEqual([[28, 162]])
    expect(at({ text: 'Name' })).toHaveLength(2)
    expect(at({ place: null, text: '  ' })).toEqual([])
  })

  it('stand upright on turned pages', async () => {
    const base = await asFile(await makePages(200, 200))
    const pages = [{ ...page(0, 1), width: 200 }, { ...page(1, 0), width: 200 }]
    const saved = await load(await extractPages(base, 'a.pdf', pages, number(pages)))
    const drawn = saved.context
      .enumerateIndirectObjects()
      .flatMap(([, object]) => (object instanceof PDFRawStream ? [Buffer.from(decodePDFRawStream(object).decode()).toString('latin1')] : []))
      .join('\n')
    // The direction of the text turns against the page: <31> is the 1 on the turned page, <32> the 2.
    const direction = (code: string) => new RegExp(`(\\S+) (\\S+) \\S+ \\S+ \\S+ \\S+ Tm\\s*<${code}> Tj`).exec(drawn)!.slice(1).map((value) => Math.round(Number(value)))
    expect(direction('31')).toEqual([0, 1])
    expect(direction('32')).toEqual([1, 0])
    expect(saved.getPages().map((one) => one.getRotation().angle)).toEqual([90, 0])
  })
})
