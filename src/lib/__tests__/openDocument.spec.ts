// @vitest-environment node
import { JSDOM } from 'jsdom'
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, it, vi } from 'vitest'
import { OfficeTooLargeError, readDocument, readSheets } from '../office'

vi.mock('../sheet.worker?worker&inline', () => import('./fakeSheetWorker'))

vi.mock('dompurify', async (original) => {
  const { default: create } = await original<typeof import('dompurify')>()
  return { default: create(new JSDOM('').window) }
})
const { DOMParser, XMLSerializer, Element } = new JSDOM('').window
Object.assign(globalThis, { DOMParser, XMLSerializer, Element })

const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const img = (alt = '') => `<img src="data:image/png;base64,${PICTURE}" alt="${alt}">`

async function pack(name: string, files: Record<string, string>): Promise<File> {
  const writer = new ZipWriter(new BlobWriter())
  for (const [path, contents] of Object.entries(files)) {
    const isPicture = contents === PICTURE
    await writer.add(path, isPicture ? new Uint8ArrayReader(Buffer.from(PICTURE, 'base64')) : new TextReader(contents))
  }
  return new File([await writer.close()], name)
}

const NAMES = ['office', 'text', 'table', 'style', 'drawing', 'presentation']
const OPEN = 'urn:oasis:names:tc:opendocument:xmlns'
const NAMESPACES =
  NAMES.map((name) => `xmlns:${name === 'drawing' ? 'draw' : name}="${OPEN}:${name}:1.0"`).join(' ') +
  ` xmlns:svg="${OPEN}:svg-compatible:1.0" xmlns:fo="${OPEN}:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"`

const openDocument = (name: string, body: string, styles = '', parts: Record<string, string> = {}) =>
  pack(name, {
    'content.xml':
      `<office:document-content ${NAMESPACES}><office:automatic-styles>${styles}</office:automatic-styles>` +
      `<office:body>${body}</office:body></office:document-content>`,
    ...parts,
  })
const readText = async (body: string, styles = '', parts = {}) =>
  (await readDocument(await openDocument('a.odt', `<office:text>${body}</office:text>`, styles, parts))).html
const p = (contents: string) => `<text:p>${contents}</text:p>`

describe('an .odt', () => {
  it('shows headings, paragraphs and marked text in order', async () => {
    const styles =
      '<style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>' +
      '<style:style style:name="T2" style:family="text" style:parent-style-name="T1"><style:text-properties fo:font-style="italic"/></style:style>'
    const html = await readText(
      `<text:h text:outline-level="2">One</text:h>${p('a<text:span text:style-name="T2">b</text:span><text:s text:c="2"/>c<text:line-break/>é &lt;d&gt;')}${p('')}`,
      styles,
    )
    expect(html).toBe('<h2>One</h2><p>a<strong><em>b</em></strong>&nbsp;&nbsp;c<br>é &lt;d&gt;</p>')
  })

  it('numbers lists, also on a deeper level and after other text', async () => {
    const styles =
      '<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."/>' +
      '<text:list-level-style-number text:level="2" style:num-format="a" style:num-suffix=")"/></text:list-style>'
    const item = (contents: string) => `<text:list-item>${contents}</text:list-item>`
    const html = await readText(
      `<text:list text:style-name="L">${item(p('A') + `<text:list>${item(p('B'))}${item(p('C'))}</text:list>`)}${item(p('D'))}</text:list>` +
        `${p('E')}<text:list text:style-name="L" text:continue-numbering="true">${item(p('F'))}</text:list>` +
        `<text:list>${item(p('G'))}</text:list>`,
      styles,
    )
    expect(html).toBe(
      '<ol><li>1. A<ol><li>a) B</li><li>b) C</li></ol></li><li>2. D</li></ol><p>E</p><ol><li>3. F</li></ol><ul><li>G</li></ul>',
    )
  })

  it('shows tables, notes, text boxes and pictures', async () => {
    const cell = (contents: string, attributes = '') => `<table:table-cell ${attributes}>${p(contents)}</table:table-cell>`
    const html = await readText(
      '<table:table><table:table-header-rows><table:table-row>' + cell('H', 'table:number-columns-spanned="2"') +
        '<table:covered-table-cell/></table:table-row></table:table-header-rows>' +
        `<table:table-row>${cell('x', 'table:number-columns-repeated="2"')}</table:table-row></table:table>` +
        p('T<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>N</text:p></text:note-body></text:note>') +
        p('Z<draw:frame><draw:text-box><text:p>Box</text:p></draw:text-box></draw:frame>') +
        p('<draw:frame><draw:image xlink:href="Pictures/a.svm"/><draw:image xlink:href="Pictures/a.png"/><svg:desc>A dot</svg:desc></draw:frame>'),
      '',
      { 'Pictures/a.png': PICTURE, 'Pictures/a.svm': 'VCLMTF' },
    )
    expect(html).toBe(
      '<table><tbody><tr><th colspan="2"><p>H</p></th></tr><tr><td><p>x</p></td><td><p>x</p></td></tr></tbody></table>' +
        `<p>T<sup>1</sup></p><p>Z</p><p>Box</p><p>${img('A dot')}</p><p><sup>1</sup> N</p>`,
    )
  })

  it('leaves out deleted text, comments and hidden text', async () => {
    const html = await readText(
      `<text:tracked-changes>${p('deleted')}</text:tracked-changes>${p('a<office:annotation><text:p>comment</text:p></office:annotation>b')}` +
        `<text:section text:display="none">${p('hidden')}</text:section>`,
    )
    expect(html).toBe('<p>ab</p>')
  })

  it('has no scripts, links or pictures from elsewhere', async () => {
    const file = await openDocument(
      'a.odt',
      `<office:text>${p('<text:a xlink:href="javascript:alert(1)">link</text:a>&lt;script&gt;alert(1)&lt;/script&gt;')}` +
        `${p('<draw:frame><draw:image xlink:href="https://example.com/a.png"/><svg:desc>"&gt;&lt;script&gt;</svg:desc></draw:frame>')}</office:text>`,
    )
    expect(await readDocument(file)).toEqual({
      html: '<p>link&lt;script&gt;alert(1)&lt;/script&gt;</p>', isIncomplete: true, hasSlides: false,
    })
  })

  it('refuses a small file that shows too much', async () => {
    const cell = `<table:table-cell table:number-columns-repeated="50">${p('x'.repeat(1000))}</table:table-cell>`
    const row = `<table:table-row table:number-rows-repeated="500">${cell}</table:table-row>`
    await expect(readText(`<table:table>${row}</table:table>`)).rejects.toBeInstanceOf(OfficeTooLargeError)
  })
})

