import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { expect, openFiles, test, testFile } from './fixtures'

const LONG = `${'A note that goes on and on. '.repeat(5)}The end.`

const cell = (text: string) => `<c t="inlineStr"><is><t>${text}</t></is></c>`

/** A workbook with one sheet of 20 columns, and a long text in B2. */
async function makeWorkbook(length = 60) {
  const rows = Array.from({ length }, (_, row) => {
    const cells = Array.from({ length: 20 }, (__, column) => cell(row === 1 && column === 1 ? LONG : `${row + 1}-${column + 1}`))
    return `<row r="${row + 1}">${cells.join('')}</row>`
  })
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const parts = {
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${relations}"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relations}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData>${rows.join('')}</sheetData></worksheet>`,
  }
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, content] of Object.entries(parts)) await writer.add(name, new TextReader(content))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

test('a spreadsheet shows whole cells, and its letters and numbers stay in view', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('budget.xlsx', await makeWorkbook()))
  const table = page.getByRole('table', { name: 'Budget' })
  const note = table.getByRole('cell', { name: LONG })
  await expect(note).toBeVisible()
  const isCutOff = await note.evaluate((element) => element.scrollWidth > element.clientWidth)
  expect(isCutOff).toBe(false)
  expect((await note.boundingBox())!.height).toBeGreaterThan(60)

  const letter = table.getByRole('columnheader', { name: 'T', exact: true })
  const number = table.getByRole('rowheader', { name: '60', exact: true })
  const last = table.getByRole('cell', { name: '60-20', exact: true })
  await last.scrollIntoViewIfNeeded()
  // Not the whole cell, because the browser rounds how far it scrolls.
  for (const item of [last, letter, number]) await expect(item).toBeInViewport({ ratio: 0.9 })
  const [cellBox, letterBox, numberBox] = [(await last.boundingBox())!, (await letter.boundingBox())!, (await number.boundingBox())!]
  expect(Math.abs(letterBox.x - cellBox.x)).toBeLessThan(1)
  expect(Math.abs(numberBox.y - cellBox.y)).toBeLessThan(1)
})

test('a large spreadsheet is read apart from the page, and closing the file stops that', async ({ page }) => {
  await page.goto('./')
  const large = testFile('large.xlsx', await makeWorkbook(20_000))
  const started = page.waitForEvent('worker')
  await openFiles(page, large)
  const worker = await started
  const ended = worker.waitForEvent('close')
  await page.getByRole('button', { name: 'Close file' }).click()
  await ended
  await expect(page.getByRole('table', { name: 'Budget' })).toHaveCount(0)

  await page.getByRole('button', { name: 'large.xlsx', exact: true }).click()
  // Reading it takes seconds on a busy PC, and this isn't about how fast it is.
  await expect(page.getByRole('cell', { name: '500-20', exact: true })).toBeAttached({ timeout: 20_000 })
  await expect(page.getByText(/^Only the first 500 rows/)).toBeVisible()
  await expect.poll(() => page.workers().length).toBe(0)
})
