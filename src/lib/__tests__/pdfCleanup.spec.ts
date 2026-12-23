// @vitest-environment node
import { inflateSync } from 'node:zlib'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { changePages, checkPdf, combine, extractPages, type PageChoice } from '../pdf'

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
    expect(left).toEqual(['ACTUAL1'])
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

describe('a new PDF', () => {
  const text = (value: string) => PDFHexString.fromText(value)
  const source = (file: File, name = file.name) => ({ name, read: async () => file })
  const secrets = ['AUTHOR', 'XMPDATA', 'INVOICE', 'SCRIPT', 'BOOKMARK', 'WORKDATA', 'SIGNER', 'HIDDENFIELD']

  async function makePrivate(language = 'nl-BE') {
    const doc = await makePages(2)
    const { context, catalog } = doc
    const set = (dict: PDFDict, key: string, value: unknown) => dict.set(PDFName.of(key), context.obj(value as never))
    const stream = (contents: string, entries = {}) => context.register(context.flateStream(contents, entries))
    const script = { S: 'JavaScript', JS: text('SCRIPT') }
    doc.setTitle('Yearly report')
    doc.setAuthor('AUTHOR')
    set(catalog, 'Lang', PDFString.of(language))
    set(catalog, 'Metadata', stream('XMPDATA'))
    set(catalog, 'OpenAction', script)
    set(catalog, 'StructTreeRoot', { Type: 'StructTreeRoot', K: [{ S: 'Figure', Pg: doc.getPage(0).ref, Alt: text('PICTURE') }] })
    set(catalog, 'MarkInfo', { Marked: true })
    const attached = context.register(context.obj({ Type: 'Filespec', UF: text('INVOICE'), EF: { F: stream('INVOICE') } }))
    set(catalog, 'Names', { EmbeddedFiles: { Names: [text('INVOICE'), attached] }, JavaScript: { Names: [text('SCRIPT'), script] } })
    set(catalog, 'AF', [attached])
    const outlines = context.nextRef()
    const item = context.register(context.obj({ Title: text('BOOKMARK'), Parent: outlines, Dest: [doc.getPage(0).ref, 'Fit'] } as never))
    context.assign(outlines, context.obj({ First: item, Last: item, Count: 1 }))
    set(catalog, 'Outlines', outlines)
    const { node } = doc.getPage(0)
    set(node, 'PieceInfo', { Program: { Private: text('WORKDATA') } })
    set(node, 'AA', { O: script })
    // Has the name of something private, but is a font.
    node.setFontDictionary(PDFName.of('AA'), context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier' })))
    const signature = context.register(context.obj({
      Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: text('sign'), Rect: [0, 0, 9, 9], A: script,
      V: { Type: 'Sig', Name: text('SIGNER') },
    } as never))
    node.addAnnot(signature)
    const hidden = context.register(context.obj({ FT: 'Tx', T: text('HIDDENFIELD') }))
    set(catalog, 'AcroForm', { Fields: [signature, hidden], SigFlags: 3 })
    return saveAs(doc)
  }

  it('made from pages has nothing private of the original', async () => {
    const file = await makePrivate()
    expect(await found(file, secrets)).toEqual(secrets)
    for (const pages of [keep(0), keep(0, 1)]) {
      const result = await extractPages(file, 'part.pdf', pages)
      expect(await found(result, secrets)).toEqual([])
      const doc = await load(result)
      expect(doc.getTitle()).toBe('Yearly report')
      expect(doc.catalog.lookup(PDFName.of('Lang'), PDFString).asString()).toBe('nl-BE')
      expect(await found(result, ['PICTURE', 'Marked'])).toEqual(['PICTURE', 'Marked'])
      expect(doc.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict).has(PDFName.of('AA'))).toBe(true)
      expect(doc.catalog.AcroForm()!.lookup(PDFName.of('Fields'), PDFArray).size()).toBe(1)
    }
  })

  const details = ['AUTHOR', 'Yearly report', 'CREATOR', 'KobeFolder', 'INVOICE', 'PINNED', 'SCRIPT', 'WORKDATA']

  async function makeDetailed() {
    const doc = await load(await makePrivate())
    const { context, catalog } = doc
    const xml = '<dc:creator><rdf:Seq><rdf:li>CREATOR</rdf:li></rdf:Seq></dc:creator><path>C:\\Users\\KobeFolder</path>'
    catalog.set(PDFName.of('Metadata'), context.register(context.flateStream(xml)))
    const file = context.obj({ Type: 'Filespec', UF: text('PINNED'), EF: { F: context.register(context.flateStream('PINNED')) } })
    const pin = context.register(context.obj({ Type: 'Annot', Subtype: 'FileAttachment', Rect: [0, 0, 9, 9], FS: file }))
    doc.getPage(1).node.addAnnot(pin)
    // The window of a note leads back to the note.
    doc.getPage(1).node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [0, 0, 9, 9], Parent: pin })))
    return saveAs(doc)
  }

  it('shows the hidden details, and removes them when asked', async () => {
    const file = await makeDetailed()
    expect((await checkPdf(file)).details).toEqual({ kinds: ['author', 'title', 'path', 'program', 'scripts'], attachments: 2 })
    expect(await found(file, details)).toEqual(details)
    expect(await found(await changePages(file, 'a.pdf', keep(0, 1)), details)).toEqual(details)

    const result = await changePages(file, 'a.pdf', keep(0, 1), [], true)
    expect(await found(result, details)).toEqual([])
    expect((await checkPdf(result)).details).toEqual({ kinds: [], attachments: 0 })
    expect(await found(result, ['BOOKMARK', 'PICTURE', 'HIDDENFIELD'])).toEqual(['BOOKMARK', 'PICTURE', 'HIDDENFIELD'])
    expect((await load(result)).getPageCount()).toBe(2)
  })

  it('has no details to show when there are none', async () => {
    const doc = await makePages(1)
    doc.context.trailerInfo.Info = undefined
    expect((await checkPdf(await saveAs(doc))).details).toEqual({ kinds: [], attachments: 0 })
  })

  it('does not call an empty description an author', async () => {
    const doc = await makePages(1)
    doc.context.trailerInfo.Info = undefined
    const xml = '<dc:creator>\n<rdf:Seq><rdf:li></rdf:li></rdf:Seq></dc:creator><dc:title>REPORT</dc:title>'
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.flateStream(xml)))
    expect((await checkPdf(await saveAs(doc))).details.kinds).toEqual(['title', 'program'])
  })

  it('never has contents that were replaced', async () => {
    const doc = await makePages(1)
    doc.context.register(doc.context.flateStream('REPLACED'))
    const file = await saveAs(doc)
    expect(await found(file, ['REPLACED'])).toEqual(['REPLACED'])
    expect(await found(await changePages(file, 'a.pdf', [{ index: 0, turn: 1 }]), ['REPLACED'])).toEqual([])
  })

  it('made from one PDF keeps its structure and language', async () => {
    const result = await combine([source(await makePrivate())], 'New.pdf')
    const doc = await load(result)
    expect(doc.getTitle()).toBe('New')
    expect(doc.catalog.lookup(PDFName.of('Lang'), PDFString).asString()).toBe('nl-BE')
    const [figure] = doc.catalog.lookup(PDFName.of('StructTreeRoot'), PDFDict).lookup(PDFName.of('K'), PDFArray).asArray()
    expect((figure as PDFDict).get(PDFName.of('Pg'))).toBe(doc.getPage(0).ref)
  })

  it('made from several PDFs only has a language that they share', async () => {
    const [dutch, french] = [await makePrivate(), await makePrivate('fr-BE')]
    const languageOf = async (...files: File[]) => {
      const { catalog } = await load(await combine(files.map((file) => source(file)), 'New.pdf'))
      expect(catalog.has(PDFName.of('StructTreeRoot'))).toBe(false)
      return catalog.has(PDFName.of('Lang'))
    }
    expect(await languageOf(dutch, dutch)).toBe(true)
    expect(await languageOf(dutch, french)).toBe(false)
  })

  it('gets the title of the file when the original has none', async () => {
    const doc = await makePages(1)
    doc.context.trailerInfo.Info = undefined
    expect((await load(await extractPages(await saveAs(doc), 'part.pdf', keep(0)))).getTitle()).toBe('part')
  })
})