it('shows the slides of an .odp, with their titles first', async () => {
  const frame = (kind: string, contents: string) =>
    `<draw:frame presentation:class="${kind}"><draw:text-box>${contents}</draw:text-box></draw:frame>`
  const hidden = '<style:style style:name="dp2" style:family="drawing-page"><style:drawing-page-properties presentation:visibility="hidden"/></style:style>'
  const file = await openDocument(
    'a.odp',
    `<office:presentation><draw:page>${frame('footer', p('Footer'))}<draw:custom-shape>${p('Shape')}</draw:custom-shape>` +
      `${frame('title', p('First'))}<presentation:notes>${frame('notes', p('Secret'))}</presentation:notes></draw:page>` +
      `<draw:page draw:style-name="dp2"><draw:g><draw:frame><draw:image xlink:href="Pictures/a.png"/></draw:frame></draw:g></draw:page></office:presentation>`,
    hidden,
    { 'Pictures/a.png': PICTURE },
  )
  expect(await readDocument(file)).toEqual({
    html: `<h2>Slide 1: First</h2><p>Shape</p><h2>Slide 2 (hidden)</h2><p>${img()}</p>`,
    isIncomplete: false,
    hasSlides: true,
  })
})

describe('an .ods', () => {
  const sheets = async (body: string, styles = '') =>
    readSheets(await openDocument('a.ods', `<office:spreadsheet>${body}</office:spreadsheet>`, styles), 'en')
  const cell = (contents: string, attributes = '') => `<table:table-cell ${attributes}>${contents && p(contents)}</table:table-cell>`
  const row = (contents: string, attributes = '') => `<table:table-row ${attributes}>${contents}</table:table-row>`

  it('shows cells as in the file, and skips the empty rest of a sheet', async () => {
    const [sheet] = await sheets(
      `<table:table table:name="Budget">${row(cell('a') + cell('', 'table:number-columns-repeated="2"') + cell('12,50 €') + cell('', 'table:number-columns-repeated="16380"'))}` +
        `${row(cell('', 'table:number-columns-repeated="16384"'), 'table:number-rows-repeated="2"')}` +
        `<table:table-row-group>${row(cell('b', 'table:number-columns-repeated="2"') + cell('', 'office:value="3"'), 'table:number-rows-repeated="2"')}</table:table-row-group>` +
        `${row(cell('', 'table:number-columns-repeated="16384"'), 'table:number-rows-repeated="1048571"')}</table:table>`,
    )
    expect(sheet).toEqual({
      name: 'Budget', cut: false, isChart: false, isHidden: false,
      rows: [['a', '', '', '12,50 €'], ['', '', '', ''], ['', '', '', ''], ['b', 'b', '3', ''], ['b', 'b', '3', '']],
    })
  })

  it('says when only a part is shown, also for one cell in the far corner', async () => {
    const styles = '<style:style style:name="ta2" style:family="table"><style:table-properties table:display="false"/></style:style>'
    const [far, full] = await sheets(
      `<table:table table:name="Far">${row(cell('a'))}${row('', 'table:number-rows-repeated="1048574"')}${row(cell('', 'table:number-columns-repeated="16383"') + cell('z'))}</table:table>` +
        `<table:table table:name="Full" table:style-name="ta2">${row(cell('x', 'table:number-columns-repeated="16384"'), 'table:number-rows-repeated="1048576"')}</table:table>`,
      styles,
    )
    expect([far!.cut, far!.rows[0]![0], far!.rows.length]).toEqual([true, 'a', 500])
    expect([full!.cut, full!.isHidden, full!.rows.length, full!.rows[0]!.length]).toEqual([true, true, 500, 50])
  })

  it('refuses one long text in very many cells', async () => {
    const long = cell('x'.repeat(100_000), 'table:number-columns-repeated="50"')
    await expect(sheets(`<table:table>${row(long, 'table:number-rows-repeated="500"')}</table:table>`)).rejects.toBeInstanceOf(OfficeTooLargeError)
  })
})

