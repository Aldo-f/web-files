// @vitest-environment node
import { inflateSync } from 'node:zlib'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { changePages, extractPages, type PageChoice } from '../pdf'

const keep = (...pages: number[]): PageChoice[] => pages.map((index) => ({ index, turn: 0 }))
const load = async (file: Blob) => PDFDocument.load(await file.arrayBuffer())
const saveAs = async (doc: PDFDocument) =>
  new File([(await doc.save({ updateFieldAppearances: false })) as Uint8Array<ArrayBuffer>], 'test.pdf')

async function makePages(count: number) {
  const doc = await PDFDocument.create()
  for (let page = 1; page <= count; page++) doc.addPage([200, 200]).drawText(`Page ${page}`)
  return doc
}

/** Everything in the file, with all compressed streams unpacked. */
async function unpacked(file: Blob): Promise<string> {
  const text = Buffer.from(await file.arrayBuffer()).toString('latin1')
  // Everything in these files is compressed, so a stream that can't be unpacked fails the test.
  const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)].map(([, contents]) =>
    inflateSync(Buffer.from(contents!, 'latin1')).toString('latin1'),
  )
  return [text, ...streams].join('\n')
}

/** The words that can be found, in any of the ways a PDF writes text. */
async function found(file: Blob, words: string[]): Promise<string[]> {
  const contents = await unpacked(file)
  const ways = (word: string) => {
    const wide = Buffer.from(word, 'utf16le').swap16()
    const plain = Buffer.from(word, 'latin1')
    return [word, wide.toString('latin1'), ...[wide, plain].map((bytes) => bytes.toString('hex').toUpperCase())]
  }
  return words.filter((word) => ways(word).some((way) => contents.includes(way)))
}

describe('form fields of deleted pages', () => {
  const secrets = ['secret2', 'VALUE2', 'secret3', 'VALUE3']

  /** One field per page in a group, and one that is shown on the first and second page. */
  async function makeForm(change: (doc: PDFDocument) => void = () => {}) {
    const doc = await makePages(3)
    const form = doc.getForm()
    for (const [index, page] of doc.getPages().entries()) {
      const field = form.createTextField(`grp.secret${index + 1}`)
      field.setText(`VALUE${index + 1}`)
      field.addToPage(page)
    }
    const shared = form.createTextField('shared')
    shared.setText('SHARED')
    for (const page of doc.getPages().slice(0, 2)) shared.addToPage(page)
    change(doc)
    return saveAs(doc)
  }

  it.each([['deleting', changePages], ['extracting', extractPages]])('are gone after %s', async (_, change) => {
    const file = await makeForm()
    expect(await found(file, secrets)).toEqual(secrets)
    const result = await change(file, 'a.pdf', keep(0))
    expect(await found(result, [...secrets, 'VALUE1', 'SHARED'])).toEqual(['VALUE1', 'SHARED'])
  })

  it('leave the fields of other pages working', async () => {
    const form = (await load(await changePages(await makeForm(), 'a.pdf', keep(2, 0)))).getForm()
    expect(form.getFields().map((field) => field.getName()).sort()).toEqual(['grp.secret1', 'grp.secret3', 'shared'])
    expect(form.getTextField('shared').getText()).toBe('SHARED')
    expect(form.getTextField('shared').acroField.getWidgets()).toHaveLength(1)
    form.getTextField('shared').setText('changed')
    expect(form.getTextField('grp.secret3').getText()).toBe('VALUE3')
  })

  it('are gone when the form does not list them', async () => {
    const file = await makeForm((doc) => doc.catalog.AcroForm()!.set(PDFName.of('Fields'), doc.context.obj([])))
    expect(await found(await changePages(file, 'a.pdf', keep(0)), secrets)).toEqual([])
  })

  it('are gone from the second copy in XFA', async () => {
    // Added afterwards, because the library removes XFA when it makes fields.
    const doc = await load(await makeForm())
    const data = doc.context.register(doc.context.flateStream('<value>VALUE2</value>'))
    doc.catalog.AcroForm()!.set(PDFName.of('XFA'), doc.context.obj([PDFString.of('datasets'), data]))
    const file = await saveAs(doc)
    expect(await found(await changePages(file, 'a.pdf', keep(0)), secrets)).toEqual([])
    const turned = await changePages(file, 'a.pdf', [{ index: 0, turn: 1 }, ...keep(1, 2)])
    expect((await load(turned)).catalog.AcroForm()!.has(PDFName.of('XFA'))).toBe(true)
  })
})

describe('text for screen readers of deleted pages', () => {
  /** A section with a paragraph per page, a picture without parts, and a paragraph that runs over two pages. */
  async function makeTagged() {
    const doc = await makePages(3)
    const { context } = doc
    const refs = doc.getPages().map(({ ref }) => ref)
    const text = (value: string) => PDFHexString.fromText(value)
    const element = (entries: object) => context.register(context.obj({ Type: 'StructElem', S: 'P', ...entries } as never))
    const section = context.nextRef()
    const paragraphs = refs.map((page, index) =>
      element({ P: section, Pg: page, K: 0, ActualText: text(`ACTUAL${index + 1}`) }),
    )
    const picture = element({ P: section, Pg: refs[1], Alt: text('PICTURE2') })
    const running = element({
      P: section, Pg: refs[1], ActualText: text('RUNNING'), T: text('TITLE2'),
      K: [1, { Type: 'MCR', Pg: refs[0], MCID: 1 }],
    })
    context.assign(section, context.obj({ S: 'Sect', K: [...paragraphs, picture, running], ID: text('section') }))
    const root = context.obj({
      Type: 'StructTreeRoot',
      K: section,
      ParentTree: { Nums: refs.flatMap((_, index) => [index, [paragraphs[index]!, running]]) },
      IDTree: { Names: [text('ACTUAL2'), paragraphs[1]!] },
    })
    doc.catalog.set(PDFName.of('StructTreeRoot'), context.register(root))
    return saveAs(doc)
  }
  const words = ['ACTUAL1', 'ACTUAL2', 'ACTUAL3', 'PICTURE2', 'RUNNING', 'TITLE2']

  it.each([['deleting', changePages], ['extracting', extractPages]])('is gone after %s', async (_, change) => {
    const file = await makeTagged()
    expect(await found(file, words)).toEqual(words)
    const left = await found(await change(file, 'a.pdf', keep(0)), words)
    expect(left.filter((word) => word !== 'ACTUAL1')).toEqual([])
  })

  it('stays for the other pages', async () => {
    const doc = await load(await changePages(await makeTagged(), 'a.pdf', keep(0, 2)))
    const section = doc.catalog.lookup(PDFName.of('StructTreeRoot'), PDFDict).lookup(PDFName.of('K'))
    const top = section instanceof PDFArray ? section.lookup(0, PDFDict) : (section as PDFDict)
    const parts = top.lookup(PDFName.of('K'), PDFArray)
    const [first, last, running] = parts.asArray().map((part) => doc.context.lookup(part, PDFDict))
    expect(parts.size()).toBe(3)
    const texts = [first, last].map((part) => part!.lookup(PDFName.of('ActualText'), PDFHexString).decodeText())
    expect(texts).toEqual(['ACTUAL1', 'ACTUAL3'])
    expect(last!.get(PDFName.of('Pg'))).toBeInstanceOf(PDFRef)
    expect(running!.lookup(PDFName.of('K'), PDFArray).size()).toBe(1)
  })
})
