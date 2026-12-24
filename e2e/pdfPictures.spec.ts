import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

/** The size of the opened picture, and how dark some places on it are, from 0 (black) to 255. */
const pixels = (page: Page, places: [number, number][]) =>
  page.locator('section img').first().evaluate(async (image: HTMLImageElement, wanted) => {
    await image.decode()
    const context = new OffscreenCanvas(image.naturalWidth, image.naturalHeight).getContext('2d')!
    context.drawImage(image, 0, 0)
    const at = ([x, y]: [number, number]) => context.getImageData(image.naturalWidth * x, image.naturalHeight * y, 1, 1).data[0]!
    return { width: image.naturalWidth, height: image.naturalHeight, dark: wanted.map(at) }
  }, places)

async function openPages(page: Page, count: number, size: [number, number] = [200, 100]) {
  const document = await PDFDocument.create()
  for (let number = 1; number <= count; number++) document.addPage(size).drawText(`Page ${number}`, { x: 5, y: 5, size: 8 })
  await page.goto('./')
  await openFiles(page, testFile('letter.pdf', await document.save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
}

const show = (page: Page) => page.getByRole('button', { name: 'Save pages as pictures' }).click()
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click()

test('saves one page as a picture, with what was added to it', async ({ page }) => {
  await openPages(page, 1)
  await page.getByRole('button', { name: 'Page 1', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature, or black out' }).click()
  await page.getByRole('button', { name: 'Black out' }).click()
  await page.getByRole('button', { name: 'Add a box' }).click()
  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await show(page)
  await expect(page.getByRole('heading', { name: 'Save pages as pictures' })).toBeFocused()
  await expect(page.getByRole('img', { name: 'Page 1' })).toBeVisible()
  await page.getByRole('combobox', { name: 'File type' }).selectOption('PNG, sharpest text')
  await page.getByRole('combobox', { name: 'Quality' }).selectOption('For printing (300 dpi)')
  await save(page)
  await expect(page.getByText('Saved letter.png.')).toBeVisible()
  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await page.getByRole('button', { name: 'Undo all changes' }).click()
  await page.getByRole('button', { name: /^letter\.png/ }).click()
  expect(await pixels(page, [[0.5, 0.475], [0.9, 0.2]])).toEqual({ width: 833, height: 417, dark: [0, 255] })
})

test('saves more pages in a folder, numbered in the right order', async ({ page }) => {
  await openPages(page, 12)
  await page.getByRole('button', { name: 'Page 2', exact: true }).click()
  await page.getByRole('button', { name: 'Page 11', exact: true }).click()
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await show(page)
  await expect(page.getByText('The 2 pages become pictures in a new folder.')).toBeVisible()
  await save(page)
  await expect(page.getByText('Saved 2 pictures in letter.')).toBeVisible()
  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await page.getByRole('button', { name: 'Undo all changes' }).click()
  await page.getByRole('button', { name: /^letter(?!\.pdf)/ }).click()
  await expect(page.getByRole('button', { name: /^letter 11\.jpg/ })).toBeVisible()
  await page.getByRole('button', { name: /^letter 02\.jpg/ }).click()
  expect(await pixels(page, [])).toMatchObject({ width: 208, height: 416 })
})

test('can stop, and keeps the pictures that are finished', async ({ page }) => {
  // As large as A4, so there is time to press Stop.
  await openPages(page, 100, [595, 842])
  await page.getByRole('button', { name: 'Select all' }).click()
  await show(page)
  await page.getByRole('combobox', { name: 'Quality' }).selectOption('For printing (300 dpi)')
  await save(page)
  await expect(page.locator('p.progress')).toHaveText(/letter \d{3}\.jpg/, { timeout: 15_000 })
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByText('Stopped. Items that were already finished stay as they are.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
})