describe('a .pptx', () => {
  const SCHEMAS = 'http://schemas.openxmlformats.org'
  const RELATIONS = `${SCHEMAS}/officeDocument/2006/relationships`
  const relations = (links: [id: string, kind: string, target: string][]) =>
    `<Relationships xmlns="${SCHEMAS}/package/2006/relationships">` +
    links.map(([id, kind, target]) => `<Relationship Id="${id}" Type="${RELATIONS}/${kind}" Target="${target}"/>`).join('') +
    '</Relationships>'
  const main = `xmlns:p="${SCHEMAS}/presentationml/2006/main" xmlns:a="${SCHEMAS}/drawingml/2006/main" xmlns:r="${RELATIONS}" xmlns:mc="${SCHEMAS}/markup-compatibility/2006"`
  const presentation = (...slides: string[]) =>
    pack('a.pptx', {
      '_rels/.rels': relations([['r1', 'officeDocument', 'ppt/presentation.xml']]),
      // The order on screen is not the order of the names.
      'ppt/presentation.xml': `<p:presentation ${main}><p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="s${index}"/>`).join('')}</p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': relations(slides.map((_, index) => [`s${index}`, 'slide', `slides/slide${9 - index}.xml`])),
      ...Object.fromEntries(slides.map((slide, index) => [`ppt/slides/slide${9 - index}.xml`, `<p:sld ${main} ${index ? 'show="0"' : ''}><p:cSld><p:spTree>${slide}</p:spTree></p:cSld></p:sld>`])),
      ...Object.fromEntries(slides.map((_, index) => [`ppt/slides/_rels/slide${9 - index}.xml.rels`, relations([['i1', 'image', '../media/a.png'], ['i2', 'image', 'https://example.com/a.png']])])),
      'ppt/media/a.png': PICTURE,
    })
  const line = (text: string, properties = '') => `<a:p>${properties}<a:r><a:t>${text}</a:t></a:r></a:p>`
  const shape = (contents: string, place = '') =>
    `<p:sp><p:nvSpPr><p:cNvPr id="1" name="x"/><p:nvPr>${place}</p:nvPr></p:nvSpPr><p:txBody>${contents}</p:txBody></p:sp>`
  const picture = (id: string) =>
    `<p:pic><p:nvPicPr><p:cNvPr id="2" name="x" descr="A dot"/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/></p:blipFill></p:pic>`

  it('shows slides in their own order, with title, lists, tables and pictures', async () => {
    const file = await presentation(
      shape(line('Free text')) +
        shape(line('Plan', ''), '<p:ph type="title"/>') +
        shape(line('One') + line('Two', '<a:pPr lvl="1"/>') + line('Three'), '<p:ph idx="1"/>') +
        shape(line('7'), '<p:ph type="sldNum"/>') + picture('i1'),
      shape(line('A', '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>') + line('B', '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>')) +
        '<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr><a:tc gridSpan="2"><a:txBody>' + line('Wide') +
        '</a:txBody></a:tc><a:tc hMerge="1"><a:txBody/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>',
    )
    expect(await readDocument(file)).toEqual({
      html:
        '<h2>Slide 1: Plan</h2><p>Free text</p><ul><li>One</li><ul><li>Two</li></ul><li>Three</li></ul>' +
        `<p>${img('A dot')}</p><h2>Slide 2 (hidden)</h2><ol><li>1. A</li><li>2. B</li></ol>` +
        '<table><tbody><tr><td colspan="2"><p>Wide</p></td></tr></tbody></table>',
      isIncomplete: false,
      hasSlides: true,
    })
  })

  it('says that something is missing for a chart, and never loads a picture from a site', async () => {
    const file = await presentation(`${picture('i2')}<p:graphicFrame><a:graphic><a:graphicData uri="chart"/></a:graphic></p:graphicFrame>`)
    expect(await readDocument(file)).toEqual({ html: '<h2>Slide 1</h2>', isIncomplete: true, hasSlides: true })
  })
})

it.each(['a.odt', 'a.ods', 'a.pptx'])('fails on a broken %s', async (name) => {
  const file = await pack(name, { 'content.xml': '<broken' })
  await expect(name === 'a.ods' ? readSheets(file, 'en') : readDocument(file)).rejects.toThrow()
})
