// @vitest-environment node
import { JSDOM } from 'jsdom'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, it, vi } from 'vitest'
import { readDocument } from '../office'

// The real program, but its version for Node reads a buffer.
vi.mock('mammoth', async (original) => {
  const { default: mammoth } = await original<{ default: typeof import('mammoth') }>()
  const convertToHtml = ({ arrayBuffer }: { arrayBuffer: ArrayBuffer }, options: object) =>
    mammoth.convertToHtml({ buffer: Buffer.from(arrayBuffer) }, options)
  return { default: { convertToHtml } }
})
vi.mock('dompurify', async (original) => {
  const { default: create } = await original<typeof import('dompurify')>()
  return { default: create(new JSDOM('').window) }
})

const { DOMParser, XMLSerializer, Element } = new JSDOM('').window
Object.assign(globalThis, { DOMParser, XMLSerializer, Element })

const SCHEMAS = 'http://schemas.openxmlformats.org'
const WORD = `${SCHEMAS}/wordprocessingml/2006/main`

async function makeDocument(body: string, parts: Record<string, string> = {}): Promise<File> {
  const files = {
    '[Content_Types].xml': `<Types xmlns="${SCHEMAS}/package/2006/content-types"/>`,
    '_rels/.rels':
      `<Relationships xmlns="${SCHEMAS}/package/2006/relationships"><Relationship Id="r1" ` +
      `Type="${SCHEMAS}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml':
      `<w:document xmlns:w="${WORD}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">` +
      `<w:body>${body}</w:body></w:document>`,
    ...parts,
  }
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, content] of Object.entries(files)) await writer.add(name, new TextReader(content))
  return new File([await writer.close()], 'form.docx')
}

const run = (content: string) => `<w:r>${content}</w:r>`
const text = (content: string) => run(`<w:t xml:space="preserve">${content}</w:t>`)
const line = (box: string, label: string) => `<w:p>${box}${text(` ${label}`)}</w:p>`

const checkbox = (checked: 0 | 1) =>
  `<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="${checked}"/></w14:checkbox></w:sdtPr>` +
  `<w:sdtContent>${text('?')}</w:sdtContent></w:sdt>`

const oldCheckbox = (checked: 0 | 1) =>
  run(
    '<w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox>' +
      `<w:default w:val="${checked}"/></w:checkBox></w:ffData></w:fldChar>`,
  ) +
  run('<w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText>') +
  run('<w:fldChar w:fldCharType="end"/>')

describe('checkboxes in a Word document', () => {
  it.each([
    ['current', checkbox],
    ['older', oldCheckbox],
  ])('of the %s kind show whether they are ticked', async (_, box) => {
    const file = await makeDocument(line(box(1), 'YESITEM') + line(box(0), 'NOITEM'))
    expect(await readDocument(file)).toBe('<p>☒ YESITEM</p><p>☐ NOITEM</p>')
  })

  it('are not made from text that looks like one', async () => {
    const html = await readDocument(await makeDocument(`<w:p>${text('&lt;input type="checkbox" /&gt;')}</w:p>`))
    expect(html).toBe('<p>&lt;input type="checkbox" /&gt;</p>')
  })
})

it('keeps merged cells of a table in a Word document', async () => {
  const cell = (label: string, more = '') => `<w:tc><w:tcPr>${more}</w:tcPr>${plain(label)}</w:tc>`
  const row = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`
  const table =
    row(cell('wide', '<w:gridSpan w:val="2"/>'), cell('tall', '<w:vMerge w:val="restart"/>')) +
    row(cell('a'), cell('b'), cell('', '<w:vMerge/>'))
  const { document } = new JSDOM(await readDocument(await makeDocument(`<w:tbl>${table}</w:tbl>`))).window
  const cells = Array.from(document.querySelectorAll('td'), ({ textContent, colSpan, rowSpan }) => [textContent, colSpan, rowSpan])
  expect(cells).toEqual([['wide', 2, 1], ['tall', 1, 2], ['a', 1, 1], ['b', 1, 1]])
})

interface TestLevel {
  text: string
  format?: string
  start?: number
  more?: string
}

const makeLevel = ({ text, format = 'decimal', start = 1, more = '' }: TestLevel, index: number) =>
  `<w:lvl w:ilvl="${index}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/>${more}<w:lvlText w:val="${text}"/></w:lvl>`

/** A document whose lists 1, 2 and so on use these kinds. `extra` adds lists of its own. */
function makeLists(kinds: TestLevel[][], body: string, { extra = '', styles = '' } = {}) {
  const link = (id: string, kind: string) =>
    `<Relationship Id="${id}" Type="${SCHEMAS}/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`
  return makeDocument(body, {
    'word/_rels/document.xml.rels':
      `<Relationships xmlns="${SCHEMAS}/package/2006/relationships">${link('r1', 'numbering')}${link('r2', 'styles')}</Relationships>`,
    'word/styles.xml': `<w:styles xmlns:w="${WORD}">${styles}</w:styles>`,
    'word/numbering.xml':
      `<w:numbering xmlns:w="${WORD}">` +
      kinds
        .map((levels, id) => `<w:abstractNum w:abstractNumId="${id}">${levels.map(makeLevel).join('')}</w:abstractNum>`)
        .join('') +
      kinds.map((_, id) => `<w:num w:numId="${id + 1}"><w:abstractNumId w:val="${id}"/></w:num>`).join('') +
      `${extra}</w:numbering>`,
  })
}