describe('attached files', () => {
  const source = (file: File) => ({ name: file.name, read: async () => file })

  async function makeInvoice(contents: string, ...names: string[]) {
    const doc = await makePages(1)
    for (const name of names) await doc.attach(Buffer.from(contents), name, { mimeType: 'text/xml' })
    return saveAs(doc)
  }

  async function attachedTo(file: File) {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: await file.arrayBuffer(), verbosity: 0 })
    const attachments = await (await task.promise).getAttachments()
    const entries = [...(attachments instanceof Map ? attachments : Object.entries(attachments ?? {}))]
    await task.destroy()
    return entries.map(([key]) => key as string)
  }

  it('are in the combined PDF, also with the same name', async () => {
    const files = [await makeInvoice('<one/>', 'factur-x.xml'), await makeInvoice('<two/>', 'factur-x.xml', 'b.xml')]
    const told: string[][] = []
    const result = await combine(files.map(source), 'all.pdf', { onAttachments: (names) => told.push(names) })
    expect(told).toEqual([['factur-x.xml', 'factur-x (2).xml', 'b.xml']])
    expect((await attachedTo(result)).toSorted()).toEqual(told[0]!.toSorted())
    expect(await found(result, ['<one/>', '<two/>'])).toEqual(['<one/>', '<two/>'])
    const doc = await load(result)
    expect(doc.catalog.lookup(PDFName.of('AF'), PDFArray).size()).toBe(3)
  })

  it('are not mentioned when there are none, and stay out of extracted pages', async () => {
    const told: string[][] = []
    const result = await combine([source(await makeInvoice(''))], 'all.pdf', { onAttachments: (names) => told.push(names) })
    expect(told).toEqual([])
    expect((await load(result)).catalog.has(PDFName.of('Names'))).toBe(false)
    expect(await attachedTo(await extractPages(await makeInvoice('<one/>', 'a.xml'), 'a.pdf', keep(0)))).toEqual([])
  })
})

