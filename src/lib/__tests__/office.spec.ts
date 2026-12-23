// @vitest-environment node
import { JSDOM } from 'jsdom'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, it, vi } from 'vitest'
import { readDocument } from '../office'

// The real program, but its version for Node reads a buffer.
vi.mock('mammoth', async (original) => {
  const { default: mammoth } = await original<{ default: typeof import('mammoth') }>()
  const convertToHtml = ({ arrayBuffer }: { arrayBuffer: ArrayBuffer }) =>
    mammoth.convertToHtml({ buffer: Buffer.from(arrayBuffer) })
  return { default: { convertToHtml } }
})
vi.mock('dompurify', async (original) => {
  const { default: create } = await original<typeof import('dompurify')>()
  return { default: create(new JSDOM('').window) }
})

const SCHEMAS = 'http://schemas.openxmlformats.org'
const WORD = `${SCHEMAS}/wordprocessingml/2006/main`

async function makeDocument(body: string): Promise<File> {
  const files = {
    '[Content_Types].xml': `<Types xmlns="${SCHEMAS}/package/2006/content-types"/>`,
    '_rels/.rels':
      `<Relationships xmlns="${SCHEMAS}/package/2006/relationships"><Relationship Id="r1" ` +
      `Type="${SCHEMAS}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml':
      `<w:document xmlns:w="${WORD}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">` +
      `<w:body>${body}</w:body></w:document>`,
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
