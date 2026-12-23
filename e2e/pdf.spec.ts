import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

const makePdf = async (count: number) => {
  const document = await PDFDocument.create()
  for (let page = 1; page <= count; page++) document.addPage([200, 200]).drawText(`Page ${page}`)
  return document
}

/** Damages the start of the third of six pages, so libraries can't find it. */
async function pdfWithDamagedPage() {
  const bytes = await (await makePdf(6)).save({ useObjectStreams: false })
  const document = await PDFDocument.load(bytes)
  const text = Buffer.from(bytes).toString('latin1')
  const damaged = text.replace(`\n${document.getPage(2).ref.objectNumber} 0 obj`, (start) => 'x'.repeat(start.length))
  return testFile('midbad.pdf', Buffer.from(damaged, 'latin1'))
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('does not edit a damaged PDF that would lose pages', async ({ page }) => {
  await openFiles(page, await pdfWithDamagedPage())
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(page.getByText('This PDF may be damaged.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
})

test('asks before it combines a damaged PDF', async ({ page }) => {
  await openFiles(page, await pdfWithDamagedPage(), testFile('good.pdf', await (await makePdf(1)).save()))
  const combine = async () => {
    for (const name of ['midbad.pdf', 'good.pdf']) await page.getByRole('checkbox', { name }).check()
    await page.getByRole('button', { name: 'Combine PDFs' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Combine PDFs' }).click()
    await expect(page.getByText('Only 5 of 6 pages can be read. The others will be missing.')).toBeVisible()
  }
  await combine()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('This PDF may be damaged.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Combined.pdf', exact: true })).toHaveCount(0)
  await combine()
  await page.getByRole('button', { name: 'Continue anyway' }).click()
  await expect(page.getByRole('button', { name: 'Combined.pdf Not downloaded', exact: true })).toBeVisible()
})

test('edits a PDF with a wrong list of positions', async ({ page }) => {
  const text = Buffer.from(await (await makePdf(3)).save({ useObjectStreams: false })).toString('latin1')
  const repaired = Buffer.from(text.replace(/startxref\n\d+/, 'startxref\n9'), 'latin1')
  await openFiles(page, testFile('repaired.pdf', repaired))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(page.locator('canvas')).toHaveCount(3)
})