describe('layers', () => {
  /** A page with two layers each, of which the one called hidden is off. */
  async function makeLayers(names: string[], settings: (hidden: PDFRef[], shown: PDFRef[]) => object) {
    const doc = await makePages(names.length)
    const { context } = doc
    const layer = (name: string) => context.register(context.obj({ Type: 'OCG', Name: PDFString.of(name) }))
    const hidden = names.map((name) => layer(`${name} hidden`))
    const shown = names.map((name) => layer(`${name} shown`))
    for (const [index, { node }] of doc.getPages().entries()) {
      node.Resources()!.set(PDFName.of('Properties'), context.obj({ H: hidden[index]!, S: shown[index]! }))
    }
    const order = [PDFString.of('Label'), ...hidden, shown]
    const layers = { OCGs: [...hidden, ...shown], D: { Order: [order], ...settings(hidden, shown) } }
    doc.catalog.set(PDFName.of('OCProperties'), context.obj(layers as never))
    return saveAs(doc)
  }

  /** Which layers are shown, according to the other library. */
  async function readLayers(file: File) {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: await file.arrayBuffer(), verbosity: 0 })
    const config = await (await task.promise).getOptionalContentConfig()
    const layers = [...config].map(([, layer]) => layer as { name: string; visible: boolean })
    await task.destroy()
    return Object.fromEntries(layers.map(({ name, visible }) => [name, visible]))
  }

  const off = (hidden: PDFRef[]) => ({ OFF: hidden, AS: [{ Event: 'Print', Category: ['Print'], OCGs: hidden }] })
  const allOffExcept = (_: PDFRef[], shown: PDFRef[]) => ({ BaseState: 'OFF', ON: shown })
  const source = (file: File) => ({ name: file.name, read: async () => file })

  it('that are hidden stay hidden after combining', async () => {
    const files = [await makeLayers(['a'], off), await makeLayers(['b'], allOffExcept)]
    const result = await combine(files.map(source), 'all.pdf')
    const expected = { 'a hidden': false, 'a shown': true, 'b hidden': false, 'b shown': true }
    expect(await readLayers(result)).toEqual(expected)
    const doc = await load(result)
    const properties = doc.getPage(1).node.Resources()!.lookup(PDFName.of('Properties'), PDFDict)
    const hidden = doc.catalog.lookup(PDFName.of('OCProperties'), PDFDict).lookup(PDFName.of('D'), PDFDict)
    expect(hidden.lookup(PDFName.of('OFF'), PDFArray).asArray()).toContain(properties.get(PDFName.of('H')))
  })

  it.each([['off', off], ['off as a rule', allOffExcept]])('that are %s stay hidden in extracted pages', async (_, settings) => {
    const result = await extractPages(await makeLayers(['a', 'b'], settings), 'a.pdf', keep(0))
    expect(await readLayers(result)).toEqual({ 'a hidden': false, 'a shown': true })
    expect(await found(result, ['b hidden', 'b shown'])).toEqual([])
  })
})

