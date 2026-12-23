// @vitest-environment node
import { JSDOM } from 'jsdom'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { expect, it } from 'vitest'
import { OfficeTooLargeError, readSheets } from '../office'
import { trimSheet } from '../sheetCells'

const { DOMParser, XMLSerializer, Element } = new JSDOM('').window
Object.assign(globalThis, { DOMParser, XMLSerializer, Element })

const SCHEMAS = 'http://schemas.openxmlformats.org'
const MAIN = `${SCHEMAS}/spreadsheetml/2006/main`
const KINDS = `${SCHEMAS}/officeDocument/2006/relationships`

interface TestSheet {
  name: string
  rows?: string
  isChart?: boolean
}

const relationships = (links: string[]) =>
  `<Relationships xmlns="${SCHEMAS}/package/2006/relationships">${links.join('')}</Relationships>`

async function makeWorkbook(...sheets: TestSheet[]): Promise<File> {
  const files: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="${SCHEMAS}/package/2006/content-types"/>`,
    '_rels/.rels': relationships([`<Relationship Id="r1" Type="${KINDS}/officeDocument" Target="xl/workbook.xml"/>`]),
    'xl/workbook.xml':
      `<workbook xmlns="${MAIN}" xmlns:r="${KINDS}"><sheets>` +
      sheets.map(({ name }, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="s${index}"/>`).join('') +
      '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': relationships(
      sheets.map(({ isChart }, index) => {
        const kind = isChart ? 'chartsheet' : 'worksheet'
        return `<Relationship Id="s${index}" Type="${KINDS}/${kind}" Target="${kind}s/sheet${index}.xml"/>`
      }),
    ),
  }
  for (const [index, { rows = '', isChart }] of sheets.entries()) {
    if (isChart) files[`xl/chartsheets/sheet${index}.xml`] = `<chartsheet xmlns="${MAIN}"/>`
    else files[`xl/worksheets/sheet${index}.xml`] = `<worksheet xmlns="${MAIN}"><sheetData>${rows}</sheetData></worksheet>`
  }
  const writer = new ZipWriter(new BlobWriter())
  for (const [path, content] of Object.entries(files)) await writer.add(path, new TextReader(content))
  return new File([await writer.close()], 'book.xlsx')
}

const cell = (place: string, value: string | number) => `<c r="${place}"><v>${value}</v></c>`
const row = (number: number, ...cells: string[]) => `<row r="${number}">${cells.join('')}</row>`

it('shows a small sheet with formatting in the last row', async () => {
  const rows = row(1, cell('A1', 1)) + row(10, cell('C10', 2)) + row(1048576, '<c r="C1048576" s="1"/>')
  const [sheet] = await readSheets(await makeWorkbook({ name: 'Data', rows }), 'en')
  expect(sheet!.rows).toHaveLength(10)
  expect(sheet!.rows[0]).toEqual(['1', '', ''])
  expect(sheet!.rows[9]).toEqual(['', '', '2'])
  expect(sheet!.cut).toBe(false)
})

it('says when values below or next to the shown part are left out', async () => {
  const far = row(1, cell('A1', 1)) + row(1048576, cell('XFD1048576', 2))
  const wide = row(1, cell('A1', 1), cell('AX1', 50), cell('AY1', 51))
  const sheets = await readSheets(
    await makeWorkbook({ name: 'Far', rows: far }, { name: 'Wide', rows: wide }, { name: 'Small', rows: row(1, cell('A1', 1)) }),
    'en',
  )
  expect(sheets.map(({ name, rows, cut }) => [name, rows.length, rows[0]!.length, cut])).toEqual([
    ['Far', 1, 1, true],
    ['Wide', 1, 50, true],
    ['Small', 1, 1, false],
  ])
})

it('shows the first 500 rows of a sheet without places', async () => {
  const rows = '<row><c><v>1</v></c></row>'.repeat(501)
  const [sheet] = await readSheets(await makeWorkbook({ name: 'Data', rows }), 'en')
  expect(sheet!.rows).toHaveLength(500)
  expect(sheet!.cut).toBe(true)
})

it('shows the other sheets next to a chart sheet', async () => {
  const data = { name: 'Data', rows: row(1, cell('A1', 1)) }
  const chart = { name: 'Chart', isChart: true }
  const show = async (...sheets: TestSheet[]) =>
    (await readSheets(await makeWorkbook(...sheets), 'en')).map(({ name, rows, isChart }) => [name, rows.length, isChart])
  expect(await show(data, chart)).toEqual([['Data', 1, false], ['Chart', 0, true]])
  expect(await show(chart, data)).toEqual([['Chart', 0, true], ['Data', 1, false]])
  expect(await show(chart)).toEqual([['Chart', 0, true]])
})

it('refuses a place that Excel never writes', async () => {
  const rows = row(1, cell('ZZZZ99999999', 1))
  await expect(readSheets(await makeWorkbook({ name: 'Data', rows }), 'en')).rejects.toBeInstanceOf(OfficeTooLargeError)
})

it('leaves empty cells with a format out without a word', () => {
  const xml = '<x:row r="501" x="a>b"><x:c r="A501" s="1"><x:v></x:v></x:c></x:row><x:row r="1"><x:c r="A1"/></x:row>'
  expect(trimSheet(xml)).toEqual({ xml: '<x:row r="1"><x:c r="A1"/></x:row>', cut: false })
})
