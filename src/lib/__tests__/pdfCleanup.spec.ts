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

/** Reads the file with the other library, as a check that is independent of the code that wrote it. */
async function readBack(file: Blob) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: await file.arrayBuffer(), verbosity: 0 })
  const doc = await task.promise
  type Item = { title: string; dest: unknown; count?: number; items: Item[] }
  const describeItem = async ({ title, dest, items }: Item): Promise<unknown> => {
    const place = typeof dest === 'string' ? await doc.getDestination(dest) : (dest as [never] | null)
    const page = place && (await doc.getPageIndex(place[0]))
    return [title, page, ...(await Promise.all(items.map(describeItem)))]
  }
  const bookmarks = await Promise.all((((await doc.getOutline()) ?? []) as Item[]).map(describeItem))
  const result = {
    bookmarks,
    labels: await doc.getPageLabels(),
    places: [...(await doc.getDestinations()).keys()].sort(),
  }
  await task.destroy()
  return result
}

describe('bookmarks and names of deleted pages', () => {
  interface Bookmark {
    title: string
    page?: number
    name?: string
    action?: boolean
    closed?: boolean
    below?: Bookmark[]
  }

  const text = (value: string) => PDFHexString.fromText(value)

  function addBookmarks(doc: PDFDocument, items: Bookmark[], parent: PDFRef): PDFRef[] {
    const refs = items.map(() => doc.context.nextRef())
    for (const [index, { title, page, name, action, closed, below = [] }] of items.entries()) {
      const place = name ? PDFString.of(name) : page && [doc.getPage(page - 1).ref, 'Fit']
      const children = addBookmarks(doc, below, refs[index]!)
      doc.context.assign(refs[index]!, doc.context.obj({
        Title: text(title),
        Parent: parent,
        ...(place && (action ? { A: { S: 'GoTo', D: place } } : { Dest: place })),
        ...(index > 0 && { Prev: refs[index - 1] }),
        ...(refs[index + 1] && { Next: refs[index + 1] }),
        ...(children.length && {
          First: children[0], Last: children.at(-1), Count: closed ? -children.length : children.length,
        }),
      } as never))
    }
    return refs
  }

  /** Six pages, with labels i, ii, iii, 1, 2, 3 and a name for every page. */
  async function makeBook() {
    const doc = await makePages(6)
    const { context, catalog } = doc
    const place = (index: number) => context.obj([doc.getPage(index).ref, 'Fit'] as never)
    const name = (index: number) => PDFString.of(`place${index + 1}`)
    const branch = (indexes: number[]) =>
      context.register(context.obj({
        Names: indexes.flatMap((index) => [name(index), place(index)]),
        Limits: [name(indexes[0]!), name(indexes.at(-1)!)],
      } as never))
    catalog.set(PDFName.of('Names'), context.obj({ Dests: { Kids: [branch([0, 1, 2]), branch([3, 4, 5])] } } as never))
    catalog.set(PDFName.of('Dests'), context.obj({ old2: place(1), old4: place(3) } as never))
    catalog.set(PDFName.of('OpenAction'), context.obj({ S: 'GoTo', D: name(1) } as never))
    catalog.set(PDFName.of('PageLabels'), context.obj({ Nums: [0, { S: 'r' }, 3, { S: 'D' }] } as never))
    const outlines = context.nextRef()
    catalog.set(PDFName.of('Outlines'), outlines)
    const items = addBookmarks(doc, [
      { title: 'One', page: 1 },
      { title: 'Two', name: 'place2', closed: true, below: [{ title: 'Four', page: 4, action: true }, { title: 'Two b', page: 2 }] },
      { title: 'Heading', below: [{ title: 'Two c', name: 'place2', action: true }] },
      { title: 'Five', name: 'place5', closed: true, below: [{ title: 'Six', page: 6 }, { title: 'Two d', page: 2 }] },
    ], outlines)
    context.assign(outlines, context.obj({ First: items[0], Last: items.at(-1), Count: 5 } as never))
    const note = (entries: object) => context.register(context.obj({ Type: 'Annot', Rect: [0, 0, 9, 9], ...entries } as never))
    const { node } = doc.getPage(0)
    node.addAnnot(note({ Subtype: 'Link', Dest: name(1) }))
    node.addAnnot(note({ Subtype: 'Link', Dest: name(4) }))
    node.addAnnot(note({ Subtype: 'Widget', AA: { D: { S: 'GoTo', D: name(1) } } }))
    return saveAs(doc)
  }

  const secrets = ['Two', 'Heading', 'place2', 'old2']

  it('are gone, and the others still work', async () => {
    const file = await makeBook()
    expect(await found(file, secrets)).toEqual(secrets)
    const result = await changePages(file, 'a.pdf', keep(0, 2, 3, 4, 5))
    expect(await found(result, secrets)).toEqual([])
    expect(await readBack(result)).toEqual({
      bookmarks: [['One', 0], ['Four', 2], ['Five', 3, ['Six', 4]]],
      labels: ['i', 'iii', '1', '2', '3'],
      places: ['old4', 'place1', 'place3', 'place4', 'place5', 'place6'],
    })
  })

  it('leave closed bookmarks closed, and the lists correct', async () => {
    const doc = await load(await changePages(await makeBook(), 'a.pdf', keep(0, 3, 4, 5)))
    const at = (dict: PDFDict, key: string) => dict.lookup(PDFName.of(key), PDFDict)
    const count = (dict: PDFDict) => dict.lookup(PDFName.of('Count'))?.toString()
    const outlines = at(doc.catalog, 'Outlines')
    expect(count(outlines)).toBe('3')
    expect(count(at(outlines, 'Last'))).toBe('-1')
    expect(at(at(outlines, 'Last'), 'Prev')).toBe(at(at(outlines, 'First'), 'Next'))
    const branches = at(at(doc.catalog, 'Names'), 'Dests').lookup(PDFName.of('Kids'), PDFArray)
    const limits = branches.lookup(0, PDFDict).lookup(PDFName.of('Limits'), PDFArray)
    expect(limits.toString()).toBe('[ (place1) (place1) ]')
    expect(doc.catalog.has(PDFName.of('OpenAction'))).toBe(false)
    expect(doc.getPage(0).node.Annots()!.size()).toBe(2)
  })

  it('are all gone when nothing is left of them', async () => {
    const result = await changePages(await makeBook(), 'a.pdf', keep(2))
    expect(await readBack(result)).toEqual({ bookmarks: [], labels: ['iii'], places: ['place3'] })
  })

  it('are not in extracted pages', async () => {
    expect(await found(await extractPages(await makeBook(), 'a.pdf', keep(0, 4)), secrets)).toEqual([])
  })

  it('keep the label of a page that moves', async () => {
    const file = await makeBook()
    expect((await readBack(await changePages(file, 'a.pdf', keep(3, 4, 1, 0, 2, 5)))).labels).toEqual(
      ['1', '2', 'ii', 'i', 'iii', '3'],
    )
    const turned = await changePages(file, 'a.pdf', [{ index: 0, turn: 1 }, ...keep(1, 2, 3, 4, 5)])
    expect((await readBack(turned)).labels).toEqual(['i', 'ii', 'iii', '1', '2', '3'])
  })

  it('keep the text in front of a label', async () => {
    const doc = await makePages(4)
    const labels = { Nums: [1, { P: text('A-'), S: 'D', St: 5 }, 3, { P: text('Back') }] }
    doc.catalog.set(PDFName.of('PageLabels'), doc.context.obj(labels as never))
    const result = await changePages(await saveAs(doc), 'a.pdf', keep(3, 2, 0))
    expect((await readBack(result)).labels).toEqual(['Back', 'A-6', '1'])
  })
})
