import type { Locator, Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { chooseAction, expect, openFiles, test, testFile } from './fixtures'
import { TIFFS } from './tiffFiles'

/** The size of a picture on screen, with the color near its first and its last corner. */
const look = (picture: Locator) =>
  picture.evaluate((element: HTMLImageElement | HTMLCanvasElement) => {
    const [width, height] = element instanceof HTMLImageElement ? [element.naturalWidth, element.naturalHeight] : [element.width, element.height]
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    const context = canvas.getContext('2d')!
    context.drawImage(element, 0, 0)
    const name = (x: number, y: number) => {
      const [red = 0, green = 0, blue = 0] = context.getImageData(x, y, 1, 1).data
      const isHigh = [red, green, blue].map((value) => value > 200)
      const isLow = [red, green, blue].map((value) => value < 60)
      if (isHigh.every(Boolean)) return 'white'
      if (isLow.every(Boolean)) return 'black'
      return isHigh[0] && isLow[2] ? 'red' : isHigh[2] && isLow[0] ? 'blue' : `${red} ${green} ${blue}`
    }
    return [width, height, name(3, height - 4), name(width - 4, height - 4)]
  })

const file = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const picture = (page: Page, name: string) => page.getByRole('img', { name })

test('shows a scan and a fax, and says when it can’t', async ({ page }) => {
  await page.goto('./')
  await openFiles(
    page,
    testFile('scan.tif', TIFFS.colorJpeg),
    testFile('fax.TIFF', TIFFS.lowFax),
    testFile('turned.tif', TIFFS.turned),
    testFile('odd.tif', TIFFS.unknown),
    testFile('broken.tif', TIFFS.colorLzw.subarray(0, 60)),
  )
  await file(page, 'scan.tif').click()
  await expect.poll(() => look(picture(page, 'scan.tif'))).toEqual([64, 32, 'red', 'blue'])
  await expect(page.getByRole('button', { name: 'Next page' })).toHaveCount(0)

  // A fax has about half as many rows, so without stretching it looks flat.
  await file(page, 'fax.TIFF').click()
  await expect.poll(() => look(picture(page, 'fax.TIFF'))).toEqual([64, 67, 'white', 'black'])
  // White is at the right now, and blue at the bottom.
  await file(page, 'turned.tif').click()
  await expect.poll(() => look(picture(page, 'turned.tif'))).toEqual([32, 64, 'blue', 'white'])

  await file(page, 'odd.tif').click()
  await expect(page.getByText('This kind of .tif can’t be shown here.')).toBeVisible()
  await file(page, 'broken.tif').click()
  await expect(page.getByText('The browser can’t show this file.')).toBeVisible()

  await page.getByRole('button', { name: 'Thumbnails' }).click()
  await expect.poll(() => look(page.getByRole('listitem').filter({ hasText: 'scan.tif' }).locator('canvas'))).toEqual([64, 32, 'red', 'blue'])
})

test('goes through the pages, also with the keyboard, and saves the one on screen', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('letter.tif', TIFFS.pages))
  await file(page, 'letter.tif').click()
  await expect(page.getByText('Page 1 of 3')).toBeVisible()
  await expect.poll(() => look(picture(page, 'letter.tif'))).toEqual([64, 32, 'white', 'black'])
  await expect(page.getByRole('button', { name: 'Previous page' })).toHaveAttribute('aria-disabled', 'true')

  const next = page.getByRole('button', { name: 'Next page' })
  await next.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Page 2 of 3')).toBeVisible()
  await expect.poll(() => look(picture(page, 'letter.tif'))).toEqual([64, 32, 'red', 'blue'])
  await expect(next).toBeFocused()

  await page.getByRole('button', { name: 'Save as JPG' }).click()
  await page.getByRole('button', { name: /^letter page 2\.jpg/ }).click()
  await expect.poll(() => look(picture(page, 'letter page 2.jpg'))).toEqual([64, 32, 'red', 'blue'])
  await expect(file(page, 'letter.tif')).toBeVisible()
})

test('puts every page of a scan in a PDF, as large as on paper', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('letter.tif', TIFFS.pages), testFile('photo.tif', TIFFS.greyJpeg))
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await chooseAction(page, 'Create PDF')
  await page.getByRole('dialog').getByRole('button', { name: 'Create PDF' }).click()
  const made = page.getByRole('button', { name: /\.pdf$/ })
  await expect(made).toBeVisible()
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await made.click()
  const saving = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download', exact: true }).last().click()
  const chunks: Buffer[] = []
  for await (const chunk of await (await saving).createReadStream()) chunks.push(chunk as Buffer)
  const pages = (await PDFDocument.load(Buffer.concat(chunks))).getPages()
  expect(pages).toHaveLength(4)
  // 64 pixels of 300 per inch, in points.
  const scans = pages.map((one) => one.getSize()).filter(({ width }) => Math.abs(width - 15.36) < 0.1)
  expect(scans.map(({ height }) => Math.round(height * 100) / 100)).toEqual([7.68, 7.68, 7.68])
})