describe('links by name', () => {
  type Names = 'tree' | 'list'

  /** The first page has links to the second and third page, by name in two ways and by number. */
  async function makeLinks(names: Names) {
    const doc = await makePages(3)
    const { context, catalog } = doc
    const [, second, third] = doc.getPages().map(({ ref }) => ref)
    const places = { one: [second!, 'Fit'], two: { D: [third!, 'Fit'] } }
    if (names === 'list') catalog.set(PDFName.of('Dests'), context.obj(places))
    else {
      const leaf = context.register(
        context.obj({ Limits: [PDFString.of('one'), PDFString.of('two')], Names: [PDFString.of('one'), places.one, PDFString.of('two'), places.two] } as never),
      )
      catalog.set(PDFName.of('Names'), context.obj({ Dests: { Kids: [leaf] } }))
    }
    const name = (value: string) => (names === 'list' ? PDFName.of(value) : PDFHexString.of(Buffer.from(value).toString('hex')))
    const link = (entries: object) =>
      context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], ...entries } as never))
    const { node } = doc.getPage(0)
    node.addAnnot(link({ Dest: name('one') }))
    node.addAnnot(link({ A: { S: 'GoTo', D: name('two') } }))
    node.addAnnot(link({ Dest: [1, 'Fit'] }))
    node.addAnnot(link({ A: { S: 'URI', URI: PDFString.of('https://example.com') } }))
    return saveAs(doc)
  }

  /** The page that each link of a page leads to, according to the other library. */
  async function targets(file: File, page: number) {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: await file.arrayBuffer(), verbosity: 0 })
    const doc = await task.promise
    const links = await (await doc.getPage(page + 1)).getAnnotations()
    const found = await Promise.all(
      links.map(async ({ dest, url }) => {
        if (url) return url as string
        const place = typeof dest === 'string' ? await doc.getDestination(dest) : dest
        return place ? doc.getPageIndex(place[0]) : null
      }),
    )
    await task.destroy()
    return found
  }

  const source = (file: File) => ({ name: file.name, read: async () => file })
  const site = 'https://example.com/'

  it.each<Names>(['tree', 'list'])('from a %s lead to the page in their own part after combining', async (names) => {
    const result = await combine([await makeLinks(names), await makeLinks(names)].map(source), 'all.pdf')
    expect(await targets(result, 0)).toEqual([1, 2, 1, site])
    expect(await targets(result, 3)).toEqual([4, 5, 4, site])
  })

  it.each<Names>(['tree', 'list'])('from a %s stay or go with their page in extracted pages', async (names) => {
    expect(await targets(await extractPages(await makeLinks(names), 'a.pdf', keep(0, 2)), 0)).toEqual([1, site])
  })
})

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
