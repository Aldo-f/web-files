import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { expect, openFiles, test, testFile } from './fixtures'

const makePdf = async (...texts: string[]) => {
  const document = await PDFDocument.create()
  for (const text of texts) document.addPage([200, 200]).drawText(text, { x: 20, y: 100, size: 12 })
  return Buffer.from(await document.save())
}

async function textsOf(file: Buffer) {
  const task = getDocument({ data: new Uint8Array(file) })
  const doc = await task.promise
  const texts = []
  for (let page = 1; page <= doc.numPages; page++) {
    const { items } = await (await doc.getPage(page)).getTextContent()
    texts.push(items.map((item) => ('str' in item ? item.str : '')).filter(Boolean).join('|'))
  }
  await task.destroy()
  return texts
}

async function edit(page: Page) {
  await page.goto('./')
  await openFiles(page, testFile('letter.pdf', await makePdf('One', 'Two')))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(page.getByRole('button', { name: 'Page 2', exact: true })).toBeVisible()
}

async function addFile(page: Page, name: string, contents: Buffer) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'From a PDF or picture' }).click()
  await (await chooser).setFiles(testFile(name, contents))
}

async function saveAndRead(page: Page) {
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved letter.pdf in the working copy.')).toBeVisible()
  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  return textsOf(await readFile(await (await download).path()))
}

test('adds blank pages and pages of another PDF after the selected page', async ({ page }) => {
  await edit(page)
  const pages = page.getByRole('list', { name: 'Pages' }).getByRole('listitem')
  await page.getByRole('button', { name: 'Page 1', exact: true }).click()
  await page.getByRole('button', { name: 'Add pages' }).click()
  await addFile(page, 'other.pdf', await makePdf('Three', 'Four'))
  await expect(pages).toHaveCount(4)
  await expect(page.getByRole('button', { name: 'Page 2, added', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Blank page' }).click()
  await expect(pages).toHaveCount(5)

  // An added page can be moved, turned and deleted like the others.
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await page.getByRole('button', { name: 'Page 2, added', exact: true }).click()
  await page.getByRole('button', { name: 'Delete pages' }).click()
  await page.getByRole('button', { name: 'Page 2, added', exact: true }).click()
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.getByRole('button', { name: 'Move earlier' }).click()
  await expect(page.getByRole('button', { name: 'Page 1, added, turned' })).toBeVisible()
  expect(await saveAndRead(page)).toEqual(['Four', 'One', '', 'Two'])
})

test('changes nothing when an added file is damaged, and can start over', async ({ page }) => {
  await edit(page)
  const pages = page.getByRole('list', { name: 'Pages' }).getByRole('listitem')
  await page.getByRole('button', { name: 'Add pages' }).click()
  await addFile(page, 'bad.pdf', Buffer.from('%PDF-1.7 nothing'))
  await expect(page.getByRole('alert').filter({ hasText: 'bad.pdf: This PDF may be damaged' })).toBeVisible()
  await expect(pages).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()

  await page.getByRole('button', { name: 'Blank page' }).click()
  await expect(page.getByRole('button', { name: 'Page 3, added' })).toBeVisible()
  await page.getByRole('button', { name: 'Undo all changes' }).click()
  await expect(pages).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
})

test('numbers the pages in their final order, with a text', async ({ page }) => {
  await edit(page)
  await page.getByRole('button', { name: 'Page numbers' }).click()
  const numbers = page.getByRole('group', { name: 'Page numbers' })
  await numbers.getByRole('combobox', { name: 'Place' }).selectOption('Bottom right')
  await numbers.getByRole('combobox', { name: 'Style' }).selectOption('1 / 12')
  await numbers.getByRole('spinbutton', { name: 'First number' }).fill('5')
  await numbers.getByRole('textbox', { name: 'Text on every page' }).fill('Ann, 3B')
  // The pages show it right away.
  await expect(page.getByRole('list', { name: 'Pages' }).getByText('5 / 6')).toBeVisible()
  await page.getByRole('button', { name: 'Page 2', exact: true }).click()
  await page.getByRole('button', { name: 'Move earlier' }).click()
  expect(await saveAndRead(page)).toEqual(['Two|5 / 6|Ann, 3B', 'One|6 / 6|Ann, 3B'])
})