const inList = (list: number, level: number) =>
  `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${list}"/></w:numPr>`
const item = (label: string, level = 0, list = 1, more = '') =>
  `<w:p><w:pPr>${inList(list, level)}${more}</w:pPr>${text(label)}</w:p>`
const plain = (label: string) => `<w:p>${text(label)}</w:p>`

async function lines(file: File) {
  const { document } = new JSDOM(await readDocument(file)).window
  return Array.from(document.querySelectorAll('p, li, h1, h2'), (element) =>
    Array.from(element.childNodes, (node) => (['OL', 'UL'].includes(node.nodeName) ? '' : node.textContent)).join(''),
  ).filter(Boolean)
}

describe('numbers of lists in a Word document', () => {
  it('go on after a paragraph', async () => {
    const body = item('a') + item('b') + plain('between') + item('c')
    expect(await lines(await makeLists([[{ text: '%1.' }]], body))).toEqual(['1. a', '2. b', 'between', '3. c'])
  })

  it('have the format and first number of the document', async () => {
    const kinds = [
      [{ text: '%1)', format: 'lowerLetter' }],
      [{ text: '%1.', start: 5 }],
      [{ text: '(%1)', format: 'upperRoman', start: 9 }],
      [{ text: '%1', format: 'decimalZero' }],
      [{ text: '%1', format: 'upperLetter', start: 27 }],
    ]
    const body = kinds.map((_, index) => item('x', 0, index + 1) + item('y', 0, index + 1)).join('')
    expect(await lines(await makeLists(kinds, body))).toEqual([
      'a) x', 'b) y', '5. x', '6. y', '(IX) x', '(X) y', '01 x', '02 y', 'AA x', 'BB y',
    ])
  })

  it('show the numbers of the levels above', async () => {
    const kinds = [[{ text: 'Article %1.' }, { text: '%1.%2' }]]
    const body = item('Work') + item('Hours', 1) + item('Payment') + item('Due date', 1) + item('Late', 1)
    const file = await makeLists(kinds, body)
    expect(await lines(file)).toEqual(['Article 1. Work', '1.1 Hours', 'Article 2. Payment', '2.1 Due date', '2.2 Late'])
    expect(await readDocument(file)).toContain('<li>Article 2. Payment<ol><li>2.1 Due date</li>')
  })

  it('start again only where the document says so', async () => {
    const restart = '<w:num w:numId="9"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>'
    const same = '<w:num w:numId="8"><w:abstractNumId w:val="0"/></w:num>'
    const kinds = [[{ text: '%1.' }, { text: '%2)', more: '<w:lvlRestart w:val="0"/>' }]]
    const body = item('a') + item('b', 1) + item('c', 0, 8) + item('d', 1) + item('e', 0, 9) + item('f', 0, 9)
    expect(await lines(await makeLists(kinds, body, { extra: restart + same }))).toEqual([
      '1. a', '1) b', '2. c', '2) d', '1. e', '2. f',
    ])
  })

  it('can come from the style of a heading', async () => {
    const heading = (id: string, level: number) =>
      `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="heading ${level}"/>` +
      '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>'
    const kinds = [[
      { text: '%1', more: '<w:pStyle w:val="Kop1"/>' },
      { text: '%1.%2', more: '<w:pStyle w:val="Kop2"/>' },
    ]]
    const styled = (id: string, label: string) => `<w:p><w:pPr><w:pStyle w:val="${id}"/></w:pPr>${text(label)}</w:p>`
    const file = await makeLists(kinds, styled('Kop1', 'One') + styled('Kop2', 'Part'), {
      styles: heading('Kop1', 1) + heading('Kop2', 2),
    })
    expect(await readDocument(file)).toBe('<h1>1 One</h1><h2>1.1 Part</h2>')
  })

  it('have no bullet when the first item is on a deeper level', async () => {
    const file = await makeLists([[{ text: '%1.' }, { text: '%1.%2' }]], item('x', 1))
    expect(await readDocument(file)).toBe('<ol><li><ol><li>1.1 x</li></ol></li></ol>')
  })

  it('leave out what is not shown', async () => {
    const mark = (name: string) => `<w:rPr><w:${name} w:id="1"/></w:rPr>`
    const body = item('a') + item('gone', 0, 1, mark('del')) + item('b', 0, 0) + item('c')
    expect(await lines(await makeLists([[{ text: '%1.' }]], body))).toEqual(['1. a', 'goneb', '2. c'])
  })

  it('stay away when their format is not known, and bullets stay bullets', async () => {
    const kinds = [[{ text: '%1.', format: 'ordinal' }, { text: '%1.%2' }], [{ text: '•', format: 'bullet' }]]
    const file = await makeLists(kinds, item('a') + item('b', 1) + item('c', 0, 2))
    expect(await lines(file)).toEqual(['a', 'b', 'c'])
    expect(await readDocument(file)).toContain('<ul><li>c</li></ul>')
  })
})
