import AxeBuilder from '@axe-core/playwright'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { PDFDocument } from 'pdf-lib'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

async function makeZip(files: Record<string, string>) {
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, text] of Object.entries(files)) await writer.add(name, new TextReader(text))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

async function makePdf(text: string) {
  const doc = await PDFDocument.create()
  const page = doc.addPage()
  if (text) page.drawText(text)
  return doc.save()
}

const splitWord = () =>
  makeZip({
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Your in</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>voice of May</w:t></w:r></w:p></w:body></w:document>',
  })

const rows = (page: Page) => page.locator('[data-row]')
const results = (page: Page) => page.getByRole('region', { name: 'Search results' })
const search = (page: Page, text: string) => page.getByRole('searchbox').fill(text)

test.beforeEach(({ page }) => page.goto('./'))

test('finds names by their shape and by words in any order', async ({ page }) => {
  const box = await makeZip({ 'sub/form.pdf': 'x', 'sub/IMG_0012.jpg': 'x' })
  await openFiles(page, testFile('form.pdf', 'x'), testFile('form.docx', 'x'), testFile('IMG_0034.jpg', 'x'), testFile('box.zip', box))
  const below = page.getByRole('checkbox', { name: 'Also in subfolders and zips' })
  for (const [text, name] of [['*.pdf', 'form.pdf'], ['pdf form', 'form.pdf'], ['IMG_00??.jpg', 'IMG_0034.jpg']] as const) {
    await search(page, text)
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page)).toContainText(name)
    await below.check()
    await expect(results(page).getByText('2 results')).toBeVisible()
    await below.uncheck()
  }
})

test('filters what is found', async ({ page }) => {
  await openFiles(page, testFile('a1.pdf', 'x'), testFile('a2.jpg', new Uint8Array(1024 * 1024 + 1)), testFile('a3.pdf.exe', 'x'))
  await expect(page.getByRole('group', { name: 'Filters' })).toHaveCount(0)
  await search(page, 'a')
  const kind = page.getByRole('combobox', { name: 'Kind' })
  for (const [label, name] of [['PDF', 'a1.pdf'], ['Pictures', 'a2.jpg'], ['Suspicious', 'a3.pdf.exe']] as const) {
    await kind.selectOption(label)
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page)).toContainText(name)
  }
  await page.getByRole('combobox', { name: 'Larger than' }).selectOption('1.0 MB')
  await expect(page.getByText('No files here match “a” and the filters.')).toBeVisible()
  await kind.selectOption('All')
  await expect(rows(page)).toHaveCount(1)
  await page.getByRole('checkbox', { name: 'Also in subfolders and zips' }).check()
  await expect(results(page).getByRole('button', { name: 'a2.jpg' })).toBeVisible()
  await expect(results(page).getByText('1 result')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(results(page).getByText('3 results')).toBeVisible()
})

test('finds words inside files, and says what it left out', async ({ page }) => {
  await openFiles(
    page,
    testFile('letter.docx', await splitWord()),
    testFile('bill.pdf', await makePdf('This is an invoice')),
    testFile('scan.pdf', await makePdf('')),
    testFile('notes.txt', 'one\nask for the INVOICE\n'),
    testFile('old.doc', 'x'),
  )
  await search(page, 'invoice')
  const inside = page.getByRole('checkbox', { name: 'Also inside files' })
  await expect(inside).not.toBeChecked()
  await expect(page.getByText('No names here contain “invoice”.')).toBeVisible()
  await inside.check()
  const found = results(page)
  await expect(found.getByText('3 results')).toBeVisible()
  await expect(found.getByRole('button', { name: 'letter.docx' })).toContainText('Your invoice of May')
  await expect(found.getByRole('button', { name: 'bill.pdf' })).toContainText('This is an invoice')
  await expect(found.getByRole('button', { name: 'notes.txt' })).toContainText('ask for the INVOICE')
  await expect(found.getByText('1 PDF is a scan without text')).toBeVisible()
  await expect(found.getByText('1 file is of a kind that can’t be searched here')).toBeVisible()
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id }) => id)).toEqual([])
  await found.getByRole('button', { name: 'notes.txt' }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of notes.txt' })).toHaveContents(/INVOICE/)
})

test('shows results while searching, and stops', async ({ page }) => {
  // Reading this file never ends.
  await page.addInitScript(() => {
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = function () {
      return this instanceof File && this.name === 'slow.txt' ? new Promise(() => {}) : read.call(this)
    }
    const slice = Blob.prototype.slice
    Blob.prototype.slice = function (...options) {
      const part = slice.apply(this, options)
      if (this instanceof File && this.name === 'slow.txt') part.arrayBuffer = () => new Promise(() => {})
      return part
    }
  })
  await page.reload()
  await openFiles(page, testFile('word.txt', 'x'), testFile('slow.txt', 'word'))
  await search(page, 'word')
  await page.getByRole('checkbox', { name: 'Also inside files' }).check()
  await expect(results(page).getByRole('button', { name: 'word.txt' })).toBeVisible()
  await expect(results(page).getByText('Searching…')).toBeVisible()
  await results(page).getByRole('button', { name: 'Stop' }).click()
  await expect(results(page).getByText('Stopped. 1 result so far.')).toBeFocused()
  await expect(results(page).getByRole('button', { name: 'word.txt' })).toBeVisible()
  await expect(results(page).getByRole('button', { name: 'Stop' })).toHaveCount(0)
})

test('fits on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  // One file would open right away.
  await openFiles(page, testFile('a.txt', 'x'), testFile('b.txt', 'x'))
  await search(page, 'a')
  await expect(page.getByRole('combobox', { name: 'Kind' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})
